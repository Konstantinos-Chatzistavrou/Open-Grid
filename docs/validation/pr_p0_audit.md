# PR-P0: C++20 400 Hz Physics Audit, Determinism Lock & Layer 1 Baseline

This document records the `PR-P0` audit of `core/` against the Open-Grid V3/V4/V5 physics specifications, the determinism & zero-allocation lock, and the unmodified baseline numbers before any physics equations are changed in `PR-P1` through `PR-P7`.

---

## 1. Determinism Lock & Zero-Allocation Verification

| Guardrail | Implementation | Baseline Measurement |
| :--- | :--- | :--- |
| **FMA contraction lock** | Added `-ffp-contract=off` (GCC/Clang/Emscripten) and `/fp:precise` (MSVC) in `core/CMakeLists.txt` and `core/wasm/build.sh`. | Verified cleanly with zero warnings under `-Wall -Wextra -Wpedantic -Wshadow`. |
| **Deterministic hot-loop math** | Added `core/include/rs/det_math.hpp` (`rs::det::sin/cos/tan/atan/atan2/asin/exp/tanh`) using 3-part exact hexfloat Cody-Waite range reduction and Horner polynomials; replaced 124 hot-loop `std::` calls across `tire.cpp`, `vehicle.cpp`, `drivetrain.cpp`, `pinnacle.cpp`, and `math.hpp`. | Max error vs `libm`: `sin/cos = 1.11e-16`, `atan/tanh/exp = 2.22e-16`, `asin/atan2 = 4.44e-16`, `tan = 1.78e-15`. |
| **Bit-exact 8-car 400 Hz repeatability** | `rs_validation validation_determinism` runs 8 distinct vehicles at 400 Hz (`dt = 0.0025 s`) twice and checks 64-bit IEEE-754 FNV-1a state hashes. | Default: `0x5d98b2f04182d700` (exact match). Full game models: `0x28ce15d95f06913a` (exact match). |
| **Zero hot-loop heap allocations** | `rs_validation validation_zero_alloc` instruments global `operator new`/`new[]` across 8 active vehicles x 400 ticks (3,200 vehicle ticks). | **0 allocations** in both default (`206.2 us/tick`, `25.8 us/car/tick`) and full game-models (`207.5 us/tick`, `25.9 us/car/tick`) modes. |
| **Headless validation runner & exports** | Added `core/tests/validation/` (`rs_validation`) registered in CTest with CSV, JSON, and MoTeC `.ld`/`.ldx` export. | 4/4 validation CTests pass; outputs verified non-empty in `validation_out/`. |

---

## 2. Complete Subsystem Inventory & Gap Audit (V3 + V4 + V5)

Status legend: **Implemented** (physics & tests present; check calibration/edge cases), **Partial** (core structure exists, specific V3/V4/V5 equations or parameters missing), **Missing** (not yet implemented in `core/`).

### Group A: Tire Contact, Carcass, Thermals, Enveloping & Terramechanics
| # | Spec Subsystem (V3 / V4 / V5) | Status | Existing `core/` Implementation | Gaps & Action Target |
| :--- | :--- | :--- | :--- | :--- |
| 1 | **MF-Swift Tandem Elliptical Cam Curb Enveloping & PAC2002 Relaxation Length** | **Partial** | 3-ray circular-arc (`wheel_contact_patch_rays`), 16-point footprint (`wheel_footprint_16_rays`), 4x4 Winkler/Brush patch grid, 24-node `CarcassRing`, nonlinear `effective_rolling_radius` (`BREFF/DREFF/FREFF`), load/camber/pressure `relaxation_lengths` (`PTX/PTY`). | `resolve_contact_patch` uses 3-ray circular-arc rather than a true 2D/3D tandem elliptical cam filter outputting effective road height, slope, and curvature for obstacles > 0.2 m (`PR-P2`). |
| 2 | **MF 6.2 Turn-Slip, Ply-Steer/Conicity & Centrifugal Growth** | **Partial** | MF 6.1 turn-slip (`pdyp1..4`, `pkyp1`), `CarcassRing` centrifugal growth (~3.3 mm @ 300 km/h) + `standing_wave_amp_m`, full opt-in `rs::mf62` evaluator. | Shipped cars zero out ply-steer/conicity (`phx1/phy1/pvx1/pvy1 = 0`), lack speed-rating standing-wave rolling-resistance spike, and do not use full `rs::mf62` (`PR-P2`). |
| 3 | **Low-Speed Slip Regularization & Stiff Wheel-Spin Integration** | **Partial** | Implicit relaxation-length slip update + `< 2 m/s` viscous damping (`2*Fz*v_slip`); sub-stepped at `h <= 1 ms`. | Combined slip lacks regularized $\sqrt{s_x^2 + s_y^2 + \varepsilon^2}$ form and wheel-spin integration is explicit Euler per substep rather than semi-implicit / compile-time ODE4 (`PR-P2`). |
| 4 | **Two-Layer Tire Thermals, 3-Rib I/M/O Patch (V4), Graining & Blistering** | **Implemented (Uncalibrated)** | 3-node network (`surface_c` + 3 lateral ribs `inner_c/middle_c/outer_c` + 8 ms WLF `flash_c` <-> `carcass` <-> `inner_air_c`), ideal-gas pressure, per-rib wear, graining, blistering, flat spots, MoTeC export. | Constants (`C_s`, `C_c`, conductance, hysteresis, graining/blistering thresholds) are literature estimates, not fitted to measured stint/rig curves; dry worn-tyre braking penalty (`1 - 0.15 wear^2`) over-penalizes dry stopping (`PR-P2` / `PR-P6`). |
| 5 | **Persson Wet/Hydroplaning Friction & Bekker-Wong Terramechanics** | **Partial** | `wet_grip_factor` (Beautru/Veith damp film + drainage calibrated to Continental 80 km/h wet stops), `compute_hydroplaning` (Horne uplift), standing-water puddle drag, mud pickup. | Missing asphalt void-class differentiation (`AC-13`, `SMA-13`, `OGFC-13`), Persson micro-cavity hysteresis parameterisation vs RoadSaW, and **Bekker-Wong pressure-sinkage terramechanics** (`k_c, k_phi, n, c, phi`, bulldozing drag, multi-pass rut compaction) for gravel/grass/mud/snow (`PR-P2`). |

### Group B: Suspension, Chassis Flex, Dynamic Mass & Contacts
| # | Spec Subsystem (V3 / V4 / V5) | Status | Existing `core/` Implementation | Gaps & Action Target |
| :--- | :--- | :--- | :--- | :--- |
| 6 | **K&C Suspension + CPSA/SVSA Anti-Geometry** | **Implemented (1 Bug Found)** | 3D `KinematicSolver` + precomputed `AxleKinematicsTable` (DoubleWishbone, MacPherson, MultiLink, SolidAxle), CPSA roll-centre & heave jacking, SVSA anti-dive/anti-squat/anti-lift, elastokinematic bushing compliance (`bushing_compliance_enabled`, default off). | **Baseline bug found in `PR-P0`:** `Vehicle::update()` applies `f_susp = up * susp_force[w]` along body `up` instead of ground `k.normal`, creating a `+m*g*sin(pitch)` phantom horizontal force (`+5.4 N` on soft cars during coastdown). Also per-car bushing compliance is currently zero in car JSONs (`PR-P4`). |
| 7 | **Hysteretic Multi-Stage Dampers, Bump Stops & Heave Springs** | **Partial** | Digressive dampers (`damper_knee_mps`, `damper_high_speed_ratio`), algebraic `tanh` seal hysteresis (`damper_hysteresis_n`), progressive exponential bump stops, axle heave spring & damper. | Missing damper oil thermal fade and MacPherson lateral-load strut stiction; `damper_hysteresis_n` and `heave_spring_rate` default to `0` on most presets (`PR-P4`). |
| 8 | **Finite Chassis Torsional Stiffness ($K_{\text{body}}$)** | **Implemented (Off by Default)** | `chassis_flex_enabled` (default `false`, on in game/UE5; `22,000 Nm/deg` default), front/rear roll-stiffness series coupling and `chassis_twist_deg` telemetry. | Sprung roll inertia is still a single rigid body (`Ixx`) rather than split front/rear halves coupled by $K_{\text{body}}$; most car JSONs omit explicit `torsional_stiffness_nm_per_deg` (`PR-P4`). |
| 9 | **Dynamic Mass Shift (Fuel Burn & Fuel Slosh)** | **Partial** | Continuous fuel burn (`0.745 kg/L`) updates `current_mass()` and `current_inertia()` via parallel-axis theorem. | Missing 2-DOF damped pendulum/mass-spring **fuel slosh oscillator** for partial loads (20–80%) and off-diagonal $I_{xz}$ inertia support (`PR-P4`). |
| 10 | **Anti-Exploit Barrier Contact, Multi-Car Collisions & Yield/Break Damage (V5)** | **Partial** | Two-layer `DamageModel` (panels + structural bands, 8-node crush grid, wheel detachment, bent toe/camber/caster, blown damper, crushed front/rear aero multipliers, fluid leaks, 40-byte net snapshot). | Missing velocity-dependent glancing barrier friction / yaw-in solver, bumper-to-bumper bump-draft impulse coupling, explicit sidewall-vs-tread collision friction clamping, and mass/inertia shedding when aero/body parts detach (`PR-P4`). |

### Group C: Multi-Car Aerodynamics, Micro-Surface & Track Evolution
| # | Spec Subsystem (V3 / V4 / V5) | Status | Existing `core/` Implementation | Gaps & Action Target |
| :--- | :--- | :--- | :--- | :--- |
| 11 | **4D Aero Maps, Slipstream, Dirty Air, Side-Drafting & Atmospheric $\rho$** | **Implemented (Calibration Gap)** | `AeroMap2D` `(front_rh, rear_rh)`, yaw/steer aero (`yaw_aero_enabled`), `compute_aero_wake_field` (multi-car drafting train, crosswind drift, tandem push-draft, side-drafting, Bernoulli suction, travelling dirty-air lag, wake buffeting, thermal wake), ISA `AtmosphericEnvironment` $\rho(T, P, \text{RH}, z)$. | Not yet a unified 4D lookup `(h_f, h_r, yaw, steer)` calibrated against DrivAerStar/DrivAerNet++/WindsorML component & yaw-polar curves (`PR-P5`). |
| 12 | **Session-Scale Track Evolution & Rubber-Water Inversion (V5)** | **Implemented (Parameter Gap)** | `StreetSurfaceEvolution` (2D grid: rubber laydown, dry bonus `+5.5%`, wet rubber penalty `-9.0%`, off-line marbles, crown drainage, tyre-wake drying line) + `DynamicTrackSurface`. | Wet rubber inversion saturates at `-0.09` vs V5 target `-0.18` (with smooth transition around $h_w \approx 20\ \mu\text{m}$); missing solar vs building-shadow asphalt temperature deltas (`15-20 C`) (`PR-P5`). |
| 13 | **Procedural Sub-Centimeter Micro-Surface Sampler (V4)** | **Implemented (Partial Features)** | `StreetMicroGround` (2% road crown, ISO 8608 Class A–D multi-octave waviness, bridge expansion joints every 28 m, recessed wet cast-iron manholes, wet thermoplastic crosswalk stripes, potholes). | Missing intersection braking-zone washboard ruts (`0.5–1.5 m` wavelength, `3–8 mm` depth) and ISO 8608 Class E (`PR-P3`). |

### Group D: Powertrain, Drivetrain & 3-Node Brakes
| # | Spec Subsystem (V3 / V4 / V5) | Status | Existing `core/` Implementation | Gaps & Action Target |
| :--- | :--- | :--- | :--- | :--- |
| 14 | **Mean-Value Engine Plenum Dynamics & Longitudinal Roll Reaction** | **Missing** | Instant algebraic torque curve `thr * T_full(rpm) - (1-thr)*friction` + oil/coolant thermal model. | Missing intake manifold plenum filling/emptying ODE (single TB vs ITB throttle transient) and longitudinal crank inertial roll reaction torque $\tau_{\text{roll}} = -I_{\text{crank}}\dot{\omega}_e$ (`PR-P5`). |
| 15 | **True Mechanical Differentials & Driveline Torsional Compliance** | **Partial** | Exact Coulomb-coupled Open, Locked, and Salisbury Clutch-Type LSD (`preload + power/coast ramp * |T_in|`); 2nd-order passive half-shaft torsional compliance + backlash clunk (`torsional_compliance_enabled`, default off). | Missing **Torsen ATB** (Torque Bias Ratio, zero-lock on unloaded wheel lift) and **Viscous** ($\propto \Delta\omega$) differential types (`PR-P5`). |
| 16 | **Kotwicki Torque Converter, Clutch Thermal Slip, DCT & EV/Hybrid Dynamics** | **Partial** | Physical Karnopp dry clutch with bite point, thermal fade & wear; H-pattern synchromesh, Dog-Box, DCT, AMT, and Kotwicki `auto_tc` torque converter with TCC lock-up; `HybridParams` MGU-K deploy/regen & BBW. | Missing pure-EV battery voltage sag, inverter thermal derating, instant ABS-triggered regen cut verification, and Argonne D3 / NREL FASTSim calibration (`PR-P5`). |
| 17 | **Physics-Based Turbocharger Spool ODE** | **Partial** | 1st-order boost lag (`tau_spool`) on `boost_bar`, BOV vent, compressor surge flutter, adiabatic IAT & altitude compressor choke. | Not a true 1-DOF rotor-speed ODE integrating $\dot{\omega}_{\text{turbo}} = (\tau_{\text{turb}} - \tau_{\text{comp}} - \tau_{\text{drag}}) / I_{\text{turbo}}$ with compressor map and `eBoost` power term (`PR-P5`). |
| 18 | **3-Node Brake Thermal, Hydraulic Boiling & Pad Knock-Back** | **Partial** | Piecewise-linear `brake_pad_mu(T)` for CastIron, CarbonCeramic, CarbonCarbon; rotor convective + radiative cooling; DOT 4 caliper fluid boil (`brake_fluid_boil_enabled`, default off); pad wear & wet rotor film. | Single-node rotor temperature (missing explicit rotor/pad 93.4%/6.6% heat partition), piecewise-linear instead of double-exponential $\mu_{\text{pad}}(T)$, and missing **pad knock-back** from lateral hub deflection over curbs (`PR-P5`). |

### Group E: Steering Feel, Production Active Controls, Setup Garage & Scaling
| # | Spec Subsystem (V3 / V4 / V5) | Status | Existing `core/` Implementation | Gaps & Action Target |
| :--- | :--- | :--- | :--- | :--- |
| 19 | **Steering Rack, 400 Hz FFB & Sensory Coupling (V4)** | **Partial** | `kingpin_3d_ffb_enabled` (default off: pneumatic + caster trail, `Fx*scrub`, `Mx*sin(caster)`, KPI jacking), speed-sensitive Hydraulic/EPS boost, rack friction, column damping/inertia, elastic 2-DOF column (`elastic_column_enabled`), lock-free 400 Hz `FfbSample` shaper. | Missing explicit caster jacking term $(F_{z,fl}-F_{z,fr}) d \sin\theta_c \cos\delta$, low-speed parking scrub (`0-20 km/h`), and ISO 13674-1/-2 on-center handling validation (`PR-P3`). |
| 20 | **Production Active Chassis Controls (ABS/EBD, DYC ESC, 4WS, MR Skyhook)** | **Partial** | Integral slip-target ABS, TC torque cut, yaw-rate + rear-sideslip ESC, AYC torque-vectoring yaw moment (`active_yaw_control_enabled`). | Missing explicit **EBD** dynamic rear pressure cap, **Lenzo SISO DYC ESC** blended reference $r_{\text{ref}} = r_h - F(r_h - r_s)$, **Active 4WS** (counter-phase `< 50 km/h`, in-phase `> 80 km/h`), and **MR Skyhook/Groundhook semi-active dampers** with 8–20 ms lag (`PR-P3`). |
| 21 | **ISO / FMVSS Automated Characterization Suite** | **Partial** | Existing CTests cover EPA coastdown (3 cars), ISO 4138 (4 cars, no $R^2$ / speed-bump), ISO 7401 (step only), ISO 7975, ISO 3888-2, FMVSS 126 (in `test_assists`), FMVSS 135 (in `test_reference_data`). | Missing ISO 4138 $R^2 \ge 0.98$ & angled speed-bump, ISO 7401 pulse/frequency sweep up to 3 Hz, **ISO 9816** throttle-release in turn, **ISO 13674** on-center handling, **ISO 8608 Class A–E / ISO 2631-4** ride benchmark, and automated `OpenTirePython` / Project Chrono side-by-side oracles (`PR-P1`). |
| 22 | **1:1 Engineering Setup Garage & Static Equilibrium Solver (V5)** | **Missing** | `setup.hpp` has coarse 3-to-5-step index presets (`Tune`: brake bias, gearing, suspension, ARB, diff). | Missing real-unit setup struct (N/mm, clicks, deg/mm camber/toe, kPa, wing deg, diff ramps, fuel L) and damped garage static equilibrium solver reporting corner weights, cross-weight %, and settled ride heights (`PR-P6`). |
| 23 | **Multi-Car Physics Islands (V5)** | **Missing** | Single-thread vehicle loop (`VehicleRuntime` / `Simulation`). | Missing broad-phase AABB island partitioning for deterministic concurrent 24–40 car grids (`PR-P7`). |

---

## 3. PR-P0 Baseline Measurements (All 25 Car Presets)

### A. Layer 1 EPA Coastdown (`120 -> 20 km/h`, 400 Hz, ISA 15 °C, $\rho = 1.225\text{ kg/m}^3$)

* **Fleet RMS road-load fit error (`[25, 115] km/h`):** `0.15%` (`Kestrel GT`) to `2.35%` (`Hayate`) — **all 25 cars pass `< 3.0%` RMS**.
* **Fleet max single-point error:** `0.21%` (`Kestrel GT`) to `3.12%` (`Hayate`, `Falcorn Hellhound SC` `3.03%`).
  * **Root cause diagnosed (unmodified in PR-P0):** `core/src/vehicle.cpp` applies `f_susp = up * (susp_force[w] + ...)` along chassis body `up` rather than ground contact `k.normal`. Under coastdown deceleration, nose-down pitch ($\theta \approx +0.0004\text{ rad}$) injects a phantom horizontal forward thrust $+m g \sin\theta \approx +5.4\text{ N}$ on soft-sprung cars (`Hayate`, `Falcorn Hellhound SC`), reducing measured $F_0$ by `~3%`.
* **EPA Test Car List reference benchmarks:**
  * `Vela GT` (C7 Stingray class): `P(50 mph) = 8.49 kW` (ref `8.0–12.5 kW`), `P(70 mph) = 18.10 kW` (ref `17.5–25.5 kW`), `120->20 km/h = 132.4 s`.
  * `Mistra 200T` (VW Golf GTI Mk7 class): `P(50 mph) = 8.57 kW` (ref `8.0–11.0 kW`), `P(70 mph) = 18.54 kW` (ref `17.5–22.5 kW`), `120->20 km/h = 128.1 s`.
  * `Kestrel GT` (winged track coupe): `P(50 mph) = 9.75 kW`, `P(70 mph) = 22.13 kW`, `120->20 km/h = 113.3 s`.
  * `Tornado GT3` (high-downforce GT3): `P(50 mph) = 11.82 kW`, `P(70 mph) = 27.96 kW`, `120->20 km/h = 98.5 s`.

### B. Layer 1 NHTSA Inertia & CG Bounds (All 25 Presets)

* **All 25 presets pass** rigid-body triangle inequalities, CG height (`0.410–0.530 m`), SSF (`1.44–2.20`), $I_{zz}/I_{yy}$ (`1.06–1.15`), and broad NHTSA passenger/sports envelopes (`DI = 0.79–1.24`, `kxx/T = 0.329–0.444`, `kyy/L = 0.421–0.519`, `kzz/L = 0.445–0.550`).
* **Calibration advisories logged for `PR-P6` (unmodified in `PR-P0`):**
  1. **Shared unscaled inertia tensors across different-mass cars:**
     * `Valenza 037 Evo` (`1095 kg`, shares `535 / 2040 / 2290` with `1520 kg` `Tornado GT`) -> `DI = 1.24` (outside tight sports band `0.82–1.15`).
     * `Falcorn Hellhound SC` (`1690 kg`, shares `550 / 2100 / 2350` with `1450 kg` `Vela GT`) -> `DI = 0.79` (unusually low for a front-engine muscle coupe).
     * `Falcorn 9R RS Weissach` (`1420 kg`, shares `493 / 1883 / 2000` with `1300 kg` `Kestrel GT`) -> `DI = 0.81`.
     * `Valenza Integrale Evo` (`1245 kg`), `Kaze Kurogane 7R` (`1190 kg`), and `Hayate` (`1390 kg`) have elevated roll gyration `kxx/T = 0.420–0.444` from shared unscaled `Ixx`.
  2. **Diagonal inertia tensor only ($I_{xz} = 0$):** Neither `CarConfig` nor `RigidBody::integrate` supports the roll-yaw product of inertia $I_{xz}$ (real light vehicles typically have $I_{xz} \approx 40\text{–}150\text{ kg m}^2$).

---

## 4. Golden Reference Car Candidate (`V4`)

Recommended **Golden Reference Vehicle** for single-car calibration (`PR-P6`) before scaling across the remaining 24 presets: **`Vela GT`** (balanced front-mid RWD GT coupe, `1450 kg`, `48/52` weight split, `DI = 0.92`, `kxx/T = 0.384`, `SSF = 1.71`, direct Corvette C7 Stingray EPA & skidpad reference benchmarks, already the primary baseline across `rs_tests`).
