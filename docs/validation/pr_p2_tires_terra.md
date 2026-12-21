# PR-P2 — High-Order Tire Enveloping, Low-Speed Regularization, Persson Wet Micro-Film & Bekker-Wong Terramechanics

## Summary of Changes

1. **MF-Swift 2D Tandem Elliptical Cam Enveloping (`core/include/rs/tire.hpp`, `core/src/tire.cpp`, `core/src/vehicle.cpp`)**:
   - Added `EnvelopingResult` and `evaluate_tandem_cam(...)` solving a rigid-ring two-point elliptical cam filter (`L_s`, `a_e`, `b_e`) over the multi-sample longitudinal road height profile.
   - Outputs effective road height, slope tangent, cleat curvature (`WheelContact::enveloping_curvature`), nonlinear loaded radius $R_e$, and dynamic vertical load $F_z = C_z \rho + K_z \dot{\rho}$.
   - Wired directly into `Vehicle::resolve_contact_patch()` whenever a multi-sample road patch height map is active.

2. **High-Speed Standing Waves, Optional Ply-Steer/Conicity & V4 3-Rib Pressure Profile (`core/include/rs/config.hpp`, `core/src/tire.cpp`)**:
   - Added `TireParams::speed_rating_mps`, `ply_steer_alpha_rad`, and `conicity_fy_ratio` (default `0.0` for symmetric baseline parity).
   - Extended `rolling_resistance_coeff()` with a pressure-coupled standing-wave dissipation spike above $0.85\,V_{\text{rating}}\sqrt{P_{\text{abs}}/P_{\text{nom,abs}}}$, shifting onset earlier on under-inflated tires.
   - Extended `TireCondition::update_zones()` with dual-shoulder under-inflation cupping vs. central over-inflation crowning across the Inner / Middle / Outer 3-rib temperature nodes.

3. **Low-Speed Regularization & Semi-Implicit Wheel-Spin Coupling (`core/include/rs/drivetrain.hpp`, `core/src/drivetrain.cpp`, `core/src/vehicle.cpp`)**:
   - Added `DrivetrainInput::wheel_slip_stiffness_nm_per_rads[4]` and semi-implicit stiff spin denominator $1 + h J_{\text{slip}} / I_w$ for low-speed stability while preserving exact zero-creep static friction hold on steep grades.
   - Enforced ABS anti-lock priority over ESC `extra_brake[w]` so ESC cannot re-lock an ABS-modulated wheel during split-$\mu$ braking.

4. **Persson Wet Micro-Film & Asphalt Void Classes (`core/include/rs/pinnacle.hpp`, `core/src/pinnacle.cpp`, `core/include/rs/vehicle.hpp`)**:
   - Added `AsphaltVoidClass` (`AC13_Dense`, `SMA13_StoneMastic`, `OGFC13_Porous`), `WheelContact::asphalt_void_class`, and `persson_wet_microfilm_mu()` covering RoadSaW `10..200 um` micro-films and drainage-adjusted hydroplaning onset.

5. **Clean-Room Bekker-Wong Terramechanics (`core/include/rs/terramechanics.hpp`, `core/src/terramechanics.cpp`, `ue5_plugin/.../RsCoreUnity.cpp`)**:
   - Added zero-allocation Bekker-Wong deformable soil physics (`Gravel`, `DryGrass`, `WetMud`, `PackedSnow`, `DeepSnow`) with pressure-sinkage, slip-sinkage, compaction drag $R_c$, passive earth-pressure bulldozing drag $R_b$, Janosi-Hanamoto shear traction limit, and multi-pass rut compaction (`WheelContact::soil_rut_passes`).
   - Exported telemetry fields `WheelOutput::soil_sinkage_m` and `WheelOutput::soil_drag_n`.

## Validation Results (400 Hz CTest Suite)

| Test Suite | Key Measured Metrics | Status |
|---|---|---|
| `validation_p2_enveloping_and_spin` | Step cam slope `+0.359`, $F_z$ `4213 -> 7821 N`; standing wave $C_{rr}$ `0.0154 -> 0.0704` (`0.1111` low-P); 15% hill hold 5 s drift `0.00001 m`, `max|omega| = 0.0000 rad/s`; 3-rib over-inflated Mid `74.0 C` vs shoulders `57.1 C`, under-inflated shoulders `66.7 C` vs Mid `56.0 C` | PASS |
| `validation_p2_wet_roadsaw_and_split_mu` | RoadSaW 10–200 um strict `OGFC-13 > SMA-13 > AC-13` ordering (`AC-13@200 um = 0.791`); 100->0 km/h wet ABS (1.5 mm): `AC-13 43.79 m` vs `OGFC-13 39.38 m`; FMVSS 135 Split-$\mu$ (Dry 1.0 / Wet 0.42): `53.76 m`, `maxYaw 3.06 deg`, `maxLat 0.21 m`, `0` lockup | PASS |
| `validation_p2_terramechanics` | Sinkage @ 4 kN: Gravel `12.4 mm`, DryGrass `20.8 mm`, PackedSnow `38.0 mm`, WetMud `60.0 mm` (`85.9 mm` @ 65% spin), DeepSnow `87.2 mm` (`39.3 mm` pass 3); Hayate 60->20 km/h coastdown: Asphalt `25.00 s` > Gravel `23.93 s` > WetMud `5.38 s`; `0` heap allocations | PASS |
