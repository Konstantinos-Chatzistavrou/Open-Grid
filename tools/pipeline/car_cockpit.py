"""
Apache-2.0 - Open Grid. The driver's place in a car model.

Takes the source's steering wheel and inner mirror out (the game mounts its own, working ones: web/src/scene/cockpit), gives
the seats and the rest of the cabin their own nodes (seat_L, seat_R, interior) so they can be swapped, and measures what the game needs to seat a driver: wheel centre, axis
and size, the eye point, where a gauge cluster is seen through the wheel, and the inner shape of the cabin (half width by
height and length, floor and roof line), which the game's own cabins are fitted to. Result: a `cockpit` block, glTF frame.

The model file itself is edited by glb_edit.py (materials, textures and vertices stay as they are).

  blender -b --factory-startup -P tools/pipeline/car_cockpit.py -- car_id in.glb out.glb out.json [preview.png]
"""
import json
import os
import re
import sys

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import car_identity as I  # noqa: E402
import car_panels  # noqa: E402
import glb_edit  # noqa: E402

GLASS = car_panels.GLASS
OUTER = re.compile(r"^(paint|carpaint|body_paint)|glass|glace|window|windshield|vitre", re.I)
CONF = json.load(open(os.path.join(HERE, "car_cockpit.json")))["cars"]


def statics():
    return [o for o in bpy.data.objects if o.type == "MESH" and len(o.data.polygons) and not o.name.startswith(("wheel_", "badge_", "caliper", "disc", "cut_"))]


def tree(objs, want=None):
    """BVH of the triangles whose material passes `want`, world space"""
    V, F, n = [], [], 0
    for o in objs:
        me = o.data; me.calc_loop_triangles(); T = len(me.loop_triangles)
        if not T:
            continue
        ti = np.empty(T * 3, np.int32); me.loop_triangles.foreach_get("vertices", ti); mi = np.empty(T, np.int32); me.loop_triangles.foreach_get("material_index", mi); ti = ti.reshape(-1, 3)
        if want:
            ok = np.array([bool(want(m.name if m else "")) for m in me.materials] or [False]); ti = ti[ok[np.minimum(mi, len(ok) - 1)]]
        co = np.empty(len(me.vertices) * 3, np.float32); me.vertices.foreach_get("co", co); M = np.array(o.matrix_world)
        V.append(co.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]); F.append(ti + n); n += len(me.vertices)
    return BVHTree.FromPolygons(np.concatenate(V).tolist(), np.concatenate(F).tolist())


PICKS = {}


def take(o, mask, name):
    """the faces `mask` of `o` become an own node (or vanish when name is ''); their centres are kept for glb_edit"""
    if not mask.any():
        return 0
    me = o.data; me.calc_loop_triangles(); T = len(me.loop_triangles); ti = np.empty(T * 3, np.int32); me.loop_triangles.foreach_get("vertices", ti); pi = np.empty(T, np.int32); me.loop_triangles.foreach_get("polygon_index", pi)
    co = np.empty(len(me.vertices) * 3, np.float32); me.vertices.foreach_get("co", co); M = np.array(o.matrix_world); c = (co.reshape(-1, 3)[ti.reshape(-1, 3)].mean(1) @ M[:3, :3].T + M[:3, 3])[mask[pi]]
    PICKS.setdefault(name, []).append(np.stack([c[:, 0], c[:, 2], -c[:, 1]], 1))
    if name:
        c = o.copy(); c.data = o.data.copy(); c.name = "cut_" + name; c["part"] = name
        for col in o.users_collection:
            col.objects.link(c)
        I.delete_faces(c, ~mask)
    I.delete_faces(o, mask)
    return int(mask.sum())


def cut_wheel(cf):
    c, n, r = np.array(cf["c"]), np.array(cf["n"], float), cf["r"]; n /= np.linalg.norm(n); gone = 0
    for o in statics():
        if not o.data.polygons:
            continue
        L, S = car_panels.survey(o); ks = set()
        for s in S:
            if (s["lo"] > c + r + .1).any() or (s["hi"] < c - r - .1).any():
                continue
            q = s["pts"] - c; a = q @ n; rad = np.linalg.norm(q - a[:, None] * n, axis=1)
            if rad.max() < r + .035 and a.max() < .09 and a.min() > -cf.get("deep", .115):
                ks.add(s["k"])
        gone += take(o, np.isin(L, list(ks)), "")
    return gone


def cut_seats(hip, H):
    """surfaces that lie wholly inside a seat's space, left and right"""
    got = {}
    for side, x in (("L", abs(hip[0])), ("R", -abs(hip[0]))):
        lo = np.array([x - .31, hip[1] - .52, hip[2] - .30]); hi = np.array([x + .31, hip[1] + .72, H - .10]); area = 0.; parts = []
        if abs(hip[0]) > .1:
            lo[0], hi[0] = (max(lo[0], .035), hi[0]) if side == "L" else (lo[0], min(hi[0], -.035))
        for o in statics():
            if o.name.startswith("door"):
                continue
            L, S = car_panels.survey(o)
            ks = {s["k"] for s in S if s["glass"] < .5 and s["paint"] < .5 and (s["lo"] > lo).all() and (s["hi"] < hi).all() and s["hi"][1] > hip[1] - .25}
            if ks:
                area += sum(s["area"] for s in S if s["k"] in ks); parts.append((o, np.isin(L, list(ks))))
        if area > .8:
            for o, m in parts:
                take(o, m, f"seat_{side}")
            got[side] = round(float(area), 2)
    return got


def cut_mirror(eye, H):
    """the inner mirror: a small, wide thing hanging at the top of the windscreen"""
    lo = np.array([-.24, eye[1] - .95, H - .26]); hi = np.array([.24, eye[1] - .22, H + .02]); box = [np.full(3, 9.), np.full(3, -9.)]; todo = []
    if abs(eye[0]) < .1:
        return None
    for o in statics():
        if o.name.startswith("door"):
            continue
        L, S = car_panels.survey(o); ks = set()
        for s in S:
            d = s["hi"] - s["lo"]
            if (s["lo"] > lo).all() and (s["hi"] < hi).all() and max(d) < .34 and d[2] < .15 and s["area"] < .16:
                ks.add(s["k"])
                if .11 < d[0] and .025 < d[2] and s["area"] > .004:
                    box = [np.minimum(box[0], s["lo"]), np.maximum(box[1], s["hi"])]
        todo.append((o, np.isin(L, list(ks))))
    if box[0][0] > 1:
        return None
    for o, m in todo:
        take(o, m, "")
    return (box[0] + box[1]) / 2


def inside(P, sh, pad):
    """points inside the measured cabin (Blender frame), `pad` away from its walls"""
    zs, ys = -np.array(sh["z"]), np.array(sh["y"]); i = np.clip(np.searchsorted(zs, P[:, 1]), 1, len(zs) - 1); j = np.clip(np.searchsorted(ys, P[:, 2]), 1, len(ys) - 1); hw = np.array(sh["hw"]); top = np.array(sh["top"])
    w = np.minimum.reduce([hw[i, j], hw[i - 1, j], hw[i, j - 1], hw[i - 1, j - 1]]); t = np.minimum(top[i], top[i - 1])
    return (P[:, 1] > zs[0] - .05) & (P[:, 1] < zs[-1]) & (np.abs(P[:, 0]) < w - pad) & (P[:, 2] < t - pad) & (P[:, 2] > .10)


def cut_interior(sh, name, small):
    """everything in the cabin that is not its shell. By surface (small=True) or by triangle (crude models: big sheets)"""
    n = 0
    for o in statics():
        if o.name.startswith("door") or not len(o.data.polygons):
            continue
        L, S = car_panels.survey(o); F = len(o.data.polygons); mi = np.empty(F, np.int32); o.data.polygons.foreach_get("material_index", mi); shell = np.array([bool(OUTER.search(m.name if m else "")) for m in o.data.materials])[mi]
        if small:
            ks = [s["k"] for s in S if s["paint"] < .5 and s["glass"] < .5 and inside(s["pts"][:: max(1, len(s["pts"]) // 40)], sh, .012).mean() > .8]; m = np.isin(L, ks) & ~shell
        else:
            c = np.empty(F * 3, np.float32); o.data.polygons.foreach_get("center", c); M = np.array(o.matrix_world); c = c.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]; m = inside(c, sh, .02) & ~shell
        n += take(o, m, name)
    return n


def cabin_shape(yf, yr):
    """inner half width [length][height], floor and roof line, from the paint and glass only (what encloses the cabin)"""
    T = tree(statics(), lambda n: OUTER.search(n)); A = tree(statics())
    ys = np.linspace(yf + .30, yr - .05, 18); zs = np.linspace(.20, 1.25, 15); hw, top, floor = [], [], []
    for y in ys:
        up = [T.ray_cast(Vector((x, y, .55)), Vector((0, 0, 1)), 1.2)[0] for x in (-.22, 0, .22)]; t = min([u.z for u in up if u] or [9.])
        dn = [A.ray_cast(Vector((x, y, .50)), Vector((0, 0, -1)), .6)[0] for x in (-.35, .35)]; f = max([d.z for d in dn if d] or [.12]); row = []
        for z in zs:
            w = []
            for s in (1, -1):
                h = T.ray_cast(Vector((0, y, z)), Vector((s, 0, 0)), 1.3)[0]; w.append(abs(h.x) if h else 9.)
            row.append(round(float(min(w)), 3) if z < t else 0.)
        hw.append(row); top.append(round(float(t), 3)); floor.append(round(float(f), 3))
    return dict(z=[round(float(-y), 3) for y in ys], y=[round(float(z), 3) for z in zs], hw=hw, top=top, floor=floor)


def G(p):
    return [round(float(p[0]), 4), round(float(p[2]), 4), round(float(-p[1]), 4)]


def run(cid, hubs, hip):
    """hip: the driver's hip point (Blender frame) for cars without a wheel of their own"""
    cf = dict(CONF.get(cid) or {"cabin": "built"}); built = cf.get("cabin") == "built"; own = "c" in cf; hip = np.array(hip, float)
    yf, yr = hubs["wheel_FL"][0][1], hubs["wheel_RL"][0][1]
    if built:                                  # whatever stands in for a cabin goes first: it would be measured as the shell
        for o in statics():
            if o.name.lower().startswith(("interior", "seat")):
                take(o, np.ones(len(o.data.polygons), bool), "")
        for o in statics() if "drop" in cf else []:      # broken inner frames of the source, seen only from inside
            d = cf["drop"]; me = o.data
            if any(m and m.name == d["mat"] for m in me.materials):
                c = np.array([o.matrix_world @ f.center for f in me.polygons]); its = np.array([me.materials[f.material_index].name == d["mat"] for f in me.polygons]); take(o, its & (c > np.array(d["box"][0])).all(1) & (c < np.array(d["box"][1])).all(1), "")
        for o in statics() if "deck" in cf else []:      # a body closed at the belt line under its glass: open it
            c = np.empty(len(o.data.polygons) * 3, np.float32); o.data.polygons.foreach_get("center", c); M = np.array(o.matrix_world); c = c.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]
            nr = np.empty(len(c) * 3, np.float32); o.data.polygons.foreach_get("normal", nr); up = np.abs(nr.reshape(-1, 3) @ np.linalg.inv(M[:3, :3]))[:, 2]
            if len(c):
                take(o, (c > np.array(cf["deck"][0])).all(1) & (c < np.array(cf["deck"][1])).all(1) & (up > .8) if not GLASS.search(o.name) else np.zeros(len(c), bool), "")
        cut_interior(cabin_shape(yf, yr), "", False)
    body = tree(statics(), lambda n: OUTER.search(n))
    if own:
        gone = cut_wheel(cf)
        hip[0] = cf["c"][0]
    else:
        gone = 0; cf.update(c=(hip + np.array([0, -.33, .40]) * .95).tolist(), n=[0, .95, .312], r=.178)
    c, n = np.array(cf["c"]), np.array(cf["n"], float); n /= np.linalg.norm(n)
    # eye: behind and above the wheel, below the roof
    eye = c + np.array([0, .50, .275]); roof = body.ray_cast(Vector((eye[0], eye[1], c[2])), Vector((0, 0, 1)), 1.)[0]; H = roof.z if roof else eye[2] + .15
    eye[2] = min(eye[2], H - .115)
    hip_new = c + np.array([0, .36, -.40]); seats = {} if built else cut_seats(hip_new, H); mir = cut_mirror(eye, H)
    # gauges: seen from the eye through the upper half of the wheel, in front of whatever is there
    up = np.cross(n, [1, 0, 0]); up *= np.sign(up[2]); A = tree(statics()); w, h = .27, .115; aim = c + up * (cf["r"] * .42) - n * .01; d = aim - eye; d /= np.linalg.norm(d); best = None
    for t in np.arange(1.05, .52, -.01):
        p = eye + d * t; f = -d; u = np.cross(d, [1, 0, 0]); u *= np.sign(u[2]); ok = 0; N = 0
        if (p - c) @ n > -.10:
            break
        for i in np.linspace(-.5, .5, 7):
            for j in np.linspace(-.5, .5, 4):
                q = p + np.array([1, 0, 0]) * i * w + u * j * h; r = q - eye; l = np.linalg.norm(r); hit = A.ray_cast(Vector(eye), Vector(r / l), l - .003)[0]; N += 1; ok += hit is None
        if ok >= N * .9:
            best = (p, f); break
    if best is None:
        p = c - n * .16 + up * .06; best = (p, -d)
    # navigation screen: on the dash, half way to the other seat, turned to the driver
    sx = -1 if c[0] > .1 else 1; aim = np.array([c[0] + sx * (.36 if abs(c[0]) > .1 else .34), c[1] - .16, c[2] + .10]); d = aim - eye; d /= np.linalg.norm(d); nav = None
    for t in np.arange(1.15, .60, -.01):
        p = eye + d * t; u = np.cross(d, [1, 0, 0]); u /= np.linalg.norm(u); u *= np.sign(u[2]); v = np.cross(d, u); ok = [A.ray_cast(Vector(eye), Vector((p + v * i * .27 + u * k * .19 - eye) / np.linalg.norm(p + v * i * .27 + u * k * .19 - eye)), float(np.linalg.norm(p + v * i * .27 + u * k * .19 - eye)) - .003)[0] is None for i in np.linspace(-.5, .5, 5) for k in np.linspace(-.5, .5, 4)]
        if np.mean(ok) >= .95:
            nav = dict(c=G(p), n=G(-d)); break
    sh = cabin_shape(yf, yr); inner = 0 if built else cut_interior(sh, "interior", True)
    out = dict(cabin="built" if built else "stock", wheel=dict(c=G(c), n=G(n), r=round(cf["r"], 3)), eye=G(eye), cluster=dict(c=G(best[0]), n=G(best[1]), w=w, h=h), roof=round(float(H), 3), seats=sorted(seats), nav=nav, mirror=G(mir) if mir is not None else None, env=sh)
    print(f"[cockpit] {cid}: wheel {'cut, ' + str(gone) + ' faces' if own else 'none, placed'}; seats {seats or '-'}; interior {inner} faces; mirror {'cut' if mir is not None else 'none'}; eye {np.round(eye, 2)}, roof {H:.2f}; gauges {np.linalg.norm(best[0] - c):.2f} m behind the wheel")
    return out


def main():
    a = sys.argv[sys.argv.index("--") + 1:]; cid = a[0]
    bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.import_scene.gltf(filepath=a[1]); bpy.context.view_layer.update(); hubs = {}
    for w in I.WHEELS:
        o = bpy.data.objects.get(w) or next(x for x in bpy.data.objects if x.name.lower().startswith(w.lower()))
        hubs[w] = (np.array(o.matrix_world.translation), .33, .15)
    vis = json.load(open(os.path.join(HERE, "../../data/cars", cid + ".visual.json"))); s = vis.get("driver_seat_m") or [.36, .25, -.3]; ck = run(cid, hubs, (s[0], -s[2], s[1]))
    n = glb_edit.apply(a[1], a[2], {k: np.concatenate(v) for k, v in PICKS.items()}) if PICKS else None; want = {k: sum(map(len, v)) for k, v in PICKS.items()}; json.dump(ck, open(a[3], "w"))
    print("[cockpit] moved in the file: " + ", ".join(f"{k or 'dropped'} {n[k]}/{want[k]}" for k in want))
    if a[-1].endswith(".png"):
        B = lambda p: Vector((p[0], -p[2], p[1])); sc = bpy.context.scene; sc.render.engine = "BLENDER_WORKBENCH"; sh = sc.display.shading; sh.light = "STUDIO"; sh.color_type = "OBJECT"; sh.show_cavity = True; sh.cavity_type = "BOTH"
        sh.background_type = "VIEWPORT"; sh.background_color = (.5, .6, .7); sc.render.resolution_x = 520; sc.render.resolution_y = 300
        for o in bpy.data.objects:
            o.color = (.2, .45, .9, 1) if o.get("part", "").startswith("seat") else (.55, .75, .5, 1) if o.get("part") == "interior" else (.9, .6, .2, 1) if o.name.startswith("door") else (.75, .75, .75, 1)
        for o in [o for o in bpy.data.objects if o.type == "MESH" and len(o.data.polygons)]:                 # see through glass
            ids = [i for i, m in enumerate(o.data.materials) if m and GLASS.search(m.name)]; mi = np.empty(len(o.data.polygons), np.int32); o.data.polygons.foreach_get("material_index", mi); I.delete_faces(o, np.isin(mi, ids))
        cl = ck["cluster"]; bpy.ops.mesh.primitive_plane_add(size=1); q = bpy.context.object; q.scale = (cl["w"], cl["h"], 1); q.rotation_euler = B(cl["n"]).to_track_quat("Z", "Y").to_euler(); q.location = B(cl["c"]); q.color = (.1, .8, .3, 1)
        bpy.ops.mesh.primitive_torus_add(major_radius=ck["wheel"]["r"] - .014, minor_radius=.014, location=B(ck["wheel"]["c"])); q = bpy.context.object; q.rotation_euler = B(ck["wheel"]["n"]).to_track_quat("Z", "Y").to_euler(); q.color = (.9, .15, .1, 1)
        for nm in ("nav", "mirror"):
            if ck[nm]:
                bpy.ops.mesh.primitive_plane_add(size=1); q = bpy.context.object; v = ck[nm]; q.scale = (.27, .19, 1) if nm == "nav" else (.24, .06, 1); q.location = B(v["c"] if nm == "nav" else v); q.rotation_euler = (B(v["n"]) if nm == "nav" else B(ck["eye"]) - B(v)).to_track_quat("Z", "Y").to_euler(); q.color = (.8, .3, .8, 1)
        cam = bpy.data.objects.new("c", bpy.data.cameras.new("c")); sc.collection.objects.link(cam); sc.camera = cam; cam.data.clip_start = .02; cam.data.angle = 1.45; e = B(ck["eye"])
        cam.location = e; cam.rotation_euler = (np.pi / 2 - .16, 0, np.pi); sc.render.filepath = a[-1][:-4] + "_e.png"; bpy.ops.render.render(write_still=True)
        cam.data.angle = 1.2; cam.location = e + Vector((-1.1 * np.sign(e.x), .25, .25)); cam.data.clip_start = .35; cam.rotation_euler = (B(ck["wheel"]["c"]) + Vector((0, .25, -.1)) - cam.location).to_track_quat("-Z", "Y").to_euler()
        sc.render.filepath = a[-1][:-4] + "_s.png"; bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    main()
