# Open-Grid AAA Photorealistic Graphics Upgrade — Stage 8 Acceptance Report

- **Repository:** `Konstantinos-Chatzistavrou/Open-Grid`
- **Upgrade Series:** Stages 0–8 (PRs `#28`–`#35`)
- **Verification Date:** `2026-12-19`
- **Target Stack:** Three.js `r187` (`WebGPU` primary + `WebGL 2` fallback)

---

## 1. Stage-by-Stage Pull Request Chain

| Stage | Branch | PR | Scope Summary |
|---|---|---|---|
| **Stage 0** | `docs/stage0-graphics-blueprint` | `#28` | Full asset inventory, duplicate check, 9-module audit, live-verified CC0/CC-BY `docs/GRAPHICS_ACQUISITION_BLUEPRINT.md` & `docs/asset_manifest.json` |
| **Stage 1** | `feat/stage1-asset-pipeline-benchmark` | `#29` | `scripts/audit-assets.mjs`, `scripts/optimize-glb.mjs` (Meshopt + native `toktx` KTX2 + LOD0/1/2), and `scripts/benchmark-shots.mjs` (4 canonical fixed-camera scenes) |
| **Stage 2** | `feat/stage2-automotive-fidelity` | `#30` | Pure-TSL WebGPU+WebGL2 dual-layer `carPaintWgsl.ts` with distance-filtered micro-flake; tyre tread/rubber, ventilated brake rotor, 2×2 carbon weave detail normals, calipers, Fresnel glass, lug-bolt rims, traffic clearcoat; Meshopt-packed `cars/v3/` parts + dedicated KTX2+Meshopt `_lod1.glb` for 4 flagship `v5` cars |
| **Stage 3** | `feat/stage3-city-architecture-props` | `#31` | `facade.ts` time-of-day glass reflections, plaster normal fix, `<28 m` masonry detail normals; `hifiProps.ts` wiring 7 already-credited CC0 Poly Haven KTX2+Meshopt props from `city_props.glb` into all 18 OSM cities on `PROP_DETAIL_LAYER` |
| **Stage 4** | `feat/stage4-roads-ground-surfaces` | `#32` | `tools/assets/fetch_ambientcg.py` + 5 live-verified CC0 ambientCG KTX2 PBR sets (`asphalt_033`, `asphalt_016`, `grass_004`, `rock_050`, `gravel_023`); dual-scale tarmac detail normals, calibrated dry-vs-localized-puddle wetness, KTX2 rain ripples, marking grain bleed-through, `?roadkit=baseline\|ambientcg` A/B toggle |
| **Stage 5** | `feat/stage5-lighting-reflections-post` | `#33` | 4 live-verified CC0 Poly Haven dawn/day/dusk HDRIs (`wide_street_01`, `canary_wharf`, `kiara_1_dawn`, `sunset_jhbcentral`); 24-hour `KitSky.setTimeOfDay()`; yaw-gated `CarProbe`; consolidated WebGPU MRT + temporal depth/normal GTAO + 8-bit TRAA (`gtaoTraa.ts` → `post.ts` `max`), selective emissive bloom (`1.62–1.65`), `DepthFx` live wetness coupling, restrained `daylight`/`golden_hour` looks |
| **Stage 6** | `feat/stage6-weather-vegetation` | `#34` | 3-tier distance-aware foliage (`trees.ts` + `props.ts`: LOD0 `<38 m` → LOD1 reduced cards `38–92 m` → LOD2 simplified crown `>92 m`); all-speed scalable rain streaks (`forzaVfx.ts`) |
| **Stage 7–8** | `feat/stage7-8-perf-compat-acceptance` | `#35` | Desktop `WebGL 2` clean `medium` fallback (enabling Garage showroom, KitSky HDRI, FXAA, bloom, TSL car paint instead of forcing `potato`), frame-0 time-of-day HDRI sync, full 4-scene acceptance benchmark & CI gate sign-off |

---

## 2. Live Benchmark Telemetry (Headless Chrome `1600×900`, Intel i3-1315U iGPU)

### Before (Stage 1 Baseline) vs. After (Stages 2–7 Complete)

| Scene | Backend / Preset | Frame Time (med / p95) | Est. FPS | Draw Calls | Triangles | Texture VRAM (KTX2) | Page Errors |
|---|---|---:|---:|---:|---:|---|---:|
| **Baseline `garage`** (`vela_gt`) | `webgpu / ultra` @ `0.8` | `18.24 / 26.48 ms` | `54.8` | `495` | `428,178` | showroom scene | `0` |
| **After `garage`** (`vela_gt`) | `webgpu / ultra` @ `0.8` | `18.02 / 27.35 ms` | **`55.5`** | `495` | `428,178` | showroom scene | `0` |
| **Baseline `race_day`** (`nyc`, 13:30 dry) | `webgpu / ultra` @ `0.8` | `27.64 / 44.18 ms` | `36.2` | `162` | `592,625` | `58 MB` (`28/67` KTX2) | `0` |
| **After `race_day`** (`nyc`, 13:30 dry) | `webgpu / ultra` @ `0.8` | `19.98 / 45.19 ms` | **`50.1`** | `242` | `1,140,247` | `65 MB` (`49/90` KTX2) | `0` |
| **After `race_night_wet`** (`nyc`, 22:30 rain) | `webgpu / ultra` @ `0.8` | `26.47 / 33.16 ms` | **`37.8`** | `242` | `1,138,831` | `65 MB` (`49/90` KTX2) | `0` |
| **After `race_night_wet` (MRT+GTAO+TRAA)** | `webgpu / max` @ `0.75` | `26.23 / 51.06 ms` | **`38.1`** | `174` | `903,954` | `65 MB` (`49/90` KTX2) | `0` |
| **After `replay`** (`crete`, 18:12 golden hour) | `webgpu / ultra` @ `0.8` | `22.79 / 35.98 ms` | **`43.9`** | `407` | `524,446` | `75 MB` (`35/83` KTX2) | `0` |
| **After `garage` (WebGL 2 Fallback)** | `webgl2 / medium` @ `0.65` | CPU SwiftShader* | functional | `465` | `369,201` | Garage showroom active | `0` |

*\*Note: Headless `--use-angle=swiftshader-webgl` emulates WebGL 2 on CPU; verified zero shader/runtime errors and full Garage showroom + TSL paint + KitSky rendering on WebGL 2.*

---

## 3. Verification of All 8 Acceptance Criteria

| # | Acceptance Criterion | Verification Result |
|---|---|---|
| **1** | **Zero Physics / Hierarchy Regressions** | **PASS.** Zero edits to `core/`, `web/src/physics/`, vehicle handling, suspension, wheel pivot naming (`wheel_FL/FR/RL/RR`, `caliper_*`), or door/hood/trunk pivots (`carDoors.ts`). |
| **2** | **Extended Existing Modules In-Place (No Competing Renderer)** | **PASS.** All 9 modules upgraded in-place (`carPaintWgsl.ts`, `carProbe.ts`, `kitHdri.ts`, `roadReflections.ts`/`depthFx.ts`, `gtaoTraa.ts`/`post.ts`, `kitMaterials.ts`, `groundMaterials.ts`, `facade.ts`, `trees.ts`). |
| **3** | **Zero Missing Textures / Broken Asset Paths** | **PASS.** `node scripts/audit-assets.mjs --strict` reports `0` errors and `0` missing referenced files across all 60 GLBs, 17 KTX2 PBR sets, 8 HDRIs, and 24 car visual configs. |
| **4** | **100% Verified Licenses, `CREDITS.md` & Asset Ledgers** | **PASS.** `node tools/assets/check_licences.mjs` passes (`ledgers: 25 kit, 24 cars; per-file budget 50 MB`), with SHA-256 hashes and live-fetched evidence archived in `assets_source/masters/kit/*/evidence/` and `CREDITS.md` auto-synchronized. Zero OEM logos added; zero code ported from `san_verde`. |
| **5** | **Strict Format & Meshopt/KTX2 Discipline** | **PASS.** `No-Meshopt GLBs: 11 → 0`; total GLB footprint shrunk (`69.82 MB → 67.81 MB`) even after adding 4 new KTX2+Meshopt flagship `_lod1.glb` models; all 5 new ambientCG PBR sets shipped as block-compressed KTX2 (`49/90` active scene textures block-compressed, `65–75 MB` VRAM well under `96 MB` Ultra budget). |
| **6** | **WebGPU Primary + Clean WebGL 2 Fallback** | **PASS.** Removed `wgslFn` WebGPU lock-in from `carPaintWgsl.ts` (100% portable TSL), removed blanket desktop `noWebGPU → potato` downgrade, and verified both `webgpu` (`max` MRT+GTAO+TRAA, `ultra`) and `webgl2` (`medium`) boot with `0 pageErrors`. |
| **7** | **Quality Profiles & Adaptive Scalability** | **PASS.** Preserves `max` / `ultra` / `high` / `medium` / `low` / `potato` tiers, desktop `PRESET_MP` pixel budgets, RCAS upscale, 3-tier foliage LODs, and `PROP_DETAIL_LAYER` reflection culling. |
| **8** | **Passing Build & CI Gates** | **PASS.** `cd web && npm run build` (`tsc --noEmit && vite build`), `node tools/assets/check_licences.mjs`, and `node scripts/audit-assets.mjs --strict` all exit `0`. |
