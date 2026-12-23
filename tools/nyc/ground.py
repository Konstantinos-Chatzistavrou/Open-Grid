#!/usr/bin/env python3
"""Ground stage of the New York build: {ix}_{iy}.ground.glb + {ix}_{iy}.graph.json per tile (contract: docs/nyc_tiles.md, notes: docs/nyc_ground.md).

    python3 tools/nyc/ground.py --box -3 4 -4 6          # Midtown test box (ix0 ix1 iy0 iy1, inclusive)
    python3 tools/nyc/ground.py --all [--jobs 4]          # whole island
    python3 tools/nyc/ground.py --tile 0 0

Each tile is built from all data within tile + MARGIN, as a planar partition (road / sidewalk / plaza / park / water) computed with shapely set
operations, then clipped to the tile box, so neighbouring tiles meet exactly. Markings are owned by the tile containing their centre.
Heights: road 0, kerb/sidewalk/plaza/park +0.15, markings +0.025, water -0.5 (all z=0 ground; Manhattan is flat enough for racing).
"""
import argparse, json, math, os, sys, time
from collections import defaultdict

import numpy as np
import shapely
from shapely.geometry import LineString, Point, Polygon, box
from shapely.geometry.polygon import orient
from shapely.ops import substring, unary_union
from shapely.strtree import STRtree
import mapbox_earcut as earcut

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bridges
import tilelib
from tilelib import Mesh, TILE, write_glb, tile_bounds, tile_name

MARGIN = 26.0
RURAL = bool(tilelib.CITY.get("rural", False))
KERB_H = 0.15
KERB_TOP_W = 0.2
Z_MARK = 0.025
Z_WATER = -0.5
CORNER_R = 4.5
DRIVE = {"motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link", "secondary", "secondary_link", "tertiary", "tertiary_link",
         "residential", "unclassified", "living_street", "service", "road"}
GRAPH_HW = DRIVE - {"service"}
XW_HW = {"primary", "secondary", "tertiary", "residential", "unclassified", "living_street"}   # legs that get crosswalks
MARK_HW = {"motorway", "trunk", "primary", "secondary", "tertiary", "residential", "unclassified"}
RURAL_EDGE_HW = {"motorway", "trunk", "primary", "secondary", "tertiary"}
PARK_KINDS = {"park", "grass", "pitch", "cemetery"}
PLAZA_KINDS = {"plaza", "pedestrian", "fountain"}
YELLOW = (1.0, 0.78, 0.12, 1.0)
WHITE = (0.93, 0.93, 0.9, 1.0)
CENTRE_LINE = {"nyc": "yellow2", "losangeles": "yellow2", "chicago": "yellow2", "miami": "yellow2", "toronto": "yellow2",
               "sanfrancisco": "yellow2", "seoul": "yellow2", "tokyo": "white_solid"}   # elsewhere: white dashes


# ---------------------------------------------------------------- road classes
def road_width(r):
    """Kerb-to-kerb roadway width (m). The extracted `width` is lane based and far too narrow for Manhattan, so rule by class (data width wins when larger)."""
    hw, w, ow = r["hw"], r.get("width") or 0, r.get("oneway")
    if hw in ("motorway", "trunk"):
        return max(w, 10.5)
    if hw.endswith("_link"):
        return max(w, 6.5)
    nm = r.get("name") or ""
    cw = tilelib.CITY.get("widths")
    if cw:   # other cities: their own street classes (London and Tokyo streets are far narrower than Manhattan's); data width wins when wider
        rule = cw.get(hw, cw.get("unclassified", 8.0))
        if ow and hw in ("primary", "secondary"):
            rule *= 0.8
        if any(k in nm for k in ("Avenue", "Boulevard", "Champs")) and hw in ("primary", "secondary", "tertiary"):
            rule = max(rule, 16.0)
        return min(max(rule, min(w, rule * 1.6)), 30.0)
    if any(k in nm for k in ("Avenue", "Broadway", "Boulevard", "Bowery", "Expressway")) and hw in ("primary", "secondary", "tertiary", "living_street", "residential", "unclassified"):
        return min(max(18.0 if ow else 21.0, w), 30.0)
    rule = {"primary": 19.0 if ow else 22.0, "secondary": 14.0, "tertiary": 13.0, "residential": 11.0 if ow else 12.0, "unclassified": 11.0,
            "living_street": 8.0, "service": 5.0, "road": 10.0}.get(hw, 8.0)
    return min(max(rule, w), 30.0)


def lane_count(hw, w, tag, oneway):
    if tag:
        return int(tag)
    park = 5.0 if hw in ("primary", "secondary", "tertiary", "residential", "unclassified") else 0.0
    n = max(1, int(round((w - park) / 3.4)))
    return n if oneway else max(2, n + n % 2)


# ---------------------------------------------------------------- geometry helpers
def polys(g):
    if g is None or g.is_empty:
        return []
    if g.geom_type == "Polygon":
        return [g]
    if hasattr(g, "geoms"):
        return [p for x in g.geoms for p in polys(x)]
    return []


def linesof(g):
    if g is None or g.is_empty:
        return []
    if g.geom_type == "LineString":
        return [g]
    if g.geom_type == "LinearRing":
        return [LineString(g.coords)]
    if hasattr(g, "geoms"):
        return [l for x in g.geoms for l in linesof(x)]
    return []


SNAP = 0.002   # grid snap of every derived polygon (m); the retry path of write_tile makes it coarser on bad OSM geometry


def clean(g, snap=None):
    snap = SNAP if snap is None else snap
    if g is None or g.is_empty:
        return Polygon()
    if not g.is_valid:
        g = g.buffer(0)
    return shapely.set_precision(g, snap) if not g.is_empty else g


def polyonly(g):
    """Drop points/lines from a GeometryCollection result so later overlay ops never see mixed dimensions."""
    ps = polys(g)
    return unary_union(ps) if ps else Polygon()


def strip_small_holes(g, min_area):
    out = []
    for p in polys(g):
        out.append(Polygon(p.exterior, [r for r in p.interiors if Polygon(r).area >= min_area]))
    return unary_union(out) if out else Polygon()


def tri_geom(g, z, alpha_fn=None, color=(1, 1, 1), min_area=0.02):
    """Triangulate polygons with earcut. Returns Mesh arrays (pos, idx, uv, color) with up-facing winding, UV = world metres."""
    P, I, base = [], [], 0
    for p in polys(g):
        if p.area < min_area:
            continue
        rings = [np.asarray(p.exterior.coords)[:-1]] + [np.asarray(r.coords)[:-1] for r in p.interiors if len(r.coords) > 3]
        V = np.concatenate(rings).astype(np.float64)
        ends = np.cumsum([len(r) for r in rings]).astype(np.uint32)
        t = earcut.triangulate_float64(V, ends).reshape(-1, 3).astype(np.int64)
        if len(t) == 0:
            continue
        a, b, c = V[t[:, 0]], V[t[:, 1]], V[t[:, 2]]
        cr = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
        neg = cr < 0
        t[neg] = t[neg][:, [0, 2, 1]]
        t = t[np.abs(cr) > 1e-9]
        P.append(V); I.append(t + base); base += len(V)
    if not P:
        return None
    V = np.concatenate(P); idx = np.concatenate(I)
    pos = np.column_stack([V, np.full(len(V), z)])
    col = np.tile(np.array([*color, 1.0], dtype=np.float32), (len(V), 1))
    if alpha_fn is not None:
        col[:, 3] = alpha_fn(V)
    return pos, idx, V.astype(np.float32), col


class Acc:
    """Collects triangle soup per material."""

    def __init__(self):
        self.d = defaultdict(lambda: [[], [], [], [], 0])

    def add(self, mat, pos, idx, uv, col, nrm=None):
        e = self.d[mat]
        e[0].append(pos); e[1].append(idx + e[4]); e[2].append(uv); e[3].append(col if nrm is None else (col, nrm)); e[4] += len(pos)

    def flat(self, mat, tri):
        if tri is not None:
            pos, idx, uv, col = tri
            self.add(mat, pos, idx, uv, col)

    def meshes(self):
        out = []
        for mat, (P, I, U, C, _) in self.d.items():
            pos = np.concatenate(P); idx = np.concatenate(I); uv = np.concatenate(U)
            cols, nrms = [], []
            for c in C:
                if isinstance(c, tuple):
                    cols.append(c[0]); nrms.append(c[1])
                else:
                    cols.append(c); nrms.append(np.tile(np.array([0, 0, 1.0], dtype=np.float32), (len(c), 1)))
            out.append(Mesh(mat, pos, idx, normal=np.concatenate(nrms), uv=uv, color=np.concatenate(cols)))
        return out


def wall_strip(line, z0, z1, face_left, color=(1, 1, 1, 1)):
    """Vertical quads along a polyline; the face points to the left of the travel direction when face_left else to the right."""
    c = np.asarray(line.coords)[:, :2]
    if len(c) < 2:
        return None
    a, b = c[:-1], c[1:]
    d = b - a
    ln = np.linalg.norm(d, axis=1)
    k = ln > 1e-4
    a, b, d, ln = a[k], b[k], d[k], ln[k]
    n = len(a)
    if n == 0:
        return None
    s = np.concatenate([[0], np.cumsum(ln)[:-1]])
    pos = np.zeros((n * 4, 3)); uv = np.zeros((n * 4, 2))
    pos[0::4, :2] = a; pos[0::4, 2] = z0     # a bottom
    pos[1::4, :2] = b; pos[1::4, 2] = z0     # b bottom
    pos[2::4, :2] = b; pos[2::4, 2] = z1     # b top
    pos[3::4, :2] = a; pos[3::4, 2] = z1     # a top
    uv[0::4] = np.column_stack([s, np.full(n, z0)]); uv[1::4] = np.column_stack([s + ln, np.full(n, z0)])
    uv[2::4] = np.column_stack([s + ln, np.full(n, z1)]); uv[3::4] = np.column_stack([s, np.full(n, z1)])
    i = np.arange(n) * 4
    if face_left:
        idx = np.concatenate([np.column_stack([i, i + 2, i + 1]), np.column_stack([i, i + 3, i + 2])])
        nl = np.column_stack([-d[:, 1], d[:, 0]]) / ln[:, None]
    else:
        idx = np.concatenate([np.column_stack([i, i + 1, i + 2]), np.column_stack([i, i + 2, i + 3])])
        nl = np.column_stack([d[:, 1], -d[:, 0]]) / ln[:, None]
    nrm = np.repeat(np.column_stack([nl, np.zeros(n)]), 4, axis=0).astype(np.float32)
    col = np.tile(np.array(color, dtype=np.float32), (n * 4, 1))
    return pos, idx, uv.astype(np.float32), col, nrm


def barrier(line, D, h=0.95, t=0.55):
    """A concrete barrier along `line` (on the boundary of the drivable area D), standing just outside D: two vertical faces
    and a top. Returns [(pos, idx, uv, col, nrm)] for Acc.add."""
    c = np.asarray(line.simplify(0.2).coords)[:, :2]
    if len(c) < 2:
        return []
    mid = (c[0] + c[1]) / 2
    d = c[1] - c[0]
    n = np.array([-d[1], d[0]]) / max(np.linalg.norm(d), 1e-6)
    side = -1.0 if D.contains(Point(*(mid + n * 0.5))) else 1.0      # +n points out of D: put the barrier there
    def off(k):
        out = []
        for i in range(len(c)):
            a = c[max(i - 1, 0)]; b = c[min(i + 1, len(c) - 1)]
            dd = b - a; nn = np.array([-dd[1], dd[0]]) / max(np.linalg.norm(dd), 1e-6)
            out.append(c[i] + nn * side * k)
        return LineString(out)
    inner, outer = off(0.05), off(t)
    col = (0.62, 0.62, 0.6, 1.0)
    res = []
    for ln, left in ((inner, side < 0), (outer, side > 0)):
        w = wall_strip(ln, 0.0, h, left, col)
        if w:
            res.append(w)
    # top: quads between the two offset lines
    a, b = np.asarray(inner.coords), np.asarray(outer.coords)
    m = len(a)
    pos = np.zeros((m * 2, 3)); pos[:m, :2] = a; pos[m:, :2] = b; pos[:, 2] = h
    idx = []
    for i in range(m - 1):
        q = [i, i + 1, m + i + 1, m + i]
        idx += [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]
    idx = np.array(idx)
    # wind so the top faces up
    e1 = pos[idx[0, 1]] - pos[idx[0, 0]]; e2 = pos[idx[0, 2]] - pos[idx[0, 0]]
    if np.cross(e1, e2)[2] < 0:
        idx = idx[:, ::-1]
    s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(a, axis=0), axis=1))])
    uv = np.concatenate([np.column_stack([s, np.zeros(m)]), np.column_stack([s, np.full(m, t)])]).astype(np.float32)
    nrm = np.tile(np.array([0, 0, 1], np.float32), (m * 2, 1))
    res.append((pos, idx, uv, np.tile(np.array(col, np.float32), (m * 2, 1)), nrm))
    return res


def densify(c, step):
    """Original vertices plus extra points so no segment is longer than step. c: (N,2). Returns (M,2)."""
    out = [c[0]]
    for i in range(len(c) - 1):
        L = np.linalg.norm(c[i + 1] - c[i])
        n = max(1, int(math.ceil(L / step)))
        for k in range(1, n + 1):
            out.append(c[i] + (c[i + 1] - c[i]) * (k / n))
    return np.array(out)


def offset_pts(c, off):
    t = np.zeros_like(c)
    t[1:-1] = c[2:] - c[:-2]; t[0] = c[1] - c[0]; t[-1] = c[-1] - c[-2]
    ln = np.linalg.norm(t, axis=1, keepdims=True); ln[ln == 0] = 1
    t /= ln
    return c + np.column_stack([-t[:, 1], t[:, 0]]) * off


def ribbon(c, width, z, color, owns, acc, mat="marking"):
    """Flat ribbon along densified polyline c, quads owned when their midpoint satisfies owns(x, y)."""
    if len(c) < 2:
        return
    t = np.zeros_like(c)
    t[1:-1] = c[2:] - c[:-2]; t[0] = c[1] - c[0]; t[-1] = c[-1] - c[-2]
    ln = np.linalg.norm(t, axis=1, keepdims=True); ln[ln == 0] = 1
    n = np.column_stack([-t[:, 1], t[:, 0]]) / ln
    L = c + n * (width / 2); R = c - n * (width / 2)
    mid = (c[:-1] + c[1:]) / 2
    own = np.array([owns(m[0], m[1]) for m in mid])
    if not own.any():
        return
    k = np.nonzero(own)[0]
    m = len(k)
    pos = np.zeros((m * 4, 3)); pos[:, 2] = z
    pos[0::4, :2] = R[k]; pos[1::4, :2] = R[k + 1]; pos[2::4, :2] = L[k + 1]; pos[3::4, :2] = L[k]
    i = np.arange(m) * 4
    idx = np.concatenate([np.column_stack([i, i + 1, i + 2]), np.column_stack([i, i + 2, i + 3])])
    acc.add(mat, pos, idx, pos[:, :2].astype(np.float32), np.tile(np.array(color, dtype=np.float32), (m * 4, 1)))


def dashes(c, off, width, dash, gap, z, color, owns, acc):
    """Dashed line at lateral offset along polyline c (phase fixed to the polyline start so tiles agree)."""
    if len(c) < 2:
        return
    o = offset_pts(c, off)
    ls = LineString(o)
    L = ls.length
    s = 0.0
    while s + dash <= L + 1e-6:
        seg = substring(ls, s, min(s + dash, L))
        cc = np.asarray(seg.coords)[:, :2]
        mid = cc.mean(axis=0)
        if owns(mid[0], mid[1]) and len(cc) >= 2:
            ribbon(cc, width, z, color, lambda x, y: True, acc)
        s += dash + gap


# ---------------------------------------------------------------- road network (global)
class Network:
    """Drivable graph for the whole island: edges between intersection / way-end nodes, plus per-leg crosswalk setbacks."""

    def __init__(self, world):
        roads = [r for r in world.items["roads"] if r["hw"] in DRIVE and (RURAL or not r["tunnel"])]
        deg = defaultdict(int)
        ways = []
        for r in roads:
            pts = []
            for p in r["pts"]:
                t = (p[0], p[1])
                if not pts or pts[-1] != t:
                    pts.append(t)
            if len(pts) < 2:
                continue
            ways.append((r, pts))
            for i, p in enumerate(pts):
                deg[p] += 1 if i in (0, len(pts) - 1) else 2
        self.edges = []
        self.legs = defaultdict(list)       # node key -> [(edge, end)]
        for r, pts in ways:
            cut = [0] + [i for i in range(1, len(pts) - 1) if deg[pts[i]] >= 3] + [len(pts) - 1]
            w = road_width(r)
            for a, b in zip(cut[:-1], cut[1:]):
                p = pts[a:b + 1]
                ls = LineString(p)
                if ls.length < 0.5:
                    continue
                e = {"pts": np.array(p), "ls": ls, "L": ls.length, "w": w, "hw": r["hw"], "oneway": bool(r["oneway"]), "name": r.get("name", ""),
                     "bridge": bool(r["bridge"]), "lanes": lane_count(r["hw"], w, r.get("lanes"), r["oneway"]), "ta": 0.0, "tb": 0.0, "stop": [None, None]}
                ei = len(self.edges)
                self.edges.append(e)
                self.legs[p[0]].append((ei, 0))
                self.legs[p[-1]].append((ei, 1))
        self.tree = STRtree([e["ls"] for e in self.edges])
        # crosswalk / stop line / marking setbacks per leg at intersections (>= 3 legs)
        self.crossings = []     # (centre x, centre y, dx, dy, width, stop line spec)
        for key, legs in self.legs.items():
            if len(legs) < 3:
                continue
            info = []
            for ei, end in legs:
                e = self.edges[ei]
                P = e["pts"] if end == 0 else e["pts"][::-1]
                d = None
                for q in P[1:]:
                    v = np.array(q) - np.array(P[0])
                    if np.linalg.norm(v) > 1.5:
                        d = v / np.linalg.norm(v); break
                if d is None:
                    d = (np.array(P[1]) - np.array(P[0])); d /= max(np.linalg.norm(d), 1e-6)
                info.append((ei, end, d, e["w"]))
            elig = [i for i in info if self.edges[i[0]]["hw"] in XW_HW]
            for ei, end, d, w in info:
                s = 0.0
                for ej, endj, dj, wj in info:
                    if ej == ei and endj == end:
                        continue
                    sin = abs(d[0] * dj[1] - d[1] * dj[0]); cos = d[0] * dj[0] + d[1] * dj[1]
                    if sin < 0.3:
                        continue
                    s = max(s, (wj / 2) / sin + (w / 2) * abs(cos) / sin)
                e = self.edges[ei]
                s_cw = s + 2.7
                s_stop = s_cw + 2.3
                trim = s_stop + 0.6
                e["ta" if end == 0 else "tb"] = trim
                has_cw = len(elig) >= 3 and e["hw"] in XW_HW and s_stop + 6 < e["L"] * 0.6
                if has_cw:
                    P0 = np.array(key)
                    c = P0 + d * s_cw
                    self.crossings.append((c[0], c[1], d[0], d[1], w, "cw"))
                    arrives = (not e["oneway"]) or end == 1
                    if arrives:
                        c2 = P0 + d * s_stop
                        self.crossings.append((c2[0], c2[1], d[0], d[1], w, "stop1" if e["oneway"] else "stop2"))
        self.cross_pts = np.array([(c[0], c[1]) for c in self.crossings]) if self.crossings else np.zeros((0, 2))

    @staticmethod
    def gid(p):
        return (int(round(p[0] * 10)) + 100000) * 1_000_000 + int(round(p[1] * 10)) + 200000

    def edges_in(self, T):
        idx = self.tree.query(T, predicate="intersects")
        return sorted(int(i) for i in idx)

    def graph(self, T):
        ids, nodes, gids, out = {}, [], [], []
        for ei in self.edges_in(T):
            e = self.edges[ei]
            if e["hw"] not in GRAPH_HW:
                continue
            ends = []
            for p in (tuple(e["pts"][0]), tuple(e["pts"][-1])):
                g = self.gid(p)
                if g not in ids:
                    ids[g] = len(nodes); nodes.append([round(p[0], 2), round(p[1], 2)]); gids.append(g)
                ends.append(ids[g])
            d = {"a": ends[0], "b": ends[1], "w": round(e["w"], 1), "lanes": e["lanes"], "oneway": e["oneway"], "hw": e["hw"], "name": e["name"], "len": round(e["L"], 1)}
            if e["bridge"]:
                d["bridge"] = True
            if len(e["pts"]) > 2:
                d["pts"] = [[round(float(x), 1), round(float(y), 1)] for x, y in e["pts"][1:-1]]
            out.append(d)
        return {"tile": None, "nodes": nodes, "gid": gids, "edges": out}


# ---------------------------------------------------------------- context
class Context:
    def __init__(self):
        from tilelib import World
        t = time.time()
        self.world = World(layers=("roads", "areas", "rails"))
        self.land = tilelib.land_polygon()                 # Manhattan's outline, or (area cities) far beyond the built box
        self.extent = tilelib.manhattan_polygon(0).buffer(0)   # what gets tiles: the island, or the box + fringe
        self.land_far = self.extent.buffer(120)
        self.net = Network(self.world)
        self.sea = Polygon()
        if RURAL:
            import terrain
            self.sea = terrain.sea_polygon()
        self.load_s = time.time() - t


def distance_alpha(tree, lo=0.6, span=1.0):
    def f(V):
        if tree is None or len(V) == 0:
            return np.ones(len(V))
        pts = shapely.points(V)
        _, d = tree.query_nearest(pts, return_distance=True, all_matches=False)
        t = np.clip(d / span, 0, 1)
        return lo + (1 - lo) * t * t * (3 - 2 * t)
    return f


def _guardrail_run(pts, out_n, acc):
    """W-beam steel highway guard rail along polyline pts (N,2), facing inward (-out_n): horizontal corrugated rail
    (z=0.52..0.82) + vertical posts every ~4 m (z=-0.35..0.84), draped later onto terrain.H."""
    if len(pts) < 2:
        return []
    rail_col = (0.76, 0.78, 0.80, 1.0)
    post_col = (0.48, 0.50, 0.52, 1.0)
    thick = 0.16
    inner = pts
    outer = pts + out_n * thick
    ln_in = LineString(inner)
    ln_out = LineString(outer)
    # Determine face_left by checking whether out_n points to the left of travel
    d0 = pts[1] - pts[0]
    out_is_left = (out_n[0, 0] * (-d0[1]) + out_n[0, 1] * d0[0]) > 0
    for ln, fl in ((ln_in, not out_is_left), (ln_out, out_is_left)):
        w = wall_strip(ln, 0.52, 0.82, fl, rail_col)
        if w:
            acc.add("guardrail", *w)
    # Top cap of the rail beam
    m = len(inner)
    pos = np.zeros((m * 2, 3)); pos[:m, :2] = inner; pos[m:, :2] = outer; pos[:, 2] = 0.82
    idx = []
    for i in range(m - 1):
        idx += [[i, i + 1, m + i + 1], [i, m + i + 1, m + i]]
    idx = np.asarray(idx, dtype=np.int64)
    e1 = pos[idx[0, 1]] - pos[idx[0, 0]]; e2 = pos[idx[0, 2]] - pos[idx[0, 0]]
    if np.cross(e1, e2)[2] < 0:
        idx = idx[:, ::-1]
    s = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(inner, axis=0), axis=1))])
    uv = np.concatenate([np.column_stack([s, np.zeros(m)]), np.column_stack([s, np.full(m, thick)])]).astype(np.float32)
    nrm = np.tile(np.array([0, 0, 1], np.float32), (m * 2, 1))
    acc.add("guardrail", pos, idx, uv, np.tile(np.array(rail_col, np.float32), (m * 2, 1)), nrm)
    # Vertical steel support posts at each vertex (~4 m apart)
    pw = 0.12
    for i in range(0, m):
        p = inner[i] + out_n[i] * (thick * 0.5)
        t = pts[min(i + 1, m - 1)] - pts[max(i - 1, 0)]
        lt = math.hypot(t[0], t[1]) or 1.0
        tx, ty = t[0] / lt, t[1] / lt
        nx, ny = out_n[i, 0], out_n[i, 1]
        c0 = p - np.array([tx, ty]) * (pw * 0.5) - np.array([nx, ny]) * (pw * 0.5)
        c1 = p + np.array([tx, ty]) * (pw * 0.5) - np.array([nx, ny]) * (pw * 0.5)
        c2 = p + np.array([tx, ty]) * (pw * 0.5) + np.array([nx, ny]) * (pw * 0.5)
        c3 = p - np.array([tx, ty]) * (pw * 0.5) + np.array([nx, ny]) * (pw * 0.5)
        ring = LineString([c0, c1, c2, c3, c0])
        w = wall_strip(ring, -0.35, 0.84, False, post_col)
        if w:
            acc.add("curb", *w)
    # Matching physics wall boxes along the guard rail (for col.json `walls`)
    boxes = []
    # Merge into ~12-16 m straight-ish runs so collider count stays lean
    simp = np.asarray(LineString(inner).simplify(0.25).coords)
    for a, b in zip(simp[:-1], simp[1:]):
        dx, dy = b[0] - a[0], b[1] - a[1]
        L = math.hypot(dx, dy)
        if L < 0.8:
            continue
        mx, my = (a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5
        # Push box slightly outward (behind the rail face)
        ux, uy = dx / L, dy / L
        onx, ony = (-uy, ux) if out_is_left else (uy, -ux)
        thick_col = 0.4
        boxes.append({
            "cx": round(mx + onx * thick_col, 2), "cy": round(my + ony * thick_col, 2),
            "z0": -0.5, "z1": 1.15, "hx": round(L * 0.5 + 0.15, 2), "hy": thick_col,
            "yaw": round(math.atan2(uy, ux), 4),
        })
    return boxes


def _retaining_wall_run(pts, heights, out_n, acc):
    """Cretan limestone / concrete retaining wall along a steep uphill rock cut."""
    if len(pts) < 2:
        return
    col = (0.58, 0.54, 0.46, 1.0)
    thick = 0.45
    inner = pts
    outer = pts + out_n * thick
    d0 = pts[1] - pts[0]
    out_is_left = (out_n[0, 0] * (-d0[1]) + out_n[0, 1] * d0[0]) > 0
    h_med = float(np.clip(np.median(heights), 1.1, 2.0))
    ln_in = LineString(inner)
    w = wall_strip(ln_in, -0.4, h_med, not out_is_left, col)
    if w:
        acc.add("curb", *w)
    # Top coping strip
    m = len(inner)
    pos = np.zeros((m * 2, 3)); pos[:m, :2] = inner; pos[m:, :2] = outer; pos[:, 2] = h_med
    idx = []
    for i in range(m - 1):
        idx += [[i, i + 1, m + i + 1], [i, m + i + 1, m + i]]
    idx = np.asarray(idx, dtype=np.int64)
    e1 = pos[idx[0, 1]] - pos[idx[0, 0]]; e2 = pos[idx[0, 2]] - pos[idx[0, 0]]
    if np.cross(e1, e2)[2] < 0:
        idx = idx[:, ::-1]
    s = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(inner, axis=0), axis=1))])
    uv = np.concatenate([np.column_stack([s, np.zeros(m)]), np.column_stack([s, np.full(m, thick)])]).astype(np.float32)
    nrm = np.tile(np.array([0, 0, 1], np.float32), (m * 2, 1))
    acc.add("curb", pos, idx, uv, np.tile(np.array(col, np.float32), (m * 2, 1)), nrm)


def _add_rural_edges(ctx, road, T, B, owns, acc):
    """Rural/mountain guard rails on steep drop-offs and limestone retaining walls on steep uphill cuts."""
    import terrain
    if not terrain.active():
        return []
    rail_boxes = []
    x0, y0, x1, y1 = T.bounds
    road_chk = road.buffer(0.15) if not road.is_empty else None
    if road_chk is not None:
        shapely.prepare(road_chk)
    for ei in ctx.net.edges_in(B):
        e = ctx.net.edges[ei]
        if e["hw"] not in RURAL_EDGE_HW or e["L"] < 12.0:
            continue
        s0, s1 = min(e["ta"], 8.0), e["L"] - min(e["tb"], 8.0)
        if s1 - s0 < 8.0:
            continue
        sub = substring(e["ls"], s0, s1)
        c = densify(np.asarray(sub.coords)[:, :2], 4.0)
        if len(c) < 3:
            continue
        t = np.zeros_like(c)
        t[1:-1] = c[2:] - c[:-2]; t[0] = c[1] - c[0]; t[-1] = c[-1] - c[-2]
        ln = np.linalg.norm(t, axis=1, keepdims=True); ln[ln < 1e-6] = 1.0
        t /= ln
        n_left = np.column_stack([-t[:, 1], t[:, 0]])
        hw = e["w"] * 0.5

        for side in (-1.0, 1.0):
            out_n = n_left * side
            ep = c + out_n * (hw + 0.55)
            op = c + out_n * (hw + 5.5)
            rp = c + out_n * (hw + 0.85)
            h_e = terrain.H(ep[:, 0], ep[:, 1])
            h_o = terrain.H(op[:, 0], op[:, 1])
            h_nat = terrain.H_nat(op[:, 0], op[:, 1])
            in_tile = (ep[:, 0] >= x0 - 4) & (ep[:, 0] <= x1 + 4) & (ep[:, 1] >= y0 - 4) & (ep[:, 1] <= y1 + 4)
            clear = np.ones(len(c), dtype=bool)
            if road_chk is not None and in_tile.any():
                idx_t = np.nonzero(in_tile)[0]
                clear[idx_t] = ~shapely.contains_xy(road_chk, ep[idx_t, 0], ep[idx_t, 1])

            # Downhill steep drop-off -> W-beam guard rail + physics collider
            is_drop = in_tile & clear & ((h_o < h_e - 1.25) | (h_nat < h_e - 1.8))
            # Uphill steep cut -> limestone retaining wall
            cut_h = np.maximum(h_o - h_e, h_nat - h_e)
            is_cut = in_tile & clear & (~is_drop) & (cut_h > 2.2)

            # Extract contiguous runs for guard rails (clipped to tile ownership on midpoints)
            for mask, kind in ((is_drop, "rail"), (is_cut, "wall")):
                k = 0
                npts = len(mask)
                while k < npts:
                    if not mask[k]:
                        k += 1; continue
                    k0 = k
                    while k < npts and mask[k]:
                        k += 1
                    if k - k0 < 2:
                        continue
                    pts_run = (ep if kind == "rail" else rp)[k0:k]
                    nrm_run = out_n[k0:k]
                    # Keep only segments whose midpoint belongs to this tile (no duplicate geometry across tile borders)
                    mids = (pts_run[:-1] + pts_run[1:]) * 0.5
                    own_seg = np.array([owns(m[0], m[1]) for m in mids])
                    if not own_seg.any():
                        continue
                    # Split by ownership runs
                    s_i = 0
                    while s_i < len(own_seg):
                        if not own_seg[s_i]:
                            s_i += 1; continue
                        s_a = s_i
                        while s_i < len(own_seg) and own_seg[s_i]:
                            s_i += 1
                        sub_p = pts_run[s_a:s_i + 1]
                        sub_n = nrm_run[s_a:s_i + 1]
                        if kind == "rail":
                            rail_boxes.extend(_guardrail_run(sub_p, sub_n, acc))
                        else:
                            _retaining_wall_run(sub_p, cut_h[k0 + s_a:k0 + s_i + 1] * 0.55, sub_n, acc)
    return rail_boxes


def make_far_terrain(ix, iy, ncells=8):
    """Coarse distant terrain LOD mesh for rural/mountain tiles ({ix}_{iy}.far.glb): ncells x ncells grid aligned to the
    exact tile edges so neighbouring far tiles meet with zero seams (128 tris, ~2 KB)."""
    import terrain
    if not terrain.active():
        return []
    x0, y0, x1, y1 = tile_bounds(ix, iy)
    xs = np.linspace(x0, x1, ncells + 1)
    ys = np.linspace(y0, y1, ncells + 1)
    X, Y = np.meshgrid(xs, ys)
    Z = terrain.H(X, Y)
    gx, gy = terrain.grad(X.ravel(), Y.ravel())
    tn = np.column_stack([-gx, -gy, np.ones(X.size)])
    tn /= np.linalg.norm(tn, axis=1, keepdims=True)
    pos = np.column_stack([X.ravel(), Y.ravel(), Z.ravel()])
    uv = np.column_stack([X.ravel(), Y.ravel()]).astype(np.float32)
    col = np.ones((X.size, 4), dtype=np.float32)

    sea = terrain.sea_polygon()
    in_sea = np.zeros(X.size, dtype=bool)
    if not sea.is_empty:
        shapely.prepare(sea)
        in_sea = shapely.contains_xy(sea, X.ravel(), Y.ravel())
    slvl = terrain.sea_level()

    w = ncells + 1
    ter_idx, wat_idx = [], []
    for j in range(ncells):
        for i in range(ncells):
            a = j * w + i; b = a + 1; c = a + w; d = c + 1
            for tri in ((a, b, d), (a, d, c)):
                if in_sea[tri[0]] and in_sea[tri[1]] and in_sea[tri[2]]:
                    wat_idx.append(tri)
                else:
                    ter_idx.append(tri)
    meshes = []
    if ter_idx:
        meshes.append(Mesh("terrain", pos, np.asarray(ter_idx, dtype=np.int64), tn.astype(np.float32), uv, col))
    if wat_idx:
        wpos = pos.copy()
        wpos[:, 2] = slvl
        wnrm = np.tile(np.array([0.0, 0.0, 1.0], dtype=np.float32), (len(wpos), 1))
        meshes.append(Mesh("water", wpos, np.asarray(wat_idx, dtype=np.int64), wnrm, uv, col))
    return meshes


# ---------------------------------------------------------------- the tile
def road_poly(r, g):
    """One drivable way as drawn: its centreline buffered to the kerb-to-kerb width."""
    return g.buffer(road_width(r) / 2, quad_segs=3)


def road_surface(drive_polys, park_lot, B):
    """The asphalt as drawn (also used by props.py to keep everything off it): union, round the concave corners (closing:
    the kerb fillets at intersections, up to ~1.9 m beyond the buffered ways), fill pin holes, add parking lots."""
    if SNAP > 0.002:
        drive_polys = [clean(p) for p in drive_polys]
        park_lot = [clean(p) for p in park_lot]
    road = unary_union(drive_polys) if drive_polys else Polygon()
    if not road.is_empty:
        cr = 2.5 if RURAL else CORNER_R
        road = road.buffer(cr, quad_segs=5).buffer(-cr, quad_segs=5)
        road = strip_small_holes(road, 60.0)
    if park_lot:
        road = unary_union([road] + [p.simplify(0.1) for p in park_lot])
    road = clean(polyonly(road.intersection(B)).simplify(0.06, preserve_topology=True))
    road = unary_union([orient(p, 1.0) for p in polys(road)]) if not road.is_empty else road
    return road


def water_z(g):
    """the surface of a piece of water, relative to its body's level: rivers lie deeper below the streets than ponds"""
    import terrain
    p = g.representative_point()
    return Z_WATER - terrain.river_drop(p.x, p.y)


def bank_height(line):
    """how far down from the ordinary pond wall a quay wall has to reach: the ground along it above its water's level, and the river's own drop"""
    import terrain
    p = np.asarray(line.coords); q = line.interpolate(0.5, normalized=True)
    up = float(np.clip(np.max(terrain.H(p[:, 0], p[:, 1])) - terrain.water_level_at(q.x, q.y), 0.0, 60.0)) if terrain.active() else 0.0
    return up + terrain.river_drop(q.x, q.y)


def build_tile(ctx, ix, iy, debug=False):
    x0, y0, x1, y1 = tile_bounds(ix, iy)
    T = box(x0, y0, x1, y1)
    B = box(x0 - MARGIN, y0 - MARGIN, x1 + MARGIN, y1 + MARGIN)
    world = ctx.world
    acc = Acc()
    info = {}

    def owns(x, y):
        return x0 <= x < x1 and y0 <= y < y1

    # --- inputs
    roads = world.query("roads", B.bounds, margin=40)
    areas = world.query("areas", B.bounds, margin=2)
    drive_polys, ped_polys, path_lines, park_p, plaza_p, water_p, pier_p, park_lot = [], [], [], [], [], [], [], []
    for r, g in roads:
        hw = r["hw"]
        if not RURAL and r["tunnel"]:
            continue
        if hw in DRIVE:
            drive_polys.append(road_poly(r, g))
        elif hw == "pedestrian":
            ped_polys.append(g.buffer(max(r.get("width") or 6, 6) / 2, quad_segs=2, cap_style="flat"))
        elif hw in ("footway", "path", "cycleway"):
            path_lines.append((g, max(r.get("width") or 2.0, 2.0)))
    for a, g in areas:
        k = a["kind"]
        g = g.buffer(0) if not g.is_valid else g
        if k in PARK_KINDS: park_p.append(g)
        elif k in PLAZA_KINDS: plaza_p.append(g)
        elif k == "water": water_p.append(g)
        elif k == "pier": pier_p.append(g)
        elif k == "parking": park_lot.append(g)
    if RURAL and not ctx.sea.is_empty:
        sp = ctx.sea.intersection(B)
        if not sp.is_empty:
            water_p.append(sp)

    if SNAP > 0.002:
        ped_polys = [clean(p) for p in ped_polys]   # drive_polys / park_lot: in road_surface
        park_p = [clean(p) for p in park_p]; plaza_p = [clean(p) for p in plaza_p]; water_p = [clean(p) for p in water_p]
        pier_p = [clean(p) for p in pier_p]

    road = road_surface(drive_polys, park_lot, B)

    # --- land / water
    land = clean(polyonly(unary_union([ctx.land.intersection(B)] + [p.intersection(B) for p in pier_p])))
    wat = polyonly(unary_union(water_p).intersection(B)) if water_p else Polygon()
    if pier_p:
        wat = polyonly(wat.difference(unary_union(pier_p)))
    land = clean(land.difference(wat)) if not wat.is_empty else land
    water = clean(polyonly(B.difference(land)))

    # --- baked edge darkening (gutter / kerb AO): bands near the road boundary get alpha from the distance to it
    segs = []
    for l in linesof(road.boundary):
        c = np.asarray(l.coords)
        segs += [LineString(c[i:i + 2]) for i in range(len(c) - 1)]
    ctree = STRtree(segs) if segs else None
    afn = distance_alpha(ctree, 0.62, 1.0)
    afn_road = distance_alpha(ctree, 0.78, 0.9)
    BW = 1.0

    def banded(g, fn, mat, z, color=(1, 1, 1)):
        if g.is_empty:
            return
        inner = clean(g.buffer(-BW, quad_segs=2, join_style="mitre", mitre_limit=2.0))
        band = clean(g.difference(inner)) if not inner.is_empty else g
        acc.flat(mat, tri_geom(band.intersection(T), z, fn, color))
        if not inner.is_empty:
            acc.flat(mat, tri_geom(inner.intersection(T), z, None, color))

    rail_boxes = []
    if RURAL:
        def _diff(a, b):
            return a if (a.is_empty or b.is_empty) else clean(polyonly(a.difference(b)))
        shoulder = clean(polyonly(road.buffer(1.5, quad_segs=2).difference(road).intersection(land))) if not road.is_empty else Polygon()
        plaza = polyonly(unary_union(plaza_p + ped_polys).intersection(B)) if (plaza_p or ped_polys) else Polygon()
        plaza = _diff(_diff(clean(polyonly(plaza.simplify(0.08).intersection(land))) if not plaza.is_empty else Polygon(), road), shoulder)
        park = polyonly(unary_union(park_p).intersection(B)) if park_p else Polygon()
        park = _diff(_diff(_diff(clean(polyonly(park.simplify(0.1).intersection(land))) if not park.is_empty else Polygon(), plaza), road), shoulder)
        terrain_land = _diff(_diff(_diff(_diff(land, road), shoulder), plaza), park)
        sidewalk = curb_top = Polygon()
        plaza_r, park_r = plaza, park

        banded(road, afn_road, "road", 0.0)
        acc.flat("shoulder", tri_geom(shoulder.intersection(T), 0.0, afn))
        acc.flat("terrain", tri_geom(terrain_land.intersection(T), 0.0))
        acc.flat("plaza", tri_geom(plaza_r.intersection(T), 0.02, afn))
        acc.flat("grass", tri_geom(park_r.intersection(T), 0.02))
        acc.flat("water", tri_geom(water.intersection(T), 0.0))

        rail_boxes = _add_rural_edges(ctx, road, T, B, owns, acc)
    else:
        plaza = polyonly(unary_union(plaza_p + ped_polys).intersection(B)) if (plaza_p or ped_polys) else Polygon()
        plaza = clean(plaza.simplify(0.08).intersection(land).difference(road))
        park = polyonly(unary_union(park_p).intersection(B)) if park_p else Polygon()
        park = clean(park.simplify(0.1).intersection(land).difference(plaza).difference(road))
        sidewalk0 = clean(land.difference(road).difference(plaza).difference(park))
        ext = road.buffer(KERB_TOP_W, join_style="mitre", mitre_limit=2.0) if not road.is_empty else Polygon()
        ext = clean(ext)
        raised0 = unary_union([sidewalk0, plaza, park])
        curb_top = clean(ext.difference(road).intersection(raised0))
        sidewalk = clean(sidewalk0.difference(ext))
        plaza_r = clean(plaza.difference(ext))
        park_r = clean(park.difference(ext))

        banded(road, afn_road, "road", 0.0)
        banded(sidewalk, afn, "sidewalk", KERB_H)
        acc.flat("plaza", tri_geom(plaza_r.intersection(T), KERB_H, afn))
        acc.flat("grass", tri_geom(park_r.intersection(T), KERB_H))
        acc.flat("curb", tri_geom(curb_top.intersection(T), KERB_H, None, (0.78, 0.78, 0.76)))
        under = clean(polyonly(road.intersection(wat))) if not (road.is_empty or wat.is_empty) else Polygon()      # the river goes on under a bridge
        for g in polys(polyonly(unary_union([water, under.buffer(0.02)]).intersection(T))) if not under.is_empty else polys(water.intersection(T)):
            acc.flat("water", tri_geom(g, water_z(g)))

        # --- kerb faces: road boundary where it touches a raised surface (road is on the left of the oriented boundary)
        if not road.is_empty:
            zone = raised0.buffer(0.1)
            for l in linesof(road.boundary.intersection(zone).intersection(T)):
                # the overlay may return the outline reversed: ask on which side the road really is
                q, e = l.interpolate(0.5, normalized=True), l.interpolate(min(l.length, 0.5 * l.length + 0.05))
                dx, dy = e.x - q.x, e.y - q.y
                dl = math.hypot(dx, dy) or 1.0
                left = road.distance(Point(q.x - dy / dl * 0.05, q.y + dx / dl * 0.05)) < 1e-6
                w = wall_strip(l, 0.0, KERB_H, left, (0.82, 0.82, 0.8, 1.0))
                if w:
                    acc.add("curb", w[0], w[1], w[2], w[3], w[4])
        bridges.add(ctx, road, water, T, acc)
        # --- sea wall / pond banks: raised boundary facing water
        if not water.is_empty and not raised0.is_empty:
            rz = clean(unary_union([orient(p, 1.0) for p in polys(raised0)]))
            for l in linesof(rz.boundary.intersection(water.buffer(0.15)).intersection(T)):
                for ll in (l,):
                    w = wall_strip(ll, Z_WATER - 0.1 - bank_height(ll), KERB_H, False, (0.55, 0.55, 0.55, 1.0))   # raised surface is on the left, wall faces right (water)
                    if w:
                        acc.add("curb", w[0], w[1], w[2], w[3], w[4])

    # --- barriers: where the drivable area ends on the asphalt (bridges off the island, the area cities' limits) a concrete
    #     barrier stands across the road; buildings.py puts the matching invisible walls into col.json (tilelib.edge_walls)
    #     and a lower parapet along the rest of that edge (shore, river banks, the city limit), so no wall is invisible
    D = tilelib.drivable(land, road if not road.is_empty else None, B)
    if not D.contains(T):
        edge = D.boundary.intersection(T)
        on_road = edge.intersection(road.buffer(0.6)) if not road.is_empty else None
        for l in (linesof(on_road) if on_road is not None else []):
            if l.length >= 0.8:
                for g in barrier(l, D):
                    acc.add("curb", *g)
        if not RURAL:
            rest = edge.difference(road.buffer(0.6)) if not road.is_empty else edge
            for l in linesof(rest):
                if l.length >= 0.8:
                    for g in barrier(l, D, h=0.75, t=0.35):
                        acc.add("curb", *g)

    # --- park paths (footways inside parks)
    if path_lines and not park_r.is_empty:
        pp = unary_union([g.buffer(w / 2, quad_segs=2, cap_style="flat") for g, w in path_lines if g.intersects(park_r)])
        pp = clean(pp.intersection(park_r).simplify(0.05)) if not pp.is_empty else pp
        acc.flat("plaza", tri_geom(pp.intersection(T), (0.03 if RURAL else KERB_H + 0.012), None, (0.92, 0.9, 0.86)))

    # --- surface rail
    rails = [(r, g) for r, g in world.query("rails", B.bounds, margin=2) if r["kind"] in ("rail", "tram", "light_rail") and not r["tunnel"]]
    if rails:
        rp = unary_union([g.buffer(1.3, quad_segs=1, cap_style="flat") for _, g in rails]).intersection(T)
        acc.flat("rail", tri_geom(rp, 0.03))

    # --- markings from the global network: lane lines trimmed at intersections, crosswalks, stop lines
    net = ctx.net
    for ei in net.edges_in(B):
        e = net.edges[ei]
        hw = e["hw"]
        if hw not in MARK_HW or e["L"] < 12:
            continue
        s0, s1 = (min(e["ta"], 6.0), e["L"] - min(e["tb"], 6.0)) if RURAL else (e["ta"], e["L"] - e["tb"])
        if s1 - s0 < 8:
            continue
        sub = substring(e["ls"], s0, s1)
        c = densify(np.asarray(sub.coords)[:, :2], 4.0)
        w, n, ow = e["w"], e["lanes"], e["oneway"]
        if RURAL:
            if hw in RURAL_EDGE_HW:
                # Mountain pass road markings: solid white edge lines on both sides + crisp white dashed centre line
                edge_off = max(2.0, w * 0.5 - 0.28)
                ribbon(offset_pts(c, edge_off), 0.12, Z_MARK, WHITE, owns, acc)
                ribbon(offset_pts(c, -edge_off), 0.12, Z_MARK, WHITE, owns, acc)
                if not ow and w >= 6.5:
                    dashes(c, 0.0, 0.14, 4.0, 5.0, Z_MARK, WHITE, owns, acc)
            continue
        park_w = 5.0 if hw in ("primary", "secondary", "tertiary", "residential", "unclassified") else 0.0
        tw = max(w - park_w, 3.0)
        lw = tw / n
        if not ow and n >= 2:   # the country's centre line: double yellow (US, Canada, Korea), white solid (Japan), white dashes
            cl = CENTRE_LINE.get(tilelib.CITY_ID, "white_dash")
            if cl == "yellow2":
                for o in (-0.14, 0.14):
                    ribbon(offset_pts(c, o), 0.12, Z_MARK, YELLOW, owns, acc)
            elif cl == "white_solid":
                ribbon(c, 0.15, Z_MARK, WHITE, owns, acc)
            else:
                dashes(c, 0.0, 0.15, 4.0, 6.0, Z_MARK, WHITE, owns, acc)
            half = n // 2
            for k in range(1, half):
                for sgn in (-1, 1):
                    dashes(c, sgn * k * lw, 0.14, 3.0, 9.0, Z_MARK, WHITE, owns, acc)
        elif ow and n >= 2:
            for k in range(1, n):
                dashes(c, (k - n / 2) * lw, 0.14, 3.0, 9.0, Z_MARK, WHITE, owns, acc)
    if not RURAL:
        for cx, cy, dx, dy, w, kind in net.crossings:
            if not owns(cx, cy):
                continue
            d = np.array([dx, dy]); nn = np.array([-dy, dx]); c0 = np.array([cx, cy])
            if kind == "cw":
                hw_, dep = w / 2 - 0.25, 1.6
                P = np.array([c0 - nn * hw_ - d * dep, c0 + nn * hw_ - d * dep, c0 + nn * hw_ + d * dep, c0 - nn * hw_ + d * dep])
                pos = np.column_stack([P, np.full(4, Z_MARK)])
                uv = np.array([[0, 0], [2 * hw_, 0], [2 * hw_, 2 * dep], [0, 2 * dep]], dtype=np.float32)   # local metres: u across, v along the road
                acc.add("crosswalk", pos, np.array([[0, 2, 1], [0, 3, 2]]), uv, np.tile(np.array([1, 1, 1, 1], dtype=np.float32), (4, 1)))
            else:
                right = np.array([-dy, dx])      # right of the approaching traffic (heading -d)
                if kind == "stop1":
                    a, b = -(w / 2 - 0.3), (w / 2 - 0.3)
                else:
                    a, b = 0.25, w / 2 - 0.3
                sgn = 1.0
                pa, pb = c0 + right * a * sgn, c0 + right * b * sgn
                P = np.array([pa - d * 0.25, pb - d * 0.25, pb + d * 0.25, pa + d * 0.25])
                pos = np.column_stack([P, np.full(4, Z_MARK)])
                acc.add("marking", pos, np.array([[0, 2, 1], [0, 3, 2]]), P.astype(np.float32), np.tile(np.array(WHITE, dtype=np.float32), (4, 1)))

    meshes = acc.meshes()
    graph = net.graph(T)
    graph["tile"] = [ix, iy]
    info["rail_boxes"] = rail_boxes
    if debug:
        info["polys"] = {"curb": curb_top.intersection(T), "road": road.intersection(T), "sidewalk": sidewalk.intersection(T), "plaza": plaza_r.intersection(T), "park": park_r.intersection(T),
                         "water": water.intersection(T), "land": land.intersection(T), "T": T}
    return meshes, graph, info


def write_tile(ctx, ix, iy, outdir):
    t = time.time()
    global SNAP
    meshes = None
    info = {}
    for snap in (0.002, 0.02, 0.1):    # GEOS topology errors on bad OSM data: retry with all inputs snapped to a coarser grid
        SNAP = snap
        try:
            meshes, graph, info = build_tile(ctx, ix, iy)
            break
        except Exception as ex:
            print(f"tile {ix},{iy} failed at snap {snap}: {ex!r}", flush=True)
    SNAP = 0.002
    if meshes is None:
        return None
    import terrain
    meshes = terrain.drape(meshes)      # onto the city's real ground (no-op for a flat city): docs/cities.md "Terrain"
    name = tile_name(ix, iy)
    size = 0
    tris = sum(len(m.idx) for m in meshes)
    if tris:
        size = write_glb(os.path.join(outdir, f"{name}.ground.glb"), meshes, (ix, iy), name)
    if RURAL and terrain.active():
        far_m = make_far_terrain(ix, iy)
        if far_m:
            write_glb(os.path.join(outdir, f"{name}.far.glb"), far_m, (ix, iy), name + "_far")
    os.makedirs(tilelib.GRAPH_DIR, exist_ok=True)
    with open(os.path.join(tilelib.GRAPH_DIR, f"{name}.graph.json"), "w") as f:
        json.dump(graph, f, separators=(",", ":"))
    rails_p = os.path.join(tilelib.GRAPH_DIR, f"{name}.rails.json")
    rail_boxes = info.get("rail_boxes") or []
    if rail_boxes:
        with open(rails_p, "w") as f:
            json.dump(rail_boxes, f, separators=(",", ":"))
    elif os.path.exists(rails_p):
        os.remove(rails_p)
    return {"tile": (ix, iy), "tris": int(tris), "bytes": size, "secs": time.time() - t, "edges": len(graph["edges"])}


def all_tiles(ctx):
    x0, y0, x1, y1 = ctx.land_far.bounds
    out = []
    land20 = ctx.extent.buffer(20)
    shapely.prepare(land20)
    for ix in range(int(math.floor(x0 / TILE)), int(math.floor(x1 / TILE)) + 1):
        for iy in range(int(math.floor(y0 / TILE)), int(math.floor(y1 / TILE)) + 1):
            if land20.intersects(box(*tile_bounds(ix, iy))):
                out.append((ix, iy))
    return out


_CTX = None


def _work(t):
    return write_tile(_CTX, t[0], t[1], _OUT)


_OUT = tilelib.OUT_TILES


def main():
    global _CTX, _OUT
    ap = argparse.ArgumentParser()
    ap.add_argument("--box", nargs=4, type=int, metavar=("IX0", "IX1", "IY0", "IY1"))
    ap.add_argument("--tile", nargs=2, type=int)
    ap.add_argument("--tiles", help="ix,iy;ix,iy;...")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--jobs", type=int, default=1)
    ap.add_argument("--out", default=tilelib.OUT_TILES)
    ap.add_argument("--meshopt", action="store_true", help="compress each ground.glb with gltf-transform meshopt (npx, if available)")
    a = ap.parse_args()
    _OUT = a.out
    os.makedirs(_OUT, exist_ok=True)
    _CTX = Context()
    print(f"data loaded in {_CTX.load_s:.1f}s, {len(_CTX.net.edges)} graph edges, {len(_CTX.net.crossings)} crossing marks", flush=True)
    if a.tile: tiles = [tuple(a.tile)]
    elif a.tiles: tiles = [tuple(int(v) for v in t.split(",")) for t in a.tiles.split(";")]
    elif a.box: tiles = [(i, j) for i in range(a.box[0], a.box[1] + 1) for j in range(a.box[2], a.box[3] + 1)]
    elif a.all: tiles = all_tiles(_CTX)
    else:
        ap.error("give --box, --tile or --all")
    t0 = time.time()
    res = []
    if a.jobs > 1:
        import multiprocessing as mp
        with mp.get_context("fork").Pool(a.jobs) as p:
            for r in p.imap_unordered(_work, tiles, chunksize=2):
                if r: res.append(r)
    else:
        for t in tiles:
            r = write_tile(_CTX, *t, _OUT)
            if r: res.append(r)
            if r and len(tiles) <= 12:
                print(f"  tile {r['tile']}: {r['tris']} tris {r['bytes'] / 1024:.0f} KB {r['secs']:.1f}s", flush=True)
    dt = time.time() - t0
    if res:
        tr = [r["tris"] for r in res]; by = [r["bytes"] for r in res]
        print(f"{len(res)}/{len(tiles)} tiles in {dt:.0f}s ({len(res) / dt:.2f} tiles/s); tris mean {np.mean(tr):.0f} max {max(tr)}; raw KB mean {np.mean(by) / 1024:.0f} max {max(by) / 1024:.0f}; total {sum(by) / 1e6:.1f} MB")
    if a.meshopt:
        meshopt_all(_OUT, [r["tile"] for r in res])
        if RURAL:
            meshopt_all(_OUT, [r["tile"] for r in res], ext="far")


def meshopt_all(outdir, tiles, ext="ground", level=None):
    """meshopt every {tile}.{ext}.glb in one node process per 150 files (tools/nyc/meshopt_batch.mjs; npx per file costs seconds)."""
    import shutil, subprocess
    if not shutil.which("node"):
        print("node not found: skipping meshopt"); return
    files = [os.path.join(outdir, f"{ix}_{iy}.{ext}.glb") for ix, iy in tiles]
    files = [f for f in files if os.path.exists(f)]
    script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "meshopt_batch.mjs")
    for k in range(0, len(files), 150):
        cmd = ["node", script] + (["--level", level] if level else []) + files[k:k + 150]
        r = subprocess.run(cmd, capture_output=True, text=True)
        print((r.stdout.strip().splitlines() or [""])[-1], (r.stderr.strip().splitlines() or [""])[-1] if r.returncode else "", flush=True)


if __name__ == "__main__":
    main()
