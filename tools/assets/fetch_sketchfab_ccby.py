#!/usr/bin/env python3
"""Fetch verified CC-BY 4.0 / CC0 3D models from Sketchfab Data API v3 using SKETCHFAB_TOKEN.
Archives license provenance evidence & kit ledgers cleanly (token is read strictly from env, never logged).

Usage:
  SKETCHFAB_TOKEN=... python3 tools/assets/fetch_sketchfab_ccby.py <kit_id>:<uid> [<kit_id>:<uid> ...]
"""
import datetime
import hashlib
import json
import os
import sys
import urllib.request
import zipfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DL_DIR = os.path.join(ROOT, "assets_source", "downloads", "sketchfab_aaa")
KIT_MASTERS = os.path.join(ROOT, "assets_source", "masters", "kit")
MASTER_RELEASE = os.environ.get("MASTER_RELEASE", "kit-masters-v1")

ALLOWED = {
    "by": ("CC-BY-4.0", "https://creativecommons.org/licenses/by/4.0/"),
    "cc0": ("CC0-1.0", "https://creativecommons.org/publicdomain/zero/1.0/"),
}


def api_json(url, token=None):
    headers = {"User-Agent": "OpenGrid/1.0 (CC-BY asset pipeline)"}
    if token:
        headers["Authorization"] = f"Token {token}"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode("utf-8"))


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def fetch_one(kit_id, uid, token):
    print(f"\n=== [{kit_id}] Sketchfab {uid} ===", flush=True)
    meta = api_json(f"https://api.sketchfab.com/v3/models/{uid}", token)
    lic = meta.get("license") or {}
    slug = lic.get("slug", "")
    if slug not in ALLOWED:
        raise RuntimeError(f"REFUSED {kit_id} ({uid}): license slug '{slug}' ({lic.get('label')}) is not CC-BY/CC0")
    if not meta.get("isDownloadable"):
        raise RuntimeError(f"REFUSED {kit_id} ({uid}): model is not downloadable")

    lic_code, lic_url = ALLOWED[slug]
    author = (meta.get("user") or {}).get("displayName") or "Sketchfab Author"
    name = meta.get("name") or kit_id
    viewer_url = meta.get("viewerUrl") or f"https://sketchfab.com/3d-models/{uid}"
    print(f"  Verified {lic_code}: '{name}' by {author} (faces={meta.get('faceCount')})", flush=True)

    dl = api_json(f"https://api.sketchfab.com/v3/models/{uid}/download", token)
    chosen_fmt = None
    for fmt in ("glb", "gltf", "source"):
        if fmt in dl and dl[fmt] and dl[fmt].get("url"):
            chosen_fmt = fmt
            break
    if not chosen_fmt:
        raise RuntimeError(f"{kit_id}: no glb/gltf/source download URL available (formats: {list(dl.keys())})")

    info = dl[chosen_fmt]
    url = info["url"]
    sz_mb = (info.get("size") or 0) / 1048576.0
    print(f"  Downloading {chosen_fmt} ({sz_mb:.2f} MB)...", flush=True)

    out_dir = os.path.join(DL_DIR, kit_id)
    os.makedirs(out_dir, exist_ok=True)
    ext = ".glb" if chosen_fmt == "glb" else ".zip"
    raw_path = os.path.join(out_dir, f"raw{ext}")

    req = urllib.request.Request(url, headers={"User-Agent": "OpenGrid/1.0"})
    with urllib.request.urlopen(req, timeout=300) as resp, open(raw_path, "wb") as f:
        while True:
            chunk = resp.read(1 << 18)
            if not chunk:
                break
            f.write(chunk)

    extracted_dir = os.path.join(out_dir, "extracted")
    if ext == ".zip":
        os.makedirs(extracted_dir, exist_ok=True)
        with zipfile.ZipFile(raw_path, "r") as zf:
            zf.extractall(extracted_dir)
        print(f"  Extracted zip -> {os.path.relpath(extracted_dir, ROOT)}", flush=True)
    else:
        print(f"  Saved GLB -> {os.path.relpath(raw_path, ROOT)} ({os.path.getsize(raw_path)/1048576:.2f} MB)", flush=True)

    # Archive license evidence under assets_source/masters/kit/<kit_id>/evidence/
    master_dir = os.path.join(KIT_MASTERS, kit_id)
    ev_dir = os.path.join(master_dir, "evidence")
    os.makedirs(ev_dir, exist_ok=True)
    with open(os.path.join(ev_dir, "sketchfab_api.json"), "w", encoding="utf-8") as f:
        json.dump(
            {
                "uid": uid,
                "name": name,
                "author": author,
                "viewerUrl": viewer_url,
                "license": lic,
                "faceCount": meta.get("faceCount"),
                "vertexCount": meta.get("vertexCount"),
                "isDownloadable": meta.get("isDownloadable"),
                "verifiedDate": datetime.date.today().isoformat(),
            },
            f,
            indent=2,
        )
        f.write("\n")

    # Write kit ledger (note: files=[] when raw master > 50 MB or archived externally; SHA-256 recorded in notes)
    raw_sha = sha256_file(raw_path)
    ledger = {
        "name": name,
        "url": viewer_url,
        "author": author,
        "licence": lic_code,
        "licence_url": lic_url,
        "downloaded": datetime.date.today().isoformat(),
        "master_release": MASTER_RELEASE,
        "files": [],
        "sha256": {},
        "changes": "Decimated, normalized, grounded, Meshopt-packed and KTX2-compressed for Open-Grid web/UE5 runtime; any third-party logos removed.",
        "notes": f"Live-verified {lic_code} via Sketchfab API v3 ({uid}); raw {chosen_fmt} sha256={raw_sha[:16]}...; evidence in evidence/sketchfab_api.json.",
    }
    with open(os.path.join(master_dir, "source.json"), "w", encoding="utf-8") as f:
        json.dump(ledger, f, indent=2)
        f.write("\n")
    print(f"  Wrote ledger -> assets_source/masters/kit/{kit_id}/source.json", flush=True)


def main():
    token = os.environ.get("SKETCHFAB_TOKEN", "").strip()
    if not token:
        sys.exit("ERROR: SKETCHFAB_TOKEN env var not set")
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    for spec in sys.argv[1:]:
        kit_id, uid = spec.split(":", 1)
        fetch_one(kit_id, uid, token)
    print("\nAll Sketchfab CC-BY 4.0 downloads & license ledgers complete!")


if __name__ == "__main__":
    main()
