# Handling validation

How we check that Open Grid's cars behave like real cars, what passes today, and what still requires real-world
direct-drive wheel driving. Every number below is produced by a test that runs on every push (`ctest` in CI); if a
change to the physics moves a car out of its range, the build fails.

Last run: 2026-12-22, core at `main` (PR-P20 real-world external benchmarks — 219 CTests, 26/26 source audits).

## 1. Against a real car (tightened to published OEM & magazine ranges)

The Vela GT is a made-up front-engine rear-drive coupe built to the same recipe as a **Chevrolet Corvette C7 Stingray
Z51** (2014): 341 kW vs 343 kW, 1450 kg vs ~1496 kg, the same tyre sizes at the front. We drive it through the tests
the car magazines use and compare directly against their published figures.

| test | Corvette C7 Z51 (published) | Vela GT (Open Grid) | pass range | result |
|---|---|---|---|---|
| 0-60 mph, 1 ft rollout | 3.8 s (GM), 3.9 s (MotorTrend) | **3.90 s** (3.896 s) | 3.75-3.96 s | pass |
| 60-0 mph, full brake, ABS | 31.1-31.7 m (C&D/R&T/MT), 32.6 m (GM) | **31.2 m** (31.24 m) | 31.0-32.8 m | pass |
| skidpad, 300 ft circle | 1.03 g (GM), 1.11 g (MotorTrend) | **1.032 g** | 1.03-1.11 g | pass |
| top speed | ~290 km/h | **291 km/h** (290.6 km/h) | 285-296 km/h | pass |
| highway cruise fuel (65 mph) | 29 MPG EPA HWFET / ~33-35 MPG steady 65 mph | **6.70 L/100 km (35.1 MPG)** | 5.0-11.5 L/100 km | pass |

Sources for the real car: [Motor Authority](https://www.motorauthority.com/news/1084923_2014-chevy-corvette-stingray-z51-0-60-in-3-8-seconds),
[Carscoops](https://carscoops.com/?p=141544), [GTspirit](https://gtspirit.com/?p=72172),
[AutoGuide track test](https://www.autoguide.com/manufacturer/chevrolet/2014-chevrolet-corvette-stingray-z51-track-test-3943.html),
[fueleconomy.gov 2014 Corvette](https://www.fueleconomy.gov/).

### Second reference car: front-drive hot hatch

To test whether the physics core generalises beyond one RWD coupe without retuning `core/`, the **Mistra 200T**
(`data/cars/mistra_200t.json`, `core/tests/test_reference_fwd.cpp`) is built to the published recipe of a
**2015–2017 Volkswagen Golf GTI Mk7 Performance Pack (6-speed manual)**: transverse 2.0L turbo I4 (169 kW / 350 Nm
flat 1,500–4,500 rpm), 1,385 kg, 61/39 front-heavy weight distribution, FWD with helical/VAQ front LSD, MacPherson
strut front suspension, and square 225/40 R18 summer tyres.

| test | VW Golf GTI Mk7 PP (published) | Mistra 200T (Open Grid) | pass range | result |
|---|---|---|---|---|
| 0-60 mph, 1 ft rollout | 5.6-5.9 s (C&D), 5.9 s (Edmunds), 5.8-6.1 s (MT) | **5.75 s** | 5.55-6.15 s | pass |
| 0-100 km/h, 1 ft rollout | 6.4 s (VW factory), ~6.1-6.5 s (magazines) | **6.04 s** | 5.95-6.55 s | pass |
| 60-0 mph, full brake, ABS | 32.9 m / 108 ft (Edmunds), 34.1 m / 112 ft (MT) | **33.17 m** | 32.7-34.2 m | pass |
| skidpad, 300 ft circle | 0.92-0.96 g (C&D), 0.94 g (Edmunds, MT) | **0.962 g** | 0.92-0.97 g | pass |
| top speed | ~250 km/h (155 mph) | **248 km/h** (247.5 km/h) | 244-255 km/h | pass |
| steady-state balance @ 0.74 g | positive FWD understeer | **K_us = +2.72 deg/g** (α_f 3.07° > α_r 2.12°) | K_us > 0.5, α_f > α_r | pass |
| highway cruise fuel (65 mph) | 33-34 MPG EPA HWFET / ~36-38 MPG steady 65 mph | **6.38 L/100 km (36.9 MPG)** | 4.5-10.5 L/100 km | pass |

Sources for the real car: [VW US Press Release](https://media.vw.com/releases/346),
[2015 VW Golf GTI Brochure](https://www.auto-brochures.com/makes/Volkswagen/Golf/VW_US%20Golf_GTI_2015.pdf),
[Edmunds Long-Term Track Test](https://www.edmunds.com/volkswagen/golf-gti/2015/long-term-road-test/),
[UltimateSpecs 230 PS PP](https://www.ultimatespecs.com/car-specs/Volkswagen/65179/Volkswagen-Golf-7-GTI-Performance-20-TSI-230HP-.html),
[ZePerfs](https://zeperfs.com/en/fiche4572-vw-golf-vii-gti-performance.htm).

### Third reference benchmark: 2019–2024 Mazda MX-5 ND2 (2.0L 181 hp 6MT, square `205/45 R17`, full player physics ON)

To prepare a direct head-to-head 3-way benchmark against **Gran Turismo 7**, **Assetto Corsa**, and a real
instrumented track log on a car shared by all three sims, `data/reference/mx5_nd_benchmark.json`
(`validation_p18_mx5_nd_benchmark`) models the 2019–2024 **Mazda MX-5 Miata ND2 Club 6MT** strictly from published
Mazda OEM specs + US EPA MY 2019–2024 Test Car List road-load/gearing (`1,062 kg`, `135 kW / 205 Nm`, exact 6MT
ratios `5.087..1.000`, `2.866` final drive, `CdA = 0.638 m²`, **square `205/45 R17` front & rear tyres**,
`width = 0.205 m`, `AR = 0.45`, `r = 0.308 m`), tested with the **full player physics stack ON**:

| test | Mazda MX-5 ND2 (published) | Open Grid (square `205/45 R17`, player physics ON) | result |
|---|---|---|---|
| 0–60 mph, 1 ft rollout | 5.7–6.0 s (C&D / MT / Edmunds) | **5.93 s** | pass |
| 60–0 mph, full brake, ABS | 32.3 m (MT), 33.5 m (Edmunds), 34.1 m (C&D) | **34.59 m** | pass |
| skidpad, 300 ft circle | 0.93 g (MT), 0.94 g (C&D) | **0.943 g** | pass |
| body roll gradient @ 0.5 g | playful soft street roadster | **2.82 deg/g** | pass |
| ISO 7401 step-steer (80 km/h) | quick roadster turn-in | **t90 = 0.203 s** (1.21× overshoot) | pass |
| 65 mph highway cruise | EPA 48.6 MPG unadj / 34 label | **5.60 L/100 km (42.0 MPG)** | pass |

**Method** (`core/tests/test_reference.cpp`): flat dry asphalt, 15 °C, sea level, a scripted driver. 0-60 mph is
timed the US-magazine way, from 1 ft of rollout, with a manual gearbox and a human-speed shift (0.35 s) and a launch
that feeds the clutch against tyre slip. 60-0 mph is a full brake pedal with ABS from a settled car. The skidpad is
steady-state cornering on a 300 ft (91.4 m) diameter circle, raising speed until the car can no longer hold the line.
Top speed is the terminal speed in top gear.

## 2. Cars against each other

Different cars on the same physics must keep their real-world character. The order is asserted, not just printed
(`core/tests/test_characters.cpp`):

| car | 0-100 km/h | 0-200 km/h | 60-0 mph | skidpad | fast corner (R 200 m) | top speed | step steer (90 % yaw) |
|---|---|---|---|---|---|---|---|
| Vela GT (road GT) | 4.05 s | 12.82 s | 31.2 m | 1.032 g | 1.029 g | 291 km/h | 0.129 s |
| Kestrel GT (light, high downforce, semi-slicks) | 4.02 s | 12.25 s | 27.7 m | 1.179 g | 1.213 g | 273 km/h | 0.121 s |
| Harrier GT (twin-turbo, long gears) | 3.70 s | 10.53 s | 28.4 m | 1.042 g | 1.041 g | 305 km/h | 0.125 s |

Asserted: the Harrier is quickest to 200 km/h and fastest flat out; the Kestrel stops shortest, has the most grip,
turns in quickest, gains grip with speed (aero) and has the lowest top speed (wing drag).

## 3. Four-Layer Independent Verification & Benchmarks

### Layer 1 — Tyre & Component Oracles
- **Magic Formula vs VDSim (Apache-2.0)** (`tools/tyre/crosscheck_vdsim.py`, `docs/tyre_crosscheck_vdsim.csv`):
  Symmetrized `Fx`, `Fy`, and `Mz` match compiled VDSim to **0.000% RMSE** at 0° camber (and ≤ 0.004% at -2° camber).
  `core/tests/test_tire_config.cpp` (`tire_symmetry`) asserts **0.0000 N / 0.0000 N·m** L/R symmetry across all 25 cars.
- **OpenTIRE (MIT) & MFeval 4.3.1 (BSD-3)** (`validation_oracle_opentire`):
  OpenTIRE (`OpenTire/OpenTirePython`) is verified **MIT License** (commercial-safe). Open Grid's MF52 / MF61 / MF62
  solver is verified against BSD-3 MFeval 4.3.1 reference outputs across 393 cases (`audi_pac2002`, `example_mf52`,
  `example_mf61`, `example_mf62`) to **0.00e+00** relative error.
- **TUMFTM Open-Car-Dynamics (Apache-2.0)** (`validation_p9_tumftm_mf52_oracle`):
  Cross-checked against TUMFTM's Apache-2.0 double-track MF52 racecar parameters (Indy Autonomous Challenge AV21
  lineage): **1.24 g @ 30 m/s → 1.94 g @ 65 m/s** (`1.57×` aerodynamic v² cornering gain matching theory).
- **All-25-Cars Virtual Flat-Trac Bench (`validation_p19_virtual_flat_trac_25cars`)**:
  Sweeps every single shipped tyre spec (**50 tyres across 25 cars**) across `Fz ∈ [1..8 kN]`, `α ∈ [-20°..+20°]`,
  `κ ∈ [-0.5..+0.5]`, and `γ ∈ [-5°..+5°]`: **50/50** finite, **50/50** monotonic load-sensitivity drop-off
  (`μ(8 kN) < μ(4 kN) < μ(2 kN)`), **50/50** self-aligning torque `|Mz|` peaking strictly before `|Fy|`
  (pneumatic-trail warning before front washout), **50/50** smooth combined-slip ellipse drop-off, and **50/50**
  symmetric nonzero camber thrust.
- **ADAC & EU EPREL (UNECE R117) dry/wet braking & aquaplaning** (`core/tests/test_adac_braking.cpp`, Vela GT ABS):
  - **Dry 100-0 km/h**: premium summer **34.70 m** (ADAC 2025 best: 35.2 m) vs budget **39.86 m** (+5.16 m / 1.149×).
  - **Wet 80-0 km/h (1.0 mm UNECE R117)**: Class A **27.00 m** (MFDD 9.62 m/s²), Class C **31.10 m**, Class E
    **39.54 m** (+12.54 m / 1.464× spread).
  - **Wet vs dry 100-0 km/h**: **42.13 m** (1.214×) new, **52.56 m** (1.515×) at 3 mm, **67.04 m** (1.932×) at 1.6 mm.
  - **7 mm aquaplaning float speed**: **79.7 km/h** new (ADAC 2024: 78.5 km/h; ADAC 2025: 83.7 km/h).
- **Jolt Physics (MIT) & NVIDIA PhysX (`PxVehicle`) Architecture Cross-Check**:
  Both Jolt (`VehicleConstraint`, MIT) and PhysX (`PxVehicle`, BSD-3) apply suspension spring/damper + simplified
  slip-curve tyre forces to a rigid chassis body. Open Grid already exceeds both on tyre fidelity (unified modal
  flexible ring + 64-bin tread buffer + 4×4 brush patch + 5-node WLF/Stribeck thermals), 3D wishbone kinematics,
  elastokinematics, heave springs, and Besselink low-speed regularization. PhysX's key low-speed practical safeguard
  (sticky-tire zero-speed hill-hold without velocity chatter) is explicitly verified in
  `validation_p16_layer2_chrono_transients_and_r2` via Open Grid's implicit-Euler wheel-spin Jacobian on a **10°
  incline**: **0.00005 m** creep over 3 s and **0.00059 m/s** peak jitter.

### Layer 2 — Whole-Vehicle Side-by-Side vs Project Chrono 10 (BSD-3)
- **ISO 4138 Constant-Radius Circle (`layer2_chrono_iso4138` rigid default + `layer2_chrono_iso4138_player_physics` full player stack ON, R = 100 m, shared `.tir` & chassis files)**:

  | car | K_us rigid / **player ON** / Chrono | roll gradient rigid / **player ON** / Chrono | β at 0.5 g rigid / **player ON** / Chrono | limit a_y rigid / **player ON** / Chrono |
  |---|---|---|---|---|
  | Audi | 0.64 / **0.91** / 0.57 deg/g | 1.57 (60%) / **2.41 (92%)** / 2.63 deg/g | -1.37 / **-1.67** / -1.93° | 0.767 / **0.754 (91%)** / 0.831 g |
  | HMMWV | 4.36 / **4.27** / 5.53 deg/g | 1.15 (41%) / **1.27 (46%)** / 2.79 deg/g | -3.63 / **-3.62** / -4.20° | 0.544 / **0.544 (79%)** / 0.692 g |
  | Nissan Patrol | 0.62 / **0.80** / 0.18 deg/g | 0.49 (49%) / **0.74 (73%)** / 1.01 deg/g | -0.60 / **-0.63** / -0.67° | 0.854 / **0.844 (92%)** / 0.922 g |

  `layer2_chrono_iso4138_player_physics` runs in CI with the exact player feature stack (`enable_game_models()`,
  matching `core/wasm/bridge.cpp` and `UOpenGridVehicleComponent::ApplyFeatureFlags()`): `series_tire_compliance_enabled`
  closes body roll from **60% → 92%** (Audi), **49% → 73%** (Patrol), and **41% → 46%** (HMMWV), and moves sideslip
  `β@0.5g` closer to Chrono on both Audi and Patrol. The `+0.18–0.27 deg/g` rise in `K_us` is physical roll-camber
  understeer from the larger body roll angle. FED-Alpha is additionally verified in `validation_oracle_chrono`.
- **Multi-Manoeuvre Project Chrono 10 Waveform-for-Waveform Transients (`validation_layer2_chrono_transients_waveform`, `data/reference/chrono-layer2/transients.json`)**:
  Replays the **exact 25 Hz open-loop steering waveforms captured offline in PyChrono 10.0.0** (`tools/physics/chrono_layer2/transients.py`, BSD-3) on the exact same Chrono chassis & Pac02 `.tir` files (`series_tire_compliance_enabled = true`, passive/ESC-OFF):

  | Vehicle | Manoeuvre | `r_yaw` | `yaw RMS` | `r_ay` | `ay RMS` | `r_roll` | Peak Yaw (Core / Chrono) | Peak Roll (Core / Chrono) |
  |---|---|---:|---:|---:|---:|---:|---:|---:|
  | **Chrono Audi** | ISO 7401 Step-Steer (80 km/h) | **0.949** | 0.041 rad/s | **0.990** | 0.043 g | **0.987** | 0.429 / 0.545 rad/s | 1.97° / 2.29° |
  | **Chrono Audi** | FMVSS 126 Sine-with-Dwell (80 km/h) | **0.878** | 0.313 rad/s | **0.995** | 0.088 g | **0.997** | 1.129 / 0.881 rad/s | 2.09° / 2.45° |
  | **Chrono Audi** | ISO 3888-2 Double Lane Change (68 km/h) | **0.927** | 0.239 rad/s | **0.992** | 0.097 g | **0.982** | **1.476 / 1.524 rad/s** | 2.14° / 2.50° |
  | **Chrono HMMWV** | ISO 7401 Step-Steer (80 km/h) | **0.991** | 0.021 rad/s | **0.857** | 0.119 g | **0.995** | **0.362 / 0.350 rad/s** | 0.86° / 1.78° |
  | **Chrono HMMWV** | FMVSS 126 Sine-with-Dwell (80 km/h) | **0.847** | 0.234 rad/s | **0.857** | 0.283 g | **0.847** | **0.596 / 0.555 rad/s** | 0.94° / 2.03° |
  | **Chrono HMMWV** | ISO 3888-2 Double Lane Change (68 km/h) | **0.982** | 0.201 rad/s | **0.953** | 0.194 g | **0.947** | **1.413 / 1.430 rad/s** | 0.96° / 2.74° |
  | **Chrono Patrol** | ISO 7401 Step-Steer (80 km/h) | **0.954** | 0.045 rad/s | **0.990** | 0.083 g | **0.895** | 0.432 / 0.533 rad/s | 0.67° / 1.13° |
  | **Chrono Patrol** | FMVSS 126 Sine-with-Dwell (80 km/h) | **0.921** | 0.167 rad/s | **0.922** | 0.276 g | **0.858** | 0.616 / 0.752 rad/s | 0.73° / 1.22° |
  | **Chrono Patrol** | ISO 3888-2 Double Lane Change (68 km/h) | **0.983** | 0.099 rad/s | **0.983** | 0.115 g | **0.882** | 0.648 / 0.781 rad/s | 0.66° / 1.36° |

  All 9 transient waveforms across 3 completely different vehicle classes show strong curve-shape/phase correlation
  (**`r = 0.847–0.997`**), with measured amplitude residuals of **`ay RMS = 0.043–0.283 g`** and
  **`yaw RMS = 0.021–0.313 rad/s`** (note: Pearson `r` measures waveform shape/phase, not amplitude equality; as the
  peak columns show, Audi roll matches closely at `1.97°–2.14°` vs `2.29°–2.50°`, whereas the heavy utility HMMWV and
  Patrol chassis still under-roll Project Chrono by ~35–55% due to simplified rigid suspension bushings vs Chrono's
  full double-wishbone/solid-axle multibody joints).
- **Closed-Loop Chrono Transient Checks (`validation_p16_layer2_chrono_transients_and_r2`)**:
  - **ISO 7401 Step-Steer (80 km/h)**: Chrono Audi `t90 = 0.142 s` (overshoot `1.21×`), Patrol `0.230 s` (`1.10×`),
    HMMWV `0.375 s` (`1.20×`) — sedan responds strictly quicker than heavy utility chassis.
  - **ISO 3888-2 Double Lane Change (68 km/h)**: Chrono Audi tracks corridor cleanly (`entry_err = 0.02 m`,
    `offset_err = 0.70 m`, `exit_err = 0.41 m`, zero rollover).
  - **FMVSS 126 Sine-with-Dwell (0.7 Hz + 500 ms dwell, ESC ON)**: Audi, Patrol, and HMMWV all settle to **0.00%–0.01%**
    residual yaw rate post-dwell.

### Layer 3 — Standardized Open-Loop & Regulatory Manoeuvres
- **ISO 4138 Linearity (`validation_p16_layer2_chrono_transients_and_r2`)**: Vela GT linear steer fit **`R² = 0.9976`**
  and body roll fit **`R² = 1.0000`** (both ≥ `0.98`).
- **ISO 3888-2 Moose Test + NHTSA FMVSS 126 + FMVSS 135 (`validation_iso3888_and_fmvss`, registered in CTest)**:
  - **ISO 3888-2**: Vela GT clears **72 km/h** (Teknikens Värld) and **77 km/h** (km77 sports benchmark); Mistra 200T
    clears **72 km/h** inside cone corridors with peak sideslip `< 12°`.
  - **FMVSS 126 Sine-with-Dwell**: ESC ON settles to **0.0%** at 1.0 s & 1.75 s with **3.92 m** lateral displacement
    at 1.07 s (NHTSA minimum 1.83 m).
- **NHTSA Public-Domain NCAP Fishhook (80.5 km/h) & VRTC 0.85 g J-Turn (`validation_p9_nhtsa_fishhook_jturn`)**:
  Zero simultaneous two-wheel lift (`0.000 s` — 5-star rollover pass) and clean 0.85–0.96 g J-Turn step-steer yaw rise
  and overshoot within US Gov VRTC bounds.
- **Milliken Moment Method (MMM) & Setup-Sensitivity Sweep (`validation_p10_fleet_25_mmm_audit`, `validation_p11_setup_sensitivity_mmm`)**:
  All 25 cars audited across steady-state MMM envelopes (`docs/validation/mmm/`), with differentiated street vs GT3
  slick post-peak slip drop-off and verified monotonic setup deltas (ARB, wing angle, ride height, heave spring, tyre
  pressure).
- **Full 25-Car Fleet & 27,077-Car US EPA Fuel Catalog (MY 2000–2027)** (`validation_p17_all_cars_epa_fuel_and_sources`,
  `validation_p17_verify_all_sources`, [reference_sources_audit.md](reference_sources_audit.md)):
  Ingested and SHA-256-verified **27,077** unique production vehicle configurations across **105 makes** and **28 model
  years** (US Gov Public Domain, 17 U.S.C. §105) in `data/validation/epa_fuel_catalog.json` (FTP city, HWY highway, US06
  high-speed MPG, CO2 stoichiometry, mass, gearing & SAE J2263 road-load). All **25/25** shipped cars pass 65 mph
  highway cruise inside their real EPA power-class envelopes (`<350 kW` avg **35.7 MPG** vs `>460 kW` avg **33.0 MPG**,
  `Tornado GT3` wing drag **25.5 MPG**), and **21/21** external/reference source & license checks run automatically in CTest.
- **Fuel Economy & Endurance Stint Wear (`validation_p16_epa_fuel_and_stint_wear`)**:
  Vela GT **6.70 L/100 km (35.1 MPG)** & Mistra 200T **6.38 L/100 km (36.9 MPG)** at 65 mph highway cruise; FIA GT3
  (`tornado_gt3`) race-pace fuel burn **4.16 L / 7 km Spa lap** (FIA GT3 band 2.5–5.5 L/lap) with **3.19%** progressive
  tread wear over a 30 s hard-cornering stint.
- **Stanford DDL MARTY-Style High-Sideslip Drift & S-Transition (`validation_p19_marty_high_sideslip_drift`)**:
  RWD `Vela GT` (ESC/TC OFF, full player stack ON) executes a sustained **`29.4°`** countersteer left drift for
  **`2.35 s`** (`minSpeed = 19.5 m/s`), transitions smoothly across an S-curve into a **`26.6°`** right drift with
  zero snap spin-out (`max |β| = 29.4°`), recovers cleanly at `24.2 m/s` (`β = 0.00°`, `yaw = 0.000 rad/s`), and
  demonstrates realistic two-layer WLF thermal separation (**rear flash surface `185.6 °C` vs bulk carcass `55.8 °C`**).
- **ISO 8608 Class A vs Class D Rough-Road Cornering Grip Degradation (`validation_p19_iso8608_rough_road_grip_loss`)**:
  2D isotropic 48-harmonic ISO 8608 spatial asphalt with exact front-to-rear wheelbase delay at `93.6 km/h`:
  broken Class D city pavement raises FR contact-patch load RMS by **`5.2×`** (`410 N → 2,147 N`), causing a
  realistic **`12.90%`** loss in sustained lateral cornering grip (`1.134 g → 0.988 g`) through nonlinear tyre load
  sensitivity.
- **DrivAerML (484 Hybrid RANS-LES CFD) & Loughborough Wind Tunnel (24 Balance Runs) (`validation_p20_drivaerml_loughborough_aero`)**:
  Cross-checks Open-Grid road cars (`Vela GT Cd_eq = 0.296`, `Mistra 200T Cd_eq = 0.316`) against 484 DrivAerML CFD
  runs (`Cd = 0.237–0.340`, `dCl/dPitch = +0.0663/deg`) and 24 Loughborough 25%-scale physical wind-tunnel balance
  runs (`Fastback Cd = 0.3111`, `Notchback = 0.3119`, `Estate = 0.3342`), while verifying `Tornado GT3` produces
  **`6,472 N`** of true negative-lift downforce at `60 m/s` with braking rake shifting front axle load `44.1% → 55.5%`.
- **US DOE NREL FASTSim / Argonne D3-Calibrated Dyno Powertrains (`validation_p20_nrel_argonne_dyno_powertrains`)**:
  Validates Open-Grid 65 mph part-load engine brake thermal efficiency (**`28.3%`** on 2.0L turbo I4 `Mistra 200T`,
  **`22.4%`** on 6.2L V8 `Vela GT`) and drag area (`Cd·A = 0.685 m²` vs DOE Golf `0.608 m²`) against 10 US DOE
  NREL/Argonne-calibrated ICE (`42%` peak) & EV (`95%` peak) powertrain models.
- **Zenodo 17232645 (Tan & Foo 2025) Exact ISO 8608 Suspension Profiles (`validation_p21_zenodo17232645_iso8608_suspension`)**:
  Drives `Vela GT` @ `80 km/h` (400 Hz, full player physics ON) directly over Tan & Foo's published 200 m Class B and
  Class D elevation profiles (`CC BY 4.0`): Class D sprung-body transmissibility is **`0.973×`** (matching Tan & Foo's
  `0.945×` within 3%) with `3.3×` higher heave & tyre load RMS than Class B (`53 N → 173 N`).
- **TUM CommonRoad v3.0.2 + TUMFTM TAM + Dixon (1996 App. C) K&C Audit (`validation_p21_commonroad_dixon_kc_audit`)**:
  Verifies street K&C geometry windows (`RC 60/72 mm`, `anti-dive 25%`, ride frequencies `1.92–2.36 Hz` vs CommonRoad
  `1.27–1.80 Hz` and `Tornado GT3 3.26 Hz`) and dynamic 400 Hz SVSA anti-dive pitch reduction (`1.11° → 0.99°`, `-10.8%`).
- **ETH Zurich AMZ 2017 Kistler Correvit SFII Optical Sideslip (`validation_p21_amz_correvit_optical_sideslip`)**:
  Cross-checks `1,457` real 20 Hz optical ground-speed & true sideslip `β` rows (`peak ay = 1.91 g`, `mean |β|(>=1g) = 1.81°`,
  `peak |β| = 19.42°`) against Open-Grid `Tornado GT3` (`β = 0.53° @ 0.8 g → 1.87° @ >= 1.35 g`) with **`0.006 m/s²`**
  RMS kinematic closure on `ay = vx·r + dvy/dt`.

### Layer 4 — Open-Loop Real-Telemetry Replay (Commercial-Safe Datasets)
- **MIT `comma2k19` Real California Highway CAN + IMU Replay** (`validation_p9_comma2k19_highway_replay` &
  `validation_p16_layer2_chrono_transients_and_r2`): Replaying recorded steering & speed at 400 Hz tracks all three
  real sensor channels: **`yaw_rate` RMS = 0.00334 rad/s** (Pearson `r = 0.825`), **`lat_accel` RMS = 0.392 m/s²**,
  and **`speed` RMS = 0.513 m/s**.
- **Apache-2.0 Traqmate Portland International Raceway 20 Hz G-G Envelope** (`validation_p9_traqmate_portland_gg`):
  Validates pure threshold braking, pure cornering, and combined trail-braking friction circle against real track
  racecar data.
- **Stanford Digital Repository Real 1963 Corvette Grand Sport (PBIR) + KAUST VeMo 250 km/h High-Speed Limit (`validation_p20_stanford_vemo_highspeed_delta`)**:
  Replaying real pro-driver track telemetry from Palm Beach International Raceway (`purl.stanford.edu/yf219gg2055`)
  open-loop through `Vela GT` @ 400 Hz (full player physics ON) achieves **`|r_yaw| = 0.996`** and **`|r_ay| = 0.975`**.
  Against KAUST VeMo high-speed racecar envelopes (`250.1 km/h`, `2.36 g` lateral, `2.21 g` braking, validation-only
  data extract), `Tornado GT3` scales aerodynamically from **`1.51 g` @ 90 km/h → `1.84 g` @ 150 km/h → `2.13 g` @ 215 km/h**
  with **`2.54 g`** aero-assisted threshold braking at `220 km/h`.
- **Native ↔ WebAssembly Parity & MoTeC i2 Pro Export** (`validation_p7_wasm_parity_and_perf`,
  `tools/validation/audit_motec_traces.py`): Bit-exact Native ↔ `rs_core.wasm` stepping and 112-channel MoTeC `.ld`
  telemetry export (`docs/validation/motec_audit/`).

## 4. What still needs human wheel testing

- **Subjective Feel on Direct-Drive Hardware**: steering weight, pneumatic-trail drop-off right before front washout,
  kerb-impact ringing on a real DD wheel, and slide catchability at the limit. Numbers confirm the physics are
  consistent, bounded, and matched to independent simulators (Project Chrono 10 across ISO 4138, ISO 7401, ISO 3888-2,
  and FMVSS 126) and real telemetry (`comma2k19`, Traqmate, NHTSA, EPA); real drivers on direct-drive wheels in UE 5.8
  provide the final sign-off. See the [testing program](testing_program.md).

## Reproduce it

```sh
cmake -S core -B core/build -DCMAKE_BUILD_TYPE=Release && cmake --build core/build -j
core/build/rs_tests reference                   # section 1 (RWD Corvette C7 Z51-class Vela GT)
core/build/rs_tests reference_fwd               # section 1 (FWD Golf GTI Mk7-class Mistra 200T)
core/build/rs_tests characters                  # section 2 (multi-car ordering)
core/build/rs_tests adac_braking                # section 3 (ADAC / UNECE R117 dry/wet braking)
core/build/rs_tests layer2_chrono_iso4138       # section 3 (whole car vs Project Chrono 10)
core/build/rs_validation validation_p16_epa_fuel_and_stint_wear
core/build/rs_validation validation_p16_layer2_chrono_transients_and_r2
ctest --test-dir core/build --output-on-failure # everything
```

Found something that does not match a real car you know? Open a
[handling feedback issue](https://github.com/Konstantinos-Chatzistavrou/Open-Grid/issues/new?template=handling_feedback.yml).
