#!/usr/bin/env python3
"""New York buildings: real NYC footprints -> per-tile LOD0 (`bld.glb`), LOD1 (`far.glb`) and colliders (`col.json`). Contract: docs/nyc_tiles.md,
details and numbers: docs/nyc_buildings.md.

    python3 tools/nyc/buildings.py --box -3 4 -4 6        # tiles ix -3..4, iy -4..6 (Midtown test box)
    python3 tools/nyc/buildings.py --all                  # every tile that owns a building
    python3 tools/nyc/buildings.py --tiles -1,-5 0,0      # explicit tiles

Every building is emitted ONLY in the tile that contains its footprint centroid, whole (it may stick out of the tile by its own extent).
Walls: material `facade`, UV = (metres along the wall, metres up), COLOR_0 = wall tint with alpha = baked AO, `_BLD` = (seed, floors, kind, era).
Roof tops, parapets, cornices, mechanical boxes, water tanks, spires: material `roof` (COLOR_0 tint, alpha = AO, UV metres).
"""
import argparse, json, math, os, subprocess, sys, time, zlib
from multiprocessing import Pool

import numpy as np
import mapbox_earcut
import shapely
from shapely.geometry import Polygon
from shapely.geometry.polygon import orient

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tilelib as tl
from tilelib import Mesh
import s3d
import landmarks3d
import landmark_models
import landmark_halls

TRI_BUDGET = 60000
FLOOR_H = [3.4, 3.6, 4.0, 4.1, 4.2, 4.0, 4.0]     # metres per floor by kind (facade.ts uses the same table); 6 = monument
MONUMENT_CODES = {"church", "cathedral", "chapel", "basilica", "mosque", "temple", "shrine", "synagogue", "monastery",
                  "castle", "bell_tower", "monument", "triumphal_arch", "fort"}
# landmarks: matched to the real footprint (by bbl or by the tallest footprint near a point). tiers: (fraction of roof height, inset as a fraction of
# the footprint's inscribed radius); spire = metres above the roof.
LANDMARKS = [      # (the other famous towers: landmark_towers.py)
    dict(name="Penn Station / Madison Square Garden", at=(-676, -822), r=80, hmin=20, hmax=120, spire=0.0, tint=(0.38, 0.38, 0.40), tiers=[(1.0, 0.0)]),
]


# ----------------------------------------------------------------------------------------------------------------- geometry helpers
class Acc:
    """Vertex/index accumulator for one material."""
    def __init__(self, material):
        self.material = material
        self.p, self.n, self.uv, self.c, self.b, self.i = [], [], [], [], [], []
        self.nv = 0

    def add(self, pos, idx, nrm, uv, col, bld=None):
        k = len(pos)
        self.p.append(np.asarray(pos, np.float64)); self.n.append(np.asarray(nrm, np.float32)); self.uv.append(np.asarray(uv, np.float32))
        self.c.append(np.asarray(col, np.float32))
        if bld is not None:
            self.b.append(np.broadcast_to(np.asarray(bld, np.float32), (k, 4)))
        self.i.append(np.asarray(idx, np.int64).reshape(-1, 3) + self.nv)
        self.nv += k

    @property
    def tris(self):
        return sum(len(i) for i in self.i)

    def mesh(self, with_bld):
        if not self.i:
            return None
        uv = np.round(np.concatenate(self.uv) * 16.0) / 16.0     # 6 cm grid: float mantissas with trailing zeros compress ~2x better under meshopt
        return Mesh(self.material, np.concatenate(self.p), np.concatenate(self.i), np.concatenate(self.n), uv,
                    np.concatenate(self.c), {"BLD": np.concatenate(self.b)} if with_bld else {})


def rgba(rgb, a, k):
    c = np.empty((k, 4), np.float32)
    c[:, :3] = rgb; c[:, 3] = a
    return c


def ring_arr(ring):
    return np.asarray(ring.coords, np.float64)


def walls(acc, ring, levels, rgb, bld=None, min_edge=0.03):
    """Vertical quads along one ring (closed coordinate array; exterior CCW / holes CW so that the outward normal is (dy,-dx)).
    levels = [(z, ao), ...] ascending; one quad row per consecutive pair. UV = (cumulative metres along the ring, z)."""
    a, b = ring[:-1], ring[1:]
    d = b - a
    L = np.hypot(d[:, 0], d[:, 1])
    u0 = np.concatenate([[0.0], np.cumsum(L)])[:-1]
    k = L > min_edge
    a, b, d, L, u0 = a[k], b[k], d[k], L[k], u0[k]
    E = len(a)
    if E == 0:
        return
    nrm = np.zeros((E, 3), np.float32)
    nrm[:, 0] = d[:, 1] / L; nrm[:, 1] = -d[:, 0] / L
    base = np.arange(E) * 4
    idx = np.stack([base, base + 1, base + 2, base, base + 2, base + 3], axis=1).reshape(-1, 3)
    for (z0, a0), (z1, a1) in zip(levels[:-1], levels[1:]):
        if z1 - z0 < 1e-3:
            continue
        pos = np.zeros((E, 4, 3)); uv = np.zeros((E, 4, 2)); col = np.zeros((E, 4, 4), np.float32)
        pos[:, 0, :2] = a; pos[:, 1, :2] = b; pos[:, 2, :2] = b; pos[:, 3, :2] = a
        pos[:, :2, 2] = z0; pos[:, 2:, 2] = z1
        uv[:, 0, 0] = u0; uv[:, 1, 0] = u0 + L; uv[:, 2, 0] = u0 + L; uv[:, 3, 0] = u0
        uv[:, :2, 1] = z0; uv[:, 2:, 1] = z1
        col[..., :3] = rgb; col[:, :2, 3] = a0; col[:, 2:, 3] = a1
        acc.add(pos.reshape(-1, 3), idx, np.repeat(nrm, 4, axis=0), uv.reshape(-1, 2), col.reshape(-1, 4), bld)


def parts(g):
    if g is None or g.is_empty:
        return []
    if isinstance(g, Polygon):
        return [g]
    out = []
    for p in getattr(g, "geoms", []):
        out += parts(p)
    return out


def triangulate(poly):
    rings = [ring_arr(poly.exterior)] + [ring_arr(r) for r in poly.interiors]
    verts = np.vstack([r[:-1] for r in rings])
    ends = np.cumsum([len(r) - 1 for r in rings]).astype(np.uint32)
    tri = np.asarray(mapbox_earcut.triangulate_float64(verts, ends), np.int64).reshape(-1, 3)
    return verts, tri


def cap(acc, poly, z, rgb, ao=1.0, up=True):
    """Horizontal face of a polygon (with holes) at height z. UV = (x, y) metres."""
    for p in parts(poly):
        if p.area < 0.05:
            continue
        verts, tri = triangulate(p)
        if len(tri) == 0:
            continue
        a, b, c = verts[tri[:, 0]], verts[tri[:, 1]], verts[tri[:, 2]]
        sa = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
        flip = (sa < 0) if up else (sa > 0)
        tri = tri.copy(); tri[flip] = tri[flip][:, [0, 2, 1]]
        pos = np.column_stack([verts, np.full(len(verts), z)])
        nrm = np.zeros((len(verts), 3), np.float32); nrm[:, 2] = 1.0 if up else -1.0
        acc.add(pos, tri, nrm, verts, rgba(rgb, ao, len(verts)))


def box(acc, cx, cy, z0, sx, sy, sz, yaw, rgb):
    """Box rotated by yaw about its centre: 4 sides + top."""
    c, s = math.cos(yaw), math.sin(yaw)
    hx, hy = sx / 2, sy / 2
    pts = [(cx + x * c - y * s, cy + x * s + y * c) for x, y in ((-hx, -hy), (hx, -hy), (hx, hy), (-hx, hy))]
    walls(acc, np.array(pts + [pts[0]]), [(z0, 0.85), (z0 + sz, 1.0)], rgb)
    cap(acc, Polygon(pts), z0 + sz, np.clip(rgb * 1.15, 0, 1), 1.0)


def cylinder(acc, cx, cy, z0, r, h, rgb, n=10, r_top=None, cone_to=None):
    """Smooth-shaded cylinder/frustum with a closed top, or a conical roof (cone_to = apex height above the rim)."""
    r_top = r if r_top is None else r_top
    ang = np.linspace(0, 2 * np.pi, n, endpoint=False)
    ca, sa = np.cos(ang), np.sin(ang)
    k = np.arange(n); k2 = (k + 1) % n
    p0 = np.column_stack([cx + r * ca, cy + r * sa, np.full(n, z0)])
    p1 = np.column_stack([cx + r_top * ca, cy + r_top * sa, np.full(n, z0 + h)])
    nrm = np.column_stack([np.concatenate([ca, ca]), np.concatenate([sa, sa]), np.zeros(2 * n)])
    uv = np.column_stack([np.concatenate([ang * r, ang * r]), np.concatenate([np.full(n, z0), np.full(n, z0 + h)])])
    col = np.vstack([rgba(rgb, 0.8, n), rgba(rgb, 1.0, n)])
    idx = np.concatenate([np.stack([k, k2, n + k2], 1), np.stack([k, n + k2, n + k], 1)])
    acc.add(np.vstack([p0, p1]), idx, nrm, uv, col)
    if cone_to is not None:
        base = np.column_stack([cx + r_top * 1.15 * ca, cy + r_top * 1.15 * sa, np.full(n, z0 + h)])
        pos = np.vstack([base, [[cx, cy, z0 + h + cone_to]]])
        nr = np.column_stack([ca, sa, np.full(n, r_top * 1.15 / max(cone_to, 0.1))]); nr /= np.linalg.norm(nr, axis=1, keepdims=True)
        acc.add(pos, np.stack([k, k2, np.full(n, n)], 1), np.vstack([nr, [[0, 0, 1]]]), pos[:, :2], rgba(rgb * 0.8, 1.0, n + 1))
    else:
        top = np.vstack([p1, [[cx, cy, z0 + h]]])
        nr = np.zeros((n + 1, 3)); nr[:, 2] = 1
        acc.add(top, np.stack([k, k2, np.full(n, n)], 1), nr, top[:, :2], rgba(rgb * 1.1, 1.0, n + 1))


# ----------------------------------------------------------------------------------------------------------------- classification
def hash01(s):
    return (zlib.crc32(s.encode()) & 0xFFFFFF) / float(0x1000000)


def classify(h, area, year, rng):
    """kind 0 walk-up, 1 mid-rise, 2 office, 3 glass tower, 4 industrial/loft (landmark = 5 is set by the landmark match)."""
    y = year if year > 1700 else 1930
    if h >= 100:
        return 3 if (y >= 1985 and rng.random() < 0.72) else 2
    if h >= 45:
        if y >= 1990 and rng.random() < 0.5:
            return 3
        if y >= 1950:
            return 2 if rng.random() < 0.7 else 1
        return 2 if (area > 500 and rng.random() < 0.6) else 1
    if h >= 22:
        if y < 1945:
            if area > 650:
                return 4
            if h < 27 and area < 320:
                return 0
            return 1
        return 2 if (area > 1800 and rng.random() < 0.5) else 1
    if area > 900 or (h < 10 and area > 450):
        return 4
    return 0


# wall tints (linear RGB) per kind
PALETTE = {
    0: [(0.42, 0.16, 0.11), (0.34, 0.14, 0.10), (0.30, 0.20, 0.14), (0.46, 0.34, 0.22), (0.27, 0.15, 0.12), (0.50, 0.48, 0.42), (0.38, 0.22, 0.15)],
    1: [(0.46, 0.34, 0.23), (0.40, 0.15, 0.11), (0.52, 0.47, 0.38), (0.50, 0.40, 0.20), (0.36, 0.28, 0.22), (0.44, 0.40, 0.36)],
    2: [(0.50, 0.47, 0.42), (0.38, 0.38, 0.39), (0.14, 0.17, 0.21), (0.46, 0.40, 0.32), (0.26, 0.27, 0.29), (0.55, 0.53, 0.48)],
    3: [(0.07, 0.15, 0.20), (0.06, 0.08, 0.11), (0.17, 0.21, 0.25), (0.12, 0.10, 0.08), (0.09, 0.18, 0.16), (0.10, 0.13, 0.20)],
    4: [(0.33, 0.13, 0.09), (0.30, 0.20, 0.14), (0.28, 0.29, 0.28), (0.42, 0.30, 0.18), (0.36, 0.34, 0.30)],
    5: [(0.50, 0.47, 0.40)],
}


# other cities (tools/nyc/cities.json `style`): their own materials by kind; same luminance range as New York's so the
# night grade and the facade shader read them the same way
CITY_PALETTES = {
    # London: yellow-grey stock brick, red brick, Portland stone, white stucco terraces; offices in stone and dark glass
    "london": {0: [(0.44, 0.37, 0.27), (0.40, 0.33, 0.24), (0.42, 0.17, 0.12), (0.62, 0.60, 0.53), (0.66, 0.64, 0.58)],
               1: [(0.60, 0.58, 0.51), (0.55, 0.52, 0.45), (0.44, 0.37, 0.27), (0.42, 0.18, 0.13), (0.64, 0.62, 0.56)],
               2: [(0.58, 0.56, 0.50), (0.50, 0.49, 0.46), (0.34, 0.35, 0.36), (0.20, 0.22, 0.24)],
               4: [(0.40, 0.18, 0.13), (0.44, 0.37, 0.27), (0.36, 0.34, 0.31)]},
    # Paris: Lutetian limestone (warm cream), a few brick and render
    "paris": {0: [(0.64, 0.57, 0.45), (0.60, 0.54, 0.43), (0.67, 0.61, 0.50), (0.58, 0.52, 0.42)],
              1: [(0.66, 0.59, 0.47), (0.62, 0.56, 0.45), (0.69, 0.63, 0.52), (0.60, 0.55, 0.46), (0.56, 0.50, 0.40)],
              2: [(0.64, 0.58, 0.48), (0.55, 0.53, 0.49), (0.40, 0.40, 0.40)],
              4: [(0.52, 0.44, 0.34), (0.56, 0.50, 0.40), (0.50, 0.47, 0.42)]},
    # Tokyo: white and grey tile, beige render, dark metal, lots of curtain wall
    "tokyo": {0: [(0.62, 0.61, 0.58), (0.55, 0.54, 0.52), (0.58, 0.52, 0.44), (0.46, 0.44, 0.42), (0.66, 0.64, 0.60)],
              1: [(0.60, 0.59, 0.56), (0.52, 0.50, 0.47), (0.56, 0.50, 0.42), (0.38, 0.38, 0.39), (0.64, 0.62, 0.58)],
              2: [(0.56, 0.56, 0.55), (0.44, 0.45, 0.46), (0.26, 0.27, 0.29), (0.60, 0.58, 0.54)],
              4: [(0.48, 0.47, 0.45), (0.40, 0.40, 0.41)]},
    # Los Angeles: stucco, terracotta, art-deco stone downtown, blue-green glass towers
    "losangeles": {0: [(0.64, 0.55, 0.42), (0.60, 0.48, 0.36), (0.66, 0.62, 0.54), (0.54, 0.36, 0.26)],
                   1: [(0.62, 0.56, 0.46), (0.58, 0.52, 0.42), (0.52, 0.34, 0.24), (0.64, 0.60, 0.52)],
                   2: [(0.60, 0.57, 0.50), (0.52, 0.50, 0.46), (0.30, 0.32, 0.33)],
                   4: [(0.50, 0.32, 0.22), (0.56, 0.50, 0.40), (0.42, 0.40, 0.37)]},
    # Chicago: red and brown brick, cream terracotta, Indiana limestone; granite and dark glass towers in the Loop
    "chicago": {0: [(0.40, 0.17, 0.12), (0.34, 0.20, 0.14), (0.46, 0.34, 0.23), (0.30, 0.16, 0.12)],
                1: [(0.58, 0.52, 0.42), (0.62, 0.56, 0.46), (0.42, 0.18, 0.13), (0.50, 0.44, 0.34)],
                2: [(0.56, 0.53, 0.47), (0.40, 0.39, 0.38), (0.24, 0.25, 0.27), (0.60, 0.56, 0.48)],
                4: [(0.36, 0.16, 0.11), (0.42, 0.30, 0.20), (0.34, 0.33, 0.31)]},
    # Miami: white and pastel stucco (Art Deco pinks, mints, yellows), white concrete condo towers, blue glass
    "miami": {0: [(0.68, 0.66, 0.62), (0.66, 0.52, 0.50), (0.56, 0.64, 0.58), (0.68, 0.62, 0.46), (0.60, 0.62, 0.66)],
              1: [(0.66, 0.65, 0.62), (0.62, 0.60, 0.56), (0.64, 0.54, 0.50), (0.58, 0.62, 0.60)],
              2: [(0.66, 0.66, 0.64), (0.56, 0.58, 0.60), (0.30, 0.36, 0.40), (0.62, 0.60, 0.56)],
              4: [(0.58, 0.56, 0.52), (0.50, 0.50, 0.48)]},
    # Toronto: Victorian red / buff brick low-rise, precast concrete, green and black glass towers
    "toronto": {0: [(0.42, 0.18, 0.13), (0.50, 0.40, 0.28), (0.36, 0.20, 0.15), (0.56, 0.50, 0.40)],
                1: [(0.46, 0.22, 0.16), (0.56, 0.54, 0.50), (0.52, 0.44, 0.32), (0.46, 0.45, 0.43)],
                2: [(0.52, 0.52, 0.50), (0.24, 0.30, 0.30), (0.20, 0.22, 0.25), (0.58, 0.56, 0.52)],
                4: [(0.40, 0.20, 0.14), (0.44, 0.42, 0.40)]},
    # Berlin: Gründerzeit plaster (ochre, grey, beige), sandstone, GDR concrete panels, glass at Potsdamer Platz
    "berlin": {0: [(0.60, 0.54, 0.42), (0.54, 0.52, 0.48), (0.62, 0.50, 0.36), (0.48, 0.46, 0.43)],
               1: [(0.62, 0.56, 0.44), (0.56, 0.54, 0.50), (0.52, 0.42, 0.32), (0.60, 0.58, 0.54), (0.46, 0.44, 0.42)],
               2: [(0.56, 0.55, 0.52), (0.44, 0.45, 0.46), (0.26, 0.28, 0.30), (0.58, 0.52, 0.42)],
               4: [(0.48, 0.46, 0.43), (0.42, 0.30, 0.22), (0.52, 0.50, 0.46)]},
    # Barcelona: Eixample sandstone and ochre render, modernista stone, Gothic Quarter dark stone
    "barcelona": {0: [(0.62, 0.52, 0.38), (0.58, 0.48, 0.34), (0.64, 0.58, 0.46), (0.52, 0.42, 0.32)],
                  1: [(0.64, 0.56, 0.42), (0.60, 0.50, 0.36), (0.66, 0.60, 0.48), (0.56, 0.46, 0.34), (0.60, 0.42, 0.30)],
                  2: [(0.62, 0.58, 0.50), (0.52, 0.50, 0.46), (0.28, 0.30, 0.32)],
                  4: [(0.46, 0.40, 0.32), (0.52, 0.36, 0.26)]},
    # Amsterdam: dark red-brown and near-black canal-house brick, white trim, a few rendered fronts
    "amsterdam": {0: [(0.30, 0.14, 0.10), (0.24, 0.13, 0.10), (0.36, 0.18, 0.13), (0.18, 0.12, 0.10), (0.56, 0.54, 0.50)],
                  1: [(0.32, 0.15, 0.11), (0.26, 0.14, 0.11), (0.40, 0.22, 0.15), (0.58, 0.56, 0.52)],
                  2: [(0.46, 0.42, 0.38), (0.36, 0.36, 0.37), (0.26, 0.28, 0.30)],
                  4: [(0.30, 0.16, 0.12), (0.38, 0.30, 0.24)]},
    # Singapore: white and cream concrete, pastel shophouses (Chinatown), glass and steel CBD towers
    "singapore": {0: [(0.66, 0.64, 0.58), (0.64, 0.54, 0.46), (0.56, 0.62, 0.58), (0.66, 0.60, 0.44), (0.62, 0.50, 0.48)],
                  1: [(0.66, 0.65, 0.62), (0.62, 0.60, 0.54), (0.58, 0.58, 0.56)],
                  2: [(0.64, 0.64, 0.62), (0.52, 0.54, 0.56), (0.28, 0.34, 0.38), (0.60, 0.58, 0.54)],
                  4: [(0.56, 0.56, 0.54), (0.48, 0.48, 0.47)]},
    # Melbourne: bluestone, sandstone and red brick in the Hoddle grid, glass towers on Collins and Southbank
    "melbourne": {0: [(0.30, 0.30, 0.31), (0.58, 0.50, 0.38), (0.40, 0.18, 0.13), (0.52, 0.44, 0.34)],
                  1: [(0.56, 0.48, 0.36), (0.34, 0.34, 0.35), (0.44, 0.22, 0.16), (0.60, 0.56, 0.48)],
                  2: [(0.54, 0.54, 0.52), (0.36, 0.38, 0.40), (0.22, 0.24, 0.27), (0.58, 0.52, 0.42)],
                  4: [(0.32, 0.32, 0.33), (0.42, 0.22, 0.16)]},
    # Madrid: cream and ochre stone, white render, neo-Mudejar red brick, granite plinths
    "madrid": {0: [(0.64, 0.58, 0.46), (0.66, 0.62, 0.54), (0.46, 0.22, 0.15), (0.60, 0.50, 0.36)],
               1: [(0.66, 0.60, 0.48), (0.62, 0.56, 0.44), (0.68, 0.64, 0.56), (0.50, 0.26, 0.18), (0.56, 0.52, 0.46)],
               2: [(0.64, 0.60, 0.52), (0.52, 0.52, 0.50), (0.30, 0.32, 0.34)],
               4: [(0.48, 0.28, 0.20), (0.54, 0.50, 0.44)]},
    # San Francisco: painted Victorians (cream, sage, slate blue, dusty rose), white stucco, granite and glass downtown
    "sanfrancisco": {0: [(0.66, 0.62, 0.52), (0.50, 0.56, 0.48), (0.46, 0.52, 0.60), (0.64, 0.50, 0.50), (0.68, 0.66, 0.62)],
                     1: [(0.66, 0.64, 0.60), (0.60, 0.56, 0.48), (0.54, 0.58, 0.60), (0.62, 0.52, 0.46)],
                     2: [(0.58, 0.56, 0.52), (0.46, 0.46, 0.46), (0.24, 0.27, 0.30), (0.62, 0.58, 0.50)],
                     4: [(0.46, 0.30, 0.22), (0.50, 0.48, 0.44)]},
    # Lisbon: pastel render (ochre, rose, pale yellow, white), azulejo-tiled fronts, terracotta roofs read from above
    "lisbon": {0: [(0.68, 0.58, 0.38), (0.66, 0.52, 0.48), (0.68, 0.64, 0.46), (0.66, 0.64, 0.60), (0.46, 0.54, 0.60)],
               1: [(0.66, 0.60, 0.44), (0.64, 0.54, 0.50), (0.68, 0.66, 0.60), (0.50, 0.56, 0.60), (0.62, 0.48, 0.36)],
               2: [(0.64, 0.62, 0.56), (0.52, 0.52, 0.50), (0.30, 0.32, 0.34)],
               4: [(0.52, 0.40, 0.30), (0.56, 0.52, 0.46)]},
    # Seoul (Gangnam): grey and white concrete, beige tile, dark glass office towers on Teheran-ro
    "seoul": {0: [(0.58, 0.57, 0.54), (0.52, 0.50, 0.46), (0.60, 0.56, 0.48), (0.46, 0.45, 0.44)],
              1: [(0.60, 0.59, 0.56), (0.54, 0.52, 0.48), (0.58, 0.54, 0.46), (0.42, 0.42, 0.43)],
              2: [(0.56, 0.56, 0.55), (0.40, 0.42, 0.44), (0.22, 0.24, 0.27), (0.58, 0.56, 0.52)],
              4: [(0.48, 0.47, 0.45), (0.40, 0.40, 0.41)]},
    # Crete (Sfakia / Imbros): whitewashed Cretan plaster, warm cream/ochre stucco, pale mountain limestone
    "crete": {0: [(0.74, 0.73, 0.70), (0.70, 0.66, 0.58), (0.66, 0.60, 0.48), (0.62, 0.58, 0.50)],
              1: [(0.72, 0.70, 0.66), (0.68, 0.63, 0.54), (0.64, 0.56, 0.46)],
              2: [(0.70, 0.68, 0.64), (0.62, 0.58, 0.50)],
              4: [(0.58, 0.54, 0.46), (0.64, 0.60, 0.52)]},
}
# typical construction year by city (OSM rarely has start_date): spread around it per building
CITY_YEAR = {"london": (1885, 45), "paris": (1868, 25), "tokyo": (1988, 18), "losangeles": (1955, 30),
             "chicago": (1925, 32), "miami": (1990, 18), "toronto": (1975, 30), "berlin": (1910, 40), "barcelona": (1895, 30),
             "amsterdam": (1780, 70), "singapore": (1992, 16), "melbourne": (1930, 40), "madrid": (1910, 35), "seoul": (1997, 12), "sanfrancisco": (1915, 35), "lisbon": (1790, 60), "crete": (1965, 35)}
OFFICE_CODES = {"office", "commercial", "hotel", "government", "bank"}
HOUSE_CODES = {"house", "terrace", "detached", "semidetached_house", "townhouse", "residential", "apartments"}


def city_year(d, rng):
    y = int(d.get("year") or 0)
    if y > 1700 or tl.CITY_ID not in CITY_YEAR:
        return y
    c, sd = CITY_YEAR[tl.CITY_ID]
    h = float(d["h"])
    if h > 70:                       # towers are recent everywhere
        return int(max(c, 1975) + rng.random() * 45)
    return int(np.clip(c + rng.normal(0, sd), 1700, 2024))


def classify_city(h, area, year, code, rng):
    """Kinds for OSM cities: the building tag helps (offices vs homes); otherwise New York's rules."""
    if code in OFFICE_CODES and h >= 22:
        return 3 if (year >= 1985 and h >= 45 and rng.random() < 0.6) else 2
    if code in ("industrial", "warehouse", "garage", "garages", "service") and h < 30:
        return 4
    if code in HOUSE_CODES and h < 30:
        return 0 if h < 16 else 1
    return classify(h, area, year, rng)


def tint_for(kind, rng):
    pal = CITY_PALETTES.get(tl.CITY.get("style"), {}).get(kind) or PALETTE[kind]
    t = np.array(pal[int(rng.integers(len(pal)))], np.float32)
    return np.clip(t * (0.85 + 0.3 * rng.random()), 0, 1)


# ----------------------------------------------------------------------------------------------------------------- footprints
def clean_polygons(g):
    """Shapely geometry (maybe invalid) -> clean simple polygons (CCW outer, CW holes): make_valid, simplify 0.15 m, drop slivers < 4 m2."""
    try:
        g = shapely.make_valid(g)
    except Exception:
        g = g.buffer(0)
    out = []
    for p in parts(g):
        p = p.simplify(0.15, preserve_topology=True)
        for q in parts(p):
            q = Polygon(q.exterior, [r for r in q.interiors if Polygon(r).area >= 12.0])
            if q.area >= 4.0 and q.is_valid:
                out.append(orient(q, 1.0))
    return out


def inscribed_radius(poly):
    try:
        return float(shapely.maximum_inscribed_circle(poly, 0.3).length)
    except Exception:
        _, w, l, _ = mrr_info(poly)
        return min(w, l) / 2


def mrr_info(poly):
    """(yaw of the long axis, long side, short side, centre) of the minimum rotated rectangle."""
    r = poly.minimum_rotated_rectangle
    xs = np.asarray(r.exterior.coords)
    e0, e1 = xs[1] - xs[0], xs[2] - xs[1]
    l0, l1 = float(np.hypot(*e0)), float(np.hypot(*e1))
    e = e0 if l0 >= l1 else e1
    return math.atan2(e[1], e[0]), max(l0, l1), min(l0, l1), r.centroid.coords[0]


def tier_polys(poly, tiers, inr):
    """[(z_top, polygon)] with each polygon inside the previous one; tiers that vanish are dropped (the previous one is extended)."""
    out, cur = [], poly
    for z, inset in tiers:
        if inset > 0:
            p = poly.buffer(-min(inset, inr * 0.92), join_style=2, mitre_limit=4.0).intersection(cur)
        else:
            p = cur
        if p.is_empty or p.area < 0.12 * poly.area or p.area < 9:
            break
        ps = orient(max(parts(p), key=lambda q: q.area), 1.0)
        out.append((z, ps))
        cur = ps
    return out or [(tiers[-1][0], poly)]


def profile_tiers(h, area, era, inr, kind, rng):
    """Zoning-style setbacks [(z_top, inset_m)], last z == h. Single tier for low buildings."""
    if not ((h >= 60 and area >= 300) or (h >= 45 and area >= 800)):
        return [(h, 0.0)]
    fh = FLOOR_H[kind]
    sw = max(fh * 5, round(rng.uniform(20, 35) / fh) * fh)
    if sw > h * 0.6:
        return [(h, 0.0)]
    step = min(6.5, inr * 0.24)
    if era < 0.45:            # pre-war: wedding cake, 2..4 setbacks
        n = 2 + (h > 120) + (h > 200) + (rng.random() < 0.3)
    elif era < 0.82:          # 1945-1990: street wall + plaza setback
        if rng.random() < 0.4:
            return [(h, 0.0)]
        n = 2 + (h > 140)
    else:                     # modern: slender tower on a podium sometimes
        if rng.random() < 0.55:
            return [(h, 0.0)]
        n = 2
    tiers = [(sw, 0.0)]
    cuts = np.sort(rng.uniform(0.3, 0.9, size=n - 2)) if n > 2 else np.array([])
    zs = [sw + (h - sw) * c for c in cuts] + [h]
    inset = 0.0
    for z in zs:
        inset += step * (rng.uniform(0.7, 1.3) if era < 0.82 else rng.uniform(1.0, 1.8))
        tiers.append((round(z / fh) * fh if z < h else h, inset))
    return tiers


# ----------------------------------------------------------------------------------------------------------------- one building
def match_landmarks(items):
    """items: [(index, polygon, h, id, centroid)] -> {index: landmark}. Real footprints (bbl) or the tallest one near a known point."""
    found = {}
    for lm in LANDMARKS:
        best, bh = None, -1
        for i, poly, h, bid, c in items:
            if "bbl" in lm:
                if bid.startswith(lm["bbl"]) and poly.area > 3000:
                    best = i
                    break
                continue
            if h < lm.get("hmin", 0) or h > lm.get("hmax", 1e9):
                continue
            if math.hypot(c[0] - lm["at"][0], c[1] - lm["at"][1]) <= lm["r"] and h + poly.area * 0.01 > bh:
                best, bh = i, h + poly.area * 0.01
        if best is not None:
            found[best] = lm
    return found


def build_building(A, poly, d, idx, lm, detail, far=False):
    """Emit one building into A = {'facade': Acc, 'roof': Acc}. detail: 2 full, 1 no small props, 0 bare. Returns triangles added."""
    if not far and "_dressed" not in d and d.get("name") in landmark_halls.PALACES.get(tl.CITY_ID, {}) and poly.area > 60:
        c = "#" + "".join(f"{round(255 * min(1, v) ** (1 / 2.2)):02x}" for v in landmark_halls.PALACES[tl.CITY_ID][d["name"]][0])      # the core in the colour of the new stone
        core = {**d, "_dressed": 1, "bc": c, "bm": None}
        if d.get("_parts"): core["_parts"] = [({**p, "bc": c, "bm": None}, q) for p, q in d["_parts"]]
        t = build_building(A, poly, core, idx, lm, detail)
        return t + landmark_halls.dress(A, poly, d["name"], tl.CITY_ID, far, d)
    h = float(d["h"])
    key = f"{d['id']}#{idx}"
    seed01 = hash01(key)
    rng = np.random.default_rng(zlib.crc32(key.encode()))
    year = city_year(d, rng)
    area = poly.area
    kind = 5 if lm is not None else (classify(h, area, year, rng) if tl.CITY_ID == "nyc" else classify_city(h, area, year, d.get("code", ""), rng))
    slender = bool(d.get("name")) and area < 400 and h > 35 and h / math.sqrt(max(area, 1.0)) > 3.5   # a named clock / bell tower
    monument = lm is None and (d.get("code") in MONUMENT_CODES or d.get("mm") in ("tower", "obelisk", "lighthouse") or slender
                               or d.get("tt") in ("bell_tower", "clock", "minaret", "church", "defensive", "watchtower")
                               or d.get("hi") in ("monument", "memorial", "castle", "church", "tower", "city_gate", "fort"))
    if monument:
        kind = 6
    era = float(np.clip(((year if year > 1700 else 1930) - 1900) / 100.0, 0.0, 1.0))
    floors = max(1, int(round(h / FLOOR_H[kind])))
    tint = np.array(lm["tint"], np.float32) if lm else (tint_for(min(kind, 4), rng) if not monument else
                                                        np.array([0.46, 0.42, 0.35], np.float32) * (0.85 + 0.3 * rng.random()))
    bld = np.array([seed01, floors, kind, era], np.float32)
    stone = np.clip(tint * 1.18 + 0.04, 0, 1)
    roofc = np.array([0.075, 0.075, 0.08], np.float32) * (0.8 + 0.5 * rng.random())
    F, R = A["facade"], A["roof"]
    if d.get("_site"):                                # a landmark / attraction at its mapped position (landmark_models.SITES)
        return landmark_models.build(A, d["_site"], far)
    if d.get("name") in landmark_halls.DRESS.get(tl.CITY_ID, {}):
        return landmark_halls.dress(A, poly, d["name"], tl.CITY_ID, far)
    if landmarks3d.match(d, poly) is not None:    # modelled from its real dimensions (a footprint cannot describe it)
        return landmarks3d.build(A, poly, d, far)
    bc = s3d.colour(d.get("bc"))
    if bc is not None and lm is None:
        tint = bc
    fk = s3d.facade_kind(d.get("bm"))
    if fk is not None and lm is None and kind != fk:
        kind = fk
        floors = max(1, int(round(h / FLOOR_H[kind])))
        bld = np.array([seed01, floors, kind, era], np.float32)
    if d.get("_parts"):
        return build_parts(A, d, bld, tint, far)
    shape = (d.get("rs") or "").lower()
    if shape in s3d.PITCHED and lm is None:
        return build_s3d_building(A, poly, d, bld, tint, shape, d.get("rh"), d.get("rl"), d.get("rm"), d.get("rc"), far)
    sr = s3d.style_roof(tl.CITY_ID, h, poly.area, hash01(key + "roof"), bool(shape)) if lm is None and h >= 3 else None
    if sr is not None:
        sshape, smat, rise = sr
        rh = s3d.roof_height(sshape, poly, None, None, rise)
        return build_s3d_building(A, poly, {**d, "h": h + rh}, bld, tint, sshape, rh, None, smat, None, far)
    if far:
        poly = orient(poly.simplify(1.8, preserve_topology=True), 1.0)
        if poly.is_empty or poly.area < 30 or h < 7:      # beyond 500 m a shed is invisible
            return 0
        poly = Polygon(poly.exterior)
    inr = inscribed_radius(poly) if h >= 40 else 0.0
    if lm is not None:
        tiers = [(f * h, i * inr) for f, i in lm["tiers"]]
    elif far and not (h >= 70 and area >= 300):
        tiers = [(h, 0.0)]
    else:
        tiers = profile_tiers(h, area, era, inr, kind, rng)
    tp = tier_polys(poly, tiers, inr)
    tris0 = F.tris + R.tris
    zprev, prev = 0.0, None
    for ti, (z, p) in enumerate(tp):
        if ti == len(tp) - 1:
            z = h
        levels = [(zprev, 1.0 if ti == 0 else 0.9), (z, 1.0)]     # contact AO of the ground tier is done in the shader (from the height v)
        for q in parts(p):
            walls(F, ring_arr(q.exterior), levels, tint, bld)
            if not far:
                for hole in q.interiors:
                    walls(F, ring_arr(hole), levels, tint, bld)
        if prev is not None:
            cap(R, prev.difference(p), zprev, roofc if far else stone, 0.95)     # visible roof of the lower tier
        zprev, prev = z, p
    top_poly = prev
    if far:
        cap(R, top_poly, h, roofc, 1.0)
        return F.tris + R.tris - tris0
    old_flat = kind in (0, 1, 4) and era < 0.42 and h > 9
    z0 = h + 0.004 * seed01
    if old_flat and detail >= 1:       # cornice: a thin stone ledge sticking out of the top
        outer = Polygon(orient(top_poly.buffer(0.22, join_style=2, mitre_limit=3.0), 1.0).exterior)
        cap(R, outer, z0, roofc, 1.0)
        walls(R, ring_arr(outer.exterior), [(h - 0.7, 0.9), (z0, 1.0)], stone)
        cap(R, outer.difference(top_poly), h - 0.7, stone * 0.8, 0.8, up=False)
    else:
        cap(R, top_poly, z0, roofc, 1.0)
        if detail >= 2 and area >= 160 and h < 120 and rng.random() < 0.55:      # parapet
            inner = top_poly.buffer(-0.3, join_style=2, mitre_limit=3.0)
            if not inner.is_empty and inner.area > 10:
                walls(R, ring_arr(top_poly.exterior), [(z0, 1.0), (z0 + 0.9, 1.0)], tint * 0.9)
                for q in parts(inner):
                    walls(R, ring_arr(orient(q, -1.0).exterior), [(z0, 0.8), (z0 + 0.9, 1.0)], tint * 0.7)    # inner face looks into the roof
                cap(R, top_poly.difference(inner), z0 + 0.9, stone, 1.0)
    if detail >= 1:
        add_roof_stuff(R, top_poly, h, z0, kind, era, area, rng, tint, detail, lm)
    return F.tris + R.tris - tris0


def build_s3d_building(A, poly, d, bld, tint, shape, rh, rl, rmat, rcol, far):
    """One volume with a roof shape (roof:shape tagged, or the city's typical roof): walls to the eaves, the roof above
    (s3d.build_roof), gable-end walls under band roofs. Falls back to a flat top when the shape does not fit the outline."""
    F, R = A["facade"], A["roof"]
    h = float(d["h"]); z0 = float(d.get("min") or 0.0)
    if far:
        poly = orient(poly.simplify(1.2, preserve_topology=True), 1.0)
        if poly.is_empty or poly.area < 30 or h < 6:
            return 0
        poly = Polygon(poly.exterior)
    poly = orient(poly, 1.0)
    tris0 = F.tris + R.tris
    rh = min(s3d.roof_height(shape, poly, rh, rl), max(0.5, (h - z0) * 0.8))
    zw = max(z0 + 0.5, h - rh)
    mat = s3d.roof_material(rmat, shape) or ("metal" if shape in ("dome", "onion", "cone", "spherical") else
                                             (s3d.ROOF_STYLE.get(tl.CITY_ID, [(0, 0, "slate")])[0][2]))
    rgb = s3d.colour(rcol)
    if rgb is None and not rmat and shape in ("pyramidal", "cone") and rh > 8:   # a spire: the tower's own stone
        rgb, mat = np.asarray(tint, np.float32) * 0.92, "slate"
    rgb = np.asarray(s3d.ROOF_RGB.get(mat, s3d.ROOF_RGB["slate"]), np.float32) if rgb is None else rgb
    for q in parts(poly):
        walls(F, ring_arr(q.exterior), [(z0, 1.0 if z0 > 0.5 else 0.9), (zw, 1.0)], tint, bld)
        res = s3d.build_roof(R, q, zw, shape, h - zw, rgb, mat, d.get("ro"), d.get("rd"))
        if res is False:      # the shape does not fit this outline: flat top at the full height
            walls(F, ring_arr(q.exterior), [(zw, 1.0), (h, 1.0)], tint, bld)
            cap(R, q, h, np.asarray(s3d.ROOF_RGB["flat"], np.float32), 1.0)
        elif isinstance(res, list):   # band roofs (gabled, round ...): the gable ends are wall
            c, ex, ey, hl, hw = s3d._frame(q, d.get("ro"))
            if len(res) == 3 and not isinstance(res[1], tuple): res, c, ey = res      # skillion: its own slope direction
            s3d.gable_walls(F, q, zw, res, c, ey, tint, bld)
        if z0 > 0.5:
            cap(R, q, z0, tint * 0.6, 0.7, up=False)
    return F.tris + R.tris - tris0


def build_parts(A, d, bld, tint, far):
    """A building drawn from its building:part volumes (each from min_height to height, with its own roof, colour and
    material); a part without a height takes the building's."""
    F, R = A["facade"], A["roof"]
    tris0 = F.tris + R.tris
    H = float(d.get("h") or 0)
    for pd, pg in d["_parts"]:
        h = float(pd.get("h") or H)
        z0 = float(pd.get("min") or 0.0)
        if h - z0 < 0.3 or (far and (pg.area < 6 or h < 5)):
            continue
        pt = s3d.colour(pd.get("bc"))
        pt = tint if pt is None else pt
        pb = bld
        fk = s3d.facade_kind(pd.get("bm"))
        if fk is not None:
            pb = np.array([bld[0], max(1, int(round((h - z0) / FLOOR_H[fk]))), fk, bld[3]], np.float32)
        shape = (pd.get("rs") or "flat").lower()
        if shape in s3d.PITCHED:
            build_s3d_building(A, pg, {**pd, "h": h, "min": z0}, pb, pt, shape, pd.get("rh"), pd.get("rl"), pd.get("rm") or d.get("rm"),
                               pd.get("rc") or d.get("rc"), far)
            continue
        q = pg if not far else orient(pg.simplify(0.8, preserve_topology=True), 1.0)
        for r in parts(q):
            walls(F, ring_arr(r.exterior), [(z0, 1.0 if z0 > 0.5 else 0.9), (h, 1.0)], pt, pb)
            if not far:
                for hole in r.interiors:
                    walls(F, ring_arr(hole), [(z0, 1.0), (h, 1.0)], pt, pb)
            rc = s3d.colour(pd.get("rc") or d.get("rc"))
            cap(R, r, h, np.asarray(s3d.ROOF_RGB["flat"], np.float32) if rc is None else rc, 1.0)
            if z0 > 0.5:    # an overhang's underside
                cap(R, r, z0, pt * 0.6, 0.7, up=False)
    return F.tris + R.tris - tris0


def sample_in(poly, rng, m, tries=12):
    """Random point of poly at least m metres from its boundary (None if the roof is too narrow)."""
    x0, y0, x1, y1 = poly.bounds
    for _ in range(tries):
        x, y = x0 + (x1 - x0) * rng.random(), y0 + (y1 - y0) * rng.random()
        if shapely.contains_xy(poly, x, y) and poly.exterior.distance(shapely.Point(x, y)) >= m:
            return x, y
    return None


def add_roof_stuff(R, roof, h, z0, kind, era, area, rng, tint, detail, lm):
    yaw = mrr_info(roof)[0]
    metal = np.array([0.16, 0.16, 0.17], np.float32) * (0.8 + 0.4 * rng.random())
    conc = np.clip(tint * 0.5 + 0.1, 0, 1)
    tall = h >= 60
    n = min(7, 1 + int(roof.area / (350 if tall else 450)))
    for k in range(n):
        if tall and k == 0:      # mechanical penthouse + antenna on towers
            inner = roof.buffer(-max(1.5, 0.22 * math.sqrt(roof.area)), join_style=2, mitre_limit=3.0)
            if not inner.is_empty and inner.area > 25:
                ph = rng.uniform(5, 11) if lm is None else 14
                ip = orient(max(parts(inner), key=lambda q: q.area), 1.0)
                walls(R, ring_arr(ip.exterior), [(z0, 0.9), (z0 + ph, 1.0)], conc)
                cap(R, ip, z0 + ph, metal * 0.9, 1.0)
                sp = lm["spire"] if lm else (rng.uniform(12, 45) if (h > 150 and rng.random() < 0.7) else 0)
                if sp > 0:
                    c = ip.centroid
                    cylinder(R, c.x, c.y, z0 + ph, min(3.0, 0.008 * h) if lm else 0.7, sp, metal, n=6, r_top=0.12)
            continue
        pt = sample_in(roof, rng, 3.0 if tall else 2.2)
        if pt is None:
            continue
        if k:
            sx, sy, sz = rng.uniform(1.4, 4.6), rng.uniform(1.4, 3.2), rng.uniform(0.9, 2.0)
        else:                       # stair / elevator bulkhead
            sx, sy, sz = rng.uniform(3, 5), rng.uniform(3, 6), rng.uniform(2.6, 3.6)
        box(R, pt[0], pt[1], z0, sx, sy, sz, yaw, conc if k == 0 or rng.random() < 0.3 else metal)
    if detail >= 2 and kind in (0, 1, 4) and 14 <= h <= 70 and era < 0.62 and area > 80 and rng.random() < 0.3:    # wooden water tank on stilts
        pt = sample_in(roof, rng, 2.6)
        if pt is not None:
            r = rng.uniform(1.5, 2.1)
            wood = np.array([0.15, 0.085, 0.05], np.float32) * (0.8 + 0.5 * rng.random())
            for sx in (-1, 1):
                for sy in (-1, 1):
                    box(R, pt[0] + sx * r * 0.7, pt[1] + sy * r * 0.7, z0, 0.18, 0.18, 2.2, 0.0, metal * 0.6)
            cylinder(R, pt[0], pt[1], z0 + 2.2, r, 3.0, wood, n=9, cone_to=1.2)


def colliders(poly, h, depth=0, road=None):
    """Oriented boxes covering a footprint: one min-area rectangle if it fits well, else cut across the long axis and recurse.
    `road` (the drawn asphalt): a rectangle is also split while its corners reach onto it - a wedge-shaped lot on a diagonal
    avenue fits its rectangle to 80 % and still pokes a corner metres into the carriageway (an invisible wall); at the last
    level the box is shrunk about its centre until it is clear."""
    yaw, L, W, c = mrr_info(poly)
    one = [dict(cx=round(c[0], 2), cy=round(c[1], 2), z0=0.0, z1=round(h, 2), hx=round(L / 2, 2), hy=round(W / 2, 2), yaw=round(yaw, 4))]
    on_road = 0.0
    if road is not None and not road.is_empty:
        rect = poly.minimum_rotated_rectangle
        if rect.intersects(road):
            on_road = rect.intersection(road).area
    last = depth >= (5 if on_road > 0.5 else 3)
    if on_road > 0.5 and (last or poly.area < 60):
        ux, uy = math.cos(yaw), math.sin(yaw)
        for k in (0.92, 0.84, 0.76, 0.68, 0.6, 0.5, 0.4):
            hx, hy = L / 2 * k, W / 2 * k
            r = Polygon([(c[0] + x * ux - y * uy, c[1] + x * uy + y * ux) for x, y in ((-hx, -hy), (hx, -hy), (hx, hy), (-hx, hy))])
            if r.intersection(road).area <= 0.5:
                return [dict(one[0], hx=round(hx, 2), hy=round(hy, 2))]
        return []
    if (poly.area / max(L * W, 1e-6) >= 0.8 and on_road <= 0.5) or poly.area < 60 or last:
        return one
    ux, uy = math.cos(yaw), math.sin(yaw)
    out = []
    for sgn in (-1, 1):
        # half of the rectangle on one side of its centre, enlarged sideways so the cut is exact
        px, py = c[0] + sgn * L / 4 * ux, c[1] + sgn * L / 4 * uy
        corners = [(px + lx * ux - ly * uy, py + lx * uy + ly * ux)
                   for lx, ly in ((-L / 4 - 0.5, -W / 2 - 2), (L / 4 + 0.5, -W / 2 - 2), (L / 4 + 0.5, W / 2 + 2), (-L / 4 - 0.5, W / 2 + 2))]
        for q in parts(poly.intersection(Polygon(corners))):
            if q.area >= 8:
                out += colliders(q, h, depth + 1, road)
    return out or ([] if on_road > 0.5 else one)


# ----------------------------------------------------------------------------------------------------------------- tiles
_W = None          # World (fork-inherited by the pool workers)
_BUCKETS = None    # {(ix,iy): [building index]}


# famous buildings without a height in OSM, where the guess from the neighbours is far too low (metres to the roof edge, approximate)
KNOWN_H = {"losangeles": {"Union Station": 13.0}, "london": {"Marble Arch": 14.0}, "paris": {"Palais du Louvre": 27.0, "Église Saint-Roch": 26.0}, "melbourne": {"Parliament House": 21.0, "Shrine of Remembrance": 26.0}}


def init_world():
    global _W, _BUCKETS
    if _W is not None:
        return
    _W = tl.World(layers=("buildings", "roads", "areas"))
    _BUCKETS = {}
    for d in _W.items["buildings"]:
        if d.get("name") in KNOWN_H.get(tl.CITY_ID, {}): d["h"] = KNOWN_H[tl.CITY_ID][d["name"]]
    if tl.CITY_ID != "nyc":       # kiosks and lodges without a height took their neighbours': a hut on the quay became a tower of five storeys
        from shapely.strtree import STRtree as _T
        G = _W.geoms["buildings"]; t = _T(G)
        for k, (d, g) in enumerate(zip(_W.items["buildings"], G)):
            if 0 < g.area < 60 and d["h"] > 2.2 * math.sqrt(g.area) and not (d.get("name") or d.get("mm") or d.get("tt") or d.get("hi") or d.get("wd")):
                if not any(int(i) != k for i in t.query(g.buffer(1.5), predicate="intersects")): d["h"] = 3.6 + (k % 5) * .2
    # drawn carriageways (same widths as ground.py): low structures lying mostly on a road are left out (a racing map
    # cannot have a 4 m block across a street; e.g. a viaduct footprint at 639,-692 that was 100 % road)
    from ground import road_width
    from shapely.strtree import STRtree
    roads = [g.buffer(road_width(d) / 2, cap_style=2) for d, g in zip(_W.items["roads"], _W.geoms["roads"])
             if not d.get("tunnel") and d["hw"] not in ("footway", "path", "cycleway", "steps", "pedestrian", "service")]
    rtree = STRtree(roads)
    for i, g in enumerate(_W.geoms["buildings"]):
        h = float(_W.items["buildings"][i]["h"])
        if 2.5 <= h < 8 and g.area > 0 and sum(g.intersection(roads[k]).area for k in rtree.query(g)) / g.area > 0.35:
            continue
        c = g.centroid
        _BUCKETS.setdefault(tl.tile_of(c.x, c.y), []).append(i)
    _load_parts()
    _place_sites()


_SITES = {}          # tile -> [(item, polygon)]
_CLEARED = set()     # tiles that lost a block to a landmark model (its centroid may lie in the next tile)


def _place_sites():
    """The city's landmark models: each replaces the extruded block(s) that stood for it (`drop`: a building that lies
    mostly inside its outline; loose parts there too) and is drawn by the tile of its centroid."""
    from shapely.strtree import STRtree
    S = landmark_models.sites(tl.CITY_ID)
    if not S:
        return
    B = _W.geoms["buildings"]
    tree, ltree = STRtree(B), STRtree([p for _, p in _LOOSE]) if _LOOSE else None
    gone, lost, log = set(), set(), []
    for key, s in S.items():
        P = landmark_models.polygon(s)
        names = []
        if s["drop"]:
            Q = P.buffer(max(s["inside"], 0.5))
            for i in tree.query(Q):
                if B[i].area > 0 and B[i].intersection(Q).area > 0.6 * B[i].area:
                    gone.add(int(i)); _CLEARED.add(tl.tile_of(B[i].centroid.x, B[i].centroid.y)); names.append(_W.items["buildings"][int(i)]["id"])
            for k in (ltree.query(Q) if ltree is not None else ()):
                if _LOOSE[k][1].intersection(Q).area > 0.6 * _LOOSE[k][1].area:
                    lost.add(int(k)); _CLEARED.add(tl.tile_of(_LOOSE[k][1].centroid.x, _LOOSE[k][1].centroid.y))
        c = P.centroid
        it = {"id": "site_" + key, "h": 10.0, "code": "site", "year": 0, "name": s.get("name") or key, "_site": s}
        _SITES.setdefault(tl.tile_of(c.x, c.y), []).append((it, orient(P, 1.0)))
        log.append(f"{key} @{tl.tile_of(c.x, c.y)} replaces {names or 'nothing'}")
    for b in _BUCKETS.values():
        b[:] = [i for i in b if i not in gone]
    for b in _LOOSE_BUCKETS.values():
        b[:] = [k for k in b if k not in lost]
    print("landmark sites:\n  " + "\n  ".join(log), flush=True)


_PARTS = {}          # building index -> [(part item, part polygon)]: drawn instead of the outline (Simple 3D Buildings)
_LOOSE = []          # parts inside no outline: drawn on their own
_LOOSE_BUCKETS = {}


def _load_parts():
    """building:part volumes (extract.py -> parts.ndjson). A building whose parts cover >= 40 % of its outline is built
    from them; parts outside every outline stand on their own."""
    path = os.path.join(tl.DERIVED, "parts.ndjson")
    if not os.path.exists(path):
        return
    from shapely.strtree import STRtree
    items, polys = [], []
    for line in open(path):
        d = json.loads(line)
        try:
            p = Polygon(d["rings"][0], d["rings"][1:])
            p = p if p.is_valid else p.buffer(0)
        except Exception:
            continue
        for q in parts(p):
            if q.area >= 0.5:
                items.append(d); polys.append(q)
    if not polys:
        return
    pts = [p.representative_point() for p in polys]
    tree = STRtree(pts)
    used = np.zeros(len(polys), bool)
    for i, g in enumerate(_W.geoms["buildings"]):
        if g.is_empty:
            continue
        ks = [k for k in tree.query(g.buffer(0.3), predicate="contains") if not used[k]]
        if ks and sum(polys[k].area for k in ks) >= 0.4 * g.area:
            _PARTS[i] = [(items[k], polys[k]) for k in ks]
            used[ks] = True
    for k in np.where(~used)[0]:
        d = items[k]
        if (d.get("h") or 0) < 2.0:
            continue
        _LOOSE.append((d, polys[k]))
        c = polys[k].centroid
        _LOOSE_BUCKETS.setdefault(tl.tile_of(c.x, c.y), []).append(len(_LOOSE) - 1)
    print(f"parts: {len(polys)}, {len(_PARTS)} buildings built from parts, {len(_LOOSE)} loose", flush=True)


_ASPHALT = {}


def asphalt(ix, iy, margin=220):
    """The asphalt exactly as ground.py draws it around a tile (props.Tile.drawn_road with a wider margin: a building is
    emitted whole by the tile of its centroid and may reach well into the next one)."""
    if (ix, iy) not in _ASPHALT:
        from props import road_poly, DRIVE
        from ground import road_surface
        from shapely.geometry import box as sbox
        x0, y0, x1, y1 = tl.tile_bounds(ix, iy)
        B = sbox(x0 - margin, y0 - margin, x1 + margin, y1 + margin)
        dp = [road_poly(r, g) for r, g in _W.query("roads", B.bounds, 40) if r["hw"] in DRIVE and not r["tunnel"]]
        pl = [(g.buffer(0) if not g.is_valid else g) for a, g in _W.query("areas", B.bounds, 2) if a["kind"] == "parking"]
        A = road_surface(dp, pl, B)
        _ASPHALT[(ix, iy)] = A if A.is_empty else A.buffer(0.1)
    return _ASPHALT[(ix, iy)]


def off_the_road(p, A):
    """A footprint with the drawn carriageway cut out of it. 188 of the 3691 Midtown footprints overlapped the asphalt
    (30,500 m2 in all: towers over a street, lots drawn wider than their kerb, ramps under a building): the mesh stood in
    the road and so did its collider. What is left keeps only pieces a building can be: >= 12 m2 and not a sliver."""
    if A.is_empty or not p.intersects(A):
        return [p]
    cut = p.difference(A)
    if p.area - cut.area < 0.5:
        return [p]
    return [q for q in clean_polygons(cut) if q.area >= 12.0 and q.buffer(-0.7).area > 1.0]


def tile_buildings(ix, iy):
    """[(item, polygon, part)] owned by this tile: centroid inside, whole footprint with the drawn road cut out of it
    (off_the_road). Multi-part geometries become several buildings."""
    out = []
    A = asphalt(ix, iy)
    for i in _BUCKETS.get((ix, iy), []):
        item = _W.items["buildings"][i]
        if item["h"] < 2.5:
            continue
        j = 0
        for p in clean_polygons(_W.geoms["buildings"][i]):
            for q in off_the_road(p, A):
                it = item
                if i in _PARTS:    # its parts, clipped to this piece of the outline (which the road was cut out of)
                    pp = []
                    for pd, pg in _PARTS[i]:
                        for r in parts(pg.intersection(q.buffer(0.05)) if not q.contains(pg) else pg):
                            if r.area >= 0.5:
                                pp.append((pd, orient(r, 1.0)))
                    if pp:
                        it = {**item, "_parts": pp}
                out.append((it, q, j))
                j += 1
    for k in _LOOSE_BUCKETS.get((ix, iy), []):
        pd, pg = _LOOSE[k]
        for q in off_the_road(pg, A):
            out.append(({**pd, "code": "part", "year": 0, "_parts": [(pd, orient(q, 1.0))]}, q, 0))
    out += [(it, P, 0) for it, P in _SITES.get((ix, iy), [])]
    return out


_LAND = None


def tile_walls(ix, iy):
    """Invisible walls at the edge of the drivable area inside this tile (sea wall, river banks, bridge sides, the area
    cities' limits): tilelib.drivable / edge_walls, with land = the mask plus piers minus OSM water, as ground.py draws it."""
    global _LAND
    from shapely.geometry import box as sbox
    from shapely.ops import unary_union
    if _LAND is None:
        _LAND = tl.land_polygon()
    x0, y0, x1, y1 = tl.tile_bounds(ix, iy)
    T = sbox(x0, y0, x1, y1)
    B = sbox(x0 - 30, y0 - 30, x1 + 30, y1 + 30)
    water, piers = [], []
    for a, g in _W.query("areas", B.bounds, 2):
        g = g.buffer(0) if not g.is_valid else g
        if a["kind"] == "water": water.append(g)
        elif a["kind"] == "pier": piers.append(g)
    if tl.CITY.get("rural"):
        import terrain
        sea = terrain.sea_polygon()
        if not sea.is_empty:
            sp = sea.intersection(B)
            if not sp.is_empty:
                water.append(sp)
    land = _LAND.intersection(B)
    if piers:
        land = land.union(unary_union(piers).intersection(B))
    if water:
        w = unary_union(water).intersection(B)
        if piers:
            w = w.difference(unary_union(piers))
        land = land.difference(w)
    land = land.buffer(0)
    out = []
    if not (tl.drive_box() is None and land.contains(T)):
        D = tl.drivable(land, asphalt(ix, iy), B)
        if not D.contains(T):
            out = tl.edge_walls(D, T)
    if tl.CITY.get("rural"):
        rails_p = os.path.join(tl.GRAPH_DIR, f"{tl.tile_name(ix, iy)}.rails.json")
        if os.path.exists(rails_p):
            out = out + json.load(open(rails_p))
    return out


SINK = 0.5    # a building's ground ring goes this far below the lowest ground under it: planted on a slope, never floating


def _base(polys):
    """the lowest ground under a footprint (terrain.H at its outline): where the building stands"""
    import terrain
    if not terrain.active():
        return 0.0
    pts = np.concatenate([np.asarray(q.exterior.coords) for p in polys for q in parts(p)])
    return float(np.min(terrain.H(pts[:, 0], pts[:, 1])))


def _deck_base(p):
    """the road deck at the middle of a landmark bridge"""
    import terrain
    return float(terrain.H(np.array([p.centroid.x]), np.array([p.centroid.y]))[0]) if terrain.active() else 0.0


def _seat(A, marks, base, below=False):
    """move what build_building just added (after `marks`) onto its base; the ground ring sinks SINK below it.
    below: a bridge, whose piers really go down under its deck"""
    if base == 0.0:
        return
    for acc, m0 in zip((A["facade"], A["roof"]), marks):
        for j in range(m0, len(acc.p)):
            P = acc.p[j].copy()
            low = P[:, 2] < (-1e9 if below else 0.01)
            P[:, 2] += base
            P[low, 2] = base - SINK
            acc.p[j] = P
            if low.any() and j < len(acc.uv) and acc.uv[j].shape[0] == P.shape[0]:
                U = acc.uv[j].copy(); U[low, 1] = -SINK; acc.uv[j] = U     # same metres up the wall: the shop floor stays put


def _seat_box(d, base=None):
    """a collider / wall box onto the ground: from below its lowest ground to its height above the highest"""
    import terrain
    if not terrain.active():
        return d
    if base is None:
        c, s = math.cos(d["yaw"]), math.sin(d["yaw"])
        xs = [d["cx"] + k * d["hx"] * c for k in (-1, 0, 1)]; ys = [d["cy"] + k * d["hx"] * s for k in (-1, 0, 1)]
        hs = terrain.H(np.array(xs), np.array(ys))
        lo, hi = float(hs.min()), float(hs.max())
    else:
        lo = hi = base
    h = d["z1"] - d["z0"]
    d["z0"] = round(lo - SINK - 1.0, 2); d["z1"] = round(hi + h, 2)
    return d


def build_tile(ix, iy, outdir, compress=True):
    t0 = time.time()
    bl = tile_buildings(ix, iy)
    walls = [_seat_box(w) for w in tile_walls(ix, iy)]
    bases = [_deck_base(p) if (it.get("_site") or {}).get("below") else _base([p]) for it, p, j in bl]
    if not bl:
        if not walls:
            return None
        name = tl.tile_name(ix, iy)
        with open(os.path.join(outdir, f"{name}.col.json"), "w") as f:
            json.dump({"buildings": [], "walls": walls, "ground": 0}, f, separators=(",", ":"))
        return {"bld_bytes": 0, "far_bytes": 0, "tris": 0, "detail": 0, "far_tris": 0, "colliders": 0, "walls": len(walls), "n": 0, "landmarks": [], "sec": round(time.time() - t0, 2)}
    lms = match_landmarks([(k, p, float(it["h"]), it["id"], p.centroid.coords[0]) for k, (it, p, j) in enumerate(bl)]) if tl.CITY.get("landmarks") else {}
    name = tl.tile_name(ix, iy)
    res = {}
    for detail in (2, 1, 0):
        own = 0
        A = {"facade": Acc("facade"), "roof": Acc("roof")}
        for k, (it, p, j) in enumerate(bl):
            marks = (len(A["facade"].p), len(A["roof"].p))
            t = build_building(A, p, it, k, lms.get(k), detail)
            if it.get("name") in landmark_halls.OWN.get(tl.CITY_ID, ()): own += t      # a palace does not take the details of its neighbours
            _seat(A, marks, bases[k], bool((it.get("_site") or {}).get("below")))
        tris = A["facade"].tris + A["roof"].tris
        if tris - own <= TRI_BUDGET:
            break
    bld_path = os.path.join(outdir, f"{name}.bld.glb")
    res["bld_bytes"] = tl.write_glb(bld_path, [m for m in (A["facade"].mesh(True), A["roof"].mesh(False)) if m], (ix, iy), name)
    res["tris"], res["detail"] = int(tris), detail
    Fa = {"facade": Acc("facade"), "roof": Acc("roof")}
    for k, (it, p, j) in enumerate(bl):
        marks = (len(Fa["facade"].p), len(Fa["roof"].p))
        build_building(Fa, p, it, k, lms.get(k), 0, far=True)
        _seat(Fa, marks, bases[k], bool((it.get("_site") or {}).get("below")))
    far_path = os.path.join(outdir, f"{name}.far.glb")
    far_meshes = [m for m in (Fa["facade"].mesh(True), Fa["roof"].mesh(False)) if m]
    if tl.CITY.get("rural"):
        from ground import make_far_terrain
        far_meshes = make_far_terrain(ix, iy) + far_meshes
    res["far_tris"] = sum(len(m.idx) for m in far_meshes)
    res["far_bytes"] = tl.write_glb(far_path, far_meshes, (ix, iy), name + "_far")
    # colliders: tiny neighbours merged into one box when they touch; none may reach onto the drawn road
    cols = []
    A = asphalt(ix, iy)
    small = [(p, float(it["h"])) for it, p, j in bl if p.area < 70 and not it.get("_parts") and not it.get("_site") and landmarks3d.match(it, p) is None]
    for k, (it, p, j) in enumerate(bl):
        lmc = landmark_models.colliders(it["_site"]) if it.get("_site") else landmarks3d.colliders(it, p)
        if lmc is not None:    # a modelled landmark: what stands on the ground
            cols += [_seat_box(c, bases[k]) for c in lmc]
        elif it.get("_parts"):   # built from parts: what stands on the ground (a tower's legs, not the air between them)
            for pd, pg in it["_parts"]:
                if float(pd.get("min") or 0) < 2.5 and pg.area >= 8:
                    cols += [_seat_box(c, bases[k]) for c in colliders(pg, float(pd.get("h") or it["h"]), 0, A)]
        elif p.area >= 70:
            cols += [_seat_box(c, bases[k]) for c in colliders(p, float(it["h"]), 0, A)]
    used = [False] * len(small)
    for a in range(len(small)):
        if used[a]:
            continue
        grp, used[a] = [a], True
        for b in range(a + 1, len(small)):
            if not used[b] and small[a][0].distance(small[b][0]) < 0.6 and abs(small[a][1] - small[b][1]) < 3:
                grp.append(b); used[b] = True
        u = shapely.union_all([small[g][0].buffer(0.3) for g in grp]).buffer(-0.3)
        gb = _base([small[g][0] for g in grp])
        for q in parts(u):
            cols += [_seat_box(c, gb) for c in colliders(q, max(small[g][1] for g in grp), 0, A)]
    with open(os.path.join(outdir, f"{name}.col.json"), "w") as f:
        json.dump({"buildings": cols, **({"walls": walls} if walls else {}), "ground": 0}, f, separators=(",", ":"))
    res.update(colliders=len(cols), walls=len(walls), n=len(bl), landmarks=[lm["name"] for lm in lms.values()])
    if compress:
        for ext in ("bld", "far"):
            compress_glb(os.path.join(outdir, f"{name}.{ext}.glb"))
        res["bld_bytes"] = os.path.getsize(bld_path); res["far_bytes"] = os.path.getsize(far_path)
    res["sec"] = round(time.time() - t0, 2)
    return res


def compress_glb(path):
    """meshopt via gltf-transform (needs node + npx); keeps the plain file when it is unavailable."""
    tmp = path + ".tmp.glb"
    try:
        r = subprocess.run(["npx", "-y", "@gltf-transform/cli@4.5.1", "meshopt", path, tmp, "--level", "medium"], capture_output=True, text=True, timeout=300)
        if r.returncode == 0 and os.path.exists(tmp):
            os.replace(tmp, path)
        else:
            sys.stderr.write(f"meshopt failed for {path}: {r.stderr[-300:]}\n")
    except Exception as e:
        sys.stderr.write(f"meshopt unavailable: {e}\n")
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def export_test_streets(path, box):
    """Throwaway data for web/src/scene/nyc/buildingsTest.ts: road ribbons + lamp positions (every ~34 m, alternating sides) so the visual checks have a
    street to stand in. The real ground and props come from ground.py / props.py."""
    from shapely.geometry import LineString
    x0, x1, y0, y1 = box
    R = tl.World(layers=("roads",))
    roads, lamps = [], []
    keep = {"motorway", "trunk", "primary", "secondary", "tertiary", "residential", "unclassified", "service", "pedestrian", "living_street"}
    for it, g in R.query("roads", (x0 * 256, y0 * 256, (x1 + 1) * 256, (y1 + 1) * 256)):
        if it["hw"] not in keep or it.get("tunnel") or it.get("bridge"):
            continue
        w = float(it["width"])
        roads.append({"w": w, "pts": [[round(x, 1), round(y, 1)] for x, y in it["pts"]]})
        L = g.length
        s, side = 8.0, 1
        while s < L:
            p, q = g.interpolate(s), g.interpolate(min(s + 1, L))
            dx, dy = q.x - p.x, q.y - p.y
            n = math.hypot(dx, dy) or 1
            off = w / 2 + 1.6
            lamps.append([round(p.x - dy / n * off * side, 1), round(p.y + dx / n * off * side, 1)])
            s += 34.0; side = -side
    with open(path, "w") as f:
        json.dump({"roads": roads, "lamps": lamps}, f, separators=(",", ":"))
    print(f"test streets: {len(roads)} roads, {len(lamps)} lamps -> {path}")


def _job(args):
    ix, iy, outdir, compress = args
    try:
        return (ix, iy, build_tile(ix, iy, outdir, compress))
    except Exception:
        import traceback
        return (ix, iy, {"error": traceback.format_exc()})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--box", nargs=4, type=int, metavar=("IX0", "IX1", "IY0", "IY1"))
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--tiles", default="", help="semicolon separated ix,iy pairs, e.g. --tiles=-1,-5;0,0")
    ap.add_argument("--sites", action="store_true", help="the shipped tiles with a landmark model (landmark_models.SITES)")
    ap.add_argument("--out", default=tl.OUT_TILES)
    ap.add_argument("--no-compress", action="store_true")
    ap.add_argument("--test-streets", action="store_true", help="also write _test_streets.json (roads + lamps for the --box) for buildingsTest.ts")
    ap.add_argument("--jobs", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    a = ap.parse_args()
    t0 = time.time()
    init_world()
    print(f"world: {len(_W.items['buildings'])} buildings, {len(_BUCKETS)} tiles ({time.time() - t0:.1f}s)")
    tiles = set()
    if a.all:
        tiles |= set(_BUCKETS)
        # tiles with ground but no building of their own (water edges, parks) still need their walls
        import glob
        for f in glob.glob(os.path.join(a.out, "*.ground.glb")):
            k = os.path.basename(f).split(".")[0].split("_")
            tiles.add((int(k[0]), int(k[1])))
    if a.box:
        x0, x1, y0, y1 = a.box
        tiles |= {(ix, iy) for ix in range(x0, x1 + 1) for iy in range(y0, y1 + 1) if (ix, iy) in _BUCKETS}
    if a.sites:      # every shipped tile that draws a landmark model or lost a block to one
        tiles |= {t for t in set(_SITES) | _CLEARED if os.path.exists(os.path.join(tl.OUT_TILES, tl.tile_name(*t) + ".bld.glb"))}
        print(f"site tiles: {sorted(tiles)}; not shipped: {sorted(set(_SITES) - tiles)}")
    for t in filter(None, a.tiles.split(";")):
        tiles.add(tuple(int(v) for v in t.split(",")))
    os.makedirs(a.out, exist_ok=True)
    if a.test_streets and a.box:
        export_test_streets(os.path.join(a.out, "_test_streets.json"), a.box)
    jobs = [(ix, iy, a.out, False) for ix, iy in sorted(tiles)]   # compressed in one batch at the end (meshopt_batch.mjs)
    nb = nt = 0
    t1 = time.time()
    stats = []
    with Pool(a.jobs) as pool:
        for ix, iy, r in pool.imap_unordered(_job, jobs):
            if r is None:
                continue
            if "error" in r:
                print(f"tile {ix},{iy} FAILED\n{r['error']}")
                continue
            nb += r["n"]; nt += 1; stats.append(r)
            print(f"{ix:>3},{iy:>3}: {r['n']:4d} bld {r['tris']:6d} tris (detail {r['detail']}) bld {r['bld_bytes'] / 1024:6.0f} KB | far {r['far_tris']:5d} tris {r['far_bytes'] / 1024:5.1f} KB"
                  f" | col {r['colliders']:4d} walls {r.get('walls', 0):3d} | {r['sec']}s" + (f" {r['landmarks']}" if r["landmarks"] else ""), flush=True)
    if not a.no_compress:
        from ground import meshopt_all
        done = [tuple(int(v) for v in os.path.basename(f).split(".")[0].split("_")) for f in
                [os.path.join(a.out, f"{ix}_{iy}.bld.glb") for ix, iy in sorted(tiles)] if os.path.exists(f)]
        for ext in ("bld", "far"):
            meshopt_all(a.out, done, ext, "medium")
    dt = time.time() - t1
    if stats:
        print(f"{nt} tiles, {nb} buildings in {dt:.0f}s ({nb / dt:.0f} buildings/s); max tris {max(s['tris'] for s in stats)}, "
              f"max bld {max(s['bld_bytes'] for s in stats) / 1024:.0f} KB, max far {max(s['far_bytes'] for s in stats) / 1024:.1f} KB")


if __name__ == "__main__":
    main()
