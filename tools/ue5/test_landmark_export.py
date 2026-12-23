#!/usr/bin/env python3
"""Checks what export_facades_for_ue.mjs (roofs, rooms behind windows), export_landmarks_for_ue.mjs, build_facade_textures.py and ue5_import_landmarks.py
produce, without Unreal.

    python3 tools/ue5/test_landmark_export.py [--picture folder]        (folder: also saves windows drawn by the Unreal shader code)

The HLSL of the window rooms is compiled as C++ with a few stand-in types and compared with the browser's formulas; the Unreal calls run against a stand-in
`unreal` module, which finds slips in the Python but not a wrong property name: only the editor can."""
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import types
from unittest import mock

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ue5_import_landmarks as L

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
IMPORT = os.path.join(ROOT, "ue5", "Import", "Cities")
SPOTS = {"paris": (330.0, 215.0), "london": (0.0, 0.0), "nyc": (0.0, 0.0), "tokyo": (0.0, 0.0)}
Image.MAX_IMAGE_PIXELS = None


def check(cond, msg):
    print(f"  [{'PASS' if cond else 'FAIL'}] {msg}", file=sys.stdout if cond else sys.stderr)
    if not cond:
        sys.exit(1)


def node(*args):
    what = "roomOf" if args[0].startswith("--") else f"{os.path.basename(args[0])} {args[1] if not args[1].startswith('--') else ''}"
    run = subprocess.run(["node", "--no-warnings", *args], capture_output=True, text=True, cwd=ROOT)
    check(run.returncode == 0, f"{what} runs {run.stderr[-400:] if run.returncode else ''}")
    return run.stdout


def load(path):
    return json.load(open(path, encoding="utf-8"))


def glb(path):
    """(document, {material: arrays by attribute, `i` = triangles}, bytes of each image)"""
    raw = open(path, "rb").read()
    n = int.from_bytes(raw[12:16], "little")
    doc, body, out = json.loads(raw[20:20 + n]), raw[28 + n:], {}

    def read(i):
        a = doc["accessors"][i]
        k = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[a["type"]]
        return np.frombuffer(body, "<u4" if a["componentType"] == 5125 else "<f4", a["count"] * k, doc["bufferViews"][a["bufferView"]]["byteOffset"]).reshape(-1, k)

    for p in doc["meshes"][0]["primitives"]:
        out[doc["materials"][p["material"]]["name"]] = {**{k: read(i) for k, i in p["attributes"].items()}, "i": read(p["indices"]).reshape(-1, 3)}
    views = [doc["bufferViews"][im["bufferView"]] for im in doc.get("images", [])]
    return doc, out, [body[v["byteOffset"]:v["byteOffset"] + v["byteLength"]] for v in views]


def faces(m):
    a, b, c = (m["POSITION"][m["i"][:, k]].astype(float) for k in range(3))
    return a, b, c, np.cross(b - a, c - a)


# ---- roofs and window rooms of the building tiles ----------------------------------------------------------------------------------
f = np.float32


def hash12(x, y):
    with np.errstate(over="ignore"):
        p = f(f(f(x) * f(127.1)) + f(f(y) * f(311.7)))
        v = f(f(math.sin(float(p))) * f(43758.5453))
    return float(f(v - np.floor(v)))


def facades(city, at, out):
    node("tools/ue5/export_facades_for_ue.mjs", city, "--radius", "10", "--at", f"{at[0]},{at[1]}", "--out", out)
    index, need = load(os.path.join(out, "index.json")), load(os.path.join(out, "pieces.json"))["pieces"]
    area, stretched, upside, count, flat_low = {}, 0, 0, 0, 0
    for tile in index["tiles"]:
        _, parts, _ = glb(os.path.join(out, f"walls_{tile}.glb"))
        for slot in (s for s in parts if s.startswith("roof")):
            m = parts[slot]
            a, b, c, n = faces(m)
            size = np.linalg.norm(n, axis=1)
            count += len(n)
            upside += int((np.einsum("ij,ij->i", n, m["NORMAL"][m["i"][:, 0]]) <= 0).sum())
            area[slot] = area.get(slot, 0) + size.sum() / 2
            if slot == "roof_flat":
                flat_low += int((n[:, 1] / size < 0.69).sum())
            u = m["TEXCOORD_0"].astype(float)[m["i"]]                                   # metres: every edge as long in the picture as on the roof
            for i, k, e in ((0, 1, b - a), (1, 2, c - b), (2, 0, a - c)):
                d = np.linalg.norm(e, axis=1)
                stretched += int((np.abs(np.linalg.norm(u[:, i] - u[:, k], axis=1) - d) > 0.05 + 0.06 * d).sum())
            if np.abs(u).max() >= 8192:
                check(False, f"{city} {tile}: {slot} still carries its material code in the UV")
    check(upside == 0 and count > 0, f"{city}: all {count} roof triangles face the way their normal looks")
    check(stretched == 0 and flat_low == 0, f"{city}: roof UVs are true metres, flat roofs are flat: " + ", ".join(f"{k[5:]} {v:.0f} m2" for k, v in sorted(area.items())))
    rows, names = [], []
    for tile in index["tiles"]:
        for name, r in load(os.path.join(out, f"place_{tile}.json"))["pieces"].items():
            if name.startswith("window_"):
                rows += r
                names += [name] * len(r)
    r = np.array(rows)
    check(r.shape[1] - 7 == L.custom_floats(rows) == len(index["window_data"]) == max(L.WINDOW_DATA.values()) + 1 and len(r) == index["total"]["windows"], f"{city}: {len(r)} windows with {r.shape[1] - 7} numbers each")
    room, lit, depth = r[:, 11], r[:, 12], r[:, 13]
    fixed = np.array([n.startswith("window_fixed") for n in names])
    check(set(np.unique(room[~fixed] % 25)) <= set(range(17, 25)) and set(np.unique(room[fixed] % 25)) <= {23, 24}, f"{city}: flats and offices behind the right windows ({len(np.unique(room))} different views)")
    check(abs((room >= 25).mean() - 0.5) < 0.05 and 0.25 < lit.mean() < 0.55 and set(np.unique(lit)) <= {0, 1} and depth.min() >= 0.36 and depth.max() <= 0.56, f"{city}: {(room >= 25).mean():.0%} mirrored, {lit.mean():.0%} lit after dark, depth {depth.min()}..{depth.max()}")
    check(all(need[n]["w"] == q[14] and need[n]["h"] == q[15] for n, q in zip(names, rows)), f"{city}: every window knows the size of its piece")


def room_rule():
    """the lots in 32 bits, against a second implementation"""
    cases = [(s, b, fl, k) for s in (0.0137, 0.31415, 0.5, 0.77777, 0.99991) for b in (2, 9, 40) for fl in (-1, 0, 7, 33) for k in (0, 1, 2, 3, 4)]
    js = "import{roomOf}from'./tools/ue5/export_facades_for_ue.mjs';console.log(JSON.stringify(" + json.dumps(cases) + ".map((c)=>roomOf(...c))))"
    got = json.loads(node("--input-type=module", "-e", js))
    for (seed, bay, fl, kind), g in zip(cases, got):
        sd = math.floor(f(f(seed) * f(997)))
        x, y, office = bay + sd, f(fl + f(sd * f(0.73))), kind in (2, 3)
        h1, h2, h3 = hash12(x, y), hash12(f(x + f(17.3)), f(y + f(41.9))), hash12(f(x + f(73.1)), f(y + f(19.7)))
        v = f(f(math.sin(float(f(f(f(seed) * f(3.1)) * f(127.1))))) * f(43758.5453))
        share = float(f(v - np.floor(v))) * 0.22 + 0.28 - 0.06 * office
        lit = h1 <= share or (office and hash12(fl + sd, f(sd * f(0.31))) <= 0.12 and h3 <= 0.92)
        want = [(23 + (h2 > 0.8) if office else 17 + math.floor(h2 * 5.99)) + (25 if (h1 * 7 + h2 * 3) % 1 >= 0.5 else 0), int(lit), 0.36 + 0.2 * h2]
        if g[:2] != want[:2] or abs(g[2] - want[2]) > 1e-3:
            check(False, f"room of {seed, bay, fl, kind}: {g} instead of {want}")
    check(True, f"rooms and lights drawn as facade.ts draws them ({len(cases)} windows)")


# ---- landmarks --------------------------------------------------------------------------------------------------------------------
def landmarks(out):
    node("tools/ue5/export_landmarks_for_ue.mjs", "--out", out)
    src = open(os.path.join(ROOT, "web/src/scene/nyc/cityLandmarks.ts"), encoding="utf-8").read()
    table = {m[0]: [float(eval(v.replace("Math.PI", "math.pi"))) for v in m[1:]] for m in re.findall(r"id: '(\w+)', name: [^\n]*?, x: ([-\d.]+), y: ([-\d.]+), heightM: (\d+), yaw: ([^}]+?) \}", src)}
    listed = load(os.path.join(out, "_shared/landmarks/index.json"))["landmarks"]
    seen = 0
    for city in ("paris", "london", "nyc", "tokyo"):
        data = load(os.path.join(out, city, "landmarks.json"))
        for m in data["landmarks"]:
            x, y, height, yaw = table[m["id"]]
            index = load(os.path.join(ROOT, "web/public/assets", "nyc" if city == "nyc" else f"cities/{city}", "tiles/index.json"))
            ground = 0.0
            if index.get("terrain"):
                t = index["terrain"]
                h = np.fromfile(os.path.join(ROOT, f"web/public/assets/cities/{city}/tiles", t["file"]), "<i2", t["nx"] * t["ny"]).reshape(t["ny"], t["nx"]) * t["scale"]
                fx, fy = (x - t["x0"]) / t["step"], (y - t["y0"]) / t["step"]
                i, j = int(fx), int(fy)
                ground = float(np.array([1 - fy + j, fy - j]) @ h[j:j + 2, i:i + 2] @ np.array([1 - fx + i, fx - i]))
            check(abs(m["x"] - x * 100) < 0.1 and abs(m["y"] + y * 100) < 0.1 and abs(m["z"] - (ground - 0.5) * 100) < 0.2, f"{m['id']} stands at ({m['x']}, {m['y']}, {m['z']}) cm, as in the browser")
            # a point east of the middle, turned by three.js (x, z) and by Unreal (X, Y)
            a = math.radians(m["yaw"])
            check(abs(math.cos(yaw) - math.cos(a)) < 1e-5 and abs(-math.sin(yaw) - math.sin(a)) < 1e-5, f"{m['id']}: turned the same way ({m['yaw']} degrees)")
            doc, parts, images = glb(os.path.join(out, "_shared/landmarks", f"{m['id']}.glb"))
            pos = np.concatenate([p["POSITION"] for p in parts.values()])
            lo, hi = pos.min(0), pos.max(0)
            check(abs(lo[1]) < 1e-3 and abs(hi[1] - height) < 0.01 and abs(lo[0] + hi[0]) < 0.01 and abs(lo[2] + hi[2]) < 0.01, f"{m['id']}: {hi[1]:.1f} m tall, foot on the ground, middle at the origin")
            out_, tri = 0, 0
            for p in parts.values():
                n = faces(p)[3]
                out_ += int((np.einsum("ij,ij->i", n, p["NORMAL"][p["i"]].sum(1)) >= -1e-3 * np.linalg.norm(n, axis=1)).sum())       # (a few slivers lie edge-on to their normal)
                tri += len(n)
                check(np.abs(np.linalg.norm(p["NORMAL"], axis=1) - 1).max() < 1e-3 and p["i"].max() < len(p["POSITION"]), f"{m['id']}: sound normals and indices")
            check(out_ == tri == listed[m["id"]]["triangles"], f"{m['id']}: all {tri} triangles face the way their normals look")
            plain = not doc.get("extensionsUsed") and all(b[:4] in (b"\x89PNG", b"\xff\xd8\xff\xe0", b"\xff\xd8\xff\xe1") for b in images)
            sizes = [Image.open(__import__("io").BytesIO(b)).convert("RGB").size for b in images]
            check(plain, f"{m['id']}: plain glTF, pictures {sizes}, by {listed[m['id']]['author']}, {listed[m['id']]['licence']}")
            seen += 1
        check([m["id"] for m in L.landmarks_to_place(data)] == [m["id"] for m in data["landmarks"] if m["in_browser"]], f"{city}: {len(data['landmarks'])} landmark(s), {len(L.landmarks_to_place(data))} placed by default")
    check(seen == 3 and "landmark_empire_state" not in listed, "three landmarks exported; the captured map model is not among them")


# ---- textures ---------------------------------------------------------------------------------------------------------------------
def textures():
    folder = os.path.join(IMPORT, "_shared", "roofs")
    if not os.path.isfile(os.path.join(folder, "roofs.json")):
        print("  [SKIP] roof textures are not built here (tools/ue5/build_facade_textures.py)")
        return
    info = load(os.path.join(folder, "roofs.json"))
    check(set(info["roofs"]) == {v[0] for v in L.ROOFS.values()}, f"roof textures: {', '.join(info['roofs'])}")
    for roof in info["roofs"]:
        a = {k: np.asarray(Image.open(os.path.join(folder, f"{roof}_{k}.png")).convert("RGB")).astype(np.float32)[::4, ::4] / 255 for k in ("BaseColor", "Normal", "ORM")}
        lin = np.where(a["BaseColor"] <= 0.04045, a["BaseColor"] / 12.92, ((a["BaseColor"] + 0.055) / 1.055) ** 2.4).mean()
        n = np.linalg.norm(a["Normal"] * 2 - 1, axis=2)
        check(abs(lin / info["gain"] - 1) < 0.02 and abs(n - 1).max() < 0.03 and (a["ORM"][:, :, 2].mean() > 0.99) == (roof == "metal"), f"{roof}: mean brightness {lin / info['gain']:.3f} x the roof's colour, sound normals")
    atlas = Image.open(os.path.join(IMPORT, "_shared", "rooms", "room_atlas.png")).convert("RGB")
    web = Image.open(os.path.join(ROOT, "web/public/assets/cities/room_atlas.webp")).convert("RGB")
    check(atlas.size == web.size and np.abs(np.asarray(atlas).astype(int) - np.asarray(web)).max() <= 3, f"room atlas {atlas.size} is the browser's")


# ---- the window shader ------------------------------------------------------------------------------------------------------------
SHIM = """
#include <cmath>
#include <cstdio>
#include <algorithm>
struct float2 { float x, y; float2(float a = 0, float b = 0) : x(a), y(b) {} };
struct float3 { float x, y, z; float3(float a = 0, float b = 0, float c = 0) : x(a), y(b), z(c) {} };
static float2 operator/(float2 a, float b) { return {a.x / b, a.y / b}; }
static float3 operator*(float3 a, float b) { return {a.x * b, a.y * b, a.z * b}; }
static float3 operator-(float3 a) { return {-a.x, -a.y, -a.z}; }
static float dot(float3 a, float3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
static float3 normalize(float3 a) { return a * (1 / std::sqrt(dot(a, a))); }
static float clamp(float v, float a, float b) { return std::min(b, std::max(a, v)); }
static float saturate(float v) { return clamp(v, 0, 1); }
static float lerp(float a, float b, float t) { return a + (b - a) * t; }
static float ddx(float) { return 0; }
static float ddy(float) { return 0; }
static float max(float a, float b) { return a > b ? a : b; }
static float min(float a, float b) { return a < b ? a : b; }
using std::floor;
struct Texel { float3 rgb; };
static Texel Texture2DSampleGrad(int, int, float2 at, float2, float2) { return {float3(at.x, at.y, 1)}; }      // gives back WHERE the atlas is read
static float3 room_colour(int Atlas, int AtlasSampler, float3 Local, float3 ToCamera, float3 Normal, float Room, float Lit, float Depth, float Width, float Height, float Night, float DayLight, float NightLit, float NightUnlit) {
%s
}
int main() { float v[16]; while (fread(v, 4, 16, stdin) == 16) { float3 c = room_colour(0, 0, {v[0], v[1], v[2]}, {v[3], v[4], v[5]}, {v[6], v[7], v[8]}, v[9], v[10], v[11], v[12], v[13], v[14], 0.042f, 0.81f, 0.081f); fwrite(&c, 4, 3, stdout); } }
"""


def browser_room(u, v, ray, kind, mirrored, depth):
    """facade.ts rayBoxRoom + rooms.ts roomAt, line by line; ray = along the wall, up, into the room -> atlas place, measured from the top left"""
    rx, ry, rz = ray[0] * 0.54, ray[1] * 0.64, max(ray[2] + (0.82 - ray[2]) * 0.58, 0.48)
    rx, ry = (max(q, 0.001) if q >= 0 else min(q, -0.001) for q in (rx, ry))
    t = min(depth / rz, ((1 - v) if ry >= 0 else -v) / ry, ((1 - u) if rx >= 0 else -u) / rx)
    x, y, z = np.clip(u + rx * t, 0, 1), np.clip(v + ry * t, 0, 1), np.clip(rz * t / depth, 0, 1)
    x = 1 - x if mirrored else x
    s = 1 / (1 + z)
    a, b = np.clip((x - 0.5) * s + 0.5, 0.012, 0.988), np.clip((y - 0.5) * s + 0.5, 0.015, 0.985)
    return (kind % 5 + a) / 5, 1 - (1 - (kind // 5 + (1 - b)) / 5)                      # three.js flips pictures, Unreal does not


def shader(picture):
    cxx = shutil.which("g++") or shutil.which("clang++")
    if not cxx:
        print("  [SKIP] window shader: no C++ compiler")
        return
    with tempfile.TemporaryDirectory() as tmp:
        open(os.path.join(tmp, "room.cpp"), "w", encoding="utf-8").write(SHIM % L.ROOM_HLSL)
        run = subprocess.run([cxx, "-O1", "-w", "-o", os.path.join(tmp, "room"), os.path.join(tmp, "room.cpp")], capture_output=True, text=True)
        check(run.returncode == 0, f"the window shader compiles {run.stderr[:400]}")
        ask = lambda rows: np.frombuffer(subprocess.run([os.path.join(tmp, "room")], input=np.asarray(rows, np.float32).tobytes(), capture_output=True).stdout, np.float32).reshape(-1, 3)
        rng, rows, want = np.random.default_rng(1), [], []
        for _ in range(4000):
            w, h, depth, kind, mirrored = rng.uniform(0.5, 3), rng.uniform(1, 4), rng.uniform(0.36, 0.56), int(rng.integers(0, 25)), int(rng.integers(0, 2))
            u, v, yaw = rng.uniform(0.02, 0.98), rng.uniform(0.02, 0.98), rng.uniform(-math.pi, math.pi)
            along, outward = np.array([math.cos(yaw), math.sin(yaw), 0]), np.array([-math.sin(yaw), math.cos(yaw), 0])      # Unreal: the piece's x and its outer side
            ray = np.array([rng.uniform(-1, 1), rng.uniform(-0.8, 0.8), rng.uniform(0.1, 1)])
            ray /= np.linalg.norm(ray)
            to_camera = -(along * ray[0] + np.array([0, 0, 1]) * ray[1] - outward * ray[2])
            rows.append([(u - 0.5) * w * 100, -23, v * h * 100, *to_camera, *outward, kind + 25 * mirrored, 1, depth, w, h, 1, 0])
            want.append(browser_room(u, v, ray, kind, mirrored, depth))
        got = ask(rows)
        err = np.abs(got[:, :2] / got[:, 2:] - np.array(want)).max()
        check(err < 2e-4 and np.allclose(got[:, 2], 0.81), f"the Unreal shader reads the atlas where the browser does (4000 rays, largest difference {err:.1e} of the picture)")
        day, dark = ask([[*rows[0][:14], 0, 0]])[0, 2], ask([[*rows[0][:10], 0, *rows[0][11:]]])[0, 2]
        check(abs(day - 0.042) < 1e-6 and abs(dark - 0.081) < 1e-6, "brightness by day, behind lit and behind dark windows as in the browser")
        if picture:
            atlas = np.asarray(Image.open(os.path.join(ROOT, "web/public/assets/cities/room_atlas.webp")).convert("RGB"))
            S, tiles = 220, []
            for room, eye in ((17, (0, 1.2, 4)), (17, (3, -2, 4)), (17 + 25, (3, -2, 4)), (21, (-4, -3, 3)), (24, (2, -4, 5)), (19, (0, -6, 4))):      # eye: metres right of, above and in front of the window's middle
                u, v = np.meshgrid((np.arange(S) + 0.5) / S, 1 - (np.arange(int(S * 1.6)) + 0.5) / int(S * 1.6))
                p = np.stack([(u - 0.5) * 1.4 * 100, np.zeros_like(u), v * 2.2 * 100], -1).reshape(-1, 3)
                c = np.array([eye[0], eye[2], 1.1 + eye[1]]) * 100 - p
                c /= np.linalg.norm(c, axis=1, keepdims=True)
                k = np.ones((len(p), 1))
                at = ask(np.hstack([p, c, k * [[0, 1, 0]], k * [[room, 1, 0.46, 1.4, 2.2, 1, 0]]]))
                at = at[:, :2] / at[:, 2:]
                tiles.append(atlas[(at[:, 1] * atlas.shape[0]).astype(int), (at[:, 0] * atlas.shape[1]).astype(int)].reshape(*u.shape, 3))
            os.makedirs(picture, exist_ok=True)
            Image.fromarray(np.concatenate(tiles, 1)).save(os.path.join(picture, "windows.png"))


# ---- the Unreal calls, against a stand-in ------------------------------------------------------------------------------------------
def calls(out):
    made, wires, outputs, spawned, assets = [], [], [], [], set()

    class Node:
        def __init__(self, kind):
            self.kind, self.props = kind, {}
            made.append(self)

        def set_editor_property(self, k, v):
            self.props[k] = v

        def get_class(self):
            return types.SimpleNamespace(get_name=lambda: str(self.kind))

    unreal = mock.MagicMock()
    unreal.CustomInput = lambda: Node("pin")
    unreal.LinearColor = lambda *a: a
    unreal.Vector = lambda *a: a
    unreal.Rotator = lambda **k: k
    mel = unreal.MaterialEditingLibrary
    mel.create_material_expression = lambda mat, kind, x, y: Node(re.search(r"MaterialExpression(\w+)", str(kind))[1])
    unreal.get_editor_subsystem.return_value.spawn_actor_from_class = lambda cls, at, turn: spawned.append((at, turn)) or mock.MagicMock()

    def create(folder, name, build, force):
        build(mock.MagicMock())
        assets.add(f"{folder}/{name}")
        return f"{folder}/{name}"

    warn = []
    tools = types.SimpleNamespace(
        _create_master_material=create, _asset_exists=lambda p: p in assets, _warn=warn.append, _use_material_with=lambda *a: None, _create_or_load=lambda *a: mock.MagicMock(),
        _connect=lambda a, o, b, i: wires.append((a, o, b, i)), _connect_result=lambda a, o, p: outputs.append((a, p)), _configure_texture_asset=lambda *a: None, _set_prop_any=lambda *a: True,
        _enum_attr=lambda enum, *n: n[0], _import_texture_file=lambda src, d, n, force: (True, f"{d}/{n}"), _import_glb_mesh=lambda src, d, n, **k: assets.add(f"{d}/{n}") or (True, f"{d}/{n}"), _set_slot_materials=lambda *a: None)
    with mock.patch.dict(sys.modules, {"unreal": unreal}):
        index = load(os.path.join(out, "f_paris", "index.json"))
        slots = L.roof_materials(IMPORT, False, tools)
        check(set(slots) == {s for s in index["slots"] if s.startswith("roof")} and len(set(slots.values())) >= 4, f"a material for each of the {len(slots)} roof slots")
        room = L.window_room_material(IMPORT, False, tools)
        check(L.window_room_material(IMPORT, True, tools) == room and L.roof_materials(IMPORT, True, tools) == slots, "a forced rebuild keeps the same assets")
        check(L.set_window_rooms({"window_sash_100x201": "a", "belt_100x20": "b"}, room, tools) == 1, "only windows get rooms")
        for e in (n for n in made if n.kind == "Custom"):
            pins = [p.props["input_name"] for p in e.props["inputs"]]
            check(pins == [w[3] for w in wires if w[2] is e] and all(re.search(rf"\b{p}\b", e.props["code"]) for p in pins), f"shader node {e.props['description']}: inputs {', '.join(pins)} connected and used")
        data = {n.props["data_index"] for n in made if n.kind == "PerInstanceCustomData"}
        check(data == set(L.WINDOW_DATA.values()), f"window data read from places {sorted(data)}")
        for city, n, all_ in (("paris", 1, 1), ("london", 0, 1), ("nyc", 0, 0), ("tokyo", 1, 1)):
            marks = L.import_landmarks(os.path.join(out, "l"), city, False, tools)
            check((marks is None) == (all_ == 0) and L.place_landmarks(marks) == n and L.place_landmarks(marks, everything=True) == all_, f"{city}: {n} landmark actor(s), {all_} with everything=True")
    check(not warn, f"no warnings {warn[:2]}")


if __name__ == "__main__":
    pic = sys.argv[sys.argv.index("--picture") + 1] if "--picture" in sys.argv else None
    print("== Roofs, window rooms and landmarks for Unreal")
    with tempfile.TemporaryDirectory() as tmp:
        for name, at in SPOTS.items():
            facades(name, at, os.path.join(tmp, f"f_{name}"))
        room_rule()
        landmarks(os.path.join(tmp, "l"))
        textures()
        shader(pic)
        calls(tmp)
    print("== All checks passed")
