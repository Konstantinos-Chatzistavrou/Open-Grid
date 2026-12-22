# PR-P4 — K&C Normal Force Fix, Damper Oil Fade & Strut Stiction, Split-Inertia Flex, 2-DOF Fuel Slosh, $I_{xz}$ & Contact Mechanics

## Summary of Changes

1. **K&C Suspension Normal Reaction Bug Fix (`core/src/vehicle.cpp`)**:
   - Fixed the baseline bug diagnosed in `PR-P0`: `f_susp` is now applied strictly along the ground contact normal `k.normal` instead of chassis body `up`, eliminating the phantom $+m g \sin(\text{pitch})$ forward coastdown thrust on pitched soft-sprung vehicles.
   - Fleet-wide 25-car EPA coastdown worst RMS error dropped from **`2.35% -> 1.20%`** (`Hayate`: `3.12% -> 1.00%` max, `Falcorn Hellhound SC`: `3.03% -> 1.16%` max).

2. **Damper Oil Thermal Fade & MacPherson Lateral-Load Strut Stiction (`core/include/rs/vehicle.hpp`, `core/src/vehicle.cpp`)**:
   - Added `ChassisDynamicsConfig::damper_thermal_fade_enabled` and `WheelOutput::damper_oil_temp_c` tracking viscous damper heating $P = |F_{\text{damp}} v|$ vs. shrouded wheel-arch cooling, reducing viscous damping up to `-35%` above `80 C`.
   - Added MacPherson strut lateral-load seal stiction (`0.035 * |F_y| * tanh(v / 0.015)`) strictly for `SuspensionType::MacPherson`.

3. **Dynamic Split Front/Rear Sprung Roll Inertia Chassis Flex (`core/include/rs/vehicle.hpp`, `core/src/vehicle.cpp`)**:
   - Upgraded `chassis_flex_enabled` to integrate a semi-implicit 1-DOF front-rear torsional twist oscillator ($I_{\text{tw}} = 0.25\,I_{xx}$, $K_{\text{body}}$, $\zeta = 0.14$) driven by differential axle roll torque $M_{\text{front}} - M_{\text{rear}}$.

4. **2-DOF Damped Fuel Slosh Oscillator & Off-Diagonal $I_{xz}$ Inertia Tensor (`core/include/rs/config.hpp`, `core/src/config.cpp`, `core/include/rs/sim.hpp`, `core/src/sim.cpp`, `core/src/vehicle.cpp`)**:
   - Added `CarConfig::inertia_xz`, `RigidBody::inertia_xz`, and exact closed-form $3\times 3$ symmetric Euler RK4 integration with roll-yaw coupling ($I_{xz} = 0$ stays bit-identical to diagonal).
   - Added `ChassisDynamicsConfig::fuel_slosh_enabled` modeling baffled 1.35 Hz / $\zeta = 0.22$ 2-DOF fuel slosh for partial tank loads (`20–80%`, peaking at `50%`, zero at `0%` and `100%`) with zero heap allocations.

5. **V5 Yield/Break Mounts, Mass Shedding & Anti-Exploit Contact Solver (`core/include/rs/damage.hpp`, `core/src/damage.cpp`, `core/include/rs/contact.hpp`, `core/src/contact.cpp`, `ue5_plugin/.../RsCoreUnity.cpp`)**:
   - Added progressive suspension plastic yield (`DamageReport::susp_yield_bend`), detachable front/rear aero mounts (`front_wing_detached`, `rear_wing_detached`), and live physical mass shedding (`shed_mass_kg` wired into `Vehicle::current_mass()` when `damage_mass_shedding_enabled`).
   - Added clean-room `rs::contact::evaluate_barrier_contact()` (speed-dependent wall-snag friction preventing wall-riding, sidewall-vs-tread tyre friction clamping $\le 0.55$ preventing wheel-climbing, realistic corner-arm yaw-in) and `rs::contact::evaluate_bump_draft()` (momentum-conserving aligned bump-drafting vs. off-center yaw tap).

## Validation Results (400 Hz CTest Suite)

| Test Suite | Key Measured Metrics | Status |
|---|---|---|
| `validation_layer1_epa_coastdown` | All 25 cars: worst RMS `1.20%`, worst Max `1.94%` (`Hayate` `0.64% / 1.00%`, `Mistra 200T` `0.57% / 0.91%`) | PASS |
| `validation_p4_susp_damper_flex` | Hayate `k.normal` coastdown `0.591% RMS / 0.675% Max`; Class E 30 s damper heating `45.0 -> 89.4 C`; MacPherson lateral stiction distinct from DW; split-inertia flex `0.031 deg` (12k) vs `0.009 deg` (48k Nm/deg) | PASS |
| `validation_p4_slosh_ixz_contacts` | 2-DOF slosh: 50% tank `246.9 mm`, 100% & 0% `0.00 mm`, `0` allocs; $I_{xz}$ roll-yaw error `2.90e-16`, 3D tumble KE drift `1.07e-13`; mass shedding `1450 -> 1384 kg` (`66 kg`); barrier wall-ride $\mu$ `0.385 -> 0.588`, sidewall `0.550` vs tread `1.038`; bump-draft momentum error `0.00e+00` | PASS |
