#!/usr/bin/env python3
"""Fetch CC0 ambientCG PBR materials through the official v2 API, write Kit v1 licence ledgers,
and export block-compressed KTX2 runtime textures (diff, nor, arm, disp) using local `toktx`.

Usage:
    python3 tools/assets/fetch_ambientcg.py Asphalt033:asphalt_033:road:2.4:2048 \
                                            Asphalt016:asphalt_016:road:2.8:2048 \
                                            Grass004:grass_004:nature:2.6:1024 \
                                            Rock050:rock_050:nature:3.2:1024 \
                                            Gravel023:gravel_023:nature:2.2:1024
"""
import datetime
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
KIT_MASTERS = os.path.join(ROOT, "assets_source", "masters", "kit")
KIT_WEB = os.path.join(ROOT, "web", "public", "assets", "kit", "materials")
LICENCE_URL = "https://ambientcg.com/license"
UA = {"User-Agent": "OpenGrid/1.0 (kit v2 ambientCG pipeline; https://github.com/Konstantinos-Chatzistavrou/Open-Grid)"}


def find_toktx():
    ktx_dir = os.path.join(ROOT, "tools", "ktx")
    if os.path.isdir(ktx_dir):
        for name in sorted(os.listdir(ktx_dir)):
            cand = os.path.join(ktx_dir, name, "bin", "toktx")
            if os.path.isfile(cand):
                return cand
    return "toktx"


def http_get(url, binary=False):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=120) as r:
        data = r.read()
    return data if binary else data.decode("utf-8", "replace")


def verify_cc0_license():
    html = http_get(LICENCE_URL)
    text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html))
    if "CC0" not in text:
        sys.exit(f"STOP: {LICENCE_URL} does not confirm CC0 1.0")
    return text[:1000]


def pick_zip_download(asset_json, preferred=("2K-JPG", "2K-PNG", "1K-PNG", "4K-JPG")):
    dls = (
        asset_json.get("downloadFolders", {})
        .get("default", {})
        .get("downloadFiletypeCategories", {})
        .get("zip", {})
        .get("downloads", [])
    )
    by_attr = {d.get("attribute"): d for d in dls}
    for attr in preferred:
        if attr in by_attr and by_attr[attr].get("size", 0) <= 50 * 1048576:
            return attr, by_attr[attr]
    for d in dls:
        if d.get("size", 0) <= 50 * 1048576:
            return d.get("attribute", "unknown"), d
    raise RuntimeError("No zip download under 50 MB budget")


def encode_ktx2(toktx_bin, png_path, out_path, is_srgb):
    if is_srgb:
        cmd = [
            toktx_bin, "--t2", "--genmipmap", "--encode", "etc1s",
            "--qlevel", "192", "--assign_oetf", "srgb", out_path, png_path,
        ]
    else:
        cmd = [
            toktx_bin, "--t2", "--genmipmap", "--encode", "uastc",
            "--uastc_quality", "2", "--uastc_rdo_l", "2.0", "--zcmp", "18",
            "--assign_oetf", "linear", out_path, png_path,
        ]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def resize_img(im, size, mode):
    im = im.convert(mode)
    if im.size != (size, size):
        im = im.resize((size, size), Image.Resampling.LANCZOS)
    return im


def build_from_zip(zip_bytes, kit_id, web_size, toktx_bin):
    out_dir = os.path.join(KIT_WEB, kit_id)
    os.makedirs(out_dir, exist_ok=True)
    nor_size = min(web_size, 1024)
    disp_size = min(web_size // 2, 1024)

    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        names = zf.namelist()
        def find_map(tokens):
            for tok in tokens:
                for n in names:
                    low = n.lower()
                    if tok in low and (low.endswith(".jpg") or low.endswith(".png")):
                        return n
            return None

        col_name = find_map(["_color."])
        nor_name = find_map(["_normalgl.", "_normaldx."])
        rough_name = find_map(["_roughness."])
        ao_name = find_map(["_ambientocclusion."])
        disp_name = find_map(["_displacement."])
        metal_name = find_map(["_metalness."])

        if not col_name or not nor_name or not rough_name:
            raise RuntimeError(f"Missing required maps in zip: {names}")

        is_dx_normal = "_normaldx." in nor_name.lower()

        with tempfile.TemporaryDirectory() as tmp:
            diff_im = resize_img(Image.open(io.BytesIO(zf.read(col_name))), web_size, "RGB")
            diff_png = os.path.join(tmp, "diff.png")
            diff_im.save(diff_png, format="PNG", compress_level=1)
            encode_ktx2(toktx_bin, diff_png, os.path.join(out_dir, "diff.ktx2"), True)

            nor_im = resize_img(Image.open(io.BytesIO(zf.read(nor_name))), nor_size, "RGB")
            if is_dx_normal:
                r, g, b = nor_im.split()
                g = Image.eval(g, lambda v: 255 - v)
                nor_im = Image.merge("RGB", (r, g, b))
            nor_png = os.path.join(tmp, "nor.png")
            nor_im.save(nor_png, format="PNG", compress_level=1)
            encode_ktx2(toktx_bin, nor_png, os.path.join(out_dir, "nor.ktx2"), False)

            rough_im = resize_img(Image.open(io.BytesIO(zf.read(rough_name))), web_size, "L")
            ao_im = resize_img(Image.open(io.BytesIO(zf.read(ao_name))), web_size, "L") if ao_name else Image.new("L", (web_size, web_size), 255)
            met_im = resize_img(Image.open(io.BytesIO(zf.read(metal_name))), web_size, "L") if metal_name else Image.new("L", (web_size, web_size), 0)
            arm_im = Image.merge("RGB", (ao_im, rough_im, met_im))
            arm_png = os.path.join(tmp, "arm.png")
            arm_im.save(arm_png, format="PNG", compress_level=1)
            encode_ktx2(toktx_bin, arm_png, os.path.join(out_dir, "arm.ktx2"), False)

            disp_im = resize_img(Image.open(io.BytesIO(zf.read(disp_name))), disp_size, "L") if disp_name else Image.new("L", (disp_size, disp_size), 128)
            disp_png = os.path.join(tmp, "disp.png")
            disp_im.save(disp_png, format="PNG", compress_level=1)
            encode_ktx2(toktx_bin, disp_png, os.path.join(out_dir, "disp.ktx2"), False)

    return {
        "web_size": web_size,
        "nor_size": nor_size,
        "disp_size": disp_size,
        "has_metal": bool(metal_name),
    }


def main():
    specs = sys.argv[1:]
    if not specs:
        sys.exit(__doc__)
    toktx_bin = find_toktx()
    lic_excerpt = verify_cc0_license()
    today = datetime.date.today().isoformat()
    release = os.environ.get("MASTER_RELEASE", "kit-masters-v2")

    manifest_path = os.path.join(KIT_WEB, "manifest.json")
    manifest = json.load(open(manifest_path))
    entries_by_id = {m["id"]: m for m in manifest["materials"]}

    for raw in specs:
        parts = raw.split(":")
        acg_id, kit_id, role, category, tile_m, web_size = (
            parts[0], parts[1], parts[2], parts[3], float(parts[4]), int(parts[5])
        )
        print(f"Fetching ambientCG {acg_id} -> kit/{kit_id} (role={role}, {web_size}px)...")
        api_url = f"https://ambientcg.com/api/v2/full_json?id={acg_id}&include=tagData,downloadData"
        api_raw = http_get(api_url)
        data = json.loads(api_raw)
        asset = data["foundAssets"][0]
        attr, dl = pick_zip_download(asset)
        zip_bytes = http_get(dl["downloadLink"], binary=True)
        sha = hashlib.sha256(zip_bytes).hexdigest()
        zip_name = f"{acg_id}_{attr}.zip"

        master_dir = os.path.join(KIT_MASTERS, kit_id)
        ev_dir = os.path.join(master_dir, "evidence")
        os.makedirs(ev_dir, exist_ok=True)
        with open(os.path.join(ev_dir, "ambientcg_api.json"), "w") as f:
            json.dump(asset, f, indent=1)
        with open(os.path.join(ev_dir, "ambientcg_license.txt"), "w") as f:
            f.write(f"{LICENCE_URL} read {today}:\n\n{lic_excerpt}\n")
        master_file = os.path.join(master_dir, zip_name)
        if os.path.exists(master_file):
            os.chmod(master_file, 0o644)
        with open(master_file, "wb") as f:
            f.write(zip_bytes)
        os.chmod(master_file, 0o444)

        ledger = {
            "name": asset.get("displayName", acg_id),
            "url": asset.get("shortLink", f"https://ambientcg.com/a/{acg_id}"),
            "author": "Lennart Demes (ambientCG)",
            "licence": "CC0-1.0",
            "licence_url": LICENCE_URL,
            "downloaded": today,
            "files": [zip_name],
            "notes": f"ambientCG PBR material ({attr}, {len(zip_bytes)/1048576:.1f} MB zip) via official v2 API; licence verified CC0 1.0 on {today} (evidence/). Master stored on GitHub release {release} (gitignored).",
            "sha256": {zip_name: sha},
            "master_release": release,
        }
        with open(os.path.join(master_dir, "source.json"), "w") as f:
            json.dump(ledger, f, indent=2)
            f.write("\n")

        sizes = build_from_zip(zip_bytes, kit_id, web_size, toktx_bin)
        entries_by_id[kit_id] = {
            "id": kit_id,
            "role": role,
            "category": category,
            "name": asset.get("displayName", acg_id),
            "tile_m": [tile_m, tile_m],
            "web_size": sizes["web_size"],
            "nor_size": sizes["nor_size"],
            "disp_size": sizes["disp_size"],
            "has_metal": sizes["has_metal"],
            "files": {
                "diff": f"{kit_id}/diff.ktx2",
                "nor": f"{kit_id}/nor.ktx2",
                "arm": f"{kit_id}/arm.ktx2",
                "disp": f"{kit_id}/disp.ktx2",
            },
            "licence": "CC0-1.0",
            "source_size": [2048, 2048],
        }
        print(f"  -> built {kit_id} KTX2 ({len(zip_bytes)/1048576:.1f} MB source zip, sha={sha[:12]}...)")

    manifest["materials"] = list(entries_by_id.values())
    with open(manifest_path, "w") as f:
        json.dump(manifest, f, indent=2)
        f.write("\n")
    print(f"Updated {manifest_path} ({len(manifest['materials'])} materials total)")


if __name__ == "__main__":
    main()
