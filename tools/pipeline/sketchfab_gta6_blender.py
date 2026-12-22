#!/usr/bin/env python3
"""
Apache-2.0 — OpenGrid GTA 6-Style Headless Blender Car Processor (Blender 4.x / 5.x).

Converts any CC-BY / CC0 Sketchfab car (.glb / .gltf) into a clean, de-branded, GTA 6-style
reshaped, spinning-wheel, Garage-recolourable, OpenGrid-badged hero GLB ready for both
WebGPU (meshopt + WebP, ~55k-85k tris) and UE 5.8 import.

Key guarantees:
  - Gives the car its own shape: a measured reshape (car_identity.py, target in car_identity.json; docs/car_distinctness.md).
  - Strips OEM logos/emblems/plates/text safely WITHOUT deleting car body meshes whose names
    happen to contain a manufacturer word (e.g. `Lambo_Door`, `Ferrari_Body`).
  - Auto-orients to OpenGrid convention (Blender -Y forward = glTF +Z forward, +X left, Z >= 0).
  - Groups wheel/tyre/rim meshes cleanly into 4 corner objects (`wheel_FL`, `wheel_FR`, `wheel_RL`,
    `wheel_RR`) with each object's pivot centered on its true axle hub -> zero frozen/wobbling wheels.
  - Renames the primary exterior body paint material to `paint` (clearcoat metallic) for Garage color swaps.
  - Decimates ultra-dense meshes (e.g. 330k-face rims) cleanly to WebGPU budget while keeping bodywork crisp.
  - Separates stock spoilers into `wing`, stamps sculpted 3D OpenGrid brand crests (`badge_nose`,
    `badge_rear`), and detects exact exhaust nozzle coordinates for tailpipe flames.
"""
import argparse
import json
import math
import os
import re
import sys

import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from blender_prepare_car import (  # noqa: E402
    blender_to_gltf,
    gltf_to_blender,
    place_3d_brand_badges,
    detect_exhaust_nozzles_metadata,
)
import car_identity  # noqa: E402
import car_panels  # noqa: E402
import car_distinctness  # noqa: E402

# Safe de-brand patterns: ONLY strip badges/logos/plates/text/stickers/decals (NEVER full body panels!)
BADGE_STRIP_RE = re.compile(
    r"(^|[_\s.-])(logo|emblem|badge|badges|decal|decals|sticker|stickers|wordmark|script|lettering|"
    r"letters|text|plate|plates|license|licence|numberplate|regplate|brand_logo|crest|shield|"
    r"scuderia|cavallino|trident|bull_logo|star_logo|rings_logo)($|[_\s.-])",
    re.IGNORECASE,
)

# Studio / floor / shadow backdrop meshes to discard
DROP_ENV_RE = re.compile(
    r"(^|[_\s.-])(shadow|shadowplane|shadow_plane|ground|floor|stage|backdrop|studio|turntable|pedestal|plane_shadow|light_plane)($|[_\s.-])",
    re.IGNORECASE,
)

WHEEL_RE = re.compile(
    r"(wheel|tire|tyre|rim|alloy|spoke|hubcap|wheel_lip|tire_mat|tyre_mat|pneu|roue|ruota|cerchio|gomma|felge|reifen|jante|ssrformula|bbs|enkei|te37)",
    re.IGNORECASE,
)
CALIPER_RE = re.compile(r"(caliper|calipper|pinza|brembo|brake_cal|bremssattel)", re.IGNORECASE)
SPOILER_RE = re.compile(r"(^|[_\s.-])(wing|spoiler|rear_wing|ducktail|gt_wing|tail_wing|aileron|alettone)($|[_\s.-])", re.IGNORECASE)
HEADLIGHT_RE = re.compile(r"(headlight|head_light|headlamp|front_light|drl|faro|farol)", re.IGNORECASE)
TAILLIGHT_RE = re.compile(r"(taillight|tail_light|taillamp|rear_light|brake_light|stop_light|fanale)", re.IGNORECASE)
EXHAUST_RE = re.compile(r"(exhaust|tailpipe|muffler|exh_|scarico|auspuff)", re.IGNORECASE)
GLASS_RE = re.compile(r"(glass|window|windshield|windscreen|vetro|vitre|transparent|lens|cristal)", re.IGNORECASE)
DARK_TRIM_RE = re.compile(
    r"(black|dark|carbon|carbonio|plastic|plastica|rubber|tire|tyre|chrome|metal|alu|steel|iron|"
    r"interior|interno|interni|seat|leather|alcantara|cloth|fabric|carpet|dash|steering|engine|"
    r"motor|radiator|cool|intercooler|grille|grid|mesh|vent|disc|rotor|brake|caliper|exhaust|"
    r"pipe|wheel|rim|emis|light|lamp|led|glass|window|mirror|undercarriage|chassis|frame|floor|"
    r"screw|bolt|nut|wire|hose|misc|detail|trim|gloss_black|matte|satin)",
    re.IGNORECASE,
)


def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1 :] if "--" in argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--src", required=True)
    p.add_argument("--out-dir", required=True)
    p.add_argument("--id", required=True)
    p.add_argument("--brand", default="kronos")
    p.add_argument("--length-m", type=float, default=4.50)
    p.add_argument("--flip-180", action="store_true")
    p.add_argument("--rot-z-deg", type=float, default=0.0)
    p.add_argument("--paint-match", default="", help="Optional regex for primary exterior paint material")
    p.add_argument("--target-tris", type=int, default=72000)
    p.add_argument("--max-tex", type=int, default=1024)
    p.add_argument("--restyle-scale", type=float, default=1.0, help="0 = marks off but shape untouched (for measuring)")
    return p.parse_args(argv)


def mesh_objs():
    return [o for o in bpy.context.scene.objects if o.type == "MESH" and o.data and len(o.data.polygons) > 0]


def world_coords(o):
    """(N, 3) world positions of a mesh object's vertices (numpy: the per-vertex Python loop took minutes on dense cars)"""
    co = np.empty(len(o.data.vertices) * 3, np.float32)
    o.data.vertices.foreach_get("co", co)
    mw = np.array(o.matrix_world, np.float64)
    return co.reshape(-1, 3) @ mw[:3, :3].T + mw[:3, 3]


def world_bbox(objs):
    lo, hi = np.full(3, 1e9), np.full(3, -1e9)
    for o in objs:
        if len(o.data.vertices):
            p = world_coords(o)
            lo, hi = np.minimum(lo, p.min(0)), np.maximum(hi, p.max(0))
    return Vector(lo.tolist()), Vector(hi.tolist())


def obj_bbox(o):
    return world_bbox([o])


def bake_all_transforms():
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    for o in list(bpy.context.scene.objects):
        if o.type != "MESH":
            continue
        if o.modifiers:
            me = bpy.data.meshes.new_from_object(o.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
            o.modifiers.clear()
            o.data = me
        elif o.data and o.data.users > 1:
            o.data = o.data.copy()
        mw = o.matrix_world.copy()
        o.parent = None
        o.data.transform(mw)
        o.matrix_world = Matrix.Identity(4)
    for o in [o for o in bpy.data.objects if o.type != "MESH"]:
        bpy.data.objects.remove(o, do_unlink=True)
    for o in [o for o in bpy.data.objects if o.type == "MESH" and (not o.data or len(o.data.polygons) == 0)]:
        bpy.data.objects.remove(o, do_unlink=True)


def strip_env_and_badges():
    removed_env = 0
    removed_badge = 0
    objs = mesh_objs()
    if not objs:
        return
    all_mn, all_mx = world_bbox(objs)
    car_diag = max(1.0, (all_mx - all_mn).length)

    for o in list(objs):
        mn, mx = obj_bbox(o)
        sz = mx - mn
        mats = " ".join(m.name for m in o.data.materials if m)
        # Drop huge flat ground / shadow planes
        is_flat_big = (sz.z < car_diag * 0.015) and (max(sz.x, sz.y) > car_diag * 0.55) and (mn.z <= all_mn.z + car_diag * 0.04)
        if DROP_ENV_RE.search(o.name) or DROP_ENV_RE.search(mats) or is_flat_big:
            bpy.data.objects.remove(o, do_unlink=True)
            removed_env += 1
            continue
        # Safely strip logos/badges/plates/wordmarks (guard: never delete giant body panels > 45% of car length!)
        if (BADGE_STRIP_RE.search(o.name) or BADGE_STRIP_RE.search(mats)) and max(sz.x, sz.y, sz.z) < car_diag * 0.45:
            bpy.data.objects.remove(o, do_unlink=True)
            removed_badge += 1
            continue
        # Strip tiny garbled/non-ASCII sticker/decal overlays (e.g. fender skull/text packs)
        has_garbled = any(ord(ch) > 126 or ch == "\ufffd" for ch in o.name)
        if has_garbled and sz.length < car_diag * 0.10:
            bpy.data.objects.remove(o, do_unlink=True)
            removed_badge += 1
            continue
        # Strip flat emissive text/wordmark strips (e.g. hood/bumper lettering)
        if "white emis" in (o.name + " " + mats).lower() and max(sz.x, sz.y, sz.z) < car_diag * 0.14 and len(o.data.polygons) < 120:
            bpy.data.objects.remove(o, do_unlink=True)
            removed_badge += 1
    print(f"[clean] Dropped {removed_env} env/shadow planes, stripped {removed_badge} OEM badge/plate/decal objects")


def strip_centerline_emblems():
    """Remove tiny OEM nose/tail shields on the centerline right where our 3D crests sit."""
    objs = [o for o in mesh_objs() if not o.name.startswith(("wheel_", "badge_"))]
    if not objs:
        return
    mn, mx = world_bbox(objs)
    removed = 0
    for o in list(objs):
        om, ox = obj_bbox(o)
        sz = ox - om
        ctr = (om + ox) * 0.5
        if max(sz.x, sz.y, sz.z) > 0.14:
            continue
        near_nose = abs(ctr.x) < 0.05 and ctr.y < mn.y + 0.25 and ctr.z > mn.z + 0.25
        near_tail = abs(ctr.x) < 0.05 and ctr.y > mx.y - 0.25 and ctr.z > mn.z + 0.35
        if near_nose or near_tail:
            bpy.data.objects.remove(o, do_unlink=True)
            removed += 1
    if removed:
        print(f"[clean] Stripped {removed} centerline OEM nose/tail emblem mesh(es)")


def auto_orient_and_scale(target_len_m: float, extra_rot_z: float, flip_180: bool):
    objs = mesh_objs()
    mn, mx = world_bbox(objs)
    sz = mx - mn

    # 1. Align longest horizontal axis to Blender Y (glTF Z)
    rot_deg = extra_rot_z
    if sz.x > sz.y * 1.15 and abs(extra_rot_z) < 0.1:
        rot_deg += 90.0

    if abs(rot_deg) > 0.1:
        R = Matrix.Rotation(math.radians(rot_deg), 4, "Z")
        for o in objs:
            o.data.transform(R)

    # 2. Detect front vs rear (OpenGrid convention: front = Blender -Y, rear = Blender +Y)
    mn, mx = world_bbox(objs)
    mid_y = 0.5 * (mn.y + mx.y)
    # Score hints: exhaust & spoiler & taillight should be at +Y (rear); headlights at -Y (front)
    rear_score = 0.0
    for o in objs:
        om, ox = obj_bbox(o)
        cy = 0.5 * (om.y + ox.y)
        side = 1.0 if cy > mid_y else -1.0  # +1 if at +Y, -1 if at -Y
        tag = o.name + " " + " ".join(m.name for m in o.data.materials if m)
        if EXHAUST_RE.search(tag):
            rear_score += 2.5 * side
        if SPOILER_RE.search(tag):
            rear_score += 2.0 * side
        if TAILLIGHT_RE.search(tag):
            rear_score += 1.5 * side
        if HEADLIGHT_RE.search(tag):
            rear_score -= 1.5 * side

    need_flip = bool(flip_180) ^ (rear_score < -0.5)
    if need_flip:
        R180 = Matrix.Rotation(math.pi, 4, "Z")
        for o in objs:
            o.data.transform(R180)
        print(f"[orient] Rotated 180 deg so front faces -Y/glTF+Z (rear_score={rear_score:.1f})")

    # 3. Scale to target_len_m, center X & Y, place tyres cleanly on Z = 0
    mn, mx = world_bbox(objs)
    cur_len = max(1e-4, mx.y - mn.y)
    scale_f = target_len_m / cur_len if target_len_m > 0 else 1.0
    cx = 0.5 * (mn.x + mx.x)
    cy = 0.5 * (mn.y + mx.y)
    min_z = mn.z
    T = Matrix.Scale(scale_f, 4) @ Matrix.Translation(Vector((-cx, -cy, -min_z)))
    for o in objs:
        o.data.transform(T)
        o.data.update()
    mn2, mx2 = world_bbox(objs)
    print(f"[scale] Normalized size: X={mx2.x-mn2.x:.3f}m Y(len)={mx2.y-mn2.y:.3f}m Z(h)={mx2.z-mn2.z:.3f}m (scale={scale_f:.4f})")


def axle_turn(P):
    """How far a wheel is steered (radians): the axle is the direction its points are thinnest in."""
    C = P - P.mean(0)
    a = np.linalg.eigh(C.T @ C)[1][:, 0]
    s = math.atan2(a[1] * np.sign(a[0]), abs(a[0]))
    return s if math.radians(1.5) < abs(s) < math.radians(45) and abs(a[2]) < 0.3 else 0.0


def split_loose_objects(o, wanted, many=False, coords=None):
    """Split off the loose pieces of `o` whose bounds satisfy wanted(lo, hi); one object per group key it returns (None = stays).
    (bpy.ops.mesh.separate made thousands of objects out of a dense four-wheel mesh and never finished.)"""
    me = o.data
    face_piece, lo, hi = car_identity.pieces(o, world_coords(o) if coords is None else coords)
    keys = wanted(lo, hi) if many else [wanted(lo[i], hi[i]) for i in range(len(lo))]
    face_key = [keys[k] for k in face_piece]
    out = []
    for key in sorted({k for k in keys if k}):
        c = o.copy(); c.data = me.copy(); bpy.context.scene.collection.objects.link(c)
        car_identity.delete_faces(c, np.array([k != key for k in face_key])); c.name = f"{key}_split"; out.append(c)
    if out:
        car_identity.delete_faces(o, np.array([k is not None for k in face_key]))
    return out


def join_objects(objs, name):
    if not objs:
        return None
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    out = bpy.context.view_layer.objects.active
    out.name = name
    return out


def decimate_object(o, target_faces: int):
    cur = len(o.data.polygons)
    if cur <= target_faces or target_faces < 200:
        return
    # Sources export every face with its own vertices; collapsing those tears the surface into shards (valenza_integrale's rims,
    # kaze_kurogane_re's lamps and door panels). Join what is at the same place first.
    bm = bmesh.new(); bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=2e-5)
    bm.to_mesh(o.data); bm.free(); o.data.update()
    ratio = max(0.04, min(0.95, target_faces / float(len(o.data.polygons) or 1)))
    mod = o.modifiers.new(name="Decim", type="DECIMATE")
    mod.decimate_type = "COLLAPSE"
    mod.ratio = ratio
    mod.use_collapse_triangulate = True
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.modifier_apply(modifier=mod.name)


def group_four_spinning_wheels():
    """
    Find all wheel/tyre/rim meshes, group by 4 corners (`wheel_FL`, `wheel_FR`, `wheel_RL`, `wheel_RR`),
    decimate overly-dense rims cleanly, and set each wheel object's origin pivot to its exact axle center!
    """
    objs = mesh_objs()
    mn, mx = world_bbox(objs)
    half_x = 0.5 * (mx.x - mn.x)
    half_y = 0.5 * (mx.y - mn.y)

    # First identify explicit wheel candidates (excluding brake calipers & huge non-wheel parts)
    wheel_parts = []
    for o in list(objs):
        tag = o.name + " " + " ".join(m.name for m in o.data.materials if m)
        if CALIPER_RE.search(tag) or EXHAUST_RE.search(tag) or SPOILER_RE.search(tag):
            continue
        om, ox = obj_bbox(o)
        sz = ox - om
        # a tyre whose name says nothing ("Scene_-_Root"): round in side view, tyre-sized, standing at a corner
        tyre_like = (0.56 < sz.y < 0.80 and abs(sz.y - sz.z) < 0.02 and 0.12 < sz.x < 0.45 and om.z < 0.13
                     and abs(om.x + ox.x) > half_x * 0.84 and abs(om.y + ox.y) > half_y * 0.48)
        if not WHEEL_RE.search(tag) and not tyre_like:
            continue
        # Guard against exhaust tubes/body trim sharing a wheel_lip material
        if sz.x > half_x * 1.4 or sz.y > half_y * 1.3:
            # Might be a combined 4-wheel mesh! Split loose if it spans both left & right sides
            if om.x < -0.35 and ox.x > 0.35 and om.z < 0.25 and ox.z < 0.92:
                def corner(lo, hi):
                    c = (lo + hi) / 2
                    if abs(c[0]) > half_x * 0.42 and abs(c[1]) > half_y * 0.25 and c[2] < 0.55:
                        return ("F" if c[1] < 0 else "R") + ("L" if c[0] > 0 else "R")
                    return None
                wheel_parts += split_loose_objects(o, corner)
            continue
        c = 0.5 * (om + ox)
        # True wheel parts sit near the outer corners (|x| > 42% half-width, |y| > 24% half-length, z < 0.56 m)
        if abs(c.x) > half_x * 0.42 and abs(c.y) > half_y * 0.24 and c.z < 0.58 and sz.z < 0.90:
            wheel_parts.append(o)

    # Assign each wheel part to its corner:
    # OpenGrid glTF: +X = left, +Z = front -> Blender: +X = left, -Y = front!
    corners = {"wheel_FL": [], "wheel_FR": [], "wheel_RL": [], "wheel_RR": []}
    for o in wheel_parts:
        om, ox = obj_bbox(o)
        c = 0.5 * (om + ox)
        is_front = c.y < 0.0
        is_left = c.x > 0.0
        key = ("wheel_F" if is_front else "wheel_R") + ("L" if is_left else "R")
        corners[key].append(o)

    # Rims and discs whose names say nothing stayed in the body and never turned (valenza_fiamma, valenza_integrale, kronos_taurus,
    # valenza_corsa's rear). Shape tells: a round piece on the tyre's own axis turns with it, and so do the small pieces of the
    # same mesh inside the tyre (nuts, spokes). A caliper is not round about the axle, so it stays.
    for key, grp in list(corners.items()):
        round_ = [o for o in grp if (lambda d: min(d.y, d.x + d.y) > 0.5 * d.z)(obj_bbox(o)[1] - obj_bbox(o)[0])]
        if not round_:
            continue
        T = world_coords(max(round_, key=lambda o: (obj_bbox(o)[1] - obj_bbox(o)[0]).z)); turn = axle_turn(T)
        T = np.concatenate([T] + [world_coords(o) for o in round_])      # a tyre can come as thin slices: all of them give its width
        mid = (T.min(0) + T.max(0)) / 2; c, s = math.cos(turn), math.sin(turn)
        R = np.array([[c, s, 0], [-s, c, 0], [0, 0, 1]])      # straight ahead: the pieces are measured in the wheel's own frame
        T = (T - mid) @ R.T; half = np.abs(T).max(0); r = half[2]
        taken = {o for g in corners.values() for o in g}
        for o in mesh_objs():
            if o in taken or CALIPER_RE.search(o.name + " " + " ".join(m.name for m in o.data.materials if m)):
                continue
            om, ox = obj_bbox(o)
            if any(om[i] > mid[i] + half[2] or ox[i] < mid[i] - half[2] for i in range(3)):
                continue

            def on_axle(lo, hi):
                c = (lo + hi) / 2; z = hi - lo
                inside = (np.abs(c[:, 0]) < half[0] + 0.02) & (lo[:, 1:] > 0.01 - r).all(1) & (hi[:, 1:] < r - 0.01).all(1)
                axis = inside & (np.abs(c[:, 1:]) < 0.022).all(1) & (np.abs(z[:, 1] - z[:, 2]) < 0.03) & (z[:, 1] > 0.5 * r)
                pick = axis | (inside & (z.max(1) < 0.25 * r)) if axis.any() else axis
                return [key[6:] if k else None for k in pick]
            for q in split_loose_objects(o, on_axle, many=True, coords=(world_coords(o) - mid) @ R.T):
                corners[key].append(q); print(f"[wheels] {key[6:]}: {len(q.data.polygons)} faces of {o.name} turn with the tyre")

    wheel_hubs = {}
    for key, grp in corners.items():
        if not grp:
            print(f"[wheels] WARN: no wheel meshes found for {key}")
            continue
        # The tyre (biggest round part) says where the wheel is. A part that sticks out of it belongs to the body: left in the
        # group it moved the axle (kaze_ryujin's front wheels turned about a point 0.3 m ahead of the hub).
        box = {o: obj_bbox(o) for o in grp}
        round_ = [o for o in grp if abs((box[o][1] - box[o][0]).y - (box[o][1] - box[o][0]).z) < 0.03]
        if round_:
            a, b = box[max(round_, key=lambda o: (box[o][1] - box[o][0]).z)]
            out = [o for o in grp if any(box[o][0][i] < a[i] - 0.08 or box[o][1][i] > b[i] + 0.08 for i in (1, 2))]   # 8 cm: some tyres come in segments
            if out:
                print(f"[wheels] {key}: back to the body, not inside the tyre: {[o.name for o in out]}")
                grp = [o for o in grp if o not in out]
        w = join_objects(grp, key)
        # Decimate overly dense 100k-face rims down to crisp ~7,500 faces (tyre, rim and disc) per wheel!
        if len(w.data.polygons) > 8500:
            before = len(w.data.polygons)
            decimate_object(w, 7500)
            print(f"[wheels] Decimated {key}: {before} -> {len(w.data.polygons)} faces")
        # Some sources are posed with the front wheels turned: the game steers from straight ahead. The axle is the direction the
        # wheel is thinnest in.
        steer = axle_turn(world_coords(w))
        if steer:
            a, b = obj_bbox(w); mid = (a + b) / 2
            w.data.transform(Matrix.Translation(mid) @ Matrix.Rotation(-steer, 4, "Z") @ Matrix.Translation(-mid)); w.data.update()
            print(f"[wheels] {key}: straightened, was turned {math.degrees(steer):.1f} deg")
        # Pivot wheel cleanly at its exact geometric axle center so Three.js & UE 5.8 spin smoothly!
        wm, wx = obj_bbox(w)
        hub = 0.5 * (wm + wx)
        w.data.transform(Matrix.Translation(-hub))
        w.location = hub
        w.data.update()
        wheel_hubs[key] = [round(v, 3) for v in blender_to_gltf(hub)]
        print(f"[wheels] {key}: {len(w.data.polygons)} faces, pivot(glTF)={wheel_hubs[key]}, r={0.5*(wx.z-wm.z):.3f}m")
    return wheel_hubs


def setup_paint_material(paint_match: str):
    """Detect the primary exterior body paint material and rename it cleanly to `paint` for Garage color swaps."""
    mat_faces = {}
    body_objs = [o for o in mesh_objs() if not o.name.startswith(("wheel_", "badge_"))]
    for o in body_objs:
        for p in o.data.polygons:
            if p.material_index < len(o.data.materials):
                m = o.data.materials[p.material_index]
                if m:
                    mat_faces[m.name] = mat_faces.get(m.name, 0) + 1

    chosen = None
    if paint_match:
        rx = re.compile(paint_match, re.I)
        matches = [(m, f) for m, f in mat_faces.items() if rx.search(m)]
        if matches:
            chosen = max(matches, key=lambda x: x[1])[0]

    if not chosen:
        # Prefer explicit paint/carpaint/body material name
        for pat in [r"(car_?paint|body_?paint|ext_?paint|paint)", r"(carrozzeria|body_?color|red|blue|yellow|orange|green|white|silver|grey|metallic)"]:
            rx = re.compile(pat, re.I)
            matches = [(m, f) for m, f in mat_faces.items() if rx.search(m) and not DARK_TRIM_RE.search(m)]
            if matches:
                chosen = max(matches, key=lambda x: x[1])[0]
                break

    if not chosen:
        # Largest non-dark/non-glass/non-interior material
        cands = [(m, f) for m, f in mat_faces.items() if not DARK_TRIM_RE.search(m) and not GLASS_RE.search(m)]
        if cands:
            chosen = max(cands, key=lambda x: x[1])[0]

    if not chosen and mat_faces:
        chosen = max(mat_faces.items(), key=lambda x: x[1])[0]

    if chosen:
        # Merge any `.001` duplicate of the chosen paint material into `paint`
        base_prefix = re.sub(r"\.\d+$", "", chosen)
        target_mat = bpy.data.materials.get(chosen)
        if target_mat:
            # Ensure no name clash
            if "paint" in bpy.data.materials and bpy.data.materials["paint"] != target_mat:
                bpy.data.materials["paint"].name = "paint_orig"
            target_mat.name = "paint"
            target_mat.use_nodes = True
            bsdf = target_mat.node_tree.nodes.get("Principled BSDF")
            if bsdf:
                # Disconnect base color texture if it's a solid-color paint map so Garage tinting works 100% cleanly!
                bc = bsdf.inputs.get("Base Color")
                if bc and bc.is_linked and not re.search(r"livery|stripe", chosen, re.I):
                    for link in list(bc.links):
                        target_mat.node_tree.links.remove(link)
                bsdf.inputs["Metallic"].default_value = 0.72
                bsdf.inputs["Roughness"].default_value = 0.16
                if "Coat Weight" in bsdf.inputs:
                    bsdf.inputs["Coat Weight"].default_value = 1.0
                if "Coat Roughness" in bsdf.inputs:
                    bsdf.inputs["Coat Roughness"].default_value = 0.04
            # Also remap `<base_prefix>.001` etc. to the single unified `paint` material!
            for o in body_objs:
                for i, m in enumerate(o.data.materials):
                    if m and m != target_mat and re.sub(r"\.\d+$", "", m.name) == base_prefix:
                        o.data.materials[i] = target_mat
            print(f"[paint] Unified primary body material '{chosen}' -> 'paint' ({mat_faces.get(chosen, 0)} faces)")
            return "paint"
    return "paint"


def decimate_body_to_budget(target_total_tris: int):
    objs = mesh_objs()
    wheel_tris = sum(len(o.data.polygons) for o in objs if o.name.startswith("wheel_"))
    body_objs = [o for o in objs if not o.name.startswith(("wheel_", "badge_"))]
    body_tris = sum(len(o.data.polygons) for o in body_objs)
    budget = max(25000, target_total_tris - wheel_tris)
    if body_tris <= budget:
        print(f"[budget] Body already within budget ({body_tris} + {wheel_tris} wheel = {body_tris + wheel_tris} faces)")
        return

    # 1. Aggressively decimate interior/engine/undercarriage parts — NEVER touch `paint` exterior panels here!
    for o in body_objs:
        mats = " ".join(m.name for m in o.data.materials if m)
        is_paint = any(m and m.name == "paint" for m in o.data.materials)
        cur = len(o.data.polygons)
        if not is_paint and cur > 2500 and re.search(
            r"interior|interno|interni|alcantara|engine|motor|cool|chassis|cloth|seat|plastica|1blue|emiss|white_emis|turbo|bolt|pipe|intercool|airfilter|gear|tube|mesh",
            o.name + " " + mats,
            re.I,
        ):
            decimate_object(o, max(700, int(cur * 0.18)))

    # 2. If still over budget, decimate non-paint trim/carbon panels first while preserving `paint` shells 100% crisp!
    paint_objs = [o for o in body_objs if any(m and m.name == "paint" for m in o.data.materials)]
    non_paint_objs = [o for o in body_objs if o not in paint_objs]
    paint_tris = sum(len(o.data.polygons) for o in paint_objs)
    non_paint_tris = sum(len(o.data.polygons) for o in non_paint_objs)

    if paint_tris + non_paint_tris > budget and non_paint_tris > 0:
        non_paint_budget = max(12000, budget - paint_tris)
        scale = min(0.92, max(0.14, non_paint_budget / float(non_paint_tris)))
        for o in sorted(non_paint_objs, key=lambda x: -len(x.data.polygons)):
            cur = len(o.data.polygons)
            if cur < 500:
                continue
            decimate_object(o, max(350, int(cur * scale)))

    # 3. Only touch `paint` shells if paint alone exceeds 55,000 faces (never causes under-layer poke-through on normal cars)
    if paint_tris > 55000:
        pscale = 55000.0 / float(paint_tris)
        for o in sorted(paint_objs, key=lambda x: -len(x.data.polygons)):
            cur = len(o.data.polygons)
            if cur < 1200:
                continue
            decimate_object(o, max(800, int(cur * pscale)))

    final_body = sum(len(o.data.polygons) for o in body_objs)
    print(f"[budget] Decimated body {body_tris} -> {final_body} faces (paint preserved={sum(len(o.data.polygons) for o in paint_objs)}, total with wheels={final_body + wheel_tris})")


def downscale_packed_images(max_dim: int):
    scaled = 0
    for img in bpy.data.images:
        w, h = img.size[0], img.size[1]
        if max(w, h) > max_dim and w > 0 and h > 0:
            s = max_dim / float(max(w, h))
            img.scale(max(16, int(round(w * s))), max(16, int(round(h * s))))
            try:
                img.pack()
            except Exception:
                pass
            scaled += 1
    if scaled:
        print(f"[tex] Downscaled {scaled} textures to <= {max_dim}px")


def separate_stock_spoilers():
    idx = 0
    for o in mesh_objs():
        if o.name.startswith(("wheel_", "badge_", "wing")):
            continue
        if SPOILER_RE.search(o.name):
            o.name = "wing" if idx == 0 else f"wing_{idx}"
            idx += 1


OEM_NAME_RE = re.compile(
    r"(lambo|lamborghini|gallardo|huracan|aventador|centenario|sesto|sto|trofeo|"
    r"ferrari|scuderia|laferrari|pista|daytona|sf90|f12|812|"
    r"porsche|carrera|weissach|mclaren|koenigsegg|jesko|agera|"
    r"nissan|skyline|mazda|toyota|supra|honda|acura|nsx|lancia|delta|dodge|challenger|srt|hellcat|demon|chevrolet|brembo)",
    re.IGNORECASE,
)


def sanitize_names_and_collect_lights():
    front_lights = []
    rear_lights = []
    p_idx = 0
    for o in mesh_objs():
        if o.name in ("wheel_FL", "wheel_FR", "wheel_RL", "wheel_RR", "badge_nose", "badge_rear", "wing") or o.name.startswith("wing_"):
            continue
        if HEADLIGHT_RE.search(o.name):
            new_n = f"light_front_{len(front_lights)}"
            o.name = new_n
            front_lights.append(new_n)
            continue
        if TAILLIGHT_RE.search(o.name):
            new_n = f"light_rear_{len(rear_lights)}"
            o.name = new_n
            rear_lights.append(new_n)
            continue
        # Sanitize any OEM-branded or non-ASCII / garbled names
        if OEM_NAME_RE.search(o.name) or any(ord(ch) > 126 or ord(ch) < 32 for ch in o.name):
            p_idx += 1
            o.name = f"body_part_{p_idx:03d}"
        if o.data:
            o.data.name = o.name

    m_idx = 0
    for m in bpy.data.materials:
        if m.name == "paint" or m.name.startswith("badge_"):
            continue
        if OEM_NAME_RE.search(m.name) or any(ord(ch) > 126 or ord(ch) < 32 for ch in m.name):
            m_idx += 1
            m.name = f"trim_mat_{m_idx:03d}"
    return front_lights, rear_lights


def normalize_exhaust_nozzles(raw_nozzles, mn_g, mx_g):
    """Keep rear-facing exhaust tips and enforce left/right symmetry when pipes are paired."""
    rear_z = mn_g.z
    near_rear = [n for n in raw_nozzles if n["z"] <= rear_z + 0.65 and 0.12 <= n["y"] <= 0.95]
    if not near_rear:
        return [
            {"x": -0.28, "y": round(0.28 + 0.14 * (mx_g.y - mn_g.y), 3), "z": round(rear_z + 0.06, 3), "r": 0.055},
            {"x": 0.28, "y": round(0.28 + 0.14 * (mx_g.y - mn_g.y), 3), "z": round(rear_z + 0.06, 3), "r": 0.055},
        ]
    # Sort rearmost first
    near_rear.sort(key=lambda n: n["z"])
    picked = []
    for n in near_rear:
        if any(abs(n["x"] - p["x"]) < 0.08 and abs(n["y"] - p["y"]) < 0.08 for p in picked):
            continue
        picked.append(n)
        if len(picked) >= 4:
            break
    # If all picked nozzles are on one side (asymmetric multi-pipe mesh naming), mirror the primary pair!
    xs = [p["x"] for p in picked]
    if all(x < -0.08 for x in xs) or all(x > 0.08 for x in xs):
        base = picked[:2]
        sym = []
        for p in base:
            sym.append(p)
            sym.append({"x": round(-p["x"], 3), "y": p["y"], "z": p["z"], "r": p["r"]})
        picked = sym[:4]
    return picked


def join_static_body_meshes():
    """Collapse hundreds/thousands of static sub-meshes into a single multi-material `body` mesh for WebGPU FPS."""
    keep_prefix = ("wheel_", "badge_", "wing", "light_front_", "light_rear_")
    static_objs = [o for o in mesh_objs() if not o.name.startswith(keep_prefix)]
    if len(static_objs) > 1:
        n_before = len(static_objs)
        merged = join_objects(static_objs, "body")
        if merged and merged.data:
            merged.data.name = "body"
        print(f"[opt] Collapsed {n_before} static sub-meshes into 1 draw-call-optimized 'body' mesh")


def main():
    args = parse_args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    ext = os.path.splitext(args.src)[1].lower()
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=args.src)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=args.src)
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=args.src)
    else:
        raise ValueError(f"Unsupported format: {ext}")

    bake_all_transforms()
    strip_env_and_badges()
    auto_orient_and_scale(args.length_m, args.rot_z_deg, args.flip_180)
    identity = car_identity.config(args.id)
    car_identity.set_on_ground(identity, mesh_objs)
    strip_centerline_emblems()
    wheel_hubs = group_four_spinning_wheels()
    bpy.context.view_layer.update()   # the last wheel's matrix is stale until this: its hub read as x = 0
    hubs = {}
    for w in ("wheel_FL", "wheel_FR", "wheel_RL", "wheel_RR"):
        lo, hi = obj_bbox(bpy.data.objects[w])
        hubs[w] = (np.array((lo + hi) / 2), (hi.z - lo.z) / 2, (hi.x - lo.x) / 2)
    original = car_distinctness.triangles(mesh_objs())
    paint_mat = setup_paint_material(args.paint_match)
    car_identity.demark(identity, hubs, mesh_objs, world_coords)
    gain = shape_pct = 0.0
    if args.restyle_scale > 0:
        gain, shape_pct = car_identity.reshape(identity, hubs, mesh_objs, world_coords, original)
    del original
    moved = {}
    for name, pts in identity.get("points", {}).items():      # driver seat, engine bay: they go where the cabin goes
        q = np.array([gltf_to_blender(*p) for p in pts], float)
        if args.restyle_scale > 0:
            q = car_identity.move_points(q, gain)
        moved[name] = [[round(v, 3) for v in blender_to_gltf(Vector(p))] for p in q]
    wheel_hubs = {w: [round(v, 3) for v in blender_to_gltf(bpy.data.objects[w].location)] for w in hubs}
    decimate_body_to_budget(args.target_tris)
    downscale_packed_images(args.max_tex)
    separate_stock_spoilers()
    # Detect exhausts before sanitizing OEM mesh names
    raw_nozzles = detect_exhaust_nozzles_metadata()
    front_lights, rear_lights = sanitize_names_and_collect_lights()
    join_static_body_meshes()
    car_panels.split(hubs)          # doors, hood, boot, bumpers the source modelled as own surfaces: named nodes
    place_3d_brand_badges(args.brand)

    os.makedirs(args.out_dir, exist_ok=True)
    raw_glb = os.path.join(args.out_dir, f"{args.id}_raw.glb")
    bpy.ops.export_scene.gltf(
        filepath=raw_glb,
        export_format="GLB",
        export_yup=True,
        export_apply=False,
        export_texcoords=True,
        export_normals=True,
        export_tangents=False,
        export_materials="EXPORT",
        export_image_format="AUTO",
    )
    print(f"[export] Wrote {raw_glb} ({os.path.getsize(raw_glb) / 1024:.1f} KB)")

    objs = mesh_objs()
    mn_b, mx_b = world_bbox(objs)
    mn_g = Vector((mn_b.x, mn_b.z, -mx_b.y))
    mx_g = Vector((mx_b.x, mx_b.z, -mn_b.y))
    total_tris = sum(sum(max(1, len(p.vertices) - 2) for p in o.data.polygons) for o in objs)
    nozzles = normalize_exhaust_nozzles(raw_nozzles, mn_g, mx_g)
    all_names = [o.name for o in bpy.context.scene.objects]

    meta = {
        "id": args.id,
        "brand": args.brand,
        "paint_material": paint_mat,
        "bounds_gltf": {
            "min": [round(mn_g.x, 3), round(mn_g.y, 3), round(mn_g.z, 3)],
            "max": [round(mx_g.x, 3), round(mx_g.y, 3), round(mx_g.z, 3)],
        },
        "wheel_hubs_gltf": wheel_hubs,
        "points_gltf": moved,
        "reshape_gain": round(gain, 3),
        "outline_difference_pct": round(shape_pct, 1),
        "tris": total_tris,
        "has_stock_wing": any(o.name == "wing" or o.name.startswith("wing_") for o in bpy.context.scene.objects),
        "has_badges": bool(bpy.data.objects.get("badge_nose")),
        "exhaust_nozzles": nozzles,
        "front_lights": front_lights,
        "rear_lights": rear_lights,
        "node_names": all_names,
    }
    meta_path = os.path.join(args.out_dir, f"{args.id}_meta.json")
    with open(meta_path, "w") as f:
        json.dump(meta, f, indent=2)
    print(f"[meta] Wrote {meta_path} (tris={total_tris}, wheels={len(wheel_hubs)}, nozzles={len(meta['exhaust_nozzles'])})")


if __name__ == "__main__":
    main()
