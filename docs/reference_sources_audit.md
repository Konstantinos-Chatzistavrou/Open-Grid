# Open-Grid Reference Sources & Validation Audit Ledger

Every external dataset, government benchmark, tyre oracle, real telemetry trace, and vehicle catalog in Open-Grid is
programmatically verified in CI by `validation_p17_verify_all_sources` (`tools/validation/verify_all_sources.py`) and
`validation_p17_all_cars_epa_fuel_and_sources` (`core/tests/validation/val_p16_validation_closure.cpp`).

Last verified: 2026-12-22 (**30/30** source & license audits PASS, **0** failures).

## 1. Master Source Verification Ledger

| # | Dataset / Source | Path | Verified Items | License | Commercial Shipping Status | Automated Verification |
|---|---|---|---:|---|---|---|
| 1 | **US EPA Fuel Economy & Road-Load Catalog (MY 2000–2027)** | `data/validation/epa_fuel_catalog.json` + `epa_fuel_manifest.json` | **27,077** unique cars (105 makes, 28 model years) | US Gov Public Domain (17 U.S.C. §105) | Validation / future-car reference (safe) | SHA-256 manifest + per-row MPG/CO2 stoichiometry (`8887` gas / `10180` diesel g CO2/gal) + 25-car C++ sim fleet check |
| 2 | **US EPA SAE J2263 Coast-Down Road-Load** | `data/validation/epa_coastdown.json` | **2,816** vehicles | US Gov Public Domain | Validation / aero reference (safe) | Positive `F0/F1/F2` + C++ `validation_layer1_epa_coastdown` |
| 3 | **US EPA Final-Drive Certification Rows** | `data/powertrain/final-drives.json` | **1,699** configurations | US Gov Public Domain | Runtime / reference (safe) | `tools/physics/check_epa_rows.mjs` + `reference_data_epa_final_drives` |
| 4 | **MIT `comma2k19` Real California Highway CAN + IMU** | `data/validation/real_telemetry/comma2k19_highway_sample.csv` | **1,200** samples (60 s @ 20 Hz) | MIT | Validation (safe) | Monotonic timestamps, finite IMU/CAN + 3-channel 400 Hz open-loop replay (`yaw/ay/speed` RMS) |
| 5 | **Apache-2.0 Traqmate Portland Raceway Lap** | `data/validation/real_telemetry/traqmate_portland_lap.csv` | **1,900** samples (20 Hz racecar) | Apache-2.0 | Validation (safe) | Monotonic 20 Hz racecar G-G envelope (`validation_p9_traqmate_portland_gg`) |
| 6 | **Apache-2.0 TUMFTM Open-Car-Dynamics MF52** | `data/validation/real_telemetry/tumftm_rwd_lsd_mf52_ref.json` | **488** parameters (AV21 lineage) | Apache-2.0 | Validation (safe) | Double-track aero scaling oracle (`validation_p9_tumftm_mf52_oracle`) |
| 7 | **US Gov NHTSA NCAP Fishhook & VRTC J-Turn** | `data/validation/real_telemetry/nhtsa_vrtc_envelopes.json` | **2** regulatory test envelopes | US Gov Public Domain | Validation (safe) | `validation_p9_nhtsa_fishhook_jturn` (zero 2-wheel lift + 0.85 g J-Turn) |
| 8 | **MFeval 4.3.1 Golden Reference + OpenTIRE Oracle** | `data/validation/mf62/golden/*_mfeval.csv`, `tools/validation/opentire_oracle.py` | **3,144** golden cases (8 `.tir` sets) | BSD-3 + MIT | Validation (safe) | Finite `Fx/Fy/Mz` check + `0.00e+00` rel error in `validation_oracle_opentire` |
| 9 | **Project Chrono `.tir` Tyre Library** | `data/tires/*.tir` | **14** PAC2002/MF62 tyre files | BSD-3-Clause | Runtime / reference (safe) | `tire_library` + `tire_symmetry` (0.0000 N/Nm across 25 cars) |
| 10 | **Project Chrono 10 Layer 2 & Full Vehicle Models** | `data/reference/chrono-layer2/{iso4138_circle,transients}.json`, `data/reference/chrono-vehicles/`, `data/powertrain/reference-powertrains.json` | **546** Chrono files + **3** ISO 4138 circles + **880** 25 Hz transient waveform samples + **4** powertrains | BSD-3-Clause | Reference / validation (safe) | `check_chrono_vehicles.mjs`, `check_powertrain.mjs`, `layer2_chrono_iso4138`, `validation_layer2_chrono_transients_waveform` |
| 11 | **US Gov FMVSS 135 Braking Envelopes** | `data/physics/brakes-reference.json` | 49 CFR 571.135 envelope | US Gov Public Domain | Runtime / reference (safe) | `brake_reference.mjs` + `reference_data_fmvss_braking` + `adac_braking` |
| 12 | **US Gov NHTSA/VRTC Inertia & 2020 NCAP CG/SSF** | `data/physics/inertia-reference.json` | 12 SUVs + 9 modern NCAP cars | US Gov Public Domain | Runtime / reference (safe) | `inertia_reference.mjs` + `reference_data_nhtsa_tilt_table` + `reference_data_nhtsa_modern_cars` |
| 13 | **DrivAerNet++ / Energies 2022 Aero & NACA 824** | `data/physics/aero_reference.json`, `data/physics/airfoils.json` | **6** NACA profiles + CFD aero bands | CC BY 4.0 + Public Domain | Runtime / reference (safe) | `aero_check.mjs` + `reference_data_aero_forces` + `reference_data_aero_reference_bands` |
| 14 | **Zenodo Measured Engine Curve (Toyota 7A-FE)** | `data/physics/torque-reference.json` | Full-load measured dyno table | CC BY 4.0 | Runtime / reference (safe) | `torque_reference.mjs` + `reference_data_measured_engine_curve` |
| 15 | **Zenodo External Ice Tyre & VDyn Benchmarks** | `data/physics/external/MANIFEST.json` | **4** SHA-256 archived datasets | CC BY 4.0 | External validation (git-ignored) | SHA-256 verified by `verify_all_sources.py` & `fetch-data.mjs` |
| 16 | **TUMFTM Racetrack Database (5 Real Circuits)** | `data/validation/racetrack-database/`, `tracks-extra/` | **5** real circuit centrelines | **LGPL-3.0** | **Validation-only — strictly excluded from UE 5.8 staging** | Verified excluded from `RUNTIME_PATHS` in `tools/ue5/stage_ue5_data.mjs` |
| 17 | **GT3 Real Qualifying Lap References** | `data/physics/gt3-lap-references.json` | Spa & Brands Hatch GP GT3 refs | Public reference | Validation / calibration | `reference_data_real_tracks` |
| 18 | **Open-Grid 25 Shipped Cars & Asset Ledgers** | `data/cars/*.json`, `assets_source/masters/` | **25** shipped cars + kit/car ledgers | CC BY-NC 4.0 / CC0 / CC BY | Shipping runtime | `validate_mod.mjs` + `check_licences.mjs` |
| 19 | **DrivAerML Hybrid RANS-LES CFD Aero Table** | `data/validation/external_benchmarks/drivaerml_500_aero.json` | **484** RANS-LES CFD runs | **CC BY-SA 4.0** | **Validation-only — strictly excluded from UE 5.8 staging** | `validation_p20_drivaerml_loughborough_aero` + `verify_all_sources.py` |
| 20 | **Loughborough 25%-Scale DrivAer Wind Tunnel** | `data/validation/external_benchmarks/loughborough_drivaer_wind_tunnel.json` | **24** wind-tunnel balance runs (Estate/Fastback/Notchback) | **CC BY-NC 4.0** | **Validation-only — strictly excluded from UE 5.8 staging** | `validation_p20_drivaerml_loughborough_aero` + `verify_all_sources.py` |
| 21 | **US DOE NREL FASTSim / Argonne D3 Powertrains** | `data/validation/external_benchmarks/nrel_fastsim_dyno_powertrains.json` | **10** ICE & EV chassis-dyno efficiency curves | **Apache-2.0** | Validation / reference (safe) | `validation_p20_nrel_argonne_dyno_powertrains` + `verify_all_sources.py` |
| 22 | **Stanford Corvette Grand Sport PBIR + VeMo 250 km/h Extract** | `data/validation/external_benchmarks/{stanford_corvette_grandsport_20hz,vemo_highspeed_20hz_segment}.csv` | **1,182 + 800** 20 Hz track telemetry rows (data only, zero AGPL code) | **Validation-only** | **Validation-only — strictly excluded from UE 5.8 staging** | `validation_p20_stanford_vemo_highspeed_delta` + `verify_all_sources.py` |
| 23 | **Zenodo 17232645 (Tan & Foo 2025) ISO 8608 Suspension** | `data/validation/external_benchmarks/zenodo_17232645_iso8608_suspension.json` | **5** ISO 8608 classes (A–E) + 200 m road profiles | **CC BY 4.0** | **Validation-only — strictly excluded from UE 5.8 staging** | `validation_p21_zenodo17232645_iso8608_suspension` + `verify_all_sources.py` |
| 24 | **TUM CommonRoad Vehicle Models v3.0.2** | `data/validation/external_benchmarks/commonroad_tum_vehicles.json` | **3** peer-reviewed multi-body cars (Escort, BMW 320i, Vanagon) | **BSD-3-Clause** | Validation / reference (safe) | `validation_p21_commonroad_dixon_kc_audit` + `verify_all_sources.py` |
| 25 | **TUMFTM `TAM__long_acc_control`** | `data/validation/external_benchmarks/tumftm_tam_racecar.json` | **6** Indy Autonomous / A2RL racecar configs | **Apache-2.0** | Validation / reference (safe) | `validation_p21_commonroad_dixon_kc_audit` + `verify_all_sources.py` |
| 26 | **ETH Zurich AMZ 2017 Kistler Correvit SFII Optical Beta** | `data/validation/external_benchmarks/amz_correvit_optical_sideslip_20hz.csv` | **1,457** 20 Hz optical sideslip (`β`) + SBG IMU rows (data only, zero GPL code) | **Validation-only** | **Validation-only — strictly excluded from UE 5.8 staging** | `validation_p21_amz_correvit_optical_sideslip` + `verify_all_sources.py` |

## 2. How to Use the 27,077-Car EPA Fuel & Road-Load Catalog for Future Cars

When adding any new real-world class car to Open-Grid, query `data/validation/epa_fuel_catalog.json` (covering **MY 2000–2027**, **105 makes**, including Corvette, Porsche 911, Ferrari, Lamborghini, McLaren, Bugatti, Nissan GT-R, Toyota Supra, Honda Civic Type R, VW Golf GTI/R, Mazda MX-5, BMW M, AMG, Audi RS, Mustang, Camaro, and Viper):

- Columns: `["year","make","model","fuel","hp","disp_l","cyl","drive","trans","gears","mass_kg","axle_ratio","ftp_mpg","hwy_mpg","us06_mpg","comb_mpg","co2_hwy_g_mi","f0_n","f1_ns_m","f2_ns2_m2"]`
- Regenerate or add future EPA model years at any time:
  ```sh
  python3 tools/physics/import_epa_fuel_catalog.py
  python3 tools/validation/verify_all_sources.py
  ```

## 3. All 25 Shipped Cars vs Real EPA Highway Fuel Envelopes (400 Hz C++ Simulation)

Every car in `data/cars/` is driven at steady 65 mph (`29.06 m/s`) in top gear by `validation_p17_all_cars_epa_fuel_and_sources` and checked against the real US EPA power-class highway MPG envelope (`<220 kW` p5–p95 `25.1–56.9 MPG`, `220–418 kW` `22.7–43.0 MPG`, `>418 kW` `19.3–32.5 MPG`):

- **25 / 25 cars PASS** (`<350 kW` fleet average **35.7 MPG** vs `>460 kW` supercars average **33.0 MPG**; high-downforce `Tornado GT3` wing drag drops highway cruise to **25.5 MPG / 9.23 L/100 km**).

## 4. Isolation & Non-Ingested External Datasets Policy

Open-Grid's engine code (`core/`) is **Apache-2.0** with **zero GPL/AGPL source code** anywhere in the repository. Validation-only third-party benchmarks (`data/validation/`, including LGPL-3.0 TUMFTM tracks, CC BY-SA DrivAerML, CC BY-NC Loughborough wind-tunnel CSVs, and VeMo telemetry extracts) are **strictly excluded from `tools/ue5/stage_ue5_data.mjs` (`ALLOWLIST`)** so they never enter Unreal Engine 5.8 or shipping runtime builds — enforced automatically on every push by `verify_all_sources.py`.

| Dataset | Source | Status | Policy Note |
|---|---|---|---|
| **DrivAerML (`neashton/drivaerml`)** | HuggingFace (`CC BY-SA 4.0`) | **Ingested (validation-only)** | 484 RANS-LES CFD force/geo rows in `data/validation/external_benchmarks/`; excluded from UE 5.8 staging |
| **Loughborough DrivAer Wind Tunnel (`12881213`)** | Figshare (`CC BY-NC 4.0`) | **Ingested (validation-only)** | 24 physical wind-tunnel balance runs in `data/validation/external_benchmarks/`; excluded from UE 5.8 staging |
| **US DOE NREL FASTSim / Argonne D3** | `github.com/NREL/fastsim` (`Apache-2.0`) | **Ingested** | 10 DOE/Argonne-calibrated ICE & EV dyno efficiency models |
| **Stanford Corvette GS + VeMo Telemetry** | `purl.stanford.edu/yf219gg2055` & `VeMo/dataset/` | **Ingested (validation-only, data only)** | Raw telemetry CSV extracts only — **zero AGPL source code**; strictly excluded from UE 5.8 staging |
| **RACECAR (Indy Autonomous Challenge)** | IAC / ROS2 (NC) | **Not ingested** | Oval Indy open-wheel dataset — outside Open-Grid street/GT3 vehicle scope |
| **DrivAerNet++ HF raw 3D meshes** | `MoElrefaie/DrivAerNet` (`CC BY-NC 4.0`) | **Not ingested** | Multi-TB 3D meshes unnecessary; `aero_reference.json` already cites CC BY 4.0 paper summary bands |
