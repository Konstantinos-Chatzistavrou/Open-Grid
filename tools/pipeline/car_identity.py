#!/usr/bin/env python3
"""
Apache-2.0 — A car's own identity: real-world marks off, then a reshape that is MEASURED (docs/car_distinctness.md).

Used by sketchfab_gta6_blender.py after the wheels are grouped. Per car in car_identity.json:

  demark   faces whose material is a badge / plate / logo sheet are deleted (on a wheel: plain metal). Tyre lettering and
           caliper lettering go by position on the wheel, because they live inside a shared texture; the pixels under every
           removed or re-materialled face are painted over too, so the mark is not left inside the file.
  reshape  one smooth field moves every layer of the car together (body, glass, cabin, engine), so nothing pokes through:
             deck   height change at 7 stations nose, front axle, cowl, middle, backlight, rear axle, tail (m)
             width  width change at the same stations (fraction)
             roof_dz / roof_w / cabin_dy   greenhouse height (m), width (fraction), slide back (m)
             nose_len / tail_len           overhangs (m)
           Around each wheel the field fades to nothing lengthwise and in height: wheelbase, ride height and tyre radius
           stay what the physics uses. Wheels move sideways with their arches.
           The whole field is then multiplied by one number, solved so the outline difference reaches `target` percent.
"""
import json
import math
import os
import re

import bpy
import numpy as np
from mathutils import Matrix

import car_distinctness as D

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG = os.path.join(HERE, "car_identity.json")
WHEELS = ("wheel_FL", "wheel_FR", "wheel_RL", "wheel_RR")

# badge / logo / plate SHEETS by material name, however the source spells them ("BadgeA_Material", "badges33", "EXT_Logos.001")
MARK_MAT = re.compile(r"badge|logo|emblem|licen[cs]eplate|manufacturerplate|numberplate|sticker|wordmark|branding|decals?_flat_alfa_logo|"
                      r"momotext|momohorn|win_decal|n2o_decal|carrozzeria", re.I)


def config(cid):
    c = json.load(open(CONFIG))
    return {**c["defaults"], **c["cars"].get(cid, {})}


def set_on_ground(cfg, mesh_objs):
    """some sources have a part hanging below the tyres, so 'lowest point = road' left the car in the air"""
    if cfg["ground_dz"]:
        for o in mesh_objs():
            o.data.transform(Matrix.Translation((0, 0, cfg["ground_dz"])))
        bpy.context.view_layer.update()


# --------------------------------------------------------------------------------------------------------------- marks
def flat_material(name, rgb, metallic, rough):
    m = bpy.data.materials.get(name)
    if m is None:
        m = bpy.data.materials.new(name); m.use_nodes = True
        b = m.node_tree.nodes["Principled BSDF"]
        b.inputs["Base Color"].default_value = (*rgb, 1); b.inputs["Metallic"].default_value = metallic; b.inputs["Roughness"].default_value = rough
    return m


def images_of(m):
    return [n.image for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and n.image] if m and m.node_tree else []


class Painter:
    """paints over the texels under given UV triangles with the colour just outside them"""
    def __init__(self):
        self.jobs = {}

    def add(self, o, tris, mat):
        if not len(tris) or not o.data.uv_layers:
            return
        uv = np.empty(len(o.data.loops) * 2, np.float32); o.data.uv_layers.active.data.foreach_get("uv", uv)
        uv = uv.reshape(-1, 2)[tris]
        for img in images_of(mat):
            self.jobs.setdefault(img.name, []).append(uv)

    def run(self):
        for name, L in self.jobs.items():
            img = bpy.data.images[name]; w, h = img.size
            if not w or not h:
                continue
            mask = np.zeros((h, w), bool)
            for U in L:
                U = U - np.floor(U.min(axis=1, keepdims=True))
                for t in U * (w, h):
                    x0, y0 = np.floor(t.min(0)).astype(int); x1, y1 = np.ceil(t.max(0)).astype(int) + 1
                    if x1 - x0 > w or y1 - y0 > h:
                        continue
                    X, Y = np.meshgrid(np.arange(x0, x1) + .5, np.arange(y0, y1) + .5)
                    a, b, c = t
                    s = [(q[0] - p[0]) * (Y - p[1]) - (q[1] - p[1]) * (X - p[0]) for p, q in ((a, b), (b, c), (c, a))]
                    ins = ((s[0] >= -1) & (s[1] >= -1) & (s[2] >= -1)) | ((s[0] <= 1) & (s[1] <= 1) & (s[2] <= 1))
                    yy, xx = np.nonzero(ins); mask[(yy + y0) % h, (xx + x0) % w] = True
            if not mask.any():
                continue
            px = np.empty(w * h * 4, np.float32); img.pixels.foreach_get(px); px = px.reshape(h, w, 4)
            px[mask, :3] = np.median(px[mask][:, :3], axis=0)
            img.pixels.foreach_set(px.ravel()); img.update(); img.pack()


def loop_tris(o):
    me = o.data; me.calc_loop_triangles(); n = len(me.loop_triangles)
    a = np.empty(n * 3, np.int32); me.loop_triangles.foreach_get("loops", a)
    p = np.empty(n, np.int32); me.loop_triangles.foreach_get("polygon_index", p)
    return a.reshape(-1, 3), p


def components(n, e):
    """smallest index of its connected piece for each of n vertices, given (m,2) edges"""
    lab = np.arange(n)
    while True:   # label propagation with pointer jumping
        m = np.minimum(lab[e[:, 0]], lab[e[:, 1]]); new = lab.copy()
        for q in (e[:, 0], e[:, 1], lab[e[:, 0]], lab[e[:, 1]]):
            np.minimum.at(new, q, m)
        new = new[new]
        if (new == lab).all():
            return lab
        lab = new


def pieces(o, P):
    """per face: number of its loose piece (vertices at the same place count as joined); per piece: bounds"""
    me = o.data
    _, w = np.unique(np.round(P * 2e4).astype(np.int64), axis=0, return_inverse=True); w = w.ravel()
    e = np.empty(len(me.edges) * 2, np.int64); me.edges.foreach_get("vertices", e)
    lab = components(w.max() + 1, w[e.reshape(-1, 2)])[w]; _, v = np.unique(lab, return_inverse=True); n = v.max() + 1
    lo, hi = np.full((n, 3), 1e9), np.full((n, 3), -1e9); np.minimum.at(lo, v, P); np.maximum.at(hi, v, P)
    ls = np.empty(len(me.polygons), np.int32); me.polygons.foreach_get("loop_start", ls)
    vi = np.empty(len(me.loops), np.int32); me.loops.foreach_get("vertex_index", vi)
    return v[vi[ls]], lo, hi


def delete_faces(o, kill):
    import bmesh
    bm = bmesh.new(); bm.from_mesh(o.data); bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[bm.faces[i] for i in np.nonzero(kill)[0]], context="FACES"); bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS"); bm.to_mesh(o.data); bm.free()


def slot(o, m):
    names = [x.name if x else "" for x in o.data.materials]
    if m.name not in names:
        o.data.materials.append(m); names.append(m.name)
    return names.index(m.name)


def demark(cfg, hubs, mesh_objs, world_coords):
    """hubs = {wheel: (centre, radius, half width)} in Blender space"""
    rx = re.compile(cfg["mark_materials"], re.I) if cfg.get("mark_materials") else None
    keep = re.compile(cfg["keep_materials"], re.I) if cfg.get("keep_materials") else None
    rubber = flat_material("og_tyre", (0.012, 0.012, 0.013), 0.0, 0.82)
    metal = flat_material("og_hub", (0.05, 0.05, 0.055), 0.8, 0.4)
    cal = flat_material("og_caliper", cfg["caliper_rgb"], 0.1, 0.35)
    boxed = {}; paint = Painter(); gone = tyre = caps = cals = 0
    is_mark = lambda n: bool((MARK_MAT.search(n) or (rx and rx.search(n))) and not (keep and keep.search(n)))
    for o in list(mesh_objs()):
        if o.name.startswith("badge_"):
            continue
        me = o.data; nf = len(me.polygons)
        mi = np.empty(nf, np.int32); me.polygons.foreach_get("material_index", mi)
        cen = np.empty(nf * 3, np.float32); me.polygons.foreach_get("center", cen)
        mw = np.array(o.matrix_world); cen = cen.reshape(-1, 3) @ mw[:3, :3].T + mw[:3, 3]
        mats = list(me.materials); names = [m.name if m else "" for m in mats]
        wheel = o.name.split(".")[0] in WHEELS
        L, P = loop_tris(o)
        kill = np.zeros(nf, bool); new = mi.copy()
        for k, n in enumerate(names):
            sel = mi == k
            if n and sel.any() and is_mark(n):
                paint.add(o, L[sel[P]], mats[k])
                if wheel:
                    new[sel] = slot(o, metal); caps += int(sel.sum())
                else:
                    kill |= sel; gone += int(sel.sum())
            elif sel.any() and re.search(cfg["caliper_materials"] if wheel else "caliper|callipers|brembo", n + " " + (o.name if not wheel else ""), re.I):
                paint.add(o, L[sel[P]], mats[k]); new[sel] = slot(o, cal); cals += int(sel.sum())
        if not wheel and cfg["mark_boxes"]:      # lettering modelled as its own little piece in a shared material: whole pieces inside a box
            near = [q for q in cfg["mark_boxes"] if all((cen[:, i].max() >= q["box"][2 * i]) and (cen[:, i].min() <= q["box"][2 * i + 1]) for i in range(3))]
            if near:
                piece, plo, phi = pieces(o, world_coords(o))
                for q in near:
                    b = np.array(q["box"], float).reshape(3, 2); ok = ((plo >= b[:, 0] - .002) & (phi <= b[:, 1] + .002)).all(1)
                    s = ok[piece] & np.array([bool(re.search(q["mat"], names[i] if i < len(names) else "", re.I)) for i in mi])
                    for k in np.unique(mi[s]):
                        if k < len(mats) and mats[k]:
                            paint.add(o, L[(s & (mi == k))[P]], mats[k])
                    kill |= s; gone += int(s.sum()); boxed[id(q)] = boxed.get(id(q), 0) + int(s.sum())
        if wheel and cfg["cap_flatten"]:         # a maker's sign moulded into the centre cap: press the relief flat
            h = hubs[o.name.split(".")[0]][0]; P0 = world_coords(o); d = np.hypot(P0[:, 1] - h[1], P0[:, 2] - h[2]); side = np.sign(h[0])
            near = d < cfg["cap_flatten"]; out = (P0[:, 0] * side)
            if near.any():
                top = out[near].max(); near &= out > top - 0.012; P0[near, 0] = side * top
                inv = np.linalg.inv(np.array(o.matrix_world)); me.vertices.foreach_set("co", (P0 @ inv[:3, :3].T + inv[:3, 3]).astype(np.float32).ravel()); me.update()
        if wheel:
            h, r, _ = hubs[o.name.split(".")[0]]
            d = np.hypot(cen[:, 1] - h[1], cen[:, 2] - h[2])
            tex = np.array([bool(images_of(mats[k])) if k < len(mats) else False for k in mi])
            wall = (d > r * cfg["tyre_from"]) & (np.array([bool(re.search(cfg["tyre_materials"], names[k] if k < len(names) else "", re.I)) for k in mi]))
            cap = (d < cfg["cap_radius"]) & tex & ~wall
            for s, m in ((wall, rubber), (cap, metal)):
                for k in np.unique(mi[s]):
                    if k < len(mats):
                        paint.add(o, L[(s & (mi == k))[P]], mats[k])
                if s.any():
                    new[s] = slot(o, m)
            tyre += int(wall.sum()); caps += int(cap.sum())
        if (new != mi).any():
            me.polygons.foreach_set("material_index", new); me.update()
        if kill.any():
            delete_faces(o, kill)
            if not len(o.data.polygons):
                bpy.data.objects.remove(o, do_unlink=True)
    for q in cfg["mark_boxes"]:
        if not boxed.get(id(q)):
            print("[demark] WARNING: nothing found in", q)
    paint.run()
    print(f"[demark] {gone} badge / plate faces removed; plain material on {caps} wheel-centre, {tyre} tyre and {cals} caliper faces; {len(paint.jobs)} textures painted over")


# ------------------------------------------------------------------------------------------------------------- reshape
def S(x):
    x = np.clip(x, 0.0, 1.0); return x * x * (3 - 2 * x)


class Field:
    """displacement field for one car; f(P, k) moves (N,3) world points by k times the design"""
    def __init__(self, cfg, hubs, lo, hi):
        self.c = cfg; self.lo, self.hi = lo, hi
        self.yf = (hubs["wheel_FL"][0][1] + hubs["wheel_FR"][0][1]) / 2; self.yr = (hubs["wheel_RL"][0][1] + hubs["wheel_RR"][0][1]) / 2
        self.w = [((self.yf, (hubs["wheel_FL"][0][2])), hubs["wheel_FL"][1]), ((self.yr, hubs["wheel_RL"][0][2]), hubs["wheel_RL"][1])]
        wb = self.yr - self.yf
        st = np.array([lo[1], self.yf, self.yf + 0.27 * wb, self.yf + 0.55 * wb, self.yr - 0.12 * wb, self.yr, hi[1]])
        self.grid = np.linspace(lo[1] - .3, hi[1] + .3, 400)
        ker = np.exp(-0.5 * (np.arange(-60, 61) * (self.grid[1] - self.grid[0]) / 0.13) ** 2); ker /= ker.sum()
        sm = lambda v: np.convolve(np.pad(np.interp(self.grid, st, v), 60, mode="edge"), ker, "valid")
        self.deck, self.width = sm(cfg["deck"]), sm(cfg["width"])
        self.zb = lo[2] + cfg["belt"] * (hi[2] - lo[2]); self.zt = lo[2] + cfg.get("roof_at", 1.0) * (hi[2] - lo[2])

    def __call__(self, P, k):
        c = self.c; x, y, z = P[:, 0], P[:, 1], P[:, 2]
        up = np.clip((z - self.zb) / max(0.15, self.zt - self.zb), 0, 1.15)            # 0 at the belt, 1 at the roof
        house = up * S((y - (self.yf - 0.05)) / 0.55) * S(((self.yr + 0.80) - y) / 0.75)     # greenhouse down to the end of a fastback, not a wing
        low = S((z - 0.12) / 0.5)
        near = np.ones(len(P))
        for (hy, hz), r in self.w:
            near *= S((np.hypot(y - hy, z - hz) - r * 1.18) / (r * 0.95))
        sn = np.clip((self.yf - y) / (self.yf - self.lo[1]), 0, 1.1) ** 1.35; st = np.clip((y - self.yr) / (self.hi[1] - self.yr), 0, 1.1) ** 1.35
        dz = near * (low * np.interp(y, self.grid, self.deck) + house * c["roof_dz"])
        dy = near * (-c["nose_len"] * sn + c["tail_len"] * st + house * c["cabin_dy"])
        fx = np.interp(y, self.grid, self.width) * (0.55 + 0.45 * S((z - 0.1) / 0.4)) + house * c["roof_w"]
        return np.stack([x * (1 + k * fx), y + k * dy, z + k * dz], 1)


def outlines(T, cell):
    old = D.CELL; D.CELL = cell
    try:
        b = D.tree(T); return {v: np.isfinite(D.cast(b, v)) for v in ("side", "front", "top")}
    finally:
        D.CELL = old


def outline_diff(A, B):
    return 100 * float(np.mean([1 - (A[v] & B[v]).sum() / max(1, (A[v] | B[v]).sum()) for v in A]))


_last = [None]


def move_points(P, k):
    """points in Blender space through the field of the reshape just made"""
    return _last[0](P, k)


def repair_normals(o):
    """Some sources ship broken normals on big panels (falcorn_hellhound's doors: dark streaks). A corner turned away from its own
    face, on a face too big to be a rounded edge (over 40 degrees from 5 cm2, over 15 degrees from 30 cm2), takes the face's direction."""
    me = o.data; F = len(me.polygons)
    if not F:
        return
    tot = np.empty(F, np.int32); me.polygons.foreach_get("loop_total", tot); area = np.empty(F, np.float32); me.polygons.foreach_get("area", area)
    g = np.empty(F * 3, np.float32); me.polygons.foreach_get("normal", g); g = np.repeat(g.reshape(-1, 3), tot, axis=0)
    n = np.empty(len(me.loops) * 3, np.float32); me.corner_normals.foreach_get("vector", n); n = n.reshape(-1, 3)
    area = np.repeat(area * abs(np.linalg.det(np.array(o.matrix_world)[:3, :3])) ** (2 / 3), tot); d = np.abs((g * n).sum(1))
    bad = (d < .766) & (area > 5e-4) | (d < .966) & (area > 3e-3)
    if bad.any():
        n[bad] = g[bad]; me.normals_split_custom_set(n.tolist()); print(f"[reshape] {o.name}: {int(bad.sum())} broken corner normals repaired")


def split_long_edges(o, W, longest=0.12):
    """A big flat triangle cannot follow the field: its corners tilt and the panel gets streaks (falcorn_hellhound's doors are a few
    half-metre triangles). Halve edges over `longest` metres; copies of an edge halve at the same point, so no gaps open.
    Corner normals go along as a float layer (interpolated). Returns the normals in object space, or None when nothing was long."""
    import bmesh
    me = o.data; e = np.empty(len(me.edges) * 2, np.int32); me.edges.foreach_get("vertices", e); e = e.reshape(-1, 2)
    if not len(e) or np.linalg.norm(W[e[:, 0]] - W[e[:, 1]], axis=1).max() <= longest:
        return None
    n = np.empty(len(me.loops) * 3, np.float32); me.corner_normals.foreach_get("vector", n)
    at = me.attributes.new("og_n", "FLOAT_VECTOR", "CORNER"); at.data.foreach_set("vector", n)
    M = o.matrix_world.copy(); bm = bmesh.new(); bm.from_mesh(me)
    for _ in range(6):
        L = [d for d in bm.edges if (M @ d.verts[0].co - M @ d.verts[1].co).length > longest]
        if not L:
            break
        bmesh.ops.subdivide_edges(bm, edges=L, cuts=1, use_grid_fill=True)
        bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 3])
    bm.to_mesh(me); bm.free(); me.update()
    n = np.empty(len(me.loops) * 3, np.float32); me.attributes["og_n"].data.foreach_get("vector", n); me.attributes.remove(me.attributes["og_n"])
    return n


def reshape(cfg, hubs, mesh_objs, world_coords, reference=None):
    """reference = triangles of the untouched original (wheels included): the solve measures against it"""
    objs = [o for o in mesh_objs() if not o.name.startswith("badge_")]
    body = [o for o in objs if o.name.split(".")[0] not in WHEELS]; wheels = [o for o in objs if o.name.split(".")[0] in WHEELS]
    B = np.concatenate([world_coords(o) for o in body]); lo, hi = np.percentile(B, .02, axis=0), np.percentile(B, 99.98, axis=0)
    F = _last[0] = Field(cfg, hubs, lo, hi)
    dx = lambda o, k: float(F(np.array(hubs[o.name.split('.')[0]][0], float)[None], k)[0, 0] - hubs[o.name.split('.')[0]][0][0])
    TB = D.triangles(body); TW = [(o, D.triangles([o])) for o in wheels]
    ref = outlines(reference if reference is not None else np.concatenate([TB] + [t for _, t in TW]), 0.02)

    def score(k):
        t = [F(TB.reshape(-1, 3), k).reshape(-1, 3, 3)] + [w + np.array([dx(o, k), 0, 0]) for o, w in TW]
        return outline_diff(ref, outlines(np.concatenate(t), 0.02))
    target = cfg["target"]; k = 1.0; s = score(k); hist = [(k, s)]
    for _ in range(7):
        if abs(s - target) < 0.15:
            break
        k = float(np.clip(k * target / max(s, .5), 0.3, cfg["max_gain"])); s = score(k); hist.append((k, s))
        if len(hist) > 2 and abs(hist[-1][0] - hist[-2][0]) < 1e-3:
            break
    print(f"[reshape] outline difference {s:.1f} % (target {target}) at gain {k:.2f}; steps {[(round(a, 2), round(b, 1)) for a, b in hist]}")
    for o in body:
        repair_normals(o); me = o.data; n = split_long_edges(o, world_coords(o)); p = world_coords(o).astype(np.float64)
        if n is None:
            n = np.empty(len(me.loops) * 3, np.float32); me.corner_normals.foreach_get("vector", n)
        n = n.reshape(-1, 3).astype(np.float64)
        vi = np.empty(len(me.loops), np.int32); me.loops.foreach_get("vertex_index", vi)
        R = np.array(o.matrix_world)[:3, :3]; n = n @ np.linalg.inv(R)          # to world (inverse transpose)
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
        a = np.where(np.abs(n[:, 2:3]) < .9, [[0, 0, 1.0]], [[1.0, 0, 0]]); t1 = np.cross(n, a); t1 /= np.linalg.norm(t1, axis=1, keepdims=True); t2 = np.cross(n, t1)
        q = p[vi]; e = 2e-3; q0 = F(q, k)
        m = np.cross(F(q + e * t1, k) - q0, F(q + e * t2, k) - q0); m /= np.maximum(np.linalg.norm(m, axis=1, keepdims=True), 1e-12)
        inv = np.linalg.inv(np.array(o.matrix_world)); w = F(p, k)
        me.vertices.foreach_set("co", (w @ inv[:3, :3].T + inv[:3, 3]).astype(np.float32).ravel()); me.update()
        ml = m @ R; ml /= np.maximum(np.linalg.norm(ml, axis=1, keepdims=True), 1e-9)
        me.normals_split_custom_set(ml.astype(np.float32).tolist())
    for o, _ in TW:
        o.location.x += dx(o, k)
    bpy.context.view_layer.update()
    return k, s
