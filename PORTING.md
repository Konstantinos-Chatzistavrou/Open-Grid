# PORTING.md: what is engine-specific, per client

Open Grid is one game with several clients (`docs/platforms.md`). The rules, the car and track data and the
vehicle physics live in `core/` and `data/`; each client only supplies rendering, input, audio output and
the body solver. This file lists what a new client has to provide. The two clients that exist are the web
build (`web/`) and the Unreal Engine 5.8 build (`ue5/`, `ue5_plugin/`). For what is and is not ready on the
Unreal side, read `docs/ue5_readiness.md`.

## Portable as-is (no engine dependency)
- `core/`: vehicle physics, tyres, drivetrain, assists, lap timing, race rules, AI, damage rules, race control,
  anti-cheat authority. C++20, SI units, Z-up right-handed. Builds with CMake and has no engine dependency;
  `rs_tests` and `rs_conformance` run headless.
- `core/include/rs/setup.hpp` (garage tuning, spec sheet, rival roster, race events). Tests in
  `core/tests/test_setup.cpp`.
- `data/`: car and track JSON with schemas, `data/rivals.json`, `data/radio.json` (5 CC0 stations / 15 tracks), `data/environment_presets.json` (Golden Line sky/fog/ridge curves).
- `conformance/`: language-independent expected outputs for the core (`node conformance/run.mjs`).
- `cloud/` and `server/`: Cloudflare Workers + D1 backend and the optional self-hosted room server. Wire
  formats are in `docs/protocol_party.md` and `cloud/README.md`.
- `assets_source/`: Blender files and full-resolution textures. `docs/`: the physics maths.

## What a client must provide
The boundary is `rs_core`: the client gives it wheel rays and controls, the core returns force and torque
at the centre of gravity (gravity excluded). The client integrates the chassis and answers ray casts.

| Area | Web (`web/`) | Unreal 5.8 (`ue5/`, `ue5_plugin/`) |
|---|---|---|
| Body solver / chassis integration | Rapier, `web/src/physics/world.ts`, fixed 1/400 s step | Chaos async physics at 400 Hz (`AsyncFixedTimeStepSize=0.0025`), `UOpenGridVehicleComponent` |
| Core binding | WebAssembly `rs_core.wasm` via `web/wasm/bridge.cpp` | Plugin compiles the core as one unit (`RsCoreUnity.cpp`); `rs::ue5::AsyncVehicleBridge` |
| Axis conversion | `core = (x, -z, y)` in the web bridge | `core/include/rs/ue5_bridge.hpp` (ISO 8855 RH metres to UE LH centimetres), tested in `core/tests/test_ue5_bridge.cpp` |
| Wheel ray casts, surface lookup | Rapier ray casts, surface index per collider | Chaos line traces, physical material / tag per surface |
| Car assembly from data | `web/src/scene/car.ts` and the GLB car files | `AOpenGridCarPawn` reads the same visual JSON; models via `tools/ue5/export_cars_for_ue.mjs` |
| Engine sound | Recorded stems or the `engine_audio.cpp` synth in WASM | `RsAudioUnity.cpp` (same synth) via `UOpenGridEngineSynthComponent`, MetaSound components |
| Car radio (CC0) | `web/src/musicRadio.ts` Web Audio synth reading `data/radio.json` | `tools/ue5/export_radio_for_ue.mjs` (`DT_RadioCatalog` + WAV loops) + `UOpenGridRadioComponent` |
| Environment / atmosphere | Golden Line Three.js/TSL reading `data/environment_presets.json` | `UOpenGridWeatherSubsystem::SampleGoldenLineMood` driving UE SkyAtmosphere / Fog / Cloud |
| Garage avatar & additive anims | `web/src/scene/garage/walkAvatar.ts` + `additiveHumanoid.ts` | `AOpenGridGarageAvatar` (`FOpenGridAdditiveAnimState` for UE AnimBlueprint BlendSpace + Additive nodes) |
| Crash damage visuals | `web/src/vehicleDamage.ts` reads the core's damage report | `UOpenGridDamageComponent` reads the same report |
| Online | PeerJS party, Cloudflare race rooms, `server/` rooms | `UOpenGridOnlineSubsystem` (Cloudflare race rooms + `server/rooms.js` party WebSocket cross-play) |
| Scenes, camera, input, UI | three.js (WebGPU, WebGL 2 fallback), DOM/CSS menus | Blueprints and UMG |
| Materials, lighting, post-process | three.js node materials | Re-author from `assets_source/` |
| Cities and tracks | glTF + OSM-derived data in `web/public/assets/` | `tools/ue5/export_city_for_ue.py`, `ue5_import_all.py` |

## Twins to keep in step
Some logic exists twice because the web client cannot call the core everywhere. The core is the reference.
- `web/src/coreDamageSim.ts` mirrors `DamageModel`; `npm run test:damage` in `web/` compares it with the
  WASM core on random and directed crashes and runs in CI.
- AI and police behaviour in `web/src/ai.ts` and the cops code are TypeScript twins of the core's logic and are
  not checked against it. A rule change to the AI should go into the core first.

## Rules that keep this table short
- No physics or game logic in engine scripts. If a client needs a rule, add it to `core/` and test it there.
- The core uses SI units, Z-up right-handed. Conversion happens in exactly one wrapper per client.
- Never treat engine-authored materials or lighting as the source of truth; regenerate from `assets_source/`.
