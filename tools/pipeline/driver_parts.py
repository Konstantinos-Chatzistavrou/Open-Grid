"""Driver, stage 3: gloves, boots, neck sock and an own full-face helmet; the draped suit becomes a light mesh with its folds,
seams, zip and ribbed panels baked into maps.

blender -b <driver_suit.blend> -P tools/pipeline/driver_parts.py -- <out_dir> [map size=1024]
Writes driver_raw.glb, suit_normal.png, suit_mask.png (R = occlusion, G = accent panels, B = knit ribs).
Origin = hip point. The glove has the wheel rim's own frame: x away from the wheel centre, y to the driver, z along the rim.
"""
import bpy, bmesh, sys, math, os
import numpy as np
from mathutils import Vector, Matrix
A = sys.argv[sys.argv.index('--') + 1:]; OUT = A[0]; SZ = int(A[1]) if len(A) > 1 else 1024
sc = bpy.context.scene; sc.frame_set(40); vl = bpy.context.view_layer; vl.update()
body = bpy.data.objects['body']; rig = bpy.data.objects['rig']; suit = bpy.data.objects['suit_posed']
hip = Vector(rig['hip']); dg = bpy.context.evaluated_depsgraph_get()
for m in list(body.modifiers):
    if m.type != 'ARMATURE': body.modifiers.remove(m)
sm = lambda x, lo, hi: (lambda t: t * t * (3 - 2 * t))(np.clip((np.asarray(x, float) - lo) / (hi - lo), 0, 1))
def mat(n, c):
    m = bpy.data.materials.get(n) or bpy.data.materials.new(n); m.use_nodes = True; b = m.node_tree.nodes.get('Principled BSDF'); b.inputs['Base Color'].default_value = (*c, 1); m.diffuse_color = (*c, 1); return m
def active(o): bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); vl.objects.active = o
posed = bpy.data.meshes.new_from_object(body.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
names = [g.name for g in body.vertex_groups]; nB = len(posed.vertices); WT = np.zeros((nB, len(names)))
for v in body.data.vertices:
    for e in v.groups: WT[v.index, e.group] = e.weight
R0 = np.array([v.co for v in body.data.vertices]); wt = lambda f: WT[:, [i for i, n in enumerate(names) if f(n)]].sum(1)
def piece(name, keep, material):
    me = posed.copy(); me.name = name; o = bpy.data.objects.new(name, me); sc.collection.objects.link(o); a = me.attributes.new('rest', 'FLOAT_VECTOR', 'POINT'); a.data.foreach_set('vector', R0.astype('f').ravel())
    bm = bmesh.new(); bm.from_mesh(me); bm.verts.ensure_lookup_table(); bmesh.ops.delete(bm, geom=[bm.verts[i] for i in np.where(~keep)[0]], context='VERTS'); bm.to_mesh(me); bm.free()
    me.materials.clear(); me.materials.append(material); o.data.polygons.foreach_set('material_index', [0] * len(me.polygons)); return o
def reduce(o, tris):
    active(o); n = sum(len(p.vertices) - 2 for p in o.data.polygons)
    if n > tris: m = o.modifiers.new('d', 'DECIMATE'); m.ratio = tris / n; bpy.ops.object.modifier_apply(modifier='d')
    o.data.polygons.foreach_set('use_smooth', [True] * len(o.data.polygons)); print('PART', o.name, sum(len(p.vertices) - 2 for p in o.data.polygons), 'tris')
def shell(o, off, smooth=0, rim=0.0):
    """step off the skin; open edges get a turned-in hem"""
    bm = bmesh.new(); bm.from_mesh(o.data)
    for _ in range(smooth): bmesh.ops.smooth_vert(bm, verts=[v for v in bm.verts if not v.is_boundary], factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    bm.normal_update()
    for v, n in [(v, v.normal.copy()) for v in bm.verts]: v.co += n * (off(v) if callable(off) else off)
    if rim:
        bm.normal_update(); e = [x for x in bm.edges if x.is_boundary]; r = bmesh.ops.extrude_edge_only(bm, edges=e); nv = [x for x in r['geom'] if isinstance(x, bmesh.types.BMVert)]
        for v in nv: v.co -= v.normal * rim
    bm.to_mesh(o.data); bm.free()
PARTS = []
# ---- gloves (left one; the game mirrors it), in the frame of the rim they hold
FR = list(rig['rimL']); rc, ro, ra, rl = (Vector(FR[i * 3:i * 3 + 3]) for i in range(4))
wrist = Vector(rig['handL']); elbow = Vector(rig['loL']); fa = (wrist - elbow).normalized(); C = np.array([v.co for v in posed.vertices])
hw = wt(lambda n: n.endswith('L') and (n[:4] == 'hand' or (n[0] == 'f' and n[1].isdigit()) or n[:3] in ('tha', 'thb', 'thc'))); al = (C - np.array(wrist)) @ np.array(fa); near = np.linalg.norm(C - np.array(wrist), axis=1) < 0.24
glove = piece('glove', (hw > 0.35) | ((al > -0.068) & near & (wt(lambda n: n in ('loL',)) > 0.2)), mat('driver_gloves', (0.03, 0.03, 0.035)))
cuff = lambda v: 0.0016 + 0.0105 * float(sm(-(v.co - wrist).dot(fa), 0.012, 0.034))
shell(glove, cuff, 2, 0.0022)
# ---- neck sock, boots
neckn = np.array([0, -0.45, 1.0]) / np.linalg.norm([0, -0.45, 1.0]); cn = (R0 - np.array([0, 0.0, 1.475])) @ neckn
neck = piece('neck', (np.abs(R0[:, 0]) < 0.125) & (cn > -0.030) & (R0[:, 2] < 1.60), mat('driver_knit', (0.02, 0.02, 0.022))); shell(neck, 0.0030, 6)
boots = piece('boots', R0[:, 2] < 0.165, mat('driver_boots', (0.03, 0.03, 0.03)))
bm = bmesh.new(); bm.from_mesh(boots.data); rl_ = bm.verts.layers.float_vector['rest']
for it in range(46): bmesh.ops.smooth_vert(bm, verts=[v for v in bm.verts if not v.is_boundary and (v[rl_].y < -0.045 or it < 10)], factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
bm.to_mesh(boots.data); bm.free(); shell(boots, 0.0055, 0, 0.004)
# ---- the suit: light mesh + maps
UVN = suit.data.uv_layers[0].name; rest = np.zeros(len(suit.data.vertices) * 3, 'f'); suit.data.attributes['rest'].data.foreach_get('vector', rest); suit.data.materials.clear()
# straight hems: the threads at collar, cuffs and ankles are pulled onto one plane each
rr = rest.reshape(-1, 3); pb = rig.pose.bones; bm = bmesh.new(); bm.from_mesh(suit.data); bm.verts.ensure_lookup_table(); wr0 = np.array(rig.data.bones['handL'].head_local); el0 = np.array(rig.data.bones['loL'].head_local); ax0 = (wr0 - el0) / np.linalg.norm(wr0 - el0); rot = lambda n: (pb[n].matrix @ pb[n].bone.matrix_local.inverted()).to_3x3()
for v in bm.verts:
    if not v.is_boundary: continue
    r = rr[v.index]; s_ = 1 if r[0] > 0 else -1; q_ = np.array([abs(r[0]), r[1], r[2]])
    if q_[0] > 0.26: d_, n_, b_ = (q_ - wr0) @ ax0 + 0.006, np.array([ax0[0] * s_, ax0[1], ax0[2]]), 'lo' + ('L' if s_ > 0 else 'R')
    elif r[2] < 0.3: d_, n_, b_ = r[2] - 0.120, np.array([0, 0, 1.0]), 'sh' + ('L' if s_ > 0 else 'R')
    elif r[2] > 1.3: d_, n_, b_ = (r - np.array([0, 0.0, 1.475])) @ neckn + 0.004, neckn, 'neck'
    else: continue
    v.co -= rot(b_) @ Vector(n_ * d_)
bm.to_mesh(suit.data); bm.free()
hi = suit; hi.name = 'suit_hi'; lo = suit.copy(); lo.data = suit.data.copy(); lo.name = 'suit'; sc.collection.objects.link(lo); lo.data.materials.append(mat('driver_suit', (0.8, 0.8, 0.8)))
for o in (hi, lo): o.modifiers.clear()
active(hi); s = hi.modifiers.new('s', 'SUBSURF'); s.levels = s.render_levels = 1
reduce(lo, 9000)
bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT'); bpy.ops.uv.select_all(action='SELECT'); bpy.ops.uv.average_islands_scale(); bpy.ops.uv.pack_islands(udim_source='CLOSEST_UDIM', rotate=True, margin=0.006); bpy.ops.object.mode_set(mode='OBJECT')
for u in lo.data.uv_layers.active.data: u.uv = (u.uv[0] % 1.0 if u.uv[0] > 1.0001 else u.uv[0], u.uv[1])
sc.render.engine = 'CYCLES'; sc.cycles.samples = 24; sc.cycles.device = 'CPU'; sc.render.bake.use_selected_to_active = True; sc.render.bake.cage_extrusion = 0.012; sc.render.bake.max_ray_distance = 0.03; sc.render.bake.margin = 8
nt = lo.data.materials[0].node_tree
def bake(kind, name, fl=False):
    im = bpy.data.images.new(name, SZ, SZ, float_buffer=fl, is_data=True); n = nt.nodes.new('ShaderNodeTexImage'); n.image = im; nt.nodes.active = n; active(lo); hi.select_set(True); vl.objects.active = lo
    if kind == 'EMIT':
        m = bpy.data.materials.new('em'); m.use_nodes = True; t = m.node_tree; t.nodes.clear(); a = t.nodes.new('ShaderNodeAttribute'); a.attribute_name = 'rest'; v = t.nodes.new('ShaderNodeVectorMath'); v.operation = 'ADD'; v.inputs[1].default_value = (1, 1, 1); e = t.nodes.new('ShaderNodeEmission'); o = t.nodes.new('ShaderNodeOutputMaterial')
        t.links.new(a.outputs['Vector'], v.inputs[0]); t.links.new(v.outputs[0], e.inputs[0]); t.links.new(e.outputs[0], o.inputs[0]); hi.data.materials.append(m)
    bpy.ops.object.bake(type=kind); px = np.array(im.pixels[:], 'f').reshape(SZ, SZ, 4); nt.nodes.remove(n); return px
AO = bake('AO', 'ao', True)[..., 0]; NM = bake('NORMAL', 'nm', True)[..., :3] * 2 - 1; RP = bake('EMIT', 'rp', True)[..., :3] - 1
# seams, zip, belt, ribbed stretch panels: heights in millimetres laid out on the unworn suit
x, y, z = RP[..., 0], RP[..., 1], RP[..., 2]; ax = np.abs(x); front = sm(-y, -0.02, 0.02); H = np.zeros((SZ, SZ)); G = np.zeros((SZ, SZ)); K = np.zeros((SZ, SZ)); ok = np.abs(RP).max(2) > 1e-4; ok &= z > 0.02
sh_, el_, wr_ = (np.array(rig.data.bones[n].head_local) for n in ('upL', 'loL', 'handL')); Q = np.stack([ax, y, z], 2)
def limb(a, b): d = b - a; L = np.linalg.norm(d); d = d / L; t = (Q - a) @ d; r = Q - a - t[..., None] * d; return t, r, L
tu, ru, Lu = limb(sh_, el_); tl, rl2, Ll = limb(el_, wr_); arm = ax > 0.225; torso = (~arm) & (z > 0.93)
line = lambda d, w=0.0022: np.exp(-(d / w) ** 2)
def seam(d, m): global H; H += m * (-0.55 * line(d) + 0.35 * line(np.abs(d) - 0.0055, 0.0016))        # a joint with its two rows of stitching
seam(ax - 0.165 + 0.25 * np.maximum(0, z - 1.36), torso * (z > 1.06)); seam(z - 1.335, torso * front); seam(y - 0.012, torso * (z < 1.30) * (ax > 0.09)); seam(z - 1.30, torso * (1 - front))
seam(y - 0.0, (z < 0.90) * (z > 0.16)); seam(tl - (Ll - 0.05), arm); seam(tu - 0.052, arm); seam(ru[..., 1] - 0.004, arm * (tu > 0.05) * (tl < 0))
seam(z - 0.66, z < 0.9); seam(z - 0.36, z < 0.9)
zipm = torso * front * (z > 1.0) * (ax < 0.03); H += zipm * (1.1 * sm(0.019 - ax, 0, 0.004) - 0.5 * line(ax - 0.013, 0.0015)); H += torso * front * (ax < 0.004) * (0.5 * np.sign(np.sin(z * 2 * np.pi / 0.0042)))
belt = (np.abs(z - 1.02) < 0.021) * (ax < 0.23); H += 1.7 * sm(0.021 - np.abs(z - 1.02), 0, 0.003) * (ax < 0.23) - belt * 0.4 * line(np.abs(z - 1.02) - 0.016, 0.0014)
def rib(m, c, p=0.0095): global H, K; H += m * 1.25 * np.abs(np.sin(c * np.pi / p)); K = np.maximum(K, m)
rib(sm(0.052 - np.abs(tl - 0.0), 0, 0.006) * arm * (rl2[..., 1] > -0.012), tl); rib(sm(0.060 - np.abs(z - 0.49), 0, 0.006) * (z < 0.8) * (y < 0.0), z); rib(sm(0.05 - np.abs(z - 1.115), 0, 0.006) * torso * (1 - front) * (ax < 0.12), z)
cuffk = np.maximum(sm(tl - (Ll - 0.045), 0, 0.002) * arm, np.maximum(sm(0.15 - z, 0, 0.002), torso * sm((RP - np.array([0, 0.0, 1.475])) @ neckn + 0.032, 0, 0.003) * (ax < 0.12))); ang = np.arctan2(rl2[..., 2], rl2[..., 1]); H += cuffk * 0.35 * np.sin(np.where(arm, ang * 60, np.arctan2(y, x) * 110)); K = np.maximum(K, cuffk)
# accent panels: flanks, outer sleeve stripe, outer leg stripe, and the whole shoulder cap up to the sleeve seam
G = np.maximum.reduce([torso * sm(ax - 0.165 + 0.25 * np.maximum(0, z - 1.36), 0, 0.0015) * (z > 1.045), arm * sm(ru[..., 2] * 0.92 + 0.38 * ru[..., 0] - 0.014, 0, 0.0015) * (tl < Ll - 0.05) * (tu >= 0.052), arm * (tu < 0.053) * (tl < 0), (z < 0.90) * sm(ax - 0.150 - 0.03 * (z - 0.4), 0, 0.0015)]) * (1 - cuffk); G = np.maximum(G, belt * 1.0)
# height -> tangent space normal with the real size of a texel, then laid over the folds
J = np.linalg.norm(np.stack([np.gradient(RP[..., i], axis=1) for i in range(3)], 2), axis=2); I = np.linalg.norm(np.stack([np.gradient(RP[..., i], axis=0) for i in range(3)], 2), axis=2); td = np.clip(np.median(J[ok & (J < 0.01)]), 5e-4, 5e-3); print('MAP texel', round(td * 1000, 2), 'mm; covered', round(ok.mean(), 2))
dx = np.where(J < 0.012, np.gradient(H, axis=1) * 1e-3 / np.clip(J, td * 0.5, td * 3), 0); dy = np.where(I < 0.012, np.gradient(H, axis=0) * 1e-3 / np.clip(I, td * 0.5, td * 3), 0); dx = np.clip(dx, -1.2, 1.2) * ok; dy = np.clip(dy, -1.2, 1.2) * ok
calm = sm(AO, 0.02, 0.20)[..., None] * sm(NM[..., 2], 0.25, 0.55)[..., None]; NM = NM * calm + np.array([0, 0, 1.0]) * (1 - calm)
NZ = np.maximum(NM[..., 2], 0.2); nx = NM[..., 0] / NZ - dx; ny = NM[..., 1] / NZ - dy; l = np.sqrt(nx ** 2 + ny ** 2 + 1); N2 = np.stack([nx / l, ny / l, 1 / l], 2); N2[~ok] = (0, 0, 1)
crease = np.clip(1 - 0.35 * np.clip(-H, 0, 1), 0, 1)
def save(name, rgb):
    im = bpy.data.images.new(name, SZ, SZ, is_data=True); px = np.ones((SZ, SZ, 4), 'f'); px[..., :3] = np.clip(rgb, 0, 1); im.pixels.foreach_set(px.ravel()); im.filepath_raw = os.path.join(OUT, name + '.png'); im.file_format = 'PNG'; im.save()
save('suit_normal', N2 * 0.5 + 0.5); save('suit_mask', np.stack([np.where(ok, (0.30 + 0.70 * np.clip(AO, 0, 1) ** 0.55) * crease, 1), G * ok, K * ok], 2))
# arms apart from the trunk and the legs; arms are skinned to shoulder - elbow - wrist
V = np.array([v.co for v in lo.data.vertices]); rr = np.zeros(len(V) * 3, 'f'); lo.data.attributes['rest'].data.foreach_get('vector', rr); rr = rr.reshape(-1, 3)
side = np.sign(rr[:, 0]); q = np.c_[np.abs(rr[:, 0]), rr[:, 1:]]; tup = (q - sh_) @ ((el_ - sh_) / np.linalg.norm(el_ - sh_)); isarm = (tup > 0.012) & (q[:, 0] > 0.185)
fsel = [0 if all(isarm[i] for i in p.vertices) else 1 if np.mean([rr[i][2] for i in p.vertices]) > 1.0 else 2 for p in lo.data.polygons]
for k, nm in enumerate(('arms', 'trunk', 'legs')):
    o = lo.copy(); o.data = lo.data.copy(); o.name = o.data.name = nm; sc.collection.objects.link(o); bm = bmesh.new(); bm.from_mesh(o.data); bm.faces.ensure_lookup_table(); bmesh.ops.delete(bm, geom=[bm.faces[i] for i, f in enumerate(fsel) if f != k], context='FACES'); bm.to_mesh(o.data); bm.free(); PARTS.append(o); print('PART', nm, len(o.data.polygons), 'tris')
arms = PARTS[0]; arms.vertex_groups.clear(); r2 = np.zeros(len(arms.data.vertices) * 3, 'f'); arms.data.attributes['rest'].data.foreach_get('vector', r2); r2 = r2.reshape(-1, 3)
ar = bpy.data.armatures.new('arm_rig'); ro_ = bpy.data.objects.new('arm_rig', ar); sc.collection.objects.link(ro_); active(ro_); bpy.ops.object.mode_set(mode='EDIT')
ebs = {}
def eb(n, a, b, p=None): x = ar.edit_bones.new(n); x.head = Vector(a) - hip; x.tail = Vector(b) - hip; x.parent = p; return x
root = eb('arm_root', hip, hip + Vector((0, 0, 0.1)))
for X in 'LR': u = eb('arm_up' + X, rig['up' + X], rig['lo' + X], root); eb('arm_lo' + X, rig['lo' + X], rig['hand' + X], u)
bpy.ops.object.mode_set(mode='OBJECT'); vg = {n: arms.vertex_groups.new(name=n) for n in [b.name for b in ar.bones]}
u_ = (el_ - sh_); Lu = np.linalg.norm(u_); u_ /= Lu; w_ = (wr_ - el_) / np.linalg.norm(wr_ - el_)
for i, p in enumerate(r2):
    X = 'L' if p[0] > 0 else 'R'; q = np.array([abs(p[0]), p[1], p[2]]); a = float(sm((q - sh_) @ u_, 0.012, 0.11)); b = float(sm((q - el_) @ (u_ + w_) / np.linalg.norm(u_ + w_), -0.045, 0.045))
    for n, k in (('arm_root', 1 - a), ('arm_up' + X, a * (1 - b)), ('arm_lo' + X, a * b)):
        if k > 1e-3: vg[n].add([i], k, 'REPLACE')
bpy.data.objects.remove(lo, do_unlink=True); bpy.data.objects.remove(hi, do_unlink=True)
reduce(glove, 3600); reduce(neck, 900); reduce(boots, 1800); PARTS += [neck, boots]
for o in PARTS:
    o.data.transform(Matrix.Translation(-hip)); o.data.polygons.foreach_set('use_smooth', [True] * len(o.data.polygons))
arms.parent = ro_; m = arms.modifiers.new('rig', 'ARMATURE'); m.object = ro_
F = Matrix((ro, ra, rl)).to_4x4(); glove.data.transform(F @ Matrix.Translation(-rc))      # rim frame; glTF turns (x, y, z) into (x, z, -y), undone in the game
PARTS.append(glove)
# ---- helmet: own design, a radius for every direction (front -Y), so shell, visor and trims share one surface
c_ = lambda e: np.sign(e) * np.abs(e)
def rad(az, el):
    """az 0 = front, + to the left; el up"""
    d = np.stack([np.cos(el) * np.sin(az), -np.cos(el) * np.cos(az), np.sin(el)], -1); f = -d[..., 1]; a = np.stack([np.full(az.shape, 0.1245), np.where(f > 0, 0.1465, 0.1600), np.where(d[..., 2] > 0, 0.1330, 0.1700)], -1); p = 2.28
    r = (np.abs(d / a) ** p).sum(-1) ** (-1 / p); azn = np.abs(az); fr = np.exp(-(azn / 0.62) ** 2)
    r += 0.0200 * fr * np.exp(-((el + 0.62) / 0.30) ** 2)                                    # chin bar
    r -= 0.0050 * np.exp(-((azn - 1.05) / 0.42) ** 2) * np.exp(-((el + 0.55) / 0.26) ** 2)     # drawn in along the jaw
    r += 0.0040 * np.exp(-((el - 0.60) / 0.16) ** 2) * np.exp(-(azn / 0.95) ** 4)              # brow
    r += 0.0085 * np.exp(-((azn - np.pi) / 0.80) ** 2) * np.exp(-((el - 0.42) / 0.13) ** 2) * sm(el, 0.12, 0.44)      # tail lip
    r -= 0.0060 * np.exp(-((azn - np.pi) / 0.85) ** 2) * np.exp(-((el - 0.10) / 0.16) ** 2)
    r -= 0.0030 * np.exp(-((azn - 0.34) / 0.035) ** 2) * sm(el, 0.66, 0.74) * sm(1.18 - el, 0, 0.08)      # crown ducts
    return r
def sheet(nm, az0, az1, el0, el1, na, ne, off, material, inside=None, close=False):
    a = np.linspace(az0, az1, na); e = np.linspace(0, 1, ne); AZ, T = np.meshgrid(a, e); E0 = el0(AZ) if callable(el0) else np.full(AZ.shape, el0); E1 = el1(AZ) if callable(el1) else np.full(AZ.shape, el1); EL = E0 + (E1 - E0) * T
    r = rad(AZ, EL) + (off(AZ, EL, T) if callable(off) else off); X = np.stack([r * np.cos(EL) * np.sin(AZ), -r * np.cos(EL) * np.cos(AZ), r * np.sin(EL)], -1).reshape(-1, 3); f = [(j * na + i, j * na + i + 1, (j + 1) * na + i + 1, (j + 1) * na + i) for j in range(ne - 1) for i in range(na - 1)]
    me = bpy.data.meshes.new(nm); me.from_pydata(X.tolist(), [], f); me.materials.append(material); o = bpy.data.objects.new(nm, me); sc.collection.objects.link(o); uv = me.uv_layers.new(name='UVMap'); U = np.stack([(AZ - az0) / (az1 - az0), T], -1).reshape(-1, 2)
    for l in me.loops: uv.data[l.index].uv = U[l.vertex_index]
    bm = bmesh.new(); bm.from_mesh(me); bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5); bmesh.ops.recalc_face_normals(bm, faces=bm.faces); bm.to_mesh(me); bm.free(); me.polygons.foreach_set('use_smooth', [True] * len(me.polygons)); return o
hm = mat('driver_helmet', (0.8, 0.8, 0.8)); vm = mat('driver_visor', (0.02, 0.02, 0.03)); tm = mat('driver_trim', (0.02, 0.02, 0.02))
PI = math.pi; base = lambda a: -0.80 + 0.23 * sm(np.abs(a), 0.9, 2.5)                          # lower edge, higher at the nape
S = 2.02; vlo = lambda a: -0.290 + 0.215 * sm(np.abs(a), 1.05, S); vhi = lambda a: 0.375 - 0.235 * sm(np.abs(a), 1.00, S)
def step(az, el):                                                                                # recess the visor sits in
    m = sm(S + 0.02 - np.abs(az), 0, 0.02) * sm(el - vlo(az) + 0.022, 0, 0.018) * sm(vhi(az) + 0.022 - el, 0, 0.018); return -0.0034 * m
H_ = [sheet('helmet', -PI, PI, base, PI / 2 - 1e-3, 92, 54, lambda a, e, t: step(a, e) - 0.012 * (1 - sm(t, 0, 0.035)), hm)]
edge = lambda a, e, t: 0.0004 + 0.0014 * sm(np.minimum(t, 1 - t), 0, 0.03) * sm(S - np.abs(a), 0, 0.03)
H_.append(sheet('visor', -S, S, vlo, vhi, 52, 12, edge, vm))
H_.append(sheet('visor_rim', -S - 0.03, S + 0.03, lambda a: vlo(a) - 0.026, vlo, 52, 3, lambda a, e, t: 0.0002 + 0 * a, tm)); H_.append(sheet('visor_rim2', -S - 0.03, S + 0.03, vhi, lambda a: vhi(a) + 0.026, 52, 3, lambda a, e, t: 0.0002 + 0 * a, tm))
H_.append(sheet('gasket', -PI, PI, lambda a: base(a) - 0.045, lambda a: base(a) + 0.022, 72, 5, lambda a, e, t: 0.0030 * np.sin(np.pi * t) - 0.013 * (1 - t), tm))
H_.append(sheet('chin_vent', -0.30, 0.30, -0.66, -0.52, 30, 12, lambda a, e, t: 0.0032 * sm(np.minimum(np.minimum(t, 1 - t) * 0.14, 0.30 - np.abs(a)), 0, 0.02) - 0.0026 * sm(np.minimum(np.minimum(t, 1 - t) * 0.14, 0.30 - np.abs(a)), 0.022, 0.034), tm))
for s in (1, -1):
    H_.append(sheet('duct', s * 0.34 - 0.06, s * 0.34 + 0.06, 0.70, 1.12, 10, 14, lambda a, e, t, s=s: 0.0065 * sm(1 - np.abs(a - s * 0.34) / 0.06, 0, 0.5) * sm(t, 0, 0.12) * (1 - 0.6 * t), hm)); H_.append(sheet('duct_in', s * 0.34 - 0.042, s * 0.34 + 0.042, 0.668, 0.715, 8, 3, 0.0045, tm))
    bpy.ops.mesh.primitive_cylinder_add(vertices=28, radius=0.0165, depth=0.005); o = bpy.context.object; az = s * (S - 0.045); e = 0.055; r = float(rad(np.array(az), np.array(e))); d = Vector((math.cos(e) * math.sin(az), -math.cos(e) * math.cos(az), math.sin(e))); o.data.transform(Matrix.Translation(d * (r + 0.0012)) @ d.to_track_quat('Z', 'Y').to_matrix().to_4x4())
    b = o.modifiers.new('b', 'BEVEL'); b.width = 0.0012; b.segments = 2; bpy.ops.object.modifier_apply(modifier='b'); o.data.materials.append(tm); o.data.polygons.foreach_set('use_smooth', [True] * len(o.data.polygons)); H_.append(o)
active(H_[0]); [o.select_set(True) for o in H_]; bpy.ops.object.join(); helmet = bpy.context.object; helmet.name = helmet.data.name = 'head'; helmet.data.transform(Matrix.Rotation(-0.06, 4, 'X')); print('PART helmet', sum(len(p.vertices) - 2 for p in helmet.data.polygons), 'tris')
hd = rig.pose.bones['head']; helmet['at'] = list(hd.head.lerp(hd.tail, 0.62) + Vector((0, -0.028, 0)) - hip); helmet['uv_m'] = float(td * SZ); helmet['wrist'] = list(wrist - hip); helmet['rim'] = [*(rc - hip), *ro, *ra, *rl]; print('HEAD at', [round(v, 3) for v in helmet['at']])
for o in PARTS + [helmet]:
    for a in [a.name for a in o.data.attributes if a.name == 'rest']: o.data.attributes.remove(o.data.attributes[a])
bpy.ops.object.select_all(action='DESELECT')
for o in PARTS + [helmet, ro_]: o.hide_set(False); o.select_set(True)
for m in bpy.data.materials:
    if m.name == 'driver_suit': [m.node_tree.nodes.remove(n) for n in list(m.node_tree.nodes) if n.type == 'TEX_IMAGE']
bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, 'driver_raw.glb'), use_selection=True, export_format='GLB', export_yup=True, export_tangents=False, export_animations=False, export_extras=True, export_skins=True, export_materials='EXPORT', export_image_format='NONE')
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, 'driver_parts.blend'), compress=True); print('DONE')
