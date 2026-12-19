#!/usr/bin/env python3
"""Fetch Poly Haven 3D photogrammetry model masters via the official API, write CC0 licence ledgers,
and compile Meshopt + KTX2 game-ready GLBs into web/public/assets/kit/models/<id>/model.glb.

Usage:
  python3 tools/assets/fetch_polyhaven_models.py <id>[:<simplify_ratio>[:<max_tex>]] ...

Example:
  python3 tools/assets/fetch_polyhaven_models.py fern_02:0.5:512 boulder_01:0.35:1024
"""
import datetime
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
KIT_MASTERS = os.path.join(ROOT, "assets_source", "masters", "kit")
OUT_MODELS = os.path.join(ROOT, "web", "public", "assets", "kit", "models")
GLTFPACK = os.path.join(ROOT, "web", "node_modules", ".bin", "gltfpack")
OPTIMIZE_JS = os.path.join(ROOT, "scripts", "optimize-glb.mjs")
UA = {"User-Agent": "OpenGrid/1.0 (kit v2 3D photogrammetry pipeline; https://github.com/Konstantinos-Chatzistavrou/Open-Grid)"}
LICENCE_PAGE = "https://polyhaven.com/license"
MASTER_RELEASE = os.environ.get("MASTER_RELEASE", "kit-masters-v1")
PAUSE = 0.6


def get(url, binary=False):
    last_err = None
    for attempt in range(4):
        time.sleep(PAUSE * (attempt + 1))
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=300) as r:
                data = r.read()
            return data if binary else data.decode("utf-8", "replace")
        except Exception as e:
            last_err = e
            print(f"  [retry {attempt+1}/4] {url}: {e}", flush=True)
    raise last_err


def budgets():
    p = os.path.join(ROOT, "data", "asset_budgets.json")
    b = json.load(open(p)) if os.path.exists(p) else {}
    return float(b.get("maxFileMB", 50))


def verify_licence():
    html = get(LICENCE_PAGE)
    text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html))
    m = re.search(r"Asset License(.{0,900})", text)
    excerpt = (m.group(0) if m else text[:1200]).strip()
    if "licensed as CC0" not in excerpt:
        sys.exit(f"STOP: {LICENCE_PAGE} no longer says 'licensed as CC0'")
    return excerpt


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def md5_file(path):
    h = hashlib.md5()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def fetch_and_compile(spec, lic_excerpt, max_mb):
    parts = spec.split(":")
    mid = parts[0]
    preset = parts[1] if len(parts) > 1 and parts[1] else "prop"
    ratio = float(parts[2]) if len(parts) > 2 and parts[2] else 0.5
    max_tex = int(parts[3]) if len(parts) > 3 and parts[3] else 1024

    print(f"\n=== [{mid}] preset={preset} ratio={ratio} max_tex={max_tex} ===")
    info = json.loads(get(f"https://api.polyhaven.com/info/{mid}"))
    files_api = json.loads(get(f"https://api.polyhaven.com/files/{mid}"))
    gltf_map = files_api.get("gltf") or {}
    res = "1k" if "1k" in gltf_map else next(iter(gltf_map.keys()), None)
    if not res:
        raise RuntimeError(f"{mid}: no gltf format in Poly Haven API")
    entry = gltf_map[res]["gltf"]

    # Check per-file size budget before downloading
    downloads = [(os.path.basename(entry["url"]), entry["url"], entry.get("md5"), entry.get("size", 0))]
    for rel_inc, inc_info in (entry.get("include") or {}).items():
        downloads.append((rel_inc, inc_info["url"], inc_info.get("md5"), inc_info.get("size", 0)))

    for rel_name, _, _, sz in downloads:
        mb = sz / 1048576.0
        if mb > max_mb:
            raise RuntimeError(f"{mid}: file {rel_name} is {mb:.2f} MB (> {max_mb} MB budget)")

    master_dir = os.path.join(KIT_MASTERS, mid)
    ev_dir = os.path.join(master_dir, "evidence")
    os.makedirs(ev_dir, exist_ok=True)

    listed_files = []
    sha_map = {}
    main_gltf_path = None
    for rel_name, url, expected_md5, sz in downloads:
        rel_norm = os.path.normpath(rel_name).replace("\\", "/")
        dst = os.path.join(master_dir, rel_norm)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        need_dl = True
        if os.path.exists(dst) and expected_md5 and md5_file(dst) == expected_md5:
            need_dl = False
        if need_dl:
            print(f"  downloading {rel_norm} ({sz/1048576:.2f} MB)...")
            blob = get(url, binary=True)
            with open(dst, "wb") as f:
                f.write(blob)
            if expected_md5:
                got = md5_file(dst)
                if got != expected_md5:
                    raise RuntimeError(f"{mid}: MD5 mismatch for {rel_norm}: expected {expected_md5}, got {got}")
        listed_files.append(rel_norm)
        sha_map[rel_norm] = sha256_file(dst)
        if rel_norm.endswith(".gltf"):
            main_gltf_path = dst

    assert main_gltf_path, f"{mid}: no .gltf file found"

    # Write evidence + source.json ledger
    with open(os.path.join(ev_dir, "api_info.json"), "w", encoding="utf-8") as f:
        json.dump(info, f, indent=2, sort_keys=True)
        f.write("\n")
    with open(os.path.join(ev_dir, "polyhaven_license.txt"), "w", encoding="utf-8") as f:
        f.write(lic_excerpt + "\n")

    authors = info.get("authors") or {}
    author_str = ", ".join(authors.keys()) if isinstance(authors, dict) else str(authors)
    ledger = {
        "name": info.get("name", mid),
        "url": f"https://polyhaven.com/a/{mid}",
        "author": author_str or "Poly Haven",
        "licence": "CC0-1.0",
        "licence_url": "https://creativecommons.org/publicdomain/zero/1.0/",
        "downloaded": datetime.date.today().isoformat(),
        "master_release": MASTER_RELEASE,
        "files": sorted(listed_files),
        "sha256": {k: sha_map[k] for k in sorted(sha_map)},
        "notes": f"Poly Haven 3D photogrammetry model ({res} glTF master); simplified (ratio={ratio}), Meshopt-packed and KTX2-compressed for web runtime.",
    }
    with open(os.path.join(master_dir, "source.json"), "w", encoding="utf-8") as f:
        json.dump(ledger, f, indent=2)
        f.write("\n")

    # Compile to game-ready Meshopt + KTX2 GLB
    out_dir = os.path.join(OUT_MODELS, mid)
    os.makedirs(out_dir, exist_ok=True)
    out_glb = os.path.join(out_dir, "model.glb")

    with tempfile.TemporaryDirectory(prefix=f"og_ph_{mid}_") as tmp:
        raw_glb = os.path.join(tmp, f"{mid}_packed.glb")
        cmd = [GLTFPACK, "-i", main_gltf_path, "-o", raw_glb, "-cc", "-kn", "-km"]
        if ratio < 0.99:
            cmd.extend(["-si", f"{ratio:.3f}"])
            if ratio < 0.15:
                cmd.append("-sa")
            else:
                cmd.append("-slb")
        print(f"  gltfpack ({' '.join(cmd[3:])})...")
        subprocess.run(cmd, check=True)

        # Transcode embedded textures to KTX2 (UASTC normals/ORM, ETC1S color) via scripts/optimize-glb.mjs
        tmp_out = os.path.join(tmp, "out")
        os.makedirs(tmp_out, exist_ok=True)
        print(f"  optimize-glb.mjs (preset={preset}, KTX2 maxTex={max_tex})...")
        subprocess.run(
            [
                "node", OPTIMIZE_JS, raw_glb, tmp_out,
                "--preset", preset, "--name", "model", "--lods", "0",
                "--max-tex", str(max_tex), "--lock-border",
            ],
            check=True,
            cwd=ROOT,
        )
        produced = os.path.join(tmp_out, "model_lod0.glb")
        if not os.path.isfile(produced):
            raise RuntimeError(f"{mid}: expected {produced} not produced")
        shutil.copy2(produced, out_glb)

    size_kb = os.path.getsize(out_glb) / 1024.0
    print(f"  -> {os.path.relpath(out_glb, ROOT)} ({size_kb:.1f} KB)")
    return {
        "id": mid,
        "name": info.get("name", mid),
        "categories": info.get("categories", []),
        "glb": f"/assets/kit/models/{mid}/model.glb",
        "sizeKB": round(size_kb, 1),
    }


def update_manifest(entries):
    mpath = os.path.join(OUT_MODELS, "manifest.json")
    existing = {}
    if os.path.exists(mpath):
        try:
            data = json.load(open(mpath, encoding="utf-8"))
            for item in data.get("models", []):
                existing[item["id"]] = item
        except Exception:
            pass
    for e in entries:
        existing[e["id"]] = e
    out = {
        "schema": "opengrid.kit.models.v1",
        "models": [existing[k] for k in sorted(existing)],
    }
    os.makedirs(OUT_MODELS, exist_ok=True)
    with open(mpath, "w", encoding="utf-8") as f:
        json.dump(out, f, indent=2)
        f.write("\n")


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    max_mb = budgets()
    lic_excerpt = verify_licence()
    results = []
    for spec in sys.argv[1:]:
        results.append(fetch_and_compile(spec, lic_excerpt, max_mb))
    update_manifest(results)
    print(f"\nDone: {len(results)} Poly Haven 3D model(s) compiled.")


if __name__ == "__main__":
    main()
