# OpenGrid MoTeC i2 Pro (.ld) Telemetry Audit

- **Binary file:** `opengrid_audit_run.ld` (17,745,698 bytes, **112 channels**)
- **Vehicle / Venue:** Tornado GT3 @ Test Track

| Race-Engineer Metric | Measured Value | Target / Sanity Check |
|---|---:|---|
| MoTeC Channels Parsed | **112** | 112 pro telemetry channels |
| Peak Speed | **236.3 km/h** | Dynamic acceleration & braking sweep |
| Peak Lateral G | **1.54 g** | Realistic cornering envelope |
| Peak Braking G | **1.61 g** | Threshold braking deceleration |
| Damper Vel Near-Zero (`|v| < 25 mm/s`) | **97.4%** | Bell-shaped centered ride histogram |
| Damper Bump / Rebound Split | **18.2% / 20.2%** | Balanced rebound/compression symmetry |
| Max 4-Corner Tyre Inner-vs-Outer Spread | **19.2 °C** | Realistic 3-rib camber thermal gradient |
| Peak FL Brake Disc Temp | **324 °C** | Active thermal braking window |

## Visual Plots
- [damper_histogram_fl.svg](damper_histogram_fl.svg)
- [gg_diagram.svg](gg_diagram.svg)
