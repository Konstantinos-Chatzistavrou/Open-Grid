# Credits

Third-party material in this repository. The credits for the cars, cities, sounds and other art of the game are in the `CREDITS.md` of the older versions that contain them.

## Routes
- `data/tracks/nyc_route.json`: street line from (c) OpenStreetMap contributors, Open Database Licence 1.0 (ODbL), https://www.openstreetmap.org/copyright.

## Software in this repository
- **Engine Simulator (`engine-sim`)**, **Simple 2D Constraint Solver (`simple-2d-constraint-solver`)**, and **`csv-io`**
  by AngeTheGreat (Ange Yaghi), https://github.com/ange-yaghi/engine-sim, licensed under the MIT License
  (Copyright 2022 AngeTheGreat / Ange Yaghi; full MIT licence texts preserved in
  `core/third_party/engine_sim/LICENSE`, `core/third_party/engine_sim/LICENSE-scs`, and
  `core/third_party/engine_sim/LICENSE-csv`).
  Vendored in `core/third_party/engine_sim/` and extended by `core/src/engine_audio.cpp`.
- **JSON for Modern C++** (`core/third_party/nlohmann/`) by Niels Lohmann, MIT.

No car here represents or is endorsed by a real manufacturer. Real car names in the tests and documents only say which published measurements a number is compared with.

## Tyre data
- **Fitted Magic Formula tyre, 245/40 R18** (PAC2002 property file `audi_Pac02Tire.tir`), from Project Chrono
  (https://github.com/projectchrono/chrono, `data/vehicle/audi/json/`), Copyright (c) 2016, Project Chrono Development
  Team, BSD-3-Clause (`data/tires/LICENSE-projectchrono.txt`). Stored unchanged as `data/tires/audi_245_40R18_pac2002.tir`;
  converted into every car's tyre curves by `tools/tir2car.mjs` (sign conventions changed to ours, left-tyre-only and
  mirror-asymmetric terms zeroed, peak friction and stiffness scaled per car).
- **Magic Formula 5.2 / 6.1 / 6.2 tyre evaluator**: `core/src/mf62.cpp` implements the equations of H. B. Pacejka, *Tire and Vehicle Dynamics*, 3rd ed. revised (Elsevier 2012), and of I. J. M. Besselink, A. J. C. Schmeitz,
  H. B. Pacejka, "An improved Magic Formula/Swift tyre model that can handle inflation pressure changes", Vehicle System Dynamics 48 (2010) 337-352, with the TNO-solver corrections of **MFeval** (Marco Furlan Tassara,
  BSD-3-Clause, https://mfeval.wordpress.com/; MATLAB source vendored unmodified in `tools/validation/mfeval/` as the validation reference). Cross-referenced against "MFeval.jl - High-Performance Pacejka Magic Formula
  Tyre Model Implementation" (MIT, https://github.com/matheusft/MFeval_julia). Notices in `LICENSING.md`; details and status in `docs/mf62.md`.
- **Reference vehicle parameters** (Audi sedan: 1550 kg, inertia, 2.776 m wheelbase, 245/40R18 tyre, engine torque map,
  brakes; G500 SUV: 2354 kg, inertia, 2.85 m wheelbase, tyre/suspension data), from Project Chrono
  (https://github.com/projectchrono/chrono/tree/e166f3e5a1383741e86cf1e195a46eba4a66473d/data/vehicle), Copyright (c) 2016,
  Project Chrono Development Team, BSD-3-Clause. Extracted to `data/reference/chrono/` with the source commit recorded;
- **Project Chrono vehicle data, complete**: the 531 numeric JSON and 15 `.tir` files of `data/vehicle` at the same pinned commit, stored
  unchanged in `data/reference/chrono-vehicles/` (manifest of git blob shas, `LICENSE-projectchrono.txt`), Copyright (c) 2016, Project
  Chrono Development Team, BSD-3-Clause. Used for the engine-map and tyre validation; inventory and known defects in docs/chrono-data.md.
  see `docs/physics-data-sources.md` for how the data may be used and what must not be imported.
- MF 6.1 inflation-pressure and turn-slip coefficients: generic published values from H. B. Pacejka, *Tire and Vehicle
  Dynamics*, 3rd ed. (Table 4.2 example tyre, and the MF 6.1 defaults).
- **Additional tyre sets** (2026-11-24), same Project Chrono source and BSD-3-Clause licence: FEDA 335/65 R22.5
  at **60 psi** (filling the 40/70/95 series), **Polaris** UTV, **city bus** 318/80 (35 kN nominal) and **UAZ van**
  225/75. Stored unchanged in `data/tires/`; see `data/tires/CATALOG.md` for the file-to-upstream table.

## Physics reference data
- **Powertrain reference set** (`data/powertrain/`): engine torque maps and gearboxes from Project Chrono vehicle
  JSON (BSD-3-Clause, commit `e166f3e5`, source files stored verbatim under `data/powertrain/source/`); final-drive
  ratios extracted from US EPA test-car certification CSVs (public domain, 17 USC §105). The Chrono maps are
  simplified reference data, not measured dyno curves.
- **Aerodynamic references** (`data/physics/aero_reference.json`): DrivAer Cd values from Elrefaie et al.,
  arXiv:2406.09624 (CC BY 4.0); NACA 0012 coefficients from Abbott & von Doenhoff, NACA Report 824 (public domain);
  Ahmed body 25° Cd cited from Ahmed (1984, SAE 840300) as a fact only.
- **Measured engine curve** (`data/physics/torque-reference.json`): Dolor & Temabor, "Design, Fabrication, and
  Performance Evaluation of a Locally Developed Automotive Engine Test Bed…", Zenodo DOI 10.5281/zenodo.23856320,
  **CC BY 4.0** — one measured Toyota 7A-FE 1.8 L full-load curve, stored verbatim with the paper's own caveat.
- **CG and inertia reference** (`data/physics/inertia-reference.json`): measured values for the 1994/1996 Isuzu
  Trooper and 1996 Acura SLX published by NHTSA/VRTC in the Federal Register 62 FR 40611–40612 (29 July 1997),
  a US Government work in the public domain. Nine modern (2019-2021) measured vehicles come from the NHTSA 2020 NCAP
  Static Stability Factor report, docket NHTSA-2001-9663-0497, a US Government work in a federal docket (confirm
  contractor status before commercial redistribution); it publishes CG height and SSF, not moments of inertia.
- **Aerodynamic axle balance** (`data/physics/aero_reference.json`): Piechna, *Energies* 2022, 15, 5543,
  Table 4, **CC BY 4.0** — CFD/FSI values for a DrivAer-type covered-wheel car, explicitly not measured.
- **Braking envelope** (`data/physics/brakes-reference.json`): 49 CFR 571.135 (FMVSS 135), US Government work,
  public domain.
- **NACA 4-digit airfoil sections** (`data/physics/airfoils.json`): geometry from the published NACA definition in
  Abbott & von Doenhoff, *Theory of Wing Sections* (NACA Report 824, 1945), a US Government work in the public
  domain. Generated by `tools/physics/naca.mjs`; `cd0Estimate` values are estimates, not measurements.
- **Validation track geometry** (`data/validation/racetrack-database/`, Monza and Brands Hatch CSV):
  from TUMFTM/racetrack-database, © TUMFTM contributors, **GNU Lesser General Public License v3.0** (full text in that
  folder's `LICENSE`, provenance in `SOURCE.md`). Stored unmodified as separate data files; it is third-party
  material, **not** covered by this project's CC BY-NC 4.0 licence, and any redistribution must keep the LGPL notice
  and make the corresponding source available. It is used for validation only and is not linked into the engine.
- **CC BY 4.0 measurement datasets** (tyre tests on ice, four-post rig accelerations, vehicle-dynamics benchmark)
  are fetched on demand by `tools/physics/fetch-data.mjs` into a git-ignored directory, with URLs and sha256 in
  `data/physics/external/MANIFEST.json`; attribution and licence notes in `docs/physics-data.md`.
