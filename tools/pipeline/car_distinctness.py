#!/usr/bin/env python3
"""
Apache-2.0 — How different is a shipped car from the model it was made from? A measurement, not a promise.

    blender -b --factory-startup -P tools/pipeline/car_distinctness.py -- --all [--json out.json] [--png dir]
    blender -b --factory-startup -P tools/pipeline/car_distinctness.py -- --car falcorn_9r --shipped my_raw.glb

Both cars are brought to the same pose by their WHEELS (same wheelbase, same axle midpoint, tyres on the ground), so
size alone never counts as a difference. Then two numbers, both in percent:

  shape  mean over the side, front and top views of  1 - IoU  of the outlines (area in one outline but not in both, over
         the area of both together). It is in natural units: 10 % taller with nothing else changed scores ~10 % from the side.
  face   (after taking off the 5 points that rebuilding the SAME shape scores) share of the front and rear views (wheels left out) whose surface points another way by more than 20 degrees:
         lamps, grille, intakes, bumper and tail design. Measured on 1 cm depth maps smoothed over 5 cm, so decimation
         noise mostly does not count.

  distinct = min(shape, face): a car passes a target only when BOTH do.

What this is NOT: a legal test. No design or trade mark law uses a percentage (docs/car_distinctness.md).
"""
import argparse
import hashlib
import json
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, HERE)

CELL = 0.01
FACE_NOISE = 5.0   # measured: same shape, badges off and decimated, scores 3.7-5.5
WHEELS = ("wheel_FL", "wheel_FR", "wheel_RL", "wheel_RR")
VIEWS = {   # name: (ray direction, image axis u, image axis v) in Blender space (front = -Y, left = +X)
    "side": ((-1, 0, 0), 1, 2), "front": ((0, 1, 0), 0, 2), "rear": ((0, -1, 0), 0, 2), "top": ((0, 0, -1), 0, 1),
}
LO = np.array([-1.30, -3.20, 0.0]); HI = np.array([1.30, 3.20, 1.80])


def _pipeline():
    import sketchfab_gta6_blender as P   # imported late: the pipeline itself uses this module
    return P


def triangles(objs):
    out = []
    for o in objs:
        me = o.data; me.calc_loop_triangles()
        n = len(me.loop_triangles)
        if not n:
            continue
        co = np.empty(len(me.vertices) * 3, np.float32); me.vertices.foreach_get("co", co)
        ix = np.empty(n * 3, np.int32); me.loop_triangles.foreach_get("vertices", ix)
        mw = np.array(o.matrix_world, np.float64)
        co = co.reshape(-1, 3) @ mw[:3, :3].T + mw[:3, 3]
        out.append(co[ix.reshape(-1, 3)])
    return np.concatenate(out) if out else np.zeros((0, 3, 3))


def load_source(entry, path):
    """The original, cleaned / oriented / scaled by the pipeline's own steps, with NO restyle and no decimation. The build
    never moves a wheel along or up, so this is already the shipped car's frame: hubs come from the shipped file."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    P = _pipeline()
    P.bake_all_transforms(); P.strip_env_and_badges()
    P.auto_orient_and_scale(entry["length_m"], entry.get("rot_z_deg", 0.0), bool(entry.get("flip_180")))
    import car_identity
    car_identity.set_on_ground(car_identity.config(entry["id"]), P.mesh_objs)
    P.strip_centerline_emblems()
    return triangles(P.mesh_objs())


def load_shipped(path):
    """(triangles, {wheel: (hub, radius, half width)})"""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    bpy.context.view_layer.update()
    wheels = {w: [] for w in WHEELS}
    objs = _pipeline().mesh_objs()
    for o in objs:
        top = o
        while top:
            if top.name.split(".")[0] in WHEELS:
                wheels[top.name.split(".")[0]].append(o)
            top = top.parent
    hubs = {}
    for k, v in wheels.items():
        if not v:
            raise RuntimeError(f"{path}: no meshes under {k}")
        p = triangles(v).reshape(-1, 3); lo, hi = p.min(0), p.max(0)
        hubs[k] = ((lo + hi) / 2, (hi[2] - lo[2]) / 2, (hi[0] - lo[0]) / 2)
    return triangles(objs), hubs


def without_wheels(T, hubs):
    c = T.mean(1); keep = np.ones(len(T), bool)
    for h, r, w in hubs.values():
        keep &= ~((np.hypot(c[:, 1] - h[1], c[:, 2] - h[2]) < r * 1.04) & (np.abs(c[:, 0] - h[0]) < w + 0.06))
    return T[keep]


def tree(T):
    return BVHTree.FromPolygons(T.reshape(-1, 3).tolist(), np.arange(len(T) * 3).reshape(-1, 3).tolist(), all_triangles=True)


def cast(bvh, view):
    """depth along the ray on the CELL grid (nan = nothing there)"""
    d, u, v = VIEWS[view]
    a = int(np.argmax(np.abs(d)))
    U = np.arange(LO[u], HI[u], CELL) + CELL / 2; V = np.arange(LO[v], HI[v], CELL) + CELL / 2
    Z = np.full((len(V), len(U)), np.nan, np.float32)
    o = [0.0, 0.0, 0.0]; o[a] = -8.0 * d[a]; dv = Vector(d); ray = bvh.ray_cast
    for i, vv in enumerate(V.tolist()):
        o[v] = vv
        for j, uu in enumerate(U.tolist()):
            o[u] = uu
            z = ray(o, dv)[3]
            if z is not None:
                Z[i, j] = z
    return Z


def maps(T, hubs):
    """what the comparison needs from a car: outlines with wheels, faces without"""
    full, body = tree(T), tree(without_wheels(T, hubs))
    return {**{f"o_{v}": cast(full, v) for v in ("side", "front", "top")}, **{f"f_{v}": cast(body, v) for v in ("front", "rear")}}


def smooth(Z, k=2):
    ok = np.isfinite(Z); A = np.where(ok, Z, 0.0); W = ok.astype(float)
    for ax in (0, 1):
        A = sum(np.roll(A, i, ax) for i in range(-k, k + 1)); W = sum(np.roll(W, i, ax) for i in range(-k, k + 1))
    return np.where(ok & (W > 0), A / np.maximum(W, 1e-9), np.nan)


def normals(Z):
    gy, gx = np.gradient(smooth(Z), CELL)
    n = np.stack([-gx, -gy, np.ones_like(gx)], -1)
    return n / np.linalg.norm(n, axis=-1, keepdims=True)


def compare(R, C, png=None, name=""):
    res, sil, face = {}, [], []
    for v in ("side", "front", "top"):
        m0, m1 = np.isfinite(R[f"o_{v}"]), np.isfinite(C[f"o_{v}"])
        d = 1 - (m0 & m1).sum() / max(1, (m0 | m1).sum())
        res[f"shape_{v}"] = round(100 * float(d), 2); sil.append(d)
        if png:
            save(np.stack([m0, m1, m0 & m1], -1)[::-1] * 255, os.path.join(png, f"{name}_{v}.png"))
    for v in ("front", "rear"):
        z0, z1 = R[f"f_{v}"], C[f"f_{v}"]
        both = np.isfinite(z0) & np.isfinite(z1)
        with np.errstate(invalid="ignore"):
            ch = both & (np.einsum("ijk,ijk->ij", normals(z0), normals(z1)) < math.cos(math.radians(20)))
        f = ch.sum() / max(1, both.sum())
        res[f"face_{v}"] = round(100 * float(f), 2); face.append(f)
    res["shape"] = round(100 * float(np.mean(sil)), 2); res["face"] = round(max(0.0, 100 * float(np.mean(face)) - FACE_NOISE), 2)
    res["distinct"] = min(res["shape"], res["face"])
    return res


def save(a, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    h, w = a.shape[:2]
    img = bpy.data.images.new("m", w, h)
    px = np.ones((h, w, 4), np.float32); px[..., :3] = a[::-1] / 255.0
    img.pixels.foreach_set(px.ravel()); img.filepath_raw = path; img.file_format = "PNG"; img.save(); bpy.data.images.remove(img)


def source_path(e):
    p = os.path.join(REPO, "assets_source", "downloads", "sketchfab_cars", f"{e['id']}_{e['uid'][:8]}.glb")
    return p if os.path.isfile(p) else None


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--car", action="append"); ap.add_argument("--all", action="store_true")
    ap.add_argument("--shipped", help="measure this GLB instead of the one in web/public (with one --car)")
    ap.add_argument("--json"); ap.add_argument("--png"); ap.add_argument("--cache", help="folder that keeps the originals' maps")
    ap.add_argument("--min", type=float, default=0.0, help="exit 1 when a car is below this")
    a = ap.parse_args(argv)
    man = json.load(open(os.path.join(HERE, "sketchfab_fleet_manifest.json")))["cars"]
    out, bad = {}, []
    for e in man:
        if not a.all and e["id"] not in (a.car or []):
            continue
        src = source_path(e)
        if not src:
            print(f"[distinct] {e['id']:20s} NO SOURCE FILE: not measured"); out[e["id"]] = None; continue
        T, hubs = load_shipped(a.shipped or os.path.join(REPO, "web", "public", "assets", "cars", "v5", f"{e['id']}_hero.glb"))
        car = maps(T, hubs)
        # the original never changes: its maps are kept (key: file, build settings, hubs)
        key = hashlib.sha1(json.dumps([os.path.basename(src), os.path.getsize(src), e.get("length_m"), e.get("flip_180"), e.get("rot_z_deg"), CELL,
                                       [[round(float(x), 2) for x in h[0]] for h in hubs.values()]]).encode()).hexdigest()[:12]
        cache = os.path.join(a.cache, f"{e['id']}_{key}.npz") if a.cache else None
        if cache and os.path.isfile(cache):
            ref = dict(np.load(cache))
        else:
            ref = maps(load_source(e, src), hubs)
            if cache:
                os.makedirs(a.cache, exist_ok=True); np.savez_compressed(cache, **ref)
        r = compare(ref, car, a.png, e["id"]); out[e["id"]] = r
        print(f"[distinct] {e['id']:20s} {r['distinct']:5.1f} %   shape {r['shape']:5.1f} (side {r['shape_side']}, front {r['shape_front']}, top {r['shape_top']})"
              f"   face {r['face']:5.1f} (front {r['face_front']}, rear {r['face_rear']})", flush=True)
        if r["distinct"] < a.min:
            bad.append(e["id"])
    if a.json:
        json.dump(out, open(a.json, "w"), indent=1)
    if bad:
        print("[distinct] BELOW TARGET:", bad); sys.exit(1)


if __name__ == "__main__":
    main()
