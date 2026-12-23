#!/usr/bin/env python3
"""OpenGrid One-Click Unreal Engine 5.8 Editor Auto-Importer.

Idempotent UE 5.8 Editor Python script (`import unreal`) that imports the cars with their modular parts, the 4K PBR Kit
texture packs & HDRIs, the Tokyo Night 256x16 Color Grading LUT, the UE5 DataTables, the master materials, the exported
cities (furniture, buildings, PCG manifests), the audio, and builds one drivable Blueprint per car.

NOT YET RUN IN UNREAL. Every `unreal.*` name was checked against Epic's Python API pages for 5.8 and the script runs end to
end against a stand-in (tools/ue5/test_unreal_scripts.py). docs/ue5_first_import.md is the guide for the first run.

Invocation:
  Inside the UE 5.8 Editor (Output Log, input line set to "Cmd"). Start with one car and one small city:
    py "<repository>/tools/ue5/ue5_import_all.py" OG_ONLY_CAR=vela_gt OG_CITY=paris OG_SKIP_KIT=1 OG_SKIP_AUDIO=1

  From a terminal (needs the plugins Python Editor Script Plugin and Editor Scripting Utilities; full paths are safest):
    UnrealEditor-Cmd.exe "<repository>/ue5/OpenGrid.uproject" -ExecutePythonScript="<repository>/tools/ue5/ue5_import_all.py"

Options (after the file name as above, or as environment variables set before the editor starts):
  OG_ONLY_CAR=falcorn_9r_rs       Import only specific car ID(s), comma-separated.
  OG_CITY=nyc                     Import/register only specific city ID(s), comma-separated
                                  (set to "none" or "skip" to skip cities).
  OG_SKIP_KIT=1                   Skip importing 4K PBR texture packs & HDRIs from ue5/SourceArt/Kit/.
  OG_SKIP_AUDIO=1                 Skip the audio.
  OG_USE_NANITE=1                 Prefer nanite_hero.glb (with Nanite enabled) over body.glb when present.
  OG_FORCE_REIMPORT=1             Re-import assets even if they already exist in /Game/OpenGrid/.

No step stops the others. The run ends with a summary in the Output Log and in ue5/Saved/OpenGrid/import_report.txt.

License: Apache-2.0
"""

from __future__ import annotations

import csv
import json
import os
import struct
import sys
import time
import traceback
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

import unreal  # type: ignore[import-not-found]


# ---------------------------------------------------------------------------
# Configuration & helpers
# ---------------------------------------------------------------------------

CONTENT_ROOT = "/Game/OpenGrid"
CARS_CONTENT_ROOT = f"{CONTENT_ROOT}/Cars"
KIT_CONTENT_ROOT = f"{CONTENT_ROOT}/Kit"
POSTPROCESS_CONTENT_ROOT = f"{CONTENT_ROOT}/PostProcess"
DATA_CONTENT_ROOT = f"{CONTENT_ROOT}/Data"
CITIES_CONTENT_ROOT = f"{CONTENT_ROOT}/Cities"
BLUEPRINTS_CONTENT_ROOT = f"{CONTENT_ROOT}/Blueprints/Cars"
GLTF_PIPELINE = "/Interchange/Pipelines/DefaultGLTFPipeline"      # Epic's second pipeline for glTF, after the generic one

WHEELS = ("FL", "FR", "RL", "RR")
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".tga", ".bmp", ".tif", ".tiff", ".exr", ".hdr"}
HDRI_EXTS = {".exr", ".hdr"}


def _setting(name: str) -> Optional[str]:
    """OG_NAME=value from the command line, else from the environment."""
    for arg in getattr(sys, "argv", [])[1:]:
        key, eq, value = arg.partition("=")
        if eq and key.strip().upper() == name:
            return value.strip().strip('"')
    return os.environ.get(name)


def _env_flag(name: str, default: bool = False) -> bool:
    raw = _setting(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _env_list(name: str) -> Optional[List[str]]:
    raw = _setting(name)
    if raw is None or not raw.strip():
        return None
    items = [item.strip() for item in raw.split(",") if item.strip()]
    return items or None


def _resolve_repo_root() -> str:
    """Resolve the OpenGrid repository root cleanly whether run via CLI or UE console."""
    if "__file__" in globals() and globals()["__file__"]:
        script_dir = os.path.dirname(os.path.abspath(globals()["__file__"]))
        candidate = os.path.abspath(os.path.join(script_dir, "..", ".."))
        if os.path.isdir(os.path.join(candidate, "ue5")):
            return candidate
    project_dir = os.path.abspath(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir()))
    return os.path.abspath(os.path.join(project_dir, ".."))


class _Report:
    """What each step did and everything that went wrong, for the summary at the end."""

    def __init__(self) -> None:
        self.steps: List[Tuple[str, str, str]] = []      # name, OK / WITH PROBLEMS / FAILED, detail
        self.problems: List[Tuple[str, str]] = []        # step, message
        self.step = "start"
        self.seen: set = set()                           # one-time messages
        self.done: set = set()                           # assets imported in this run: a forced re-import does each one once


REPORT = _Report()


def _log(msg: str) -> None:
    unreal.log(f"[OpenGrid Import] {msg}")


def _warn(msg: str) -> None:
    """A problem: goes to the Output Log and into the summary."""
    REPORT.problems.append((REPORT.step, msg))
    unreal.log_warning(f"[OpenGrid Import] {msg}")


def _error(msg: str) -> None:
    REPORT.problems.append((REPORT.step, msg))
    unreal.log_error(f"[OpenGrid Import] {msg}")


def _once(msg: str, is_problem: bool = True) -> None:
    """The same message for hundreds of assets is said once."""
    if msg not in REPORT.seen:
        REPORT.seen.add(msg)
        (_warn if is_problem else _log)(msg)


def run_step(name: str, fn: Callable[..., Any], *args: Any, default: Any = None, **kwargs: Any) -> Any:
    """Run one step; an exception is logged with its traceback and the next step still runs."""
    REPORT.step, before = name, len(REPORT.problems)
    _log(f"--- {name} ---")
    try:
        result = fn(*args, **kwargs)
    except Exception as exc:
        _error(f"{name} stopped: {type(exc).__name__}: {exc}")
        for line in traceback.format_exc().rstrip().splitlines():
            unreal.log_error(f"[OpenGrid Import]   {line}")
        REPORT.steps.append((name, "FAILED", f"{type(exc).__name__}: {exc}"))
        return default
    finally:
        REPORT.step = "other"
    count = len(REPORT.problems) - before
    detail = ", ".join(f"{k}={v}" for k, v in result.items()) if isinstance(result, dict) and len(result) < 12 else ""
    REPORT.steps.append((name, f"{count} PROBLEM(S)" if count else "OK", detail))
    return result


def _enum_attr(enum_cls: Any, *names: str) -> Any:
    """Look up a UE Python enum value across naming conventions (e.g. TMGS_NoMipmaps vs TMGS_NO_MIPMAPS)."""
    if enum_cls is None:
        return None
    for name in names:
        if hasattr(enum_cls, name):
            return getattr(enum_cls, name)
        upper = name.upper()
        if hasattr(enum_cls, upper):
            return getattr(enum_cls, upper)
    _once(f"This Unreal build has none of the values {', '.join(names)}: the setting stays at its default")
    return None


def _set_prop_any(obj: Any, prop_names: Iterable[str], value: Any) -> bool:
    """Set an Unreal editor property, trying several names. Says so (once per class and property) when Unreal takes none of them."""
    if obj is None or value is None:
        return False
    errors = []
    for name in prop_names:
        try:
            try:
                if type(value) in (bool, int, float, str) and obj.get_editor_property(name) == value:
                    return True                          # unchanged: setting it anyway would rebuild a texture or mesh for nothing
            except Exception as exc:
                errors.append(f"{name} cannot be read: {exc}")
            obj.set_editor_property(name, value)
            return True
        except Exception as exc:
            errors.append(f"{name}: {exc}")
    _once(f"Unreal did not accept {type(obj).__name__}.{'/'.join(prop_names)}: {'; '.join(errors)[:300]}")
    return False


def _sub_object(obj: Any, name: str) -> Any:
    """A nested settings object (read-only property that holds an editable object)."""
    try:
        return obj.get_editor_property(name)
    except Exception as exc:
        _once(f"{type(obj).__name__}.{name} cannot be read: {exc}")
        return None


def _asset_exists(asset_path: str) -> bool:
    return bool(asset_path) and bool(unreal.EditorAssetLibrary.does_asset_exist(asset_path))


def _load(asset_path: Optional[str]) -> Any:
    """The asset, or None when there is none."""
    return unreal.EditorAssetLibrary.load_asset(asset_path) if asset_path and _asset_exists(asset_path) else None


def _ensure_directory(content_dir: str) -> None:
    if not unreal.EditorAssetLibrary.does_directory_exist(content_dir):
        if not unreal.EditorAssetLibrary.make_directory(content_dir):
            _warn(f"Could not make the content folder {content_dir}")


def _save_folder(content_dir: str) -> None:
    """Save as we go: a crash later in the run then costs only the item in progress."""
    if unreal.EditorAssetLibrary.does_directory_exist(content_dir):
        if not unreal.EditorAssetLibrary.save_directory(content_dir, True, True):
            _warn(f"Unreal could not save everything under {content_dir} (is a file open or read-only?)")


def _sanitize_asset_name(name: str) -> str:
    """Sanitize a filename stem to a valid Unreal asset name."""
    out = []
    for ch in name:
        if ch.isalnum() or ch == "_":
            out.append(ch)
        else:
            out.append("_")
    cleaned = "".join(out).strip("_")
    return cleaned or "Asset"


# ---------------------------------------------------------------------------
# Mesh / glTF import (Interchange, the importer Unreal 5.8 uses for .glb)
# ---------------------------------------------------------------------------

def _glb_info(path: str) -> Dict[str, Any]:
    """What the file holds, read from its JSON header: material names, see-through ones, morph targets, root node."""
    with open(path, "rb") as f:
        head = f.read(20)
        if len(head) < 20 or head[:4] != b"glTF":
            raise ValueError("not a binary glTF file")
        gltf = json.loads(f.read(struct.unpack("<I", head[12:16])[0]))
    mats = gltf.get("materials", [])
    see_through = [
        str(m.get("name", "")) for m in mats
        if m.get("alphaMode") == "BLEND" or "KHR_materials_transmission" in m.get("extensions", {}) or str(m.get("name", "")).lower().split("_")[-1] == "clear"
    ]
    prims = [p for m in gltf.get("meshes", []) for p in m.get("primitives", [])]
    return {
        "materials": [str(m.get("name", "")) for m in mats],
        "see_through": see_through,
        "morphs": any(p.get("targets") for p in prims),
        "meshes": len(gltf.get("meshes", [])),
        "nodes": [str(n.get("name", "")) for n in gltf.get("nodes", [])],
    }


def _build_interchange_pipeline(
    import_morph_targets: bool = False,
    enable_nanite: bool = False,
    combine_meshes: bool = True,
    asset_name: str = "",
    import_materials: bool = True,
    reuse_materials: bool = True,
) -> Any:
    """Epic's generic asset pipeline with our settings (property names: Python API 5.8, InterchangeGenericAssetsPipeline and its parts)."""
    pipeline = unreal.new_object(unreal.InterchangeGenericAssetsPipeline)
    _set_prop_any(pipeline, ("reimport_strategy",), _enum_attr(getattr(unreal, "ReimportStrategyFlags", None), "APPLY_PIPELINE_PROPERTIES"))
    _set_prop_any(pipeline, ("use_source_name_for_asset",), False)
    if asset_name:
        _set_prop_any(pipeline, ("asset_name",), asset_name)       # used "if there is only one asset and one source"
    # /Game/.../<name> exactly: no extra "StaticMeshes" or "Scene" folders
    _set_prop_any(pipeline, ("asset_type_sub_folders",), False)
    _set_prop_any(pipeline, ("scene_name_sub_folder",), False)

    common = _sub_object(pipeline, "common_meshes_properties")
    force = getattr(unreal, "InterchangeForceMeshType", None)
    # The walls' colour is in COLOR_0. Without this Unreal keeps no vertex colours of ours.
    _set_prop_any(common, ("vertex_color_import_option",), _enum_attr(getattr(unreal, "InterchangeVertexColorImportOption", None), "IVCIO_REPLACE"))
    _set_prop_any(common, ("bake_meshes",), True)
    _set_prop_any(common, ("keep_sections_separate",), False)
    if import_morph_targets:
        # body.glb carries crash / widebody morph targets but no skin, so Unreal sees a STATIC mesh and would drop the morph targets.
        _set_prop_any(common, ("convert_statics_with_morph_targets_to_skeletals",), True)
        _set_prop_any(common, ("force_all_mesh_as_type",), _enum_attr(force, "IFMT_SKELETAL_MESH"))
        _set_prop_any(common, ("single_bone_skeleton",), True)     # one bone at the origin: one mesh, not one per node
        _set_prop_any(common, ("import_sockets",), True)
    else:
        _set_prop_any(common, ("convert_statics_with_morph_targets_to_skeletals",), False)
        _set_prop_any(common, ("force_all_mesh_as_type",), _enum_attr(force, "IFMT_NONE"))

    mesh = _sub_object(pipeline, "mesh_pipeline")
    behaviour = getattr(unreal, "InterchangeCombineStaticMeshesBehavior", None)
    _set_prop_any(mesh, ("combine_static_meshes_behavior",), _enum_attr(behaviour, "ALL" if combine_meshes else "DO_NOT_COMBINE"))
    _set_prop_any(mesh, ("import_static_meshes",), True)           # stays on for bodies too: a static body is better than none
    _set_prop_any(mesh, ("import_skeletal_meshes",), import_morph_targets)
    _set_prop_any(mesh, ("import_morph_targets",), import_morph_targets)
    if import_morph_targets:
        _set_prop_any(mesh, ("merge_morph_targets_with_same_name",), True)
        _set_prop_any(mesh, ("create_physics_asset",), False)
    _set_prop_any(mesh, ("build_nanite",), enable_nanite)
    _set_prop_any(mesh, ("generate_lightmap_u_vs",), False)
    # Cars and street furniture collide by their own simple shapes in C++; the ground is the deck or the landscape.
    _set_prop_any(mesh, ("collision",), False)

    _set_prop_any(_sub_object(pipeline, "animation_pipeline"), ("import_animations",), False)

    material = _sub_object(pipeline, "material_pipeline")
    _set_prop_any(material, ("import_materials",), import_materials)
    # Hundreds of pieces share a few materials: take the one already imported into this folder instead of making it again.
    _set_prop_any(material, ("reuse_existing_materials",), reuse_materials)
    _set_prop_any(material, ("search_location",), _enum_attr(getattr(unreal, "InterchangeMaterialSearchLocation", None), "LOCAL"))
    if material is not None:
        _set_prop_any(_sub_object(material, "texture_pipeline"), ("import_textures",), import_materials)
    return pipeline


def _pipeline_stack(pipeline: Any) -> Any:
    """The generic pipeline followed by Epic's glTF pipeline, as in the project's default glTF stack."""
    stack = unreal.InterchangePipelineStackOverride()
    stack.add_pipeline(pipeline)
    gltf = _load(GLTF_PIPELINE)
    if gltf is not None:
        stack.add_pipeline(gltf)
    else:
        _once(f"{GLTF_PIPELINE} not found: glTF materials may come out simpler (is the Interchange plugin on?)")
    return stack


def _import_by_manager(source_file: str, dest_path: str, asset_name: str, stack: Any) -> List[Any]:
    manager = unreal.InterchangeManager.get_interchange_manager_scripted()
    source = unreal.InterchangeManager.create_source_data(source_file)
    if source is None or not manager.can_translate_source_data(source):
        raise RuntimeError("Interchange cannot read this file type (plugin Interchange off, or the glTF importer switched off)")
    params = unreal.ImportAssetParameters()
    params.set_editor_property("is_automated", True)
    params.set_editor_property("replace_existing", True)
    params.set_editor_property("destination_name", asset_name)
    params.set_editor_property("override_pipelines", stack.get_editor_property("override_pipelines"))
    return list(manager.import_asset(dest_path, source, params) or [])


def _import_by_task(source_file: str, dest_path: str, asset_name: str, options: Any = None, factory: Any = None) -> List[Any]:
    task = unreal.AssetImportTask()
    task.set_editor_property("filename", source_file)
    task.set_editor_property("destination_path", dest_path)
    task.set_editor_property("destination_name", asset_name)
    task.set_editor_property("replace_existing", True)
    task.set_editor_property("automated", True)
    task.set_editor_property("async_", False)
    task.set_editor_property("save", False)
    if options is not None:
        task.set_editor_property("options", options)
    if factory is not None:
        task.set_editor_property("factory", factory)
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    return list(task.get_objects() or [])


def _is_mesh(obj: Any) -> bool:
    return isinstance(obj, (unreal.StaticMesh, unreal.SkeletalMesh))


def _package_path(obj: Any) -> str:
    return obj.get_path_name().split(".")[0]


def _take_imported_mesh(objects: List[Any], new_paths: List[str], asset_path: str) -> bool:
    """Is the mesh at the path the data tables and Blueprints point at? If the importer chose another name, rename it."""
    meshes = [o for o in objects if _is_mesh(o)]
    if not meshes:                                       # some builds report nothing back: look at what is new in the folder
        meshes = [o for o in (_load(p) for p in new_paths) if _is_mesh(o)]
    if not meshes:
        return False
    if any(_package_path(m) == asset_path for m in meshes):
        if len(meshes) > 1:
            _warn(f"{asset_path}: the file became {len(meshes)} meshes ({', '.join(m.get_name() for m in meshes[:5])}); only the one with the right name is used")
        return True
    found = _package_path(meshes[0])
    if _asset_exists(asset_path):
        unreal.EditorAssetLibrary.delete_asset(asset_path)               # the older import this one replaces
    if not unreal.EditorAssetLibrary.rename_asset(found, asset_path):
        raise RuntimeError(f"the mesh came in as {found} and could not be renamed to {asset_path}")
    _log(f"  Renamed {found} -> {asset_path}")
    if len(meshes) > 1:
        _warn(f"{asset_path}: the file became {len(meshes)} meshes ({', '.join(m.get_name() for m in meshes[:5])}); only the first is used")
    return True


def _add_static_sockets(mesh: Any, sockets: Dict[str, List[float]]) -> None:
    for name, loc in sockets.items():
        if mesh.find_socket(name) is not None:
            continue
        sock = unreal.StaticMeshSocket(outer=mesh)
        sock.set_editor_property("socket_name", name)
        sock.set_editor_property("relative_location", unreal.Vector(float(loc[0]), float(loc[1]), float(loc[2])))
        mesh.add_socket(sock)


def _has_skeletal_socket(mesh: Any, name: str) -> bool:
    found = mesh.find_socket_and_index(name)
    return bool(found) and (found[0] if isinstance(found, tuple) else found) is not None


def _add_skeletal_sockets(mesh: Any, sockets: Dict[str, List[float]]) -> None:
    """The documentation makes SkeletalMeshSocket.socket_name read-only, so: add a nameless socket, then rename it on the mesh."""
    missing = [n for n in sockets if not _has_skeletal_socket(mesh, n)]
    if not missing:
        return
    pose = unreal.AnimPoseExtensions.get_reference_pose(mesh.get_editor_property("skeleton"))
    bones = list(unreal.AnimPoseExtensions.get_bone_names(pose))
    if not bones:
        raise RuntimeError("the skeleton has no bones")
    for name in missing:
        loc = sockets[name]
        sock = unreal.SkeletalMeshSocket(outer=mesh)
        old = str(sock.get_editor_property("socket_name"))
        mesh.add_socket(sock, False)
        sock.set_socket_parent(mesh, bones[0])
        sock.set_socket_local_transform(unreal.Transform(location=unreal.Vector(float(loc[0]), float(loc[1]), float(loc[2]))))
        if not mesh.rename_socket(old, name):
            mesh.remove_socket(old)
            raise RuntimeError(f"a new socket could not be named {name}")


def _post_process_imported_mesh(
    asset_path: str,
    enable_nanite: bool = False,
    sockets_ue_cm: Optional[Dict[str, List[float]]] = None,
) -> None:
    """Apply post-import Nanite toggle and ensure standardized OpenGrid sockets exist on body mesh."""
    asset = _load(asset_path)
    if asset is None:
        return
    sockets = {str(n): v for n, v in (sockets_ue_cm or {}).items() if isinstance(v, (list, tuple)) and len(v) >= 3}
    static = isinstance(asset, unreal.StaticMesh)

    if enable_nanite and static:
        try:
            meshes = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem)
            nanite = meshes.get_nanite_settings(asset)
            if not nanite.get_editor_property("enabled"):
                nanite.set_editor_property("enabled", True)
                meshes.set_nanite_settings(asset, nanite, True)
        except Exception as exc:
            _warn(f"Could not switch Nanite on for {asset_path}: {exc}")

    if sockets:
        try:
            (_add_static_sockets if static else _add_skeletal_sockets)(asset, sockets)
        except Exception as exc:
            _warn(f"{asset_path}: could not add the sockets ({exc})")
        lost = [n for n in sockets if (asset.find_socket(n) is None if static else not _has_skeletal_socket(asset, n))]
        if lost:
            _warn(f"{asset_path}: {len(lost)} of {len(sockets)} sockets are missing ({', '.join(lost[:4])} ...): wings and exhaust smoke would sit at the car's origin. "
                  "Positions are in the car's manifest.json (sockets_ue_cm)")


def _import_state(did_import: bool, asset_path: str) -> str:
    """Log label for the result of _import_glb_mesh: imported now, already there, or (a real problem) not created."""
    if did_import:
        return "imported"
    return "exists" if _asset_exists(asset_path) else "MISSING: import failed"


def _connect(from_expression: Any, output: str, to_expression: Any, pin: str) -> None:
    """Connect two material nodes; a pin with another name in this build is looked up, and a failure is a problem, not silence."""
    mel = unreal.MaterialEditingLibrary
    if mel.connect_material_expressions(from_expression, output, to_expression, pin):
        return
    pins = [str(p) for p in mel.get_material_expression_input_names(to_expression)]
    for other in pins:
        if other.replace(" ", "").lower().startswith(pin.replace(" ", "").lower()) and mel.connect_material_expressions(from_expression, output, to_expression, other):
            return
    _warn(f"Material node {type(to_expression).__name__} has no input '{pin}' (it has: {', '.join(pins)})")


def _connect_result(from_expression: Any, output: str, material_property: Any) -> None:
    if not unreal.MaterialEditingLibrary.connect_material_property(from_expression, output, material_property):
        _warn(f"Could not connect {type(from_expression).__name__} '{output}' to the material's {material_property}")


def _use_material_with(mat: Any, *usages: str) -> None:
    """Without these flags Unreal draws the default grey material on instanced, Nanite or deforming meshes in a packaged game."""
    mel = unreal.MaterialEditingLibrary
    for usage in usages:
        value = _enum_attr(unreal.MaterialUsage, f"MATUSAGE_{usage}")
        if value is not None:
            mel.set_base_material_usage(mat, value, True)
            if not mel.has_material_usage(mat, value):
                _warn(f"{mat.get_name()}: Unreal did not switch on the usage {usage}")


def _facade_piece_master() -> Optional[str]:
    """The pieces' own stone: the instance's custom data 1..3 is the colour of the wall it stands on."""

    def build(mat: Any) -> None:
        mel = unreal.MaterialEditingLibrary
        col = mel.create_material_expression(mat, unreal.MaterialExpressionPerInstanceCustomData3Vector, -420, -120)
        _set_prop_any(col, ("data_index",), 1)
        _set_prop_any(col, ("const_default_value",), unreal.LinearColor(0.5, 0.45, 0.38, 1.0))
        _use_material_with(mat, "INSTANCED_STATIC_MESHES", "NANITE")
        _connect_result(col, "", unreal.MaterialProperty.MP_BASE_COLOR)
        rough = mel.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -420, 80)
        rough.set_editor_property("parameter_name", "Roughness")
        rough.set_editor_property("default_value", 0.82)
        _connect_result(rough, "", unreal.MaterialProperty.MP_ROUGHNESS)

    return _create_master_material(f"{CONTENT_ROOT}/Materials", "M_OG_Facade_Piece", build, False)


def _facade_wall_materials(cities_root: str, force_reimport: bool) -> Dict[str, str]:
    """Wall materials by slot: scanned light and dark (tools/ue5/build_facade_textures.py) x the building's vertex colour, UVs in metres."""
    folder = os.path.join(cities_root, "_shared", "walls")
    info_path = os.path.join(folder, "walls.json")
    info: Dict[str, Any] = {"gain": 0.4, "walls": {}}
    if os.path.isfile(info_path):
        with open(info_path, "r", encoding="utf-8") as f:
            info = json.load(f)
    else:
        _once("Wall textures are not built (run tools/ue5/build_facade_textures.py in Blender): walls stay plain colours")
    dest = f"{CITIES_CONTENT_ROOT}/_shared/Walls"
    maps = (("BaseColor", "basecolor"), ("Normal", "normal"), ("ORM", "orm"))
    textures: Dict[str, Dict[str, str]] = {}
    for wall in info["walls"]:
        found: Dict[str, str] = {}
        for name, kind in maps:
            _, path = _import_texture_file(os.path.join(folder, f"{wall}_{name}.png"), dest, f"T_{wall}_{name}", force_reimport)
            if _asset_exists(path):
                _configure_texture_asset(path, kind)
                found[name] = path
        if len(found) == len(maps):
            textures[wall] = found
        else:
            _warn(f"Wall '{wall}': {len(maps) - len(found)} of its pictures are missing, it stays a plain colour")
    mel = unreal.MaterialEditingLibrary

    def build_plain(mat: Any) -> None:
        col = mel.create_material_expression(mat, unreal.MaterialExpressionVertexColor, -420, -120)
        _connect_result(col, "", unreal.MaterialProperty.MP_BASE_COLOR)
        _use_material_with(mat, "NANITE")

    def build(mat: Any) -> None:
        uv = mel.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -1100, 0)
        scale = mel.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -1100, 160)
        scale.set_editor_property("parameter_name", "RepeatsPerMetre")
        scale.set_editor_property("default_value", unreal.LinearColor(0.5, 0.5, 0.0, 0.0))
        rg = mel.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -940, 160)
        for channel, on in (("r", True), ("g", True), ("b", False), ("a", False)):
            rg.set_editor_property(channel, on)
        _connect(scale, "", rg, "")
        at = mel.create_material_expression(mat, unreal.MaterialExpressionMultiply, -800, 40)
        _connect(uv, "", at, "A")
        _connect(rg, "", at, "B")
        samples = {}
        first = next(iter(textures.values()))
        types = {"BaseColor": "SAMPLERTYPE_COLOR", "Normal": "SAMPLERTYPE_NORMAL", "ORM": "SAMPLERTYPE_MASKS"}
        for k, (name, _) in enumerate(maps):
            smp = mel.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -600, -260 + 260 * k)
            smp.set_editor_property("parameter_name", name)
            smp.set_editor_property("texture", _load(first[name]))
            smp.set_editor_property("sampler_type", getattr(unreal.MaterialSamplerType, types[name]))     # after the texture, which sets its own
            _connect(at, "", smp, "UVs")
            samples[name] = smp
        tint = mel.create_material_expression(mat, unreal.MaterialExpressionVertexColor, -600, -460)
        lit = mel.create_material_expression(mat, unreal.MaterialExpressionMultiply, -300, -320)
        _connect(tint, "", lit, "A")
        _connect(samples["BaseColor"], "RGB", lit, "B")
        gain = mel.create_material_expression(mat, unreal.MaterialExpressionMultiply, -140, -320)
        gain.set_editor_property("const_b", 1.0 / float(info["gain"]))
        _connect(lit, "", gain, "A")
        _connect_result(gain, "", unreal.MaterialProperty.MP_BASE_COLOR)
        _connect_result(samples["Normal"], "RGB", unreal.MaterialProperty.MP_NORMAL)
        _connect_result(samples["ORM"], "R", unreal.MaterialProperty.MP_AMBIENT_OCCLUSION)
        _connect_result(samples["ORM"], "G", unreal.MaterialProperty.MP_ROUGHNESS)
        _use_material_with(mat, "NANITE")

    plain = _create_master_material(f"{CONTENT_ROOT}/Materials", "M_OG_Facade_Plain", build_plain, False)
    slots = {k: plain for k in ("wall_brick", "wall_stone", "wall_plaster", "wall_panel", "monument", "roof") if plain}
    if not textures:
        return slots
    master = _create_master_material(f"{CONTENT_ROOT}/Materials", "M_OG_Facade_Wall", build, force_reimport)
    parent = _load(master)
    if parent is None:
        return slots
    for wall, maps_of in textures.items():
        path = f"{dest}/MI_Wall_{wall}"
        if path not in REPORT.done and (force_reimport or not _asset_exists(path)):
            try:
                mi = _create_or_load(f"MI_Wall_{wall}", dest, unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())
                mel.set_material_instance_parent(mi, parent)
                w, h = info["walls"][wall]["metres"]
                ok = mel.set_material_instance_vector_parameter_value(mi, "RepeatsPerMetre", unreal.LinearColor(1.0 / w, 1.0 / h, 0.0, 0.0))
                for name, tex in maps_of.items():
                    ok = mel.set_material_instance_texture_parameter_value(mi, name, _load(tex)) and ok
                mel.update_material_instance(mi)
                if not ok:
                    _warn(f"{path}: Unreal did not take every parameter, this wall may show another wall's picture")
                REPORT.done.add(path)
            except Exception as exc:
                _warn(f"Could not create wall material {path}: {exc}")
                continue
        slots[f"wall_{wall}"] = path
    if "wall_stone" in slots:
        slots["monument"] = slots["wall_stone"]
    return slots


def _set_slot_materials(mesh_path: str, slots: Tuple[str, ...], mat_path: Optional[str]) -> int:
    """Give the named material slots of a static mesh the material; Interchange keeps the glTF names, sometimes with a prefix."""
    mesh, mat = _load(mesh_path), _load(mat_path)
    if mesh is None or mat is None:
        return 0
    count = 0
    for i, sm in enumerate(mesh.get_editor_property("static_materials")):
        slot = str(sm.get_editor_property("material_slot_name")).lower()
        if any(slot == s or slot.endswith("_" + s) for s in slots):
            mesh.set_material(i, mat)
            count += 1
    return count


def _import_city_facades(cities_root: str, city_id: str, force_reimport: bool) -> Optional[Dict[str, Any]]:
    """Buildings (tools/ue5/export_facades_for_ue.mjs): walls with real openings, the pieces on them, the furnished rooms behind."""
    folder = os.path.join(cities_root, city_id, "facades")
    index_path = os.path.join(folder, "index.json")
    if not os.path.isfile(index_path):
        return None
    with open(index_path, "r", encoding="utf-8") as f:
        index = json.load(f)
    with open(os.path.join(folder, "pieces.json"), "r", encoding="utf-8") as f:
        need = json.load(f)
    wall_mats, piece_mat = _facade_wall_materials(cities_root, force_reimport), _facade_piece_master()
    plain = f"{CONTENT_ROOT}/Materials/M_OG_Facade_Plain"
    glass = f"{CONTENT_ROOT}/Materials/M_OG_Glass_Laminated"
    for slot in index.get("slots", []):                  # slots with no material of their own here (roofs) still show their own colour
        wall_mats.setdefault(slot, plain)
    dest = f"{CITIES_CONTENT_ROOT}/{city_id}/Facades"
    walls: Dict[str, str] = {}
    meshes: Dict[str, str] = {}
    missing: List[str] = []
    for tile in index["tiles"]:
        src = os.path.join(folder, f"walls_{tile}.glb")
        # every slot gets one of our materials below, so the file's own are not imported
        did, path = _import_glb_mesh(src, f"{dest}/Walls", f"walls_{tile}", enable_nanite=True, force_reimport=force_reimport, import_materials=False)
        if not _asset_exists(path):
            continue
        walls[tile] = path
        if did and not sum(_set_slot_materials(path, (slot,), mat_path) for slot, mat_path in wall_mats.items()):
            _warn(f"{path}: none of its material slots has a name we know, the walls stay grey. Slots: "
                  + ", ".join(str(m.get_editor_property("material_slot_name")) for m in _load(path).get_editor_property("static_materials")))
    for name in need["pieces"]:
        src = os.path.join(folder, f"{name}.glb")
        if not os.path.isfile(src):
            missing.append(name)
            continue
        did, path = _import_glb_mesh(src, f"{dest}/Pieces", name, enable_nanite=True, force_reimport=force_reimport)
        if _asset_exists(path):
            meshes[name] = path
        if did:
            _set_slot_materials(path, ("wall",), piece_mat)
            _set_slot_materials(path, ("clear",), glass)
    for kind in need["rooms"]:
        src = os.path.join(cities_root, "_shared", "rooms", f"{kind}.glb")
        if not os.path.isfile(src):
            missing.append(f"room_{kind}")
            continue
        did, path = _import_glb_mesh(src, f"{CITIES_CONTENT_ROOT}/_shared/Rooms", f"room_{kind}", enable_nanite=True, force_reimport=force_reimport)
        if _asset_exists(path):
            meshes[f"room_{kind}"] = path
    if missing:
        _warn(f"[{city_id}] {len(missing)} facade meshes are not built yet ({', '.join(missing[:4])} ...): run facade_kit.py -- ue {city_id} and shop_rooms.py -- ue")
    _save_folder(CITIES_CONTENT_ROOT)
    _log(f"  [{city_id}] Buildings: {len(walls)}/{len(index['tiles'])} wall tiles, {len(meshes)}/{len(need['pieces']) + len(need['rooms'])} pieces and rooms")
    return {"folder": folder, "walls": walls, "meshes": meshes}


def _import_glb_mesh(
    source_file: str,
    dest_path: str,
    dest_name: str,
    import_morph_targets: bool = False,
    enable_nanite: bool = False,
    combine_meshes: bool = True,
    force_reimport: bool = False,
    sockets_ue_cm: Optional[Dict[str, List[float]]] = None,
    import_materials: bool = True,
) -> Tuple[bool, str]:
    """Import a single .glb as one mesh asset. Never raises: returns (imported now, asset path) and records what went wrong."""
    asset_name = _sanitize_asset_name(dest_name)
    asset_path = f"{dest_path}/{asset_name}"
    if asset_path in REPORT.done or (not force_reimport and _asset_exists(asset_path)):
        return False, asset_path
    try:
        info = _glb_info(source_file)
        _ensure_directory(dest_path)
        morphs = import_morph_targets and info["morphs"]
        # Epic: Nanite draws only opaque and masked materials; glass on a Nanite mesh gets the default grey material.
        nanite = enable_nanite and not info["see_through"]
        if enable_nanite and not nanite:
            _once(f"  {asset_name}: not Nanite, it has see-through materials ({', '.join(info['see_through'][:3])})", is_problem=False)
        stack = _pipeline_stack(_build_interchange_pipeline(morphs, nanite, combine_meshes, asset_name, import_materials, not force_reimport))
        before = set(unreal.EditorAssetLibrary.list_assets(dest_path, False, False))
        tried: List[str] = []
        ways: Tuple[Tuple[str, Callable[[], List[Any]]], ...] = (
            ("Interchange", lambda: _import_by_manager(source_file, dest_path, asset_name, stack)),
            ("import task with our options", lambda: _import_by_task(source_file, dest_path, asset_name, stack)),
            ("import task with the project's options", lambda: _import_by_task(source_file, dest_path, asset_name)),
        )
        for k, (label, way) in enumerate(ways):
            try:
                objects = way()
                fresh = sorted(set(unreal.EditorAssetLibrary.list_assets(dest_path, False, False)) - before)
                if _take_imported_mesh(objects, fresh, asset_path):
                    if k:
                        _once(f"Imported by the fallback '{label}' because: {'; '.join(tried)}. Vertex colours, morph targets or combined parts may be missing")
                    break
                tried.append(f"{label}: no mesh came out")
            except Exception as exc:
                tried.append(f"{label}: {type(exc).__name__}: {exc}")
        else:
            _warn(f"Import of {source_file} did not create {asset_path}: {'; '.join(tried)}")
            return False, asset_path
        REPORT.done.add(asset_path)
        mesh = _load(asset_path)
        if morphs and not isinstance(mesh, unreal.SkeletalMesh):
            _warn(f"{asset_path} came in as {type(mesh).__name__}, not as a SkeletalMesh: it shows, but it cannot dent")
        elif morphs and not mesh.get_all_morph_target_names():
            _warn(f"{asset_path} has no morph targets: it shows, but it cannot dent")
        elif not morphs and not isinstance(mesh, unreal.StaticMesh):
            _warn(f"{asset_path} came in as {type(mesh).__name__}, a StaticMesh was expected: the Blueprint cannot use it")
        _post_process_imported_mesh(asset_path, enable_nanite=nanite, sockets_ue_cm=sockets_ue_cm)
        return True, asset_path
    except Exception as exc:
        _warn(f"Import of {source_file} failed: {type(exc).__name__}: {exc}")
        return asset_path in REPORT.done, asset_path


# ---------------------------------------------------------------------------
# Step 1: Import the cars + modular parts
# ---------------------------------------------------------------------------

def _discover_cars(repo_root: str, only_cars: Optional[List[str]]) -> List[str]:
    catalog_path = os.path.join(repo_root, "data", "cars", "catalog.json")
    car_ids: List[str] = []
    if os.path.isfile(catalog_path):
        with open(catalog_path, "r", encoding="utf-8") as f:
            catalog = json.load(f)
        car_ids = [c["id"] for c in catalog.get("cars", []) if "id" in c]
    else:
        import_root = os.path.join(repo_root, "ue5", "Import")
        if os.path.isdir(import_root):
            car_ids = sorted(
                d
                for d in os.listdir(import_root)
                if d not in ("Cities", "Audio") and not d.startswith(("_", ".")) and os.path.isdir(os.path.join(import_root, d))
            )

    if only_cars is not None:
        wanted = {c.lower() for c in only_cars}
        car_ids = [c for c in car_ids if c.lower() in wanted]
    return car_ids


def _import_car(repo_root: str, car_id: str, use_nanite: bool, force_reimport: bool, stats: Dict[str, int]) -> None:
    """One car's body, wheels, calipers, stock wing and parts -> /Game/OpenGrid/Cars/<id>/"""
    car_dir = os.path.join(repo_root, "ue5", "Import", car_id)
    if not os.path.isdir(car_dir):
        _warn(f"Skipping {car_id}: missing {car_dir} (run `node tools/ue5/export_cars_for_ue.mjs` first).")
        return

    stats["cars"] += 1
    car_dest = f"{CARS_CONTENT_ROOT}/{car_id}"
    parts_dest = f"{car_dest}/Parts"

    # Load manifest for UE sockets if present
    sockets_ue_cm: Optional[Dict[str, List[float]]] = None
    manifest_path = os.path.join(car_dir, "manifest.json")
    if os.path.isfile(manifest_path):
        try:
            with open(manifest_path, "r", encoding="utf-8") as mf:
                manifest = json.load(mf)
            sockets_ue_cm = manifest.get("sockets_ue_cm")
        except Exception as exc:
            _warn(f"Could not parse {manifest_path}: {exc}")

    # Body mesh: nanite_hero.glb when OG_USE_NANITE=1 and present, else body.glb with bImportMorphTargets=True
    nanite_glb = os.path.join(car_dir, "nanite_hero.glb")
    body_glb = os.path.join(car_dir, "body.glb")
    if use_nanite and os.path.isfile(nanite_glb):
        did_import, asset_path = _import_glb_mesh(
            source_file=nanite_glb,
            dest_path=car_dest,
            dest_name="nanite_hero",
            import_morph_targets=False,
            enable_nanite=True,
            combine_meshes=True,
            force_reimport=force_reimport,
            sockets_ue_cm=sockets_ue_cm,
        )
        _log(f"  [{car_id}] Nanite hero body -> {asset_path} ({_import_state(did_import, asset_path)})")
        stats["bodies" if did_import else "skipped"] += 1
    elif os.path.isfile(body_glb):
        did_import, asset_path = _import_glb_mesh(
            source_file=body_glb,
            dest_path=car_dest,
            dest_name="body",
            import_morph_targets=True,
            enable_nanite=False,
            combine_meshes=True,
            force_reimport=force_reimport,
            sockets_ue_cm=sockets_ue_cm,
        )
        _log(f"  [{car_id}] Body (morph targets) -> {asset_path} ({_import_state(did_import, asset_path)})")
        stats["bodies" if did_import else "skipped"] += 1
    else:
        _warn(f"  [{car_id}] Missing body.glb in {car_dir}")

    # Wheels & calipers
    for corner in WHEELS:
        wheel_glb = os.path.join(car_dir, f"wheel_{corner}.glb")
        if os.path.isfile(wheel_glb):
            did_import, _ = _import_glb_mesh(
                source_file=wheel_glb,
                dest_path=car_dest,
                dest_name=f"wheel_{corner}",
                import_morph_targets=False,
                enable_nanite=use_nanite,
                combine_meshes=True,
                force_reimport=force_reimport,
            )
            stats["wheels" if did_import else "skipped"] += 1

        caliper_glb = os.path.join(car_dir, f"caliper_{corner}.glb")
        if os.path.isfile(caliper_glb):
            did_import, _ = _import_glb_mesh(
                source_file=caliper_glb,
                dest_path=car_dest,
                dest_name=f"caliper_{corner}",
                import_morph_targets=False,
                enable_nanite=use_nanite,
                combine_meshes=True,
                force_reimport=force_reimport,
            )
            stats["calipers" if did_import else "skipped"] += 1

    # Optional stock wing
    wing_glb = os.path.join(car_dir, "stock_wing.glb")
    if os.path.isfile(wing_glb):
        did_import, _ = _import_glb_mesh(
            source_file=wing_glb,
            dest_path=car_dest,
            dest_name="stock_wing",
            import_morph_targets=False,
            enable_nanite=use_nanite,
            combine_meshes=True,
            force_reimport=force_reimport,
        )
        stats["wings" if did_import else "skipped"] += 1

    # Modular aftermarket parts (parts/*.glb)
    parts_dir = os.path.join(car_dir, "parts")
    if os.path.isdir(parts_dir):
        part_files = sorted(f for f in os.listdir(parts_dir) if f.lower().endswith(".glb"))
        for part_file in part_files:
            part_stem = os.path.splitext(part_file)[0]
            did_import, _ = _import_glb_mesh(
                source_file=os.path.join(parts_dir, part_file),
                dest_path=parts_dest,
                dest_name=part_stem,
                import_morph_targets=False,
                enable_nanite=use_nanite,
                combine_meshes=True,
                force_reimport=force_reimport,
            )
            stats["parts" if did_import else "skipped"] += 1


def step_import_cars(
    repo_root: str,
    only_cars: Optional[List[str]],
    use_nanite: bool,
    force_reimport: bool,
) -> Dict[str, int]:
    stats = {"cars": 0, "bodies": 0, "wheels": 0, "calipers": 0, "wings": 0, "parts": 0, "skipped": 0}
    car_ids = _discover_cars(repo_root, only_cars)
    if not car_ids:
        _warn("No cars matched for import (check data/cars/catalog.json or OG_ONLY_CAR).")
        return stats

    _log(f"Step 1/10: Importing {len(car_ids)} car(s) (OG_USE_NANITE={int(use_nanite)})...")

    for car_id in car_ids:
        try:
            _import_car(repo_root, car_id, use_nanite, force_reimport, stats)
        except Exception as exc:
            _error(f"[{car_id}] stopped: {type(exc).__name__}: {exc}")
        _save_folder(f"{CARS_CONTENT_ROOT}/{car_id}")

    _log(
        f"Step 1/10 done: {stats['cars']} cars | imported {stats['bodies']} bodies, "
        f"{stats['wheels']} wheels, {stats['calipers']} calipers, {stats['wings']} stock wings, "
        f"{stats['parts']} modular parts ({stats['skipped']} already there or failed)."
    )
    return stats


# ---------------------------------------------------------------------------
# Step 2: Import 4K PBR Kit texture packs & HDRIs
# ---------------------------------------------------------------------------

def _classify_kit_texture(filename: str) -> str:
    lower = filename.lower()
    ext = os.path.splitext(lower)[1]
    if ext in HDRI_EXTS:
        return "hdri"
    if any(tok in lower for tok in ("_normal", "_nrm", "_norm")):
        return "normal"
    if any(tok in lower for tok in ("_orm", "_arm", "_mask")):
        return "orm"
    if any(tok in lower for tok in ("_roughness", "_rough", "_metallic", "_metal", "_ao", "_occlusion", "_height", "_disp", "_bump")):
        return "linear_scalar"
    return "basecolor"


def _configure_texture_asset(asset_path: str, kind: str) -> None:
    tex = _load(asset_path)
    if tex is None:
        return

    tcs = getattr(unreal, "TextureCompressionSettings", None)
    tmgs = getattr(unreal, "TextureMipGenSettings", None)
    tg = getattr(unreal, "TextureGroup", None)

    if kind == "normal":
        _set_prop_any(tex, ("compression_settings",), _enum_attr(tcs, "TC_Normalmap", "TC_NORMALMAP"))
        _set_prop_any(tex, ("srgb",), False)
    elif kind == "orm":
        _set_prop_any(tex, ("compression_settings",), _enum_attr(tcs, "TC_Masks", "TC_MASKS"))
        _set_prop_any(tex, ("srgb",), False)
    elif kind == "linear_scalar":
        _set_prop_any(tex, ("compression_settings",), _enum_attr(tcs, "TC_Grayscale", "TC_GRAYSCALE", "TC_Default", "TC_DEFAULT"))
        _set_prop_any(tex, ("srgb",), False)
    elif kind == "hdri":
        _set_prop_any(tex, ("compression_settings",), _enum_attr(tcs, "TC_HDR"))
        _set_prop_any(tex, ("mip_gen_settings",), _enum_attr(tmgs, "TMGS_NoMipmaps", "TMGS_NO_MIPMAPS"))
        _set_prop_any(tex, ("srgb",), False)
        _set_prop_any(tex, ("lod_group",), _enum_attr(tg, "TEXTUREGROUP_Skybox", "TEXTUREGROUP_SKYBOX"))
    else:
        _set_prop_any(tex, ("compression_settings",), _enum_attr(tcs, "TC_Default", "TC_DEFAULT"))
        _set_prop_any(tex, ("srgb",), True)


def _import_texture_file(
    source_file: str,
    dest_path: str,
    dest_name: str,
    force_reimport: bool = False,
) -> Tuple[bool, str]:
    """Import one picture. Never raises: returns (imported now, asset path) and records what went wrong."""
    asset_name = _sanitize_asset_name(dest_name)
    asset_path = f"{dest_path}/{asset_name}"
    if asset_path in REPORT.done or (not force_reimport and _asset_exists(asset_path)):
        return False, asset_path
    if not os.path.isfile(source_file):
        _warn(f"Missing picture {source_file}")
        return False, asset_path
    try:
        _ensure_directory(dest_path)
        objects = _import_by_task(source_file, dest_path, asset_name)
        if not _asset_exists(asset_path) and objects:              # Interchange may ignore the task's name and use the file's
            found = _package_path(objects[0])
            if unreal.EditorAssetLibrary.rename_asset(found, asset_path):
                _log(f"  Renamed {found} -> {asset_path}")
    except Exception as exc:
        _warn(f"Import of {source_file} failed: {type(exc).__name__}: {exc}")
        return False, asset_path
    if not _asset_exists(asset_path):
        _warn(f"Import of {source_file} did not create {asset_path}")
        return False, asset_path
    REPORT.done.add(asset_path)
    return True, asset_path


def step_import_kit(repo_root: str, skip_kit: bool, force_reimport: bool) -> Dict[str, int]:
    stats = {"packs": 0, "textures": 0, "hdris": 0, "skipped": 0}
    if skip_kit:
        _log("Step 2/10: Skipping 4K PBR Kit import (OG_SKIP_KIT=1).")
        return stats

    kit_root = os.path.join(repo_root, "ue5", "SourceArt", "Kit")
    if not os.path.isdir(kit_root):
        _warn(
            f"Step 2/10: {kit_root} not found. Run `node tools/assets/masters.mjs fetch` to download the 4K Kit masters."
        )
        return stats

    _log(f"Step 2/10: Importing 4K PBR texture packs & HDRIs from {kit_root} -> {KIT_CONTENT_ROOT}...")

    seen_packs = set()
    for dirpath, _, filenames in sorted(os.walk(kit_root)):
        image_files = sorted(
            f for f in filenames if os.path.splitext(f)[1].lower() in IMAGE_EXTS
        )
        if not image_files:
            continue

        rel_dir = os.path.relpath(dirpath, kit_root).replace("\\", "/")
        parts = [p for p in rel_dir.split("/") if p and p != "."]
        if parts:
            # Map materials/ -> Materials/, hdri/ -> HDRI/ for clean Unreal Content Browser structure
            if parts[0].lower() == "materials":
                parts[0] = "Materials"
            elif parts[0].lower() == "hdri":
                parts[0] = "HDRI"
            seen_packs.add("/".join(parts[:2]))
            dest_path = f"{KIT_CONTENT_ROOT}/{'/'.join(parts)}"
        else:
            dest_path = KIT_CONTENT_ROOT

        for filename in image_files:
            src = os.path.join(dirpath, filename)
            stem = os.path.splitext(filename)[0]
            kind = _classify_kit_texture(filename)
            did_import, asset_path = _import_texture_file(
                source_file=src,
                dest_path=dest_path,
                dest_name=stem,
                force_reimport=force_reimport,
            )
            # Always enforce PBR texture compression/sRGB even if asset already existed (idempotent repair)
            _configure_texture_asset(asset_path, kind)
            if did_import:
                if kind == "hdri":
                    stats["hdris"] += 1
                else:
                    stats["textures"] += 1
            else:
                stats["skipped"] += 1
        _save_folder(dest_path)

    stats["packs"] = len(seen_packs)
    _log(
        f"Step 2/10 done: {stats['packs']} packs | imported {stats['textures']} PBR maps, "
        f"{stats['hdris']} HDRIs ({stats['skipped']} already up to date)."
    )
    return stats


# ---------------------------------------------------------------------------
# Step 3: Import Tokyo Night 256x16 Color Grading LUT
# ---------------------------------------------------------------------------

def step_import_lut(repo_root: str, force_reimport: bool) -> Optional[str]:
    lut_src = os.path.join(repo_root, "data", "ue5", "TokyoNight_UE5_256x16.png")
    lut_asset_name = "TokyoNight_UE5_256x16"
    lut_asset_path = f"{POSTPROCESS_CONTENT_ROOT}/{lut_asset_name}"

    if not os.path.isfile(lut_src):
        _warn(
            f"Step 3/10: Missing {lut_src}. Run `python3 tools/ue5/generate_tokyo_night_lut.py` "
            "and re-run this importer to wire the Tokyo Night LUT."
        )
        return lut_asset_path if _asset_exists(lut_asset_path) else None

    _log(f"Step 3/10: Importing Tokyo Night 256x16 LUT -> {lut_asset_path}...")
    did_import, asset_path = _import_texture_file(
        source_file=lut_src,
        dest_path=POSTPROCESS_CONTENT_ROOT,
        dest_name=lut_asset_name,
        force_reimport=force_reimport,
    )

    tex = _load(asset_path)
    if tex is not None:
        tcs = getattr(unreal, "TextureCompressionSettings", None)
        tmgs = getattr(unreal, "TextureMipGenSettings", None)
        tg = getattr(unreal, "TextureGroup", None)

        # Exact UE5 Color Grading LUT import settings
        _set_prop_any(tex, ("compression_settings",), _enum_attr(tcs, "TC_HDR"))
        _set_prop_any(
            tex,
            ("lod_group",),
            _enum_attr(tg, "TEXTUREGROUP_ColorLookupTable", "TEXTUREGROUP_COLOR_LOOKUP_TABLE"),
        )
        _set_prop_any(
            tex,
            ("mip_gen_settings",),
            _enum_attr(tmgs, "TMGS_NoMipmaps", "TMGS_NO_MIPMAPS"),
        )
        _set_prop_any(tex, ("srgb",), True)
        _set_prop_any(tex, ("defer_compression",), False)
        _log(
            f"Step 3/10 done: {asset_path} ({'imported' if did_import else 'updated settings'}) "
            "[TC_HDR, TEXTUREGROUP_ColorLookupTable, TMGS_NoMipmaps, sRGB=True]."
        )
    else:
        _warn(f"Step 3/10: Failed to load LUT texture at {asset_path} after import.")
        return None
    return asset_path


# ---------------------------------------------------------------------------
# Step 4: Import Car & Parts UDataTable CSVs
# ---------------------------------------------------------------------------

def _find_row_struct(candidate_paths: Iterable[str]) -> Any:
    for path in candidate_paths:
        try:
            obj = unreal.load_object(None, path)
            if obj is not None:
                return obj
        except Exception as exc:
            _once(f"  {path}: {exc}", is_problem=False)      # expected for the names that are only a second guess
    return None


def _csv_row_count(csv_path: str) -> int:
    with open(csv_path, "r", encoding="utf-8-sig", newline="") as f:
        return max(0, sum(1 for row in csv.reader(f) if row) - 1)


def _import_csv_datatable(
    csv_path: str,
    dest_path: str,
    asset_name: str,
    row_struct_candidates: Iterable[str],
    force_reimport: bool = False,
) -> bool:
    if not os.path.isfile(csv_path):
        _warn(
            f"Missing {csv_path}. Run `node tools/ue5/generate_ue5_datatables.mjs` first."
        )
        return False

    target_asset = f"{dest_path}/{asset_name}"
    if not force_reimport and _asset_exists(target_asset):
        _log(f"  DataTable {target_asset} already exists (set OG_FORCE_REIMPORT=1 to reimport).")
        return True

    _ensure_directory(dest_path)
    row_struct = _find_row_struct(row_struct_candidates)

    if row_struct is None:
        _warn(
            f"No UScriptStruct/UserDefinedStruct found for {asset_name} "
            f"(checked: {', '.join(row_struct_candidates)}). "
            "Is the project's C++ compiled? The game code brings these row types."
        )
        return False

    rows = _csv_row_count(csv_path)
    try:
        table = _load(target_asset)
        if table is None:
            factory = unreal.DataTableFactory()
            factory.set_editor_property("struct", row_struct)
            table = _create_or_load(asset_name, dest_path, unreal.DataTable, factory)
        filled = table.fill_from_csv_file(csv_path, row_struct)
    except Exception as exc:
        filled = False
        _warn(f"DataTable {asset_name}: {type(exc).__name__}: {exc}; trying Unreal's CSV importer instead")
    if not filled:
        try:
            factory = unreal.CSVImportFactory()
            settings = factory.get_editor_property("automated_import_settings")
            settings.set_editor_property("import_type", unreal.CSVImportType.ECSV_DATA_TABLE)
            settings.set_editor_property("import_row_struct", row_struct)
            factory.set_editor_property("automated_import_settings", settings)
            _import_by_task(csv_path, dest_path, asset_name, factory=factory)
        except Exception as exc:
            _warn(f"DataTable {asset_name}: Unreal's CSV importer failed too: {type(exc).__name__}: {exc}")
    table = _load(target_asset)
    got = len(table.get_row_names()) if table is not None else 0
    if got != rows:
        _warn(f"DataTable {asset_name}: {got} rows in Unreal, {rows} in {csv_path} (the Output Log names the columns that do not fit)")
    _log(f"  DataTable {asset_name} -> {target_asset} ({got} rows)")
    return got > 0


def step_import_datatables(repo_root: str, force_reimport: bool) -> Dict[str, bool]:
    _log(f"Step 4/10: Importing the UE 5.8 DataTables into {DATA_CONTENT_ROOT}...")
    data_dir = os.path.join(repo_root, "data", "ue5")
    table_specs = [
        (
            "car_catalog",
            "car_catalog_dt.csv",
            "DT_CarCatalog",
            (
                "/Script/OpenGrid.OpenGridCarCatalogRow",
                "/Script/OpenGridPhysics.OpenGridCarCatalogRow",
                f"{DATA_CONTENT_ROOT}/ST_CarCatalogRow.ST_CarCatalogRow",
            ),
        ),
        (
            "parts_catalog",
            "parts_catalog_dt.csv",
            "DT_PartsCatalog",
            (
                "/Script/OpenGrid.OpenGridPartCatalogRow",
                "/Script/OpenGridPhysics.OpenGridPartCatalogRow",
                f"{DATA_CONTENT_ROOT}/ST_PartCatalogRow.ST_PartCatalogRow",
            ),
        ),
        (
            "tracks_catalog",
            "tracks_catalog_dt.csv",
            "DT_TracksCatalog",
            (
                "/Script/OpenGridPhysics.OpenGridTrackCatalogRow",
                "/Script/OpenGrid.OpenGridTrackCatalogRow",
                f"{DATA_CONTENT_ROOT}/ST_TrackCatalogRow.ST_TrackCatalogRow",
            ),
        ),
        (
            "campaign_chapters",
            "campaign_chapters_dt.csv",
            "DT_CampaignChapters",
            (
                "/Script/OpenGridPhysics.OpenGridCampaignChapterRow",
                "/Script/OpenGrid.OpenGridCampaignChapterRow",
                f"{DATA_CONTENT_ROOT}/ST_CampaignChapterRow.ST_CampaignChapterRow",
            ),
        ),
        (
            "rival_bosses",
            "rival_bosses_dt.csv",
            "DT_RivalBosses",
            (
                "/Script/OpenGridPhysics.OpenGridRivalBossRow",
                "/Script/OpenGrid.OpenGridRivalBossRow",
                f"{DATA_CONTENT_ROOT}/ST_RivalBossRow.ST_RivalBossRow",
            ),
        ),
        (
            "dialogue_lines",
            "dialogue_lines_dt.csv",
            "DT_DialogueLines",
            (
                "/Script/OpenGridPhysics.OpenGridDialogueLineRow",
                "/Script/OpenGrid.OpenGridDialogueLineRow",
                f"{DATA_CONTENT_ROOT}/ST_DialogueLineRow.ST_DialogueLineRow",
            ),
        ),
        (
            "upgrades_shop",
            "upgrades_shop_dt.csv",
            "DT_UpgradesShop",
            (
                "/Script/OpenGridPhysics.OpenGridUpgradeShopRow",
                "/Script/OpenGrid.OpenGridUpgradeShopRow",
                f"{DATA_CONTENT_ROOT}/ST_UpgradeShopRow.ST_UpgradeShopRow",
            ),
        ),
        (
            "livery_presets",
            "livery_presets_dt.csv",
            "DT_LiveryPresets",
            (
                "/Script/OpenGridPhysics.OpenGridLiveryPresetRow",
                "/Script/OpenGrid.OpenGridLiveryPresetRow",
                f"{DATA_CONTENT_ROOT}/ST_LiveryPresetRow.ST_LiveryPresetRow",
            ),
        ),
        (
            "city_districts",
            "city_districts_dt.csv",
            "DT_CityDistricts",
            (
                "/Script/OpenGridPhysics.OpenGridCityDistrictRow",
                "/Script/OpenGrid.OpenGridCityDistrictRow",
                f"{DATA_CONTENT_ROOT}/ST_CityDistrictRow.ST_CityDistrictRow",
            ),
        ),
        (
            "voice_assets",
            "voice_assets_dt.csv",
            "DT_VoiceAssets",
            (
                "/Script/OpenGridPhysics.OpenGridVoiceAssetRow",
                "/Script/OpenGrid.OpenGridVoiceAssetRow",
                f"{DATA_CONTENT_ROOT}/ST_VoiceAssetRow.ST_VoiceAssetRow",
            ),
        ),
        (
            "radio_catalog",
            "radio_catalog_dt.csv",
            "DT_RadioCatalog",
            (
                "/Script/OpenGrid.OpenGridRadioTrackRow",
                "/Script/OpenGridPhysics.OpenGridRadioTrackRow",
                f"{DATA_CONTENT_ROOT}/ST_RadioTrackRow.ST_RadioTrackRow",
            ),
        ),
    ]
    results: Dict[str, bool] = {}
    for key, csv_name, asset_name, structs in table_specs:
        try:
            results[key] = _import_csv_datatable(
                csv_path=os.path.join(data_dir, csv_name),
                dest_path=DATA_CONTENT_ROOT,
                asset_name=asset_name,
                row_struct_candidates=structs,
                force_reimport=force_reimport,
            )
        except Exception as exc:
            results[key] = False
            _error(f"DataTable {asset_name} stopped: {type(exc).__name__}: {exc}")
    _log(f"Step 4/10 done: {sum(results.values())}/{len(results)} DataTables.")
    return results


# ---------------------------------------------------------------------------
# Step 5: Spawn / update unbound PPV_TokyoNight APostProcessVolume
# ---------------------------------------------------------------------------

def _vec4(vals: List[float]) -> Any:
    return unreal.Vector4(float(vals[0]), float(vals[1]), float(vals[2]), float(vals[3]))


def _set_pp_override(settings: Any, prop_name: str, value: Any, override_name: Optional[str] = None) -> bool:
    if value is None:
        return False
    ov = override_name or f"override_{prop_name}"
    _set_prop_any(settings, (ov,), True)
    return _set_prop_any(settings, (prop_name,), value)


def _level_actors() -> List[Any]:
    return list(unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_all_level_actors())


def current_level_path() -> str:
    """/Game/... of the open level; a new level that was never saved has a path under /Temp."""
    world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
    return world.get_path_name().split(".")[0] if world is not None else ""


def _get_or_spawn_ppv(label: str) -> Any:
    for actor in _level_actors():
        if isinstance(actor, unreal.PostProcessVolume) and actor.get_actor_label() == label:
            return actor
    ppv = unreal.get_editor_subsystem(unreal.EditorActorSubsystem).spawn_actor_from_class(
        unreal.PostProcessVolume, unreal.Vector(0.0, 0.0, 0.0), unreal.Rotator(0.0, 0.0, 0.0))
    if ppv is not None:
        ppv.set_actor_label(label)
    return ppv


def step_configure_postprocess(repo_root: str, lut_asset_path: Optional[str]) -> bool:
    cfg_path = os.path.join(repo_root, "data", "ue5", "tokyo_night_postprocess.json")
    if not os.path.isfile(cfg_path):
        _warn(
            f"Step 5/10: Missing {cfg_path}. Run `node tools/ue5/generate_ue5_datatables.mjs` first."
        )
        return False

    with open(cfg_path, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    label = cfg.get("name", "PPV_TokyoNight")
    level = current_level_path()
    if not level.startswith("/Game/"):
        _log(f"Step 5/10: no saved level of this project is open ('{level}'), so '{label}' is not placed now. ue5_build_city_level.py places it in the city's level.")
        return False
    _log(f"Step 5/10: Spawning/updating unbound APostProcessVolume '{label}' from {cfg_path}...")

    ppv = _get_or_spawn_ppv(label)
    if ppv is None:
        _warn(f"Step 5/10: Unreal did not place {label} in {level}")
        return False

    vol_cfg = cfg.get("volume", {})
    _set_prop_any(ppv, ("unbound", "b_unbound"), bool(vol_cfg.get("bUnbound", True)))
    _set_prop_any(ppv, ("priority",), float(vol_cfg.get("Priority", 10.0)))
    _set_prop_any(ppv, ("blend_weight",), float(vol_cfg.get("BlendWeight", 1.0)))
    _set_prop_any(ppv, ("enabled", "b_enabled"), bool(vol_cfg.get("bEnabled", True)))

    settings = ppv.get_editor_property("settings")

    # Film (ACES Filmic)
    film = cfg.get("film", {})
    _set_pp_override(settings, "film_slope", float(film.get("FilmSlope", 0.91)))
    _set_pp_override(settings, "film_toe", float(film.get("FilmToe", 0.62)))
    _set_pp_override(settings, "film_shoulder", float(film.get("FilmShoulder", 0.28)))
    _set_pp_override(settings, "film_black_clip", float(film.get("FilmBlackClip", 0.0)))
    _set_pp_override(settings, "film_white_clip", float(film.get("FilmWhiteClip", 0.04)))

    # Color Grading: Global, Shadows, Midtones, Highlights
    cg = cfg.get("colorGrading", {})
    glob = cg.get("global", {})
    if "ColorSaturation" in glob:
        _set_pp_override(settings, "color_saturation", _vec4(glob["ColorSaturation"]))
    if "ColorContrast" in glob:
        _set_pp_override(settings, "color_contrast", _vec4(glob["ColorContrast"]))
    if "ColorGamma" in glob:
        _set_pp_override(settings, "color_gamma", _vec4(glob["ColorGamma"]))
    if "ColorGain" in glob:
        _set_pp_override(settings, "color_gain", _vec4(glob["ColorGain"]))
    if "ColorOffset" in glob:
        _set_pp_override(settings, "color_offset", _vec4(glob["ColorOffset"]))

    sh = cg.get("shadows", {})
    if "ColorCorrectionShadowsMax" in sh:
        _set_pp_override(settings, "color_correction_shadows_max", float(sh["ColorCorrectionShadowsMax"]))
    if "ColorSaturationShadows" in sh:
        _set_pp_override(settings, "color_saturation_shadows", _vec4(sh["ColorSaturationShadows"]))
    if "ColorGainShadows" in sh:
        _set_pp_override(settings, "color_gain_shadows", _vec4(sh["ColorGainShadows"]))
    if "ColorOffsetShadows" in sh:
        _set_pp_override(settings, "color_offset_shadows", _vec4(sh["ColorOffsetShadows"]))

    mid = cg.get("midtones", {})
    if "ColorSaturationMidtones" in mid:
        _set_pp_override(settings, "color_saturation_midtones", _vec4(mid["ColorSaturationMidtones"]))
    if "ColorContrastMidtones" in mid:
        _set_pp_override(settings, "color_contrast_midtones", _vec4(mid["ColorContrastMidtones"]))
    if "ColorGammaMidtones" in mid:
        _set_pp_override(settings, "color_gamma_midtones", _vec4(mid["ColorGammaMidtones"]))
    if "ColorGainMidtones" in mid:
        _set_pp_override(settings, "color_gain_midtones", _vec4(mid["ColorGainMidtones"]))

    hi = cg.get("highlights", {})
    if "ColorCorrectionHighlightsMin" in hi:
        _set_pp_override(settings, "color_correction_highlights_min", float(hi["ColorCorrectionHighlightsMin"]))
    if "ColorSaturationHighlights" in hi:
        _set_pp_override(settings, "color_saturation_highlights", _vec4(hi["ColorSaturationHighlights"]))
    if "ColorGainHighlights" in hi:
        _set_pp_override(settings, "color_gain_highlights", _vec4(hi["ColorGainHighlights"]))

    # Color Grading LUT
    target_lut_path = lut_asset_path or cfg.get("LutAssetPath")
    if target_lut_path and _asset_exists(target_lut_path):
        lut_tex = _load(target_lut_path)
        if lut_tex is not None:
            _set_pp_override(settings, "color_grading_lut", lut_tex)
            _set_pp_override(
                settings,
                "color_grading_intensity",
                float(cfg.get("ColorGradingIntensity", 1.0)),
            )

    # Bloom (Convolution / FFT)
    bloom = cfg.get("bloom", {})
    bloom_method_cls = getattr(unreal, "BloomMethod", None)
    bm_val = _enum_attr(bloom_method_cls, bloom.get("BloomMethod", "BM_FFT"), "BM_FFT", "BM_SOG")
    if bm_val is not None:
        _set_pp_override(settings, "bloom_method", bm_val)
    _set_pp_override(settings, "bloom_intensity", float(bloom.get("BloomIntensity", 0.68)))
    _set_pp_override(settings, "bloom_threshold", float(bloom.get("BloomThreshold", 1.42)))
    _set_pp_override(settings, "bloom_size_scale", float(bloom.get("BloomSizeScale", 5.2)))
    _set_pp_override(
        settings,
        "bloom_convolution_scatter_dispersion",
        float(bloom.get("BloomConvolutionScatterDispersion", 1.0)),
    )
    _set_pp_override(
        settings,
        "bloom_convolution_pre_filter_min",
        float(bloom.get("BloomConvolutionPreFilterMin", 1.42)),
    )
    _set_pp_override(
        settings,
        "bloom_convolution_pre_filter_max",
        float(bloom.get("BloomConvolutionPreFilterMax", 120.0)),
    )
    _set_pp_override(
        settings,
        "bloom_convolution_pre_filter_mult",
        float(bloom.get("BloomConvolutionPreFilterMult", 12.0)),
    )

    # Reflections & GI (Hardware Ray-Traced Lumen)
    refl = cfg.get("reflections", {})
    refl_method_cls = getattr(unreal, "ReflectionMethod", None)
    gi_method_cls = getattr(unreal, "DynamicGlobalIlluminationMethod", None)
    _set_pp_override(
        settings,
        "reflection_method",
        _enum_attr(refl_method_cls, refl.get("ReflectionMethod", "Lumen"), "LUMEN"),
    )
    _set_pp_override(
        settings,
        "dynamic_global_illumination_method",
        _enum_attr(gi_method_cls, refl.get("DynamicGlobalIlluminationMethod", "Lumen"), "LUMEN"),
    )
    _set_pp_override(settings, "lumen_reflection_quality", float(refl.get("LumenReflectionQuality", 2.0)))
    _set_pp_override(settings, "lumen_scene_lighting_quality", float(refl.get("LumenSceneLightingQuality", 1.5)))
    max_rough = float(refl.get("LumenMaxRoughnessToTraceReflections", 0.45))
    _set_pp_override(settings, "lumen_max_roughness_to_trace_reflections", max_rough)

    # Exposure & Lens
    exp = cfg.get("exposure", {})
    aem_cls = getattr(unreal, "AutoExposureMethod", None)
    _set_pp_override(
        settings,
        "auto_exposure_method",
        _enum_attr(aem_cls, exp.get("AutoExposureMethod", "AEM_Histogram"), "AEM_HISTOGRAM"),
    )
    _set_pp_override(settings, "auto_exposure_bias", float(exp.get("AutoExposureBias", 0.15)))
    _set_pp_override(settings, "auto_exposure_min_brightness", float(exp.get("AutoExposureMinBrightness", 0.25)))
    _set_pp_override(settings, "auto_exposure_max_brightness", float(exp.get("AutoExposureMaxBrightness", 1.5)))

    lens = cfg.get("lens", {})
    _set_pp_override(settings, "vignette_intensity", float(lens.get("VignetteIntensity", 0.28)))
    _set_pp_override(settings, "film_grain_intensity", float(lens.get("FilmGrainIntensity", 0.008)))
    _set_pp_override(
        settings,
        "scene_fringe_intensity",
        float(lens.get("ChromaticAberrationIntensity", 0.12)),
    )

    ppv.set_editor_property("settings", settings)

    # Zero out ExponentialHeightFog actors when tokyo_night_postprocess.json requests pure zero-fog crispness
    fog_cfg = cfg.get("fog")
    if isinstance(fog_cfg, dict) and float(fog_cfg.get("FogDensity", 1.0)) <= 0.0:
        for actor in _level_actors():
            if isinstance(actor, unreal.ExponentialHeightFog):
                comp = actor.get_component_by_class(unreal.ExponentialHeightFogComponent)
                _set_prop_any(comp, ("fog_density",), 0.0)
                _set_prop_any(comp, ("fog_max_opacity",), 0.0)
                _set_prop_any(comp, ("enable_volumetric_fog",), False)

    _log(f"Step 5/10 done: Configured unbound '{label}' (ACES + Tokyo Night LUT + Convolution Bloom + Lumen Reflections + Zero Fog).")
    return True


def add_actor_component(actor: Any, component_class: Any, name: str) -> Any:
    """A new component on an actor in the level, shown and saved like one added by hand (Subobject Data Subsystem). None if Unreal refuses."""
    subobjects = unreal.get_engine_subsystem(unreal.SubobjectDataSubsystem)
    handles = subobjects.k2_gather_subobject_data_for_instance(actor)
    if not handles:
        _warn(f"{actor.get_actor_label()}: Unreal lists no parts of this actor, {name} not added")
        return None
    return _add_subobject(subobjects, handles[0], component_class, name, None)


def _add_subobject(subobjects: Any, parent: Any, component_class: Any, name: str, blueprint: Any) -> Any:
    params = unreal.AddNewSubobjectParams()
    params.set_editor_property("parent_handle", parent)
    params.set_editor_property("new_class", component_class)
    if blueprint is not None:
        params.set_editor_property("blueprint_context", blueprint)
    handle, reason = subobjects.add_new_subobject(params)
    lib = unreal.SubobjectDataBlueprintFunctionLibrary
    if not lib.is_handle_valid(handle):
        _warn(f"Could not add the component {name}: {reason}")
        return None
    if not subobjects.rename_subobject(handle, unreal.Text(name)):
        _log(f"  Component {name} keeps Unreal's own name")
    data = subobjects.k2_find_subobject_data_from_handle(handle)
    component = lib.get_associated_object(data) if data is not None else None
    if component is None and data is not None and blueprint is not None:
        component = lib.get_object_for_blueprint(data, blueprint)
    if component is None:
        _warn(f"The component {name} was added, but Unreal does not hand it back")
    return component


def build_3d_track_spline(track3d_json_path: str, actor_label: Optional[str] = None) -> Any:
    """Spawn a UE 5.8 Actor with a closed-loop USplineComponent from any data/tracks_3d/*.track3d.json.

    Converts OpenGrid core right-handed meters (X, Y, Z-up) to UE 5.8 left-handed centimeters (X, -Y, Z-up),
    ready for Landscape Splines, PCG road ribbons, or kerb placement.
    """
    if not os.path.isfile(track3d_json_path):
        _warn(f"build_3d_track_spline: missing {track3d_json_path}")
        return None
    with open(track3d_json_path, "r", encoding="utf-8") as f:
        data = json.load(f)
    samples = data.get("samples", [])
    if not samples:
        _warn(f"build_3d_track_spline: no samples in {track3d_json_path}")
        return None

    actor_sub = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    actor = actor_sub.spawn_actor_from_class(unreal.Actor, unreal.Vector(0.0, 0.0, 0.0), unreal.Rotator(0.0, 0.0, 0.0))
    if actor is None:
        _warn("build_3d_track_spline: Unreal did not place an actor")
        return None
    label = actor_label or f"Track3D_{_sanitize_asset_name(data.get('name', os.path.basename(track3d_json_path)))}"
    actor.set_actor_label(label)

    spline = add_actor_component(actor, unreal.SplineComponent, "Track")
    if spline is None:
        return actor
    spline.clear_spline_points(False)
    for s in samples:
        loc = unreal.Vector(float(s["x"]) * 100.0, -float(s["y"]) * 100.0, float(s["z"]) * 100.0)
        spline.add_spline_point(loc, unreal.SplineCoordinateSpace.WORLD, False)
    spline.set_closed_loop(bool(data.get("closed", True)), True)
    _log(f"Built 3D track spline '{label}' ({len(samples)} pts, closed={bool(data.get('closed', True))}).")
    return actor


# ---------------------------------------------------------------------------
# Step 7: Import exported City Landscapes & register PCG spline manifests
# ---------------------------------------------------------------------------

def _import_city(cities_root: str, city_id: str, manifest_out_dir: str, registry: Dict[str, Any], stats: Dict[str, int], force_reimport: bool) -> None:
    """One city's masks, street furniture and buildings, and the manifest ue5_build_city_level.py reads."""
    city_dir = os.path.join(cities_root, city_id)
    meta_path = os.path.join(city_dir, "landscape_meta.json")
    if not os.path.isfile(meta_path):
        _warn(f"  [{city_id}] Missing landscape_meta.json in {city_dir}; skipping.")
        return

    with open(meta_path, "r", encoding="utf-8") as f:
        meta = json.load(f)

    stats["cities"] += 1
    files = meta.get("files", {})
    res = meta.get("landscape_resolution", {})
    xform = meta.get("ue5_import_transform", {})
    spawn = meta.get("spawn_ue", {})

    height_png = os.path.join(city_dir, files.get("heightmap_png", "landscape_height_16bit.png"))
    height_r16 = os.path.join(city_dir, files.get("heightmap_r16", "landscape_height.r16"))
    roads_json = os.path.join(city_dir, files.get("pcg_roads_json", "pcg_roads.json"))
    roads_csv = os.path.join(city_dir, files.get("pcg_roads_csv", "pcg_roads.csv"))
    route_json = os.path.join(city_dir, files.get("pcg_route_json", "pcg_route.json"))
    landmarks_json = os.path.join(city_dir, files.get("pcg_landmarks_json", "pcg_landmarks.json"))

    # Import weightmaps (8-bit masks) as linear grayscale textures into /Game/OpenGrid/Cities/<city>/Landscape/
    city_landscape_dest = f"{CITIES_CONTENT_ROOT}/{city_id}/Landscape"
    weightmaps_resolved: Dict[str, str] = {}
    for layer_name, fname in sorted(files.get("weightmaps", {}).items()):
        wpath = os.path.join(city_dir, fname)
        if os.path.isfile(wpath):
            weightmaps_resolved[layer_name] = wpath
            did_import, asset_path = _import_texture_file(
                source_file=wpath,
                dest_path=city_landscape_dest,
                dest_name=os.path.splitext(fname)[0],
                force_reimport=force_reimport,
            )
            _configure_texture_asset(asset_path, "linear_scalar")
            if did_import:
                stats["maps_imported"] += 1

    # Street furniture models (tools/nyc/street_furniture.py) -> /Game/OpenGrid/Cities/<city>/Furniture/
    furniture_assets: Dict[str, str] = {}
    furniture_dir = os.path.join(city_dir, "furniture")
    for fname in sorted(os.listdir(furniture_dir)) if os.path.isdir(furniture_dir) else []:
        if fname.endswith(".glb"):
            shape = os.path.splitext(fname)[0]
            _, path = _import_glb_mesh(
                os.path.join(furniture_dir, fname), f"{CITIES_CONTENT_ROOT}/{city_id}/Furniture", shape, enable_nanite=True, force_reimport=force_reimport
            )
            if _asset_exists(path):
                furniture_assets[shape] = path
    props_json = os.path.join(city_dir, files.get("pcg_props_json", "pcg_props.json"))
    facades = None
    try:
        facades = _import_city_facades(cities_root, city_id, force_reimport)
    except Exception as exc:
        _error(f"[{city_id}] buildings stopped: {type(exc).__name__}: {exc}")

    # Count spline/landmark records for clear diagnostic logging
    road_count = 0
    landmark_count = 0
    if os.path.isfile(roads_json):
        try:
            with open(roads_json, "r", encoding="utf-8") as rf:
                rj = json.load(rf)
            road_count = len(rj.get("splines", rj.get("roads", rj if isinstance(rj, list) else [])))
        except Exception as exc:
            _warn(f"[{city_id}] {roads_json} cannot be read: {exc}")
    if os.path.isfile(landmarks_json):
        try:
            with open(landmarks_json, "r", encoding="utf-8") as lf:
                lj = json.load(lf)
            landmark_count = len(lj.get("landmarks", lj if isinstance(lj, list) else []))
        except Exception as exc:
            _warn(f"[{city_id}] {landmarks_json} cannot be read: {exc}")

    city_manifest = {
        "city": city_id,
        "name": meta.get("name", city_id),
        "contentPath": f"{CITIES_CONTENT_ROOT}/{city_id}",
        "hasTerrain": bool(meta.get("has_terrain_bin", False)),
        "landscape": {
            "heightmapPng": height_png,
            "heightmapR16": height_r16,
            "resolution": res,
            "importTransform": xform,
            "weightmaps": weightmaps_resolved,
        },
        "pcg": {
            "roadsJson": roads_json if os.path.isfile(roads_json) else None,
            "roadsCsv": roads_csv if os.path.isfile(roads_csv) else None,
            "routeJson": route_json if os.path.isfile(route_json) else None,
            "landmarksJson": landmarks_json if os.path.isfile(landmarks_json) else None,
            "propsJson": props_json if os.path.isfile(props_json) else None,
            "furniture": furniture_assets,
            "facades": facades,
            "roadSplineCount": road_count,
            "landmarkCount": landmark_count,
            "spawnUe": spawn,
        },
    }

    city_manifest_path = os.path.join(manifest_out_dir, f"{city_id}_pcg_manifest.json")
    with open(city_manifest_path, "w", encoding="utf-8") as mf:
        json.dump(city_manifest, mf, indent=2)
        mf.write("\n")
    registry["cities"][city_id] = city_manifest_path
    stats["manifests"] += 1

    _log(
        f"  [{city_id}] Landscape heightmap: {height_r16} ({res.get('width')}x{res.get('height')}, "
        f"{res.get('components_x')}x{res.get('components_y')} comps) | "
        f"Scale=({xform.get('ScaleX_cm')}, {xform.get('ScaleY_cm')}, {xform.get('ScaleZ_cm')}) cm | "
        f"Loc=({xform.get('LocationX_cm')}, {xform.get('LocationY_cm')}, {xform.get('LocationZ_cm')}) cm"
    )
    _log(
        f"  [{city_id}] Weightmaps ({len(weightmaps_resolved)}): {', '.join(sorted(weightmaps_resolved.keys()))} | "
        f"PCG splines: {roads_json} ({road_count}) | Route: {route_json} | Landmarks: {landmarks_json} ({landmark_count})"
    )
    _log(f"  [{city_id}] Registered PCG manifest -> {city_manifest_path}")


def step_import_cities(
    repo_root: str,
    only_cities: Optional[List[str]],
    force_reimport: bool,
) -> Dict[str, int]:
    stats = {"cities": 0, "maps_imported": 0, "manifests": 0}
    if only_cities is not None and len(only_cities) == 1 and only_cities[0].lower() in {"none", "skip", "0"}:
        _log("Step 7/10: Skipping city Landscape/PCG import (OG_CITY=skip).")
        return stats

    cities_root = os.path.join(repo_root, "ue5", "Import", "Cities")
    if not os.path.isdir(cities_root):
        _log(f"Step 7/10: No exported cities found in {cities_root} (optional).")
        return stats

    city_ids = sorted(
        d for d in os.listdir(cities_root) if not d.startswith("_") and os.path.isdir(os.path.join(cities_root, d))
    )
    if only_cities is not None:
        wanted = {c.lower() for c in only_cities}
        city_ids = [c for c in city_ids if c.lower() in wanted]

    if not city_ids:
        _log("Step 7/10: No matching exported cities to process.")
        return stats

    _log(f"Step 7/10: Registering {len(city_ids)} exported city Landscape/PCG package(s)...")

    manifest_out_dir = os.path.join(repo_root, "ue5", "Content", "OpenGridData", "Cities")
    os.makedirs(manifest_out_dir, exist_ok=True)
    registry: Dict[str, Any] = {"schema": "opengrid_ue5_pcg_registry/1", "cities": {}}
    old_registry = os.path.join(manifest_out_dir, "pcg_registry.json")
    if os.path.isfile(old_registry):                      # importing one city must not make the others disappear
        with open(old_registry, "r", encoding="utf-8") as rf:
            registry["cities"].update(json.load(rf).get("cities", {}))

    for city_id in city_ids:
        try:
            _import_city(cities_root, city_id, manifest_out_dir, registry, stats, force_reimport)
        except Exception as exc:
            _error(f"[{city_id}] stopped: {type(exc).__name__}: {exc}")
        _save_folder(f"{CITIES_CONTENT_ROOT}/{city_id}")

    registry_path = os.path.join(manifest_out_dir, "pcg_registry.json")
    with open(registry_path, "w", encoding="utf-8") as rf:
        json.dump(registry, rf, indent=2)
        rf.write("\n")

    _log(
        f"Step 7/10 done: {stats['cities']} cities registered, {stats['maps_imported']} weightmaps imported, "
        f"PCG registry -> {registry_path}."
    )
    return stats


# ---------------------------------------------------------------------------
# Step 8: Import pre-generated WAV audio stems (ue5/Import/Audio -> /Game/OpenGrid/Audio)
# ---------------------------------------------------------------------------

def step_import_audio(repo_root: str, force_reimport: bool, skip_audio: bool = False) -> Dict[str, int]:
    audio_root = os.path.join(repo_root, "ue5", "Import", "Audio")
    audio_content_root = f"{CONTENT_ROOT}/Audio"
    stats = {"imported": 0, "skipped": 0, "failed": 0}
    if skip_audio:
        _log("Step 8/10: Skipping the audio (OG_SKIP_AUDIO=1).")
        return stats
    if not os.path.isdir(audio_root):
        _log("Step 8/10: No ue5/Import/Audio directory found; skipping WAV audio import.")
        return stats

    _log(f"Step 8/10: Importing WAV audio stems from {audio_root} -> {audio_content_root}...")
    for dirpath, _dirnames, filenames in os.walk(audio_root):
        for fname in sorted(filenames):
            if not fname.lower().endswith(".wav"):
                continue
            src_path = os.path.join(dirpath, fname)
            rel_dir = os.path.relpath(dirpath, audio_root).replace("\\", "/")
            dest_path = audio_content_root if rel_dir == "." else f"{audio_content_root}/{rel_dir}"
            asset_name = _sanitize_asset_name(os.path.splitext(fname)[0])
            target_asset = f"{dest_path}/{asset_name}"
            if not force_reimport and _asset_exists(target_asset):
                stats["skipped"] += 1
                continue
            try:
                _import_by_task(src_path, dest_path, asset_name)
            except Exception as exc:
                _warn(f"Import of {src_path} failed: {type(exc).__name__}: {exc}")
            if _asset_exists(target_asset):
                stats["imported"] += 1
            else:
                stats["failed"] += 1
                _warn(f"Import of {src_path} did not create {target_asset}")
    _save_folder(audio_content_root)

    _log(f"Step 8/10 done: Audio WAVs imported={stats['imported']}, skipped={stats['skipped']}, failed={stats['failed']}.")
    return stats


# ---------------------------------------------------------------------------
# Step 6: Auto-generate UE 5.8 Master Materials (Car Paint, Wet Asphalt, Glass, Carbon, Headlight)
#         & per-car Paint MaterialInstanceConstants from car_catalog_dt.csv
# ---------------------------------------------------------------------------

def _hex_to_linear_color(hex_str: str) -> Any:
    s = (hex_str or "#c0160f").strip().lstrip("#")
    if len(s) != 6:
        s = "c0160f"
    r = (int(s[0:2], 16) / 255.0) ** 2.2
    g = (int(s[2:4], 16) / 255.0) ** 2.2
    b = (int(s[4:6], 16) / 255.0) ** 2.2
    return unreal.LinearColor(r, g, b, 1.0)


def _create_or_load(asset_name: str, folder: str, asset_class: Any, factory: Any) -> Any:
    """The asset at folder/asset_name, made if it is not there. An existing one is reused, so nothing that points at it breaks."""
    asset = _load(f"{folder}/{asset_name}")
    if asset is not None:
        return asset
    _ensure_directory(folder)
    asset = unreal.AssetToolsHelpers.get_asset_tools().create_asset(asset_name, folder, asset_class, factory)
    if asset is None:
        raise RuntimeError(f"Unreal did not create {folder}/{asset_name}")
    return asset


def _create_master_material(
    mat_dir: str,
    mat_name: str,
    setup_fn: Any,
    force_reimport: bool,
) -> Optional[str]:
    asset_path = f"{mat_dir}/{mat_name}"
    if asset_path in REPORT.done or (not force_reimport and _asset_exists(asset_path)):
        return asset_path
    try:
        mat = _create_or_load(mat_name, mat_dir, unreal.Material, unreal.MaterialFactoryNew())
        unreal.MaterialEditingLibrary.delete_all_material_expressions(mat)
        setup_fn(mat)
        for line in unreal.MaterialEditingLibrary.recompile_material(mat) or []:
            _warn(f"Material {mat_name} does not compile: {line}")
        REPORT.done.add(asset_path)
        return asset_path
    except Exception as exc:
        _warn(f"Could not create master material {asset_path}: {type(exc).__name__}: {exc}")
        return asset_path if _asset_exists(asset_path) else None


def step_generate_materials(repo_root: str, only_cars: Optional[List[str]], force_reimport: bool) -> Dict[str, int]:
    """Generate Substrate/ClearCoat Master Materials and per-car Paint MaterialInstanceConstants."""
    mat_dir = f"{CONTENT_ROOT}/Materials"
    _ensure_directory(mat_dir)
    mel = unreal.MaterialEditingLibrary
    stats = {"masters": 0, "instances": 0}

    def _build_car_paint(mat: Any) -> None:
        # Clear coat over metallic paint. The Python API has no name for the material's own clear-coat pins (MaterialProperty ends at the
        # classic ones), so the inputs go through a "Make Material Attributes" node, which has them.
        _set_prop_any(mat, ("shading_model",), _enum_attr(unreal.MaterialShadingModel, "MSM_CLEAR_COAT"))
        _set_prop_any(mat, ("use_material_attributes",), True)
        make = mel.create_material_expression(mat, unreal.MaterialExpressionMakeMaterialAttributes, -120, 0)
        base_col = mel.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -420, -180)
        base_col.set_editor_property("parameter_name", "BaseColor")
        base_col.set_editor_property("default_value", unreal.LinearColor(0.62, 0.015, 0.01, 1.0))
        _connect(base_col, "", make, "BaseColor")
        for y, name, value in ((40, "Metallic", 0.82), (140, "Roughness", 0.14), (240, "ClearCoat", 1.0), (340, "ClearCoatRoughness", 0.03)):
            node = mel.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -420, y)
            node.set_editor_property("parameter_name", name)
            node.set_editor_property("default_value", value)
            _connect(node, "", make, name)
        _connect_result(make, "", unreal.MaterialProperty.MP_MATERIAL_ATTRIBUTES)
        _use_material_with(mat, "SKELETAL_MESH", "MORPH_TARGETS", "NANITE")

    def _build_wet_road(mat: Any) -> None:
        base_col = mel.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -420, -140)
        base_col.set_editor_property("parameter_name", "AsphaltTint")
        base_col.set_editor_property("default_value", unreal.LinearColor(0.035, 0.038, 0.042, 1.0))
        _connect_result(base_col, "", unreal.MaterialProperty.MP_BASE_COLOR)

        wet = mel.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -640, 120)
        wet.set_editor_property("parameter_name", "RoadWetness")
        wet.set_editor_property("default_value", 0.35)
        lerp_r = mel.create_material_expression(mat, unreal.MaterialExpressionLinearInterpolate, -320, 120)
        lerp_r.set_editor_property("const_a", 0.78)
        lerp_r.set_editor_property("const_b", 0.05)
        _connect(wet, "", lerp_r, "Alpha")
        _connect_result(lerp_r, "", unreal.MaterialProperty.MP_ROUGHNESS)

    def _build_glass(mat: Any) -> None:
        bm = _enum_attr(getattr(unreal, "BlendMode", None), "BLEND_TRANSLUCENT", "TRANSLUCENT")
        if bm is not None:
            _set_prop_any(mat, ("blend_mode",), bm)
        tint = mel.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -420, -120)
        tint.set_editor_property("parameter_name", "GlassTint")
        tint.set_editor_property("default_value", unreal.LinearColor(0.02, 0.03, 0.04, 1.0))
        _connect_result(tint, "", unreal.MaterialProperty.MP_BASE_COLOR)
        rough = mel.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -420, 40)
        rough.set_editor_property("parameter_name", "Roughness")
        rough.set_editor_property("default_value", 0.02)
        _connect_result(rough, "", unreal.MaterialProperty.MP_ROUGHNESS)
        opac = mel.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -420, 140)
        opac.set_editor_property("parameter_name", "Opacity")
        opac.set_editor_property("default_value", 0.72)
        _connect_result(opac, "", unreal.MaterialProperty.MP_OPACITY)
        _use_material_with(mat, "INSTANCED_STATIC_MESHES", "SKELETAL_MESH", "MORPH_TARGETS")

    def _build_emissive(mat: Any) -> None:
        col = mel.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -460, -80)
        col.set_editor_property("parameter_name", "EmissiveColor")
        col.set_editor_property("default_value", unreal.LinearColor(1.0, 0.94, 0.85, 1.0))
        mult = mel.create_material_expression(mat, unreal.MaterialExpressionMultiply, -220, -40)
        pwr = mel.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -460, 80)
        pwr.set_editor_property("parameter_name", "EmissiveNits")
        pwr.set_editor_property("default_value", 18.0)
        _connect(col, "", mult, "A")
        _connect(pwr, "", mult, "B")
        _connect_result(mult, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
        _use_material_with(mat, "SKELETAL_MESH", "MORPH_TARGETS", "NANITE")

    def _build_carbon(mat: Any) -> None:
        base_col = mel.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -420, -120)
        base_col.set_editor_property("parameter_name", "CarbonTint")
        base_col.set_editor_property("default_value", unreal.LinearColor(0.025, 0.027, 0.030, 1.0))
        _connect_result(base_col, "", unreal.MaterialProperty.MP_BASE_COLOR)
        rough = mel.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -420, 60)
        rough.set_editor_property("parameter_name", "Roughness")
        rough.set_editor_property("default_value", 0.18)
        _connect_result(rough, "", unreal.MaterialProperty.MP_ROUGHNESS)
        _use_material_with(mat, "SKELETAL_MESH", "MORPH_TARGETS", "NANITE")

    paint_master = _create_master_material(mat_dir, "M_OG_CarPaint", _build_car_paint, force_reimport)
    for m_name, fn in [
        ("M_OG_Road_WetAsphalt", _build_wet_road),
        ("M_OG_Glass_Laminated", _build_glass),
        ("M_OG_Headlight_Emissive", _build_emissive),
        ("M_OG_CarbonFiber", _build_carbon),
    ]:
        if _create_master_material(mat_dir, m_name, fn, force_reimport):
            stats["masters"] += 1
    if paint_master:
        stats["masters"] += 1

    # Generate per-car MaterialInstanceConstants with exact PaintHex from data/ue5/car_catalog_dt.csv
    csv_path = os.path.join(repo_root, "data", "ue5", "car_catalog_dt.csv")
    if paint_master and os.path.isfile(csv_path):
        parent_mat = _load(paint_master)
        mi_dir = f"{mat_dir}/CarPaints"
        _ensure_directory(mi_dir)
        with open(csv_path, encoding="utf-8", newline="") as cf:
            for row in csv.DictReader(cf):
                cid = (row.get("Name") or "").strip()
                if not cid or (only_cars and cid not in only_cars):
                    continue
                mi_name = f"MI_Paint_{_sanitize_asset_name(cid)}"
                mi_path = f"{mi_dir}/{mi_name}"
                if not force_reimport and _asset_exists(mi_path):
                    continue
                try:
                    mi = _create_or_load(mi_name, mi_dir, unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())
                    mel.set_material_instance_parent(mi, parent_mat)
                    if not mel.set_material_instance_vector_parameter_value(mi, "BaseColor", _hex_to_linear_color(row.get("PaintHex", "#c0160f"))):
                        _warn(f"{mi_path}: Unreal did not take the paint colour")
                    mel.update_material_instance(mi)
                    stats["instances"] += 1
                except Exception as exc:
                    _warn(f"Could not create paint MIC {mi_path}: {exc}")

    _save_folder(mat_dir)
    _log(f"Step 6/10 done: Master Materials={stats['masters']}, Car Paint MICs={stats['instances']}.")
    return stats


# ---------------------------------------------------------------------------
# Step 9: Auto-generate drivable BP_Car_<id> Blueprints (children of AOpenGridCarPawn)
# ---------------------------------------------------------------------------

def open_or_create_car_blueprint(car_id: str) -> Any:
    """/Game/OpenGrid/Blueprints/Cars/BP_Car_<id>: opened if it is there (whatever was added to it stays), else made as a child of AOpenGridCarPawn.

    For other modules too (tools/ue5/ue5_import_cabins.py):
        bp = open_or_create_car_blueprint(car_id); add_blueprint_component(bp, unreal.StaticMeshComponent, "Cabin"); finish_car_blueprint(bp)
    """
    parent = unreal.load_class(None, "/Script/OpenGrid.OpenGridCarPawn")
    if parent is None:
        raise RuntimeError("/Script/OpenGrid.OpenGridCarPawn is not there: the project's C++ is not compiled or did not load")
    factory = unreal.BlueprintFactory()
    factory.set_editor_property("parent_class", parent)
    return _create_or_load(f"BP_Car_{_sanitize_asset_name(car_id)}", BLUEPRINTS_CONTENT_ROOT, unreal.Blueprint, factory)


def car_blueprint_defaults(bp: Any) -> Any:
    """The object that holds the Blueprint's default values ("Class Defaults")."""
    generated = bp.generated_class()
    if generated is None:
        raise RuntimeError(f"{bp.get_name()} has no generated class (it does not compile)")
    return unreal.get_default_object(generated)


def add_blueprint_component(bp: Any, component_class: Any, name: str) -> Any:
    """A new component under the Blueprint's root; returns its template, whose properties can be set. The one already called `name` is returned as it is."""
    subobjects = unreal.get_engine_subsystem(unreal.SubobjectDataSubsystem)
    lib = unreal.SubobjectDataBlueprintFunctionLibrary
    handles = subobjects.k2_gather_subobject_data_for_blueprint(bp)
    if not handles:
        _warn(f"{bp.get_name()}: Unreal lists no parts of this Blueprint, {name} not added")
        return None
    for handle in handles:
        data = subobjects.k2_find_subobject_data_from_handle(handle)
        if data is not None and str(lib.get_variable_name(data)) == name:
            return lib.get_associated_object(data)
    return _add_subobject(subobjects, handles[0], component_class, name, bp)


def wire_car_blueprint(bp: Any, car_id: str) -> List[str]:
    """Give the Blueprint its car file and the imported meshes. Returns what was set."""
    defaults = car_blueprint_defaults(bp)
    root, done = f"{CARS_CONTENT_ROOT}/{car_id}", []

    def put(obj: Any, prop: str, value: Any) -> None:
        if _set_prop_any(obj, (prop,), value):
            done.append(prop)

    put(_sub_object(defaults, "vehicle"), "car_config_relative_path", f"cars/{car_id}.json")
    for path in (f"{root}/nanite_hero", f"{root}/body"):
        mesh = _load(path)
        if isinstance(mesh, unreal.StaticMesh):
            put(defaults, "body_mesh_asset", mesh)
            break
        if isinstance(mesh, unreal.SkeletalMesh):
            put(defaults, "deformable_body_mesh_asset", mesh)
            break
    else:
        _warn(f"[{car_id}] no body mesh in {root}: the Blueprint drives, but shows a plain box")
    put(defaults, "stock_wing_mesh_asset", _load(f"{root}/stock_wing"))
    for prop, part in (("wheel_meshes", "wheel"), ("caliper_meshes", "caliper")):
        meshes = [_load(f"{root}/{part}_{w}") for w in WHEELS]
        meshes = [m if isinstance(m, unreal.StaticMesh) else None for m in meshes]
        if any(m is not None for m in meshes):
            put(defaults, prop, meshes)
        if None in meshes:
            _warn(f"[{car_id}] {meshes.count(None)} of 4 {part} meshes are missing in {root}")
    return done


def finish_car_blueprint(bp: Any) -> bool:
    """Compile and save."""
    ok = bool(unreal.BlueprintEditorLibrary.compile_blueprint(bp))
    if not ok:
        _warn(f"{bp.get_name()} does not compile (open it in Unreal: the Compiler Results panel says why)")
    if not unreal.EditorAssetLibrary.save_loaded_asset(bp, False):
        _warn(f"{bp.get_name()} could not be saved")
        ok = False
    return ok


def step_generate_car_blueprints(repo_root: str, only_cars: Optional[List[str]], force_reimport: bool) -> Dict[str, int]:
    """Create ready-to-drive BP_Car_<id> Blueprint assets pre-wired with meshes & car JSON path."""
    stats = {"created": 0, "updated": 0, "skipped": 0}
    if unreal.load_class(None, "/Script/OpenGrid.OpenGridCarPawn") is None:
        _warn("Step 9/10: the class OpenGridCarPawn is not there, so no car Blueprints: build the project's C++ first, then run this again.")
        return stats

    cars_dir = os.path.join(repo_root, "data", "cars")
    car_ids = sorted(
        os.path.splitext(f)[0]
        for f in os.listdir(cars_dir)
        if f.endswith(".json") and not f.endswith(".visual.json") and f != "catalog.json"
    )
    if only_cars:
        wanted = {c.lower() for c in only_cars}
        car_ids = [c for c in car_ids if c.lower() in wanted]

    for cid in car_ids:
        bp_path = f"{BLUEPRINTS_CONTENT_ROOT}/BP_Car_{_sanitize_asset_name(cid)}"
        try:
            exists = _asset_exists(bp_path)
            fresh = any(p.startswith(f"{CARS_CONTENT_ROOT}/{cid}/") for p in REPORT.done)      # meshes that came in just now
            if exists and not force_reimport and not fresh:
                stats["skipped"] += 1
                continue
            bp = open_or_create_car_blueprint(cid)
            wired = wire_car_blueprint(bp, cid)
            finish_car_blueprint(bp)
            stats["updated" if exists else "created"] += 1
            _log(f"  {bp_path}: {', '.join(wired)}")
        except Exception as exc:
            _error(f"Car Blueprint {bp_path} stopped: {type(exc).__name__}: {exc}")

    _log(f"Step 9/10 done: Car Blueprints created={stats['created']}, updated={stats['updated']}, skipped={stats['skipped']}.")
    return stats


# ---------------------------------------------------------------------------
# Step 10: Save all newly imported packages cleanly
# ---------------------------------------------------------------------------

def step_save_all(save_level: bool) -> None:
    _log(f"Step 10/10: Saving what is left under {CONTENT_ROOT}...")
    _save_folder(CONTENT_ROOT)
    if save_level:
        if not unreal.get_editor_subsystem(unreal.LevelEditorSubsystem).save_current_level():
            _warn(f"The open level {current_level_path()} could not be saved")


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

def step_check_editor() -> Dict[str, str]:
    """What must be there before anything can work; says which switch is off."""
    needs = {
        "Interchange (plugins 'Interchange Framework' and 'Interchange Editor')": ("InterchangeManager", "InterchangeGenericAssetsPipeline", "InterchangePipelineStackOverride", "ImportAssetParameters"),
        "Editor Scripting Utilities": ("EditorAssetLibrary",),
        "an engine module this script expects": ("MaterialEditingLibrary", "SubobjectDataSubsystem", "BlueprintEditorLibrary", "StaticMeshEditorSubsystem"),
    }
    for what, names in needs.items():
        gone = [n for n in names if not hasattr(unreal, n)]
        if gone:
            _error(f"Missing in this editor: {', '.join(gone)}. Edit -> Plugins: switch on {what}, restart, run again")
    version = str(unreal.SystemLibrary.get_engine_version())
    if not version.startswith("5.8"):
        _warn(f"This is Unreal {version}; the script was written for 5.8")
    if hasattr(unreal, "InterchangeManager") and not unreal.InterchangeManager.get_interchange_manager_scripted():
        _error("Interchange does not answer: no .glb file can be imported")
    if unreal.load_class(None, "/Script/OpenGrid.OpenGridCarPawn") is None:
        _warn("The project's C++ is not loaded: meshes and pictures will import, DataTables and car Blueprints will not")
    return {"unreal": version}


def write_summary(script: str, repo_root: str, seconds: float) -> str:
    """The plain list of what worked and what did not: Output Log and ue5/Saved/OpenGrid/. No home folder in it, so it can be sent as it is."""
    failed = [s for s in REPORT.steps if s[1] != "OK"]
    lines = [f"OpenGrid {script}: {len(REPORT.steps) - len(failed)} of {len(REPORT.steps)} steps without problems, {seconds:.0f} s, Unreal {unreal.SystemLibrary.get_engine_version()}", ""]
    lines += [f"  {state:<14} {name}{'  (' + detail + ')' if detail else ''}" for name, state, detail in REPORT.steps]
    if REPORT.problems:
        lines += ["", f"Problems ({len(REPORT.problems)}):"]
        lines += [f"  [{step}] {msg}" for step, msg in REPORT.problems]
    log_dir = os.path.abspath(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_log_dir()))
    out = os.path.join(os.path.abspath(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_saved_dir())), "OpenGrid", f"{script}_report.txt")
    lines += ["", "Nothing to send: everything worked." if not failed else "To send to the developer: this file, and the newest .log file in <project>/ue5/Saved/Logs (it names your user folder: replace that first)."]
    text = "\n".join(lines)
    for path in sorted({repo_root, repo_root.replace("\\", "/")}, key=len, reverse=True):
        text = text.replace(path, "<project>")
    text = text.replace(os.path.expanduser("~"), "<home>")
    for line in text.splitlines():
        unreal.log(f"[OpenGrid Import] {line}")
    try:
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with open(out, "w", encoding="utf-8") as f:
            f.write(text + "\n")
        unreal.log(f"[OpenGrid Import] Summary: {out}   Unreal's log: {log_dir}")
    except OSError as exc:
        unreal.log_error(f"[OpenGrid Import] The summary could not be written to {out}: {exc}")
    return text


def main() -> bool:
    """True when every step went through without a problem."""
    global REPORT
    REPORT = _Report()
    t0 = time.time()
    repo_root = _resolve_repo_root()

    only_cars = _env_list("OG_ONLY_CAR")
    only_cities = _env_list("OG_CITY")
    skip_kit = _env_flag("OG_SKIP_KIT", default=False)
    skip_audio = _env_flag("OG_SKIP_AUDIO", default=False)
    use_nanite = _env_flag("OG_USE_NANITE", default=False)
    force_reimport = _env_flag("OG_FORCE_REIMPORT", default=False)

    _log("=" * 76)
    _log("OpenGrid UE 5.8 One-Click Auto-Importer starting")
    _log(f"  Repo root:         {repo_root}")
    _log(f"  OG_ONLY_CAR:       {only_cars or 'ALL cars'}")
    _log(f"  OG_CITY:           {only_cities or 'ALL exported cities'}")
    _log(f"  OG_SKIP_KIT:       {skip_kit}")
    _log(f"  OG_SKIP_AUDIO:     {skip_audio}")
    _log(f"  OG_USE_NANITE:     {use_nanite}")
    _log(f"  OG_FORCE_REIMPORT: {force_reimport}")
    _log("=" * 76)

    run_step("0 Check the editor", step_check_editor)
    run_step("1 Cars", step_import_cars, repo_root, only_cars, use_nanite, force_reimport)
    run_step("2 Kit textures", step_import_kit, repo_root, skip_kit, force_reimport)
    lut_asset_path = run_step("3 Colour table (LUT)", step_import_lut, repo_root, force_reimport)
    run_step("4 Data tables", step_import_datatables, repo_root, force_reimport)
    ppv_ok = run_step("5 Post-process volume", step_configure_postprocess, repo_root, lut_asset_path, default=False)
    run_step("6 Materials", step_generate_materials, repo_root, only_cars, force_reimport)      # before the cities: shop windows use its glass
    run_step("7 Cities", step_import_cities, repo_root, only_cities, force_reimport)
    run_step("8 Audio", step_import_audio, repo_root, force_reimport, skip_audio)
    run_step("9 Car Blueprints", step_generate_car_blueprints, repo_root, only_cars, force_reimport)
    run_step("10 Save", step_save_all, save_level=bool(ppv_ok))
    write_summary("import", repo_root, time.time() - t0)
    return not REPORT.problems


if __name__ == "__main__":
    main()
