"""Wall and roof textures of the city buildings for Unreal, from the CC0 Poly Haven masters of the kit (docs/kit.md; ledgers in assets_source/masters/kit/<id>/).

    blender -b --factory-startup -P tools/ue5/build_facade_textures.py [-- --masters <folder with the kit masters>] [--only brick,stone,roof_tiles,rooms]

-> ue5/Import/Cities/_shared/walls/<wall>_{BaseColor,Normal,ORM}.png and walls.json (metres one repeat covers)
   ue5/Import/Cities/_shared/roofs/<roof>_{BaseColor,Normal,ORM}.png and roofs.json (glass, floodlit iron and upright faces need no picture of their own)
   ue5/Import/Cities/_shared/rooms/room_atlas.png: the browser's own picture of the rooms behind upper windows, as PNG

A building's colour is its own (vertex colour of the wall mesh), so BaseColor holds only the material's light and dark: its linear value is
colour / mean colour * GAIN, and the Unreal material multiplies by 1 / GAIN. The browser does the same (web/src/scene/nyc/facade.ts cityScan).
Cut stone has no scan of its own: joints and block tones are drawn here over the fine plaster's grain, in the browser's block size.
The same goes for roofs: the clay tiles are a scan; slates, standing-seam sheets and felt strips are drawn in the browser's sizes (facade.ts roofGraph) over a scan's grain.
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
    "plaster": ("plastered_wall", (2.6, 2.6), 0.4, 4096),
    "panel": ("plastered_wall", (3.2, 3.2), 0.0, 2048),
    "stone": ("plastered_wall", (4 / 0.9, 8 / 2.2), 0.3, 4096),      # 4 blocks of 1.11 m by 8 courses of 0.45 m
}
ROOFS_OUT = os.path.join(OUT, "..", "roofs")
# roof: (scan, metres one repeat covers, repeats of the scan in it, how much of the scan's own hue stays, size)
ROOFS = {
    "tiles": ("clay_roof_tiles_02", (3.5, 3.5), 1, 0.35, 4096),
    "slate": ("brushed_concrete", (2.4, 2.64), 1, 0.0, 4096),        # 8 slates of 0.30 m by 12 courses of 0.22 m
    "metal": ("painted_concrete_02", (4.0, 4.0), 1, 0.0, 4096),      # 8 sheets of 0.50 m between standing seams
    "flat": ("clean_asphalt", (4.0, 4.0), 2, 0.0, 4096),             # bitumen felt, strips 1 m wide
}
lin = lambda s: np.where(s <= 0.04045, s / 12.92, ((s + 0.055) / 1.055) ** 2.4)
srgb = lambda v: np.where(v <= 0.0031308, v * 12.92, 1.055 * np.maximum(v, 1e-9) ** (1 / 2.4) - 0.055)


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def read_scan(masters, scan, hue, size, times=1):
    """relative light and dark, normal (OpenGL), roughness and occlusion of a scan"""
    folder = os.path.join(masters, scan)
    files = os.listdir(folder)
    load = lambda tag, ch: np.tile(kit.resize_arr(kit.read_float(kit.find_map(folder, files, tag), ch)[0], size // times), (times, times, 1))
    col = lin(load("Diffuse", 3))
    light = (col @ np.array([0.3, 0.5, 0.2], np.float32))[:, :, None]
    rel = light / light.mean() * (1 - hue) + col / col.mean((0, 1)) * hue
    return rel, load("nor_gl", 3) * 2 - 1, load("Rough", 1), load("AO", 1)


def write(out, name, rel, nor, orm, metres):
    nor /= np.linalg.norm(nor, axis=2, keepdims=True)
    nor[:, :, 1] *= -1                                                        # Unreal: DirectX normals
    over = float((rel * GAIN > 1).mean())
    kit.write_png(np.clip(srgb(np.clip(rel * GAIN, 0, 1)), 0, 1).astype(np.float32), os.path.join(out, f"{name}_BaseColor.png"))
    kit.write_png((nor * 0.5 + 0.5).astype(np.float32), os.path.join(out, f"{name}_Normal.png"))
    kit.write_png(np.clip(np.concatenate(orm, 2), 0, 1).astype(np.float32), os.path.join(out, f"{name}_ORM.png"))
    print(f"[textures] {name}: {rel.shape[0]} px over {metres[0]:.2f} x {metres[1]:.2f} m, mean {rel.mean():.3f}, clipped {over:.4%}")


def build(name, masters):
    scan, metres, hue, size = WALLS[name]
    rel, nor, rough, ao = read_scan(masters, scan, hue, size)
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
    write(OUT, name, rel, nor, [ao, rough, np.zeros_like(ao)], metres)


def build_roof(name, masters):
    """v runs up the slope: the top row of the picture is nearest the ridge."""
    scan, metres, times, hue, size = ROOFS[name]
    rel, nor, rough, ao = read_scan(masters, scan, hue, size, times)
    rng = np.random.default_rng(5)
    x, y = np.meshgrid((np.arange(size) + 0.5) / size * metres[0], (1 - (np.arange(size) + 0.5) / size) * metres[1])       # metres, y upwards
    height = np.zeros_like(x)                                                 # metres above the roof's plane
    if name == "slate":
        w, h, n, m = 0.30, 0.22, 8, 12
        row = np.minimum((y / h).astype(int), m - 1)
        u = x / w + 0.5 * (row % 2)
        col = np.floor(u).astype(int) % n
        up, side = y - row * h, np.minimum(u % 1, 1 - u % 1) * w              # metres above the slate's lower edge, and to the joint beside it
        ox, oy = rng.integers(0, size, (2, m, n))                             # every slate is cut from another place of the scan
        j, i = np.mgrid[0:size, 0:size]
        rel = 1 + (rel[(j + oy[row, col]) % size, (i + ox[row, col]) % size] - 1) * 0.4
        gap = 1 - smooth(0.0015, 0.005, side)
        low = 1 - smooth(0.0, 0.012, up)                                      # the edge's own shade on the course below falls just under it
        shade = smooth(h - 0.018, h, up)
        tone = (1 + rng.uniform(-0.13, 0.13, (m, n)))[row, col][:, :, None]
        rel = rel * tone * (1 - 0.6 * np.maximum(gap, shade)[:, :, None]) * (1 + 0.12 * low[:, :, None])
        tilt = rng.uniform(-0.0012, 0.0012, (m, n))[row, col]
        height = 0.007 * (1 - up / h) + tilt * ((u % 1) - 0.5) - 0.004 * gap
        nor = nor * np.array([0.35, 0.35, 1], np.float32)
        rough = np.clip(0.55 + (rough - rough.mean()) * 0.6 + 0.2 * gap[:, :, None], 0, 1)
        ao = 1 - 0.5 * np.maximum(gap, shade)[:, :, None]
        metal = np.zeros_like(ao)
    elif name == "metal":
        s = (x / 0.5) % 1                                                     # the seam stands in the middle: no cut through it at the picture's edge
        d, sheet = np.abs(s - 0.5) * 0.5, (np.floor(x / 0.5 + 0.5).astype(int)) % 8
        seam = 1 - smooth(0.007, 0.012, d)
        rel = 1 + (rel - 1) * 0.8
        rel = rel * (1 + rng.uniform(-0.05, 0.05, 8))[sheet][:, :, None] * (1 - 0.22 * (smooth(0.05, 0.012, d) * (1 - seam))[:, :, None]) * (1 + 0.2 * seam[:, :, None])
        cross = np.zeros_like(x)                                              # a flat cross joint now and then
        for k in range(8):
            for at in rng.uniform(0.2, 3.8, 1):
                cross += (sheet == k) * (1 - smooth(0.002, 0.006, np.abs(y - at))) * (1 - seam)
        rel = rel * (1 - 0.3 * cross[:, :, None])
        pan = rng.uniform(0.6, 1.4, 8)[sheet] * 0.0012 * np.sin(2 * np.pi * (y / 4 * rng.integers(2, 5, 8)[sheet] + rng.random(8)[sheet])) * np.sin(np.pi * np.minimum(d * 4, 1))   # thin sheet never lies quite flat
        height = 0.02 * seam + pan - 0.0015 * cross
        nor = nor * np.array([0.3, 0.3, 1], np.float32)
        rough = np.clip(0.38 + (rough - rough.mean()) * 0.8 + 0.1 * cross[:, :, None], 0, 1)
        ao = 1 - 0.35 * (smooth(0.05, 0.012, d) * (1 - seam))[:, :, None]
        metal = np.ones_like(ao)
    elif name == "flat":
        strip = np.minimum(y.astype(int), 3)
        up = y - strip
        lap = (1 - smooth(0.0, 0.10, up)) * smooth(0.0, 0.004, up)            # the overlap: 10 cm, a thumb of bitumen along its edge
        bead = np.exp(-((up - 0.10) / 0.006) ** 2)
        end = np.array([0.7, 2.9, 1.8, 3.6])[strip]
        joint = np.exp(-(np.minimum(np.abs(x - end), 4 - np.abs(x - end)) / 0.006) ** 2)
        rel = 1 + (rel - 1) * 1.15
        rel = rel * (1 + np.array([-0.05, 0.03, -0.01, 0.05]))[strip][:, :, None] * (1 - 0.42 * np.maximum(bead, joint)[:, :, None])
        height = 0.004 * lap + 0.002 * np.maximum(bead, joint)
        rough = np.clip(rough * 0.35 + 0.6 - 0.25 * np.maximum(bead, joint)[:, :, None], 0, 1)
        metal = np.zeros_like(ao)
    else:
        metal = np.zeros_like(ao)
    if height.any():
        gx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) / (2 * metres[0] / size)
        gy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) / (2 * metres[1] / size)
        nor[:, :, 0] -= np.clip(gx, -1.5, 1.5)
        nor[:, :, 1] += np.clip(gy, -1.5, 1.5)
    rel = rel / rel.mean()                                                    # the roof's colour stays the building's
    write(ROOFS_OUT, name, rel, nor, [ao, rough, metal], metres)


def room_atlas():
    """Unreal reads no WebP"""
    src = os.path.join(kit.ROOT, "web", "public", "assets", "cities", "room_atlas.webp")
    px, size = kit.read_float(src, 3)
    kit.write_png(px, os.path.join(OUT, "..", "rooms", "room_atlas.png"))
    print(f"[textures] room atlas {size[0]} x {size[1]}")


if __name__ == "__main__":
    a = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    masters = a[a.index("--masters") + 1] if "--masters" in a else kit.KIT
    for folder in (OUT, ROOFS_OUT):
        os.makedirs(folder, exist_ok=True)
    for w in (a[a.index("--only") + 1].split(",") if "--only" in a else [*WALLS, *(f"roof_{r}" for r in ROOFS), "rooms"]):
        if w == "rooms":
            room_atlas()
        elif w.startswith("roof_"):
            build_roof(w[5:], masters)
        else:
            build(w, masters)
    with open(os.path.join(OUT, "walls.json"), "w", encoding="utf-8") as f:
        json.dump({"gain": GAIN, "walls": {k: {"metres": list(v[1]), "from": v[0]} for k, v in WALLS.items()}}, f, indent=1)
    with open(os.path.join(ROOFS_OUT, "roofs.json"), "w", encoding="utf-8") as f:
        json.dump({"gain": GAIN, "roofs": {k: {"metres": list(v[1]), "from": v[0]} for k, v in ROOFS.items()}}, f, indent=1)
