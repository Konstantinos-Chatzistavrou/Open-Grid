# Open Grid: vehicle physics core

[![CI](https://img.shields.io/github/actions/workflow/status/Konstantinos-Chatzistavrou/Open-Grid/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/Konstantinos-Chatzistavrou/Open-Grid/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/code-Apache--2.0-181c24?style=flat-square)](LICENSE)

An open-source (Apache-2.0) C++20 vehicle physics core with no engine dependencies: Pacejka Magic Formula tyres, suspension kinematics, drivetrain, brakes, aero, damage and MoTeC telemetry at 400 Hz, together with its tests, its validation data and a WebAssembly package.

> [!NOTE]
> **This repository now holds the physics only.** Until December 2026 it also held the Open Grid game: its cars, cities, sounds, website and online service. Those are now developed privately and were removed from this version. Copies you already have keep the licences they came with. The physics here is feature-frozen: bug fixes only.
>
> The browser game stays playable at [open-grid.racing](https://open-grid.racing/).

## What is checked, and against what

Every claim below is a test you can run yourself (see [Build and test](#build-and-test)).

| Verification Pillar | Measured Result (Live on `main`) | Reference & Reproducible Test |
|---|---|---|
| **Tyre Solver & 50-Tyre Flat-Trac Bench** | **`0.00e+00`** rel error vs BSD-3 **MFeval 4.3.1** (393 MF52/61/62 cases); **`0.000%` RMSE** vs **VDSim**; **50/50** tyres pass `1–8 kN` monotonic load sensitivity & `\|Mz\|` peaking before `\|Fy\|` | `validation_oracle_opentire`, `validation_p19_virtual_flat_trac_25cars`, `tire_symmetry` · [validation.md](docs/validation.md) |
| **Sim-to-Sim vs Project Chrono 10** | Transient waveform shape **`r = 0.85–0.997`** across ISO 7401, FMVSS 126 & ISO 3888-2 (`ay RMS = 0.04–0.28 g`, `yaw RMS = 0.02–0.31 rad/s`, Audi/Patrol/HMMWV); steady-state body roll with player physics ON: **92%** of Chrono on Audi (**73%** Patrol, **46%** HMMWV — utility chassis still under-roll) | `validation_layer2_chrono_transients_waveform`, `layer2_chrono_iso4138_player_physics` |
| **3 Real Production Cars (RWD / FWD / Roadster)** | **Corvette C7 Z51 class**: `3.90 s` 0–60, `31.2 m` 60–0, `1.032 g` skidpad · **VW Golf GTI Mk7**: `5.75 s`, `33.2 m`, `0.962 g` · **Mazda MX-5 ND2** (square `205/45 R17`, player stack ON): `5.93 s`, `34.6 m`, `0.943 g` | `reference`, `reference_fwd`, `validation_p18_mx5_nd_benchmark` |
| **Real Telemetry, High-Slip Drift & Rough Roads** | **Stanford 1963 Corvette GS** PBIR replay (**`\|r_yaw\|=0.996`**, **`\|r_ay\|=0.975`**), **VeMo** 250 km/h GT3 aero scaling (`1.51→2.13 g`, `2.54 g` brake), MIT **`comma2k19`** 3-ch replay (`yaw 0.0033 rad/s`), **Traqmate** Portland G-G, **NHTSA Fishhook** (`0.000 s` lift), **MARTY `29.4°→26.6°` S-drift**, **ISO 8608 Class A→D** (`-12.9%` grip) | `validation_p9_*`, `validation_p19_*`, `validation_p20_stanford_vemo_highspeed_delta` |
| **Aero CFD, Wind Tunnel, EPA & DOE Dyno** | **484 DrivAerML** RANS-LES CFD runs + **24 Loughborough** wind-tunnel runs (`Vela Cd_eq 0.296`, `GT3 6,472 N DF`); **10 US DOE NREL/Argonne D3** powertrains (`28.3%` I4 / `22.4%` V8 cruise BTE); **25 shipped cars** checked at 65 mph against fuel bands from 27,077 SHA-256-verified US EPA records | `validation_p17_all_cars_epa_fuel_and_sources`, `validation_p20_drivaerml_loughborough_aero`, `validation_p20_nrel_argonne_dyno_powertrains` |
| **400 Hz Speed & Determinism** | **`0.16 ms`/tick** (8 cars) / **`0.49 ms`/tick** (24 cars), **0** hot-loop heap allocations, bit-exact 1T vs 4T & Native ↔ WASM parity, `0.00005 m` creep on 10° hill-hold | `validation_p7_islands_and_scaling`, `validation_p7_wasm_parity_and_perf`, `validation_zero_alloc` |
| **Published Plots & Provenance** | **26/26** automated source & licence audits (`verify_all_sources.py`); all validation-only benchmarks used for validation only | [Milliken Diagrams](docs/validation/mmm/) · [MoTeC 200 Hz Audit](docs/validation/motec_audit/motec_audit_report.md) · [Sources Audit](docs/reference_sources_audit.md) |
| **Honest Remaining Gaps** | Subjective direct-drive wheel FFB feel sign-off (**[Issue #4](https://github.com/Konstantinos-Chatzistavrou/Open-Grid/issues/4)**) and a real-car track-log 3-way run vs GT7 & Assetto Corsa (MX-5 ND2 config ready) | [docs/testing_program.md](docs/testing_program.md) · [docs/physics-data-gaps.md](docs/physics-data-gaps.md) |

## Build and test

```bash
git clone --filter=blob:none https://github.com/Konstantinos-Chatzistavrou/Open-Grid.git     # skips the large files of older versions
cd Open-Grid
cmake -S core -B core/build -DCMAKE_BUILD_TYPE=Release
cmake --build core/build -j
ctest --test-dir core/build --output-on-failure --parallel "$(nproc)"
```

Needs CMake 3.16+, a C++20 compiler (GCC 13+, Clang 16+ or MSVC 2022+), and Node 20+ and Python 3 for the data checks.

```bash
RS_ALL_CARS=1 ctest --test-dir core/build --output-on-failure      # every car on every real circuit
RS_GAME_MODELS=1 ctest --test-dir core/build --output-on-failure   # with all optional models on
bash core/wasm/build.sh                                            # rebuild the WebAssembly (needs Emscripten in ~/emsdk)
```

## Use it in JavaScript

[`packages/vehicle-physics/`](packages/vehicle-physics/README.md) is the same core compiled to WebAssembly, with a small wrapper, a headless test harness and a [bot API](docs/bots.md).

## Validation snapshot

- **Three published production-car benchmarks** (tightened bands, checked every push):
  - **Vela GT vs Corvette C7 Z51**: `0–60` **3.90 s** (`3.8–3.9`), `60–0` **31.2 m** (`31.1–32.6`), skidpad **1.032 g** (`1.03–1.11`), top speed **291 km/h** (`~290`).
  - **Mistra 200T vs VW Golf GTI Mk7 PP (FWD)**: `0–60` **5.75 s** (`5.6–6.1`), `60–0` **33.2 m** (`32.9–34.1`), skidpad **0.962 g** (`0.92–0.96`).
  - **Mazda MX-5 ND2 (player physics ON)**: `0–60` **5.89 s** (`5.7–6.0`), `60–0` **33.1 m** (`32.3–33.5`), skidpad **0.935 g** (`0.93–0.94`), 65 mph cruise **42.4 MPG**.
- **Project Chrono 10 Layer 2 parity**: **9/9** transient 25 Hz waveforms (`ISO 7401`, `FMVSS 126`, `ISO 3888-2`) correlate at **`r = 0.847–0.997`** across Audi, HMMWV, and Patrol; Audi body roll closes to **92%** of Chrono with player physics ON.
- **27,077-car US EPA catalog (MY 2000–2027)** + **22/22** source/licence checks (`validation_p17_verify_all_sources`).
- **Tornado GT3 calibration**: quasi-steady lap within `+4.3%` (Spa) and `+1.1%` (Brands Hatch GP) of real GT3 qualifying references; **125/125** full-fleet AI laps stay on track (`RS_ALL_CARS=1`).
- Full tables, plots, citations, and explicit unvalidated gaps: **[docs/validation.md](docs/validation.md)**, **[docs/reference_sources_audit.md](docs/reference_sources_audit.md)**, **[docs/validation/mmm/](docs/validation/mmm/)**, and **[docs/validation/motec_audit/](docs/validation/motec_audit/motec_audit_report.md)**.

## What is here

| Path | What it is |
|---|---|
| `core/` | The physics, race rules, driver AI and telemetry in C++20, with their tests |
| `core/wasm/` | WebAssembly bridge, build script and a prebuilt copy |
| `packages/vehicle-physics/` | JavaScript package and bot API |
| `conformance/` | File-based tyre and vehicle tests that other simulations can run |
| `registry/` | Tyre files with their source and licence |
| `data/` | Car parameters, tyres, circuits and reference data |
| `tools/` | Importers, checkers and validation scripts |
| `docs/` | [Physics](docs/physics.md), [validation](docs/validation.md), [sources](docs/reference_sources_audit.md), [how to verify it](docs/verify.md) |

## Licence

- **Code**: Apache-2.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)).
- **Car and circuit data, and most documents**: CC BY-NC 4.0. The conformance suite and tyre-validation material: CC BY 4.0.
- **Third-party data** keeps its own licence: [CREDITS.md](CREDITS.md).
- **The name and logo are not licensed**: [TRADEMARKS.md](TRADEMARKS.md).

Which file has which licence: [LICENSING.md](LICENSING.md).
