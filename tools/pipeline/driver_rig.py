"""Driver, stage 1: Blender Studio's realistic male base mesh (CC0) gets a skeleton and sits down with its hands on a wheel.

blender -b --factory-startup <human_base_meshes_bundle.blend> -P tools/pipeline/driver_rig.py -- <out.blend>
Frame 1 = the standing base pose, frame 40 = seated; driver_suit.py drapes the race suit over that movement, so its folds are real.
Blender frame: front -Y, left +X, up +Z.
"""
import bpy, sys, math, heapq
import numpy as np
from mathutils import Vector, Matrix, Quaternion

OUT = sys.argv[sys.argv.index('--') + 1]
body = bpy.data.objects['GEO-body_male_realistic']
for o in list(bpy.data.objects):
    if o is not body: bpy.data.objects.remove(o, do_unlink=True)
sc = bpy.context.scene
for c in list(body.users_collection): c.objects.unlink(body)
sc.collection.objects.link(body); body.asset_clear(); body.hide_viewport = body.hide_render = False; body.hide_set(False)
body.location = (0, 0, 0); body.name = 'body'
bpy.context.view_layer.objects.active = body; body.select_set(True)
for m in list(body.modifiers):
    if m.type == 'MULTIRES': m.levels = 1; bpy.ops.object.modifier_apply(modifier=m.name)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
me = body.data; P = np.array([v.co for v in me.vertices]); N = len(P)
E = np.array([e.vertices for e in me.edges]); L = np.linalg.norm(P[E[:, 0]] - P[E[:, 1]], axis=1)
adj = [[] for _ in range(N)]
for (a, b), l in zip(E, L): adj[a].append((b, l)); adj[b].append((a, l))
def geo(src, lim=9):
    d = np.full(N, 9e9); d[src] = 0; q = [(0.0, s) for s in np.atleast_1d(src)]
    while q:
        x, v = heapq.heappop(q)
        if x > d[v] or x > lim: continue
        for w, l in adj[v]:
            if x + l < d[w]: d[w] = x + l; heapq.heappush(q, (d[w], w))
    return d

# fingers of the left hand: tips = local maxima of the distance from the wrist
hand0 = np.where((P[:, 0] > 0.30) & (P[:, 2] < 0.95) & (P[:, 2] > 0.6))[0]
sh = P[np.argmin(np.linalg.norm(P - np.array([0.19, 0.02, 1.42]), axis=1))]
far = geo(int(np.argmin(np.linalg.norm(P - sh, axis=1)))); ok = far.copy(); ok[P[:, 0] < 0.25] = -1; ok[P[:, 2] < 0.6] = -1
tips, cand = [], ok.copy(); cand[P[:, 2] > 0.95] = -1
while len(tips) < 5:
    t = int(np.argmax(cand)); g = geo(t, 0.075); 
    loc = [w for w, _ in adj[t]]
    if all(ok[t] >= ok[w] for w in loc): tips.append(t)
    cand[g < (0.045 if all(ok[t] >= ok[w] for w in loc) else 0.004)] = -1
def ring(t, r, w=0.004):
    g = geo(t, r + 0.02); s = np.abs(g - r) < w; return P[s].mean(0)
T = P[tips]; print('tips', T.round(3).tolist())
# the thumb's tip is the one furthest from the others; the rest in order along the palm
D = np.linalg.norm(T[:, None] - T[None], axis=2).sum(1); order = list(range(5))
short = [geo(t, 0.16) for t in tips]
mid = T.mean(0); reach = [far[t] for t in tips]; th = int(np.argmin(reach)); fingers = [i for i in range(5) if i != th]
fingers.sort(key=lambda i: np.linalg.norm(T[i] - T[th]))       # index .. little
LEN = {0: (0.022, 0.045, 0.094), 1: (0.023, 0.049, 0.103), 2: (0.023, 0.047, 0.096), 3: (0.020, 0.037, 0.078)}
J = {}
for k, i in enumerate(fingers):
    a, b, c = LEN[k]; J[f'f{k}'] = [P[tips[i]] , ring(tips[i], a), ring(tips[i], b), None, c]
for k, i in enumerate(fingers):                                # knuckle: carry on along the finger's own line
    t, d, p, _, c = J[f'f{k}']; q = ring(tips[i], LEN[k][1] + 0.014); u = (q - p) / np.linalg.norm(q - p); J[f'f{k}'][3] = p + u * (c - LEN[k][1])
tt = tips[th]; J['th'] = [P[tt], ring(tt, 0.027), ring(tt, 0.055), None, 0]
q = ring(tt, 0.065); u = (q - J['th'][2]) / np.linalg.norm(q - J['th'][2])
knuck = np.mean([J[f'f{k}'][3] for k in range(4)], axis=0)
def section(c, n, r=0.075):                                    # centroid of the limb's cross section
    n = n / np.linalg.norm(n); s = (np.abs((P - c) @ n) < 0.006) & (np.linalg.norm(P - c, axis=1) < r); return (P[s].min(0) + P[s].max(0)) / 2
el = section(np.array([0.315, 0.0, 1.12]), np.array([0.4, 0, -1.0]), 0.11)
for _ in range(3):
    ax = knuck - el; wr = section(knuck - ax / np.linalg.norm(ax) * 0.092, ax, 0.07)
J['th'][3] = wr * 0.62 + J['th'][2] * 0.38
shl = np.array([0.175, 0.02, 1.405]); up = el - shl
print('elbow', el.round(3), 'wrist', wr.round(3), 'upper', np.linalg.norm(up).round(3), 'lower', np.linalg.norm(wr - el).round(3))

arm = bpy.data.armatures.new('rig'); rig = bpy.data.objects.new('rig', arm); sc.collection.objects.link(rig); bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT'); EB = arm.edit_bones
def bone(n, a, b, par=None, con=False):
    x = EB.new(n); x.head = Vector(a); x.tail = Vector(b); x.parent = EB.get(par) if par else None; x.use_connect = False; return x
bone('hips', (0, 0.0, 0.93), (0, 0.0, 1.03)); bone('spine', (0, 0.0, 1.03), (0, 0.01, 1.20), 'hips'); bone('chest', (0, 0.01, 1.20), (0, 0.03, 1.43), 'spine')
bone('neck', (0, 0.03, 1.43), (0, 0.01, 1.52), 'chest'); bone('head', (0, 0.01, 1.52), (0, 0.0, 1.69), 'neck')
for s, X in ((1, 'L'), (-1, 'R')):
    f = lambda p: (p[0] * s, p[1], p[2])
    bone('clav' + X, f((0.03, 0.0, 1.41)), f(shl), 'chest'); bone('up' + X, f(shl), f(el), 'clav' + X); bone('lo' + X, f(el), f(wr), 'up' + X); bone('hand' + X, f(wr), f(knuck), 'lo' + X)
    for k in range(4):
        t, d, p, m, _ = J[f'f{k}']; bone(f'f{k}a{X}', f(m), f(p), 'hand' + X); bone(f'f{k}b{X}', f(p), f(d), f'f{k}a{X}'); bone(f'f{k}c{X}', f(d), f(t), f'f{k}b{X}')
    t, d, p, m, _ = J['th']; bone('tha' + X, f(m), f(p), 'hand' + X); bone('thb' + X, f(p), f(d), 'tha' + X); bone('thc' + X, f(d), f(t), 'thb' + X)
    hip = (0.092, 0.0, 0.90); kn = (0.105, -0.005, 0.475); an = (0.115, 0.045, 0.085)
    bone('th' + X, f(hip), f(kn), 'hips'); bone('sh' + X, f(kn), f(an), 'th' + X); bone('ft' + X, f(an), f((0.13, -0.10, 0.02)), 'sh' + X)
bpy.ops.object.mode_set(mode='OBJECT')
bpy.ops.object.select_all(action='DESELECT'); body.select_set(True); rig.select_set(True); bpy.context.view_layer.objects.active = rig
bpy.ops.object.parent_set(type='ARMATURE_AUTO')
print('unweighted', sum(1 for v in me.vertices if not v.groups))

# ---- pose: directions for the bones in the world; every bone turns from where its parent left it by the shortest way
bpy.ops.object.mode_set(mode='POSE'); PB = rig.pose.bones; dg = bpy.context.evaluated_depsgraph_get()
def aim(n, d, twist=0.0):
    b = PB[n]; bpy.context.view_layer.update(); M = b.matrix.copy(); y = (M.to_3x3() @ Vector((0, 1, 0))).normalized(); q = y.rotation_difference(Vector(d).normalized())
    R = (Quaternion(Vector(d).normalized(), twist) @ q).to_matrix() @ M.to_3x3(); b.matrix = Matrix.Translation(M.to_translation()) @ R.to_4x4(); bpy.context.view_layer.update()
def turn(n, axis, a):
    b = PB[n]; bpy.context.view_layer.update(); M = b.matrix.copy(); b.matrix = Matrix.Translation(M.to_translation()) @ Matrix.Rotation(a, 4, Vector(axis)) @ M.to_3x3().to_4x4(); bpy.context.view_layer.update()
head = lambda n: rig.pose.bones[n].head.copy()
for b in PB: b.rotation_mode = 'QUATERNION'; b.keyframe_insert('rotation_quaternion', frame=1); b.keyframe_insert('location', frame=1)
sc.frame_set(1)
aim('hips', (0, 0.30, 1)); aim('spine', (0, 0.32, 1)); aim('chest', (0, 0.22, 1)); aim('neck', (0, -0.18, 1)); aim('head', (0, 0.0, 1))
RIM = 0.0165                                                    # rim radius the glove closes on
hipc = head('hips')
def solve(X, s):
    """arm to a hand on the rim at quarter past nine / quarter to three; returns the rim frame there"""
    S0 = head('up' + X); rim = hipc + Vector((s * 0.178, -0.345, 0.375)); ax = Vector((0, 0.94, 0.34)).normalized()   # wheel axis, towards the driver
    out = Vector((s, 0, 0)); along = out.cross(ax).normalized() * s                                     # up along the rim
    if along.z < 0: along = -along
    # palm on the rim's outer side, fingers going round the front, thumb over the driver's side
    a, b = np.linalg.norm(up), float(np.linalg.norm(wr - el))
    W = rim + out * 0.030 + ax * 0.052 - along * 0.062
    d = W - S0; Dn = min(d.length, (a + b) * 0.995); d.normalize(); c = (a * a + Dn * Dn - b * b) / (2 * a * Dn); pole = Vector((s * 0.62, 0.10, -1)); pole = (pole - d * pole.dot(d)).normalized()
    E_ = S0 + d * a * c + pole * a * math.sqrt(max(0, 1 - c * c)); aim('up' + X, E_ - S0); aim('lo' + X, W - head('lo' + X))
    # hand: knuckle line along the rim, palm facing inwards
    hb = PB['hand' + X]; fw = (-ax * 0.80 + along * 0.52 + out * 0.10).normalized(); aim('hand' + X, fw)
    kl = (head('f0a' + X) - head('f3a' + X)).normalized(); want = (along - fw * along.dot(fw)).normalized(); kl = (kl - fw * kl.dot(fw)).normalized()
    ang = math.atan2(fw.dot(kl.cross(want)), kl.dot(want)); turn('lo' + X, (head('hand' + X) - head('lo' + X)).normalized(), ang * 0.55); aim('hand' + X, fw)
    kl = (head('f0a' + X) - head('f3a' + X)).normalized(); kl = (kl - fw * kl.dot(fw)).normalized(); turn('hand' + X, fw, math.atan2(fw.dot(kl.cross(want)), kl.dot(want)))
    return rim, out, ax, along
FR = {}
for s, X in ((1, 'L'), (-1, 'R')):
    rim, out, ax, along = solve(X, s); FR[X] = (rim, out, ax, along)
    # fingers: each phalanx is a chord of a circle round the rim
    for k in range(4):
        base = head(f'f{k}a{X}'); 
        for j, ph in enumerate('abc'):
            n = f'f{k}{ph}{X}'; h = head(n); ln = PB[n].length; c = rim + along * (h - rim).dot(along); r = h - c; R = RIM + (0.0115, 0.0100, 0.0088)[j]
            rad = max(r.length, R); # next joint: on radius R, distance ln from h
            u1 = r.normalized(); v1 = along.cross(u1) * s                                    # direction round the rim: out -> front (-ax) -> in
            if v1.dot(-ax) < 0 and j == 0: v1 = -v1
            cosb = max(-1, min(1, (rad * rad + R * R - ln * ln) / (2 * rad * R))); be = math.acos(cosb)
            aim(n, c + (u1 * math.cos(be) + v1 * math.sin(be)) * R - h)
    # thumb: over the driver's face of the rim, lying along it
    for n, q in (('tha', rim + along * 0.020 + ax * (RIM + 0.015) + out * 0.010), ('thb', rim + along * 0.046 + ax * (RIM + 0.0115) - out * 0.002), ('thc', rim + along * 0.072 + ax * (RIM + 0.0085) - out * 0.010)): aim(n + X, q - head(n + X))
for s, X in ((1, 'L'), (-1, 'R')):
    aim('th' + X, (s * 0.09, -1, 0.22)); aim('sh' + X, (s * 0.02, -0.80, -0.62)); aim('ft' + X, (0, -0.72, 0.42))
for b in PB: b.keyframe_insert('rotation_quaternion', frame=40); b.keyframe_insert('location', frame=40)
bpy.ops.object.mode_set(mode='OBJECT')
for X in 'LR': rig['rim' + X] = [c for v in FR[X] for c in v]
rig['hip'] = list(hipc)
for s, X in ((1, 'L'), (-1, 'R')):
    for n in ('up', 'lo', 'hand'): rig[n + X] = list(head(n + X))
sc.frame_set(40); sc.frame_end = 60
bpy.ops.wm.save_as_mainfile(filepath=OUT, compress=True)
