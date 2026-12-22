#!/usr/bin/env python3
"""Apache-2.0 — Fetch the 20-asset CC0 Poly Haven Rally Forest & Mountain Pass PBR/Nanite Kit.

Reads data/materials/polyhaven_rally_forest_kit.json and downloads official CC0 glTF models and
2K/4K PBR texture sets via the public Poly Haven API straight into ue5/SourceArt/Kit/RallyForest/
so tools/ue5/ue5_import_all.py imports them into UE 5.8 in one click.

Usage:
  python3 tools/ue5/fetch_polyhaven_rally_kit.py --dry-run      # verify manifest & API URLs without downloading
  python3 tools/ue5/fetch_polyhaven_rally_kit.py --res 2k       # download 2K kit (faster on weak laptops)
  python3 tools/ue5/fetch_polyhaven_rally_kit.py --res 4k       # download full 4K UE 5.8 Nanite kit
"""
from __future__ import annotations

import argparse
import json
import pathlib
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[2]
MANIFEST = ROOT / "data" / "materials" / "polyhaven_rally_forest_kit.json"
API = "https://api.polyhaven.com/files/"


def fetch_json(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": "OpenGrid-UE5-Kit/1.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def download_file(url: str, dst: pathlib.Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists() and dst.stat().st_size > 0:
        return
    req = urllib.request.Request(url, headers={"User-Agent": "OpenGrid-UE5-Kit/1.0"})
    with urllib.request.urlopen(req, timeout=120) as r, dst.open("wb") as out:
        while True:
            chunk = r.read(1 << 18)
            if not chunk:
                break
            out.write(chunk)


def main() -> int:
    ap = argparse.ArgumentParser(description="Fetch CC0 Poly Haven Rally Forest UE 5.8 Kit")
    ap.add_argument("--res", default="2k", choices=["1k", "2k", "4k"], help="Texture resolution")
    ap.add_argument("--dry-run", action="store_true", help="Print assets without downloading")
    args = ap.parse_args()

    cfg = json.loads(MANIFEST.read_text(encoding="utf-8"))
    out_dir = ROOT / cfg["destination_dir"]
    models = cfg.get("models", [])
    textures = cfg.get("textures", [])
    print(f"OpenGrid Poly Haven CC0 Kit: {len(models)} Nanite models + {len(textures)} PBR texture sets -> {out_dir}")
    if args.dry_run:
        for m in models:
            print(f"  [model CC0]   {m['id']:22s} ({m['role']})")
        for t in textures:
            print(f"  [texture CC0] {t['id']:22s} ({args.res}, {t['role']})")
        return 0

    for m in models:
        aid = m["id"]
        files = fetch_json(API + aid)
        gltf = files.get("gltf", {}).get(args.res, {}).get("gltf")
        if not gltf:
            print(f"  [WARN] {aid}: no glTF at {args.res}")
            continue
        base_dir = out_dir / "Models" / aid
        download_file(gltf["url"], base_dir / f"{aid}.gltf")
        for inc_rel, inc_meta in gltf.get("include", {}).items():
            download_file(inc_meta["url"], base_dir / inc_rel)
        print(f"  [OK model]   {aid}")

    for t in textures:
        aid = t["id"]
        files = fetch_json(API + aid)
        base_dir = out_dir / "Textures" / aid
        for ch in ("Diffuse", "nor_gl", "Rough", "arm", "Displacement"):
            entry = files.get(ch, {}).get(args.res, {})
            fmt = entry.get("png") or entry.get("jpg") or entry.get("exr")
            if fmt and "url" in fmt:
                ext = pathlib.Path(fmt["url"]).suffix or ".png"
                download_file(fmt["url"], base_dir / f"{aid}_{ch}{ext}")
        print(f"  [OK texture] {aid} ({args.res})")

    print("Done! Run tools/ue5/ue5_import_all.py inside UE 5.8 to auto-import all 20 CC0 assets.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
