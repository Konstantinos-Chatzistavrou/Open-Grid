# Open-Grid C++20 400 Hz Physics Validation Dashboard & Clean-Room License Ledger

> **Status:** Complete across all 8 sequential engineering phases (`PR-P0` through `PR-P7`).
> **Architecture:** Engine-independent C++20 fixed-timestep (`400 Hz`, `dt = 0.0025 s`) physics core (`core/`) targeting WebAssembly (`rs_core.wasm`), Unreal Engine 5.8 (`ue5_plugin/`), and headless native CTest validation (`rs_validation` + `rs_tests`).

---

## 1. Executive Headline Metrics

| Verification Gate | Target | Measured Result | Status |
|---|---|---|---|
| **Native $\leftrightarrow$ WASM Cross-Platform Determinism** | Bit-exact 64-bit FNV-1a hash | `0x9bda1593aec5ff01 == 0x9bda1593aec5ff01` (`0.000e+0` residual across 8 cars $\times$ 400 ticks = 3,200 vehicle steps) | **PASS** |
| **Physics Islands Parallel Determinism (1T vs 4T)** | Bit-exact 64-bit FNV-1a hash | `0x9bda1593aec5ff01 == 0x9bda1593aec5ff01` (8 disjoint islands) | **PASS** |
| **WASM 8-Car 400 Hz Tick Budget** | `< 0.500 ms / tick` | **`0.233 ms / tick`** median (`0.231 ms` min; **2.14x faster** than budget) | **PASS** |
| **WASM 24-Car 400 Hz Grid Scaling** | `< 2.500 ms / tick` | **`0.640 ms / tick`** (24 islands; **3.9x faster** than real-time) | **PASS** |
| **Hot-Loop Dynamic Heap Allocations** | `0` allocations per tick | **`0`** across 8-car & 24-car grids, 4D aero, MR dampers, fuel slosh, 3-node brakes | **PASS** |
| **25-Car EPA Coastdown (120 $\to$ 20 km/h)** | `< 1.5%` RMS / `< 2.5%` Max | **`1.20%`** worst RMS / **`1.94%`** worst Max (`Hayate` `3.12% -> 1.00%` after `k.normal` fix) | **PASS** |
| **25-Car NHTSA Inertia & CG Bounds** | All 25 cars in band, `0` advisories | **25/25 cars PASS, `0` advisories** (full 3x3 symmetric RK4 Euler with `I_xz`) | **PASS** |
| **DELTA 2D `(speed, ay)` Error Grid (16/16 bins)** | `< 0.12 g` / `< 0.15 rad/s` / `< 1.5 deg` | **`0.0686 g`** / **`0.0244 rad/s`** / **`0.877 deg`** global RMS | **PASS** |
| **Golden Reference Car (`Vela GT`, full V5 stack)** | ISO 4138 linear $K_{us}$, $R^2 \ge 0.94$ | **$K_{us} = 2.20\text{ deg/g}$**, **$R^2 = 0.9994$**, Roll `1.09 deg/g`, `0` allocs | **PASS** |
| **V5 Catchable Slide Recovery (ESC OFF)** | Recover `> 8 deg` slide cleanly | `15.6 deg` slide $\to$ **`0.00 deg`**, `0.000 rad/s`, `27.2 m/s` (opp snap `0.19 rad/s`) | **PASS** |
| **UE 5.8 Single-TU Unity Build (`RsCoreUnity.cpp`)** | Clean C++20 `-ffp-contract=off` / `/fp:precise` | **PASS** on Linux GCC/Clang and Windows MSVC | **PASS** |

---

## 2. Roadmap Execution Summary (`PR-P0` – `PR-P7`)

| Phase | Deliverables & Key Validation Outcomes | Detailed Report |
|---|---|---|
| **`PR-P0`** | Cross-platform determinism lock (`-ffp-contract=off`, `/fp:precise`, `rs::det::*`), `rs_validation` standalone runner, `ScopedNoAllocGuard`, Layer 1 EPA coastdown & NHTSA inertia baselines | [pr_p0_audit.md](pr_p0_audit.md) |
| **`PR-P1`** | 8 headless 400 Hz ISO/FMVSS/Oracle CTest suites: ISO 4138, 7401, 7975, 9816, 13674, 3888-2, FMVSS 126/135, ISO 8608/2631-4, OpenTire/MFeval & Project Chrono oracles | [pr_p1_iso_oracles.md](pr_p1_iso_oracles.md) |
| **`PR-P2`** | MF-Swift 2D tandem elliptical cam enveloping, standing-wave $C_{rr}$, 3-rib I/M/O under-inflation cupping vs crown, exact standstill wheel-spin Jacobian, ABS-over-ESC split-$\mu$ priority, Persson RoadSaW wet micro-film, Bekker-Wong terramechanics | [pr_p2_tires_terra.md](pr_p2_tires_terra.md) |
| **`PR-P3`** | Explicit Milliken caster jacking & parking bore-twist scrub FFB, Lenzo SISO DYC ESC, EBD, Active 4WS, Karnopp MR Skyhook/Groundhook dampers (`-18.1%` rough-road RMS accel), `StreetMicroGround` ISO 8608 Class E + braking-zone washboard ruts | [pr_p3_ffb_controls_micro.md](pr_p3_ffb_controls_micro.md) |
| **`PR-P4`** | Fixed `f_susp` along `k.normal` (`Hayate` EPA coastdown `3.12% -> 1.00%`), damper oil fade (`> 80 C`) & MacPherson lateral stiction, split-inertia chassis flex, 2-DOF fuel slosh, 3x3 symmetric RK4 Euler with `I_xz` (`1.07e-13` KE drift), V5 yield/break damage & mass shedding, clean-room `contact.cpp` (anti-wall-ride, sidewall clamp, bump-draft), 1 kHz smooth hydraulic launch clutch | [pr_p4_susp_chassis_contacts.md](pr_p4_susp_chassis_contacts.md) |
| **`PR-P5`** | Unified 4D aerodynamic lookup map (`AeroMap4D`, DrivAerStar/WindsorML yaw polars), V5 rubber-water grip inversion (`+0.08 -> -0.18` across `10..50 um`) & urban solar/shadow asphalt delta (`15.7 C`), MVEM plenum ODE (`45 ms` TB vs `12 ms` ITB), crank inertial roll reaction, Torsen ATB & Viscous LSD, 1-DOF turbo rotor ODE + 12 kW eBoost (`-49%` spool time), EV pack voltage sag / inverter derate / instant ABS regen cut, 3-node rotor/pad/fluid brakes, double-exp $\mu(T)$, curb pad knock-back | [pr_p5_aero_powertrain_brakes.md](pr_p5_aero_powertrain_brakes.md) |
| **`PR-P6`** | V5 1:1 real-unit `EngineeringSetup` & Milliken damped static equilibrium solver (corner weights, wedge cross-weight %, ride heights), open-loop telemetry replay & DELTA 2D `(speed, ay)` error grid (caught & fixed `AeroMap4D::sample` yaw-moment sign bug: residuals cut 8x–15x), V4 Golden Reference Car calibration (`Vela GT`), V5 catchable slide recovery, 6 fleet inertia tensors calibrated (`25/25`, `0` advisories) | [pr_p6_telemetry_setup_golden.md](pr_p6_telemetry_setup_golden.md) |
| **`PR-P7`** | V5 zero-alloc broad-phase AABB `PhysicsIslandPartitioner` + parallel multi-island determinism (`1T == 4T`), complete `rs::det::hypot/acos/sin/cos/tan/atan2` closure in `kinematics.cpp`/`tire.cpp`/`vehicle.cpp`, automated Node Native $\leftrightarrow$ WASM bit-exact 64-bit hash parity proof & `< 0.5 ms` 8-car WASM performance lock | This report |

---

## 3. Clean-Room Apache-2.0 License & Provenance Ledger

Every line of physics code added across `PR-P0` through `PR-P7` in `core/`, `core/wasm/`, `ue5_plugin/`, and `tools/validation/` is authored clean-room under **Apache-2.0** from public-domain standards, textbooks, and permissive reference data — with **zero GPL/LGPL, AGPL, or closed-source code**:

| Subsystem / Dataset | Clean-Room Basis / License |
|---|---|
| `core/include/rs/det_math.hpp` | Clean-room Apache-2.0 IEEE-754 polynomial & range-reduction math (`sin`, `cos`, `tan`, `atan`, `atan2`, `asin`, `acos`, `exp`, `tanh`, `hypot`) |
| `core/src/terramechanics.cpp` | Clean-room Apache-2.0 Bekker-Wong pressure-sinkage, Janosi-Hanamoto shear, and Reece bulldozing equations (J.Y. Wong, *Terramechanics and Off-Road Vehicle Engineering*) |
| `core/src/contact.cpp` | Clean-room Apache-2.0 rigid-body glancing contact, sidewall-vs-tread Coulomb clamping, and momentum-conserving longitudinal bump-draft impulses |
| `core/src/islands.cpp` | Clean-room Apache-2.0 Union-Find (DSU) broad-phase AABB island partitioning and deterministic multi-island stepping |
| `core/src/setup.cpp` (`EngineeringSetup` & equilibrium) | Clean-room Apache-2.0 real-unit garage conversion & Milliken Ch. 18 4-corner spring-perch wedge static equilibrium |
| `AeroMap4D::make_drivaer_gt` | Clean-room Apache-2.0 parametric 4D lookup calibrated to published DrivAerStar / WindsorML yaw-polar & ride-height sensitivity literature |
| Validation Oracles & Standards | ISO 4138, 7401, 7975, 9816, 13674, 3888-2, 8608, 2631-4; US FMVSS 126 / 135 (Public Domain); US EPA Coastdown & NHTSA/VRTC Inertial DB (Public Domain, 17 USC 105); Project Chrono (BSD-3-Clause); OpenTire / MFeval (MIT); `nlohmann/json` (MIT) |
