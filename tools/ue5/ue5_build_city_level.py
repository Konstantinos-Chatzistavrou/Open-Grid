#!/usr/bin/env python3
"""OpenGrid One-Click UE 5.8 City Level & Lighting Builder.

Reads an exported city PCG manifest (`ue5/Content/OpenGridData/Cities/<city>_pcg_manifest.json`,
produced by `tools/ue5/export_city_for_ue.py` + `tools/ue5/ue5_import_all.py`) and builds a ready-to-drive
Lumen/Nanite UE 5.8 level `/Game/OpenGrid/Maps/L_<city>` containing:
  1. Tokyo Night Lumen atmosphere rig (DirectionalLight moon/sun, SkyAtmosphere, Real-Time Capture SkyLight,
     Volumetric ExponentialHeightFog, and unbound PPV_TokyoNight PostProcessVolume).
  2. Drivable road corridor splines (`USplineComponent` + instanced asphalt deck segments using M_OG_Road_WetAsphalt).
  3. Instanced Tokyo Night streetlamps + warm/cyan sodium/LED PointLights along the route.
  4. Landmark / block massing instancers (ready to swap for PCG Nanite modular facades).
  5. `APlayerStart` positioned accurately at the city's exported `spawnUe` transform.

Invocation inside UE 5.8 Editor (Output Log -> Python):
    OG_CITY=nyc py "tools/ue5/ue5_build_city_level.py"

Headless CLI:
    UnrealEditor-Cmd.exe ue5/OpenGrid.uproject -ExecutePythonScript="tools/ue5/ue5_build_city_level.py"

License: Apache-2.0
"""

from __future__ import annotations

import json
import math
import os
from typing import Any, Dict, List, Optional

import unreal  # type: ignore[import-not-found]


def _resolve_repo_root() -> str:
    if "__file__" in globals() and globals()["__file__"]:
        script_dir = os.path.dirname(os.path.abspath(globals()["__file__"]))
        candidate = os.path.abspath(os.path.join(script_dir, "..", ".."))
        if os.path.isdir(os.path.join(candidate, "ue5")):
            return candidate
    return os.path.abspath(os.path.join(os.path.abspath(unreal.Paths.project_dir()), ".."))


def _log(msg: str) -> None:
    unreal.log(f"[OpenGrid CityBuild] {msg}")


def _warn(msg: str) -> None:
    unreal.log_warning(f"[OpenGrid CityBuild] {msg}")


def _spawn(cls: Any, loc: Any, rot: Any = None, label: Optional[str] = None) -> Any:
    sub = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    actor = sub.spawn_actor_from_class(cls, loc, rot or unreal.Rotator(0.0, 0.0, 0.0))
    if actor is not None and label:
        actor.set_actor_label(label)
    return actor


def _load_json(path: str) -> Optional[Dict[str, Any]]:
    if not path or not os.path.isfile(path):
        return None
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def build_city_level(repo_root: str, city_id: str) -> bool:
    manifest_path = os.path.join(
        repo_root, "ue5", "Content", "OpenGridData", "Cities", f"{city_id}_pcg_manifest.json"
    )
    manifest = _load_json(manifest_path)
    if not manifest:
        _warn(f"Missing PCG manifest: {manifest_path}. Run export_city_for_ue.py and ue5_import_all.py first.")
        return False

    maps_dir = "/Game/OpenGrid/Maps"
    if not unreal.EditorAssetLibrary.does_directory_exist(maps_dir):
        unreal.EditorAssetLibrary.make_directory(maps_dir)
    level_path = f"{maps_dir}/L_{city_id}"

    level_sub = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
    level_sub.new_level(level_path)
    _log(f"Created UE 5.8 level: {level_path}")

    # 1. Tokyo Night Lumen Lighting & Volumetric Fog Rig
    dir_light = _spawn(unreal.DirectionalLight, unreal.Vector(0, 0, 5000), unreal.Rotator(roll=0.0, pitch=-32.0, yaw=-45.0), "OG_MoonLight")
    if dir_light:
        comp = dir_light.get_component_by_class(unreal.DirectionalLightComponent)
        if comp:
            comp.set_intensity(1.4)
            comp.set_light_color(unreal.LinearColor(0.55, 0.68, 1.0, 1.0))

    _spawn(unreal.SkyAtmosphere, unreal.Vector(0, 0, 0), label="OG_SkyAtmosphere")
    sky = _spawn(unreal.SkyLight, unreal.Vector(0, 0, 1000), label="OG_SkyLight")
    if sky:
        sc = sky.get_component_by_class(unreal.SkyLightComponent)
        if sc:
            sc.set_editor_property("real_time_capture", True)
            sc.set_intensity(0.65)

    fog = _spawn(unreal.ExponentialHeightFog, unreal.Vector(0, 0, 200), label="OG_VolumetricFog")
    if fog:
        fc = fog.get_component_by_class(unreal.ExponentialHeightFogComponent)
        if fc:
            fc.set_editor_property("fog_density", 0.008)
            fc.set_editor_property("enable_volumetric_fog", True)
            fc.set_fog_inscattering_color(unreal.LinearColor(0.025, 0.045, 0.085, 1.0))

    # 2. Ground collision deck + road material (if Landscape is imported interactively, hide/swap OG_GroundDeck)
    cube_mesh = unreal.EditorAssetLibrary.load_asset("/Engine/BasicShapes/Cube")
    road_mat = unreal.EditorAssetLibrary.load_asset("/Game/OpenGrid/Materials/M_OG_Road_WetAsphalt")
    deck = _spawn(unreal.StaticMeshActor, unreal.Vector(0.0, 0.0, -50.0), label="OG_GroundDeck")
    if deck and cube_mesh:
        smc = deck.static_mesh_component
        smc.set_static_mesh(cube_mesh)
        deck.set_actor_scale3d(unreal.Vector(4000.0, 4000.0, 1.0))
        if road_mat:
            smc.set_material(0, road_mat)

    # 3. Road route spline + Tokyo Night instanced streetlamps along the racing corridor
    pcg = manifest.get("pcg", {})
    route_data = _load_json(pcg.get("routeJson") or "")
    samples: List[Dict[str, Any]] = []
    if route_data:
        samples = route_data.get("samples", route_data.get("points", [])) or []

    lamp_count = 0
    if samples:
        spline_actor = _spawn(unreal.Actor, unreal.Vector(0, 0, 0), label=f"OG_RouteSpline_{city_id}")
        spline_comp = spline_actor.add_component_by_class(unreal.SplineComponent, False, unreal.Transform(), False)
        spline_comp.clear_spline_points(False)
        for idx, pt in enumerate(samples):
            x_cm = float(pt.get("x_cm", float(pt.get("x", 0.0)) * 100.0))
            y_cm = float(pt.get("y_cm", -float(pt.get("y", pt.get("z", 0.0))) * 100.0))
            z_cm = float(pt.get("z_cm", float(pt.get("elev", 0.0)) * 100.0))
            spline_comp.add_spline_point(unreal.Vector(x_cm, y_cm, z_cm), unreal.SplineCoordinateSpace.WORLD, False)
            # Place alternating warm sodium / cool cyan streetlights every ~60 m (capped to 48 lights)
            if idx % 12 == 0 and lamp_count < 48:
                light = _spawn(
                    unreal.PointLight,
                    unreal.Vector(x_cm, y_cm + (850.0 if (lamp_count % 2 == 0) else -850.0), z_cm + 750.0),
                    label=f"OG_StreetLamp_{lamp_count:02d}",
                )
                if light:
                    plc = light.get_component_by_class(unreal.PointLightComponent)
                    if plc:
                        plc.set_intensity(3800.0)
                        plc.set_attenuation_radius(2800.0)
                        plc.set_cast_shadows(False)
                        plc.set_light_color(
                            unreal.LinearColor(1.0, 0.72, 0.42, 1.0)
                            if (lamp_count % 3 != 0)
                            else unreal.LinearColor(0.35, 0.85, 1.0, 1.0)
                        )
                lamp_count += 1
        spline_comp.update_spline()

    # 3b. Street furniture: one hierarchical instanced mesh per model, at the exported places
    prop_count = 0
    furniture = pcg.get("furniture") or {}
    for group in (_load_json(pcg.get("propsJson") or "") or {}).get("groups", []):
        mesh = unreal.EditorAssetLibrary.load_asset(furniture.get(group["mesh"]) or "") if group.get("mesh") in furniture else None
        if not mesh:
            continue
        actor = _spawn(unreal.Actor, unreal.Vector(0, 0, 0), label=f"OG_Props_{group['kind']}_{'L' if group['instances'][0][5] < 0 else 'R'}")
        comp = actor.add_component_by_class(unreal.HierarchicalInstancedStaticMeshComponent, False, unreal.Transform(), False)
        comp.set_static_mesh(mesh)
        if group.get("swap_red_green"):      # Tokyo / Seoul: horizontal heads whose red lens changes ends with the side
            slots = {str(n): i for i, n in enumerate(comp.get_material_slot_names())}
            red = next((i for n, i in slots.items() if "lens_r" in n), None)
            green = next((i for n, i in slots.items() if "lens_g" in n), None)
            if red is not None and green is not None:
                a, b = comp.get_material(red), comp.get_material(green)
                comp.set_material(red, b)
                comp.set_material(green, a)
        comp.add_instances(
            [unreal.Transform(unreal.Vector(r[0], r[1], r[2]), unreal.Rotator(roll=0.0, pitch=0.0, yaw=r[3]), unreal.Vector(r[4], r[5], r[6])) for r in group["instances"]],
            False,
        )
        prop_count += len(group["instances"])

    # 3c. Buildings: one wall mesh per tile, one instanced mesh per tile and piece (tile by tile, so far ones can be culled)
    wall_count = piece_count = 0
    facades = pcg.get("facades") or {}
    for tile, wall_path in sorted((facades.get("walls") or {}).items()):
        place = _load_json(os.path.join(facades["folder"], f"place_{tile}.json"))
        wall_mesh = unreal.EditorAssetLibrary.load_asset(wall_path or "")
        if not place or not wall_mesh:
            continue
        origin = unreal.Vector(*place["origin"])
        walls = _spawn(unreal.StaticMeshActor, origin, label=f"OG_Walls_{tile}")
        if not walls:
            continue
        walls.static_mesh_component.set_static_mesh(wall_mesh)
        wall_count += 1
        holder = _spawn(unreal.Actor, origin, label=f"OG_Facades_{tile}")
        for name, rows in place["pieces"].items():
            mesh = unreal.EditorAssetLibrary.load_asset(facades["meshes"].get(name) or "") if name in facades["meshes"] else None
            if not mesh or not holder:
                continue
            comp = holder.add_component_by_class(unreal.HierarchicalInstancedStaticMeshComponent, False, unreal.Transform(), False)
            comp.set_static_mesh(mesh)
            comp.set_editor_property("num_custom_data_floats", 4)          # 0 = variation, 1..3 = colour of the wall
            comp.add_instances(
                [unreal.Transform(origin + unreal.Vector(r[0], r[1], r[2]), unreal.Rotator(roll=0.0, pitch=0.0, yaw=r[3]), unreal.Vector(r[4], r[5], r[6])) for r in rows],
                False,
                True,
            )
            for i, r in enumerate(rows):
                for k in range(4):
                    comp.set_custom_data_value(i, k, float(r[7 + k]), False)
            piece_count += len(rows)

    # 4. PlayerStart at exact exported spawnUe coordinates
    spawn_ue = pcg.get("spawnUe") or {}
    sx = float(spawn_ue.get("x_cm", 0.0))
    sy = float(spawn_ue.get("y_cm", 0.0))
    sz = float(spawn_ue.get("z_cm", 120.0))
    syaw = float(spawn_ue.get("yaw_deg", 0.0))
    _spawn(unreal.PlayerStart, unreal.Vector(sx, sy, sz + 80.0), unreal.Rotator(roll=0.0, pitch=0.0, yaw=syaw), "OG_PlayerStart")

    level_sub.save_current_level()
    _log(
        f"Built & saved {level_path} | Route points={len(samples)} | StreetLamps={lamp_count} | Props={prop_count} | WallTiles={wall_count} | FacadePieces={piece_count} | "
        f"PlayerStart=({sx:.0f}, {sy:.0f}, {sz:.0f}) cm"
    )
    return True


def main() -> None:
    repo_root = _resolve_repo_root()
    city = os.environ.get("OG_CITY", "nyc").strip()
    build_city_level(repo_root, city)


if __name__ == "__main__":
    main()
