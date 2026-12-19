# Open-Grid AAA Photorealistic Graphics Upgrade — Stage 0 Acquisition & Architecture Blueprint

- **Repository:** `Konstantinos-Chatzistavrou/Open-Grid`
- **Baseline Commit:** `7de2e770` (`main`)
- **Rendering Stack:** Three.js `r187` (`three/webgpu` primary + `WebGL 2` fallback via `forceWebGL`)
- **Audit & Live License Verification Date:** `2026-12-19`
- **Status:** **Stage 0 Deliverable (Awaiting Approval before Stage 1 Implementation — Zero Game Code Modified)**

---

## 1. Executive Summary & Baseline Telemetry

Open-Grid already possesses a strong, modular WebGPU/TSL rendering foundation (scanned Kit v1 PBR materials & HDRIs, 1:1 OSM streaming across 18 real-world cities, dual-layer WGSL automotive paint, live cubemap car probe, planar wet-road reflections, Golden Line 24-hour atmosphere/water/foliage, and a strict SHA-256 licence ledger system). However, our repository-wide audit uncovered **seven structural bottlenecks and fidelity gaps** preventing AAA photorealism on `Ultra` / `Max` while preserving clean scalability on `High`, `Medium/Low`, and `WebGL 2`:

1. **Dormant MRT + GTAO + TRAA Pipeline:** `web/src/fx/gtaoTraa.ts` (`UltraFx` with `mrt({ output, velocity, normal })`, temporal GTAO, and `TRAANode`) is **currently dead code** (imported nowhere). `web/src/post.ts` routes `max` to depth-reconstructed `DepthFx` and maps `aa: 'traa'` to `ScaledSMAA` (`post.ts:366`). Wiring MRT + GTAO + TRAA + selective emissive bloom cleanly unlocks sharp vehicle edges, contact grounding, and flicker-free specular highlights in fewer passes.
2. **Missing Per-Car LODs & Cloned Traffic:** All 24 playable cars point `lod_model` to `web/public/assets/cars/v3/vela_gt_traffic.glb` (`29,057` tris — nearly 2× the `15k` traffic LOD0 budget), and live street traffic spawns cloned `vela_gt_traffic.glb` meshes with zero vehicle variety.
3. **Vehicle Texture & Draw-Call Fragmentation:** 21 `v5` hero cars embed `image/webp` textures (decoded to uncompressed RGBA8 in VRAM) instead of block-compressed `KTX2`; 6 cars (`falcorn_9r`, `kaze_ryujin`, `tornado_gt`, `tornado_gt3`, `harrier_gt`, `kestrel_gt`) ship with `0` textures (flat materials, no detail normal maps); and several `v5` GLBs carry high draw-call counts (`falcorn_9r_rs`: 279 meshes / 87 materials; `kronos_fulmine`: 203 meshes / 55 materials; `kaze_kurogane_re`: 163 meshes / 75 materials / 47 images).
4. **Unused Hi-Fi Street Props:** `web/public/assets/city/city_props.glb` (5.53 MB, KTX2 + Meshopt) **already contains 13 Poly Haven CC0 street props with 3 LOD levels** (`__lod0`/`__lod1`/`__lod2`), yet the active 18-city OSM streamer (`web/src/scene/nyc/props.ts`) draws procedural primitive cylinders and boxes instead. Meanwhile, near-field modular building facades (`modular_urban_apartments_facade`, `modular_factory_facade`) are completely absent.
5. **Night-Only HDRI Coverage vs. 24-Hour Atmosphere:** `web/src/fx/kitHdri.ts` only supports `'night' | 'overcast'` (3 night HDRIs + 1 overcast HDRI), starving dawn, clear midday, golden hour, and sunset reflections now driven by `web/src/scene/goldenLine/atmosphere.ts` and `worldClock`.
6. **Procedural Nature & Roadside Surfaces + 2-Tier Foliage Cliff:** `groundMaterials.ts` uses scanned KTX2 PBR for `road`/`sidewalk`/`curb`/`plaza`/`rail`, but falls back to pure procedural noise for `grass`, `terrain` (Crete cliffs/maquis), and `shoulder` (gravel). `trees.ts` + `props.ts` drop straight from ~2,500-tri near-field trees (`<80 m`) to 20-face icosahedrons with no mid-range LOD1 tier, and ship bark/leaves as `.jpg`/`.webp` instead of `KTX2`.
7. **WebGL 2 Fallback Traps:** `web/src/main.ts` forces `potato = true` whenever WebGPU is unavailable (`forceWebGL`), disabling shadows, HDRI, probe, and post-processing altogether, while `web/src/fx/carPaintWgsl.ts` uses WebGPU-only `wgslFn(...)` unconditionally without a portable TSL/GLSL fallback branch.

### Hardware Reference Baseline Telemetry (`docs/performance.md` & `docs/garage.md`)

Measured on reference integrated-GPU hardware (Intel i3-1315U / Raptor Lake-U UHD iGPU, Mesa ANV Vulkan, Chrome WebGPU):

| Benchmark Scenario | Viewport / Preset | Triangles | Draw Calls | Texture VRAM | Frame Rate / GPU Time | Primary Bottleneck |
|---|---|---:|---:|---:|---|---|
| NYC Street (before distant crown fix) | 1830×824 / 1280×657, `ultra` | `1.885 M` | `~267` | `36.3 MB` (41 tex, 28 KTX2) | `19.5 FPS` | Fill rate + far tree triangles (`1.5 M` tris in trees) |
| NYC Street (after 20-face far crowns) | 1280×657, `ultra` | `0.956 M` | `~260` | `36.3 MB` | `25.0 FPS` | Fill rate + near-field props / post passes |
| NYC Street (trees hidden ceiling) | 1280×657, `ultra` | `0.365 M` | `~255` | `36.3 MB` | `26.2 FPS` (28.5 w/o props) | Fragment ALU + post-processing bandwidth |
| Driving Perf (`high`, scale `0.7` / `1.0`) | 1236×613, `high` | — | `~160` main / `45` shadow | `~36 MB` | `5.7 ms` / `9.9 ms` GPU median | Render scale (`PRESET_MP` pixel budgets) |
| Garage Showroom (post-optimization) | 1920×1080 | — | `~206` | `~35 MB` | `41 FPS` (`max`), `52 FPS` (`ultra`), `60 FPS` (`high`–`low`) | Draw calls (~30 draws/remote car) |

**Performance Floor Rule:** Ultra/Max visual fidelity is **never degraded** to meet iGPU targets. Hardware scaling is enforced via explicit quality tiers (`Max` / `Ultra` / `High` / `Medium` / `Low` / `Potato`), desktop pixel budgets (`PRESET_MP`), adaptive render scale with RCAS upscale, strict LOD0/LOD1/LOD2 meshes, and a working non-broken WebGL 2 fallback.

---

## 2. Full Repository Asset Inventory & Duplicate Check

### 2.1 Top-Level Runtime Assets (`web/public/assets/`)

| Directory | File Count | Disk Size | Compression / Formats | Ledger Coverage | Notes |
|---|---:|---:|---|---|---|
| `cars/v5/` | 21 | `26.86 MB` | Meshopt GLB + **WebP** (17) / untextured (4) | 21/21 in `assets_source/masters/cars/` | **KTX2 gap + missing LOD1/LOD2** |
| `cars/v4/` | 2 | `1.24 MB` | Meshopt GLB, 0 images (`harrier_gt`, `kestrel_gt`) | 2/2 in `assets_source/masters/cars/` | Flat materials; missing LOD1/LOD2 |
| `cars/v3/` | 14 GLBs + 2 meta | `10.10 MB` | `vela_gt_hero` & `vela_gt_traffic` use Meshopt + **KTX2**; 12 custom parts mostly uncompressed | 1/1 (`vela_gt` owns all 14 GLBs) | `vela_hood_vent_auth.glb` is `94,716` tris / `2.82 MB` uncompressed! |
| `city/` | 2 | `25.71 MB` | Meshopt + **KTX2** (`city.glb` 20.18 MB, `city_props.glb` 5.53 MB) | Credited in `CREDITS.md` (CC0 Poly Haven + ambientCG) | Legacy non-OSM loader (`scene/city.ts`); **`city_props.glb` already holds 13 hi-fi CC0 props w/ LOD0-2!** |
| `cities/` | 21,764 (17 dirs) | `1,001.20 MB` | Meshopt `.glb` tiles + `.json` + `terrain.bin` | ODbL OSM + AWS Terrain + Copernicus DEM | 17 cities (`amsterdam`, `barcelona`, `berlin`, `chicago`, `crete`, `lisbon`, `london`, `losangeles`, `madrid`, `melbourne`, `miami`, `paris`, `sanfrancisco`, `seoul`, `singapore`, `tokyo`, `toronto`) |
| `nyc/` | 5,140 | `152.65 MB` | Meshopt `.glb` tiles + `.json` | ODbL OSM + NYC Open Data (PD) | 18th playable city (default Manhattan). Core 5 original cities: `nyc`, `london`, `paris`, `tokyo`, `losangeles` (+ `crete` mountain pass & 12 additional metros — all 18 live in `web/src/cities.ts`). |
| `trees/` | 8 | `1.20 MB` | **JPG** (6 bark maps) + **WebP** (`leaves.webp`) + `sources.json` | `CREDITS.md` (ambientCG CC0: `LeafSet010/002/022/016/004`, `Bark009/001/004`) | **Not KTX2**; missing Mediterranean/arid/shrub species |
| `kit/hdri/` | 5 | `6.65 MB` | 4× 1K Radiance `.hdr` + `manifest.json` | 4/4 in `assets_source/masters/kit/` (4K EXR/HDR masters on GitHub Release `kit-masters-v1`) | **3 night + 1 overcast only — ZERO dawn/day/dusk HDRIs** |
| `kit/materials/` | 49 | `22.08 MB` | 12× 4-map **KTX2** PBR sets (`diff`/`nor`/`arm`/`disp`) + `manifest.json` | 12/12 in `assets_source/masters/kit/` (4K EXR masters) | 5 road sets (2K diff/arm, 1K nor/disp) + 7 wall sets (1K diff/nor/arm, 512 disp) |
| `garage/` | 33 | `9.19 MB` | 18 Meshopt GLB props + 15 **KTX2** textures | `CREDITS.md` (Poly Haven CC0) | Already optimized; 18 props + 6 material sets |
| `textures/` | 1 | `0.93 MB` | `car_dirt_mask_rgba.png` (512×512 RGBA PNG) | Original (`CC-BY-NC-4.0`) | Shared by `carPaintWgsl.ts` (convert to KTX2 or keep lossless RGBA8 512²) |
| `audio/` + `audio_real/` | 118 | `1.59 MB` | Ogg Vorbis (`engine-sim` MIT + CC BY 3.0 Wikimedia + Piper TTS) | `CREDITS.md` + `assets_source/audio/` | Out of scope for graphics upgrade |
| `ai/` | 1 | `0.02 MB` | JSON | Original | Out of scope |

### 2.2 Complete Vehicle GLB Inventory (`cars/v5`, `cars/v4`, `cars/v3`)

| Asset File | Ver | Size (MB) | Tris | Meshes / Prims | Mats | Images (MIME) | Extensions | Budget & Audit Status |
|---|---|---:|---:|---:|---:|---|---|---|
| `aether_borealis_hero.glb` | v5 | 1.15 | 61,781 | 15 / 39 | 19 | 9 (`webp`) | meshopt, webp, clearcoat, transmission | Needs KTX2 + LOD1/2 |
| `aether_solis_hero.glb` | v5 | 1.68 | 86,085 | **158 / 168** | 33 | 25 (`webp`) | meshopt, webp, clearcoat, emissive | High mesh count; needs KTX2 + LOD1/2 |
| `basilisk_v12_hero.glb` | v5 | 1.34 | 64,652 | 17 / 20 | 6 | 6 (`webp`) | meshopt, webp, clearcoat, ior | **V12 Goblin — DO NOT re-import**; needs KTX2 + interior + LOD1/2 |
| `falcorn_9r_hero.glb` | v5 | 0.75 | 91,271 | **143 / 149** | 41 | **0** | meshopt, clearcoat | Untextured; high mesh count; needs detail normals + LOD1/2 |
| `falcorn_9r_rs_hero.glb` | v5 | 2.03 | **132,432** | **279 / 285** | **87** | 9 (`webp`) | meshopt, webp, clearcoat | **Exceeds 120k target (within 150k cap); extreme draw/mat fragmentation** |
| `falcorn_hellhound_hero.glb` | v5 | 0.82 | 74,146 | 70 / 76 | 24 | 2 (`webp`) | meshopt, webp, clearcoat, emissive | Needs KTX2 + LOD1/2 |
| `hayate_hero.glb` | v5 | 1.30 | 36,146 | 28 / 28 | 10 | 5 (`webp`) | meshopt, webp, clearcoat, emissive | Needs KTX2 + detail normals + LOD1/2 |
| `kaze_kurogane_hero.glb` | v5 | 0.87 | 95,763 | 11 / 18 | 10 | 7 (`webp`) | meshopt, webp, clearcoat, transmission | Needs KTX2 + LOD1/2 |
| `kaze_kurogane_re_hero.glb` | v5 | 2.41 | **142,432** | **163 / 177** | **75** | **47** (`webp`) | meshopt, webp, clearcoat, emissive | **Exceeds 120k target; 47 WebP textures (high VRAM!)** |
| `kaze_ryujin_hero.glb` | v5 | 0.90 | **124,113** | 27 / 68 | 30 | **0** | meshopt, clearcoat | Untextured; slightly over 120k; needs LOD1/2 |
| `kaze_senkou_tr_hero.glb` | v5 | 1.22 | 84,992 | 7 / 32 | 26 | **32** (`webp`) | meshopt, webp, clearcoat, transmission | 32 WebP images -> KTX2 atlas + LOD1/2 |
| `kronos_fulmine_hero.glb` | v5 | 3.04 | 91,129 | **203 / 217** | **55** | 19 (`webp`) | meshopt, webp, clearcoat, emissive | High mesh/mat fragmentation; needs KTX2 + LOD1/2 |
| `kronos_taurus_hero.glb` | v5 | 1.40 | 103,845 | 7 / 57 | 39 | 7 (`webp`) | meshopt, webp, clearcoat, emissive | Needs KTX2 + LOD1/2 |
| `strix_gt7_hero.glb` | v5 | 1.11 | **134,451** | 55 / 57 | 30 | 4 (`webp`) | meshopt, webp, clearcoat, emissive | Exceeds 120k target; Tokii Abyss GT.7 already ingested |
| `tornado_gt_hero.glb` | v5 | 0.28 | 47,577 | 78 / 80 | 18 | **0** | meshopt, clearcoat, emissive | Original (`CC-BY-NC-4.0`); untextured; needs detail normals + LOD1/2 |
| `tornado_gt3_hero.glb` | v5 | 0.32 | 48,635 | 99 / 101 | 20 | **0** | meshopt, clearcoat, emissive | Original (`CC-BY-NC-4.0`); untextured; needs detail normals + LOD1/2 |
| `valenza_corsa_hero.glb` | v5 | 0.95 | 101,383 | 7 / 32 | 25 | 25 (`webp`) | meshopt, webp, clearcoat, transmission | Needs KTX2 + LOD1/2 |
| `valenza_evo37_hero.glb` | v5 | 1.45 | 55,759 | 7 / 47 | 40 | 22 (`webp`) | meshopt, webp, clearcoat, transmission | Needs KTX2 + LOD1/2 |
| `valenza_fiamma_hero.glb` | v5 | 1.24 | 77,663 | 7 / 56 | 32 | 9 (`webp`) | meshopt, webp, clearcoat, transmission | Needs KTX2 + LOD1/2 |
| `valenza_integrale_hero.glb` | v5 | 2.16 | 74,751 | 7 / 72 | 27 | 17 (`webp`) | meshopt, webp, clearcoat, emissive | Needs KTX2 + LOD1/2 |
| `valenza_sp3_hero.glb` | v5 | 0.85 | 89,422 | 7 / 28 | 22 | 23 (`webp`) | meshopt, webp, clearcoat | Needs KTX2 + LOD1/2 |
| `harrier_gt_hero.glb` | v4 | 0.75 | 109,526 | 49 / 58 | 14 | **0** | meshopt, clearcoat, emissive | Flat materials; needs detail normals + LOD1/2 |
| `kestrel_gt_hero.glb` | v4 | 0.49 | 78,709 | 50 / 55 | 14 | **0** | meshopt, clearcoat, emissive | Flat materials; needs detail normals + LOD1/2 |
| `vela_gt_hero.glb` | v3 | 2.39 | **125,011** | 60 / 85 | 29 | 12 (`ktx2`) | meshopt, **ktx2**, clearcoat, emissive | **Khronos CarConcept — DO NOT re-import**; reference KTX2 car |
| `vela_gt_traffic.glb` | v3 | 1.26 | **29,057** | 57 / 82 | 29 | 12 (`ktx2`) | meshopt, **ktx2**, clearcoat, emissive | **Over 15k traffic LOD0 cap (~2×); sole traffic & LOD model for all 24 cars** |
| `vela_hood_vent_auth.glb` | v3 | **2.82** | **94,716** | 3 / 3 | 3 | 0 | **UNCOMPRESSED** | Single hood part = 95k tris & 2.82 MB! Must decimate + meshopt in Stage 2 |

### 2.3 Duplicate & Provenance Audit (`CREDITS.md` vs. `docs/kit.md` vs. `docs/free_assets.md`)

- **Confirmed Duplicates — DO NOT Re-Import:**
  - `KhronosGroup/glTF-Sample-Assets` `CarConcept` (`CC BY 4.0`) & Unity Fan `FREE Concept Car 004` (`4cba124633eb494eadc3bb0c4660ad7e`) → already shipped as `vela_gt_hero.glb` / `vela_gt_traffic.glb`.
  - Sketchfab `0a20e49ad5774d778567cb5c3f345786` (`Fictional supercar - V12 Goblin` by `ollitei`, `CC BY 4.0`) → already shipped as `basilisk_v12_hero.glb`.
  - Sketchfab `c399568541104e0e903cf138b1e24908` (`Tokii Abyss GT.7 V12` by `Glas'kavin`, `CC BY 4.0`) → already shipped as `strix_gt7_hero.glb`.
  - Sketchfab `2e1a3699de7e4f688d328dc005ef1aac` (`Generic Coupe "Azura"` by `mk2design`, `CC BY 4.0`) → already shipped as `hayate_hero.glb`.
  - **13 Poly Haven `hidden_alley` Street Props** (`street_lamp_01`, `street_lamp_02`, `fire_hydrant`, `metal_trash_can`, `utility_box_01`, `utility_box_02`, `concrete_road_barrier_02`, `exterior_aircon_unit`, `modular_fire_escape`, `rollershutter_door`, `rollershutter_window_01`, `security_light`, `modular_metal_gutter`) → **ALREADY downloaded, KTX2/Meshopt compressed with 3 LODs, and credited in `CREDITS.md`**, sitting inside `web/public/assets/city/city_props.glb` (unused by OSM cities!).
  - **16 Kit v1 Assets** (`assets_source/masters/kit/`): 4 HDRIs (`cobblestone_street_night`, `hansaplatz`, `shanghai_bund`, `urban_street_01`) + 12 PBR materials (`asphalt_02`, `clean_asphalt`, `brushed_concrete`, `painted_concrete_02`, `concrete_pavers_02`, `plastered_wall`, `rough_plaster_03`, `rustic_stone_wall`, `red_brick`, `clay_roof_tiles_02`, `rusty_metal_04`, `blue_metal_plate`).
  - **ambientCG Trees & City Decals:** `LeafSet010/002/022/016/004`, `Bark009/001/004`, `RoadLines032C`, `RoadLines035B`, `ManholeCover004`, `ManholeCover009`, `AsphaltDamage001`.
- **Stale / High-Risk Flags Found in `docs/free_assets.md` (dated `2026-10-18`):**
  - `docs/free_assets.md` warns against `vecarz` / `Black Snow` real-brand uploads due to trade-dress & licence-laundering risk, yet several `v5` cars (`aether_solis`, `valenza_evo37`, `falcorn_9r_rs`, `kaze_ryujin`, `kronos_fulmine`) were later derived from those uploaders with ~2.5% restyling and badge removal (`CREDITS.md:208-262`). **Policy going forward:** Any new Stage 2–6 asset acquisitions MUST be original/fictional designs or verified CC0/CC-BY scans with zero OEM trade dress.
  - `docs/free_assets.md` notes `toktx` was "not installed on this machine yet"; our audit confirmed **`tools/ktx/KTX-Software-4.4.2-Linux-x86_64/` IS installed** in the repository workspace alongside `web/node_modules/.bin/gltfpack` and `blender`.

---

## 3. Audit of the 9 Core Rendering Modules (+ Coupled Post/Car/Props Pipelines)

Each visual gap is classified as **Asset Gap**, **Shader/Lighting Gap**, or **Both**, with explicit WebGPU MRT, TRAA, detail normal mapping, selective emissive bloom, and WebGL 2 fallback findings.

| # | Module | Current Implementation | Gap Type | Key Findings & Required Stage 2–7 Upgrades | WebGL 2 Fallback Status |
|---|---|---|---|---|---|
| 1 | `web/src/fx/carPaintWgsl.ts` (+ `gpu/materials/carPaint.ts`, `scene/car.ts`) | Dual-layer clearcoat paint using `wgslFn` (`hash3dPaint`, `evalCarDirtWearTex`, `evalDualLayerPaintColor`), 512² `car_dirt_mask_rgba.png`, 8-node scratches, livery stripes, underglow. `car.ts` adds procedural `metallicFlake()` normal & `orangePeel()` clearcoat normal. | **Both** | **Shader/Lighting:** (a) Flake sparkle (`floor(pLocal * 210)`) aliases at distance without MIP/distance fade; (b) `wgslFn` is **WebGPU-only** and breaks GLSLNodeBuilder on WebGL 2; (c) No thin-film clearcoat Fresnel tint or dual-lobe specular roughness for deep candy/pearl finishes; (d) `glass` in `car.ts` uses flat alpha-blended `opacity: 0.64` (no physically based Fresnel/transmission option on Ultra/garage). **Asset:** 6 hero cars have 0 textures; tyres/carbon lack scanned detail normal maps; wheels lack ventilated rotor/caliper detail normals. | **BROKEN RISK:** `wgslFn` requires a pure-TSL node path or `isWebGPUBackend` branch for WebGL 2 parity. |
| 2 | `web/src/fx/carProbe.ts` | Live `128×128` HalfFloat `CubeRenderTarget` at `+1.2 m` above player car, 1 face per `every=6` frames (motion-gated `1.2 m`), GGX-filtered via `PMREMGenerator`. Shadow map disabled during face renders to prevent WebGPU `Destroyed texture` bug. | **Shader/Lighting Gap** | (a) Motion gate ignores **car yaw/rotation** and **time-of-day/weather transitions** unless `invalidate()` is called; (b) `128 px` cubemap softens crisp neon signage and architectural edges on mirror clearcoat/glass on `Max`/`Ultra` (upgrade to `256 px` on `Max`/`Ultra`, keep `128 px` on `High`, amortized 1 face/frame when moving fast or rotating); (c) `carProbe` only renders Layer 0, which misses new Stage 3 near-field street dressing unless selective hero props sit on Layer 0 or a dedicated reflection mask. | Disabled when `noWebGPU` (`main.ts:555`); fallback uses static `KitSky` / PMREM envMap. Must keep `KitSky` PMREM active on WebGL 2 instead of forcing `potato`. |
| 3 | `web/src/fx/kitHdri.ts` | Loads 1K `.hdr` from `web/public/assets/kit/hdri/manifest.json` via `HDRLoader`, wraps `scene.backgroundNode` during reflection captures (`capture` uniform), supports `role: 'night' | 'overcast'` only. | **Both** | **Asset Gap:** Only 4 HDRIs exist (3 night + 1 overcast). **Zero dawn, midday, golden-hour, or dusk HDRIs** to match `goldenLine/atmosphere.ts` 24-hour sky moods! **Shader/Lighting Gap:** Switching weather is a hard texture swap (`this.texNode.value = ...`) with no smooth crossfade between time-of-day HDRIs (`dawn -> day -> dusk -> night`), and HDRI strength calibration currently targets night-sky luminance (`SKY_TARGET`) rather than dynamic time-of-day exposure curves. | Skipped on WebGL 2 because `main.ts` forces `potato`. `HDRLoader` + `PMREMGenerator` works cleanly on WebGL 2 and should be enabled for `High`/`Medium` WebGL 2 fallback. |
| 4 | `web/src/fx/roadReflections.ts` (+ `fx/depthFx.ts`, `fx/ssr.ts`) | `PlanarRoadReflector` renders Layer 0 at `0.24` scale every 2 frames (`every = 1` on `max`) with oblique/tilted plane math (`planarRoad.ts`). `DepthFx` composites SSR + Planar using depth-reconstructed normals and procedural noise puddle mask. | **Shader/Lighting Gap** | (a) `DepthFx` reconstructs puddle wetness from procedural noise (`mx_noise_float`) **independently** of `groundMaterials.ts`'s scanned `disp.ktx2` height cavities — causing wet mirror sheen mismatches where dry asphalt looks uniformly plastic; (b) `DepthFx` has no `roadWetnessU` modulation in its `wetWeight` formula (dry daytime roads still receive `wetWeight` reflections!); (c) `PlanarRoadReflector` omits rain-streak ripples, dynamic tire-spray masking, and distance fog matching `goldenLine/atmosphere.ts`. | `DepthFx` + `PlanarRoadReflector` are pure TSL (`pass()`, `rtt()`) — runnable on WebGL 2 at reduced scale (`0.25`, `planarOnly`) once `noWebGPU` stops forcing `potato`. |
| 5 | `web/src/fx/gtaoTraa.ts` (+ `web/src/post.ts`, `fx/grade.ts`) | `UltraFx` implements MRT (`output`, `velocity`, `normal` / `mr`), half-res temporal `GTAONode`, and 8-bit `TRAANode`. **HOWEVER `post.ts` NEVER IMPORTS IT**: `post.ts` uses `DepthFx` (non-temporal AO from depth-reconstructed normals) + `ScaledSMAA` (even when `aa === 'traa'`), plus 11-pass `BloomNode` with global luminance threshold (`1.45`). | **Shader/Lighting Gap** | **(1) TRAA:** Wire `UltraFx` (`TRAANode` + `velocity` MRT) into `Max`/`Ultra` in `post.ts` with disocclusion/luma clamping so thin vehicle spoilers, grilles, spoke rims, and power lines stop shimmering without ghosting. **(2) WebGPU MRT Consolidation:** Combine `output` + `velocity` + `normal` (+ selective `emissive` / roughness-weight channel) in a single scene MRT pass on `Max`/`Ultra` to eliminate redundant depth-normal reconstruction passes. **(3) GTAO:** Tune depth/normal GTAO (`radius ~0.45–0.6 m`, `samples: 8`, temporal filter + TRAA accumulation) to ground tires, wheel arches, and curbs cleanly without crushing crevices or darkening emissive headlights. **(4) Selective Emissive Bloom:** Replace global luminance-only bloom threshold with selective emissive extraction (emissive MRT or calibrated HDR threshold > `1.6` with tight knee) so headlights, taillights, brake glow, and neon bloom cleanly without hazing car paint or bright daytime skies. **(5) Photographic Post:** Add restrained daytime/dusk looks to `grade.ts` (current default `tokyo_night` adds heavy petrol-teal shadow split + `1.54` exposure suited only to night). | WebGL 2 (`High`/`Medium`): single-target scene pass + FXAA/SMAA + selective bloom + AgX/Neutral tone map (skip velocity MRT/TRAA/GTAO where MRT bandwidth is high). |
| 6 | `web/src/fx/kitMaterials.ts` | Loads 12 CC0 KTX2 4-map sets (`diff`, `nor`, `arm`, `disp`) from `web/public/assets/kit/materials/manifest.json` via `loadKTX2`. | **Asset Gap** | Missing PBR roles for: (a) high-detail asphalt variants for Stage 4 A/B (`Asphalt033`, `Asphalt025C`, `Asphalt016`, `Asphalt026C`), (b) **nature & roadside surfaces** (`park_grass`, `limestone_cliff`, `roadside_gravel`, `damp_earth`), (c) **automotive/micro detail normal maps** (`asphalt_micro_detail`, `tire_rubber_detail`, `carbon_weave_detail`, `concrete_micro_detail`). Also no role fallback or runtime A/B override query (`?roadkit=asphalt033`). | Fully compatible with WebGL 2 (`KTX2Loader` transcodes to BC7/ETC2/ASTC). |
| 7 | `web/src/scene/nyc/groundMaterials.ts` | 12 singleton TSL materials (`road`, `sidewalk`, `curb`, `marking`, `crosswalk`, `plaza`, `grass`, `water`, `rail`, `terrain`, `shoulder`, `guardrail`). `road` blends `dry_asphalt` + `worn_asphalt` KTX2 with `roadWetnessU`, cavity puddles, tire tracks, patches, and manholes. | **Both** | **Shader/Lighting:** (a) No **secondary high-frequency detail normal map** blended at close range (`<25 m`) for crisp aggregate micro-relief without extra polygons; (b) `road` wet film darkens uniformly across dry surfaces (`wetFilm = smoothstep(0.14, 0.85, roadWetnessU)` starts at `0.14`, while default `roadWetnessU` is `0.45`!) — needs strictly height-driven localized puddles + dry matte roughness (`0.72–0.88`) when dry; (c) `marking`/`crosswalk` lack asphalt normal-map bleed-through (painted lines look flat/floating over rough tarmac); (d) `road` KTX2 path omits rain-puddle micro-ripples that exist only in the procedural fallback (`line 183`)! **Asset:** `grass`, `terrain` (Crete cliffs), and `shoulder` have zero scanned PBR textures (pure procedural noise). | Pure TSL (`MeshStandardNodeMaterial` / `SunlitGroundMaterial`) — works on WebGL 2. |
| 8 | `web/src/scene/nyc/facade.ts` | Impressive TSL 3D Ray-Box Interior Mapping for upper windows & storefronts, per-city style uniforms, sign atlas, and 8-texture Kit v1 wall blending (`brick`, `stone_wall`, `smooth_plaster`, `rough_plaster`) capped within WebGPU's 16-sampler limit. | **Both** | **Asset Gap:** Flat extruded OSM building silhouettes along road-adjacent hero blocks lack physical 3D architectural relief (cornices, recessed shop bays, fire escapes, AC units, awnings, gutters, factory bays). **Shader/Lighting Gap:** (a) `envReflCol` in `facade.ts:439-443` uses a hardcoded night-only procedural gradient (`skyEnv` + `horizonCol`) rather than dynamic daylight/dusk sky reflections from `goldenLine/atmosphere.ts`; (b) Detail normal map for plaster/concrete/brick micro-grain fades out cleanly, but `smooth_plaster` & `rough_plaster` reuse `stone_wall`'s normal map (`line 306`), causing unnatural stone-block bumps on smooth stucco walls! | Pure TSL — works on WebGL 2 (`setMobileFacadeMode(true)` provides cheap LOD1 shader for Low/Potato/WebGL2). |
| 9 | `web/src/scene/nyc/trees.ts` (+ `scene/nyc/props.ts`) | Procedural branching bark tubes + ~600 double-sided scanned leaf-spray cards (`leaves.webp` 3×2 atlas, ambientCG CC0) with Golden Line `ThinMaterial` backlighting + gust wind sway + mip-preserving alpha test. `props.ts` switches trees within `~80 m` (cap `90`/species) to `trees.ts`, and everything beyond to 20-face icosahedrons. | **Both** | **Asset Gap:** (a) Bark & leaf textures are `.jpg`/`.webp` instead of `KTX2`; (b) Only 6 tree archetypes (`plane`, `locust`, `pear`, `oak`, `linden`, `palm`) — missing Mediterranean olive/cypress/maquis shrubs, roadside boulders/rocks (Crete), ferns/undergrowth (parks), and flowering jacaranda (LA/Melbourne). **Shader/Lighting & LOD Gap:** Only **2 tiers** (`~2,500 tris` near vs `20-face` icosahedron far) causes visible pop-in and wastes triangles at `35–80 m`. Adding a **3-tier foliage system** (LOD0 full near `<35 m` -> LOD1 reduced-card crown `35–95 m` -> LOD2 cross-card impostor / simplified crown `>95 m`) cuts near-field overdraw and eliminates pop-in while staying under the Intel iGPU `~956k` triangle floor. | Pure TSL (`ThinMaterial`) — works on WebGL 2. |

---

## 4. Existing vs. Missing Gap & Live-Verified Asset Acquisition Table

> **Governance Guarantee:** Every external candidate below was **live-verified on `2026-12-19`** against its official source API and license page (`api.sketchfab.com/v3/models/<uid>`, `api.polyhaven.com/assets`, `polyhaven.com/license`, `ambientcg.com/api/v2/full_json`, `ambientcg.com/license`). No asset is trusted blindly from `docs/free_assets.md`.

### 4.1 Hero Vehicles & Automotive Mechanical Detail (Stage 2)

| Asset / Gap | Status | Source / Live Verification (2026-12-19) | Author & License | Action Plan & Budget |
|---|---|---|---|---|
| 24 Existing Hero Cars (`v5`×21, `v4`×2, `v3`×1) | **Existing (Upgrade in Place)** | Already in `assets_source/masters/cars/` & `CREDITS.md` (DO NOT re-import `CarConcept` or `V12 Goblin`) | Various `CC-BY-4.0` + 2 `CC-BY-NC-4.0` | Re-export via `scripts/optimize-glb.mjs`: convert all WebP maps → `KTX2` (UASTC normals/ORM, ETC1S color), merge fragmented sub-meshes per material (target ≤30 draw calls/car), enforce **LOD0 `≤120k` (cap `150k`) / LOD1 `≤60k` / LOD2 `≤24k`** (and rival LODs `60k`/`25k`/`10k`), decimate `vela_hood_vent_auth.glb` (`94.7k → ≤12k`). |
| De-Branded Tyre Sidewall & Tread Detail Normal | **Missing (Asset + Shader)** | Live verified ambientCG `Rubber004` (`https://ambientcg.com/a/Rubber004`, **CC0 1.0**) + Sketchfab `Rims_N_Tyres_kit_1.0` (`97c7a90210974cb089f15ee7682e4d65`, **CC BY 4.0**, downloadable, 3.28M bake master) | Lennart Demes (`CC0-1.0`); `britdawgmasterfunk` (`CC-BY-4.0`, bake source only) | Bake clean de-branded 1024×256 tread & 512² sidewall normal/roughness KTX2 maps in Blender; wire into `car.ts` tyre setup + procedural wheel pipeline (`scene/parts/rims.ts`) without touching physics or wheel hierarchies. |
| Forged Wheel Spoke / Ventilated Brake Rotor & Caliper Detail | **Partial (Upgrade)** | Live verified Sketchfab `Tuner Car Wheel` (`68f53cc291724ccda5d0659824bb273f`, **CC BY 4.0**, downloadable, 5,858 faces, generic design) + in-house procedural `rims.ts` | Martin Trafas / `TinoD2` (`CC-BY-4.0`) + Open Grid (`CC-BY-NC-4.0`) | Upgrade `rims.ts` with cross-drilled/slotted ventilated brake rotor texture/normal map, non-rotating multi-piston caliper mesh detail, and carbon-fiber weave detail normal (`KTX2`). Zero OEM logos (no Brembo/BBS marks). |

### 4.2 Traffic & Civic Service Vehicles (Stage 2)

| Asset / Gap | Status | Live Verification (2026-12-19) | Author & License | Action Plan & Budget |
|---|---|---|---|---|
| **Generic Passenger Car Pack** (`20f9af9b8a404d5cb022ac6fe87f21f5`) | **MISSING — Acquire** | Live Sketchfab API v3: `isDownloadable: true`, `69,312` faces total across 10 generic vehicles (~6k–8k tris each), zero real-world brand trade dress | `Comrade1280` — **CC BY 4.0** (`creativecommons.org/licenses/by/4.0/`) | Split into 10 individual traffic GLBs (sedan, wagon, hatch, compact, coupe, minivan, sport, pickup, SUV, offroad) with **LOD0 `≤15k` / LOD1 `≤6k` / LOD2 `≤2k`**, shared KTX2 palette atlas + Meshopt, instanced in `web/public/assets/cars/traffic/`. Replaces cloned 29k-tri `vela_gt_traffic.glb`. |
| **Generic Civil Service Vehicles Pack** (`8ff2a13f30914932a70c7950cfa58465`) | **MISSING — Acquire** | Live Sketchfab API v3: `isDownloadable: true`, `92,709` faces total (ambulance, city bus, fire truck, police, taxi), generic trade-dress-free silhouettes | `Comrade1280` — **CC BY 4.0** (`creativecommons.org/licenses/by/4.0/`) | Extract taxi, city bus, ambulance, and utility van into `web/public/assets/cars/traffic/` (**LOD0 `≤15k` / LOD1 `≤6k` / LOD2 `≤2k`**); strip any third-party crests and apply original Open Grid civic liveries. |

### 4.3 Near-Field Modular City Facades & Street Dressing (Stage 3)

| Asset / Gap | Status | Live Verification (2026-12-19) | Author & License | Action Plan & Budget |
|---|---|---|---|---|
| **Modular Urban Apartments Facade** (`modular_urban_apartments_facade`) | **MISSING — Acquire** (confirmed NOT in `CREDITS.md`) | Live Poly Haven API: `118,215` raw polys, `hidden_alley` collection; `polyhaven.com/license` confirms **CC0 1.0** | James Ray Cock — **CC0 1.0** (`polyhaven.com/a/modular_urban_apartments_facade`) | Split modular facade bays (ground shopfronts, upper bay modules, cornices, fire-escape wall mounts) in Blender; decimate & bake to **LOD0 `≤30k` / LOD1 `≤10k` / LOD2 `≤3k`**, KTX2 2K trim sheet + Meshopt; place as near-field road-adjacent hero overlays synced to OSM footprints. |
| **Modular Factory Facade** (`modular_factory_facade`) | **MISSING — Acquire** (confirmed NOT in `CREDITS.md`) | Live Poly Haven API: `175,014` raw polys, `hidden_alley` collection; **CC0 1.0** | James Ray Cock — **CC0 1.0** (`polyhaven.com/a/modular_factory_facade`) | Same modular split + decimation (**LOD0 `≤30k` / LOD1 `≤10k` / LOD2 `≤3k`**) for industrial/warehouse districts & alley corridors. |
| **13 Already-Ingested Street Props** (`street_lamp_01/02`, `fire_hydrant`, `metal_trash_can`, `utility_box_01/02`, `concrete_road_barrier_02`, `exterior_aircon_unit`, `modular_fire_escape`, `rollershutter_door`, `rollershutter_window_01`, `security_light`, `modular_metal_gutter`) | **EXISTING — Wire into OSM Cities!** | Already in `CREDITS.md:28-32` & packed in `web/public/assets/city/city_props.glb` (44 meshes, `__lod0`/`__lod1`/`__lod2`, KTX2 + Meshopt) | Poly Haven authors — **CC0 1.0** | **Do NOT re-download.** Audit LOD0/LOD1 tri budgets (`≤3k` / `≤1k`), register in `assets_source/masters/kit/` if expanded, and wire instanced placement directly into `web/src/scene/nyc/props.ts` replacing primitive boxes/cylinders! |
| **Additional CC0 Street Props:** `modular_chainlink_fence`, `security_camera_01`, `modular_street_seating`, `concrete_road_barrier`, `modular_electricity_poles`, `water_manhole_cover` | **MISSING — Acquire** | Live Poly Haven API (`hidden_alley` collection): `89k`, `13.6k`, `25.2k`, `80.8k`, `200.6k`, `6.3k` raw polys; **CC0 1.0** | James Ray Cock, Amal Kumar, Alexander Otterbeck, Yann Kervran, Stuart Attenborrow, Raunox — **CC0 1.0** | Decimate strictly to **LOD0 `≤3k` / LOD1 `≤1k`**, KTX2 512²–1024² + Meshopt, instanced in `web/public/assets/kit/props/` and streamed by `props.ts` on `PROP_DETAIL_LAYER`. |

### 4.4 Roads, Asphalt & Ground Surfaces (Stage 4 — Controlled A/B Testing)

| Asset / Gap | Status | Live Verification (2026-12-19) | Author & License | Action Plan & Budget |
|---|---|---|---|---|
| Existing Kit v1 Road Sets (`clean_asphalt`, `asphalt_02`, `brushed_concrete`, `painted_concrete_02`, `concrete_pavers_02`) | **Existing (Control Baseline)** | In `assets_source/masters/kit/` & `web/public/assets/kit/materials/` (2K KTX2) | Poly Haven — **CC0 1.0** | Keep as A/B control baseline (`?roadkit=baseline`). Fix `groundMaterials.ts` dry roughness & add micro detail normal + KTX2 puddle ripples. |
| **ambientCG `Asphalt025C`** ("Asphalt 025 C") | **MISSING — A/B Candidate** | Live ambientCG API v2: `https://ambientcg.com/a/Asphalt025C` (tags: `dark, rain, wet`); `ambientcg.com/license` confirms **CC0 1.0** | Lennart Demes — **CC0 1.0** | Controlled Stage 4 A/B test vs `clean_asphalt`/`asphalt_02`; inspect diffuse/roughness to ensure dry-albedo calibration (no baked-in plastic wet sheen). Adopt only if visually superior. |
| **ambientCG `Asphalt033`** ("Asphalt 033") | **MISSING — A/B Candidate (High Priority)** | Live ambientCG API v2: `https://ambientcg.com/a/Asphalt033` (released `2026-07-24`, tags: `charcoal, dark, granular, gray`); **CC0 1.0** | Lennart Demes — **CC0 1.0** | Top candidate for dark granular urban asphalt & secondary micro-aggregate detail normal map (2K KTX2 + 512² UASTC detail normal). |
| **ambientCG `Asphalt016` & `Asphalt026C`** | **MISSING — A/B Candidates** | Live ambientCG API v2: `https://ambientcg.com/a/Asphalt016` (`damaged, road, street`), `https://ambientcg.com/a/Asphalt026C` (`cracked, damaged, rough`); **CC0 1.0** | Lennart Demes — **CC0 1.0** | Test as localized worn/cracked road blend layer & repair-patch zone normal/displacement maps vs `asphalt_02`. |
| **ambientCG Nature & Roadside PBR:** `Grass004`, `Rock035`, `Rock050`, `Gravel023`, `Ground054` | **MISSING — Acquire** | Live ambientCG API v2 (`Grass004`, `Rock035`, `Rock050`, `Gravel023`, `Ground054`); **CC0 1.0** | Lennart Demes — **CC0 1.0** | Fill the scanned PBR gap in `groundMaterials.ts` for `grass` (parks), `terrain` (Crete limestone cliffs & hills), and `shoulder` (gravel shoulders), exported at 1K–2K KTX2 via Kit v1 pipeline. |

### 4.5 Daytime, Dawn & Dusk HDRIs (Stage 5)

| Asset / Gap | Status | Live Verification (2026-12-19) | Author & License | Action Plan & Budget |
|---|---|---|---|---|
| Existing 4 HDRIs (`cobblestone_street_night`, `hansaplatz`, `shanghai_bund`, `urban_street_01`) | **Existing (Night + Overcast Only)** | In `assets_source/masters/kit/` & `web/public/assets/kit/hdri/` | Poly Haven — **CC0 1.0** | Keep untouched for night & rain roles. |
| **Clear Midday Urban:** `wide_street_01` | **MISSING — Acquire** | Live Poly Haven API: 496k downloads, `outdoor, urban, midday, clear`; **CC0 1.0** | Sergej Majboroda — **CC0 1.0** (`polyhaven.com/a/wide_street_01`) | Role: `day_clear` (1K web `.hdr` + 4K EXR master on GitHub Release). Drives sharp daytime sunlight reflections on car paint & glass. |
| **Partly Cloudy Urban Day:** `canary_wharf` | **MISSING — Acquire** | Live Poly Haven API: 513k downloads, `outdoor, urban, morning-afternoon, partly cloudy`; **CC0 1.0** | Andreas Mischok — **CC0 1.0** (`polyhaven.com/a/canary_wharf`) | Role: `day_urban` (high-rise glass/steel cities: NYC, Tokyo, London, Singapore, Chicago, Toronto). |
| **Dawn / Sunrise:** `kiara_1_dawn` (or `spruit_sunrise`) | **MISSING — Acquire** | Live Poly Haven API: `kiara_1_dawn` (454k downloads), `spruit_sunrise` (555k downloads); **CC0 1.0** | Greg Zaal — **CC0 1.0** (`polyhaven.com/a/kiara_1_dawn`) | Role: `dawn` — warm low-elevation sunrise reflections synced to `goldenLine/atmosphere.ts` dawn/golden-hour mood. |
| **Urban Dusk / Golden Hour:** `sunset_jhbcentral` & `venice_sunset` | **MISSING — Acquire** | Live Poly Haven API: `sunset_jhbcentral` (279k, urban sunset), `venice_sunset` (371k, clear sunset); **CC0 1.0** | Greg Zaal, Dimitrios Savva — **CC0 1.0** | Role: `dusk` (`sunset_jhbcentral` for metros; `venice_sunset` for coastal/European cities & Crete). |
| **Mediterranean / Coastal Daylight:** `spiaggia_di_mondello` | **MISSING — Acquire** | Live Poly Haven API: 334k downloads, `outdoor, skies, nature, clear`; **CC0 1.0** | Andreas Mischok — **CC0 1.0** (`polyhaven.com/a/spiaggia_di_mondello`) | Role: `day_coastal` (Crete Imbros Pass, Miami, LA, Barcelona, Lisbon). |

### 4.6 Nature & Vegetation Assets (`polyhaven.com/models/nature` + `ambientcg.com`, Stage 6)

| Asset / Gap | Status | Live Verification (2026-12-19) | Author & License | Action Plan & Budget |
|---|---|---|---|---|
| Existing Trees (`trees/leaves.webp`, `bark_*.jpg`) | **Existing (Upgrade Format + Add Mid LOD1)** | `CREDITS.md:44-47` (ambientCG `LeafSet010/002/022/016/004`, `Bark009/001/004`, CC0) | Lennart Demes — **CC0 1.0** | Convert `leaves.webp` & 6 bark JPGs to `KTX2`; add `Bark012` (CC0 oak bark) + 3-tier distance-aware foliage (LOD0 `<35 m`, LOD1 reduced cards `35–95 m`, LOD2 impostor/simplified crown `>95 m`). |
| **Poly Haven Rocks & Boulders:** `rock_moss_set_01`, `rock_moss_set_02`, `boulder_01`, `namaqualand_boulder_02` | **MISSING — Acquire** | Live Poly Haven API (`models/nature`): `63k`, `57.6k`, `124k`, `183.7k` raw polys; **CC0 1.0** | Kless Gyzen, Rico Cilliers, Greg Zaal — **CC0 1.0** | Decimate strictly in Blender to **LOD0 `≤2k` / LOD1 `≤600` tris**, KTX2 1K + Meshopt; scatter instanced boulders along Crete Imbros Pass cliffs, park edges, and coastal roads. |
| **Poly Haven Undergrowth & Foliage Masters:** `fern_02`, `dry_branches_medium_01`, `jacaranda_tree` | **MISSING — Acquire (Decimate / Bake Cards)** | Live Poly Haven API (`models/nature`): `fern_02` (`6.2k`), `dry_branches_medium_01` (`16.8k`), `jacaranda_tree` (`312k`); **CC0 1.0** | Rob Tuytel, Rico Cilliers — **CC0 1.0** | Decimate `fern_02` (`≤800` tris) & `dry_branches_medium_01` (`≤1k` tris) for near-field park/pass verges. **WARNING:** High-poly Poly Haven trees (`fir_tree_01` 7.85M, `tree_small_02` 4.65M, `jacaranda_tree` 312k) MUST NEVER ship raw — bake `jacaranda_tree` into leaf-cluster atlas cards + impostors in Blender for `trees.ts` LA/Melbourne/Mediterranean biomes. |

---

## 5. Destination Directories, Loader Contract, Memory Budgets & Pipeline Architecture

### 5.1 Canonical Directory Layout (Aligned with `tools/assets/check_licences.mjs`)

| Asset Category | Master & License Ledger (Git / GitHub Release) | Web Runtime Destination (Committed) | UE 5.8 Export (Local, Gitignored) |
|---|---|---|---|
| Scanned PBR Materials (Roads, Walls, Nature, Detail Normals) | `assets_source/masters/kit/<id>/source.json` + `evidence/` (4K EXR masters on Release `kit-masters-v2`) | `web/public/assets/kit/materials/<id>/{diff,nor,arm,disp}.ktx2` + `manifest.json` | `ue5/SourceArt/Kit/materials/<id>/` |
| Calibrated HDRIs (Dawn, Day, Dusk, Night, Overcast) | `assets_source/masters/kit/<id>/source.json` + `evidence/` (4K EXR/HDR masters on Release `kit-masters-v2`) | `web/public/assets/kit/hdri/<id>/<id>_1k.hdr` + `manifest.json` | `ue5/SourceArt/Kit/hdri/<id>/` |
| Modular Facades & Instanced Street Props | `assets_source/masters/kit/<id>/source.json` + `evidence/` (Blender `.blend` masters on Release `kit-masters-v2`) | `web/public/assets/kit/facades/<id>_lod{0,1,2}.glb`, `web/public/assets/kit/props/<id>_lod{0,1}.glb` | `ue5/SourceArt/Kit/{facades,props}/<id>/` |
| Nature Models & Foliage Textures | `assets_source/masters/kit/<id>/source.json` + `evidence/` | `web/public/assets/kit/nature/<id>_lod{0,1}.glb` & `web/public/assets/trees/*.ktx2` | `ue5/SourceArt/Kit/nature/<id>/` |
| Hero Vehicles & Per-Car LODs | `assets_source/masters/cars/<id>/source.json` (`shipped[]` updated) | `web/public/assets/cars/v5/<id>_hero.glb` (LOD0), `<id>_lod1.glb`, `<id>_lod2.glb` | `ue5/Import/Cars/<id>/` |
| Traffic & Civil Service Vehicles | `assets_source/masters/cars/<id>/source.json` | `web/public/assets/cars/traffic/<id>_lod{0,1,2}.glb` | `ue5/Import/Cars/Traffic/<id>/` |
| Pipeline & Audit Scripts (Stage 1) | `scripts/audit-assets.mjs`, `scripts/optimize-glb.mjs`, `scripts/benchmark-shots.mjs` | Reports in `docs/` or CI artifacts | Compatible with `tools/assets/check_licences.mjs` |

> **Ledger CI Invariant:** `tools/assets/check_licences.mjs` enforces that every file under `web/public/assets/kit/` lives inside a folder named after a kit `<id>` with a valid `assets_source/masters/kit/<id>/source.json` (including `sha256` + `master_release`), and every file under `web/public/assets/cars/` appears in exactly one `assets_source/masters/cars/<id>/source.json` `shipped[]` array. No Git LFS is permitted (`filter=lfs` fails CI).

### 5.2 Loader & Decoder Integration Points (`web/src/scene/loaders.ts`)

Verified live in `web/src/scene/loaders.ts`:
- **Shared `GLTFLoader`:** Initialized once after `await renderer.init()` via `initLoaders(renderer)`.
- **Registered Decoders:**
  - `MeshoptDecoder` (`three/addons/libs/meshopt_decoder.module.js`) for `EXT_meshopt_compression` — **primary geometry codec** (~20 KB inline WASM, >1 GB/s main-thread decode, zero worker spin-up hitch).
  - `KTX2Loader` (`three/addons/loaders/KTX2Loader.js`) for `KHR_texture_basisu` — Basis Universal transcoder served from `/libs/basis/` (matching Three.js r187), with `bptcSupported` forcing BC7/BC1-3 over emulated Mesa ETC2/ASTC on Linux Vulkan (`loaders.ts:32-33`) to prevent WebGPU `Device Lost` crashes.
  - **Draco (`DRACOLoader`) is intentionally NOT registered** (per `docs/car_model_v3.md` and Stage 0 guardrail: use Meshopt by default; add Draco ONLY if profiled faster on a specific heavy asset class).
- **Texture Deduplication:** `shareTextures(g.scene)` (`loaders.ts:62-79`) already deduplicates shared glTF texture slots (preventing 14× redundant GPU uploads).
- **Local Build Tooling Confirmed:** `tools/ktx/KTX-Software-4.4.2-Linux-x86_64/bin/toktx`, `web/node_modules/.bin/gltfpack`, Blender CLI, Node v24.11.1, and `npx @gltf-transform/cli@4` are available for Stage 1's `scripts/optimize-glb.mjs`.

### 5.3 Strict LOD Triangle & Memory Budgets

| Asset Class | LOD0 Tris | LOD1 Tris | LOD2 Tris | Runtime Texture Budget (KTX2) | Instancing / Culling Rule |
|---|---:|---:|---:|---|---|
| **Player / Hero Car** | `≤ 120,000` (hard cap `150,000` if justified) | `≤ 60,000` | `≤ 24,000` | 1× 2048² body/ORM/normal + 1024² interior + shared detail normals (`≤ 16 MB` VRAM/car) | Non-instanced; static parts merged (`≤ 35` draws) |
| **Close AI Rival Car (×3–7)** | `≤ 60,000` | `≤ 25,000` | `≤ 10,000` | 1024² KTX2 (`≤ 6 MB` VRAM/car) | Merged wheels (`mergeSpinningWheels`), small parts culled `>30 m` |
| **Traffic & Civic Car** | `≤ 15,000` | `≤ 6,000` | `≤ 2,000` | 512²–1024² shared KTX2 palette atlas (`≤ 4 MB` for whole fleet) | `InstancedMesh` per body archetype, `PROP_DETAIL_LAYER` off for far |
| **Near-Field Hero Building Block** | `≤ 30,000` | `≤ 10,000` | `≤ 3,000` | Shared 2048² KTX2 trim sheet + tiling kit PBR | Instanced modular bays around road-adjacent blocks only (`<120 m`) |
| **Street Prop & Nature Rock/Shrub** | `≤ 3,000` | `≤ 1,000` | — (culled) | Shared 512²–1024² KTX2 atlas | `InstancedMesh` (`instanceSlots` ≥ 1025), placed on `PROP_DETAIL_LAYER` |
| **Street Tree (3-Tier)** | `≤ 2,500` (`<35 m`) | `≤ 700` (`35–95 m`) | `≤ 40` impostor / crown (`>95 m`) | Shared KTX2 leaf/bark atlases (`≤ 6 MB` total) | Tile-ring frustum culled + per-species `InstancedMesh` |

**Global Runtime Memory & Frame Budgets:**
- **Texture VRAM Cap:** `≤ 96 MB` on `Ultra`/`Max` (`≤ 64 MB` on `High`, `≤ 40 MB` on `Medium`/`Low` / mobile) — monitored via `window.__game.stats()` (`web/src/stats.ts`).
- **Active Scene Triangle Budget (iGPU `Ultra` baseline):** Hold `≤ 1.05 M` rendered triangles in dense downtown views (preserving the `~956k` post-optimization win).
- **Zero First-Use Stutter:** Every new material, LOD mesh, and post-processing pipeline MUST be pre-warmed behind the loading screen (`Post.warmupFrames()` + `renderer.compileAsync`).

---

## 6. Deterministic Screenshot & Telemetry Benchmark Harness Plan (Stage 1)

Open-Grid already has a Playwright headless WebGPU capture script at `tools/assets/screens.mjs` (`1600×900`, Chrome Vulkan WebGPU, `flock /tmp/racing-gpu.lock`). Stage 1 will extend this into a deterministic regression harness (`scripts/benchmark-shots.mjs`) enforcing **fixed camera pose, fixed `worldClock` hour/weather, fixed car (`vela_gt` + 1 `v5` car), and fixed city (`nyc` + `crete`)** across 4 canonical scenes and 4 quality/backend profiles:

| Scene ID | Fixed URL / Setup Parameters | Fixed Camera & Subject | Metrics Captured (JSON + Golden PNG) |
|---|---|---|---|
| `garage` | `menu=1&car=vela_gt&city=nyc&cap=0&seed=42` | Fixed orbit (`az=0.80, el=0.15, dist=5.4`) + close wheel/headlight crop (`az=0.45, el=0.06, dist=2.6`) | Frame time (median/p95 ms), GPU timestamp ms, draw calls, triangles, texture VRAM MB, shader compile count |
| `race_day` | `menu=0&car=vela_gt&city=nyc&hour=13.5&weather=dry&cap=0&seed=42` | Fixed chase cam + parked road-adjacent hero intersection (Times Square) | Same telemetry + highlight clipping / sky reflectance check |
| `race_night_wet` | `menu=0&car=vela_gt&city=nyc&hour=22.5&weather=rain&cap=0&seed=42` | Fixed chase cam on wet Midtown avenue with neon signs & streetlights | Same telemetry + puddle reflection continuity, selective bloom halo check, GTAO tire grounding |
| `replay` | `menu=0&car=falcorn_9r_rs&city=crete&hour=18.2&weather=dry&cap=0&seed=42` | Fixed golden-hour low trackside replay camera sweeping car silhouette + cliffs + foliage | Same telemetry + TRAA edge stability, cliff/foliage detail normals, distant fog blend |

**Profiles Matrix:** Every stage A/B comparison runs across `Max/Ultra` (WebGPU), `High` (WebGPU), `Medium/Low` (WebGPU), and **`WebGL 2` (`?webgl=1`)** to prove zero fallback regressions and track GPU delta vs. visual win.

---

## 7. External Study Repository License Compliance Matrix

Live-verified via GitHub API on `2026-12-19`:

| Repository | Live GitHub License | Allowed Usage Scope | Strict Boundary / Attribution Rule |
|---|---|---|---|
| `nesdesignco/FormDrive` | `NOASSERTION` (README/LICENSE states MIT code; assets separate) | Study vehicle hierarchy, openable doors/hood/trunk/wheels, and garage lighting presentation | Verify `LICENSE` file per-file before referencing any code; **NEVER copy binary 3D/texture assets** without independent source license verification. |
| `ektogamat/threejs-conference` | `MIT` (confirmed) | Study TSL GPU rain, rain-on-glass, wet pavement ripples, neon lighting, and post-processing graph | Public assets are separate (do not import); **must credit `rocksdanister/rain`** if adapting any rain shader graph; preserve MIT notice. |
| `brunosimon/folio-2025` | `MIT` (confirmed) | Study TSL/WebGPU day/weather transitions, world streaming organization, and KTX2 compressed asset workflow | Verify media separately (do not import third-party/brand media); preserve MIT notice for any adapted code patterns. |
| `ryanfitzpatrickio/san_verde` | **`NO_LICENSE`** (confirmed) | Study architectural concepts ONLY: OSM city density, skidmarks/dust placement ideas, SSGI concepts | **ZERO CODE PORTING. ZERO ASSET COPYING.** All Open-Grid implementations must be written cleanly from scratch. |
| `KhronosGroup/glTF-Sample-Assets` (`CarConcept`) | `CC BY 4.0` | Reference material benchmark (clearcoat, flake normal, transmission glass, emissive lights) | **Already ingested as `vela_gt_hero.glb`.** Do not re-import; maintain existing attribution in `CREDITS.md`. |

---

## 8. Stage 1–8 Execution Readiness Gate

Before proceeding to **Stage 1** (implementing `scripts/audit-assets.mjs`, `scripts/optimize-glb.mjs`, and the deterministic 4-scene benchmark harness), please review and approve:
1. This Blueprint (`docs/GRAPHICS_ACQUISITION_BLUEPRINT.md`) and its machine-readable ledger (`docs/asset_manifest.json`).
2. The proposed live-verified CC0 / CC BY 4.0 acquisition list (2 Sketchfab traffic packs, 2 Poly Haven modular facades, 6 additional Poly Haven street props + re-wiring 13 existing `city_props.glb` props, 4 ambientCG road A/B sets + 5 ambientCG nature/roadside PBR sets, 6 Poly Haven dawn/day/dusk HDRIs, and 7 Poly Haven nature rock/foliage masters).
3. Re-enabling WebGPU MRT + GTAO + TRAA (`gtaoTraa.ts` → `post.ts`) with selective emissive bloom, detail normal mapping, and fixing the `carPaintWgsl.ts` + `noWebGPU` WebGL 2 fallback path in Stages 2–7.

**STOPPING AT STAGE 0 GATE — NO GAME CODE HAS BEEN MODIFIED.**
