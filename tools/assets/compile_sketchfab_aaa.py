#!/usr/bin/env python3
"""Compile all 11 downloaded Sketchfab CC-BY 4.0 raw GLBs into Meshopt + KTX2 runtime GLBs
under web/public/assets/kit/models/<id>/model.glb and update manifest.json.
"""
import json
import os
import shutil
import subprocess
import tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DL_DIR = os.path.join(ROOT, "assets_source", "downloads", "sketchfab_aaa")
OUT_DIR = os.path.join(ROOT, "web", "public", "assets", "kit", "models")
GLTFPACK = os.path.join(ROOT, "web", "node_modules", ".bin", "gltfpack")
OPTIMIZE_JS = os.path.join(ROOT, "scripts", "optimize-glb.mjs")

# (kit_id, preset, gltfpack_ratio, max_tex, keep_nodes, aggressive)
SPECS = [
    ("sketchfab_driver_3duvpro", "building", 0.14, 1024, False, True),
    ("sketchfab_traffic_passenger", "building", 0.65, 512, True, False),
    ("sketchfab_traffic_civic", "building", 0.55, 512, True, False),
    ("sketchfab_cop_cruiser", "building", 0.85, 512, False, False),
    ("sketchfab_facade_skrivanova", "building", 0.14, 1024, False, True),
    ("sketchfab_facade_stankova", "building", 0.14, 1024, False, True),
    ("sketchfab_palm_nextspring", "building", 0.16, 512, False, True),
    ("sketchfab_tree_nextspring", "building", 0.95, 512, False, False),
    ("sketchfab_park_trees_anthropos", "building", 0.06, 512, False, True),
    ("sketchfab_bus_shelter", "building", 0.90, 512, False, False),
    ("sketchfab_garage_lift", "building", 0.65, 512, False, False),
]


def main():
    mpath = os.path.join(OUT_DIR, "manifest.json")
    manifest = json.load(open(mpath, encoding="utf-8")) if os.path.exists(mpath) else {"schema": "opengrid.kit.models.v1", "models": []}
    by_id = {m["id"]: m for m in manifest.get("models", [])}

    for kid, preset, ratio, max_tex, keep_nodes, aggressive in SPECS:
        src = os.path.join(DL_DIR, kid, "raw.glb")
        if not os.path.exists(src):
            print(f"SKIP {kid}: {src} missing")
            continue
        print(f"\n=== Compiling [{kid}] ratio={ratio} maxTex={max_tex} kn={keep_nodes} ===", flush=True)
        out_sub = os.path.join(OUT_DIR, kid)
        os.makedirs(out_sub, exist_ok=True)
        out_glb = os.path.join(out_sub, "model.glb")

        with tempfile.TemporaryDirectory(prefix=f"og_sf_{kid}_") as tmp:
            packed = os.path.join(tmp, "packed.glb")
            cmd = [GLTFPACK, "-i", src, "-o", packed, "-cc"]
            if keep_nodes:
                cmd.append("-kn")
            if ratio < 0.99:
                cmd.extend(["-si", f"{ratio:.3f}"])
                cmd.append("-sa" if aggressive else "-slb")
            subprocess.run(cmd, check=True)

            tmp_out = os.path.join(tmp, "out")
            os.makedirs(tmp_out, exist_ok=True)
            opt_cmd = [
                "node", OPTIMIZE_JS, packed, tmp_out,
                "--preset", preset, "--name", "model", "--lods", "0",
                "--max-tex", str(max_tex), "--lock-border",
            ]
            if keep_nodes:
                opt_cmd.append("--keep-nodes")
            subprocess.run(opt_cmd, check=True, cwd=ROOT)
            shutil.copy2(os.path.join(tmp_out, "model_lod0.glb"), out_glb)

        size_kb = round(os.path.getsize(out_glb) / 1024.0, 1)
        print(f"  => {os.path.relpath(out_glb, ROOT)} ({size_kb:.1f} KB)", flush=True)
        ledger = json.load(open(os.path.join(ROOT, "assets_source", "masters", "kit", kid, "source.json"), encoding="utf-8"))
        by_id[kid] = {
            "id": kid,
            "name": ledger.get("name", kid),
            "licence": ledger.get("licence", "CC-BY-4.0"),
            "author": ledger.get("author", ""),
            "glb": f"/assets/kit/models/{kid}/model.glb",
            "sizeKB": size_kb,
        }

    manifest["models"] = [by_id[k] for k in sorted(by_id)]
    with open(mpath, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
        f.write("\n")
    print("\nAll 11 Sketchfab CC-BY 4.0 AAA models compiled to Meshopt + KTX2!")


if __name__ == "__main__":
    main()
