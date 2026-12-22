"""Driver, stage 2: a race suit draped over the seated body with a cloth simulation (the folds come from sitting down).

blender -b <driver_rig.blend> -P tools/pipeline/driver_suit.py -- <out.blend> [levels=2]
"""
import bpy, bmesh, sys, math
import numpy as np
from mathutils import Vector
A = sys.argv[sys.argv.index('--') + 1:]; OUT = A[0]; LV = int(A[1]) if len(A) > 1 else 2
sc = bpy.context.scene; body = bpy.data.objects['body']; rig = bpy.data.objects['rig']; sc.frame_set(1)
suit = body.copy(); suit.data = body.data.copy(); suit.name = 'suit'; sc.collection.objects.link(suit)
me = suit.data; n = len(me.vertices); g = {x.name: x.index for x in suit.vertex_groups}
W = np.zeros((n, len(suit.vertex_groups)))
for v in me.vertices:
    for e in v.groups: W[v.index, e.group] = e.weight
P = np.array([v.co for v in me.vertices]); bones = rig.data.bones; col = lambda *k: sum(W[:, g[x]] for x in k)
handw = sum(W[:, i] for k, i in g.items() if k[0] == 'f' and k[1].isdigit() or k[:2] == 'th' and k[2] in 'abc' or k[:4] == 'hand')
wr = np.array(bones['handL'].head_local); el = np.array(bones['loL'].head_local); ax = (wr - el) / np.linalg.norm(wr - el)
Q = P * np.where(P[:, :1] < 0, [[-1, 1, 1]], [[1, 1, 1]]); arm = (Q[:, 0] > 0.26); along = (Q - wr) @ ax
neckn = np.array([0, -0.45, 1.0]); neckn /= np.linalg.norm(neckn); collar = (P - np.array([0, 0.0, 1.475])) @ neckn
drop = (arm & (along > 0.004)) | ((np.abs(P[:, 0]) < 0.12) & (collar > 0)) | (P[:, 2] < 0.105)
bm = bmesh.new(); bm.from_mesh(me); bm.verts.ensure_lookup_table(); bmesh.ops.delete(bm, geom=[bm.verts[i] for i in np.where(drop)[0]], context='VERTS')
# loose fit: the muscles are smoothed away, then the shell steps off the skin
for it in range(60): bmesh.ops.smooth_vert(bm, verts=[v for v in bm.verts if not v.is_boundary and (it < 16 or (abs(v.co.x) < 0.19 and v.co.z > 1.04))], factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
bm.normal_update()
for v in bm.verts:
    x, y, z = v.co; a = abs(x); loose = 0.017
    if a > 0.26: t = (Vector((a, y, z)) - Vector(wr)).dot(Vector(ax)); loose = 0.007 if t > -0.03 else 0.016
    elif z < 0.80: loose = 0.016 if z > 0.17 else 0.010
    elif 0.98 < z < 1.06: loose = 0.009
    v.co += v.normal * loose
bm.to_mesh(me); bm.free()
for m in list(suit.modifiers): suit.modifiers.remove(m)
bpy.context.view_layer.objects.active = suit; bpy.ops.object.select_all(action='DESELECT'); suit.select_set(True)
if LV: s = suit.modifiers.new('sub', 'SUBSURF'); s.levels = LV; bpy.ops.object.modifier_apply(modifier='sub')
n = len(me.vertices); P = np.array([v.co for v in me.vertices]); print('SUIT verts', n)
at = me.attributes.new('rest', 'FLOAT_VECTOR', 'POINT'); at.data.foreach_set('vector', P.astype('f').ravel())       # where each thread was before sitting down: seams and panels are laid out on this
pin = suit.vertex_groups.new(name='pin'); a = np.abs(P[:, 0]); Q = np.c_[a, P[:, 1:]]; along = (Q - wr) @ ax; sm = lambda x, lo, hi: np.clip((x - lo) / (hi - lo), 0, 1)
arm = (a > 0.24); w = np.full(n, 0.0)
w = np.maximum(w, arm * sm(along, -0.05, -0.012)); w = np.maximum(w, sm(-P[:, 2], -0.17, -0.125)); w = np.maximum(w, (a < 0.13) * sm((P - np.array([0, 0.0, 1.475])) @ neckn, -0.045, -0.01))
belt = np.exp(-((P[:, 2] - 1.02) / 0.022) ** 2) * (a < 0.24); w = np.maximum(w, belt * 0.9)
for i in range(n): pin.add([i], float(w[i]), 'REPLACE')
m = suit.modifiers.new('rig', 'ARMATURE'); m.object = rig
c = suit.modifiers.new('cloth', 'CLOTH'); k = c.settings; k.quality = 5; k.mass = 0.35; k.air_damping = 2.5; k.tension_stiffness = k.compression_stiffness = 22; k.shear_stiffness = 9; k.bending_stiffness = 1.6; k.tension_damping = k.compression_damping = k.shear_damping = 8
k.vertex_group_mass = 'pin'; k.pin_stiffness = 1; k.shrink_min = -0.05
c.collision_settings.use_collision = True; c.collision_settings.distance_min = 0.004; c.collision_settings.collision_quality = 2; c.collision_settings.use_self_collision = False
hit = body.copy(); hit.data = body.data.copy(); hit.name = 'hit'; sc.collection.objects.link(hit); bpy.context.view_layer.objects.active = hit   # a lighter body to collide with
for q in list(hit.modifiers): hit.modifiers.remove(q)
q = hit.modifiers.new('d', 'DECIMATE'); q.ratio = 0.22; bpy.ops.object.modifier_apply(modifier='d'); hit.modifiers.new('rig', 'ARMATURE').object = rig
hit.modifiers.new('col', 'COLLISION'); hit.collision.thickness_outer = 0.004; hit.collision.cloth_friction = 12
END = 58; sc.frame_start = 1; sc.frame_end = END; c.point_cache.frame_start = 1; c.point_cache.frame_end = END
import time; t = time.time()
for f in range(1, END + 1): sc.frame_set(f); suit.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.vertices[0].co
print('SIM', round(time.time() - t, 1), 's')
q = suit.modifiers.new('relax', 'SMOOTH'); q.factor = 0.5; q.iterations = 3      # takes the grain of the simulation out, keeps the folds
dg = bpy.context.evaluated_depsgraph_get(); done = bpy.data.meshes.new_from_object(suit.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
o = bpy.data.objects.new('suit_posed', done); sc.collection.objects.link(o); bpy.data.objects.remove(suit, do_unlink=True); bpy.data.objects.remove(hit, do_unlink=True)
for vg in [x.name for x in body.vertex_groups]: o.vertex_groups.new(name=vg)
o.vertex_groups.new(name='pin')
bpy.ops.wm.save_as_mainfile(filepath=OUT, compress=True)
