# UE 5.8 Roadmap: what carries over, what is web-only

OpenGrid's target release engine is **Unreal Engine 5.8** (`ue5/OpenGrid.uproject`, `ue5_plugin/OpenGridPhysics/`).
The browser build (`web/`, Three.js r187 WebGPU + Rapier + WASM `rs_core`) exists so we can develop, test, and verify the
C++20 physics core, car models, online backend, and asset pipelines on a lightweight laptop (i3-1315U, 7.4 GiB RAM), and it is
a client in its own right (`docs/platforms.md`: one game, several clients, cross-play). It keeps being developed; nothing here
freezes it. The first Unreal compile does not need a better machine or Windows: see `docs/ue5_readiness.md`, which also lists
what is ready for UE 5.8 and what is not.

This document says which work carries over to UE 5.8 and which is web-only, so time spent on each is a known choice.

---

## 1. Web-only systems (Unreal has its own; they do not carry over)

Work on these improves the web build only. Unreal replaces them natively, so none of it moves to UE 5.8:

| Web-only area | What replaces it in UE 5.8 |
|---|---|
| **Three.js post-processing & lighting passes** (`web/src/fx/`, `web/src/gpu/`) | Custom WebGPU SSR, GTAO, TRAA, clustered forward light culling, TSL bloom/tonemapping, and cube reflection probes are replaced out-of-the-box by UE 5.8 **Lumen** (GI + reflections), **Virtual Shadow Maps (VSM)**, **TSR**, and **PostProcessVolume**. |
| **Web `.glb` city tile meshes & procedural TSL building/ground shaders** (`web/public/assets/cities/*/*.glb`, `web/src/scene/nyc/facade.ts`, `groundMaterials.ts`) | Web city tiles are low-poly extruded boxes tuned for a browser draw-call budget. UE 5.8 will use **Nanite** modular building meshes spawned via **PCG** from OSM footprints, **Landscape** heightmaps from `terrain.py`, and **Substrate** materials using the 4K Kit masters (`ue5/SourceArt/Kit/`). |
| **Web tile streaming & Rapier / Web Worker workarounds** (`web/src/scene/nyc/streamer.ts`, `web/src/physics/physWorker.ts`) | UE 5.8 streams open worlds natively via **World Partition** + **Nanite** and runs native C++20 `rs_core` on **Chaos Async Physics** at 400 Hz (`AsyncFixedTimeStepSize=0.0025`). Measured core cost with all 15 subsystems on: about 38 µs of physics and 69 µs in all (AI, controls and race tracker included) per car per tick on a 2.3 GHz Xeon (run-to-run spread about ±10 %), so 16 cars at 400 Hz take about 24 % of one core for physics and 44 % with AI (`core/build/rs_bench data/cars/vela_gt.json data/tracks/city_route.json`, 2026-12-05). |
| **HTML/CSS UI & WebAudio synth polish** (`web/src/menu.ts`, `web/src/hud.ts`, `web/src/audio.ts`) | Keep the web HUD/menu solely as a minimal debug harness for new `core/` telemetry and settings. UE 5.8 uses **CommonUI / UMG** and **MetaSounds**. |

> **Rule of thumb:** gameplay rules and anything that changes how a car drives go into `core/` or `data/` first
> (`docs/platforms.md`, rule 2), so both clients get them. Rendering, UI and audio polish in `web/` is fine; it is web-only.

---

## 2. Work that carries over to UE 5.8 (doable on this laptop)

Everything below can be built and checked on Linux with C++20 (`ctest`), Blender headless Python and Node.js. The core
and data parts are used by Unreal as they are; the Unreal C++ itself has never been compiled (`docs/ue5_readiness.md`).

### A. Cars & Visual Customization Pipeline (Highest Priority)

1. **Port Procedural Mods from TypeScript to Blender / UE 5.8 glTF Exports (`tools/ue5/export_cars_for_ue.mjs`)**:
   - **Current gap**: Widebody fender flares (`web/src/scene/parts/widebody.ts`), aftermarket wings (`wings.ts`),
     splitters/diffusers/side skirts (`fit.ts`), and custom rims (`rims.ts`) are currently generated at runtime in
     Three.js TypeScript. If left in TypeScript, **none of those mods exist in UE 5.8**.
   - **Fix**: Generate and export every car's modular parts offline in Blender / `export_cars_for_ue.mjs` into
     `ue5/Import/<car>/parts/` (`widebody_street.glb`, `widebody_gt.glb`, `wing_*.glb`, `splitter_*.glb`,
     `diffuser_*.glb`, `skirt_*.glb`, `rim_*.glb`) with standardized named sockets (`SOCKET_Wheel_FL..RR`,
     `SOCKET_Caliper_FL..RR`, `SOCKET_Wing`, `SOCKET_Exhaust_L/R`, `SOCKET_Plate_Rear`) so `AOpenGridCarPawn` attaches
     Nanite static meshes directly.
2. **Split Wheels & Calipers Across All Catalog Cars (`export_cars_for_ue.mjs`)**:
   - **Status**: `tornado_gt` and `tornado_gt3` are already split into independent `wheel_FL..RR` and `caliper_FL..RR`
     nodes (and duplicate `k_concept` was removed in favour of `strix_gt7`, which is also split).
   - **Remaining gap**: Most Nov-22 Sketchfab restyled `v5/*_hero.glb` cars have split `wheel_FL..RR` but still need
     `caliper_FL..RR` grouping in `tools/pipeline/sketchfab_gta6_blender.py`.
3. **Bake 6-Zone Crash Morph Targets & Detachable Panels into Car glTFs**:
   - **Current gap**: Vertex denting (`web/src/scene/dents.ts`) currently runs in JavaScript on the CPU.
   - **Fix**: Author/generate 6 directional crush **Morph Targets** (`crush_front`, `crush_rear`, `crush_left`,
     `crush_right`, `crush_top`, `crush_hood`) in Blender during car export so UE 5.8 drives real GPU morph-target
     deformation + hood/bumper latch detachment directly from `rs::DamageState`.
4. **4K Car PBR Master Maps (Substrate-Ready)**:
   - Bake 4K AO, curvature/edge wear, panel-gap normal, and emissive light-zone masks per car (stored on GitHub
     Releases, generated locally into `ue5/Import/<car>/` at 4K PNG for UE 5.8 **Substrate** dual-specular metallic
     flake clearcoat + glass + light shaders).

### B. C++20 Physics & Gameplay Core (`core/` + `data/cars/*.json`)

1. **Author Explicit 3D Suspension Hardpoints & Gear Tooth Counts for All 18 Cars**:
   - `vela_gt.json` and `hayate.json` now have explicit 3D hardpoints (`double_wishbone` / `macpherson`), and
     `vela_gt.json` has explicit helical `gear_teeth`. Author realistic per-car hardpoint geometries and tooth counts
     for the remaining 16 cars in `data/cars/*.json`.
2. **Wheel Pose Interpolation in `rs::ue5::AsyncVehicleBridge` (`core/include/rs/ue5_bridge.hpp`)**:
   - **Current gap** (`docs/ue5_first_session.md`): Wheel visuals in UE 5.8 read the latest physics step while the
     chassis is interpolated, causing a 1-step wheel lag at high speed.
   - **Fix**: Interpolate wheel world/local centres, steering angles, camber, toe, and spin angles inside
     `rs::rt::blend(const StepRecord&, const StepRecord&, double alpha)` so `UOpenGridVehicleComponent` renders
     sub-millimetre-aligned wheels at any frame rate.
3. **Fuel-load inertia in the engines**:
   - Done in the core: `Vehicle::current_inertia()` moves the inertia with the burnt fuel (parallel axis about the tank) and
     the native `Simulation` uses it. Both engines still give their body the full-tank inertia (`web/src/physics/world.ts`,
     `UOpenGridVehicleComponent::ApplyMass`); apply `VehicleOutput::effective_inertia` there if it ever matters.
4. **Engine-Independent Audio Synthesis Parameters & Surface-Contact Events in `core/`**:
   - Compute physical exhaust pulse frequency, cylinder firing order harmonics, turbo compressor mass-flow/surge,
     transmission straight-cut gear whine frequency, and per-wheel kerb/gravel/puddle contact excitation inside
     `core/` (`TelemetrySample` / `VehicleOutput`) so UE 5.8 **MetaSounds** and **Niagara** particle systems are driven
     100% by physical numbers from C++.

### C. UE 5.8 C++ Plugin & Pawn (`ue5_plugin/` + `ue5/Source/`)

1. **Expose New Physics Core Outputs on `UOpenGridVehicleComponent`**:
   - Wire the new kinematic suspension outputs (`wheel_toe_rad`, `roll_centre_front_m`, `roll_centre_rear_m`),
     drivetrain state (`clutch_temp_c`, `clutch_health`, `gearbox_health`, `missed_shifts`, `gear_grind`), and 3-node
     tyre state (`inner_air_c`, `pressure_kpa`, 4×4 patch kerb load) into `FOpenGridWheelState` /
     `UOpenGridVehicleComponent` `UPROPERTY(BlueprintReadOnly)` structs and dynamic multicast delegates
     (`OnMissedShift`, `OnGearGrind`, `OnBackfire`, `OnScrape`).
   - The core side is compiled on every push (Windows MSVC job, `RsCoreUnity.cpp`); the Unreal component code is not.
2. **OSM + Copernicus DEM → UE 5.8 Landscape & PCG Exporter (`tools/ue5/export_city_for_ue.py`)**:
   - Keep using `tools/nyc/extract.py` and `tools/nyc/terrain.py` (which already fetch Copernicus DEM GLO-30 + OSM and
     carve banked mountain/urban road corridors), and add an exporter that writes:
     - **16-bit PNG Landscape Heightmap + Weightmaps** (`asphalt`, `shoulder`, `cliff_rock`, `grass_maquis`, `water`)
       for 1-click UE 5.8 Landscape import.
     - **Road Spline & Building Footprint JSON/CSV** (positions, widths, superelevation roll, OSM material tags, roof
       shapes, landmark IDs) for UE 5.8 **PCG (Procedural Content Generation)** graphs to populate Nanite roads,
       W-beam guardrails, retaining walls, Kit v1 props, and buildings automatically.

### D. Remaining Kit v1 Asset Phases (`docs/kit.md`)

- **Phase D (`tools/assets/photo_to_material.py`)**: Convert your own straight-on phone photos into perspective-corrected,
  delit, tileable 4K PBR master sets (`CC BY-NC 4.0`, stored on GitHub Releases, exported at 4K PNG for UE 5.8).
- **Phase E (15 Street Props)**: Ingest your downloaded Sketchfab CC0/CC-BY props into `assets_source/masters/kit/` with
  ledgers, real-world metric scale verification, and UE 5.8 glTF exports (`ue5/SourceArt/Kit/props/`).
- **24-Car Modular Fleet & 14 UE 5.8 Modular Aftermarket Parts per Car**:
  - Expanded the fleet to 24 original de-branded cars (`kaze_kurogane_re`, `valenza_evo37`, `kaze_senkou_tr`, `valenza_sp3`, `falcorn_9r_rs`, `valenza_integrale` + the 18 existing cars), all with explicit 3D suspension hardpoints, exact gear tooth counts, licence ledgers (`assets_source/masters/cars/<id>/source.json`), and `tools/ue5/export_cars_for_ue.mjs` export support.
  - Added 21 new modular aftermarket parts across wings (`swan-rs`, `bridge-037`, `rally-roof`, `hoop-nsx`, `re-timeattack`), rims (`turbofan-rally`, `bbs-rs-mesh`, `re-five-dish`, `evo37-tarmac`, `sp3-directional`), splitters/diffusers/skirts, bumpers, hoods, and widebody flares (`fender-integrale-box`, `fender-rs-louvre`), plus 4 new offline UE 5.8 modular `.glb` part exports (`wing_swan_rs.glb`, `wing_bridge_037.glb`, `wing_rally_roof.glb`, `rim_turbofan.glb` — 14 parts per car in `ue5/Import/<car>/parts/`).
  - Applied the **Tokyo Night (`tokyo_night`)** color grade (`web/src/fx/grade.ts` + `docs/art_direction.md` UE 5.8 `APostProcessVolume` spec) across both street driving and showroom pipelines.

- **City street furniture (`tools/nyc/street_furniture.py`, `data/cities/street_furniture.json`)**: 14 own models (lamps, traffic lights, hydrants,
  metro entrances, bins) in 18 city variants, one Blender builder for both clients: a light level for the browser, a full-detail Nanite level per
  city in `ue5/Import/Cities/<city>/furniture/`. `export_city_for_ue.py` writes every prop's exact place to `pcg_props.json`,
  `ue5_import_all.py` imports the models, `ue5_build_city_level.py` instances them. The exporter is tested
  (`tools/ue5/test_city_export.py`); the two editor scripts have not been run in Unreal yet. The browser also drops props that stand on a road
  (`pavementFilter.ts`); the Unreal export does not do that yet.
- **City buildings (`tools/ue5/export_facades_for_ue.mjs`)**: runs the browser's own layout (`web/src/scene/nyc/facadeLayout.ts`), so both clients
  show the same street. Per 256 m tile a wall mesh with real window and shop openings, and a list of the pieces that stand on it (casements, sashes,
  surrounds, balconies, cornices, shopfronts, signs, doors); `facade_kit.py -- ue <city>` builds those pieces with full detail in the sizes that occur
  and `shop_rooms.py -- ue` the 25 furnished shops and homes that stand behind the shop windows. `ue5_import_all.py` imports them,
  `ue5_build_city_level.py` instances them with the wall's colour as custom data. Checked by `tools/ue5/test_city_export.py` (every wall triangle
  faces the street, no wall behind the glass, no piece missing or stretched) and by a Blender render of the exported files; **not run in Unreal yet**.
  Walls are brick, cut stone, plaster or smooth panels by the browser's own rules (`data/cities/facades.json` `bricks`, `plaster`), with 4K textures from
  the CC0 kit masters: `blender -b --factory-startup -P tools/ue5/build_facade_textures.py` -> `ue5/Import/Cities/_shared/walls/`.
  Open: roof materials, rooms behind the upper windows (interior mapping), breakable walls.

### E. Written for UE 5.8 (code and data exist; the Unreal C++ has not been compiled yet)
- **Nanite High-Poly Car Geometry (`tools/pipeline/sculpt_fleet.py --ue5-nanite`, `tools/ue5/build_nanite_cars.py`)**: Level-3 Catmull-Clark curvature (~136k tris per car), beveled panel shutlines, recessed transparent glass lenses over dark metallic reflector buckets, 6-piston monoblock calipers + ventilated rotors, full cockpit interiors (dash, gauges, D-shaped 3-spoke steering wheel, pedals, console, bucket seats, roll bar), and 100% world-scale box `UVMap` coverage (`ue5/Import/<id>/nanite_hero.glb`).
- **UE 5.8 C++ Gameplay & Systems (`ue5/Source/OpenGrid/`)**: `UOpenGridCustomizationComponent` (modular socket parts, widebody morphs & track offset, paint/wear MIDs, JSON sync), `UOpenGridDamageComponent` (6 `crush_*` morph targets + Chaos detachable panels), `UOpenGridMetaSoundComponent` (MetaSounds parameter/trigger bridge), `UOpenGridRaceSubsystem` (6-car grids, lap timing, Heat 0–5 tactical pursuits), and `UOpenGridOnlineSubsystem` (`FHttpModule`/`FWebSocketsModule` client for the Cloudflare Worker backend), all wired onto `AOpenGridCarPawn`.
- **One-Click UE 5.8 Editor Auto-Importer & DataTables (`tools/ue5/generate_ue5_datatables.mjs`, `tools/ue5/ue5_import_all.py`)**: Generates UE 5.8 `UDataTable` CSVs for all 24 cars (`data/ue5/car_catalog_dt.csv`) and 135 modular parts (`data/ue5/parts_catalog_dt.csv`) plus `data/ue5/tokyo_night_postprocess.json`, and imports all cars, 16 4K kit materials/HDRIs, LUT, `PPV_TokyoNight` PostProcessVolume, DataTables, and city landscapes/PCG manifests in one Unreal Editor Python command (`docs/ue5_first_session.md`).
- **Tokyo Night 3D LUTs & 48 kHz / 24-bit MetaSound Audio Stems (`tools/ue5/generate_tokyo_night_lut.py`, `tools/ue5/generate_audio_stems.py`, `docs/ue5_audio_metasounds.md`)**: Exact 33³ `.cube` (`data/ue5/TokyoNight_33.cube`) and native UE 5.8 `256x16` strip PNG (`data/ue5/TokyoNight_UE5_256x16.png`) LUTs, plus 11 verified seamless 48 kHz / 24-bit procedural WAV MetaSound stems (`ue5/Import/Audio/`, tracked ledger `assets_source/audio/manifest.json`).
- **C++20 FIA Race Control, Anti-Cheat Verifier & Free Community Cloud (`core/src/race_control.cpp`, `core/tools/opengrid_replay_verifier.cpp`, `cloud/`)**: Full FIA flag state machine, automated fault-aware `0x Victim Shield` collision evaluation, pit-lane limiter/service timers, and `EnduranceStintTracker` (driver swaps) are compiled into `RsCoreUnity.cpp` (verified on Windows MSVC every push). The live free Cloudflare Workers + D1 online service (`https://opengrid.opengrid-racing.workers.dev`) already exposes Email+Password PBKDF2 & Google/GitHub/Discord OAuth2 auth, DR/SR licenses, SOF splits, championships, hotlaps, teams, and leagues for `UOpenGridOnlineSubsystem` to consume directly in UE 5.8.
- **Expanded CI Verification (2026-12-05)**: Push CI runs GCC Release (152 CTests), GCC `-O1` ASan+UBSan, and Windows MSVC + `RsCoreUnity.cpp`, and both plugin single units (`RsCoreUnity.cpp`, `RsAudioUnity.cpp`) built as a shared library with GCC, Clang and MSVC and driven from outside as the game module does (`ue5_plugin/ci/`); nightly `.github/workflows/nightly_asan_o0.yml` runs unoptimized `-O0` ASan+UBSan; weekly `.github/workflows/weekly_full_fleet.yml` tests all 25 cars across all 5 real circuits (`RS_ALL_CARS=1` + `RS_GAME_MODELS=1`).


