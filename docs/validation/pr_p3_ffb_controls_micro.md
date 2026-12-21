# PR-P3 — Steering Rack/FFB (Caster Jacking & Parking Scrub), Active Chassis Controls & V4 Micro-Surface

## Summary of Changes

1. **Steering Rack & 3D Kingpin FFB Enhancements (`core/include/rs/vehicle.hpp`, `core/src/vehicle.cpp`)**:
   - Added explicit **caster jacking** self-centering torque $(F_{z,FL} - F_{z,FR})\,d_{\text{offset}}\,\sin\theta_c\,\cos\delta$ under lateral weight transfer when `kingpin_3d_ffb_enabled` is active.
   - Added **low-speed parking scrub (`0–20 km/h`)** bore-twist contact-patch resistance torque $-\mu F_z r_{\text{patch}} (1 - v / 5.5)^2 \tanh(\dot{\delta} / 0.12)$ that produces authentic dry-steer weight at crawl/standstill and vanishes cleanly above `20 km/h`.

2. **Production Active Chassis Controls (`core/include/rs/assists.hpp`, `core/include/rs/vehicle.hpp`, `core/src/vehicle.cpp`)**:
   - **Lenzo SISO DYC ESC** (`AssistSettings::esc_lenzo_dyc`): blends handling reference $r_h$ toward sideslip-bounded curvature $r_s = a_y / V$ via $r_{\text{ref}} = r_h - F(|\beta|)(r_h - r_s)$ with yaw-acceleration derivative damping (`AssistStatus::esc_lenzo_blend_f`).
   - **Electronic Brakeforce Distribution (EBD)** (`AssistSettings::ebd`): dynamically caps rear brake pressure (`AssistStatus::ebd_rear_scale` down to `0.45`) when rear braking slip overtakes front slip or during high-lateral-G braking-in-turn (`ISO 7975`), stabilizing yaw before ABS intervenes.
   - **Active Four-Wheel Steering (4WS)** (`ChassisDynamicsConfig::active_4ws_enabled`): counter-phase rear steer (`-2.5°` `< 50 km/h`) for tight low-speed agility smoothly transitioning to in-phase (`+1.5°` `> 80 km/h`) for high-speed lane-change stability (`VehicleOutput::rear_steer_angle_rad`).
   - **Magnetorheological (MR) Skyhook / Groundhook Semi-Active Dampers** (`ChassisDynamicsConfig::mr_dampers_enabled`): Karnopp continuous Skyhook/Groundhook damping with `8–20 ms` first-order coil/fluid actuator lag (`mr_tau_s = 0.014 s`, `WheelOutput::mr_damper_scale`).

3. **V4 Procedural Street Micro-Surface (`core/include/rs/street_surface.hpp`)**:
   - Added **ISO 8608 Class E** (`IsoRoadClass::ClassE_SevereRough`).
   - Added deterministic **intersection braking-zone washboard ruts** (`enable_washboard_ruts`, `0.5–1.5 m` wavelength, `3–8 mm` depth) ahead of crosswalk zones and switched `StreetMicroGround::height_at()` to `rs::det::sin`/`cos`.

## Validation Results (400 Hz CTest Suite)

| Test Suite | Key Measured Metrics | Status |
|---|---|---|
| `validation_p3_steering_ffb_on_center` | Parking scrub: `419.8 Nm` rack @ standstill -> `264.6 Nm` @ 10 km/h; ISO 13674 On-Center Weave (`100 km/h`, `0.2 Hz`): rim torque `11.98 -> 13.14 Nm` (`R^2 = 0.9930`), `0` heap allocations | PASS |
| `validation_p3_active_controls` | FMVSS 126 Lenzo DYC ESC: `maxF = 0.30`, `r(1.0 s)/r_p = 0.0001`, `r(1.75 s)/r_p = 0.0001`; ISO 7975 EBD (ABS off, 50/50 bias): `maxYaw 0.70 -> 0.49 rad/s` (`ebdScale = 0.45`); 4WS: `@30 km/h -1.50°` (`yaw 0.925 -> 0.990 rad/s`), `@110 km/h +0.18°` (`max|beta| 2.36° -> 1.97°`); MR Skyhook/Groundhook Class C @ 60 km/h: `RMS az 0.586 -> 0.480 m/s^2` (`-18.1%`, `scaleSpan = 0.78`, `0` allocs) | PASS |
| `validation_p3_micro_surface` | ISO 8608 Class A..E strict monotonic RMS (`0.60 / 1.41 / 3.01 / 6.03 / 12.05 mm`); braking-zone washboard `5.98 mm` peak (`0.0000 mm` out-of-zone); 50 km/h braking suspVel RMS `0.017 -> 0.083 m/s` (`4.9x`) | PASS |
