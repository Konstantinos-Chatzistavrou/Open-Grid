"""Wall textures of the city buildings for Unreal, from the CC0 Poly Haven masters of the kit (docs/kit.md; ledgers in assets_source/masters/kit/<id>/).

    blender -b --factory-startup -P tools/ue5/build_facade_textures.py [-- --masters <folder with the kit masters>] [--only brick,stone]

-> ue5/Import/Cities/_shared/walls/<wall>_{BaseColor,Normal,ORM}.png and walls.json (metres one repeat covers)

A building's colour is its own (vertex colour of the wall mesh), so BaseColor holds only the material's light and dark: its linear value is
colour / mean colour * GAIN, and the Unreal material multiplies by 1 / GAIN. The browser does the same (web/src/scene/nyc/facade.ts cityScan).
Cut stone has no scan of its own: joints and block tones are drawn here over the fine plaster's grain, in the browser's block size.
"""
import json
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "assets"))
import build_kit_materials as kit

OUT = os.path.join(kit.ROOT, "ue5", "Import", "Cities", "_shared", "walls")
GAIN = 0.4
# wall: (scan, metres one repeat covers, how much of the scan's own hue stays, size)
WALLS = {
    "brick": ("red_brick", (1.89, 1.89), 0.2, 4096),
    "plaster": ("rough_plaster_03", (2.4, 2.4), 0.4, 4096),
    "panel": ("plastered_wall", (3.2, 3.2), 0.0, 2048),
    "stone": ("plastered_wall", (4 / 0.9, 8 / 2.2), 0.3, 4096),      # 4 blocks of 1.11 m by 8 courses of 0.45 m
}
lin = lambda s: np.where(s <= 0.04045, s / 12.92, ((s + 0.055) / 1.055) ** 2.4)
srgb = lambda v: np.where(v <= 0.0031308, v * 12.92, 1.055 * np.maximum(v, 1e-9) ** (1 / 2.4) - 0.055)


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def build(name, masters):
    scan, metres, hue, size = WALLS[name]
    folder = os.path.join(masters, scan)
    files = os.listdir(folder)
    load = lambda tag, ch: kit.resize_arr(kit.read_float(kit.find_map(folder, files, tag), ch)[0], size)
    col = lin(load("Diffuse", 3))
    light = (col @ np.array([0.3, 0.5, 0.2], np.float32))[:, :, None]
    rel = light / light.mean() * (1 - hue) + col / col.mean((0, 1)) * hue
    nor, rough, ao = load("nor_gl", 3) * 2 - 1, load("Rough", 1), load("AO", 1)
    if name == "plaster":                                                     # painted town render is far flatter than the scanned rough wall
        nor = nor * np.array([0.35, 0.35, 1], np.float32)
        rel = 1 + (rel - 1) * 0.45
    if name == "stone":
        rng = np.random.default_rng(3)
        x, y = np.meshgrid((np.arange(size) + 0.5) / size * 4, (np.arange(size) + 0.5) / size * 8)
        row = np.floor(y).astype(int)
        u = x + 0.5 * (row % 2)
        block = np.floor(u).astype(int) % 4
        wear = 0.0015 * (rel[:, :, 0] - 1)                                   # the edges are not ruler-straight
        d = np.minimum(np.minimum(u % 1, 1 - u % 1) / 0.9, np.minimum(y % 1, 1 - y % 1) / 2.2) + wear          # metres to the joint
        joint = 1 - smooth(0.002, 0.009, d)
        depth = -0.006 * joint                                                # metres
        gx = (np.roll(depth, -1, 1) - np.roll(depth, 1, 1)) / (2 * metres[0] / size)
        gy = (np.roll(depth, -1, 0) - np.roll(depth, 1, 0)) / (2 * metres[1] / size)
        nor = nor * np.array([0.6, 0.6, 1], np.float32)
        nor[:, :, 0] -= np.clip(gx, -1.2, 1.2)
        nor[:, :, 1] += np.clip(gy, -1.2, 1.2)                                # rows run down, the normal's green up
        tone = (1 + rng.uniform(-0.055, 0.055, (8, 4)))[row % 8, block][:, :, None]
        rel = (1 + (rel - 1) * 0.7) * tone * (1 - 0.34 * joint[:, :, None])
        ao = ao * (1 - 0.45 * joint[:, :, None])
        rough = np.clip(rough * 0.95 + 0.1 * joint[:, :, None], 0, 1)
    nor /= np.linalg.norm(nor, axis=2, keepdims=True)
    nor[:, :, 1] *= -1                                                        # Unreal: DirectX normals
    over = float((rel * GAIN > 1).mean())
    kit.write_png(np.clip(srgb(np.clip(rel * GAIN, 0, 1)), 0, 1).astype(np.float32), os.path.join(OUT, f"{name}_BaseColor.png"))
    kit.write_png((nor * 0.5 + 0.5).astype(np.float32), os.path.join(OUT, f"{name}_Normal.png"))
    kit.write_png(np.concatenate([ao, rough, np.zeros_like(ao)], 2).astype(np.float32), os.path.join(OUT, f"{name}_ORM.png"))
    print(f"[walls] {name}: {size} px over {metres[0]:.2f} x {metres[1]:.2f} m, mean {rel.mean():.3f}, clipped {over:.4%}")


if __name__ == "__main__":
    a = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    masters = a[a.index("--masters") + 1] if "--masters" in a else kit.KIT
    os.makedirs(OUT, exist_ok=True)
    for w in (a[a.index("--only") + 1].split(",") if "--only" in a else WALLS):
        build(w, masters)
    with open(os.path.join(OUT, "walls.json"), "w", encoding="utf-8") as f:
        json.dump({"gain": GAIN, "walls": {k: {"metres": list(v[1]), "from": v[0]} for k, v in WALLS.items()}}, f, indent=1)
