# Real-World Permissive Telemetry & Reference Validation Datasets

Every file in this directory is **commercial-safe** (Apache-2.0, MIT, or US Government Public Domain).
Non-commercial (`CC BY-NC`) and copyleft (`GPL`) datasets are strictly excluded.

| File | Upstream Source | License | Contents & Usage |
|---|---|---|---|
| `traqmate_portland_lap.csv` | `djhedges/exit_speed` (`exit_speed/testdata/2019-08-18_Portland_CORRADO_DJ_R03_stripped.csv`) | **Apache-2.0** (`LICENSE-exit-speed-Apache2.txt`) | 95 s hot lap @ 20 Hz from a real VW Corrado racecar at Portland International Raceway (184 km/h, 1.38 g cornering, -0.98 g braking; `ax_g` sign normalized to ISO 8855). Validates G-G friction circle & trail-braking envelope. |
| `comma2k19_highway_sample.csv` | `commaai/comma2k19` (`Example_1/b0c9d2329ad1606b\|2018-08-02--08-34-47/40`) | **MIT** (`LICENSE-comma2k19-MIT.txt`) | 60 s real California highway CAN + IMU recording @ 20 Hz (speed, steering wheel angle, ISO yaw rate, accel). Replayed open-loop through Open-Grid to verify street-car on-center steering gain & yaw correlation. |
| `tumftm_rwd_lsd_mf52_ref.json` | `TUMFTM/Open-Car-Dynamics` (`OCD_Vehicle_RWD_LSD__PT1__DOUBLE_TRACK__MF52__DEFAULT.json`) | **Apache-2.0** (`LICENSE-tumftm-Apache2.txt`) | Published TUMFTM double-track RWD LSD + MF 5.2 racecar parameters (`m = 800 kg`, `C_L = -1.5`, full MF 5.2 tire set). Cross-checks high-downforce racecar cornering & speed-squared aero scaling. |
| `nhtsa_vrtc_envelopes.json` | NHTSA 49 CFR 571.126 / NCAP Fishhook (DOT HS 809 640) / VRTC J-Turn (DOT HS 810 686) | **US Gov Public Domain** | Standardized NHTSA dynamic rollover Fishhook (80.5 km/h) and 0.85 g J-Turn limit-handling envelopes. |
