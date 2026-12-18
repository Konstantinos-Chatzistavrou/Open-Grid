# Unreal Engine 5.8 readiness

Status as of 2026-12-05. Short version: the physics core and its data are ready to be hosted by Unreal; the Unreal C++
(`ue5_plugin/`, `ue5/`) has been written but never compiled, so nothing on the Unreal side is proven yet.

## What is verified

| Claim | Evidence |
|---|---|
| The core builds without any engine | `rs_core` + 152 CTests on GCC and MSVC every push, WASM build for the web, `rs_conformance` adapter |
| The two plugin single units compile | `RsCoreUnity.cpp` (26 sources) and `RsAudioUnity.cpp` (73 sources) build with g++ and clang++ 18 in CI, and with MSVC on the Windows job; the full test suite passes when linked against the unity build |
| The plugin's module split works | `ue5_plugin/ci/modular_smoke.sh` builds the units as a shared library and drives `rs::EngineAudioSynth` from outside, the way the game module does (`RS_AUDIO_API` export) |
| The unity file lists match CMake | `ue5_plugin/ci/check_unity_lists.mjs`, run in CI |
| Axis and unit conversion | `core/include/rs/ue5_bridge.hpp`, `core/tests/test_ue5_bridge.cpp` |
| No manual build step before Unreal | The plugin compiles the core and the engine sound itself (`OpenGridPhysics.Build.cs`); there is no prebuilt library to produce |

## What is not verified

Nothing below has been compiled against Unreal headers or run in the editor.

- The plugin module: `UOpenGridVehicleComponent`, `UOpenGridAudioComponent`, the weather subsystem, `OpenGridPhysics.Build.cs`.
- The game module `ue5/Source/OpenGrid`: car pawn, damage, customisation, radio (`UOpenGridRadioComponent`), walkable garage avatar (`AOpenGridGarageAvatar`), race and online/party components, `OpenGrid.uproject`, config.
- The editor importers in `tools/ue5/` (they need the editor) and the generated DataTables.

Edited on 2026-12-05 and still compile-unverified in Unreal: the audio section of `OpenGridPhysics.Build.cs`
(`RS_AUDIO_API=OPENGRIDPHYSICS_API`, `ws2_32.lib` on Win64) and the two lines in `UOpenGridVehicleComponent::BeginPlay` that
zero linear and angular damping. Expect compile errors on the first build; this code has never met Unreal Build Tool.

## Gaps, in the order they are likely to hurt

1. **Who integrates the chassis is not validated in Unreal.** The core returns force and torque; the host engine's body
   solver integrates them. Four integrators exist (core `RigidBody`, the JS test harness, Rapier on the web, Chaos in
   Unreal). Measured on a 19 s open-loop drive (402 m, 127 km/h): Rapier ends 0.14 m from the core's reference
   integrator, an Euler integrator 0.38 m, float32 alone 0.001 m, and a 1 µm perturbation stays 1 µm
   (`npm run measure:drift` in `web/`). Chaos has not been measured. The same script is the template for a Chaos test.
   `AOpenGridCarPawn` already zeroes linear and angular damping; `UOpenGridVehicleComponent` now does the same,
   because Chaos applies a small damping by default and the core already models drag itself. Damping is one known way the two
   engines could differ; the rest is unmeasured.
2. **TypeScript twins of core logic.** Crash damage is mirrored in `web/src/coreDamageSim.ts` and pinned to the WASM core by
   `npm run test:damage` (CI). Realistic police rules (rare 1–3 speedcams, 20 s dispatch delay, behind-only arrival, visual-lock + LKP searching, guessed off-line roadblocks, and corner overcook crashes) are now implemented in `core/include/rs/cops.hpp` and unit-tested in `core/tests/test_cops.cpp`; radio tracks (`data/radio.json` + `tools/ue5/export_radio_for_ue.mjs`) and Golden Line atmosphere curves (`data/environment_presets.json` + `UOpenGridWeatherSubsystem::SampleGoldenLineMood`) are shared across Web and Unreal.
3. **Cross-play in Unreal.** `UOpenGridOnlineSubsystem` now speaks both the Cloudflare race-room WebSocket (`/v1/room/:party`) and the `server/rooms.js` free-roam/party WebSocket (`docs/protocol_party.md`, including `welcome`/`hello`, `pose`, `gwalk`, and `radio` with UE cm ↔ Three.js m axis conversion); browser-only PeerJS parties remain web-only.
4. **Replay anti-cheat across clients.** The verifier re-simulates a replay from the origin on flat ground. A replay that
   is not in the `core-400hz` format with a start position is now reported `unverifiable`, not `mismatch`, so an honest run
   from another client or from a real track does not collect a strike (`verdictFor` in `tools/verify_replays.mjs`,
   tested by `tools/test_verify_replays.mjs`). Unreal runs are therefore not checked yet; they are not punished either.
5. **Performance numbers are from a laptop-class CPU, not from Unreal.** On a 2.3 GHz 2-vCPU Xeon, `rs_bench` measures
   2.4 to 2.8 ms of a 16.7 ms frame for 8 cars at 400 Hz (6.67 ticks per frame), and 3.6 to 3.7 ms with all 15 subsystems on.
   Chaos overhead is additional and unmeasured.

## First compile without Windows or a GPU

The first compile only needs the compiler, not a GPU. Unreal Build Tool builds on Linux, and a CPU-only Linux machine can
find the compile errors before any paid GPU hours are used. I have not tried this and have not priced a machine.

1. Get a Linux build of UE 5.8 from Epic and check its disk and RAM requirements first; both are large.
2. From the engine, run the standard UBT command for the editor target:
   `Engine/Build/BatchFiles/Linux/Build.sh OpenGridEditor Linux Development -Project=<repo>/ue5/OpenGrid.uproject`.
3. Fix the errors that come back and commit the fixes. Opening the editor, importing assets and driving the car still need a
   GPU machine; the order of work for that is in `docs/ue5_first_session.md`.

The Windows-only parts are small (`ws2_32.lib`, the dllexport branch of `RS_AUDIO_API`); the MSVC job in CI covers the core side of them.

## Rapier or Chaos?

They are not alternatives to choose between. Each is the body solver of the engine that hosts the core: Rapier on the
web, Chaos in Unreal. What matters is that both do the same thing with the core's force and torque, and that the core
stays the reference. Cross-validate each against the core's own integrator, as `rapier_drift.mjs` does for Rapier.
