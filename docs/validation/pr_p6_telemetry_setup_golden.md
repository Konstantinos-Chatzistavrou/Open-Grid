# PR-P6 Validation Report: DELTA 2D Error Grid, 1:1 Setup Garage & Golden Car Calibration

## Scope
`PR-P6` delivers the real-unit engineering garage, damped static equilibrium solver, open-loop telemetry replay & DELTA 2D residual-error profiling, V4 Single-Flagship-Car calibration discipline, V5 catchable slide-recovery verification, and full 25-car NHTSA inertia calibration:

1. **V5 1:1 Real-Unit Engineering Setup Garage & Static Equilibrium Solver** (`core/include/rs/setup.hpp`, `core/src/setup.cpp`):
   - `EngineeringSetup` exposes springs (`N/mm`), ARBs (`N/mm`), damper bump/rebound clicks (`0..20`), static camber (`deg`), total axle toe (`mm`), cold tyre pressures (`kPa` + `kpa_to_psi` / `psi_to_kpa`), per-corner spring perch ride-height trim (`mm`), brake bias (`%`), rear differential mode/ramps/TBR/viscous coeff, rear wing angle (`deg`), final drive, and fuel load (`L`).
   - `solve_static_equilibrium(cfg, &setup)` runs a damped 400 Hz settling pass plus Milliken 4-corner spring-perch wedge load redistribution (`delta_Fz = k_diag * ((dh_FR + dh_RL) - (dh_FL + dh_RR))`).
   - **Stock Vela GT equilibrium:** `1450.0 kg`, Front `48.00%`, Left `50.00%`, Cross-weight `50.00%`, Ride Height `110.1 / 125.2 mm`, vertical residual `0.00 N`.
   - **Low-fuel (`55 L -> 10 L`):** `-33.53 kg` mass delta.
   - **Wedge (`+6 mm` on FR & RL):** `+2.94%` cross-weight shift with `< 0.05%` front/left conservation error.

2. **Open-Loop Telemetry Replay & DELTA 2D `(speed, ay)` Error Grid** (`core/tests/validation/val_p6_telemetry_setup_golden.cpp`):
   - Replays 4 open-loop benchmark maneuver families modeled on **NHTSA CTD 200 Hz** (Sine-with-Dwell), **VeMo 100 Hz** (highway lane change), **A2RL Vmax** (`209 km/h` aero sweep), and **ETH AMZ Correvit** (transient swept-frequency slip-angle steer) across all 16/16 `(speed, |ay|)` cells.
   - **High-speed aero bug caught & fixed by DELTA 2D grid:** Initial DELTA 2D profiling isolated a `+180 km/h` yaw divergence (`1.36 g` / `26.5 deg` in the `180+ kph` cells while `< 180 kph` stayed `< 0.03 g`) traced to an inverted sign on `AeroMap4D::sample` yaw moment `out_cn` (`core/src/config.cpp`). Correcting the weathercock stability sign reduced global DELTA RMS residuals by **8x–15x**:
     - Global `ay` RMS residual: **`0.0686 g`** (down from `0.5653 g`)
     - Global yaw-rate RMS residual: **`0.0244 rad/s`** (down from `0.3666 rad/s`)
     - Global sideslip RMS residual: **`0.8773 deg`** (down from `10.8038 deg`)
   - Exports `pr_p6_delta_error_grid.csv` and `pr_p6_delta_error_grid.json` to `validation_out/`.

3. **V4 Single-Flagship-Car Calibration (`Vela GT`) & V5 Catchable Slide Recovery**:
   - Full V3/V4/V5 stack on `Vela GT` achieves ISO 4138 linear understeer gradient **`2.20 deg/g`** (`R^2 = 0.9994`), roll gradient **`1.09 deg/g`**, with **`0` heap allocations**.
   - **V5 Catchable Slide Recovery (ESC OFF):** Deliberate `15.6 deg` power-oversteer kick at `26 m/s` + `150 ms` human reaction delay + rate-limited countersteer recovers cleanly to **`0.00 deg` sideslip, `0.000 rad/s` yaw rate, `27.2 m/s` forward speed** (opposite snap `0.19 rad/s`, zero tank-slapper).

4. **25-Car NHTSA Inertia Calibration Closure** (`data/cars/*.json`, `core/tests/validation/val_layer1_nhtsa_inertia.cpp`):
   - Scaled the 6 copy-pasted inertia tensors flagged in `PR-P0` (`Falcorn 9R RS Weissach`, `Falcorn Hellhound SC`, `Hayate`, `Kaze Kurogane 7R`, `Valenza 037 Evo`, `Valenza Integrale Evo`) to their actual vehicle mass/track/wheelbase ratios and populated physical `inertia_xz_kgm2` (`45–85 kg m^2`).
   - `validation_layer1_nhtsa_inertia` now passes **25/25 cars with `0` advisories** (down from 7 advisories in `PR-P0`).

## Verification Summary
| Check | Result |
|---|---|
| `validation_layer1_nhtsa_inertia` | PASS (25/25 cars, **0 advisories**) |
| `validation_p6_setup_equilibrium` | PASS (18/18 checks) |
| `validation_p6_telemetry_delta_grid` | PASS (16/16 bins, `0.0686 g` / `0.0244 rad/s` / `0.877 deg` RMS) |
| `validation_p6_golden_car_and_recovery` | PASS (`K_us=2.20 deg/g`, `R^2=0.9994`, `15.6 -> 0.00 deg` recovery, 0 allocs) |
| Targeted CTests (`setup`, `car_pipeline`, `reference_data_inertia_*`, `validation_determinism`, `validation_zero_alloc`, `validation_layer1_epa_coastdown`) | PASS |
| UE5 single-TU smoke compile (`unity_smoke.cpp`) | PASS (`UE5_SMOKE_OK`) |
| Emscripten WASM rebuild (`rs_core.{js,wasm}` + `rs_audio.wasm`) | Rebuilt & verified |
