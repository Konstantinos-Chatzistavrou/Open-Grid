#!/usr/bin/env python3
"""Runs the Unreal editor scripts end to end without Unreal, against fake_unreal.py.

    python3 tools/ue5/test_unreal_scripts.py            (a few seconds, plain Python, writes only to a temporary folder)

What a pass means: every class, method, property and enum value the scripts use is on Epic's Python API pages for 5.8, the
arguments fit, and the scripts put the right assets, instances and colours in the right places, also when single imports
fail. What it does not mean: that Unreal itself does what those pages say. Only the first run in Unreal can show that.
"""
from __future__ import annotations

import contextlib
import csv
import json
import os
import re
import runpy
import shutil
import struct
import sys
import tempfile
import traceback
from typing import Any, Dict, List, Optional

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.dont_write_bytecode = True
sys.path.insert(0, HERE)
import fake_unreal as fake  # noqa: E402

sys.modules["unreal"] = fake
CAR, CITY = "testcar", "testcity"
SOCKETS = {"SOCKET_Wing": [-180.0, 0.0, 95.0], "SOCKET_Wheel_FL": [130.0, -80.0, 33.0]}
G = "/Game/OpenGrid"


# ---- input files -----------------------------------------------------------------------------------------------------------------------

def write_glb(path: str, materials: List[Any], morphs: List[str] = (), colour: bool = False) -> None:
    """One triangle per material. A material is its name, or (name, alphaMode)."""
    data = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0)
    mats = [{"name": m} if isinstance(m, str) else {"name": m[0], "alphaMode": m[1]} for m in materials]
    prims = []
    for i in range(len(mats)):
        p: Dict[str, Any] = {"material": i, "attributes": {"POSITION": 0}}
        if colour:
            p["attributes"]["COLOR_0"] = 0
        if morphs:
            p["targets"] = [{"POSITION": 0}] * len(morphs)
        prims.append(p)
    mesh: Dict[str, Any] = {"name": "mesh", "primitives": prims}
    if morphs:
        mesh["extras"] = {"targetNames": list(morphs)}
    gltf = {
        "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"name": os.path.basename(path)[:-4], "mesh": 0}], "meshes": [mesh], "materials": mats,
        "accessors": [{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "min": [0, 0, 0], "max": [1, 1, 0]}],
        "bufferViews": [{"buffer": 0, "byteLength": len(data)}], "buffers": [{"byteLength": len(data)}],
    }
    text = json.dumps(gltf).encode()
    text += b" " * (-len(text) % 4)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(data)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(data), b"BIN\0") + data)


def write(path: str, content: Any) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(content if isinstance(content, str) else json.dumps(content))


def make_project(root: str) -> None:
    ue, imp = f"{root}/ue5", f"{root}/ue5/Import"
    write(f"{ue}/OpenGrid.uproject", {})
    for s in ("ue5_import_all.py", "ue5_build_city_level.py"):
        os.makedirs(f"{root}/tools/ue5", exist_ok=True)
        shutil.copy(f"{HERE}/{s}", f"{root}/tools/ue5/{s}")
    # the real tables, so a column that no longer fits is seen here
    shutil.copytree(f"{ROOT}/data/ue5", f"{root}/data/ue5", ignore=shutil.ignore_patterns("*.wav", "*.md"))
    write(f"{root}/data/ue5/TokyoNight_UE5_256x16.png", "x")
    with open(f"{root}/data/ue5/car_catalog_dt.csv", "a", encoding="utf-8") as f:
        width = len(next(csv.reader(open(f"{ROOT}/data/ue5/car_catalog_dt.csv", encoding="utf-8"))))
        f.write(",".join([CAR, CAR] + ['""'] * (width - 2)) + "\n")
    write(f"{root}/data/cars/catalog.json", {"cars": [{"id": CAR}, {"id": "missingcar"}]})
    write(f"{root}/data/cars/{CAR}.json", {})
    write(f"{root}/data/cars/{CAR}.visual.json", {})
    # a car
    car = f"{imp}/{CAR}"
    write_glb(f"{car}/body.glb", ["paint", ("glass", "BLEND"), "trim"], ["crush_front", "crush_rear", "widebody_gt"])
    for w in ("FL", "FR", "RL", "RR"):
        write_glb(f"{car}/wheel_{w}.glb", ["rubber", "rim"])
        write_glb(f"{car}/caliper_{w}.glb", ["caliper"])
    write_glb(f"{car}/stock_wing.glb", ["carbon"])
    write_glb(f"{car}/parts/wing_gt.glb", ["og_aero"])
    write_glb(f"{car}/parts/tyre-white_F.glb", ["og_tyre"])
    write(f"{car}/manifest.json", {"sockets_ue_cm": SOCKETS})
    # kit and audio
    write(f"{ue}/SourceArt/Kit/materials/asphalt/asphalt_BaseColor.png", "x")
    write(f"{ue}/SourceArt/Kit/materials/asphalt/asphalt_Normal.png", "x")
    write(f"{ue}/SourceArt/Kit/materials/asphalt/asphalt_ORM.png", "x")
    write(f"{ue}/SourceArt/Kit/hdri/night/night.exr", "x")
    write(f"{imp}/Audio/engine/idle.wav", "x")
    # a city
    city, shared = f"{imp}/Cities/{CITY}", f"{imp}/Cities/_shared"
    write(f"{city}/landscape_meta.json", {
        "name": "Test", "has_terrain_bin": True, "files": {"weightmaps": {"asphalt": "weight_asphalt.png"}},
        "landscape_resolution": {"width": 64, "height": 64}, "ue5_import_transform": {"LocationX_cm": 1.0, "LocationY_cm": 2.0, "LocationZ_cm": 3.0, "ScaleX_cm": 100.0, "ScaleY_cm": 100.0, "ScaleZ_cm": 50.0},
        "spawn_ue": {"location_cm": [1000.0, -2000.0, 850.0], "rotation_deg": {"roll": 0.0, "pitch": 0.0, "yaw": 90.0}},
    })
    write(f"{city}/weight_asphalt.png", "x")
    write(f"{city}/pcg_roads.json", {"splines": [{}, {}]})
    write(f"{city}/pcg_landmarks.json", {"landmarks": [{}]})
    write(f"{city}/pcg_route.json", {"samples": [{"x_cm": 100.0 * i, "y_cm": 0.0, "z_cm": 800.0} for i in range(30)]})
    write_glb(f"{city}/furniture/lamp_cobra.glb", ["MI_testcity_lamp"])
    write_glb(f"{city}/furniture/signal_across.glb", ["MI_testcity_lens_r", "MI_testcity_lens_g", "MI_testcity_pole"])
    write(f"{city}/pcg_props.json", {"groups": [
        {"kind": "lamp", "mesh": "lamp_cobra", "swap_red_green": False, "instances": [[10.0, 20.0, 800.0, 45.0, 1, 1, 1], [30.0, 40.0, 800.0, 0.0, 1, 1, 1]]},
        {"kind": "signal", "mesh": "signal_across", "swap_red_green": True, "instances": [[5.0, 6.0, 7.0, 0.0, 1, -1, 1]]},
        {"kind": "tree", "mesh": None, "swap_red_green": False, "instances": [[0, 0, 0, 0, 1, 1, 1]]},
        {"kind": "bin", "mesh": "bin_round", "swap_red_green": False, "instances": [[0, 0, 0, 0, 1, 1, 1]]},
    ]})
    fac = f"{city}/facades"
    slots = ["wall_brick", "wall_stone", "monument", "roof_tiles"]
    write(f"{fac}/index.json", {"tiles": ["0_0", "-1_0"], "slots": slots})
    write(f"{fac}/pieces.json", {"pieces": {"sill_100": {}, "shop_glazing": {}, "not_built": {}}, "rooms": ["cafe"]})
    for tile, origin in (("0_0", [0, 0, 0]), ("-1_0", [-25600.0, 0, 500.0])):
        write_glb(f"{fac}/walls_{tile}.glb", slots, colour=True)
        write(f"{fac}/place_{tile}.json", {"origin": origin, "pieces": {
            "sill_100": [[100.0, 200.0, 300.0, 90.0, 1.5, 1.0, 1.0, 0.25, 0.5, 0.4, 0.3], [1.0, 2.0, 3.0, 0.0, 1.0, 1.0, 1.0, 0.75, 0.1, 0.2, 0.3]],
            "shop_glazing": [[7.0, 8.0, 9.0, 0.0, 1.0, 1.0, 1.0, 0.0, 0.5, 0.4, 0.3, 26, 1, 0.4, 1.2, 1.6]],
            "room_cafe": [[7.0, 8.0, 9.0, 0.0, 1.0, 1.0, 1.0, 0.0, 0.5, 0.4, 0.3]], "not_built": [[0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0]],
        }})
    write_glb(f"{fac}/sill_100.glb", ["MI_testcity_facade_wall"])
    write_glb(f"{fac}/shop_glazing.glb", ["MI_testcity_facade_frame", "MI_testcity_facade_clear"])
    write_glb(f"{shared}/rooms/cafe.glb", ["room_floor"])
    write(f"{shared}/walls/walls.json", {"gain": 0.4, "walls": {"brick": {"metres": [2.0, 4.0]}, "stone": {"metres": [4.0, 4.0]}}})
    for wall in ("brick", "stone"):
        for m in ("BaseColor", "Normal", "ORM"):
            write(f"{shared}/walls/{wall}_{m}.png", "x")


# ---- running ---------------------------------------------------------------------------------------------------------------------------

FAILED: List[str] = []
COUNT = 0


def check(ok: Any, what: str) -> None:
    global COUNT
    COUNT += 1
    if not ok:
        FAILED.append(what)
        print(f"  FAIL  {what}")


def equal(got: Any, want: Any, what: str) -> None:
    check(got == want, f"{what}: got {got!r}, wanted {want!r}")


@contextlib.contextmanager
def arguments(script: str, args: List[str]) -> Any:
    old = sys.argv
    sys.argv = [script, *args]
    try:
        yield
    finally:
        sys.argv = old


def run(root: str, script: str, *args: str) -> Dict[str, Any]:
    path = f"{root}/tools/ue5/{script}"
    sys.modules.pop("ue5_import_all", None)
    sys.path[:] = [p for p in sys.path if not p.endswith("tools/ue5") or p == HERE]
    sys.path.insert(0, os.path.dirname(path))
    fake.WORLD.log.clear()
    with arguments(path, list(args)):
        return runpy.run_path(path, run_name="__main__")


def problems() -> List[str]:
    return [t for level, t in fake.WORLD.log if level != "log"]


def said(text: str) -> bool:
    return any(text in t for t in problems())


def asset(path: str) -> Any:
    return fake.WORLD.assets.get(f"{G}/{path}")


def slot_material(mesh: Any, slot: str) -> Any:
    m = next(s for s in mesh.values["static_materials"] if s.values["material_slot_name"] == slot).values["_material"]
    return m._path.replace(f"{G}/", "") if m is not None else None


def actor(label: str) -> Any:
    return next((a for a in fake.WORLD.actors if a.values["_label"] == label), None)


def place(v: Any) -> tuple:
    return (round(v.x, 3), round(v.y, 3), round(v.z, 3))


def test_everything(root: str) -> None:
    """The whole way: import, build the level."""
    fake.reset(f"{root}/ue5")
    run(root, "ue5_import_all.py")
    unexpected = [p for p in problems() if not any(k in p for k in ("missingcar", "not_built", "This is Unreal"))]
    equal(unexpected, [], "problems in a complete import")
    body = asset(f"Cars/{CAR}/body")
    equal(body and body._name, "SkeletalMesh", "the body with morph targets")
    equal(body and body.values["_morphs"], ["crush_front", "crush_rear", "widebody_gt"], "morph targets")
    equal(body and sorted(body.values["_sockets"]), sorted(SOCKETS), "sockets on the skeletal body")
    if body and "SOCKET_Wing" in body.values["_sockets"]:
        equal(place(body.values["_sockets"]["SOCKET_Wing"].values["_transform"].translation), tuple(SOCKETS["SOCKET_Wing"]), "place of the wing socket")
    for name in ("wheel_FL", "wheel_RR", "caliper_FR", "stock_wing", "Parts/wing_gt", "Parts/tyre_white_F"):
        m = asset(f"Cars/{CAR}/{name}")
        equal(m and m._name, "StaticMesh", name)
    equal([s.values["material_slot_name"] for s in asset(f"Cars/{CAR}/wheel_FL").values["static_materials"]], ["rubber", "rim"], "slot names of a wheel")
    equal({w for w, _ in fake.WORLD.imports if w == "task" and _.endswith(".glb")}, set(), "no .glb needed the fallback")
    normal = asset("Kit/Materials/asphalt/asphalt_Normal")
    equal(normal and (normal.values["compression_settings"].name, normal.values.get("srgb", False)), ("TC_NORMALMAP", False), "normal map settings")
    lut = asset("PostProcess/TokyoNight_UE5_256x16")
    equal(lut and lut.values["lod_group"].name, "TEXTUREGROUP_COLOR_LOOKUP_TABLE", "colour table group")
    for table in ("DT_CarCatalog", "DT_PartsCatalog", "DT_RadioCatalog", "DT_VoiceAssets"):
        check(asset(f"Data/{table}") and asset(f"Data/{table}").values.get("_rows"), f"{table} has rows")
    paint = asset("Materials/M_OG_CarPaint")
    make = paint.values["_result"]["MP_MATERIAL_ATTRIBUTES"][0]
    equal(sorted(make.values["_in"]), ["BaseColor", "ClearCoat", "ClearCoatRoughness", "Metallic", "Roughness"], "inputs of the car paint")
    check(asset(f"Materials/CarPaints/MI_Paint_{CAR}"), "paint of the car")
    check(asset("Audio/engine/idle"), "audio")
    bp = asset(f"Blueprints/Cars/BP_Car_{CAR}")
    check(bp and bp.values.get("_compiled") and bp.values.get("_saved"), "the car's Blueprint is compiled and saved")
    cdo = bp.values["_generated"].values["_cdo"].values
    check(cdo["deformable_body_mesh_asset"] is body, "Blueprint: body")
    equal([m._path.split("/")[-1] for m in cdo["wheel_meshes"]], ["wheel_FL", "wheel_FR", "wheel_RL", "wheel_RR"], "Blueprint: wheels in order")
    equal(cdo["vehicle"].values["car_config_relative_path"], f"cars/{CAR}.json", "Blueprint: car file")
    # walls and pieces
    wall = asset(f"Cities/{CITY}/Facades/Walls/walls_0_0")
    check(wall and wall.values["_colour"], "the walls keep their vertex colour")
    equal(slot_material(wall, "wall_brick"), "Cities/_shared/Walls/MI_Wall_brick", "brick slot")
    equal(slot_material(wall, "monument"), "Cities/_shared/Walls/MI_Wall_stone", "monument slot")
    equal(slot_material(wall, "roof_tiles"), "Materials/M_OG_Facade_Plain", "a roof slot shows its own colour")
    repeats = asset("Cities/_shared/Walls/MI_Wall_brick").values["_parameters"]["RepeatsPerMetre"]
    equal((repeats.r, repeats.g), (0.5, 0.25), "brick repeats per metre")
    wall_mat = asset("Materials/M_OG_Facade_Wall")
    equal(sorted(wall_mat.values["_result"]), ["MP_AMBIENT_OCCLUSION", "MP_BASE_COLOR", "MP_NORMAL", "MP_ROUGHNESS"], "outputs of the wall material")
    pieces = f"Cities/{CITY}/Facades/Pieces"
    equal(slot_material(asset(f"{pieces}/sill_100"), "MI_testcity_facade_wall"), "Materials/M_OG_Facade_Piece", "a sill takes the colour of its wall")
    equal(slot_material(asset(f"{pieces}/shop_glazing"), "MI_testcity_facade_clear"), "Materials/M_OG_Glass_Laminated", "shop glass")
    check(asset(f"{pieces}/sill_100").values["_nanite"].values["enabled"], "a sill is Nanite")
    check(not asset(f"{pieces}/shop_glazing").values["_nanite"].values.get("enabled"), "a piece with glass is not Nanite")
    equal(asset("Materials/M_OG_Facade_Piece").values["_usage"], {"MATUSAGE_INSTANCED_STATIC_MESHES", "MATUSAGE_NANITE"}, "usage of the piece material")
    unsaved = [p for p, a in fake.WORLD.assets.items() if p.startswith(G) and not a.values.get("_saved")]
    equal(unsaved, [], "assets left unsaved")
    report = open(f"{root}/ue5/Saved/OpenGrid/import_report.txt", encoding="utf-8").read()
    check(root not in report and "7 Cities" in report, "the report names the steps and no folder of this computer")

    # the level
    run(root, "ue5_build_city_level.py", f"OG_CITY={CITY}")
    unexpected = [p for p in problems() if not any(k in p for k in ("not_built", "bin_round"))]
    equal(unexpected, [], "problems in a complete level")
    check(said("bin_round") and said("not_built"), "missing models are named")
    equal(fake.WORLD.level, f"{G}/Maps/L_{CITY}", "open level")
    for label in ("OG_MoonLight", "OG_SkyLight", "OG_SkyAtmosphere", "OG_VolumetricFog", "OG_GroundDeck", "PPV_TokyoNight", "OG_StreetLamp_00", "OG_StreetLamp_02"):
        check(actor(label), f"actor {label}")
    start = actor("OG_PlayerStart")
    equal(start and (place(start.values["_at"]), start.values["_rotation"].yaw), ((1000.0, -2000.0, 930.0), 90.0), "start point")
    equal(actor("OG_GroundDeck").values["_at"].z + 50.0, 800.0, "top of the ground is the street at the start point")
    ppv = actor("PPV_TokyoNight").values
    check(ppv["unbound"] and ppv["settings"].values["override_color_grading_lut"], "post-process volume is everywhere and uses the colour table")
    equal(len(actor(f"OG_RouteSpline_{CITY}").values["_components"][0].values["_points"]), 30, "points of the route")
    lamps = actor("OG_Props_lamp_R").values["_components"][0]
    equal((lamps._name, len(lamps.values["_instances"])), ("InstancedStaticMeshComponent", 2), "street lamps")
    equal((place(lamps.values["_instances"][0].translation), lamps.values["_world_space"]), ((10.0, 20.0, 800.0), True), "place of a street lamp")
    signal = actor("OG_Props_signal_L").values["_components"][0]
    equal({k: v._path.split("/")[-1] for k, v in signal.values["_override"].items()}, {0: "MI_testcity_lens_g", 1: "MI_testcity_lens_r"}, "red and green change places")
    check(actor("OG_Walls_-1_0").values["_components"][0].values["static_mesh"] is asset(f"Cities/{CITY}/Facades/Walls/walls__1_0"), "wall tile west of the origin")
    parts = {c.values["_label"]: c for c in actor("OG_Facades_-1_0").values["_components"]}
    equal(sorted(parts), ["room_cafe", "shop_glazing", "sill_100"], "pieces of the tile")
    sill = parts["sill_100"].values
    equal([place(t.translation) for t in sill["_instances"]], [(-25500.0, 200.0, 800.0), (-25599.0, 2.0, 503.0)], "places of the sills in the world")
    equal((sill["_instances"][0].rotation.rotator().yaw, place(sill["_instances"][0].scale3d)), (90.0, (1.5, 1.0, 1.0)), "turn and size of a sill")
    equal(sill["_data"], [[0.25, 0.5, 0.4, 0.3], [0.75, 0.1, 0.2, 0.3]], "variation and wall colour of the sills")
    check(sill["_drawn"], "the last value redraws the component")
    equal(len(parts["shop_glazing"].values["_data"][0]), 9, "a window carries the numbers of its room")
    count = len(fake.WORLD.actors)
    fake.WORLD.actors.append(fake.PointLight())
    fake.WORLD.actors[-1].values["_label"] = "my own light"
    fake.WORLD.levels[fake.WORLD.level] = list(fake.WORLD.actors)
    run(root, "ue5_build_city_level.py", f"OG_CITY={CITY}")
    equal((len(fake.WORLD.actors), bool(actor("my own light"))), (count + 1, True), "building again replaces our actors and keeps the user's")

    # again: nothing is imported twice; forced: the same assets, no copies, what was added to the Blueprint stays
    fake.WORLD.imports.clear()
    run(root, "ue5_import_all.py")
    equal(fake.WORLD.imports, [], "second import")
    og = sys.modules.get("ue5_import_all") or __import__("ue5_import_all")
    og.add_blueprint_component(og.open_or_create_car_blueprint(CAR), fake.StaticMeshComponent, "Cabin")
    equal(og.add_blueprint_component(bp, fake.StaticMeshComponent, "Cabin"), bp.values["_components"]["Cabin"], "a Blueprint component is added once")
    before = set(fake.WORLD.assets)
    run(root, "ue5_import_all.py", "OG_FORCE_REIMPORT=1")
    equal(set(fake.WORLD.assets) - before, set(), "new assets after a forced import")
    equal(len([1 for _, f in fake.WORLD.imports if f == "body.glb"]), 1, "a forced import takes each file once")
    check(asset(f"Blueprints/Cars/BP_Car_{CAR}") is bp and list(bp.values["_components"]) == ["Cabin"], "the Blueprint is kept, with what was added to it")


def test_failures(root: str) -> None:
    """Single things fail; the rest must still be there and the summary must say what failed."""
    world = fake.reset(f"{root}/ue5")
    world.faults = {"fail_files": {"wheel_FL.glb", "brick_Normal.png", "walls_0_0.glb", "asphalt_ORM.png", "idle.wav"}, "no_socket_rename": True}
    run(root, "ue5_import_all.py")
    for name in ("wheel_FL.glb", "brick_Normal.png", "walls_0_0.glb", "asphalt_ORM.png", "idle.wav"):
        check(said(name), f"{name} is named as failed")
    check(said("sockets"), "missing sockets are named")
    check(asset(f"Cars/{CAR}/wheel_FR") and asset(f"Cities/{CITY}/Facades/Walls/walls__1_0") and asset("Data/DT_CarCatalog"), "the rest is imported")
    equal(slot_material(asset(f"Cities/{CITY}/Facades/Walls/walls__1_0"), "wall_brick"), "Materials/M_OG_Facade_Plain", "brick without its picture is plain")
    cdo = asset(f"Blueprints/Cars/BP_Car_{CAR}").values["_generated"].values["_cdo"].values
    equal([m is None for m in cdo["wheel_meshes"]], [True, False, False, False], "Blueprint without one wheel")
    report = open(f"{root}/ue5/Saved/OpenGrid/import_report.txt", encoding="utf-8").read()
    check("To send to the developer" in report and "wheel_FL.glb" in report, "the summary says what to send")
    run(root, "ue5_build_city_level.py", f"OG_CITY={CITY}")
    check(actor("OG_Walls_-1_0") and not actor("OG_Walls_0_0") and actor("OG_PlayerStart"), "the level has the other tile")


def test_importer_routes(root: str) -> None:
    """Interchange's own call does not work, or gives other names, or says nothing."""
    for faults, way in (({"manager_raises": True}, "task"), ({"wrong_names": True}, "manager"), ({"manager_silent": True}, "manager")):
        fake.reset(f"{root}/ue5").faults = faults
        run(root, "ue5_import_all.py", "OG_CITY=none", "OG_SKIP_KIT=1", "OG_SKIP_AUDIO=1")
        body = asset(f"Cars/{CAR}/body")
        check(body and body._name == "SkeletalMesh", f"{faults}: the body is there under its name")
        check(asset(f"Cars/{CAR}/Parts/wing_gt"), f"{faults}: a part is there under its name")
        check(way in {w for w, _ in fake.WORLD.imports}, f"{faults}: came by the {way}")


def test_level_troubles(root: str) -> None:
    world = fake.reset(f"{root}/ue5")
    run(root, "ue5_import_all.py", f"OG_ONLY_CAR={CAR}")
    world.faults = {"no_level": True}
    world.actors = []
    shutil.rmtree(f"{root}/ue5/Content/OpenGrid", ignore_errors=True)
    run(root, "ue5_build_city_level.py", f"OG_CITY={CITY}")
    equal(world.actors, [], "without its own level nothing is placed anywhere")
    check(said("Unreal did not make"), "and it says so")
    world.faults = {"no_components": True}
    run(root, "ue5_build_city_level.py", f"OG_CITY={CITY}")
    singles = [a for a in fake.WORLD.actors if a.values["_label"].startswith("OG_Single_")]
    equal(len(singles), 11, "single meshes when instanced parts are refused")
    check(said("Instanced meshes could not be added"), "and it says so")
    run(root, "ue5_build_city_level.py", "OG_CITY=nowhere")
    check(said("Missing PCG manifest"), "a city that was not imported")


def test_no_cpp(root: str) -> None:
    fake.reset(f"{root}/ue5").cpp = False
    run(root, "ue5_import_all.py")
    check(asset(f"Cars/{CAR}/body") and not asset("Data/DT_CarCatalog") and not asset(f"Blueprints/Cars/BP_Car_{CAR}"), "without our C++: meshes yes, tables and Blueprints no")
    check(said("C++ is not loaded") and said("build the project's C++"), "and it says why")


def test_strictness(_: str) -> None:
    """The stand-in must refuse what Unreal would refuse."""
    fake.reset("/nowhere")

    def refused(what: str, fn: Any) -> None:
        try:
            fn()
        except Exception:
            check(True, what)
        else:
            check(False, f"the stand-in accepted {what}")

    refused("an unknown class", lambda: fake.InterchangeImportAssetParameters)
    refused("an unknown method", lambda: fake.StaticMesh().post_edit_change())
    refused("an unknown property", lambda: fake.StaticMesh().set_editor_property("nope", 1))
    refused("a read-only property", lambda: fake.SkeletalMeshSocket().set_editor_property("socket_name", "a"))
    refused("a missing argument", lambda: fake.InstancedStaticMeshComponent().add_instances([]))
    refused("an unknown enum value", lambda: fake.MaterialProperty.MP_CUSTOM_DATA0)
    refused("a number for a bool", lambda: fake.Texture2D().set_editor_property("srgb", 1))
    refused("a wrong object", lambda: fake.BlueprintFactory().set_editor_property("parent_class", "x"))


# ---- our own C++ names -----------------------------------------------------------------------------------------------------------------

def snake(name: str) -> str:
    """CarConfigRelativePath -> car_config_relative_path, as Unreal's Python names properties"""
    name = re.sub(r"^b(?=[A-Z])", "", name)
    return re.sub(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", "_", name).lower()


def headers() -> Dict[str, Dict[str, List[str]]]:
    """struct or class name -> its UPROPERTY names, for both modules"""
    out: Dict[str, Dict[str, List[str]]] = {}
    for module, folder in (("OpenGrid", f"{ROOT}/ue5/Source/OpenGrid"), ("OpenGridPhysics", f"{ROOT}/ue5_plugin/OpenGridPhysics/Source/OpenGridPhysics")):
        found = out.setdefault(module, {})
        for d, _, files in os.walk(folder):
            for f in files:
                if not f.endswith(".h"):
                    continue
                text = re.sub(r"//[^\n]*|/\*.*?\*/", "", open(os.path.join(d, f), encoding="utf-8").read(), flags=re.S)
                for m in re.finditer(r"\bU(?:STRUCT|CLASS)\s*\(.*?\)\s*(?:struct|class)\s+(?:\w+_API\s+)?[FUA](\w+)[^;{]*\{(.*?)\n\};", text, re.S):
                    found[m.group(1)] = re.findall(r"UPROPERTY\s*\((?:[^()]|\([^()]*\))*\)\s*[\w:<>,\s*]+?[\s*>](\w+)\s*(?:=[^;]*|\{[^;]*\}|\[[^;]*\])?;", m.group(2))
    return out


def test_project_names(_: str) -> None:
    own = headers()
    for name, props in fake.PROJECT.items():
        real = [snake(p) for m in own.values() for p in m.get(name, [])]
        for p in props:
            check(p in real, f"{name}.{p} is a UPROPERTY of our C++")
    text = open(f"{HERE}/ue5_import_all.py", encoding="utf-8").read()
    tables = re.findall(r'"(\w+_dt\.csv)",\s*"(DT_\w+)",\s*\((.*?)\n            \)', text, re.S)
    check(len(tables) > 8, "data tables found in the importer")
    for csv_name, table, candidates in tables:
        fields: Optional[List[str]] = next((own[m][s] for m, s in re.findall(r"/Script/(\w+)\.(\w+)", candidates) if s in own.get(m, {})), None)
        check(fields is not None, f"{table}: its row type exists in our C++")
        with open(f"{ROOT}/data/ue5/{csv_name}", encoding="utf-8-sig", newline="") as f:
            columns = next(csv.reader(f))[1:]
        lost = [c for c in columns if c not in (fields or [])]
        equal(lost, [], f"{csv_name}: columns that {table}'s row type does not have")


def main() -> int:
    for module, found in headers().items():
        fake.ROW_STRUCTS[f"/Script/{module}"] = set(found)
    for name in [k for k in os.environ if k.startswith("OG_")]:
        del os.environ[name]
    for test in (test_strictness, test_project_names, test_everything, test_failures, test_importer_routes, test_level_troubles, test_no_cpp):
        root = tempfile.mkdtemp(prefix="unreal_scripts_")
        before = len(FAILED)
        try:
            make_project(root)
            test(root)
        except Exception:
            FAILED.append(f"{test.__name__} stopped")
            traceback.print_exc()
            for level, text in fake.WORLD.log[-15:]:
                print(f"    {level}: {text}")
        finally:
            shutil.rmtree(root, ignore_errors=True)
        print(f"{'ok  ' if len(FAILED) == before else 'FAIL'}  {test.__name__}")
    print(f"{COUNT - len(FAILED)} of {COUNT} checks passed" if not FAILED else f"{len(FAILED)} problem(s) in {COUNT} checks")
    return 1 if FAILED else 0


if __name__ == "__main__":
    raise SystemExit(main())
