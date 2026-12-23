#!/usr/bin/env python3
"""OpenGrid One-Click UE 5.8 City Level & Lighting Builder.

Reads an exported city PCG manifest (`ue5/Content/OpenGridData/Cities/<city>_pcg_manifest.json`,
produced by `tools/ue5/export_city_for_ue.py` + `tools/ue5/ue5_import_all.py`) and builds the level
`/Game/OpenGrid/Maps/L_<city>` containing:
  1. Night lighting (DirectionalLight as the moon, SkyAtmosphere, real-time SkyLight, ExponentialHeightFog) and the
     unbound PPV_TokyoNight PostProcessVolume.
  2. A flat ground deck at the height of the start point: a stand-in until the city's Landscape is imported by hand
     (Unreal's Python API has no function that makes a Landscape from a heightmap; the log prints the numbers to type in).
  3. The race route as a spline, with street lights along it.
  4. The street furniture and the buildings, as instanced meshes.
  5. `APlayerStart` at the city's exported start point.

NOT YET RUN IN UNREAL: checked against Epic's Python API pages for 5.8 and run against a stand-in
(tools/ue5/test_unreal_scripts.py). docs/ue5_first_import.md is the guide for the first run.

Running it again rebuilds what it made (actors named OG_...) and leaves everything else in the level alone.
It closes the open level WITHOUT saving it.

Invocation inside UE 5.8 Editor (Output Log, input line set to "Cmd"):
    py "<repository>/tools/ue5/ue5_build_city_level.py" OG_CITY=paris

Headless CLI (OG_CITY set in the environment first):
    UnrealEditor-Cmd.exe "<repository>/ue5/OpenGrid.uproject" -ExecutePythonScript="<repository>/tools/ue5/ue5_build_city_level.py"

License: Apache-2.0
"""

from __future__ import annotations

import importlib
import json
import os
import sys
import time
from typing import Any, Dict, List, Optional

import unreal  # type: ignore[import-not-found]


def _script_dir() -> str:
    if "__file__" in globals() and globals()["__file__"]:
        return os.path.dirname(os.path.abspath(globals()["__file__"]))
    project = os.path.abspath(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir()))
    return os.path.abspath(os.path.join(project, "..", "tools", "ue5"))


if _script_dir() not in sys.path:
    sys.path.insert(0, _script_dir())
import ue5_import_all as og  # noqa: E402

og = importlib.reload(og)          # the editor keeps modules between runs: take the file as it is on disk now

MAPS_CONTENT_ROOT = f"{og.CONTENT_ROOT}/Maps"
LOOSE_MESH_LIMIT = 1500            # single actors placed when Unreal refuses instanced components


def _log(msg: str) -> None:
    unreal.log(f"[OpenGrid CityBuild] {msg}")


def _warn(msg: str) -> None:
    og._warn(msg)                  # also goes into the summary


def _spawn(cls: Any, loc: Any, rot: Any = None, label: Optional[str] = None) -> Any:
    sub = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    actor = sub.spawn_actor_from_class(cls, loc, rot or unreal.Rotator(0.0, 0.0, 0.0))
    if actor is None:
        _warn(f"Unreal did not place {label or cls.__name__}")
    elif label:
        actor.set_actor_label(label)
    return actor


def _component(actor: Any, cls: Any) -> Any:
    comp = actor.get_component_by_class(cls) if actor is not None else None
    if actor is not None and comp is None:
        _warn(f"{actor.get_actor_label()} has no {cls.__name__}: its settings stay at Unreal's defaults")
    return comp


def _load_json(path: str) -> Optional[Dict[str, Any]]:
    if not path or not os.path.isfile(path):
        return None
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def _spawn_place(manifest: Dict[str, Any]) -> Dict[str, float]:
    """The start point: {"location_cm": [x, y, z], "rotation_deg": {"yaw"}} from export_city_for_ue.py; the flat form x_cm, y_cm, z_cm, yaw_deg works too."""
    spawn = (manifest.get("pcg") or {}).get("spawnUe") or {}
    loc = spawn.get("location_cm")
    if isinstance(loc, (list, tuple)) and len(loc) >= 3:
        return {"x": float(loc[0]), "y": float(loc[1]), "z": float(loc[2]), "yaw": float((spawn.get("rotation_deg") or {}).get("yaw", 0.0))}
    if "x_cm" in spawn and "y_cm" in spawn:
        return {"x": float(spawn["x_cm"]), "y": float(spawn["y_cm"]), "z": float(spawn.get("z_cm", 50.0)), "yaw": float(spawn.get("yaw_deg", 0.0))}
    _warn("The manifest has no start point: the player starts at the middle of the map. Run export_city_for_ue.py again")
    return {"x": 0.0, "y": 0.0, "z": 50.0, "yaw": 0.0}


def step_open_level(level_path: str) -> Dict[str, str]:
    """Raises when the city's own level is not the open one: nothing may be built into another level."""
    levels = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
    content = os.path.abspath(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_content_dir()))
    on_disk = os.path.isfile(os.path.join(content, *level_path.split("/")[2:]) + ".umap")
    og._ensure_directory(MAPS_CONTENT_ROOT)
    ok = levels.load_level(level_path) if on_disk else levels.new_level(level_path, False)
    if not ok or og.current_level_path() != level_path:
        raise RuntimeError(f"Unreal did not {'open' if on_disk else 'make'} {level_path} (open now: {og.current_level_path()})")
    if on_disk:
        actors = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
        old = [a for a in actors.get_all_level_actors() if a.get_actor_label().startswith("OG_")]
        if old and not actors.destroy_actors(old):
            _warn(f"Unreal did not remove all {len(old)} actors of the last build: some things may be there twice")
        _log(f"Opened {level_path}, removed {len(old)} actors of the last build")
    else:
        _log(f"Created UE 5.8 level: {level_path}")
    return {"level": level_path, "was": "there" if on_disk else "new"}


def step_lighting(repo_root: str) -> None:
    light = _component(_spawn(unreal.DirectionalLight, unreal.Vector(0, 0, 5000), unreal.Rotator(roll=0.0, pitch=-32.0, yaw=-45.0), "OG_MoonLight"), unreal.DirectionalLightComponent)
    if light:
        light.set_intensity(1.4)
        light.set_light_color(unreal.LinearColor(0.55, 0.68, 1.0, 1.0))
    _spawn(unreal.SkyAtmosphere, unreal.Vector(0, 0, 0), label="OG_SkyAtmosphere")
    sky = _component(_spawn(unreal.SkyLight, unreal.Vector(0, 0, 1000), label="OG_SkyLight"), unreal.SkyLightComponent)
    if sky:
        sky.set_editor_property("real_time_capture", True)
        sky.set_intensity(0.65)
    fog = _component(_spawn(unreal.ExponentialHeightFog, unreal.Vector(0, 0, 200), label="OG_VolumetricFog"), unreal.ExponentialHeightFogComponent)
    if fog:
        fog.set_editor_property("fog_density", 0.008)
        fog.set_editor_property("enable_volumetric_fog", True)
        fog.set_fog_inscattering_color(unreal.LinearColor(0.025, 0.045, 0.085, 1.0))
    lut = f"{og.POSTPROCESS_CONTENT_ROOT}/TokyoNight_UE5_256x16"
    og.step_configure_postprocess(repo_root, lut if og._asset_exists(lut) else None)      # its settings may switch the fog off again


def step_ground(manifest: Dict[str, Any], start: Dict[str, float]) -> None:
    road_mat = og._load(f"{og.CONTENT_ROOT}/Materials/M_OG_Road_WetAsphalt")
    cube = unreal.EditorAssetLibrary.load_asset("/Engine/BasicShapes/Cube")
    # The exporter puts the start point 50 cm above the street; the cube is 1 m thick, so its middle lies another 50 cm below the street.
    street = start["z"] - 50.0
    deck = _spawn(unreal.StaticMeshActor, unreal.Vector(0.0, 0.0, street - 50.0), label="OG_GroundDeck")
    if cube is None:
        raise RuntimeError("Unreal's own /Engine/BasicShapes/Cube did not load: the level has no ground")
    comp = _component(deck, unreal.StaticMeshComponent)
    if comp:
        comp.set_static_mesh(cube)
        deck.set_actor_scale3d(unreal.Vector(4000.0, 4000.0, 1.0))
        if road_mat:
            comp.set_material(0, road_mat)
        else:
            _warn("The asphalt material is missing: the ground is Unreal's grey (run ue5_import_all.py first)")
    if manifest.get("hasTerrain"):
        land = manifest.get("landscape") or {}
        t, res = land.get("importTransform") or {}, land.get("resolution") or {}
        _log(f"This city has hills and the ground deck is flat (height {street:.0f} cm): streets away from the start lie above or below it. "
             f"Landscape Mode -> Manage -> Import from File: {land.get('heightmapR16')} ({res.get('width')} x {res.get('height')}), "
             f"Location {t.get('LocationX_cm')}, {t.get('LocationY_cm')}, {t.get('LocationZ_cm')}, Scale {t.get('ScaleX_cm')}, {t.get('ScaleY_cm')}, {t.get('ScaleZ_cm')}; then delete OG_GroundDeck")


def step_route(manifest: Dict[str, Any], city_id: str) -> Dict[str, int]:
    """The racing route as a spline, a street light about every 12th point (48 at most)."""
    data = _load_json((manifest.get("pcg") or {}).get("routeJson") or "") or {}
    samples: List[Dict[str, Any]] = data.get("samples", data.get("points", [])) or []
    if not samples:
        _log("No route for this city")
        return {"points": 0, "lights": 0}
    points = [
        unreal.Vector(
            float(pt.get("x_cm", float(pt.get("x", 0.0)) * 100.0)),
            float(pt.get("y_cm", -float(pt.get("y", pt.get("z", 0.0))) * 100.0)),
            float(pt.get("z_cm", float(pt.get("elev", 0.0)) * 100.0)),
        )
        for pt in samples
    ]
    actor = _spawn(unreal.Actor, unreal.Vector(0, 0, 0), label=f"OG_RouteSpline_{city_id}")
    spline = og.add_actor_component(actor, unreal.SplineComponent, "Route") if actor else None
    if spline:
        spline.clear_spline_points(False)
        for p in points:
            spline.add_spline_point(p, unreal.SplineCoordinateSpace.WORLD, False)
        spline.update_spline()
    lamps = 0
    for p in points[::12][:48]:
        side = 850.0 if lamps % 2 == 0 else -850.0
        light = _component(_spawn(unreal.PointLight, unreal.Vector(p.x, p.y + side, p.z + 750.0), label=f"OG_StreetLamp_{lamps:02d}"), unreal.PointLightComponent)
        if light:
            light.set_intensity(3800.0)
            light.set_attenuation_radius(2800.0)
            light.set_cast_shadows(False)
            light.set_light_color(unreal.LinearColor(1.0, 0.72, 0.42, 1.0) if lamps % 3 != 0 else unreal.LinearColor(0.35, 0.85, 1.0, 1.0))
        lamps += 1
    return {"points": len(points), "lights": lamps}


def _place_instances(holder: Any, name: str, mesh: Any, transforms: List[Any], data: Optional[List[List[float]]] = None) -> Any:
    """One InstancedStaticMeshComponent on `holder` (Epic: with Nanite "ISM is always the choice" over the hierarchical one).
    Transforms are in the world. Returns the component, or None when single actors had to be placed instead."""
    comp = og.add_actor_component(holder, unreal.InstancedStaticMeshComponent, name)
    if comp is None:
        room = max(0, LOOSE_MESH_LIMIT - _place_instances.loose)
        og._once(f"Instanced meshes could not be added: placing single meshes instead, {LOOSE_MESH_LIMIT} at most, without the colours of their walls")
        for t in transforms[:room]:
            single = _component(_spawn(unreal.StaticMeshActor, t.translation, t.rotation.rotator(), f"OG_Single_{name}"), unreal.StaticMeshComponent)
            if single:
                single.set_static_mesh(mesh)
                single.set_world_scale3d(t.scale3d)
        _place_instances.loose += min(room, len(transforms))
        return None
    root = holder.get_editor_property("root_component")
    if root is not None:
        root.set_mobility(unreal.ComponentMobility.STATIC)      # a static part cannot hang on a movable one
    comp.set_mobility(unreal.ComponentMobility.STATIC)
    comp.set_static_mesh(mesh)
    width = min((len(d) for d in data), default=0) if data else 0
    if width:
        comp.set_num_custom_data_floats(width)                  # resets all values, so before they are written
    comp.add_instances(transforms, False, True)
    if comp.get_instance_count() != len(transforms):
        _warn(f"{name}: {comp.get_instance_count()} of {len(transforms)} instances were placed")
    elif width:
        last = (len(data) - 1, width - 1)
        for i, row in enumerate(data):
            for k in range(width):
                comp.set_custom_data_value(i, k, float(row[k]), (i, k) == last)      # redraw once, at the end
    return comp


_place_instances.loose = 0


def _transform(r: List[float], origin: Any) -> Any:
    return unreal.Transform(
        location=unreal.Vector(origin.x + r[0], origin.y + r[1], origin.z + r[2]),
        rotation=unreal.Rotator(roll=0.0, pitch=0.0, yaw=r[3]),
        scale=unreal.Vector(r[4], r[5], r[6]),
    )


def step_props(manifest: Dict[str, Any]) -> Dict[str, int]:
    """Street furniture: one instanced mesh per model, at the exported places."""
    pcg = manifest.get("pcg") or {}
    furniture = pcg.get("furniture") or {}
    placed = 0
    zero = unreal.Vector(0.0, 0.0, 0.0)
    for group in (_load_json(pcg.get("propsJson") or "") or {}).get("groups", []):
        if not group.get("mesh") or not group.get("instances"):
            continue                       # trees, benches, bus stops: no model yet
        mesh = og._load(furniture.get(group["mesh"]))
        if mesh is None:
            _warn(f"{group['kind']}: the model {group['mesh']} is not imported, {len(group['instances'])} places stay empty")
            continue
        side = "L" if group["instances"][0][5] < 0 else "R"
        actor = _spawn(unreal.Actor, zero, label=f"OG_Props_{group['kind']}_{side}")
        if not actor:
            continue
        comp = _place_instances(actor, f"{group['kind']}_{side}", mesh, [_transform(r, zero) for r in group["instances"]])
        if comp and group.get("swap_red_green"):      # Tokyo / Seoul: horizontal heads whose red lens changes ends with the side
            slots = {str(n): i for i, n in enumerate(comp.get_material_slot_names())}
            red = next((i for n, i in slots.items() if "lens_r" in n), None)
            green = next((i for n, i in slots.items() if "lens_g" in n), None)
            if red is None or green is None:
                _warn(f"{group['mesh']}: no slots lens_r and lens_g ({', '.join(slots)}): red and green stay swapped on one side of the street")
            else:
                a, b = comp.get_material(red), comp.get_material(green)
                comp.set_material(red, b)
                comp.set_material(green, a)
        placed += len(group["instances"])
    return {"placed": placed}


def step_buildings(manifest: Dict[str, Any]) -> Dict[str, int]:
    """One wall mesh per tile, one instanced mesh per tile and piece (tile by tile, so far ones can be culled)."""
    facades = (manifest.get("pcg") or {}).get("facades") or {}
    out = {"wall_tiles": 0, "pieces": 0, "pieces_without_mesh": 0}
    if not facades:
        _log("No buildings exported for this city (tools/ue5/export_facades_for_ue.mjs)")
        return out
    lost: Dict[str, int] = {}
    for tile, wall_path in sorted((facades.get("walls") or {}).items()):
        try:
            place, wall_mesh = _load_json(os.path.join(facades["folder"], f"place_{tile}.json")), og._load(wall_path)
            if not place or wall_mesh is None:
                _warn(f"Tile {tile}: {'its place file' if not place else 'its wall mesh'} is missing, the tile stays empty")
                continue
            origin = unreal.Vector(*[float(v) for v in place["origin"]])
            comp = _component(_spawn(unreal.StaticMeshActor, origin, label=f"OG_Walls_{tile}"), unreal.StaticMeshComponent)
            if comp:
                comp.set_static_mesh(wall_mesh)
                out["wall_tiles"] += 1
            holder = _spawn(unreal.Actor, origin, label=f"OG_Facades_{tile}")
            if not holder:
                continue
            for name, rows in place["pieces"].items():
                mesh = og._load(facades["meshes"].get(name))
                if mesh is None:
                    lost[name] = lost.get(name, 0) + len(rows)
                    continue
                # custom data: 0 = variation, 1..3 = colour of the wall; windows carry more (the room behind the glass)
                _place_instances(holder, name, mesh, [_transform(r, origin) for r in rows], [r[7:] for r in rows])
                out["pieces"] += len(rows)
        except Exception as exc:
            _warn(f"Tile {tile} stopped: {type(exc).__name__}: {exc}")
    if lost:
        out["pieces_without_mesh"] = sum(lost.values())
        _warn(f"{sum(lost.values())} pieces not placed, {len(lost)} models are not imported: {', '.join(sorted(lost)[:5])} ...")
    return out


def step_player_start(start: Dict[str, float]) -> Dict[str, int]:
    _spawn(unreal.PlayerStart, unreal.Vector(start["x"], start["y"], start["z"] + 80.0), unreal.Rotator(roll=0.0, pitch=0.0, yaw=start["yaw"]), "OG_PlayerStart")
    return {k: round(v) for k, v in start.items()}


def step_save_level(level_path: str) -> None:
    if not unreal.get_editor_subsystem(unreal.LevelEditorSubsystem).save_current_level():
        raise RuntimeError(f"{level_path} could not be saved: save it by hand (File -> Save Current Level)")


def build_city_level(repo_root: str, city_id: str) -> bool:
    """True when the level was built and saved without a problem."""
    manifest_path = os.path.join(repo_root, "ue5", "Content", "OpenGridData", "Cities", f"{city_id}_pcg_manifest.json")
    og.REPORT.step = "city level"
    manifest = _load_json(manifest_path)
    if not manifest:
        _warn(f"Missing PCG manifest: {manifest_path}. Run export_city_for_ue.py {city_id} and then ue5_import_all.py with OG_CITY={city_id} first.")
        og.REPORT.steps.append(("Read the city's manifest", "FAILED", city_id))
        return False
    _place_instances.loose = 0
    level_path = f"{MAPS_CONTENT_ROOT}/L_{city_id}"
    if og.run_step("1 Open the level", step_open_level, level_path) is None:
        return False
    start = _spawn_place(manifest)
    og.run_step("2 Lighting", step_lighting, repo_root)
    og.run_step("3 Ground", step_ground, manifest, start)
    og.run_step("4 Route", step_route, manifest, city_id)
    og.run_step("5 Street furniture", step_props, manifest)
    og.run_step("6 Buildings", step_buildings, manifest)
    og.run_step("7 Start point", step_player_start, start)
    og.run_step("8 Save", step_save_level, level_path)
    return not og.REPORT.problems


def main() -> bool:
    t0 = time.time()
    repo_root = og._resolve_repo_root()
    cities = og._env_list("OG_CITY") or ["nyc"]
    ok = True
    for city in cities:
        ok = build_city_level(repo_root, city) and ok
    og.write_summary("city_level", repo_root, time.time() - t0)
    return ok


if __name__ == "__main__":
    main()
