"""Puts an exported car together from its files alone, with the sums UOpenGridCabinComponent does in Unreal, and renders it.
A mistake in an axis, a pivot or a scale shows here before anybody opens Unreal.

blender -b --factory-startup -P tools/ue5/preview_car_export.py -- <car> <out.png> [cabin=gt] [view=eye|door|front|back] [steer=0.3]
        [wheel=sw-gt] [seat=seat-sport] [parts=front-gt,hood-vented] [size=800x450] [body=0]

All positions are worked out in Unreal's axes (cm; X forward, Y right, Z up) and mirrored to Blender's at the very end.
"""
import bpy, json, math, os, sys
from mathutils import Matrix, Quaternion, Vector
ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")); IMP = os.path.join(ROOT, "ue5", "Import")
a = sys.argv[sys.argv.index("--") + 1:]; car, out = a[0], os.path.abspath(a[1]); o = dict(x.split("=", 1) for x in a[2:])
DIR, SH = os.path.join(IMP, car), os.path.join(IMP, "_shared"); man = json.load(open(os.path.join(DIR, "manifest.json"))); cab = json.load(open(os.path.join(DIR, "cabin.json"))); lib = json.load(open(os.path.join(SH, "cabin", "library.json")))
style, steer = o.get("cabin", "stock"), float(o.get("steer", 0)); parts = [p for p in o.get("parts", "").split(",") if p]
bpy.ops.wm.read_factory_settings(use_empty=True)
MIRROR = Matrix.Diagonal((1, -1, 1, 1))
def xf(p=(0, 0, 0), q=(0, 0, 0, 1), s=1.0):
    sc = Matrix.Diagonal((*(s if hasattr(s, "__len__") else (s, s, s)), 1)); return Matrix.Translation(Vector(p)) @ Quaternion((q[3], q[0], q[1], q[2])).to_matrix().to_4x4() @ sc
pose = lambda d: xf(d["p"], d["q"], d["s"])
def blender(m):       # Unreal's cm to Blender's m
    b = MIRROR @ m @ MIRROR; b.translation = b.translation * 0.01; return b
def turn(axis, rad): return Quaternion(axis, rad).to_matrix().to_4x4()
X, Y, Z = Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))
# ---- materials --------------------------------------------------------------------------------------------------------
def lin(h): c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]; return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
def img(path, data=False): i = bpy.data.images.load(path, check_existing=True); i.colorspace_settings.name = "Non-Color" if data else "sRGB"; return i
SLOT = {"cabin_soft": ("seatMat", "seatColor"), "cabin_top": (None, "seatColor"), "cabin_soft2": ("insertMat", "insertColor"), "cabin_grip": ("wrap", "wrapColor"), "cabin_trim": ("trim", "trimColor"), "cabin_carpet": ("carpet", "carpet"), "cabin_lining": ("headliner", "lining")}
def pattern(nt, b, pid, tint, uv="UVMap", base=None):
    p = lib["patterns"][pid]; L, N = nt.links, nt.nodes; u = N.new("ShaderNodeUVMap"); u.uv_map = uv; fl = N.new("ShaderNodeMapping"); fl.inputs["Scale"].default_value = (1 / p["size"], 1 / p["size"], 1); L.new(u.outputs[0], fl.inputs[0])
    t = N.new("ShaderNodeTexImage"); t.image = img(os.path.join(SH, "cabin", f"pattern_{pid}.png")); n = N.new("ShaderNodeTexImage"); n.image = img(os.path.join(SH, "cabin", f"pattern_{pid}_normal.png"), True); L.new(fl.outputs[0], t.inputs[0]); L.new(fl.outputs[0], n.inputs[0])
    m = N.new("ShaderNodeMix"); m.data_type = "RGBA"; m.blend_type = "MULTIPLY"; m.inputs[0].default_value = 1; L.new(t.outputs[0], m.inputs[6]); m.inputs[7].default_value = (*tint, 1)
    if base: L.new(base, m.inputs[7])
    L.new(m.outputs[2], b.inputs["Base Color"]); k = N.new("ShaderNodeNormalMap"); k.uv_map = uv; k.inputs[0].default_value = 0.8; L.new(n.outputs[0], k.inputs[1]); L.new(k.outputs[0], b.inputs["Normal"]); b.inputs["Roughness"].default_value = p["rough"]; b.inputs["Metallic"].default_value = p["metal"]; b.inputs["Coat Weight"].default_value = min(1, p["coat"])
def dress(m):
    nm = m.name.split(".")[0]; base = nm.split("__")[0]
    if m.get("done"): return
    m["done"] = 1; m.use_nodes = True; nt = m.node_tree; b = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None); d = lib["defaults"]
    if base in SLOT:
        k, c = SLOT[base]; pattern(nt, b, k if k in ("carpet", "headliner") else d[k] if k else "leather", lin(d[c]))
    elif base == "cabin_multi":
        L, N = nt.links, nt.nodes; g = []
        for i in (1, 2, 3): u = N.new("ShaderNodeUVMap"); u.uv_map = f"UVMap.00{i}"; s = N.new("ShaderNodeSeparateXYZ"); L.new(u.outputs[0], s.inputs[0]); g.append(s)
        inv = lambda sock: (lambda q: (setattr(q, "operation", "SUBTRACT"), q.inputs[0].__setattr__("default_value", 1), L.new(sock, q.inputs[1]), q.outputs[0])[-1])(N.new("ShaderNodeMath"))     # Blender's importer turns v over
        c = N.new("ShaderNodeCombineColor"); L.new(g[1].outputs[0], c.inputs[0]); L.new(inv(g[1].outputs[1]), c.inputs[1]); L.new(g[2].outputs[0], c.inputs[2]); L.new(c.outputs[0], b.inputs["Base Color"]); L.new(g[0].outputs[0], b.inputs["Metallic"]); L.new(inv(g[0].outputs[1]), b.inputs["Roughness"])
    elif base.startswith("gauge_") and base != "gauge_needle":
        f = os.path.join(SH, "cabin", base[6:] + ".png") if "pod" in base else os.path.join(DIR, "cabin", f"dial_{'gg-race' if base.endswith('wheel') else o.get('dial', cab['factory']['gauges'])}.png"); t = nt.nodes.new("ShaderNodeTexImage"); t.image = img(f); nt.links.new(t.outputs[0], b.inputs["Emission Color"]); b.inputs["Emission Strength"].default_value = 1; b.inputs["Base Color"].default_value = (0, 0, 0, 1)
    elif base == "gauge_needle": b.inputs["Emission Color"].default_value = (1, .05, .02, 1); b.inputs["Emission Strength"].default_value = 2
    elif base == "cabin_mirror": b.inputs["Metallic"].default_value = 1; b.inputs["Roughness"].default_value = 0.02
    elif base == "cabin_shell": b.inputs["Base Color"].default_value = (.008, .008, .009, 1)
    elif base.startswith("driver_"): b.inputs["Base Color"].default_value = (*lin({"driver_suit": "#1b2a4a", "driver_gloves": "#22242a", "driver_helmet": "#d8dade", "driver_visor": "#101216"}.get(base, "#15161a")), 1); b.inputs["Roughness"].default_value = .15 if base in ("driver_helmet", "driver_visor") else .85
    elif cab["looks"] and nm in {"".join(c if c.isalnum() or c == "_" else "_" for c in k): 0 for k in cab["looks"]}:
        l = next(v for k, v in cab["looks"].items() if "".join(c if c.isalnum() or c == "_" else "_" for c in k) == nm)["is"]; kind = {"leather": "leather", "suede": "suede", "cloth": "cloth", "carpet": "carpet", "plastic": "leather", "carbon": "carbon"}.get(l)
        if kind and any(len(x.data.uv_layers) > 1 for x in bpy.data.objects if x.type == "MESH" and m.name in x.data.materials):
            s = b.inputs["Base Color"]; c = tuple(max(.03, v) for v in s.default_value[:3]); ln = s.links[0].from_socket if s.links else None; pattern(nt, b, kind, c, "UVMap.001", ln)
hidden = set()
CAT = {"front": "front", "rear": "rear", "hood": "hood", "boot": "trunk", "roof": "roof", "door": "door", "tip": "exhaust", "splitter": "splitter", "skirt": "skirt"}
for p in parts: hidden.add(CAT.get(p.split("-")[0], ""))
def add(path, m, name=None):
    if not os.path.exists(path): raise SystemExit(f"missing {path}")
    before = set(bpy.data.objects); bpy.ops.import_scene.gltf(filepath=path); new = [x for x in bpy.data.objects if x not in before]
    for x in new:
        if x.type == "MESH":
            for i, k in enumerate(x.data.materials):
                if not k: continue
                panel = k.name.split(".")[0].split("__")[1] if "__" in k.name else ""
                if panel and (panel in hidden or panel[:4] in hidden or (panel == "liner" and cab["styles"][style]["built"])): x.data.materials[i] = GONE; continue
                same = bpy.data.materials.get(k.name.split(".")[0])
                if same and same is not k: x.data.materials[i] = same; k = same
                dress(k)
        if x.parent is None: x.matrix_world = blender(m) @ x.matrix_world
    return new
GONE = bpy.data.materials.new("gone")
def sweep():        # faces that wear it are taken away (Unreal hides the slot)
    import bmesh
    for x in bpy.data.objects:
        if x.type != "MESH" or GONE.name not in x.data.materials: continue
        ix = {i for i, m in enumerate(x.data.materials) if m == GONE}; bm = bmesh.new(); bm.from_mesh(x.data); bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index in ix], context="FACES"); bm.to_mesh(x.data); bm.free()
I = Matrix.Identity(4); C, SC = (lambda f: os.path.join(DIR, "cabin", f + ".glb")), (lambda f: os.path.join(SH, "cabin", f + ".glb"))
eye = Vector(cab["eye"]); view = o.get("view", "eye")
# ---- car --------------------------------------------------------------------------------------------------------------
if o.get("body", "1") == "1":
    add(os.path.join(DIR, "body.glb"), I)
    for i, w in enumerate(("FL", "FR", "RL", "RR")):
        h = Vector(man["sockets_ue_cm"][f"SOCKET_Wheel_{w}"]); st = turn(Z, -steer * 0.35) if i < 2 else I
        rim, tyre = o.get("rim"), next((p for p in parts if p.startswith("tyre")), None); drop = (man["wheel_slots"]["rim"] if rim else []) + (man["wheel_slots"]["tyre"] if tyre else [])
        for x in add(os.path.join(DIR, f"wheel_{w}.glb"), Matrix.Translation(h) @ st):
            if x.type == "MESH":
                for j, k in enumerate(x.data.materials):
                    if k and k.name.split(".")[0] in drop: x.data.materials[j] = GONE
        side = I if w[1] == "L" else turn(Z, math.pi)
        if rim: r = man["rims"][i]; add(os.path.join(SH, "rims", rim + ".glb"), Matrix.Translation(h) @ st @ Matrix.Translation((0, r["offset_cm"], 0)) @ side @ Matrix.Diagonal((*r["scale"], 1)))
        if tyre: add(os.path.join(DIR, "parts", f"{tyre}_{w[0]}.glb"), Matrix.Translation(h) @ st @ side)
        c = os.path.join(DIR, f"caliper_{w}.glb")
        if os.path.exists(c): add(c, Matrix.Translation(Vector(man["sockets_ue_cm"][f"SOCKET_Caliper_{w}"])))
    for p in parts:
        if p.startswith("tyre"): continue
        for n in ([f"{p}_L", f"{p}_R"] if p.startswith("door") else [p]): add(os.path.join(DIR, "parts", n + ".glb"), Matrix.Translation(Vector(man["sockets_ue_cm"]["SOCKET_Wing"])) if p in man["parts"].get("wing", []) else I)
    if os.path.exists(os.path.join(DIR, "stock_wing.glb")) and not any(p in man["parts"].get("wing", []) for p in parts): add(os.path.join(DIR, "stock_wing.glb"), Matrix.Translation(Vector(man["sockets_ue_cm"]["SOCKET_Wing"])))
# ---- cabin ------------------------------------------------------------------------------------------------------------
st = cab["styles"][style]; built = st["built"]; src = style
if built:
    for f in ("dash", "card_L", "card_R"): add(C(f"{src}_{f}"), I)
elif os.path.exists(C("stock_dash")): add(C("stock_dash"), I)
seat = o.get("seat", "seat-sport" if built else "stock")
if seat == "stock":
    if os.path.exists(C("stock_seats")): add(C("stock_seats"), I)
else:
    for h in cab["hips"]: add(SC(seat), Matrix.Translation(Vector(h)))
if o.get("belt"): [add(SC("harness_" + o["belt"]), Matrix.Translation(Vector(h))) for h in cab["hips"]]
if o.get("cage"): add(C("cage_" + o["cage"]), I)
col = pose(cab["column"]); wid = o.get("wheel", cab["factory"]["wheel"]); ang = steer * 540 * math.pi / 360; spin = col @ turn(X, -ang); add(SC(wid), spin)
dial = o.get("dial", cab["factory"]["gauges"]); g = cab["gauges"][dial]; cl = pose(st["cluster"]); add(C("cluster_frame"), cl); W, H = cab["cluster_cm"]
for d in g["dials"]:
    if d.get("needle"): t = 0.45; r = d["r"] * H; add(SC("needle"), cl @ Matrix.Translation((0.3, -(d["x"] - .5) * W, (.5 - d["y"]) * H)) @ turn(X, -math.radians(d["a0"] + (d["a1"] - d["a0"]) * t)) @ Matrix.Diagonal((r / 100, r / 100, r / 100, 1)))
sh = o.get("shifter", "manual"); s = lib["shifters"][sh]; base = pose(st["shifter"]); add(SC("shifter_" + sh), base); add(SC(f"stick_{sh}_{o.get('knob', 'ball')}"), base @ Matrix.Translation(Vector(s["stick"]))); add(SC(s["brake_mesh"]), base @ Matrix.Translation(Vector(s["brake"])))
pk = o.get("pedals", "alu") + "_3"; pb = pose(st["pedals"]); [add(SC(f"pedal_{pk}_{n}"), pb @ Matrix.Translation(Vector(v))) for n, v in lib["pedals"][pk].items()]
add(SC("mirror_wide"), pose(st["mirror"]))
if o.get("extras"): add(SC("hanger_dice"), pose(st["hanger"])); add(SC("toy_duck"), pose(st["toy"])); [add(SC("pod_" + k), pose(p)) for k, p in zip(("boost", "oil", "water"), st["pods"])]
if os.path.exists(C("side_mirrors")): add(C("side_mirrors"), I)
if view == "eye" and os.path.exists(C("lining")) and o.get("body", "1") == "1": add(C("lining"), I)
# ---- driver: the arms bend from the shoulders to the hands on the rim ---------------------------------------------------
if o.get("driver", "1") == "1":
    D = cab["driver"]; root, body = pose(D["root"]), pose(D["body"]); T = root @ body; DR = lambda f: os.path.join(SH, "driver", f + ".glb")
    for f in ("legs", "boots"): add(DR(f), root)
    if view != "eye": add(DR("trunk"), T); add(DR("neck"), T); add(DR("head"), T @ pose(D["head"]))
    else: add(DR("trunk"), T)
    grips, fixed, wr = lib["wheels"][wid]["grips"], lib["wheels"][wid]["fixed_hands"], lib["wheels"][wid]["r"]; inv = root.inverted(); hands = []
    for i, l in enumerate(D["limbs"]):
        gp = Vector(grips[i]); left, up = -gp.y, gp.z; a0 = math.atan2(up, left); k = a0 + max(-1.95, min(1.95, ang)); r = math.hypot(left, up) if fixed or abs(ang) < 1.95 else wr - 1.6
        at = inv @ (col @ Vector((gp.x, -math.cos(k) * r, math.sin(k) * r))); q3 = (inv @ col).to_quaternion(); outw = (q3 @ Vector((0, -math.cos(k), math.sin(k)))).normalized(); s = 1 if i else -1; along = (q3 @ Vector((0, math.sin(k) * s, math.cos(k) * s))).normalized()
        x3 = outw * l["side"]; z3 = -x3.cross(along)
        if z3.x < 0: along = -along; z3 = -x3.cross(along)
        R = Matrix((z3, -x3, along)).transposed().to_4x4(); hand = Matrix.Translation(at) @ R; hands.append(hand); add(DR("hand_L" if l["side"] > 0 else "hand_R"), root @ hand)
    new = add(DR("arms"), root); arm = next(x for x in new if x.type == "ARMATURE"); bpy.context.view_layer.update(); rest0 = {}
    A = arm.matrix_world.copy(); toD = blender(root).inverted() @ A          # armature space -> the driver's, both in Blender's axes
    for b in arm.data.bones: rest0[b.name] = MIRROR @ (toD @ b.matrix_local) @ MIRROR; rest0[b.name].translation *= 100   # the driver's space, Unreal's axes
    def fr(d, bend, k=1):
        y = d.normalized(); x = y.cross(bend) * k; x = x.normalized() if x.length > 1e-6 else y.orthogonal().normalized(); return Matrix((x, y, x.cross(y))).transposed().to_quaternion()
    want = {}
    rb = next(n for n in rest0 if n.startswith("arm_root")); want[rb] = body @ rest0[rb]
    for l, hand in zip(D["limbs"], hands):
        S, E, Wr = Vector(l["S"]), Vector(l["E"]), Vector(l["W"]); s1 = body @ S; w1 = hand @ Vector(l["off"]); a0, b0 = (E - S).length, (Wr - E).length; d = w1 - s1; dist = max(22, d.length); k = max(1, dist / ((a0 + b0) * .995)); a1, b1 = a0 * k, b0 * k; d.normalize()
        c = max(-1, min(1, (a1 * a1 + dist * dist - b1 * b1) / (2 * a1 * dist))); pole = Vector((-0.10, -l["side"] * 0.62, -1)); pole = (pole - d * pole.dot(d)).normalized(); e1 = s1 + d * (a1 * c) + pole * (a1 * math.sqrt(1 - c * c)); u, v = e1 - s1, w1 - e1
        q1 = fr(u, v) @ fr(E - S, Wr - E).inverted(); q2 = fr(v, -u, -1) @ fr(Wr - E, -(E - S), -1).inverted(); X_ = "L" if l["side"] > 0 else "R"
        for nm, q, p in (("arm_up" + X_, q1, s1), ("arm_lo" + X_, q2, e1)):
            m = (q @ rest0[nm].to_quaternion()).to_matrix().to_4x4() @ Matrix.Diagonal((*(rest0[nm].to_scale() * k), 1)); m.translation = p; want[nm] = m
    for nm in [rb, "arm_upL", "arm_upR", "arm_loL", "arm_loR"]:
        m = want[nm].copy(); m.translation *= .01; arm.pose.bones[nm].matrix = toD.inverted() @ (MIRROR @ m @ MIRROR); bpy.context.view_layer.update()
sweep()
# ---- picture ----------------------------------------------------------------------------------------------------------
sc = bpy.context.scene; cam = bpy.data.objects.new("c", bpy.data.cameras.new("c")); sc.collection.objects.link(cam); sc.camera = cam; cam.data.clip_start = 0.02
at, look, fov = {"eye": (eye + Vector((-6, 0, 2)), Vector(cab["column"]["p"]) + Vector((40, (-cab["column"]["p"][1]) * .55, 4)), 80), "door": (Vector((eye.x + 25, math.copysign(190, eye.y), eye.z + 25)), Vector((eye.x + 12, 0, eye.z - 25)), 50), "front": (Vector((560, -330, 150)), Vector((0, 0, 55)), 38), "back": (Vector((-560, 330, 170)), Vector((0, 0, 55)), 38)}[view]
b3 = lambda v: Vector((v.x, -v.y, v.z)) * .01; cam.location = b3(at); cam.rotation_euler = (b3(look) - b3(at)).to_track_quat("-Z", "Y").to_euler(); cam.data.angle = math.radians(fov)
w = bpy.data.worlds.new("w"); sc.world = w; w.use_nodes = True; w.node_tree.nodes["Background"].inputs[0].default_value = (.62, .70, .82, 1); w.node_tree.nodes["Background"].inputs[1].default_value = 1.0
L = bpy.data.objects.new("s", bpy.data.lights.new("s", "SUN")); L.data.energy = 3; L.data.angle = .03; L.rotation_euler = (.7, .35, .6); sc.collection.objects.link(L)
bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 0, min(man["hubs_m"]["wheel_FL"][1], .4) - .34)); g_ = bpy.data.materials.new("ground"); g_.use_nodes = True; g_.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (.09, .09, .1, 1); bpy.context.object.data.materials.append(g_)
sc.render.engine = "CYCLES"; sc.cycles.samples = int(o.get("samples", 12)); sc.cycles.use_denoising = True; sc.cycles.max_bounces = 5; sc.cycles.transparent_max_bounces = 12; sc.render.resolution_x, sc.render.resolution_y = map(int, o.get("size", "800x450").split("x")); sc.view_settings.view_transform = "AgX"; sc.view_settings.exposure = float(o.get("ev", 0.3)); sc.render.filepath = out; bpy.ops.render.render(write_still=True); print("[preview]", out)
