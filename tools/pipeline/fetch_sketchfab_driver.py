#!/usr/bin/env python3
"""
Apache-2.0 — Verified CC BY 4.0 Sketchfab Racing Driver Asset Fetcher for Open Grid.
Reads tools/pipeline/sketchfab_driver_manifest.json, verifies the model is CC BY 4.0
via Sketchfab Data API v3, saves license provenance JSON to assets_source/licenses/,
and downloads the glTF/GLB into web/public/assets/avatar/driver_ccby.glb.

Usage:
  SKETCHFAB_TOKEN=<your_token> python3 tools/pipeline/fetch_sketchfab_driver.py [model_id]
  # Default model_id: rally_driver_3duvpro (or race_driver_belaz for lightweight web build)
"""
import json
import os
import sys
import urllib.request
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
MANIFEST = Path(__file__).resolve().parent / "sketchfab_driver_manifest.json"
OUT_DIR = REPO / "web" / "public" / "assets" / "avatar"
CACHE_DIR = REPO / "assets_source" / "downloads" / "sketchfab_drivers"
LIC_DIR = REPO / "assets_source" / "licenses" / "downloaded_drivers"


def api_get(url: str, token: str | None = None) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": "OpenGridAssetFetcher/1.0"})
    if token:
        req.add_header("Authorization", f"Token {token}")
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main() -> int:
    data = json.loads(MANIFEST.read_text("utf-8"))
    target_id = sys.argv[1] if len(sys.argv) > 1 else "rally_driver_3duvpro"
    entry = next((m for m in data["models"] if m["id"] == target_id), None)
    if not entry:
        print(f"Unknown driver id '{target_id}'. Available: {[m['id'] for m in data['models']]}")
        return 1

    token = os.environ.get("SKETCHFAB_TOKEN", "").strip()
    uid = entry["uid"]
    meta = api_get(f"https://api.sketchfab.com/v3/models/{uid}", token or None)
    lic_slug = (meta.get("license") or {}).get("slug", "")
    if lic_slug not in ("by", "cc0"):
        print(f"Refusing download: Sketchfab reports license '{lic_slug}' (only CC-BY / CC0 allowed).")
        return 1

    LIC_DIR.mkdir(parents=True, exist_ok=True)
    lic_path = LIC_DIR / f"{target_id}.json"
    lic_path.write_text(json.dumps({
        "uid": uid,
        "name": meta.get("name"),
        "author": (meta.get("user") or {}).get("displayName"),
        "viewerUrl": meta.get("viewerUrl"),
        "license": meta.get("license"),
        "isDownloadable": meta.get("isDownloadable"),
    }, indent=2) + "\n", encoding="utf-8")
    print(f"Saved CC BY license evidence -> {lic_path.relative_to(REPO)}")

    if not token:
        print("Set SKETCHFAB_TOKEN to download the GLB automatically (get one at https://sketchfab.com/settings/password).")
        return 0

    dl = api_get(f"https://api.sketchfab.com/v3/models/{uid}/download", token)
    glb_info = dl.get("glb") or dl.get("gltf")
    if not glb_info or not glb_info.get("url"):
        print("No glTF/GLB download URL returned by Sketchfab.")
        return 1

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    dl_url = glb_info["url"]
    is_glb = "glb" in dl and dl["glb"] is glb_info
    raw_path = CACHE_DIR / (f"{target_id}.glb" if is_glb else f"{target_id}.zip")
    print(f"Downloading {entry['name']} ({entry['license']})...")
    urllib.request.urlretrieve(dl_url, raw_path)

    out_glb = OUT_DIR / "driver_ccby.glb"
    if is_glb:
        out_glb.write_bytes(raw_path.read_bytes())
        print(f"Installed CC BY driver GLB -> {out_glb.relative_to(REPO)}")
    else:
        extract_dir = CACHE_DIR / target_id
        with zipfile.ZipFile(raw_path, "r") as zf:
            zf.extractall(extract_dir)
        print(f"Extracted glTF package -> {extract_dir.relative_to(REPO)} (export to {out_glb.relative_to(REPO)} via Blender/gltf-transform)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
