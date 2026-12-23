#!/usr/bin/env python3
"""A strict stand-in for Unreal's `unreal` Python module, so our editor scripts can be run without Unreal.

    python3 tools/ue5/test_unreal_scripts.py                          runs the scripts against it
    python3 tools/ue5/fake_unreal.py update                           looks the names up again (network; about a minute)
    python3 tools/ue5/fake_unreal.py update tools/ue5/other.py ...    also for the names these scripts use

The table API below holds only names found on Epic's Python API pages for 5.8 (one page per name:
https://dev.epicgames.com/documentation/en-us/unreal-engine/python-api/class/StaticMesh?application_version=5.8), and only
those our scripts use. Anything else raises: an unknown class, method, property or enum value, a wrong number of arguments,
a value of the wrong type, writing a read-only property.

What it can NOT tell: whether Unreal behaves as its pages say. The behaviour here (what an import creates, what a level
holds) is our reading of the documentation, written by us; a passing test means "no wrong names, no wrong arguments, the
logic holds together", not "it works in Unreal".
"""
from __future__ import annotations

import inspect
import json
import os
import re
import struct
import sys
from typing import Any, Dict, List

DOCS = "https://dev.epicgames.com/documentation/en-us/unreal-engine/python-api"
VERSION = "5.8"
SCRIPTS = ("ue5_import_all.py", "ue5_build_city_level.py", "ue5_import_landmarks.py", "ue5_import_cabins.py")      # the last two only when they are there

# API-BEGIN  (written by `fake_unreal.py update`, do not edit by hand)
API: Dict[str, Any] = {
    "Actor": {'kind': 'class', 'bases': ['Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'root_component': ['SceneComponent', 'rw']}, 'methods': {'get_actor_label': ['create_if_none=True', False], 'get_component_by_class': ['component_class=None', False], 'set_actor_label': ['new_actor_label, mark_dirty=True', False], 'set_actor_scale3d': ['new_scale3d', False]}, 'values': []},
    "AddNewSubobjectParams": {'kind': 'struct', 'bases': [], 'ctor': 'parent_handle: SubobjectDataHandle = [], new_class: Class = Ellipsis, blueprint_context: Blueprint = Ellipsis, skip_mark_blueprint_modified: bool = False, conform_transform_to_parent: bool = False', 'props': {'blueprint_context': ['Blueprint', 'rw'], 'new_class': ['type(Class)', 'rw'], 'parent_handle': ['SubobjectDataHandle', 'rw']}, 'methods': {}, 'values': []},
    "AnimPose": {'kind': 'struct', 'bases': [], 'ctor': '', 'props': {}, 'methods': {'get_bone_names': ['', False]}, 'values': []},
    "AnimPoseExtensions": {'kind': 'class', 'bases': ['BlueprintFunctionLibrary', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'get_bone_names': ['pose', True], 'get_reference_pose': ['skeleton', True]}, 'values': []},
    "AssetImportTask": {'kind': 'class', 'bases': ['Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'async_': ['bool', 'rw'], 'automated': ['bool', 'rw'], 'destination_name': ['str', 'rw'], 'destination_path': ['str', 'rw'], 'factory': ['Factory', 'rw'], 'filename': ['str', 'rw'], 'options': ['Object', 'rw'], 'replace_existing': ['bool', 'rw'], 'save': ['bool', 'rw']}, 'methods': {'get_objects': ['', False]}, 'values': []},
    "AssetTools": {'kind': 'class', 'bases': ['Interface', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'create_asset': ["asset_name, package_path, asset_class, factory, calling_context='None', overwrite_existing=False", False], 'import_asset_tasks': ['import_tasks', False]}, 'values': []},
    "AssetToolsHelpers": {'kind': 'class', 'bases': ['Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'get_asset_tools': ['', True]}, 'values': []},
    "AutoExposureMethod": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['AEM_HISTOGRAM']},
    "BlendMode": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['BLEND_TRANSLUCENT']},
    "BloomMethod": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['BM_FFT', 'BM_SOG']},
    "Blueprint": {'kind': 'class', 'bases': ['BlueprintCore', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'generated_class': ['', False]}, 'values': []},
    "BlueprintEditorLibrary": {'kind': 'class', 'bases': ['BlueprintFunctionLibrary', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'compile_blueprint': ['blueprint', True], 'generated_class': ['blueprint_obj', True]}, 'values': []},
    "BlueprintFactory": {'kind': 'class', 'bases': ['Factory', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'parent_class': ['type(Class)', 'rw']}, 'methods': {}, 'values': []},
    "CSVImportFactory": {'kind': 'class', 'bases': ['Factory', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'automated_import_settings': ['CSVImportSettings', 'rw']}, 'methods': {}, 'values': []},
    "CSVImportSettings": {'kind': 'struct', 'bases': [], 'ctor': 'import_row_struct: ScriptStruct = Ellipsis, import_type: CSVImportType = Ellipsis, import_curve_interp_mode: RichCurveInterpMode = Ellipsis', 'props': {'import_row_struct': ['ScriptStruct', 'rw'], 'import_type': ['CSVImportType', 'rw']}, 'methods': {}, 'values': []},
    "CSVImportType": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['ECSV_DATA_TABLE']},
    "Class": {'kind': 'class', 'bases': ['Struct', 'Field', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "ComponentMobility": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['STATIC']},
    "CustomInput": {'kind': 'struct', 'bases': [], 'ctor': '', 'props': {'input_name': ['Name', 'rw']}, 'methods': {}, 'values': []},
    "CustomMaterialOutputType": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['CMOT_FLOAT1', 'CMOT_FLOAT2', 'CMOT_FLOAT3', 'CMOT_FLOAT4']},
    "DataTable": {'kind': 'class', 'bases': ['Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'fill_from_csv_file': ['csv_file_path, import_row_struct=None', False], 'get_row_names': ['', False]}, 'values': []},
    "DataTableFactory": {'kind': 'class', 'bases': ['Factory', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'struct': ['ScriptStruct', 'rw']}, 'methods': {}, 'values': []},
    "DirectionalLight": {'kind': 'class', 'bases': ['Light', 'Actor', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'root_component': ['SceneComponent', 'rw']}, 'methods': {'set_cast_shadows': ['new_value', False], 'set_light_color': ['new_light_color', False], 'get_actor_label': ['create_if_none=True', False], 'get_component_by_class': ['component_class=None', False], 'set_actor_label': ['new_actor_label, mark_dirty=True', False], 'set_actor_scale3d': ['new_scale3d', False]}, 'values': []},
    "DirectionalLightComponent": {'kind': 'class', 'bases': ['LightComponent', 'LightComponentBase', 'SceneComponent', 'ActorComponent', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'bloom_threshold': ['float', 'rw'], 'relative_location': ['Vector', 'rw']}, 'methods': {'set_intensity': ['new_intensity', False], 'set_light_color': ['new_light_color, srgb=True', False], 'set_cast_shadows': ['new_value', False], 'set_mobility': ['new_mobility', False], 'set_world_scale3d': ['new_scale', False]}, 'values': []},
    "DynamicGlobalIlluminationMethod": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['LUMEN']},
    "EditorActorSubsystem": {'kind': 'class', 'bases': ['EditorSubsystem', 'DynamicSubsystem', 'Subsystem', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'destroy_actors': ['actors_to_destroy', False], 'get_all_level_actors': ['', False], 'spawn_actor_from_class': ['actor_class, location, rotation=[0.000000, 0.000000, 0.000000], transient=False', False]}, 'values': []},
    "EditorAssetLibrary": {'kind': 'class', 'bases': ['BlueprintFunctionLibrary', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'delete_asset': ['asset_path_to_delete', True], 'does_asset_exist': ['asset_path', True], 'does_directory_exist': ['directory_path', True], 'list_assets': ['directory_path, recursive=True, include_folder=False', True], 'load_asset': ['asset_path', True], 'make_directory': ['directory_path', True], 'rename_asset': ['source_asset_path, destination_asset_path', True], 'save_directory': ['directory_path, only_if_is_dirty=True, recursive=True', True], 'save_loaded_asset': ['asset_to_save, only_if_is_dirty=True', True]}, 'values': []},
    "ExponentialHeightFog": {'kind': 'class', 'bases': ['Info', 'Actor', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'root_component': ['SceneComponent', 'rw']}, 'methods': {'get_actor_label': ['create_if_none=True', False], 'get_component_by_class': ['component_class=None', False], 'set_actor_label': ['new_actor_label, mark_dirty=True', False], 'set_actor_scale3d': ['new_scale3d', False]}, 'values': []},
    "ExponentialHeightFogComponent": {'kind': 'class', 'bases': ['SceneComponent', 'ActorComponent', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'enable_volumetric_fog': ['bool', 'rw'], 'fog_density': ['float', 'rw'], 'fog_max_opacity': ['float', 'rw'], 'relative_location': ['Vector', 'rw']}, 'methods': {'set_fog_inscattering_color': ['value', False], 'set_mobility': ['new_mobility', False], 'set_world_scale3d': ['new_scale', False]}, 'values': []},
    "Factory": {'kind': 'class', 'bases': ['Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "ImportAssetParameters": {'kind': 'struct', 'bases': [], 'ctor': "reimport_asset: Object = Ellipsis, reimport_source_index: int = 0, is_automated: bool = False, follow_redirectors: bool = False, override_pipelines: None = [], import_level: Level = Ellipsis, destination_name: str = '', replace_existing: bool = False, force_show_dialog: bool = False, on_asset_done: OnObjectImportDoneDynamic = Ellipsis, on_assets_import_done: OnImportDoneDynamic = Ellipsis, on_scene_object_done: OnObjectImportDoneDynamic = Ellipsis, on_scene_import_done: OnImportDoneDynamic = Ellipsis", 'props': {'destination_name': ['str', 'rw'], 'is_automated': ['bool', 'rw'], 'override_pipelines': ['Array[SoftObjectPath]', 'rw'], 'replace_existing': ['bool', 'rw']}, 'methods': {}, 'values': []},
    "InstancedStaticMeshComponent": {'kind': 'class', 'bases': ['StaticMeshComponent', 'MeshComponent', 'PrimitiveComponent', 'SceneComponent', 'ActorComponent', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'override_materials': ['Array[MaterialInterface]', 'rw'], 'relative_location': ['Vector', 'rw']}, 'methods': {'add_instances': ['instance_transforms, should_return_indices, world_space=False, update_navigation=True', False], 'get_instance_count': ['', False], 'set_custom_data_value': ['instance_index, custom_data_index, custom_data_value, mark_render_state_dirty=False', False], 'set_num_custom_data_floats': ['num_custom_data_floats', False], 'set_static_mesh': ['new_mesh', False], 'get_material': ['element_index', False], 'get_material_slot_names': ['', False], 'set_material': ['element_index, material', False], 'set_mobility': ['new_mobility', False], 'set_world_scale3d': ['new_scale', False]}, 'values': []},
    "InterchangeCombineStaticMeshesBehavior": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['ALL', 'DO_NOT_COMBINE']},
    "InterchangeForceMeshType": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['IFMT_NONE', 'IFMT_SKELETAL_MESH']},
    "InterchangeGLTFPipeline": {'kind': 'class', 'bases': ['InterchangePipelineBase', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "InterchangeGenericAnimationPipeline": {'kind': 'class', 'bases': ['InterchangePipelineBase', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'import_animations': ['bool', 'rw']}, 'methods': {}, 'values': []},
    "InterchangeGenericAssetsPipeline": {'kind': 'class', 'bases': ['InterchangePipelineBase', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'animation_pipeline': ['InterchangeGenericAnimationPipeline', 'ro'], 'asset_name': ['str', 'rw'], 'asset_type_sub_folders': ['bool', 'rw'], 'common_meshes_properties': ['InterchangeGenericCommonMeshesProperties', 'ro'], 'material_pipeline': ['InterchangeGenericMaterialPipeline', 'ro'], 'mesh_pipeline': ['InterchangeGenericMeshPipeline', 'ro'], 'reimport_strategy': ['ReimportStrategyFlags', 'rw'], 'scene_name_sub_folder': ['bool', 'rw'], 'use_source_name_for_asset': ['bool', 'rw']}, 'methods': {}, 'values': []},
    "InterchangeGenericCommonMeshesProperties": {'kind': 'class', 'bases': ['InterchangePipelineBase', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'bake_meshes': ['bool', 'rw'], 'convert_statics_with_morph_targets_to_skeletals': ['bool', 'rw'], 'force_all_mesh_as_type': ['InterchangeForceMeshType', 'rw'], 'import_sockets': ['bool', 'rw'], 'keep_sections_separate': ['bool', 'rw'], 'single_bone_skeleton': ['bool', 'rw'], 'vertex_color_import_option': ['InterchangeVertexColorImportOption', 'rw']}, 'methods': {}, 'values': []},
    "InterchangeGenericMaterialPipeline": {'kind': 'class', 'bases': ['InterchangePipelineBase', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'asset_name': ['str', 'rw'], 'import_materials': ['bool', 'rw'], 'reuse_existing_materials': ['bool', 'rw'], 'search_location': ['InterchangeMaterialSearchLocation', 'rw'], 'texture_pipeline': ['InterchangeGenericTexturePipeline', 'ro']}, 'methods': {}, 'values': []},
    "InterchangeGenericMeshPipeline": {'kind': 'class', 'bases': ['InterchangePipelineBase', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'build_nanite': ['bool', 'rw'], 'collision': ['bool', 'rw'], 'combine_static_meshes_behavior': ['InterchangeCombineStaticMeshesBehavior', 'rw'], 'create_physics_asset': ['bool', 'rw'], 'generate_lightmap_u_vs': ['bool', 'rw'], 'import_morph_targets': ['bool', 'rw'], 'import_skeletal_meshes': ['bool', 'rw'], 'import_static_meshes': ['bool', 'rw'], 'lod_group': ['Name', 'rw'], 'merge_morph_targets_with_same_name': ['bool', 'rw']}, 'methods': {}, 'values': []},
    "InterchangeGenericTexturePipeline": {'kind': 'class', 'bases': ['InterchangePipelineBase', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'asset_name': ['str', 'rw'], 'import_textures': ['bool', 'rw']}, 'methods': {}, 'values': []},
    "InterchangeManager": {'kind': 'class', 'bases': ['Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'can_translate_source_data': ['source_data, scene_import_only=False', False], 'create_source_data': ['file_name', True], 'get_interchange_manager_scripted': ['', True], 'import_asset': ['content_path, source_data, import_asset_parameters', False]}, 'values': []},
    "InterchangeMaterialSearchLocation": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['LOCAL']},
    "InterchangePipelineStackOverride": {'kind': 'class', 'bases': ['Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'override_pipelines': ['Array[SoftObjectPath]', 'rw']}, 'methods': {'add_pipeline': ['pipeline_base', False]}, 'values': []},
    "InterchangeSourceData": {'kind': 'class', 'bases': ['Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "InterchangeVertexColorImportOption": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['IVCIO_REPLACE']},
    "LevelEditorSubsystem": {'kind': 'class', 'bases': ['EditorSubsystem', 'DynamicSubsystem', 'Subsystem', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'load_level': ['asset_path', False], 'new_level': ['asset_path, is_partitioned_world=False', False], 'save_current_level': ['', False]}, 'values': []},
    "LinearColor": {'kind': 'struct', 'bases': [], 'ctor': 'r: float = 0.0, g: float = 0.0, b: float = 0.0, a: float = 0.0', 'props': {'a': ['float', 'rw'], 'b': ['float', 'rw'], 'g': ['float', 'rw'], 'r': ['float', 'rw']}, 'methods': {'add': ['b', False]}, 'values': []},
    "Material": {'kind': 'class', 'bases': ['MaterialInterface', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'blend_mode': ['BlendMode', 'rw'], 'shading_model': ['MaterialShadingModel', 'rw'], 'use_material_attributes': ['bool', 'rw']}, 'methods': {}, 'values': []},
    "MaterialEditingLibrary": {'kind': 'class', 'bases': ['BlueprintFunctionLibrary', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'connect_material_expressions': ['from_expression, from_output_name, to_expression, to_input_name', True], 'connect_material_property': ['from_expression, from_output_name, property_', True], 'create_material_expression': ['material, expression_class, node_pos_x=0, node_pos_y=0', True], 'delete_all_material_expressions': ['material', True], 'get_material_expression_input_names': ['material_expression', True], 'has_material_usage': ['material, usage', True], 'recompile_material': ['material', True], 'set_base_material_usage': ['material, usage, value=True', True], 'set_material_instance_parent': ['instance, new_parent', True], 'set_material_instance_scalar_parameter_value': ['instance, parameter_name, value, association=MaterialParameterAssociation.GLOBAL_PARAMETER', True], 'set_material_instance_texture_parameter_value': ['instance, parameter_name, value, association=MaterialParameterAssociation.GLOBAL_PARAMETER', True], 'set_material_instance_vector_parameter_value': ['instance, parameter_name, value, association=MaterialParameterAssociation.GLOBAL_PARAMETER', True], 'update_material_instance': ['instance', True]}, 'values': []},
    "MaterialExpressionCameraVectorWS": {'kind': 'class', 'bases': ['MaterialExpressionExternalCodeBase', 'MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "MaterialExpressionComponentMask": {'kind': 'class', 'bases': ['MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'a': ['bool', 'rw'], 'b': ['bool', 'rw'], 'g': ['bool', 'rw'], 'r': ['bool', 'rw']}, 'methods': {}, 'values': []},
    "MaterialExpressionConstant3Vector": {'kind': 'class', 'bases': ['MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'constant': ['LinearColor', 'rw']}, 'methods': {}, 'values': []},
    "MaterialExpressionCustom": {'kind': 'class', 'bases': ['MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'code': ['str', 'rw'], 'description': ['str', 'rw'], 'inputs': ['Array[CustomInput]', 'rw'], 'output_type': ['CustomMaterialOutputType', 'rw']}, 'methods': {}, 'values': []},
    "MaterialExpressionLinearInterpolate": {'kind': 'class', 'bases': ['MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'const_a': ['float', 'rw'], 'const_b': ['float', 'rw']}, 'methods': {}, 'values': []},
    "MaterialExpressionMakeMaterialAttributes": {'kind': 'class', 'bases': ['MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "MaterialExpressionMultiply": {'kind': 'class', 'bases': ['MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'const_a': ['float', 'rw'], 'const_b': ['float', 'rw']}, 'methods': {}, 'values': []},
    "MaterialExpressionPerInstanceCustomData": {'kind': 'class', 'bases': ['MaterialExpressionExternalCodeBase', 'MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'const_default_value': ['float', 'rw'], 'data_index': ['uint32', 'rw']}, 'methods': {}, 'values': []},
    "MaterialExpressionPerInstanceCustomData3Vector": {'kind': 'class', 'bases': ['MaterialExpressionExternalCodeBase', 'MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'const_default_value': ['LinearColor', 'rw'], 'data_index': ['uint32', 'rw']}, 'methods': {}, 'values': []},
    "MaterialExpressionScalarParameter": {'kind': 'class', 'bases': ['MaterialExpressionParameter', 'MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'default_value': ['float', 'rw'], 'parameter_name': ['Name', 'rw']}, 'methods': {}, 'values': []},
    "MaterialExpressionTextureCoordinate": {'kind': 'class', 'bases': ['MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "MaterialExpressionTextureObjectParameter": {'kind': 'class', 'bases': ['MaterialExpressionTextureSampleParameter', 'MaterialExpressionTextureSample', 'MaterialExpressionTextureBase', 'MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'parameter_name': ['Name', 'rw'], 'sampler_type': ['MaterialSamplerType', 'rw'], 'texture': ['Texture', 'rw']}, 'methods': {}, 'values': []},
    "MaterialExpressionTextureSampleParameter2D": {'kind': 'class', 'bases': ['MaterialExpressionTextureSampleParameter', 'MaterialExpressionTextureSample', 'MaterialExpressionTextureBase', 'MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'parameter_name': ['Name', 'rw'], 'sampler_type': ['MaterialSamplerType', 'rw'], 'texture': ['Texture', 'rw']}, 'methods': {}, 'values': []},
    "MaterialExpressionTransformPosition": {'kind': 'class', 'bases': ['MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'transform_source_type': ['MaterialPositionTransformSource', 'rw'], 'transform_type': ['MaterialPositionTransformSource', 'rw']}, 'methods': {}, 'values': []},
    "MaterialExpressionVectorParameter": {'kind': 'class', 'bases': ['MaterialExpressionParameter', 'MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'default_value': ['LinearColor', 'rw'], 'parameter_name': ['Name', 'rw']}, 'methods': {}, 'values': []},
    "MaterialExpressionVertexColor": {'kind': 'class', 'bases': ['MaterialExpressionExternalCodeBase', 'MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "MaterialExpressionVertexNormalWS": {'kind': 'class', 'bases': ['MaterialExpressionExternalCodeBase', 'MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "MaterialExpressionWorldPosition": {'kind': 'class', 'bases': ['MaterialExpression', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "MaterialFactoryNew": {'kind': 'class', 'bases': ['Factory', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "MaterialInstanceConstant": {'kind': 'class', 'bases': ['MaterialInstance', 'MaterialInterface', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "MaterialInstanceConstantFactoryNew": {'kind': 'class', 'bases': ['Factory', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "MaterialPositionTransformSource": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['TRANSFORMPOSSOURCE_CAMERA', 'TRANSFORMPOSSOURCE_FIRST_PERSON_TRANSLATED_WORLD', 'TRANSFORMPOSSOURCE_INSTANCE', 'TRANSFORMPOSSOURCE_LOCAL', 'TRANSFORMPOSSOURCE_PERIODIC_WORLD', 'TRANSFORMPOSSOURCE_TRANSLATED_WORLD', 'TRANSFORMPOSSOURCE_VIEW', 'TRANSFORMPOSSOURCE_WORLD']},
    "MaterialProperty": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['MP_AMBIENT_OCCLUSION', 'MP_BASE_COLOR', 'MP_EMISSIVE_COLOR', 'MP_MATERIAL_ATTRIBUTES', 'MP_METALLIC', 'MP_NORMAL', 'MP_OPACITY', 'MP_ROUGHNESS']},
    "MaterialSamplerType": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['SAMPLERTYPE_ALPHA', 'SAMPLERTYPE_COLOR', 'SAMPLERTYPE_DATA', 'SAMPLERTYPE_DISTANCE_FIELD_FONT', 'SAMPLERTYPE_EXTERNAL', 'SAMPLERTYPE_GRAYSCALE', 'SAMPLERTYPE_LINEAR_COLOR', 'SAMPLERTYPE_LINEAR_GRAYSCALE', 'SAMPLERTYPE_MASKS', 'SAMPLERTYPE_NORMAL', 'SAMPLERTYPE_VIRTUAL_ALPHA', 'SAMPLERTYPE_VIRTUAL_COLOR', 'SAMPLERTYPE_VIRTUAL_GRAYSCALE', 'SAMPLERTYPE_VIRTUAL_LINEAR_COLOR', 'SAMPLERTYPE_VIRTUAL_LINEAR_GRAYSCALE', 'SAMPLERTYPE_VIRTUAL_MASKS', 'SAMPLERTYPE_VIRTUAL_NORMAL']},
    "MaterialShadingModel": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['MSM_CLEAR_COAT']},
    "MaterialUsage": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['MATUSAGE_BEAM_TRAILS', 'MATUSAGE_CLOTHING', 'MATUSAGE_CURVES', 'MATUSAGE_EDITOR_COMPOSITING', 'MATUSAGE_GEOMETRY_CACHE', 'MATUSAGE_GEOMETRY_COLLECTIONS', 'MATUSAGE_HAIR_STRANDS', 'MATUSAGE_HETEROGENEOUS_VOLUMES', 'MATUSAGE_INSTANCED_SKINNED_MESH', 'MATUSAGE_INSTANCED_STATIC_MESHES', 'MATUSAGE_LIDAR_POINT_CLOUD', 'MATUSAGE_MESH_DEFORMER', 'MATUSAGE_MESH_PARTICLES', 'MATUSAGE_MORPH_TARGETS', 'MATUSAGE_NANITE', 'MATUSAGE_NEURAL_NETWORKS', 'MATUSAGE_NIAGARA_MESH_PARTICLES', 'MATUSAGE_NIAGARA_RIBBONS', 'MATUSAGE_NIAGARA_SPRITES', 'MATUSAGE_PARTICLE_SPRITES', 'MATUSAGE_SKELETAL_MESH', 'MATUSAGE_SPLINE_MESH', 'MATUSAGE_STATIC_LIGHTING', 'MATUSAGE_STATIC_MESH', 'MATUSAGE_VIRTUAL_HEIGHTFIELD_MESH', 'MATUSAGE_VOLUMETRIC_CLOUD', 'MATUSAGE_VOXELS', 'MATUSAGE_WATER']},
    "MeshNaniteSettings": {'kind': 'struct', 'bases': [], 'ctor': 'enabled: bool = False, explicit_tangents: bool = False, lerp_u_vs: bool = False, separable: bool = False, voxel_ndf: bool = False, voxel_opacity: bool = False, shape_preservation: NaniteShapePreservation = Ellipsis, position_precision: int = 0, normal_precision: int = 0, tangent_precision: int = 0, bone_weight_precision: int = 0, keep_percent_triangles: float = 0.0, trim_relative_error: float = 0.0, generate_fallback: NaniteGenerateFallback = Ellipsis, fallback_target: NaniteFallbackTarget = Ellipsis, fallback_percent_triangles: float = 0.0, fallback_relative_error: float = 0.0, max_edge_length_factor: float = 0.0, num_rays: int = 0, voxel_level: int = 0, ray_back_up: float = 0.0, displacement_uv_channel: int = 0', 'props': {'enabled': ['bool', 'rw']}, 'methods': {}, 'values': []},
    "Name": {'kind': 'struct', 'bases': [], 'ctor': "value: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "Object": {'kind': 'class', 'bases': [], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "Paths": {'kind': 'class', 'bases': ['BlueprintFunctionLibrary', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'convert_relative_path_to_full': ["path, base_path=''", True], 'project_content_dir': ['', True], 'project_dir': ['', True], 'project_log_dir': ['', True], 'project_saved_dir': ['', True], 'split': ['path', True]}, 'values': []},
    "PlayerStart": {'kind': 'class', 'bases': ['NavigationObjectBase', 'Actor', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'root_component': ['SceneComponent', 'rw']}, 'methods': {'get_actor_label': ['create_if_none=True', False], 'get_component_by_class': ['component_class=None', False], 'set_actor_label': ['new_actor_label, mark_dirty=True', False], 'set_actor_scale3d': ['new_scale3d', False]}, 'values': []},
    "PointLight": {'kind': 'class', 'bases': ['Light', 'Actor', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'root_component': ['SceneComponent', 'rw']}, 'methods': {'set_cast_shadows': ['new_value', False], 'set_light_color': ['new_light_color', False], 'get_actor_label': ['create_if_none=True', False], 'get_component_by_class': ['component_class=None', False], 'set_actor_label': ['new_actor_label, mark_dirty=True', False], 'set_actor_scale3d': ['new_scale3d', False]}, 'values': []},
    "PointLightComponent": {'kind': 'class', 'bases': ['LocalLightComponent', 'LightComponent', 'LightComponentBase', 'SceneComponent', 'ActorComponent', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'bloom_threshold': ['float', 'rw'], 'relative_location': ['Vector', 'rw']}, 'methods': {'set_attenuation_radius': ['new_radius', False], 'set_intensity': ['new_intensity', False], 'set_light_color': ['new_light_color, srgb=True', False], 'set_cast_shadows': ['new_value', False], 'set_mobility': ['new_mobility', False], 'set_world_scale3d': ['new_scale', False]}, 'values': []},
    "PostProcessSettings": {'kind': 'struct', 'bases': [], 'ctor': '*args: Any, **kwargs: Any', 'props': {'auto_exposure_bias': ['float', 'rw'], 'auto_exposure_max_brightness': ['float', 'rw'], 'auto_exposure_method': ['AutoExposureMethod', 'rw'], 'auto_exposure_min_brightness': ['float', 'rw'], 'bloom_convolution_pre_filter_max': ['float', 'rw'], 'bloom_convolution_pre_filter_min': ['float', 'rw'], 'bloom_convolution_pre_filter_mult': ['float', 'rw'], 'bloom_convolution_scatter_dispersion': ['float', 'rw'], 'bloom_intensity': ['float', 'rw'], 'bloom_method': ['BloomMethod', 'rw'], 'bloom_size_scale': ['float', 'rw'], 'bloom_threshold': ['float', 'rw'], 'color_contrast': ['Vector4', 'rw'], 'color_contrast_midtones': ['Vector4', 'rw'], 'color_correction_highlights_min': ['float', 'rw'], 'color_correction_shadows_max': ['float', 'rw'], 'color_gain': ['Vector4', 'rw'], 'color_gain_highlights': ['Vector4', 'rw'], 'color_gain_midtones': ['Vector4', 'rw'], 'color_gain_shadows': ['Vector4', 'rw'], 'color_gamma': ['Vector4', 'rw'], 'color_gamma_midtones': ['Vector4', 'rw'], 'color_grading_intensity': ['float', 'rw'], 'color_grading_lut': ['Texture', 'rw'], 'color_offset': ['Vector4', 'rw'], 'color_offset_shadows': ['Vector4', 'rw'], 'color_saturation': ['Vector4', 'rw'], 'color_saturation_highlights': ['Vector4', 'rw'], 'color_saturation_midtones': ['Vector4', 'rw'], 'color_saturation_shadows': ['Vector4', 'rw'], 'dynamic_global_illumination_method': ['DynamicGlobalIlluminationMethod', 'rw'], 'film_black_clip': ['float', 'rw'], 'film_grain_intensity': ['float', 'rw'], 'film_shoulder': ['float', 'rw'], 'film_slope': ['float', 'rw'], 'film_toe': ['float', 'rw'], 'film_white_clip': ['float', 'rw'], 'lumen_max_roughness_to_trace_reflections': ['float', 'rw'], 'lumen_reflection_quality': ['float', 'rw'], 'lumen_scene_lighting_quality': ['float', 'rw'], 'override_auto_exposure_bias': ['bool', 'rw'], 'override_auto_exposure_max_brightness': ['bool', 'rw'], 'override_auto_exposure_method': ['bool', 'rw'], 'override_auto_exposure_min_brightness': ['bool', 'rw'], 'override_bloom_convolution_pre_filter_max': ['bool', 'rw'], 'override_bloom_convolution_pre_filter_min': ['bool', 'rw'], 'override_bloom_convolution_pre_filter_mult': ['bool', 'rw'], 'override_bloom_convolution_scatter_dispersion': ['bool', 'rw'], 'override_bloom_intensity': ['bool', 'rw'], 'override_bloom_method': ['bool', 'rw'], 'override_bloom_size_scale': ['bool', 'rw'], 'override_bloom_threshold': ['bool', 'rw'], 'override_color_contrast': ['bool', 'rw'], 'override_color_contrast_midtones': ['bool', 'rw'], 'override_color_correction_highlights_min': ['bool', 'rw'], 'override_color_correction_shadows_max': ['bool', 'rw'], 'override_color_gain': ['bool', 'rw'], 'override_color_gain_highlights': ['bool', 'rw'], 'override_color_gain_midtones': ['bool', 'rw'], 'override_color_gain_shadows': ['bool', 'rw'], 'override_color_gamma': ['bool', 'rw'], 'override_color_gamma_midtones': ['bool', 'rw'], 'override_color_grading_intensity': ['bool', 'rw'], 'override_color_grading_lut': ['bool', 'rw'], 'override_color_offset': ['bool', 'rw'], 'override_color_offset_shadows': ['bool', 'rw'], 'override_color_saturation': ['bool', 'rw'], 'override_color_saturation_highlights': ['bool', 'rw'], 'override_color_saturation_midtones': ['bool', 'rw'], 'override_color_saturation_shadows': ['bool', 'rw'], 'override_dynamic_global_illumination_method': ['bool', 'rw'], 'override_film_black_clip': ['bool', 'rw'], 'override_film_grain_intensity': ['bool', 'rw'], 'override_film_shoulder': ['bool', 'rw'], 'override_film_slope': ['bool', 'rw'], 'override_film_toe': ['bool', 'rw'], 'override_film_white_clip': ['bool', 'rw'], 'override_lumen_max_roughness_to_trace_reflections': ['bool', 'rw'], 'override_lumen_reflection_quality': ['bool', 'rw'], 'override_lumen_scene_lighting_quality': ['bool', 'rw'], 'override_reflection_method': ['bool', 'rw'], 'override_scene_fringe_intensity': ['bool', 'rw'], 'override_vignette_intensity': ['bool', 'rw'], 'reflection_method': ['ReflectionMethod', 'rw'], 'scene_fringe_intensity': ['float', 'rw'], 'vignette_intensity': ['float', 'rw']}, 'methods': {}, 'values': []},
    "PostProcessVolume": {'kind': 'class', 'bases': ['Volume', 'Brush', 'Actor', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'blend_weight': ['float', 'rw'], 'enabled': ['bool', 'rw'], 'priority': ['float', 'rw'], 'root_component': ['SceneComponent', 'rw'], 'settings': ['PostProcessSettings', 'rw'], 'unbound': ['bool', 'rw']}, 'methods': {'get_actor_label': ['create_if_none=True', False], 'get_component_by_class': ['component_class=None', False], 'set_actor_label': ['new_actor_label, mark_dirty=True', False], 'set_actor_scale3d': ['new_scale3d', False]}, 'values': []},
    "Quat": {'kind': 'struct', 'bases': [], 'ctor': 'x: float = 0.0, y: float = 0.0, z: float = 0.0, w: float = 0.0', 'props': {'w': ['double', 'rw'], 'x': ['double', 'rw'], 'y': ['double', 'rw'], 'z': ['double', 'rw']}, 'methods': {'add': ['b', False], 'log': ['', False], 'rotator': ['', False]}, 'values': []},
    "ReflectionMethod": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['LUMEN']},
    "ReimportStrategyFlags": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['APPLY_PIPELINE_PROPERTIES']},
    "Rotator": {'kind': 'struct', 'bases': [], 'ctor': 'roll: float = 0.0, pitch: float = 0.0, yaw: float = 0.0', 'props': {'pitch': ['double', 'rw'], 'roll': ['double', 'rw'], 'yaw': ['double', 'rw']}, 'methods': {}, 'values': []},
    "SceneComponent": {'kind': 'class', 'bases': ['ActorComponent', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'relative_location': ['Vector', 'rw']}, 'methods': {'set_mobility': ['new_mobility', False], 'set_world_scale3d': ['new_scale', False]}, 'values': []},
    "ScriptStruct": {'kind': 'class', 'bases': ['Struct', 'Field', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
    "SkeletalMesh": {'kind': 'class', 'bases': ['SkinnedAsset', 'StreamableRenderAsset', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'materials': ['Array[SkeletalMaterial]', 'rw'], 'skeleton': ['Skeleton', 'ro']}, 'methods': {'add_socket': ['socket, add_to_skeleton=False', False], 'find_socket_and_index': ['socket_name', False], 'get_all_morph_target_names': ['', False], 'remove_socket': ['socket_name', False], 'rename_socket': ['old_name, new_name', False], 'find_socket': ['socket_name', False]}, 'values': []},
    "SkeletalMeshSocket": {'kind': 'class', 'bases': ['Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'relative_location': ['Vector', 'rw'], 'socket_name': ['Name', 'ro']}, 'methods': {'set_socket_local_transform': ['transform', False], 'set_socket_parent': ['skeletal_mesh, bone_name', False]}, 'values': []},
    "Skeleton": {'kind': 'class', 'bases': ['Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'get_reference_pose': ['', False]}, 'values': []},
    "SkyAtmosphere": {'kind': 'class', 'bases': ['Info', 'Actor', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'root_component': ['SceneComponent', 'rw']}, 'methods': {'get_actor_label': ['create_if_none=True', False], 'get_component_by_class': ['component_class=None', False], 'set_actor_label': ['new_actor_label, mark_dirty=True', False], 'set_actor_scale3d': ['new_scale3d', False]}, 'values': []},
    "SkyLight": {'kind': 'class', 'bases': ['Info', 'Actor', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'root_component': ['SceneComponent', 'rw']}, 'methods': {'get_actor_label': ['create_if_none=True', False], 'get_component_by_class': ['component_class=None', False], 'set_actor_label': ['new_actor_label, mark_dirty=True', False], 'set_actor_scale3d': ['new_scale3d', False]}, 'values': []},
    "SkyLightComponent": {'kind': 'class', 'bases': ['LightComponentBase', 'SceneComponent', 'ActorComponent', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'real_time_capture': ['bool', 'rw'], 'relative_location': ['Vector', 'rw']}, 'methods': {'set_intensity': ['new_intensity', False], 'set_light_color': ['new_light_color', False], 'set_cast_shadows': ['new_value', False], 'set_mobility': ['new_mobility', False], 'set_world_scale3d': ['new_scale', False]}, 'values': []},
    "SoftObjectPath": {'kind': 'struct', 'bases': [], 'ctor': "path_string: str = ''", 'props': {}, 'methods': {}, 'values': []},
    "SoundWave": {'kind': 'class', 'bases': ['SoundBase', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'priority': ['float', 'rw'], 'volume': ['float', 'rw']}, 'methods': {}, 'values': []},
    "SplineComponent": {'kind': 'class', 'bases': ['PrimitiveComponent', 'SceneComponent', 'ActorComponent', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'relative_location': ['Vector', 'rw']}, 'methods': {'add_spline_point': ['position, coordinate_space, update_spline=True', False], 'clear_spline_points': ['update_spline=True', False], 'set_closed_loop': ['closed_loop, update_spline=True', False], 'update_spline': ['', False], 'get_material': ['element_index', False], 'get_material_slot_names': ['', False], 'set_material': ['element_index, material', False], 'set_mobility': ['new_mobility', False], 'set_world_scale3d': ['new_scale', False]}, 'values': []},
    "SplineCoordinateSpace": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['LOCAL', 'WORLD']},
    "StaticMaterial": {'kind': 'struct', 'bases': [], 'ctor': "material_interface: MaterialInterface = Ellipsis, material_slot_name: Name = 'None', uv_channel_data: MeshUVChannelInfo = [], overlay_material_interface: MaterialInterface = Ellipsis", 'props': {'material_slot_name': ['Name', 'rw']}, 'methods': {}, 'values': []},
    "StaticMesh": {'kind': 'class', 'bases': ['StreamableRenderAsset', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'lod_group': ['Name', 'rw'], 'static_materials': ['Array[StaticMaterial]', 'rw']}, 'methods': {'add_socket': ['socket', False], 'find_socket': ['socket_name', False], 'get_material': ['material_index', False], 'remove_socket': ['socket', False], 'set_material': ['material_index, new_material', False]}, 'values': []},
    "StaticMeshActor": {'kind': 'class', 'bases': ['Actor', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'root_component': ['SceneComponent', 'rw'], 'static_mesh_component': ['StaticMeshComponent', 'ro']}, 'methods': {'set_mobility': ['mobility', False], 'get_actor_label': ['create_if_none=True', False], 'get_component_by_class': ['component_class=None', False], 'set_actor_label': ['new_actor_label, mark_dirty=True', False], 'set_actor_scale3d': ['new_scale3d', False]}, 'values': []},
    "StaticMeshComponent": {'kind': 'class', 'bases': ['MeshComponent', 'PrimitiveComponent', 'SceneComponent', 'ActorComponent', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'override_materials': ['Array[MaterialInterface]', 'rw'], 'relative_location': ['Vector', 'rw']}, 'methods': {'set_static_mesh': ['new_mesh', False], 'get_material': ['element_index', False], 'get_material_slot_names': ['', False], 'set_material': ['element_index, material', False], 'set_mobility': ['new_mobility', False], 'set_world_scale3d': ['new_scale', False]}, 'values': []},
    "StaticMeshEditorSubsystem": {'kind': 'class', 'bases': ['EditorSubsystem', 'DynamicSubsystem', 'Subsystem', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'get_nanite_settings': ['static_mesh', False], 'set_nanite_settings': ['static_mesh, nanite_settings, apply_changes=True', False]}, 'values': []},
    "StaticMeshSocket": {'kind': 'class', 'bases': ['Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'relative_location': ['Vector', 'rw'], 'socket_name': ['Name', 'rw']}, 'methods': {}, 'values': []},
    "SubobjectData": {'kind': 'struct', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': []},
    "SubobjectDataBlueprintFunctionLibrary": {'kind': 'class', 'bases': ['BlueprintFunctionLibrary', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'get_associated_object': ['data', True], 'get_object_for_blueprint': ['data, blueprint', True], 'get_variable_name': ['data', True], 'is_handle_valid': ['data_handle', True]}, 'values': []},
    "SubobjectDataHandle": {'kind': 'struct', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': []},
    "SubobjectDataSubsystem": {'kind': 'class', 'bases': ['EngineSubsystem', 'DynamicSubsystem', 'Subsystem', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'add_new_subobject': ['params', False], 'k2_find_subobject_data_from_handle': ['handle', False], 'k2_gather_subobject_data_for_blueprint': ['context', False], 'k2_gather_subobject_data_for_instance': ['context', False], 'rename_subobject': ['handle, new_name', False]}, 'values': []},
    "SystemLibrary": {'kind': 'class', 'bases': ['BlueprintFunctionLibrary', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'get_engine_version': ['', True], 'get_path_name': ['object', True]}, 'values': []},
    "Text": {'kind': 'struct', 'bases': [], 'ctor': "value: Text | str = ''", 'props': {}, 'methods': {}, 'values': []},
    "Texture": {'kind': 'class', 'bases': ['StreamableRenderAsset', 'Object'], 'ctor': '', 'props': {'compression_settings': ['TextureCompressionSettings', 'rw'], 'defer_compression': ['bool', 'rw'], 'lod_group': ['TextureGroup', 'rw'], 'mip_gen_settings': ['TextureMipGenSettings', 'rw'], 'srgb': ['bool', 'rw']}, 'methods': {}, 'values': []},
    "Texture2D": {'kind': 'class', 'bases': ['Texture', 'StreamableRenderAsset', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {'compression_settings': ['TextureCompressionSettings', 'rw'], 'defer_compression': ['bool', 'rw'], 'lod_group': ['TextureGroup', 'rw'], 'mip_gen_settings': ['TextureMipGenSettings', 'rw'], 'srgb': ['bool', 'rw']}, 'methods': {}, 'values': []},
    "TextureCompressionSettings": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['TC_DEFAULT', 'TC_GRAYSCALE', 'TC_HDR', 'TC_MASKS', 'TC_NORMALMAP']},
    "TextureGroup": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['TEXTUREGROUP_COLOR_LOOKUP_TABLE', 'TEXTUREGROUP_SKYBOX']},
    "TextureMipGenSettings": {'kind': 'enum', 'bases': [], 'ctor': '', 'props': {}, 'methods': {}, 'values': ['TMGS_NO_MIPMAPS']},
    "Transform": {'kind': 'struct', 'bases': [], 'ctor': 'location: Vector = Ellipsis, rotation: Rotator = Ellipsis, scale: Vector = Ellipsis', 'props': {'rotation': ['Quat', 'rw'], 'scale3d': ['Vector', 'rw'], 'translation': ['Vector', 'rw']}, 'methods': {}, 'values': []},
    "UnrealEditorSubsystem": {'kind': 'class', 'bases': ['EditorSubsystem', 'DynamicSubsystem', 'Subsystem', 'Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {'get_editor_world': ['', False]}, 'values': []},
    "Vector": {'kind': 'struct', 'bases': [], 'ctor': 'x: float = 0.0, y: float = 0.0, z: float = 0.0', 'props': {'x': ['double', 'rw'], 'y': ['double', 'rw'], 'z': ['double', 'rw']}, 'methods': {'add': ['b', False], 'normal': ['tolerance=0.000100', False], 'rotator': ['', False]}, 'values': []},
    "Vector4": {'kind': 'struct', 'bases': [], 'ctor': 'x: float = 0.0, y: float = 0.0, z: float = 0.0, w: float = 0.0', 'props': {'w': ['double', 'rw'], 'x': ['double', 'rw'], 'y': ['double', 'rw'], 'z': ['double', 'rw']}, 'methods': {'add': ['b', False], 'rotator': ['', False]}, 'values': []},
    "World": {'kind': 'class', 'bases': ['Object'], 'ctor': "outer: Object | None = None, name: Name | str = 'None'", 'props': {}, 'methods': {}, 'values': []},
}
FUNCTIONS: Dict[str, str] = {
    "get_default_object": "type: Class | type",
    "get_editor_subsystem": "subsystem: Class | type[_EditorSubsystemTypeVar]",
    "get_engine_subsystem": "subsystem: Class | type[_EngineSubsystemTypeVar]",
    "load_class": "outer: Object | None, name: str, type: Class | type = Object.static_class()",
    "load_object": "outer: Object | None, name: str, type: Class | type = Object.static_class(), follow_redirectors: bool = True",
    "log": "arg: Any",
    "log_error": "arg: Any",
    "log_warning": "arg: Any",
    "new_object": "type: Class | type, outer: Object | None = None, name: Name | str = '', base_type: Object | None = None",
}
# API-END

# Our own C++ classes (ue5/Source/OpenGrid/OpenGridCarPawn.h, OpenGridVehicleComponent.h); the test compares them with the headers.
PROJECT = {
    "OpenGridCarPawn": {
        "vehicle": ["OpenGridVehicleComponent", "ro"], "body_mesh_asset": ["StaticMesh", "rw"], "deformable_body_mesh_asset": ["SkeletalMesh", "rw"],
        "stock_wing_mesh_asset": ["StaticMesh", "rw"], "wheel_meshes": ["Array[StaticMesh]", "rw"], "caliper_meshes": ["Array[StaticMesh]", "rw"],
    },
    "OpenGridVehicleComponent": {"car_config_relative_path": ["str", "rw"]},
}


# ---------------------------------------------------------------------------
# The recorded world
# ---------------------------------------------------------------------------

class World_:
    """Everything the scripts made. `faults` switches failures on."""

    def __init__(self) -> None:
        self.project = ""                                 # folder of the .uproject
        self.assets: Dict[str, Any] = {}                  # /Game/... -> object
        self.folders: set = set()
        self.log: List[tuple] = []                        # (level, text)
        self.level = "/Temp/Untitled_1"
        self.actors: List[Any] = []
        self.levels: Dict[str, List[Any]] = {}            # saved levels
        self.cpp = True                                   # is the project's C++ there?
        self.faults: Dict[str, Any] = {}                  # fail_files, manager_silent, manager_raises, wrong_names, no_components, no_socket_rename, task_silent
        self.imports: List[tuple] = []                    # (way, file name)

    def put(self, path: str, obj: Any) -> Any:
        obj._path = path
        self.assets[path] = obj
        self.folders.add(path.rsplit("/", 1)[0])
        return obj


WORLD = World_()


def reset(project: str) -> World_:
    global WORLD
    WORLD = World_()
    WORLD.project = project
    for name in ("DefaultGLTFPipeline", "DefaultGLTFAssetsPipeline"):
        WORLD.put(f"/Interchange/Pipelines/{name}", _cls("InterchangeGLTFPipeline" if name == "DefaultGLTFPipeline" else "InterchangeGenericAssetsPipeline")())
    WORLD.put("/Engine/BasicShapes/Cube", _cls("StaticMesh")())
    return WORLD


# ---------------------------------------------------------------------------
# Types from the table
# ---------------------------------------------------------------------------

def _split(text: str) -> List[str]:
    out, depth, cur = [], 0, ""
    for ch in text:
        depth += ch in "([{"
        depth -= ch in ")]}"
        if ch == "," and depth == 0:
            out.append(cur)
            cur = ""
        else:
            cur += ch
    return [p.strip() for p in out + [cur] if p.strip()]


def _signature(text: str) -> inspect.Signature:
    params = []
    for part in _split(text):
        name, eq, _ = part.partition("=")
        name = name.split(":")[0].strip()
        if name.startswith("*"):                          # Epic's page lists no names for the largest structs: nothing may be passed here
            continue
        params.append(inspect.Parameter(name, inspect.Parameter.POSITIONAL_OR_KEYWORD, default=None if eq else inspect.Parameter.empty))
    return inspect.Signature(sorted(params, key=lambda p: p.default is not inspect.Parameter.empty))


def _check(where: str, typ: str, value: Any) -> Any:
    """Would Unreal's Python take this value for this type? Raises TypeError like the real module."""
    def no() -> None:
        raise TypeError(f"{where}: cannot convert {type(value).__name__} {value!r} to {typ}")
    if typ.startswith("Array["):
        if not isinstance(value, (list, tuple)):
            no()
        return [_check(where, typ[6:-1], v) for v in value]
    if typ == "bool":
        if not isinstance(value, bool):
            no()
    elif typ in ("float", "double"):
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            no()
        return float(value)
    elif typ in ("int32", "uint8", "int8", "int64", "uint32"):
        if isinstance(value, bool) or not isinstance(value, int):
            no()
    elif typ in ("str", "Name"):
        if not isinstance(value, str):
            no()
    elif typ.startswith("type("):
        if not (isinstance(value, type) and issubclass(value, _Object)) and not (isinstance(value, _Object) and value._name == "Class"):
            no()
    elif typ in API and API[typ]["kind"] == "enum":
        if not (isinstance(value, _EnumValue) and value.enum == typ):
            no()
    elif typ in API and API[typ]["kind"] == "struct":
        if not (isinstance(value, _Object) and value._name == typ):
            no()
    elif value is not None and typ in _KNOWN_BASES and not (isinstance(value, _Object) and (typ == value._name or typ in value._bases)):
        no()
    return value


class _EnumValue:
    def __init__(self, enum: str, name: str) -> None:
        self.enum, self.name = enum, name

    def __repr__(self) -> str:
        return f"{self.enum}.{self.name}"


class _EnumMeta(type):
    def __getattr__(cls, name: str) -> Any:
        raise AttributeError(f"type object '{cls.__name__}' has no attribute '{name}' (not on Epic's page)")


class _Meta(type):
    def __getattr__(cls, name: str) -> Any:
        raise AttributeError(f"type object '{cls.__name__}' has no attribute '{name}' (not on Epic's page, or not in the table: fake_unreal.py update)")


DEFAULTS: Dict[str, Any] = {"bool": False, "float": 0.0, "double": 0.0, "int32": 0, "str": "", "Name": "None"}


class _Object(metaclass=_Meta):
    _name = "Object"
    _kind = "class"
    _bases: tuple = ()
    _props: Dict[str, List[str]] = {}
    _ctor = "outer=None, name='None'"

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        bound = _signature(self._ctor).bind(*args, **kwargs)
        self.__dict__["values"] = {}
        self.__dict__["_path"] = f"/Engine/Transient.{self._name}_{id(self)}"
        for k, v in bound.arguments.items():
            if self._name == "Transform":
                typ = {"location": "Vector", "rotation": "Rotator", "scale": "Vector"}[k]
                self.values[{"location": "translation", "rotation": "rotation", "scale": "scale3d"}[k]] = _turned(_check(f"Transform({k})", typ, v))
            elif k in self._props and self._kind == "struct":
                self.values[k] = _check(f"{self._name}.{k}", self._props[k][0], v)
            else:
                self.values["_" + k] = v
        BORN.get(self._name, lambda o: None)(self)

    # --- the methods every object has (page _ObjectBase / StructBase) ---
    def get_editor_property(self, name: str) -> Any:
        if name not in self._props:
            raise Exception(f"{self._name}: Failed to find property '{name}' for attribute '{name}' on '{self._name}'")
        if name not in self.values:
            typ = self._props[name][0]
            if typ in DEFAULTS:
                self.values[name] = DEFAULTS[typ]
            elif typ in PROJECT or (typ in API and API[typ]["kind"] in ("struct", "class") and self._props[name][1] == "ro"):
                self.values[name] = _cls(typ)()
            elif typ in API and API[typ]["kind"] == "struct":
                self.values[name] = _cls(typ)()
            elif typ.startswith("Array["):
                self.values[name] = []
            else:
                self.values[name] = None
        return self.values[name]

    def set_editor_property(self, name: str, value: Any, notify_mode: Any = None) -> None:
        if name not in self._props:
            raise Exception(f"{self._name}: Failed to find property '{name}' for attribute '{name}' on '{self._name}'")
        if self._props[name][1] == "ro":
            raise Exception(f"{self._name}: Property '{name}' for attribute '{name}' on '{self._name}' is read-only and cannot be set")
        self.values[name] = _check(f"{self._name}.{name}", self._props[name][0], value)

    def get_path_name(self) -> str:
        return self._path if "." in self._path else f"{self._path}.{self._path.rsplit('/', 1)[-1]}"

    def get_name(self) -> str:
        return self.get_path_name().rsplit(".", 1)[-1]

    def __getattr__(self, name: str) -> Any:
        if self._kind == "struct" and name in self._props:
            return self.get_editor_property(name)
        raise AttributeError(f"'{self._name}' object has no attribute '{name}' (not on Epic's page, or not in the table: fake_unreal.py update)")

    def __setattr__(self, name: str, value: Any) -> None:
        if name in self.__dict__ or name.startswith("_"):
            self.__dict__[name] = value
        elif self._kind == "struct" and name in self._props:
            self.set_editor_property(name, value)
        else:
            raise AttributeError(f"'{self._name}' object attribute '{name}' cannot be set directly here: use set_editor_property")


_CLASSES: Dict[str, Any] = {}
_KNOWN_BASES: set = set()


def _method(cls_name: str, name: str, sig: str, static: bool) -> Any:
    signature = _signature(sig)
    types = dict(re.findall(r"(\w+):\s*([^=,]+)", sig))

    def run(self: Any, *args: Any, **kwargs: Any) -> Any:
        try:
            bound = signature.bind(*args, **kwargs)
        except TypeError as exc:
            raise TypeError(f"{cls_name}.{name}({sig}): {exc}") from None
        for k, v in bound.arguments.items():
            if k in types:
                _check(f"{cls_name}.{name}({k})", types[k].strip(), v)
        bound.apply_defaults()
        impl = DO.get(f"{cls_name}.{name}") or DO.get(name)
        if impl is None:
            raise NotImplementedError(f"fake_unreal.py has no behaviour for {cls_name}.{name}")
        return impl(self, **bound.arguments) if not static else impl(**bound.arguments)

    return staticmethod(lambda *a, **k: run(None, *a, **k)) if static else run


def _cls(name: str) -> Any:
    if name in _CLASSES:
        return _CLASSES[name]
    if name in PROJECT:
        cls = _Meta(name, (_Object,), {"_name": name, "_bases": ("Pawn", "Actor", "Object") if name.endswith("Pawn") else ("ActorComponent", "Object"), "_props": PROJECT[name]})
    elif name not in API:
        raise AttributeError(f"module 'unreal' has no attribute '{name}' (not on Epic's page, or not in the table: fake_unreal.py update)")
    elif API[name]["kind"] == "enum":
        cls = _EnumMeta(name, (), {v: _EnumValue(name, v) for v in API[name]["values"]})
    else:
        spec = API[name]
        body: Dict[str, Any] = {"_name": name, "_kind": spec["kind"], "_bases": tuple(spec["bases"]), "_props": spec["props"], "_ctor": spec["ctor"]}
        for m, (sig, static) in spec["methods"].items():
            body[m] = _method(name, m, sig, static)
        parents = tuple(_cls(b) for b in spec["bases"] if b in API and b != "Object")[:1]
        cls = _Meta(name, parents or (_Object,), body)
    _CLASSES[name] = cls
    return cls


def __getattr__(name: str) -> Any:
    if name.startswith("__"):
        raise AttributeError(name)
    if name in FUNCTIONS:
        return _method("unreal", name, FUNCTIONS[name], True)
    return _cls(name)


# ---------------------------------------------------------------------------
# Behaviour (ours, after the documentation)
# ---------------------------------------------------------------------------

DO: Dict[str, Any] = {}
BORN: Dict[str, Any] = {}


def _does(*names: str) -> Any:
    def add(fn: Any) -> Any:
        for n in names:
            DO[n] = fn
        return fn
    return add


def _make(name: str, **values: Any) -> Any:
    obj = _cls(name)()
    for k, v in values.items():
        assert k in obj._props or k.startswith("_"), k
        obj.values[k] = v
    return obj


_does("unreal.log")(lambda arg: WORLD.log.append(("log", str(arg))))
_does("unreal.log_warning")(lambda arg: WORLD.log.append(("warning", str(arg))))
_does("unreal.log_error")(lambda arg: WORLD.log.append(("error", str(arg))))
_does("unreal.new_object")(lambda type, outer=None, name="", base_type=None: type())


def _subsystem_kind(fn: str, base: str) -> Any:
    def get(subsystem: Any) -> Any:
        if base not in subsystem._bases:
            raise TypeError(f"{fn}: {subsystem._name} is not an {base}")
        return subsystem()
    return get


DO["unreal.get_editor_subsystem"] = _subsystem_kind("get_editor_subsystem", "EditorSubsystem")
DO["unreal.get_engine_subsystem"] = _subsystem_kind("get_engine_subsystem", "EngineSubsystem")


@_does("unreal.load_class")
def _load_class(outer: Any, name: str, type: Any = None) -> Any:
    if name == "/Script/OpenGrid.OpenGridCarPawn" and WORLD.cpp:
        return _make("Class", _of="OpenGridCarPawn")
    return None


@_does("unreal.load_object")
def _load_object(outer: Any, name: str, type: Any = None, follow_redirectors: bool = True) -> Any:
    if WORLD.cpp and name.startswith("/Script/OpenGrid") and name.split(".")[-1] in ROW_STRUCTS.get(name.split(".")[0], ()):
        return _make("ScriptStruct", _of=name)
    return None


ROW_STRUCTS: Dict[str, set] = {}                          # /Script/<module> -> struct names, filled by the test from the C++ headers


@_does("unreal.get_default_object")
def _get_default_object(type: Any) -> Any:
    return type.values.setdefault("_cdo", _cls(type.values["_of"])())


# paths and system
BORN["Transform"] = lambda t: (t.values.setdefault("rotation", _turned(_cls("Rotator")())), t.values.setdefault("scale3d", _cls("Vector")(1.0, 1.0, 1.0)))
_does("Paths.project_dir")(lambda: WORLD.project + "/")
_does("Quat.rotator")(lambda self: self.values["_turn"])          # turns are kept as they were given


def _turned(value: Any) -> Any:
    return _make("Quat", _turn=value) if value._name == "Rotator" else value


_does("Paths.project_saved_dir")(lambda: WORLD.project + "/Saved/")
_does("Paths.project_log_dir")(lambda: WORLD.project + "/Saved/Logs/")
_does("Paths.project_content_dir")(lambda: WORLD.project + "/Content/")
_does("Paths.convert_relative_path_to_full")(lambda path, base_path="": os.path.abspath(path))
_does("SystemLibrary.get_engine_version")(lambda: "5.8.0-fake")


# assets
def _pkg(path: str) -> str:
    return path.split(".")[0]


_does("EditorAssetLibrary.does_asset_exist")(lambda asset_path: _pkg(asset_path) in WORLD.assets)
_does("EditorAssetLibrary.load_asset")(lambda asset_path: WORLD.assets.get(_pkg(asset_path)))
_does("EditorAssetLibrary.does_directory_exist")(lambda directory_path: any(f == directory_path or f.startswith(directory_path + "/") for f in WORLD.folders))
_does("EditorAssetLibrary.make_directory")(lambda directory_path: WORLD.folders.add(directory_path) or True)
_does("EditorAssetLibrary.delete_asset")(lambda asset_path_to_delete: WORLD.assets.pop(_pkg(asset_path_to_delete), None) is not None)
_does("EditorAssetLibrary.save_loaded_asset")(lambda asset_to_save, only_if_is_dirty=True: asset_to_save.values.__setitem__("_saved", True) or True)


@_does("EditorAssetLibrary.list_assets")
def _list_assets(directory_path: str, recursive: bool = True, include_folder: bool = False) -> List[str]:
    return [f"{p}.{p.rsplit('/', 1)[1]}" for p in WORLD.assets if (p.startswith(directory_path + "/") if recursive else p.rsplit("/", 1)[0] == directory_path)]


@_does("EditorAssetLibrary.rename_asset")
def _rename_asset(source_asset_path: str, destination_asset_path: str) -> bool:
    a, b = _pkg(source_asset_path), _pkg(destination_asset_path)
    if a not in WORLD.assets or b in WORLD.assets:
        return False
    WORLD.put(b, WORLD.assets.pop(a))
    return True


@_does("EditorAssetLibrary.save_directory")
def _save_directory(directory_path: str, only_if_is_dirty: bool = True, recursive: bool = True) -> bool:
    for p, a in WORLD.assets.items():
        if p.startswith(directory_path + "/"):
            a.values["_saved"] = True
    return True


_does("AssetToolsHelpers.get_asset_tools")(lambda: _cls("AssetTools")())


@_does("AssetTools.create_asset")
def _create_asset(self: Any, asset_name: str, package_path: str, asset_class: Any, factory: Any, calling_context: str = "None", overwrite_existing: bool = False) -> Any:
    wants = {"Material": "MaterialFactoryNew", "MaterialInstanceConstant": "MaterialInstanceConstantFactoryNew", "Blueprint": "BlueprintFactory", "DataTable": "DataTableFactory"}
    if factory._name != wants[asset_class._name]:
        raise TypeError(f"create_asset: {factory._name} does not make a {asset_class._name}")
    path = f"{package_path}/{asset_name}"
    if path in WORLD.assets:
        return None                                      # without a person to answer "overwrite?", nothing is made
    obj = asset_class()
    if asset_class._name == "Blueprint":
        parent = factory.get_editor_property("parent_class")
        obj.values["_generated"] = _make("Class", _of=parent.values["_of"])
        obj.values["_components"] = {}
    if asset_class._name == "DataTable":
        obj.values["_struct"] = factory.get_editor_property("struct")
        assert obj.values["_struct"] is not None, "DataTableFactory without a row struct opens a dialog"
    return WORLD.put(path, obj)


# imports
def _glb(path: str) -> Dict[str, Any]:
    with open(path, "rb") as f:
        head = f.read(20)
        return json.loads(f.read(struct.unpack("<I", head[12:16])[0]))


def _import_glb(path: str, folder: str, name: str, pipelines: List[Any], way: str) -> List[Any]:
    file = os.path.basename(path)
    WORLD.imports.append((way, file))
    if file in WORLD.faults.get("fail_files", ()):
        return []
    gltf = _glb(path)
    generic = next((p for p in pipelines if p._name == "InterchangeGenericAssetsPipeline"), None)
    opts = {"morph": False, "colour": False, "materials": True, "nanite": False}
    if generic is not None:
        common, mesh, mat = (generic.get_editor_property(k) for k in ("common_meshes_properties", "mesh_pipeline", "material_pipeline"))
        name = generic.get_editor_property("asset_name") or name
        option = common.get_editor_property("vertex_color_import_option")
        opts = {
            "morph": common.get_editor_property("convert_statics_with_morph_targets_to_skeletals") and mesh.get_editor_property("import_skeletal_meshes") and mesh.get_editor_property("import_morph_targets"),
            "colour": option is not None and option.name == "IVCIO_REPLACE", "materials": mat.get_editor_property("import_materials"), "nanite": mesh.get_editor_property("build_nanite"),
        }
    else:
        name = os.path.splitext(file)[0].replace("-", "_")
    if WORLD.faults.get("wrong_names"):
        name = f"SM_{name}"
    prims = [p for m in gltf["meshes"] for p in m["primitives"]]
    slots = [re.sub(r"[^A-Za-z0-9_]", "_", m["name"]) for m in gltf.get("materials", [])]
    made = []
    for s in slots if opts["materials"] else []:
        made.append(WORLD.assets.get(f"{folder}/{s}") or WORLD.put(f"{folder}/{s}", _cls("Material")()))
    targets = any(p.get("targets") for p in prims)
    obj = _cls("SkeletalMesh" if targets and opts["morph"] else "StaticMesh")()
    obj.values["_sockets"] = {}
    obj.values["_colour"] = opts["colour"] and any("COLOR_0" in p["attributes"] for p in prims)
    if obj._name == "SkeletalMesh":
        obj.values["_morphs"] = [n for m in gltf["meshes"] for n in m.get("extras", {}).get("targetNames", [])]
        obj.values["skeleton"] = WORLD.put(f"{folder}/{name}_Skeleton", _cls("Skeleton")())
    else:
        obj.values["static_materials"] = [_make("StaticMaterial", material_slot_name=s, _material=WORLD.assets.get(f"{folder}/{s}")) for s in slots]
        obj.values["_nanite"] = _make("MeshNaniteSettings", enabled=opts["nanite"])
    return made + [WORLD.put(f"{folder}/{name}", obj)]


_does("InterchangeManager.get_interchange_manager_scripted")(lambda: _cls("InterchangeManager")())
_does("InterchangeManager.create_source_data")(lambda file_name: _make("InterchangeSourceData", _file=file_name) if os.path.isfile(file_name) else None)
_does("InterchangeManager.can_translate_source_data")(lambda self, source_data, scene_import_only=False: source_data.values["_file"].endswith(".glb"))


@_does("InterchangeManager.import_asset")
def _manager_import(self: Any, content_path: str, source_data: Any, import_asset_parameters: Any) -> Any:
    if WORLD.faults.get("manager_raises"):
        raise RuntimeError("Interchange is switched off (test)")
    if not import_asset_parameters.get_editor_property("is_automated"):
        raise AssertionError("this import would open a window and wait for a person")
    pipes = [p.values["_object"] for p in import_asset_parameters.get_editor_property("override_pipelines")]
    out = _import_glb(source_data.values["_file"], content_path, import_asset_parameters.get_editor_property("destination_name"), pipes, "manager")
    return None if WORLD.faults.get("manager_silent") else out or None


@_does("InterchangePipelineStackOverride.add_pipeline")
def _add_pipeline(self: Any, pipeline_base: Any) -> None:
    self.get_editor_property("override_pipelines").append(_make("SoftObjectPath", _object=pipeline_base))


@_does("AssetTools.import_asset_tasks")
def _import_tasks(self: Any, import_tasks: List[Any]) -> None:
    for t in import_tasks:
        get = t.get_editor_property
        assert get("automated"), "this import would open a window and wait for a person"
        path, folder, name = get("filename"), get("destination_path"), get("destination_name")
        ext, file, out = os.path.splitext(path)[1].lower(), os.path.basename(path), []
        if not os.path.isfile(path):
            pass
        elif ext == ".glb":
            options = get("options")
            pipes = [p.values["_object"] for p in options.get_editor_property("override_pipelines")] if options is not None else []
            if not WORLD.faults.get("task_silent"):
                out = _import_glb(path, folder, name, pipes, "task")
        elif file in WORLD.faults.get("fail_files", ()):
            WORLD.imports.append(("task", file))
        elif ext == ".csv":
            factory = get("factory")
            table = WORLD.put(f"{folder}/{name}", _cls("DataTable")())
            table.values["_struct"] = factory.get_editor_property("automated_import_settings").get_editor_property("import_row_struct")
            _fill(table, path, table.values["_struct"])
            out = [table]
        else:
            WORLD.imports.append(("task", file))
            out = [WORLD.assets.get(f"{folder}/{name}") or WORLD.put(f"{folder}/{name}", _cls("SoundWave" if ext == ".wav" else "Texture2D")())]
        t.values["_objects"] = out


_does("AssetImportTask.get_objects")(lambda self: self.values.get("_objects", []))


@_does("DataTable.fill_from_csv_file")
def _fill(self: Any, csv_file_path: str, import_row_struct: Any = None) -> bool:
    import csv
    if WORLD.faults.get("no_csv_fill") and not self.values.get("_struct_by_import"):
        self.values["_struct_by_import"] = True
        return False
    with open(csv_file_path, newline="", encoding="utf-8-sig") as f:
        self.values["_rows"] = [r[0] for r in list(csv.reader(f))[1:] if r]
    return True


_does("DataTable.get_row_names")(lambda self: self.values.get("_rows", []))


# meshes
_does("StaticMesh.find_socket")(lambda self, socket_name: self.values["_sockets"].get(socket_name))
_does("StaticMesh.add_socket")(lambda self, socket: self.values["_sockets"].__setitem__(socket.get_editor_property("socket_name"), socket))
_does("StaticMeshEditorSubsystem.get_nanite_settings")(lambda self, static_mesh: static_mesh.values.setdefault("_nanite", _make("MeshNaniteSettings")))
_does("StaticMeshEditorSubsystem.set_nanite_settings")(lambda self, static_mesh, nanite_settings, apply_changes=True: static_mesh.values.__setitem__("_nanite", nanite_settings))
_does("SkeletalMesh.get_all_morph_target_names")(lambda self: self.values["_morphs"])
_does("SkeletalMesh.find_socket_and_index")(lambda self, socket_name: (self.values["_sockets"].get(socket_name), 0))
_does("SkeletalMesh.add_socket")(lambda self, socket, add_to_skeleton=False: self.values["_sockets"].__setitem__(socket.get_editor_property("socket_name"), socket))
_does("SkeletalMesh.remove_socket")(lambda self, socket_name: self.values["_sockets"].pop(socket_name, None) is not None)
_does("SkeletalMeshSocket.set_socket_parent")(lambda self, skeletal_mesh, bone_name: self.values.__setitem__("_bone", bone_name))
_does("SkeletalMeshSocket.set_socket_local_transform")(lambda self, transform: self.values.__setitem__("_transform", transform))
_does("AnimPoseExtensions.get_reference_pose")(lambda skeleton: _make("AnimPose"))
_does("AnimPoseExtensions.get_bone_names")(lambda pose: ["Root"])


@_does("SkeletalMesh.rename_socket")
def _rename_socket(self: Any, old_name: str, new_name: str) -> bool:
    if WORLD.faults.get("no_socket_rename") or old_name not in self.values["_sockets"]:
        return False
    self.values["_sockets"][new_name] = self.values["_sockets"].pop(old_name)
    return True


@_does("StaticMesh.set_material")
def _mesh_set_material(self: Any, material_index: int, new_material: Any) -> None:
    self.values["static_materials"][material_index].values["_material"] = new_material


# materials
PINS = {
    "Multiply": ["A", "B"], "LinearInterpolate": ["A", "B", "Alpha"], "ComponentMask": ["None"], "TextureSampleParameter2D": ["UVs", "Tex", "MipValue"],
    "MakeMaterialAttributes": ["BaseColor", "Metallic", "Specular", "Roughness", "Anisotropy", "EmissiveColor", "Opacity", "OpacityMask", "Normal", "ClearCoat", "ClearCoatRoughness", "AmbientOcclusion"],
}
OUTS = {"TextureSampleParameter2D": ["RGB", "R", "G", "B", "A", "RGBA"]}


@_does("MaterialEditingLibrary.create_material_expression")
def _expression(material: Any, expression_class: Any, node_pos_x: int = 0, node_pos_y: int = 0) -> Any:
    node = expression_class()
    node.values["_in"] = {}
    material.values.setdefault("_nodes", []).append(node)
    return node


def _short(node: Any) -> str:
    return node._name.replace("MaterialExpression", "")


@_does("MaterialEditingLibrary.connect_material_expressions")
def _connect(from_expression: Any, from_output_name: str, to_expression: Any, to_input_name: str) -> bool:
    pins = PINS.get(_short(to_expression), [])
    if (to_input_name and to_input_name not in pins) or not pins or (from_output_name and from_output_name not in OUTS.get(_short(from_expression), [])):
        return False
    to_expression.values["_in"][to_input_name or pins[0]] = (from_expression, from_output_name)
    return True


@_does("MaterialEditingLibrary.connect_material_property")
def _connect_property(from_expression: Any, from_output_name: str, property_: Any) -> bool:
    _check("connect_material_property", "MaterialProperty", property_)
    if from_output_name and from_output_name not in OUTS.get(_short(from_expression), []):
        return False
    mat = next(m for m in WORLD.assets.values() if from_expression in m.values.get("_nodes", []))
    mat.values.setdefault("_result", {})[property_.name] = (from_expression, from_output_name)
    return True


@_does("MaterialEditingLibrary.recompile_material")
def _recompile(material: Any) -> List[str]:
    """What Unreal's compiler would say about the mistakes we know."""
    errors = []
    kinds = {"SAMPLERTYPE_COLOR": ("TC_DEFAULT", True), "SAMPLERTYPE_NORMAL": ("TC_NORMALMAP", False), "SAMPLERTYPE_MASKS": ("TC_MASKS", False)}
    for n in material.values.get("_nodes", []):
        if _short(n) == "TextureSampleParameter2D":
            tex, kind = n.get_editor_property("texture"), kinds[n.get_editor_property("sampler_type").name]
            got = (tex.get_editor_property("compression_settings").name, tex.get_editor_property("srgb")) if tex is not None else None
            if got != kind:
                errors.append(f"Sampler type is {n.get_editor_property('sampler_type').name}, the texture is {got}")
    if not material.values.get("_result"):
        errors.append("nothing is connected to the material")
    if "MP_MATERIAL_ATTRIBUTES" in material.values.get("_result", {}) and not material.get_editor_property("use_material_attributes"):
        errors.append("material attributes are connected but not switched on")
    return errors


_does("MaterialEditingLibrary.delete_all_material_expressions")(lambda material: (material.values.pop("_nodes", None), material.values.pop("_result", None)) and None)
_does("MaterialEditingLibrary.get_material_expression_input_names")(lambda material_expression: PINS.get(_short(material_expression), []))
_does("MaterialEditingLibrary.set_base_material_usage")(lambda material, usage, value=True: material.values.setdefault("_usage", set()).add(usage.name))
_does("MaterialEditingLibrary.has_material_usage")(lambda material, usage: usage.name in material.values.get("_usage", set()))
_does("MaterialEditingLibrary.set_material_instance_parent")(lambda instance, new_parent: instance.values.__setitem__("_parent", new_parent))
_does("MaterialEditingLibrary.update_material_instance")(lambda instance: None)


def _set_parameter(instance: Any, parameter_name: str, value: Any, association: Any = None) -> bool:
    names = [n.get_editor_property("parameter_name") for n in instance.values["_parent"].values.get("_nodes", []) if "parameter_name" in n._props]
    instance.values.setdefault("_parameters", {})[parameter_name] = value
    return parameter_name in names


_does("MaterialEditingLibrary.set_material_instance_vector_parameter_value", "MaterialEditingLibrary.set_material_instance_texture_parameter_value")(_set_parameter)


# levels and actors
COMPONENTS = {
    "DirectionalLight": "DirectionalLightComponent", "PointLight": "PointLightComponent", "SkyLight": "SkyLightComponent",
    "ExponentialHeightFog": "ExponentialHeightFogComponent", "StaticMeshActor": "StaticMeshComponent",
}


@_does("EditorActorSubsystem.spawn_actor_from_class")
def _spawn(self: Any, actor_class: Any, location: Any, rotation: Any = None, transient: bool = False) -> Any:
    _check("spawn_actor_from_class(location)", "Vector", location)
    actor = actor_class()
    actor.values.update(_label=actor._name, _at=location, _rotation=rotation, _components=[_cls(COMPONENTS[actor._name])()] if actor._name in COMPONENTS else [])
    actor.values["root_component"] = actor.values["_components"][0] if actor.values["_components"] else None
    WORLD.actors.append(actor)
    return actor


_does("EditorActorSubsystem.get_all_level_actors")(lambda self: list(WORLD.actors))


@_does("EditorActorSubsystem.destroy_actors")
def _destroy(self: Any, actors_to_destroy: List[Any]) -> bool:
    WORLD.actors = [a for a in WORLD.actors if a not in actors_to_destroy]
    return True


_does("get_actor_label")(lambda self, create_if_none=True: self.values["_label"])
_does("set_actor_label")(lambda self, new_actor_label, mark_dirty=True: self.values.__setitem__("_label", new_actor_label))
_does("set_actor_scale3d")(lambda self, new_scale3d: self.values.__setitem__("_scale", new_scale3d))
_does("get_component_by_class")(lambda self, component_class=None: next((c for c in self.values["_components"] if isinstance(c, component_class)), None))
@_does("UnrealEditorSubsystem.get_editor_world")
def _world(self: Any) -> Any:
    world = _cls("World")()
    world._path = WORLD.level
    return world


@_does("LevelEditorSubsystem.new_level")
def _new_level(self: Any, asset_path: str, is_partitioned_world: bool = False) -> bool:
    if WORLD.faults.get("no_level"):
        return False
    WORLD.level, WORLD.actors = asset_path, []
    return _save_level(self)


@_does("LevelEditorSubsystem.load_level")
def _load_level(self: Any, asset_path: str) -> bool:
    if asset_path not in WORLD.levels:
        return False
    WORLD.level, WORLD.actors = asset_path, list(WORLD.levels[asset_path])
    return True


@_does("LevelEditorSubsystem.save_current_level")
def _save_level(self: Any) -> bool:
    if not WORLD.level.startswith("/Game/"):
        return False
    WORLD.levels[WORLD.level] = list(WORLD.actors)
    file = os.path.join(WORLD.project, "Content", *WORLD.level.split("/")[2:]) + ".umap"
    os.makedirs(os.path.dirname(file), exist_ok=True)
    open(file, "w").close()
    return True


# components
@_does("SubobjectDataSubsystem.k2_gather_subobject_data_for_instance")
def _gather_instance(self: Any, context: Any) -> List[Any]:
    return [_make("SubobjectDataHandle", _data=_make("SubobjectData", _object=context, _variable=context.values["_label"]))]


@_does("SubobjectDataSubsystem.k2_gather_subobject_data_for_blueprint")
def _gather_blueprint(self: Any, context: Any) -> List[Any]:
    out = [_make("SubobjectDataHandle", _data=_make("SubobjectData", _object=context, _variable=context.get_name()))]
    return out + [_make("SubobjectDataHandle", _data=_make("SubobjectData", _object=c, _variable=n)) for n, c in context.values["_components"].items()]


@_does("SubobjectDataSubsystem.add_new_subobject")
def _add_subobject(self: Any, params: Any) -> Any:
    owner = params.get_editor_property("parent_handle").values["_data"].values["_object"]
    if WORLD.faults.get("no_components"):
        return _make("SubobjectDataHandle"), "refused (test)"
    comp = params.get_editor_property("new_class")()
    comp.values["_owner"] = owner
    if owner._name == "Blueprint":
        assert params.get_editor_property("blueprint_context") is owner, "a Blueprint's part needs blueprint_context"
        owner.values["_components"][comp._name] = comp
    else:
        owner.values["_components"].append(comp)
        if owner.values["root_component"] is None:
            owner.values["root_component"] = comp
    return _make("SubobjectDataHandle", _data=_make("SubobjectData", _object=comp, _variable=comp._name)), ""


@_does("SubobjectDataSubsystem.rename_subobject")
def _rename_subobject(self: Any, handle: Any, new_name: Any) -> bool:
    _check("rename_subobject(new_name)", "Text", new_name)
    data, name = handle.values["_data"], new_name.values["_value"]
    owner = data.values["_object"].values["_owner"]
    if owner._name == "Blueprint":
        owner.values["_components"][name] = owner.values["_components"].pop(data.values["_variable"])
    data.values["_variable"] = name
    data.values["_object"].values["_label"] = name
    return True


_does("SubobjectDataSubsystem.k2_find_subobject_data_from_handle")(lambda self, handle: handle.values.get("_data"))
_does("SubobjectDataBlueprintFunctionLibrary.is_handle_valid")(lambda data_handle: "_data" in data_handle.values)
_does("SubobjectDataBlueprintFunctionLibrary.get_associated_object")(lambda data: data.values["_object"])
_does("SubobjectDataBlueprintFunctionLibrary.get_object_for_blueprint")(lambda data, blueprint: data.values["_object"])
_does("SubobjectDataBlueprintFunctionLibrary.get_variable_name")(lambda data: data.values["_variable"])


def _keep(key: str) -> Any:
    return lambda self, *a, **k: self.values.__setitem__(key, next(iter(k.values())))


for _n in ("set_intensity", "set_light_color", "set_cast_shadows", "set_attenuation_radius", "set_fog_inscattering_color", "set_mobility", "set_world_scale3d"):
    _does(_n)(_keep("_" + _n[4:]))
_does("set_static_mesh")(lambda self, new_mesh: self.values.__setitem__("static_mesh", new_mesh) or True)


@_does("StaticMeshComponent.set_material", "InstancedStaticMeshComponent.set_material")
def _component_set_material(self: Any, element_index: int, material: Any) -> None:
    self.values.setdefault("_override", {})[element_index] = material


def _slots(comp: Any) -> List[Any]:
    return comp.values["static_mesh"].get_editor_property("static_materials")


_does("get_material_slot_names")(lambda self: [s.get_editor_property("material_slot_name") for s in _slots(self)])
_does("get_material")(lambda self, element_index: self.values.get("_override", {}).get(element_index) or _slots(self)[element_index].values["_material"])
_does("get_instance_count")(lambda self: len(self.values.get("_instances", [])))


@_does("add_instances")
def _add_instances(self: Any, instance_transforms: List[Any], should_return_indices: bool, world_space: bool = False, update_navigation: bool = True) -> List[int]:
    for t in instance_transforms:
        _check("add_instances", "Transform", t)
    n = self.values.get("_floats", 0)
    self.values.setdefault("_instances", []).extend(instance_transforms)
    self.values["_world_space"] = world_space
    self.values.setdefault("_data", []).extend([[0.0] * n for _ in instance_transforms])
    return []


@_does("set_num_custom_data_floats")
def _num_floats(self: Any, num_custom_data_floats: int) -> None:
    self.values["_floats"] = num_custom_data_floats
    self.values["_data"] = [[0.0] * num_custom_data_floats for _ in self.values.get("_instances", [])]


@_does("set_custom_data_value")
def _custom(self: Any, instance_index: int, custom_data_index: int, custom_data_value: float, mark_render_state_dirty: bool = False) -> bool:
    self.values["_data"][instance_index][custom_data_index] = custom_data_value
    self.values["_drawn"] = mark_render_state_dirty
    return True


# splines
_does("clear_spline_points")(lambda self, update_spline=True: self.values.__setitem__("_points", []))
_does("add_spline_point")(lambda self, position, coordinate_space, update_spline=True: (_check("add_spline_point", "SplineCoordinateSpace", coordinate_space), self.values["_points"].append(position)) and None)
_does("update_spline")(lambda self: self.values.__setitem__("_updated", True))
_does("set_closed_loop")(lambda self, closed_loop, update_spline=True: self.values.__setitem__("_closed", closed_loop))

# Blueprints
_does("Blueprint.generated_class")(lambda self: self.values["_generated"])
_does("BlueprintEditorLibrary.compile_blueprint")(lambda blueprint: blueprint.values.__setitem__("_compiled", True) or True)


# ---------------------------------------------------------------------------
# update: the table from Epic's pages
# ---------------------------------------------------------------------------

def _update(extra: List[str]) -> None:
    import ast
    import html
    import tempfile
    import time
    import urllib.error
    import urllib.request

    here = os.path.dirname(os.path.abspath(__file__))
    cache = os.environ.get("UNREAL_DOCS_CACHE") or tempfile.mkdtemp(prefix="unreal_docs_")

    def page(kind: str, name: str) -> str:
        file = os.path.join(cache, f"{kind}_{name}.html")
        if os.path.isfile(file):
            with open(file, encoding="utf-8") as f:
                return f.read()
        url = f"{DOCS}/{kind}/{name}{'.html' if kind == 'module' else ''}?application_version={VERSION}"
        for attempt in range(3):
            try:
                with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=60) as r:
                    text = r.read().decode("utf-8", "replace")
                break
            except urllib.error.HTTPError as exc:
                if exc.code in (403, 404):
                    return ""
                time.sleep(2 + attempt * 3)
            except OSError:
                time.sleep(2 + attempt * 3)
        else:
            raise SystemExit(f"{url} cannot be read now: table not changed")
        time.sleep(0.2)
        if f"unreal.{name}" in text or kind == "module":
            with open(file, "w", encoding="utf-8") as f:
                f.write(text)
            return text
        return ""

    def plain(s: str) -> str:
        return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", s))).replace("\u00b6", "").strip()

    read: Dict[str, Any] = {}

    def look_up(name: str) -> Any:
        if name in read:
            return read[name]
        text = next((t for t in (page(k, name) for k in ("class", "struct", "enum")) if t), "")
        if not text:
            read[name] = None
            return None
        base = re.search(r"Bases:\s*(.*?)</p>", text, re.S)
        out: Dict[str, Any] = {"base": plain(base.group(1)).split(",")[0].replace("unreal.", "").strip() if base else "", "props": {}, "methods": {}, "values": [], "ctor": "outer=None, name='None'"}
        block = re.search(r"Editor Properties:(.*?)(?:<dt class=\"sig|$)", text, re.S)
        for a, t, rw in re.findall(r"<code[^>]*>(?:<span[^>]*>)?([a-z0-9_]+)(?:</span>)?</code> \((.*?)\):\s*\[(Read-\w+)\]", block.group(1) if block else "", re.S):
            out["props"][a] = [plain(t), "ro" if rw == "Read-Only" else "rw"]
        for sig in re.findall(r'<dt class="sig[^"]*"[^>]*>(.*?)</dt>', text, re.S):
            t = plain(sig)
            if t.startswith("class unreal."):
                out["ctor"] = t.split("(", 1)[1].rsplit(")", 1)[0] if "(" in t else ""
            elif t.startswith("property "):
                continue
            elif "(" in t:
                q = re.sub(r"^(classmethod|static|abstractmethod|async) ", "", t)
                depth, end = 0, 0
                for end, ch in enumerate(q):
                    depth += (ch == "(") - (ch == ")")
                    if ch == ")" and depth == 0:
                        break
                out["methods"].setdefault(q.split("(")[0], [q[q.index("(") + 1:end], t.startswith("classmethod")])
            elif "=" in t:
                out["values"].append(t.split(":")[0].split("=")[0].strip())
        read[name] = out
        return out

    classes, words, prefixes = set(), set(), {"_"}
    for file in [f for f in (os.path.join(here, s) for s in SCRIPTS) if os.path.isfile(f)] + extra:
        with open(file, encoding="utf-8") as f:
            for node in ast.walk(ast.parse(f.read())):
                if isinstance(node, ast.Attribute):
                    words.add(node.attr)
                    if isinstance(node.value, ast.Name) and node.value.id == "unreal":
                        classes.add(node.attr)
                elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in ("getattr", "hasattr") and isinstance(node.args[0], ast.Name) and node.args[0].id == "unreal":
                    classes.update(a.value for a in node.args[1:2] if isinstance(a, ast.Constant))
                elif isinstance(node, ast.Constant) and isinstance(node.value, str):
                    words.update(re.findall(r"^\w+$", node.value))
                elif isinstance(node, ast.JoinedStr) and isinstance(node.values[0], ast.Constant) and re.match(r"^[A-Z]{4,}_", node.values[0].value):
                    prefixes.add(node.values[0].value)                          # enum values put together at run time: f"MATUSAGE_{usage}"
                elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "_node":
                    classes.update(f"MaterialExpression{a.value}" for a in node.args[1:2] if isinstance(a, ast.Constant))
                    words.update(k.arg for k in node.keywords if k.arg)
    functions = {}
    module = page("module", "unreal")
    for n in sorted(c for c in classes if c[0].islower()):
        m = re.search(r'<dt class="sig[^"]*"[^>]*id="unreal\.' + n + r'".*?</dt>', module, re.S)
        if m:
            functions[n] = plain(m.group(0)).split("(", 1)[1].rsplit(")", 1)[0].split(") \u2192")[0].split(") ->")[0]
    todo = [c for c in sorted(classes) if c[0].isupper()]
    todo += ["InterchangeSourceData", "SoftObjectPath", "Skeleton", "AnimPose", "SoundWave", "Texture2D", "SubobjectData", "SubobjectDataHandle", "StaticMaterial", "MeshNaniteSettings",
             "World", "Class", "ScriptStruct", "InterchangeGLTFPipeline", "AssetTools", "CSVImportSettings", "Actor", "Text"]
    table: Dict[str, Any] = {}
    unknown = []
    while todo:
        name = todo.pop(0)
        if name in table or name in PROJECT:
            continue
        spec = look_up(name)
        if spec is None:
            if name in classes:
                unknown.append(name)
            continue
        chain, base = [], spec["base"]
        methods = {k: v for k, v in spec["methods"].items() if k in words}
        while base and base not in ("object", "_WrapperBase", "_ObjectBase", "StructBase", "EnumBase"):
            chain.append(base)
            up = look_up(base)
            if up is None:
                break
            for k, v in up["methods"].items():
                if k in words:
                    methods.setdefault(k, v)
            base = up["base"]
        kind = "enum" if base == "EnumBase" else "struct" if base in ("StructBase", "_WrapperBase") else "class"
        props = {k: v for k, v in spec["props"].items() if k in words or (k.startswith("override_") and k[9:] in words) or (kind == "struct" and k in ("x", "y", "z", "w", "r", "g", "b", "a", "roll", "pitch", "yaw", "rotation", "scale3d", "translation"))}
        table[name] = {"kind": kind, "bases": chain, "ctor": spec["ctor"], "props": props, "methods": methods, "values": [v for v in spec["values"] if v in words or v.startswith(tuple(prefixes))]}
        todo += [t for t, _ in props.values() if re.match(r"^[A-Z]\w+$", t)]             # types of the settings we touch
    if unknown:
        print("NOT on Epic's pages (the scripts must not rely on them):", ", ".join(unknown))
    lines = ["API: Dict[str, Any] = {"] + [f"    {json.dumps(k)}: {v!r}," for k, v in sorted(table.items())] + ["}", "FUNCTIONS: Dict[str, str] = {"]
    lines += [f"    {json.dumps(k)}: {json.dumps(v, ensure_ascii=False)}," for k, v in functions.items()] + ["}"]
    with open(os.path.abspath(__file__), encoding="utf-8") as f:
        text = f.read()
    a, b = text.index("# API-BEGIN"), text.index("# API-END")
    with open(os.path.abspath(__file__), "w", encoding="utf-8") as f:
        f.write(text[:text.index("\n", a) + 1] + "\n".join(lines) + "\n" + text[b:])
    print(f"{len(table)} classes, structs and enums, {len(functions)} functions")


for _name, _spec in API.items():
    _KNOWN_BASES.update(_spec["bases"])
    _KNOWN_BASES.add(_name)
_KNOWN_BASES.update(PROJECT)

if __name__ == "__main__":
    if sys.argv[1:2] != ["update"]:
        raise SystemExit(__doc__)
    _update(sys.argv[2:])
