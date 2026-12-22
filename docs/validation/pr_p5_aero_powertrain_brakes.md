# PR-P5 Validation Report: 4D Aero, Powertrain/Diffs/EV, 3-Node Brakes & Track Evolution

## Scope
`PR-P5` closes the aerodynamic, powertrain, differential, electric/hybrid, thermal braking, and track surface evolution upgrades from the Open-Grid C++20 Physics Master Spec (V3 + V4 + V5) under clean-room Apache-2.0 engineering equations while maintaining zero per-tick heap allocations and bit-exact determinism at 400 Hz:

1. **Unified 4D Aerodynamic Map (`AeroMap4D`)** (`core/include/rs/config.hpp`, `core/src/config.cpp`, `core/src/vehicle.cpp`):
   - Quadrilinear lookup over `(front_rh_m, rear_rh_m, |yaw_rad|, |steer_rad|) -> (ClA_f, ClA_r, CdA, CyA, CnA)`.
   - `AeroMap4D::make_drivaer_gt(...)` calibrated to DrivAerStar / WindsorML fastback/GT wind-tunnel yaw polars and ground-effect ride-height sensitivity (`+0.0439 m^2` ground-effect downforce gain, `+0.0736 m^2` drag rise at `12.6 deg` yaw, `-0.0288 m^2` rear downforce shedding in yaw, exact odd symmetry in `Cy` and `Cn`, `+0.0123 m^2` front steer drag rise).
   - Wired directly into `Vehicle::update()` with `0` heap allocations per 400 Hz tick.

2. **V5 Track Surface Evolution & Solar Urban Canyons** (`core/include/rs/street_surface.hpp`):
   - Opt-in `StreetSurfaceEvolution::set_v5_rubber_inversion(true)`: dry rubbered line adds `+0.080` grip (`+8%`) and smoothly inverts across `10..50 um` (`0.010..0.050 mm`) water film down to `-0.180` (`-18%`) on wet polished rubber, rewarding wet off-line driving.
   - `solar_track_temp_c(...)` models sunlit open avenues vs shadowed urban building canyons (`15.7 C` measured dry asphalt delta, evaporatively cooled in rain).

3. **Powertrain, Differentials & EV/Hybrid Fidelity** (`core/include/rs/drivetrain.hpp`, `core/src/drivetrain.cpp`, `core/src/vehicle.cpp`):
   - **MVEM Intake Manifold Plenum ODE** (`mvem_plenum_enabled`, `plenum_tau_s`): single-throttle-body (`45 ms`) vs ITB (`12 ms`) manifold filling dynamics from `0.320 bar` closed-throttle vacuum to `1.000 bar` WOT.
   - **Longitudinal Crank Inertial Roll Reaction Torque** (`crank_roll_reaction_enabled`): `-I_crank * d(omega_e)/dt` rocks longitudinal RWD/AWD chassis during neutral throttle blips (`0.0148 rad/s` on Vela GT; `0.0000 rad/s` on transverse FWD).
   - **Torsen ATB & Viscous LSD** (`"torsen"`, `"viscous"` in `DiffParams`):
     - Split-$\mu$ 1.0 s launch acceleration: Open `5.14 m/s`, Torsen ATB (`TBR=3.5`) `6.38 m/s`, Viscous LSD `6.95 m/s`.
     - Torsen ATB with zero preload goes open when one wheel is lifted (`Fz = 0`), spinning the unloaded wheel freely as physically required by worm-gear torque multiplication.
   - **1-DOF Turbocharger Rotor Speed ODE + 48V/MGU-H eBoost** (`turbo_ode_enabled`, `turbo_eboost_kw`): physical turbine/compressor shaft spool (`14,285 rad/s` peak); adding `12 kW` eBoost reduces spool time to `0.80 bar` from `0.338 s` down to `0.173 s` (`-49%`).
   - **EV / Hybrid HV Pack Sag, Inverter Thermal Derating & Instant ABS Regen Cut**:
     - `220 kW` deploy causes `19.43 V` ohmic $I \cdot R_{\text{int}}$ pack voltage sag.
     - Sustained deploy heats SiC/IGBT inverter past `95 C` (`118.6 C`), progressively derating output to `0.409x`.
     - ABS activation on low-$\mu$ (`abs_min < 0.90`) sets `hybrid_abs_regen_cut = true` and drops `hybrid_regen_kw` instantaneously to `0.0 kW`.

4. **3-Node Brake Thermals, Double-Exponential Pad $\mu(T)$ & Curb Pad Knock-Back** (`core/include/rs/vehicle.hpp`, `core/src/vehicle.cpp`):
   - Explicit 3-node thermal network (`brake_3node_enabled`): `93.4%` rotor / `6.6%` pad friction heat split with rotor-to-pad conduction feeding caliper fluid (`+117.4 C` front rotor rise, `+92.4 C` pad rise in a single `65 m/s` threshold ABS stop, `0` heap allocations).
   - Smooth double-exponential `brake_pad_mu_double_exp(pad_c, type)`: `0.914` cold (`30 C`) -> `0.999` plateau (`420 C`) -> `0.779` fade (`900 C`).
   - Lateral apex kerb / rim-strike **pad knock-back** (`0.60 mm` piston retraction on sharp 85 mm apex kerb hit) attenuates initial brake bite until pumped cleanly back out (`< 0.02 mm`) under firm hydraulic pedal pressure.

## Verification Summary
| Check | Result |
|---|---|
| `validation_p5_aero4d_and_track_evo` | PASS (15/15 checks, 0 allocs) |
| `validation_p5_powertrain_diffs_ev` | PASS (15/15 checks) |
| `validation_p5_brakes_3node_knockback` | PASS (10/10 checks, 0 allocs) |
| Targeted regressions (`diff_split_mu`, `aero`, `lmu_pro_physics`, `brake_fade`, `pinnacle`, `dynamic_weather`, `runtime_determinism`, `dyno`, `validation_determinism`, `validation_zero_alloc`) | PASS (10/10) |
| UE5 single-TU smoke compile (`unity_smoke.cpp`) | PASS (`UE5_SMOKE_OK`) |
| Emscripten WASM rebuild (`rs_core.{js,wasm}` + `rs_audio.wasm`) | Rebuilt & verified |
