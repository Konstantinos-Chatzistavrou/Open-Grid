"""
Apache-2.0 - Open Grid. Real panels from a one-piece car body.

Most downloaded cars model the doors, hood, boot and bumpers as separate surfaces (there is a real shut line between
them), and the build then joins everything into one `body` mesh. This finds those surfaces again and gives them their own
named nodes (door_L, door_R, hood, trunk, bumper_front, bumper_rear), so the garage swaps whole panels along the car's own
shut lines. A panel the source did not separate is left in `body`: the game cuts it with planes instead
(web/src/scene/garage/carPanelSplitter.ts). Blender frame: front = -Y, left = +X, up = +Z.

  blender -b --factory-startup -P tools/pipeline/car_panels.py -- in.glb [out.glb] [preview.png]     # try it on a built car
"""
import os
import re
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import car_identity as I  # noqa: E402

GLASS = re.compile(r"glass|glace|window|windshield|vitre", re.I)


def islands(o):
    """per face: id of the connected surface it belongs to. Corners at the same place count as one, but only within one
    material: a rubber seal that touches both door and wing would otherwise glue them together."""
    me = o.data; nv = len(me.vertices); co = np.empty(nv * 3, np.float32); me.vertices.foreach_get("co", co)
    _, inv = np.unique(np.round(co.reshape(-1, 3) / 2e-4).astype(np.int64), axis=0, return_inverse=True); inv = inv.ravel()
    F = len(me.polygons); tot = np.empty(F, np.int32); me.polygons.foreach_get("loop_total", tot); first = np.empty(F, np.int32); me.polygons.foreach_get("loop_start", first)
    mi = np.empty(F, np.int32); me.polygons.foreach_get("material_index", mi); vi = np.empty(len(me.loops), np.int32); me.loops.foreach_get("vertex_index", vi)
    key = inv[vi].astype(np.int64) * (mi.max() + 1) + np.repeat(mi, tot); _, c = np.unique(key, return_inverse=True); c = c.ravel()
    nxt = np.arange(len(c)) + 1; nxt[first + tot - 1] = first
    lab = I.components(c.max() + 1, np.stack([c, c[nxt]], 1))
    return lab[c[first]]


def survey(o):
    """[{faces, lo, hi, area, n (area share facing: side, front/back, up, down), paint, glass}] of every surface, biggest first"""
    me = o.data; F = len(me.polygons); L = islands(o); M = np.array(o.matrix_world)
    ar = np.empty(F, np.float32); me.polygons.foreach_get("area", ar); nr = np.empty(F * 3, np.float32); me.polygons.foreach_get("normal", nr); nr = nr.reshape(-1, 3) @ np.linalg.inv(M[:3, :3])
    mi = np.empty(F, np.int32); me.polygons.foreach_get("material_index", mi); names = [m.name if m else "" for m in me.materials]
    tot = np.empty(F, np.int32); me.polygons.foreach_get("loop_total", tot); vi = np.empty(len(me.loops), np.int32); me.loops.foreach_get("vertex_index", vi)
    co = np.empty(len(me.vertices) * 3, np.float32); me.vertices.foreach_get("co", co); P = (co.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3])[vi]
    ids, L = np.unique(L, return_inverse=True); LL = np.repeat(L, tot); n = len(ids)
    lo = np.full((n, 3), np.inf); hi = np.full((n, 3), -np.inf); np.minimum.at(lo, LL, P); np.maximum.at(hi, LL, P)
    A = np.bincount(L, ar, n); w = lambda v: np.bincount(L, ar * v, n) / np.maximum(A, 1e-9)
    paint = w(np.array([bool(re.match(r"paint", x)) for x in names])[mi]); glass = w(np.array([bool(GLASS.search(x)) for x in names])[mi])
    side, along, up, down = w(np.abs(nr[:, 0])), w(np.abs(nr[:, 1])), w(np.maximum(nr[:, 2], 0)), w(np.maximum(-nr[:, 2], 0))
    out = [dict(k=k, lo=lo[k], hi=hi[k], area=A[k], side=side[k], along=along[k], up=up[k], down=down[k], paint=paint[k], glass=glass[k]) for k in np.argsort(-A)]
    order = np.argsort(LL, kind="stable"); cut = np.searchsorted(LL[order], np.arange(n + 1))
    for s in out:                      # its corner points, to measure how close another piece lies
        s["pts"] = P[order[cut[s["k"]]:cut[s["k"] + 1]]]
    return L, out


def distance(tree, s, n=16):
    """median distance of a piece's points from a panel's skin"""
    q = s["pts"][:: max(1, len(s["pts"]) // n)][:n]
    return float(np.median([tree.find(p)[2] for p in q]))


def skin(s):
    from mathutils import kdtree
    p = np.unique(np.round(s["pts"], 3), axis=0); a = s["pts"].reshape(-1, 3); m = (a[0::3][: len(a) // 3] + a[1::3][: len(a) // 3] + a[2::3][: len(a) // 3]) / 3 if len(a) % 3 == 0 else p
    p = np.concatenate([p, m]); t = kdtree.KDTree(len(p))
    for i, q in enumerate(p):
        t.insert(q, i)
    t.balance()
    return t


def choose(S, hubs, lo, hi):
    """{panel: set of surface ids}; a panel only when one painted surface clearly is it"""
    yf, yr = hubs["wheel_FL"][0][1], hubs["wheel_RL"][0][1]; rf, rr = hubs["wheel_FL"][1], hubs["wheel_RL"][1]; H = hi[2] - lo[2]; W = hi[0] - lo[0]
    P = [s for s in S if s["paint"] > .5 and s["area"] > .15]; span = lambda s: s["hi"] - s["lo"]; out = {}
    mid = lambda s: abs(s["lo"][0] + s["hi"][0]) < .12

    def take(name, cand, key):
        if cand:
            out[name] = [max(cand, key=key)]
    for name, sg in (("door_L", 1), ("door_R", -1)):
        near = lambda s: (s["lo"][0] if sg > 0 else -s["hi"][0])
        take(name, [s for s in P if near(s) > .3 and s["lo"][1] > yf + .12 and s["hi"][1] < yr - .12 and .6 < span(s)[1] < 1.75 and span(s)[2] > .30 * H and s["side"] > .5 and s["area"] > .45], lambda s: s["area"])
    if ("door_L" in out) != ("door_R" in out):
        out.pop("door_L", 0); out.pop("door_R", 0)
    take("hood", [s for s in P if mid(s) and s["hi"][1] < yf + .85 and s["lo"][1] < yf - .1 and span(s)[0] > .42 * W and span(s)[1] > .5 and s["lo"][2] > lo[2] + .28 * H and s["up"] + s["down"] > .55 and s["up"] > .3 and s["area"] > .5], lambda s: s["area"])
    # a wing blade faces up and down alike; a boot lid or hatch has one outside and some height
    take("trunk", [s for s in P if mid(s) and s["lo"][1] > yr - .95 and s["hi"][1] > yr + .1 and span(s)[0] > .38 * W and span(s)[1] > .22 and span(s)[2] > .12 and s["lo"][2] > lo[2] + .30 * H and s["up"] + s["along"] > .6 and s["down"] < .25 and s["area"] > .3], lambda s: s["area"])
    take("bumper_front", [s for s in P if mid(s) and s["lo"][1] < lo[1] + .40 and s["hi"][1] < yf + .9 * rf and s["along"] > .3 and s["along"] > .8 * s["up"] and span(s)[0] > .72 * W and span(s)[2] > .26 * H and s["lo"][2] < lo[2] + .3 * H and s["hi"][2] < lo[2] + .74 * H and s["area"] > .45], lambda s: s["area"])
    take("bumper_rear", [s for s in P if mid(s) and s["hi"][1] > hi[1] - .45 and s["lo"][1] > yr - .25 * rr and span(s)[0] > .72 * W and span(s)[2] > .26 * H and s["lo"][2] < lo[2] + .36 * H and s["hi"][2] < lo[2] + .78 * H and s["area"] > .45], lambda s: s["area"])
    # what sits in a panel goes with it: trims, handles, grilles, the inner skin
    used = {s["k"] for v in out.values() for s in v}; pad = np.array([.03, .02, .02])
    for name, v in out.items():
        tree = skin(v[0]); reach = .13 if name.startswith("door") else .05          # a door carries its inner panel; under a hood is the engine
        a, b = v[0]["lo"] - pad, v[0]["hi"] + pad
        if name.startswith("door"):
            a[0], b[0] = (a[0] - .05, b[0] + .04) if name == "door_L" else (a[0] - .04, b[0] + .05)
        for s in S:
            if s["k"] in used or s["glass"] > .5 or s["area"] > 1.2 * v[0]["area"]:
                continue
            c = (s["lo"] + s["hi"]) / 2
            if (s["lo"] >= a).all() and (s["hi"] <= b).all() and (name in ("hood", "trunk") or name.startswith("door") or c[1] < yf - 1.12 * rf or c[1] > yr + 1.12 * rr) and distance(tree, s) < reach:
                v.append(s); used.add(s["k"])
    return {k: {s["k"] for s in v} for k, v in out.items()}


def split(hubs):
    """body -> body + named panels. hubs as in car_identity (centre, radius, half width)"""
    o = bpy.data.objects.get("body")
    if not o:
        return []
    L, S = survey(o); big = [s for s in S if s["area"] > .05]
    lo = np.min([s["lo"] for s in big], 0); hi = np.max([s["hi"] for s in big], 0); pick = choose(S, hubs, lo, hi)
    for name, ks in pick.items():
        keep = np.isin(L, list(ks)); c = o.copy(); c.data = o.data.copy(); c.name = name; c.data.name = name
        for col in o.users_collection:
            col.objects.link(c)
        I.delete_faces(c, ~keep)
    if pick:
        I.delete_faces(o, np.isin(L, list(set().union(*pick.values()))))
    bpy.context.view_layer.update()
    seed = {s["k"]: s for s in S}
    print("[panels] " + (", ".join(f"{n} ({len(ks)} pieces, {sum(seed[k]['area'] for k in ks):.2f} m2)" for n, ks in pick.items()) or "none: the game cuts them"))
    return list(pick)


def main():
    a = sys.argv[sys.argv.index("--") + 1:]
    bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.import_scene.gltf(filepath=a[0]); bpy.context.view_layer.update(); hubs = {}
    for w in I.WHEELS:
        o = bpy.data.objects[w]; d = o.dimensions; hubs[w] = (np.array(o.matrix_world.translation), d.z / 2, d.x / 2)
    print("##", os.path.basename(a[0])); got = split(hubs)
    if len(a) > 1 and a[1].endswith(".glb"):
        bpy.ops.export_scene.gltf(filepath=a[1], export_format="GLB", export_yup=True, export_normals=True)
    if a[-1].endswith(".png"):
        from mathutils import Vector
        COL = {"door_L": (.1, .3, .9, 1), "door_R": (.1, .3, .9, 1), "hood": (.1, .7, .2, 1), "trunk": (.95, .75, .1, 1), "bumper_front": (.85, .1, .7, 1), "bumper_rear": (.1, .75, .8, 1)}
        for o in bpy.data.objects:
            o.color = COL.get(o.name, (.03, .03, .03, 1) if o.name.startswith("wheel") else (.75, .75, .75, 1))
        sc = bpy.context.scene; sc.render.engine = "BLENDER_WORKBENCH"; s = sc.display.shading; s.light = "STUDIO"; s.color_type = "OBJECT"; s.show_cavity = True; s.cavity_type = "BOTH"
        s.background_type = "VIEWPORT"; s.background_color = (.4, .42, .45); sc.render.resolution_x = 520; sc.render.resolution_y = 290
        cam = bpy.data.objects.new("c", bpy.data.cameras.new("c")); sc.collection.objects.link(cam); sc.camera = cam; cam.data.lens = 55
        y = (hubs["wheel_FL"][0][1] + hubs["wheel_RL"][0][1]) / 2
        for k, v in {"f": (4.4, -6.0, 2.6), "r": (4.4, 6.0, 2.8)}.items():
            cam.location = Vector(v) + Vector((0, y, 0)); cam.rotation_euler = (Vector((0, y, .5)) - cam.location).to_track_quat("-Z", "Y").to_euler()
            sc.render.filepath = a[-1][:-4] + f"_{k}.png"; bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    main()
