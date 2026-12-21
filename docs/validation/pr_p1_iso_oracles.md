# PR-P1: Automated ISO / FMVSS Manoeuvre Suite & Sim-to-Sim Oracles

All suites run headlessly at **400 Hz** (`dt = 0.0025 s`) via `ctest` (`rs_validation`) and export structured JSON summaries plus CSV and MoTeC `.ld`/`.ldx` telemetry logs into `core/build/validation_out/`.

---

## 1. Registered `PR-P1` CTest Suites (8 New, 12 Total `validation_*` Tests)

| CTest Name | Standard / Oracle | Key Baseline Results (Unmodified `core/` @ 400 Hz) |
| :--- | :--- | :--- |
| `validation_iso4138_circle_and_bump` | **ISO 4138** ($R = 100\text{ m}$, $R^2 \ge 0.98$) + Symmetric & $45^\circ$ Angled Speed-Bump | `Vela GT`: $K_{us} = 1.94^\circ/\text{g}$ ($R^2 = 0.9946$), Roll $= 1.09^\circ/\text{g}$ ($R^2 = 0.9996$), $a_{y,\max} = 1.008\text{ g}$. $45^\circ$ bump ($h=55\text{ mm}$): roll rate $34.1^\circ/\text{s}$ & twist $0.355^\circ$ vs $9.9^\circ/\text{s}$ & $0.136^\circ$ symmetric. |
| `validation_iso7401_transient_freq` | **ISO 7401** Step Steer, Pulse Steer & Bode Sweep ($0.25\text{–}3.0\text{ Hz}$) | Step ($0.40\text{ g}$, $100\text{ km/h}$): $T_r = 0.130\text{ s}$, $T_{ay} = 0.257\text{ s}$, $U_r = 8.1\%$, $\zeta = 0.625$. Pulse residual @ 1 s: `0.003%`. Bode: peak yaw gain $5.32\text{ s}^{-1}$ @ $1.0\text{ Hz} \to 3.58\text{ s}^{-1}$ @ $3.0\text{ Hz}$; yaw phase lag $-4.7^\circ \to -72.9^\circ$. |
| `validation_iso7975_and_9816` | **ISO 7975** Braking in a Turn & **ISO 9816** Throttle Release in a Turn | ISO 7975 ($0.50\text{ g}$ turn + $0.50\text{ g}$ brake): $\beta(1\text{ s}) = -0.74^\circ$ (ABS+ESC) / $-0.85^\circ$ (ABS-only). ISO 9816 (3rd gear lift): engine-brake decel $0.088\text{ g}$ (Vela LSD) / $0.071\text{ g}$ (Mistra FWD), curvature tuck-in $1.09\text{–}1.14\times$, $|\beta| < 0.9^\circ$. |
| `validation_iso13674_on_center` | **ISO 13674-1** Weave ($0.20\text{ Hz}$, $\pm 0.20\text{ g}$) & **ISO 13674-2** Transition | Steer sensitivity $1.72\text{ g}/100^\circ$, torque gradient $18.2\text{ Nm/g}$, torque hysteresis $0.82\text{ Nm}$, angle hysteresis $2.74^\circ$, lag $94.4\text{ ms}$; monotonic transition effort $2.01 \to 3.47\text{ Nm}$. |
| `validation_iso3888_and_fmvss` | **ISO 3888-2** Moose Test + **FMVSS 126** Sine-with-Dwell + **FMVSS 135** Dry/Wet Braking | Moose Test: Vela GT clears `72` & `77 km/h` (`+2.6 / +4.1 cm`), Mistra clears `72 km/h` (`+2.6 cm`). FMVSS 126 ESC ON: `0.0%` @ $1.0\text{ s}$ ($\le 35\%$), `0.0%` @ $1.75\text{ s}$ ($\le 20\%$), $3.90\text{ m}$ @ $1.07\text{ s}$ ($\ge 1.83\text{ m}$); ESC OFF spins (`105.7%` / `118.4%`). FMVSS 135 ($100\text{ km/h}$): Dry ABS `34.70 m` (`1.13 g`, zero lockup $>15\text{ km/h}$) vs locked `53.28 m`; Wet ABS `45.89 m` (`0.86 g`, zero lockup $>15\text{ km/h}$). |
| `validation_iso8608_ride` | **ISO 8608** Class A–E & **ISO 2631-4** $W_k$ Ride Comfort ($80\text{ km/h}$, 2-DOF unsprung ON) | Monotonic $\sim 2\times$/class scaling: $a_{z,\text{rms}} = 0.50 \to 0.92 \to 1.88 \to 3.61 \to 6.70\text{ m/s}^2$; $W_k\text{-RMS} = 0.37 \to 0.67 \to 1.33 \to 2.57 \to 4.53\text{ m/s}^2$; $\text{DLC} = 0.094 \to 0.158 \to 0.327 \to 0.646 \to 1.189$. |
| `validation_oracle_opentire` | **OpenTire (MIT)** / **MFeval (BSD-3)** Tire Force Oracles | `rs::mf62` matches all 4 BSD-3 MFeval golden CSVs (`audi_pac2002`, `mf52`, `mf61`, `mf62`) to $\le 4.3 \times 10^{-15}$ max rel error. Hot-loop `rs::magic_formula` vs exact PAC2002 oracle: `pac2002_205_60R15` (`0.00% Fx / 0.00% Fy / 4.87% Comb`), `audi_245_40R18` (`2.95% / 5.13% / 2.03%`), `feda_335_65R22_5` (`0.00% / 1.69% / 6.43%`). Optional live `OpenTirePython` CLI wrapper added at `tools/validation/opentire_oracle.py`. |
| `validation_oracle_chrono` | **Project Chrono (BSD-3)** Matched-Chassis Oracle (`Audi`, `HMMWV`, `Patrol`, `FED-Alpha`) | All 4 Chrono chassis (`1661 kg` Audi, `2568 kg` HMMWV, `2482 kg` Patrol, `6800 kg` FED-Alpha on `feda_335_65R22_5_60psi_pac2002.tir`) settle to `1.000x` weight, match analytical 2-DOF bicycle steady yaw gain (`0.78x–0.92x`), and produce physically bounded ABS peak braking (`0.67–1.13 g`). |

---

## 2. Telemetry Artifacts Exported by `rs_validation`

* **CSV:** `iso4138_vela_gt.csv`, `iso7401_step_vela_gt.csv`, `iso9816_vela_gt.csv`, `iso13674_weave_vela_gt.csv`, `fmvss126_vela_gt.csv`, `iso8608_classC_vela_gt.csv`, `oracle_tire_sweep.csv`
* **MoTeC i2 Pro (`.ld` + `.ldx`):** `iso4138_vela_gt.{ld,ldx}`, `fmvss126_vela_gt.{ld,ldx}`
* **JSON:** `iso4138_summary.json`, `iso7401_freq_response.json`, `iso7975_9816_summary.json`, `iso13674_on_center.json`, `iso3888_fmvss_summary.json`, `iso8608_ride_summary.json`, `oracle_tire_comparison.json`, `oracle_chrono_comparison.json`
