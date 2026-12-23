"""City roofs, landmark models and the rooms behind upper windows for Unreal Engine 5.8.

Called by ue5_import_all.py (materials, meshes) and ue5_build_city_level.py (actors); nothing happens on import, and `unreal` is only needed inside
the functions, so the shader code below can be tested without the editor (tools/ue5/test_landmark_export.py).

    roof_materials(cities_root, force)               -> {material slot of walls_<tile>.glb: material}
    import_landmarks(cities_root, city, force)       -> {"json": placements, "meshes": {id: asset}} or None
    window_room_material(cities_root, force)         -> material for the slot `glass` of the window_* pieces
    set_window_rooms(meshes, material)               gives it to every window piece
    place_landmarks(landmarks)                       -> number of actors placed in the open level
    custom_floats(rows)                              -> per-instance numbers a list of placed pieces carries

`tools` is the module with _import_glb_mesh, _import_texture_file, _create_master_material ...: ue5_import_all.py itself.

THE ROOM BEHIND A WINDOW (web/src/scene/nyc/facade.ts rayBoxRoom, rooms.ts roomAt)
  Each room is one picture of a furnished room, taken straight through its window. The shader treats the space behind the glass as a box one window wide,
  one window high and `depth` deep, follows the view ray to the box's side, floor, ceiling or back, and reads the picture where the camera saw that point:
  a point at depth z (0 glass .. 1 back wall) lies 1 / (1 + z) as far from the picture's middle as on the glass. So the room shifts like a real one.
  Per window (place_<tile>.json, after vary, r, g, b): room 0..24 = place in the 5 x 5 atlas, + 25 mirrored; lit after dark 0 / 1; depth; w, h (m) of the piece before scaling.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__)) if "__file__" in globals() else ""
CONTENT = "/Game/OpenGrid"
SHARED = f"{CONTENT}/Cities/_shared"
MATERIALS = f"{CONTENT}/Materials"
# per-instance custom data of a window: vary, r, g, b are 0..3 (M_OG_Facade_Piece)
WINDOW_DATA = {"Room": 4, "Lit": 5, "Depth": 6, "Width": 7, "Height": 8}
# roof slot: (texture set, metalness of its metal areas, roughness factor); numbers from facade.ts roofGraph
ROOFS = {"roof_flat": ("flat", 0.0, 1.0), "roof_tiles": ("tiles", 0.0, 1.0), "roof_slate": ("slate", 0.0, 1.0), "roof_metal": ("metal", 0.6, 1.0), "roof_copper": ("metal", 0.45, 1.18)}

# Local = place on the glass from the instance's pivot (cm: x along the wall, z up); ToCamera and Normal in world space.
ROOM_HLSL = """
float u = saturate(Local.x / (100.0 * Width) + 0.5);
float v = saturate(Local.z / (100.0 * Height));
float3 V = -ToCamera;
// along the wall, up, and into the room; glass bends flat rays inwards
float rx = dot(V, normalize(float3(Normal.y, -Normal.x, 0.0001))) * 0.54;
float ry = V.z * 0.64;
float rz = max(lerp(max(-dot(V, Normal), 0.05), 0.82, 0.58), 0.48);
rx = rx >= 0.0 ? max(rx, 0.001) : min(rx, -0.001);
ry = ry >= 0.0 ? max(ry, 0.001) : min(ry, -0.001);
float t = min(Depth / rz, min((rx >= 0.0 ? 1.0 - u : -u) / rx, (ry >= 0.0 ? 1.0 - v : -v) / ry));
float x = saturate(u + rx * t);
float y = saturate(v + ry * t);
float z = saturate(rz * t / Depth);
float room = floor(Room + 0.5);
if (room >= 25.0) { room -= 25.0; x = 1.0 - x; }
float s = 1.0 / (1.0 + z);
float px = clamp((x - 0.5) * s + 0.5, 0.012, 0.988);
float py = clamp((y - 0.5) * s + 0.5, 0.015, 0.985);
float row = floor(room / 5.0);
float2 at = float2((room - row * 5.0 + px) / 5.0, (row + 1.0 - py) / 5.0);
// the picture's sharpness follows the glass, not the jumps at the room's edges
float3 picture = Texture2DSampleGrad(Atlas, AtlasSampler, at, float2(ddx(u), -ddx(v)) / 5.0, float2(ddy(u), -ddy(v)) / 5.0).rgb;
return picture * lerp(DayLight, lerp(NightUnlit, NightLit, Lit), Night);
"""
# brightness of a room in the browser: by day 0.42 x 0.1, after dark 1.35 x 0.6 behind a lit window and a tenth of it behind a dark one
ROOM_LIGHT = {"Night": 1.0, "DayLight": 0.042, "NightLit": 0.81, "NightUnlit": 0.081}

# glazing bars of a glass roof every 1.2 m across and 2 m up the slope, 6 cm wide
GLASS_HLSL = """
float2 period = float2(1.2, 2.0);
float2 px = max(fwidth(UV), float2(0.0001, 0.0001));
float2 half_bar = float2(0.03, 0.03);
float2 d = abs(frac(UV / period + 0.5) - 0.5) * period;
float2 bar = (1.0 - smoothstep(half_bar, half_bar + px, d)) * (1.0 - smoothstep(period * 0.25, period * 0.6, px));
return max(bar.x, bar.y);
"""
# floodlights stand below: brightest at the foot, less than half of it 250 m up
LIT_HLSL = "return lerp(2.4, 1.1, smoothstep(0.0, 25000.0, Local.z)) * Night;"


def _tools(tools):
    if tools is not None:
        return tools
    if HERE and HERE not in sys.path:
        sys.path.insert(0, HERE)
    import ue5_import_all
    return ue5_import_all


def _json(path):
    if not path or not os.path.isfile(path):
        return None
    with open(path, encoding="utf-8") as f:
        return json.load(f)


# ---- material graph helpers -------------------------------------------------------------------------------------------------------
def _node(mat, kind, x, y, **props):
    import unreal
    e = unreal.MaterialEditingLibrary.create_material_expression(mat, getattr(unreal, f"MaterialExpression{kind}"), x, y)
    for k, v in props.items():
        e.set_editor_property(k, v)
    return e


def _wire(T, a, b, into, out=""):
    T._connect(a, out, b, into)


def _output(T, e, prop, out=""):
    import unreal
    T._connect_result(e, out, getattr(unreal.MaterialProperty, prop))


def _custom(T, mat, code, size, inputs, x, y, what):
    """HLSL node; inputs = {name: (expression, output)}"""
    import unreal
    e = _node(mat, "Custom", x, y, code=code.strip(), description=what, output_type=getattr(unreal.CustomMaterialOutputType, f"CMOT_FLOAT{size}"))
    pins = []
    for name in inputs:
        pin = unreal.CustomInput()
        pin.set_editor_property("input_name", name)
        pins.append(pin)
    e.set_editor_property("inputs", pins)
    for name, (src, out) in inputs.items():
        T._connect(src, out, e, name)
    return e


def _local(T, mat, space, x, y):
    """place of the pixel in the mesh's (LOCAL) or the instance's (INSTANCE) own axes, cm: small numbers wherever the city lies"""
    import unreal
    world = _node(mat, "WorldPosition", x - 200, y)
    e = _node(mat, "TransformPosition", x, y)
    enum = unreal.MaterialPositionTransformSource
    e.set_editor_property("transform_source_type", T._enum_attr(enum, "TRANSFORMPOSSOURCE_WORLD"))
    e.set_editor_property("transform_type", T._enum_attr(enum, f"TRANSFORMPOSSOURCE_{space}"))
    _wire(T, world, e, "")
    return e


def _scalar(mat, name, value, x, y):
    return _node(mat, "ScalarParameter", x, y, parameter_name=name, default_value=value)


# ---- roofs ------------------------------------------------------------------------------------------------------------------------
def roof_materials(cities_root, force=False, tools=None):
    """Materials of the roof slots: scanned light and dark (build_facade_textures.py) x the roof's vertex colour, UVs in metres. Without the pictures: plain colours."""
    import unreal
    T, mel = _tools(tools), unreal.MaterialEditingLibrary
    folder, dest = os.path.join(cities_root, "_shared", "roofs"), f"{SHARED}/Roofs"
    info = _json(os.path.join(folder, "roofs.json")) or {"gain": 0.4, "roofs": {}}
    textures = {}
    for roof in info["roofs"]:
        files = {n: os.path.join(folder, f"{roof}_{n}.png") for n in ("BaseColor", "Normal", "ORM")}
        if not all(os.path.isfile(f) for f in files.values()):
            T._warn(f"  Roof textures of '{roof}' are not built (tools/ue5/build_facade_textures.py -- --only roof_{roof})")
            continue
        textures[roof] = {}
        for n, kind in (("BaseColor", "basecolor"), ("Normal", "normal"), ("ORM", "orm")):
            _, textures[roof][n] = T._import_texture_file(files[n], dest, f"T_roof_{roof}_{n}", force)
            T._configure_texture_asset(textures[roof][n], kind)

    def plain(mat):
        _output(T, _node(mat, "VertexColor", -420, -120), "MP_BASE_COLOR")
        _output(T, _scalar(mat, "Roughness", 0.85, -420, 80), "MP_ROUGHNESS")
        T._use_material_with(mat, "NANITE")

    def surface(mat):
        uv, scale = _node(mat, "TextureCoordinate", -1100, 0), _node(mat, "VectorParameter", -1100, 160, parameter_name="RepeatsPerMetre", default_value=unreal.LinearColor(0.25, 0.25, 0.0, 0.0))
        rg, at = _node(mat, "ComponentMask", -940, 160, r=True, g=True, b=False, a=False), _node(mat, "Multiply", -800, 40)
        _wire(T, scale, rg, "")
        _wire(T, uv, at, "A")
        _wire(T, rg, at, "B")
        first, smp = next(iter(textures.values())), {}
        for k, (n, kind) in enumerate((("BaseColor", "COLOR"), ("Normal", "NORMAL"), ("ORM", "MASKS"))):
            smp[n] = _node(mat, "TextureSampleParameter2D", -600, -260 + 260 * k, parameter_name=n, texture=unreal.EditorAssetLibrary.load_asset(first[n]), sampler_type=getattr(unreal.MaterialSamplerType, f"SAMPLERTYPE_{kind}"))
            _wire(T, at, smp[n], "UVs")
        lit, gain = _node(mat, "Multiply", -300, -320), _node(mat, "Multiply", -140, -320, const_b=1.0 / float(info["gain"]))
        _wire(T, _node(mat, "VertexColor", -600, -460), lit, "A")
        _wire(T, smp["BaseColor"], lit, "B", "RGB")
        _wire(T, lit, gain, "A")
        _output(T, gain, "MP_BASE_COLOR")
        _output(T, smp["Normal"], "MP_NORMAL", "RGB")
        _output(T, smp["ORM"], "MP_AMBIENT_OCCLUSION", "R")
        for channel, name, prop, y in (("G", "RoughnessScale", "MP_ROUGHNESS", 300), ("B", "Metalness", "MP_METALLIC", 440)):
            m = _node(mat, "Multiply", -140, y)
            _wire(T, smp["ORM"], m, "A", channel)
            _wire(T, _scalar(mat, name, 1.0 if channel == "G" else 0.0, -340, y + 60), m, "B")
            _output(T, m, prop)
        T._use_material_with(mat, "NANITE")

    def glass(mat):
        bars = _custom(T, mat, GLASS_HLSL, 1, {"UV": (_node(mat, "TextureCoordinate", -800, 0), "")}, -600, 0, "GlazingBars")
        for prop, a, b, y in (("MP_BASE_COLOR", None, 0.33, -160), ("MP_ROUGHNESS", 0.08, 0.45, 60), ("MP_METALLIC", 0.25, 0.4, 260)):
            mix = _node(mat, "LinearInterpolate", -300, y, const_b=b, **({} if a is None else {"const_a": a}))
            if a is None:
                _wire(T, _node(mat, "VertexColor", -600, y), mix, "A")
                _wire(T, _node(mat, "Constant3Vector", -600, y - 120, constant=unreal.LinearColor(0.32, 0.33, 0.35, 1.0)), mix, "B")
            _wire(T, bars, mix, "Alpha")
            _output(T, mix, prop)
        T._use_material_with(mat, "NANITE")

    def floodlit(mat):
        col = _node(mat, "VertexColor", -700, -120)
        dim = _node(mat, "Multiply", -300, -160, const_b=0.7)
        _wire(T, col, dim, "A")
        _output(T, dim, "MP_BASE_COLOR")
        glow = _custom(T, mat, LIT_HLSL, 1, {"Local": (_local(T, mat, "LOCAL", -760, 120), ""), "Night": (_scalar(mat, "Night", 1.0, -760, 260), "")}, -500, 120, "Floodlight")
        em = _node(mat, "Multiply", -300, 40)
        _wire(T, col, em, "A")
        _wire(T, glow, em, "B")
        _output(T, em, "MP_EMISSIVE_COLOR")
        for name, prop, y in (("Roughness", "MP_ROUGHNESS", 220), ("Metalness", "MP_METALLIC", 340)):
            _output(T, _scalar(mat, name, 0.45, -300, y), prop)
        T._use_material_with(mat, "NANITE")

    base = T._create_master_material(MATERIALS, "M_OG_Roof_Plain", plain, False)
    slots = {k: base for k in (*ROOFS, "roof_side", "roof_glass", "roof_lit") if base}
    for slot, build in (("roof_glass", glass), ("roof_lit", floodlit)):
        slots[slot] = T._create_master_material(MATERIALS, f"M_OG_{slot.title()}", build, force) or slots.get(slot)
    # upright faces of flat roofs, plinths and figures: smooth render, the walls' own material when it is there
    side = f"{SHARED}/Walls/MI_Wall_panel"
    if T._asset_exists(side):
        slots["roof_side"] = side
    master = T._create_master_material(MATERIALS, "M_OG_City_Roof", surface, force) if textures else None
    parent = unreal.EditorAssetLibrary.load_asset(master) if master else None
    for slot, (roof, metal, rough) in ROOFS.items():
        if not parent or roof not in textures:
            continue
        name = f"MI_{slot.title()}"
        path = f"{dest}/{name}"
        if force or not T._asset_exists(path):
            try:
                mi = T._create_or_load(name, dest, unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())
                mel.set_material_instance_parent(mi, parent)
                w, h = info["roofs"][roof]["metres"]
                mel.set_material_instance_vector_parameter_value(mi, "RepeatsPerMetre", unreal.LinearColor(1.0 / w, 1.0 / h, 0.0, 0.0))
                mel.set_material_instance_scalar_parameter_value(mi, "Metalness", metal)
                mel.set_material_instance_scalar_parameter_value(mi, "RoughnessScale", rough)
                for n, tex in textures[roof].items():
                    mel.set_material_instance_texture_parameter_value(mi, n, unreal.EditorAssetLibrary.load_asset(tex))
                mel.update_material_instance(mi)
            except Exception as exc:
                T._warn(f"Could not create roof material {path}: {exc}")
                continue
        slots[slot] = path
    return {k: v for k, v in slots.items() if v}


# ---- rooms behind the windows -----------------------------------------------------------------------------------------------------
def window_room_material(cities_root, force=False, tools=None):
    """Glass with a furnished room behind it. Parameters: Night 0..1, DayLight, NightLit, NightUnlit (emissive strength), Roughness. None without the atlas."""
    import unreal
    T = _tools(tools)
    src = os.path.join(cities_root, "_shared", "rooms", "room_atlas.png")
    if not os.path.isfile(src):
        T._warn("  No room atlas (tools/ue5/build_facade_textures.py -- --only rooms): upper windows stay plain glass")
        return None
    _, atlas = T._import_texture_file(src, f"{SHARED}/Rooms", "T_room_atlas", force)
    T._configure_texture_asset(atlas, "basecolor")

    def build(mat):
        T._use_material_with(mat, "INSTANCED_STATIC_MESHES", "NANITE")
        pins = {
            "Atlas": (_node(mat, "TextureObjectParameter", -900, -500, parameter_name="Atlas", texture=unreal.EditorAssetLibrary.load_asset(atlas), sampler_type=unreal.MaterialSamplerType.SAMPLERTYPE_COLOR), ""),
            "Local": (_local(T, mat, "INSTANCE", -900, -300), ""),
            "ToCamera": (_node(mat, "CameraVectorWS", -900, -180), ""),
            "Normal": (_node(mat, "VertexNormalWS", -900, -100), ""),
        }
        fallback = {"Room": 17.0, "Lit": 1.0, "Depth": 0.45, "Width": 1.0, "Height": 2.0}
        for i, (name, index) in enumerate(WINDOW_DATA.items()):
            data = _node(mat, "PerInstanceCustomData", -900, i * 90, data_index=index)
            T._set_prop_any(data, ("const_default_value",), fallback[name])
            pins[name] = (data, "")
        for i, (name, value) in enumerate(ROOM_LIGHT.items()):
            pins[name] = (_scalar(mat, name, value, -900, 480 + i * 90), "")
        _output(T, _custom(T, mat, ROOM_HLSL, 3, pins, -400, 0, "RoomBehindGlass"), "MP_EMISSIVE_COLOR")
        _output(T, _node(mat, "Constant3Vector", -400, -260, constant=unreal.LinearColor(0.02, 0.026, 0.034, 1.0)), "MP_BASE_COLOR")
        _output(T, _scalar(mat, "Roughness", 0.05, -400, 260), "MP_ROUGHNESS")

    return T._create_master_material(MATERIALS, "M_OG_Window_Room", build, force)


def set_window_rooms(meshes, material, tools=None):
    """meshes = {piece name: asset path} of _import_city_facades; returns how many window pieces got the material"""
    T, n = _tools(tools), 0
    for name, path in meshes.items():
        if material and name.startswith("window_"):
            T._set_slot_materials(path, ("glass",), material)
            n += 1
    return n


def custom_floats(rows):
    """numbers per instance behind place, turn and size: 4, for windows 9 (WINDOW_DATA)"""
    return len(rows[0]) - 7 if rows else 0


# ---- landmarks --------------------------------------------------------------------------------------------------------------------
def import_landmarks(cities_root, city_id, force=False, tools=None):
    """The models of <city>/landmarks.json (export_landmarks_for_ue.mjs), with the materials of their own files. None when the city has none."""
    T = _tools(tools)
    path = os.path.join(cities_root, city_id, "landmarks.json")
    data = _json(path)
    if not data or not data["landmarks"]:
        return None
    meshes = {}
    for mark in data["landmarks"]:
        src = os.path.join(cities_root, "_shared", "landmarks", f"{mark['id']}.glb")
        if not os.path.isfile(src):
            T._warn(f"  [{city_id}] {src} is missing: run tools/ue5/export_landmarks_for_ue.mjs {city_id}")
            continue
        _, asset = T._import_glb_mesh(src, f"{SHARED}/Landmarks", mark["id"], enable_nanite=True, force_reimport=force)
        if T._asset_exists(asset):
            meshes[mark["id"]] = asset
    return {"json": path, "meshes": meshes}


def landmarks_to_place(data, everything=False):
    """the placements to use: those the browser shows, or all of them"""
    return [m for m in data["landmarks"] if everything or m["in_browser"]]


def place_landmarks(landmarks, everything=False):
    """landmarks = result of import_landmarks (from the city's manifest). Spawns one actor each in the open level.

    Every landmark also stands in the building tiles as our own model; the browser draws both. everything=True adds those whose browser file is damaged."""
    import unreal
    data, n = _json((landmarks or {}).get("json")), 0
    for m in landmarks_to_place(data, everything) if data else []:
        mesh = unreal.EditorAssetLibrary.load_asset(landmarks["meshes"].get(m["id"]) or "") if m["id"] in landmarks["meshes"] else None
        if not mesh:
            continue
        actor = unreal.get_editor_subsystem(unreal.EditorActorSubsystem).spawn_actor_from_class(unreal.StaticMeshActor, unreal.Vector(m["x"], m["y"], m["z"]), unreal.Rotator(roll=0.0, pitch=0.0, yaw=m["yaw"]))
        if actor:
            actor.get_component_by_class(unreal.StaticMeshComponent).set_static_mesh(mesh)
            actor.set_actor_label(f"OG_Landmark_{m['id'].replace('landmark_', '')}")
            n += 1
    return n
