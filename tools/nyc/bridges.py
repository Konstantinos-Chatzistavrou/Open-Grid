#!/usr/bin/env python3
"""What carries a road over the water: stone or iron arches, or a girder on piers, under every deck that ground.py draws across a river.

The deck itself (asphalt, markings, railing) comes from ground.py. This adds the two faces, the vault or the underside, the piers with their pointed cutwaters and a
cornice, in the `curb` material. The piers are laid out along the bridge's own centre line over the whole river, so a bridge cut by tile borders fits together.
Form and colour per city; the famous ones by name (measured on photographs, approximate)."""
import json, math, os, re

import numpy as np
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import linemerge, unary_union
from shapely.strtree import STRtree

import tilelib as tl

STONE, BRICK, STEEL, CONCRETE = (.80, .74, .62), (.42, .22, .16), (.20, .22, .24), (.66, .65, .62)
# city: (form, colour, span in metres)
STYLE = {"paris": ("arch", STONE, 24), "london": ("arch", (.70, .69, .64), 36), "amsterdam": ("arch", BRICK, 9), "berlin": ("arch", (.62, .48, .37), 20), "madrid": ("arch", (.68, .64, .57), 16),
         "chicago": ("girder", (.26, .13, .10), 60), "melbourne": ("arch", (.55, .52, .47), 26)}
NAMED = {"london": {"Westminster Bridge": ("arch", (.17, .36, .27), 34), "Blackfriars Bridge": ("arch", (.55, .13, .11), 55), "Southwark Bridge": ("arch", (.25, .42, .36), 48), "Lambeth Bridge": ("arch", (.50, .14, .12), 48),
                    "London Bridge": ("arch", CONCRETE, 85), "Waterloo Bridge": ("arch", (.82, .81, .77), 74), "Tower Bridge": ("girder", (.25, .42, .52), 61)},
         "paris": {"Pont Neuf": ("arch", STONE, 17), "Pont Alexandre III": ("arch", (.55, .56, .54), 109)}}
PIER, DROP = 1.4, 1.0        # half a pier along the bridge; how far it goes below the water line


def _load(ctx):
    """[(centre line over the water, style)] of the whole city, once per process"""
    if hasattr(ctx, "_bridges"):
        return ctx._bridges
    W = [g if g.is_valid else g.buffer(0) for a, g in zip(ctx.world.items["areas"], ctx.world.geoms["areas"]) if a["kind"] == "water"]
    tree = STRtree(W) if W else None; by = {}
    from ground import DRIVE
    for r, g in zip(ctx.world.items["roads"], ctx.world.geoms["roads"]):
        if tree is None or r["tunnel"] or r["hw"] not in DRIVE or not r["bridge"]:
            continue
        k = tree.query(g, predicate="intersects")
        if len(k):
            wet = g.intersection(unary_union([W[i] for i in k]).buffer(1.0))
            by.setdefault(r["name"] or f"#{r['id']}", []).extend(p for p in getattr(wet, "geoms", [wet]) if p.geom_type == "LineString" and p.length > .5)
    L = []
    for name, ls in by.items():
        m = linemerge(ls) if len(ls) > 1 else ls[0]; st = NAMED.get(tl.CITY_ID, {}).get(name) or STYLE.get(tl.CITY_ID, ("girder", CONCRETE, 32))
        L += [(p, st) for p in getattr(m, "geoms", [m]) if p.length >= 4]
    ctx._bridges = (L, STRtree([p for p, _ in L]) if L else None)
    return ctx._bridges


class _Mesh:
    def __init__(self): self.p, self.i, self.u, self.c = [], [], [], []
    def quad(self, a, b, c, d, rgb, uv):
        n = len(self.p); self.p += [a, b, c, d]; self.i += [(n, n + 1, n + 2), (n, n + 2, n + 3)]; self.u += uv; self.c += [(*rgb, 1.0)] * 4


def add(ctx, road, water, T, acc):
    """faces, vaults and piers under the edges of `road` that hang over `water` inside the tile T"""
    import terrain
    from ground import linesof
    L, tree = _load(ctx)
    if tree is None or water.is_empty or road.is_empty:
        return 0
    M = _Mesh(); H = lambda q: float(terrain.H(np.array([q[0]]), np.array([q[1]]))[0])
    for e in linesof(road.boundary.intersection(water.buffer(0.15)).intersection(T)):
        if e.length < .4:
            continue
        mid = e.interpolate(.5, normalized=True); k = tree.nearest(mid); line, (form, rgb, span) = L[k]
        far = line.distance(mid) > 22                                                        # a riverside road that hangs over the bank: a plain quay wall
        n = max(1, round(line.length / span)); S = line.length / n; pw = min(PIER, S * .12); lvl = terrain.water_level_at(mid.x, mid.y) - .5 - terrain.river_drop(mid.x, mid.y); rgb = np.array((.60, .59, .56) if far else rgb)
        # corner points of the edge, a point every metre or so and one on each side of every pier face
        c = np.asarray(e.coords)[:, :2]; d = [0.0]
        for a, b in zip(c[:-1], c[1:]): d.append(d[-1] + float(np.linalg.norm(b - a)))
        step = 1.0 if form == "arch" else 3.0; D = sorted(set(np.round(np.concatenate([d, np.arange(step, e.length, step)]), 3)))
        P = [np.array(e.interpolate(x).coords[0]) for x in D]; s = [line.project(Point(*p)) for p in P]
        def bottom(p, x, h):
            """height of the lower edge of the face at x metres along the bridge, h: the deck there"""
            t = x % S; pier = min(t, S - t) < pw and 1e-6 < x < line.length - 1e-6
            if far or h - lvl < 1.3 or pier: return lvl - DROP
            if form == "girder": return h - min(1.5, .55 * (h - lvl))
            u = (t - S / 2) / (S / 2 - pw); spring = lvl + .12 * (h - lvl); return spring + (h - .75 - spring) * math.sqrt(max(0.0, 1 - u * u))
        m = P[len(P) // 2]; j = min(len(P) - 1, len(P) // 2 + 1); i0 = max(0, j - 1); t = P[j] - P[i0]; t = t / (np.linalg.norm(t) or 1); nrm = np.array([t[1], -t[0]])      # right of the edge
        flip = road.contains(Point(*(m + nrm * .2))); o = -nrm if flip else nrm      # o: towards the water
        up = 0.0
        for q in range(len(P) - 1):
            a, b, sa, sb = P[q], P[q + 1], s[q], s[q + 1]
            if np.linalg.norm(b - a) < 1e-3: continue
            ha, hb = H(a), H(b); parts = [(a, b, sa, sb, ha, hb)]
            for f0, f1, x0, x1, h0, h1 in parts:
                za, zb = bottom(f0, x0, h0), bottom(f1, x1, h1)
                if abs(za - zb) > 1.2 and form == "arch" or (za < lvl) != (zb < lvl):       # the side of a pier: upright
                    za, zb = (max(za, zb),) * 2 if (za < lvl) != (zb < lvl) else (za, zb)
                A0, B0, B1, A1 = (*f0, za - h0), (*f1, zb - h1), (*f1, up - .02), (*f0, up - .02); uv = [(D[q], za), (D[q + 1], zb), (D[q + 1], h1), (D[q], h0)]
                if flip: M.quad(B0, A0, A1, B1, rgb, [uv[1], uv[0], uv[3], uv[2]])
                else: M.quad(A0, B0, B1, A1, rgb, uv)
                if far: continue
                ia, ib = (np.array(line.interpolate(x).coords[0]) for x in (x0, x1)); ga, gb = za - H(ia), zb - H(ib); w = float(np.linalg.norm(ia - f0))
                V = [(*f0, za - h0), (*ia, ga), (*ib, gb), (*f1, zb - h1)]; uv = [(D[q], 0), (D[q], w), (D[q + 1], w), (D[q + 1], 0)]
                if flip: V, uv = V[::-1], uv[::-1]
                M.quad(*V, rgb * .62, uv)                                                    # vault or underside
                c0, c1 = f0 + o * .22, f1 + o * .22                                           # cornice under the railing
                R = [((*f0, -.42), (*f1, -.42), (*c1, -.30), (*c0, -.30)), ((*c0, -.30), (*c1, -.30), (*c1, .06), (*c0, .06)), ((*c0, .06), (*c1, .06), (*f1, .06), (*f0, .06))]
                for r in R: M.quad(*(r if not flip else (r[1], r[0], r[3], r[2])), rgb * 1.08, [(D[q], 0), (D[q + 1], 0), (D[q + 1], .35), (D[q], .35)])
        if far: continue
        lo, hi = min(s), max(s)
        for i in range(1, n):                                                                # piers: side walls through the whole width, pointed cutwater outside
            x = i * S
            if not lo <= x < hi: continue
            q = next((q for q in range(len(P) - 1) if min(s[q], s[q + 1]) <= x < max(s[q], s[q + 1])), None)
            if q is None: continue
            g = (x - s[q]) / ((s[q + 1] - s[q]) or 1); p = P[q] + (P[q + 1] - P[q]) * g; h = H(p); a = (P[q + 1] - P[q]) / np.linalg.norm(P[q + 1] - P[q]); inn = np.array(line.interpolate(x).coords[0])
            if h - lvl < 1.3: continue
            low, top = lvl - DROP, (lvl + .62 * (h - lvl) if form == "arch" else h - .9)
            for sg in (-1, 1):
                e0, e1 = p + a * pw * sg, inn + a * pw * sg; tz = (lvl + .3 * (h - lvl)) if form == "arch" else h - .9
                Q = [(*e0, low - H(e0)), (*e1, low - H(e1)), (*e1, tz - H(e1)), (*e0, tz - H(e0))]; w = float(np.linalg.norm(e1 - e0)); uv = [(0, 0), (w, 0), (w, tz - low), (0, tz - low)]
                M.quad(*Q, rgb * .75, uv); M.quad(*Q[::-1], rgb * .75, uv[::-1])
            nose = p + o * (1.9 if form == "arch" and S > 12 else .5); T3 = [p - a * pw, nose, p + a * pw]; f = lambda v, z: (*v, z - H(v))
            for v0, v1 in ((T3[0], T3[1]), (T3[1], T3[2])):
                w = float(np.linalg.norm(v1 - v0)); r = [f(v0, low), f(v1, low), f(v1, top), f(v0, top)]; M.quad(*(r if not flip else (r[1], r[0], r[3], r[2])), rgb * 1.04, [(0, 0), (w, 0), (w, top - low), (0, top - low)])
            r = [f(T3[0], top), f(T3[1], top), f(T3[2], top), f(p, top + .8)]
            M.quad(*(r if not flip else (r[2], r[1], r[0], r[3])), rgb * 1.1, [(0, 0), (1, 0), (1, 1), (0, 1)])
    if M.p:
        acc.add("curb", np.array(M.p, float), np.array(M.i, np.int64), np.array(M.u, float), np.array(M.c, float))
    return len(M.i)
