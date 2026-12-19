#!/usr/bin/env python3
"""Extract clean, centered, grounded hero modules from multi-piece Poly Haven glTF masters,
then Meshopt + KTX2 compress them into web/public/assets/kit/models/<id>/model.glb.
"""
import copy
import glob
import json
import os
import shutil
import subprocess
import tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
KIT_MASTERS = os.path.join(ROOT, "assets_source", "masters", "kit")
OUT_MODELS = os.path.join(ROOT, "web", "public", "assets", "kit", "models")
GLTFPACK = os.path.join(ROOT, "web", "node_modules", ".bin", "gltfpack")
OPTIMIZE_JS = os.path.join(ROOT, "scripts", "optimize-glb.mjs")


def mesh_bounds(gltf, mesh_idx):
    mn = [1e9, 1e9, 1e9]
    mx = [-1e9, -1e9, -1e9]
    for p in gltf["meshes"][mesh_idx].get("primitives", []):
        acc = gltf["accessors"][p["attributes"]["POSITION"]]
        if "min" in acc and "max" in acc:
            for k in range(3):
                mn[k] = min(mn[k], acc["min"][k])
                mx[k] = max(mx[k], acc["max"][k])
    return mn, mx


def extract_modules(mid, module_specs, preset="prop", ratio=0.6, max_tex=512, keep_nodes=True):
    """
    module_specs: list of (target_name, source_node_names_or_list, optional_extra_offset_xyz)
    Each target_name becomes a clean root node centered at X=0, Z=0, minY=0.
    """
    master_dir = os.path.join(KIT_MASTERS, mid)
    gltf_path = sorted(glob.glob(os.path.join(master_dir, "*.gltf")))[0]
    gltf = json.load(open(gltf_path, "r", encoding="utf-8"))
    by_name = {n.get("name", ""): i for i, n in enumerate(gltf.get("nodes", []))}

    new_nodes = []
    root_indices = []
    for target_name, src_list in module_specs:
        if isinstance(src_list, str):
            src_list = [src_list]
        children_idx = []
        # Compute combined bounds across source nodes (ignoring their museum-layout translation)
        for idx_in_list, item in enumerate(src_list):
            if isinstance(item, tuple):
                src_name, rel_off = item
            else:
                src_name, rel_off = item, [0.0, 0.0, 0.0]
            ni = by_name[src_name]
            orig = gltf["nodes"][ni]
            mi = orig["mesh"]
            mn, mx = mesh_bounds(gltf, mi)
            cx = (mn[0] + mx[0]) * 0.5
            cz = (mn[2] + mx[2]) * 0.5
            cy = mn[1]
            node_copy = {
                "name": f"{target_name}_{idx_in_list}" if len(src_list) > 1 else target_name,
                "mesh": mi,
                "translation": [-cx + rel_off[0], -cy + rel_off[1], -cz + rel_off[2]],
            }
            if "rotation" in orig:
                node_copy["rotation"] = orig["rotation"]
            if "scale" in orig:
                node_copy["scale"] = orig["scale"]
            children_idx.append(len(new_nodes))
            new_nodes.append(node_copy)
        if len(children_idx) == 1:
            root_indices.append(children_idx[0])
        else:
            parent_idx = len(new_nodes)
            new_nodes.append({"name": target_name, "children": children_idx})
            root_indices.append(parent_idx)

    pruned = copy.deepcopy(gltf)
    pruned["nodes"] = new_nodes
    pruned["scenes"] = [{"name": "Scene", "nodes": root_indices}]
    pruned["scene"] = 0

    with tempfile.TemporaryDirectory(prefix=f"og_ext_{mid}_") as tmp:
        # Copy bin & textures via symlink so gltfpack resolves relative URIs cleanly
        for entry in os.listdir(master_dir):
            if entry in ("source.json", "evidence") or entry.endswith(".gltf"):
                continue
            os.symlink(os.path.join(master_dir, entry), os.path.join(tmp, entry))
        pruned_gltf = os.path.join(tmp, "pruned.gltf")
        with open(pruned_gltf, "w", encoding="utf-8") as f:
            json.dump(pruned, f)

        packed = os.path.join(tmp, "packed.glb")
        cmd = [GLTFPACK, "-i", pruned_gltf, "-o", packed, "-cc"]
        if keep_nodes:
            cmd.append("-kn")
        if ratio < 0.99:
            cmd.extend(["-si", f"{ratio:.3f}", "-slb"])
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
        out_glb = os.path.join(OUT_MODELS, mid, "model.glb")
        shutil.copy2(os.path.join(tmp_out, "model_lod0.glb"), out_glb)
        print(f"  => {os.path.relpath(out_glb, ROOT)} ({os.path.getsize(out_glb)/1024:.1f} KB)")


def main():
    print("=== Extracting clean hero modules from 6 multi-piece Poly Haven kits ===")
    # 1. Urban apartments facade: recessed grand doorway + recessed window bay
    extract_modules(
        "modular_urban_apartments_facade",
        [
            ("apt_door", "door_centered_large_01"),
            ("apt_window", "door_window_small_03"),
        ],
        preset="building",
        ratio=0.75,
        max_tex=512,
        keep_nodes=True,
    )
    # 2. Industrial factory facade: recessed garage door bay + industrial steel window
    extract_modules(
        "modular_factory_facade",
        [
            ("factory_garage", "door_garage_centered_01"),
            ("factory_window", "window_centered_large_02"),
        ],
        preset="building",
        ratio=0.80,
        max_tex=512,
        keep_nodes=True,
    )
    # 3. Chainlink fence: clean double panel
    extract_modules(
        "modular_chainlink_fence",
        [("fence_panel", "modular_chainlink_fence_double")],
        preset="prop",
        ratio=0.65,
        max_tex=512,
        keep_nodes=False,
    )
    # 4. Grass tuft: compact 2-tuft cluster (~1,000 tris)
    extract_modules(
        "grass_medium_01",
        [("grass_cluster", [("grass_medium_01_mid_b_LOD0", [0.0, 0.0, 0.0]), ("grass_medium_01_tall_a_LOD0", [0.12, 0.0, 0.06])])],
        preset="prop",
        ratio=0.80,
        max_tex=512,
        keep_nodes=False,
    )
    # 5. Moss rock: single centered mossy rock
    extract_modules(
        "rock_moss_set_02",
        [("moss_rock", "rock_moss_set_02_rock12")],
        preset="prop",
        ratio=0.18,
        max_tex=512,
        keep_nodes=False,
    )
    # 6. Street bench: clean assembled 1.84m urban park bench (seat + legs + back)
    extract_modules(
        "modular_street_seating",
        [(
            "street_bench",
            [
                ("seat", [0.0, 0.44, 0.0]),
                ("seat_back", [0.0, 0.72, -0.26]),
                ("legs_single", [-0.74, 0.0, 0.0]),
                ("legs_single", [0.74, 0.0, 0.0]),
                ("crossbar", [0.0, 0.34, 0.0]),
            ],
        )],
        preset="prop",
        ratio=0.35,
        max_tex=512,
        keep_nodes=False,
    )
    print("\nAll 6 modular kits cleanly extracted and KTX2+Meshopt compressed!")


if __name__ == "__main__":
    main()
