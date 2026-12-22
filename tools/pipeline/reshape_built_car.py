"""
Apache-2.0 - Open Grid. Gives an already built car (v4: Kestrel GT, Harrier GT) its own shape, with the same measured
reshape as the fleet (car_identity.py). Node names, hierarchy and materials stay: bumpers, mirrors and calipers remain
separate parts. The wheels keep their size and only follow the body sideways.

  blender -b --factory-startup -P tools/pipeline/reshape_built_car.py -- <id> <in.glb (uncompressed)> <out.glb> <meta.json>
"""
import json
import os
import sys

import bpy
import numpy as np
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import car_distinctness as D  # noqa: E402
import car_identity as I  # noqa: E402

cid, src, dst, meta = sys.argv[sys.argv.index("--") + 1:]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
bpy.context.view_layer.update()


def coords(o):
    p = np.empty(len(o.data.vertices) * 3, np.float32); o.data.vertices.foreach_get("co", p); M = np.array(o.matrix_world, float)
    return p.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]


def meshes():
    return [o for o in bpy.context.scene.objects if o.type == "MESH" and len(o.data.polygons)]


wheel = {w: bpy.data.objects[w] for w in I.WHEELS}
parts = {w: [c for c in o.children_recursive if c.type == "MESH"] for w, o in wheel.items()}
hubs = {}
for w, ms in parts.items():
    p = np.concatenate([coords(m) for m in ms]); lo, hi = p.min(0), p.max(0)
    hubs[w] = ((lo + hi) / 2, (hi[2] - lo[2]) / 2, (hi[0] - lo[0]) / 2)
own = {m for ms in parts.values() for m in ms}
body = [o for o in meshes() if o not in own]
original = D.triangles(meshes())

# stand-ins: one mesh per wheel, for the outline measurement and the sideways move
for w, o in wheel.items():
    o.name = "keep_" + w
proxy = {}
for w, ms in parts.items():
    T = D.triangles(ms).reshape(-1, 3); me = bpy.data.meshes.new(w); me.from_pydata(T.tolist(), [], np.arange(len(T)).reshape(-1, 3).tolist())
    proxy[w] = bpy.data.objects.new(w, me); bpy.context.scene.collection.objects.link(proxy[w])
bpy.context.view_layer.update()
gain, pct = I.reshape(I.config(cid), hubs, lambda: body + list(proxy.values()), coords, original)
for o in meshes():          # crests keep their form (reshape() skips them) and ride with the panel under them
    if o.name.startswith("badge_"):
        q = coords(o); c = (q.min(0) + q.max(0)) / 2; M = o.matrix_world.copy(); M.translation += Vector(I.move_points(c[None], gain)[0] - c); o.matrix_world = M
for w, o in wheel.items():
    M = o.matrix_world.copy(); M.translation.x += proxy[w].location.x; o.matrix_world = M
    me = proxy[w].data; bpy.data.objects.remove(proxy[w]); bpy.data.meshes.remove(me); o.name = w
bpy.context.view_layer.update()
D_after = I.outline_diff(I.outlines(original, 0.01), I.outlines(D.triangles(meshes()), 0.01))
bpy.ops.export_scene.gltf(filepath=dst, export_format="GLB", export_yup=True, export_apply=False, export_normals=True, export_tangents=False, export_materials="EXPORT")

P = np.concatenate([coords(o) for o in meshes()]); lo, hi = P.min(0), P.max(0)
g = lambda b: [round(float(b[0]), 3), round(float(b[2]), 3), round(float(-b[1]), 3)]
vis = json.load(open(os.path.join(os.path.dirname(__file__), "..", "..", "data", "cars", f"{cid}.visual.json")))
pts = {k: vis[k] if isinstance(vis[k][0], list) else [vis[k]] for k in ("headlights", "engine_smoke_in_model_m", "driver_seat_m")}
moved = {k: [g(q) for q in I.move_points(np.array([[a, -c, b] for a, b, c in v], float), gain)] for k, v in pts.items()}
json.dump({"id": cid, "outline_difference_pct": round(D_after, 1), "gain": round(gain, 3), "size": [round(float(v), 3) for v in (hi - lo)[[0, 2, 1]]], "centre_z": round(float(-(lo[1] + hi[1]) / 2), 3),
           "hubs": {w: g(coords_m) for w, coords_m in ((w, np.array(o.matrix_world.translation)) for w, o in wheel.items())}, "points": moved,
           "wheel_dx": [round(float(o.matrix_world.translation.x - hubs[w][0][0]), 3) for w, o in wheel.items()]}, open(meta, "w"), indent=2)
print(open(meta).read())
