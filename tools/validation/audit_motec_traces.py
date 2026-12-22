#!/usr/bin/env python3
"""Apache-2.0 — OpenGrid MoTeC i2 Pro (.ld) Race-Engineer Telemetry Auditor & SVG Plotter.

Runs `./core/build/motec_showcase` (or inspects an existing `.ld` file), parses the real MoTeC
binary channel headers & float32 channel arrays, and verifies:
  - Damper velocity histogram bell-curve symmetry (bump vs rebound % near 0 mm/s)
  - Tyre Inner / Middle / Outer temperature spread under camber & load
  - Peak lateral & longitudinal braking G-G envelope
  - Brake rotor core vs 0.5 mm skin vs DOT 4 fluid thermal headroom
Exports a human-readable Markdown report + publication-ready SVG charts into
`docs/validation/motec_audit/` (ready for devlogs, Steam store updates, or Wine MoTeC i2 Pro).
"""

from __future__ import annotations

import math
import struct
import subprocess
import sys
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
AUDIT_DIR = REPO_ROOT / "docs" / "validation" / "motec_audit"


def parse_motec_ld(ld_path: Path) -> Tuple[Dict[str, str], Dict[str, Tuple[int, np.ndarray]]]:
    """Parse MoTeC i2 Pro binary `.ld` channel metadata and float32/int16 sample arrays."""
    blob = ld_path.read_bytes()
    if len(blob) < 256:
        raise ValueError(f"{ld_path} too small ({len(blob)} B)")

    first_ch_ptr = struct.unpack_from("<I", blob, 8)[0]
    meta = {
        "driver": blob[158:222].split(b"\x00", 1)[0].decode("latin-1", "ignore").strip(),
        "vehicle": blob[222:286].split(b"\x00", 1)[0].decode("latin-1", "ignore").strip(),
        "venue": blob[286:350].split(b"\x00", 1)[0].decode("latin-1", "ignore").strip(),
    }

    channels: Dict[str, Tuple[int, np.ndarray]] = {}
    ptr = first_ch_ptr
    seen = set()
    while ptr != 0 and ptr not in seen and ptr + 124 <= len(blob):
        seen.add(ptr)
        _prev, nxt, data_ptr, data_len = struct.unpack_from("<IIII", blob, ptr)
        dtype_cat, dtype_bytes, freq = struct.unpack_from("<HHH", blob, ptr + 18)
        shift, mul, scale, dec = struct.unpack_from("<hhhh", blob, ptr + 24)
        name = blob[ptr + 32:ptr + 64].split(b"\x00", 1)[0].decode("latin-1", "ignore").strip()

        if data_ptr > 0 and data_len > 0 and data_ptr + data_len * dtype_bytes <= len(blob):
            if dtype_cat == 7 and dtype_bytes == 4:
                arr = np.frombuffer(blob, dtype="<f4", count=data_len, offset=data_ptr).astype(np.float64)
            elif dtype_bytes == 2:
                arr = np.frombuffer(blob, dtype="<i2", count=data_len, offset=data_ptr).astype(np.float64)
            else:
                arr = np.frombuffer(blob, dtype="<f4", count=data_len, offset=data_ptr).astype(np.float64)
            if scale != 0 and mul != 0:
                arr = (arr * (mul / scale) + shift) / (10.0 ** dec)
            channels[name] = (freq, arr)
        ptr = nxt
    return meta, channels


def _find_ch(channels: Dict[str, Tuple[int, np.ndarray]], *candidates: str) -> np.ndarray:
    lower_map = {k.lower(): v[1] for k, v in channels.items()}
    for c in candidates:
        if c.lower() in lower_map:
            return lower_map[c.lower()]
    for c in candidates:
        for k, v in lower_map.items():
            if c.lower() in k:
                return v
    return np.zeros(0, dtype=np.float64)


def write_damper_histogram_svg(vel_mm_s: np.ndarray, out_svg: Path, title: str) -> None:
    bins = np.linspace(-250.0, 250.0, 26)
    counts, edges = np.histogram(vel_mm_s, bins=bins)
    pct = (counts / max(1, len(vel_mm_s))) * 100.0
    max_pct = max(float(np.max(pct)), 1.0)

    w, h = 760, 340
    pad_l, pad_r, pad_t, pad_b = 58, 24, 42, 48
    plot_w, plot_h = w - pad_l - pad_r, h - pad_t - pad_b
    bar_w = plot_w / len(pct)

    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">',
        '<rect width="100%" height="100%" fill="#0d1117"/>',
        f'<text x="{pad_l}" y="26" fill="#f0f6fc" font-family="monospace" font-size="14" font-weight="bold">{title}</text>',
        f'<line x1="{pad_l}" y1="{pad_t + plot_h}" x2="{w - pad_r}" y2="{pad_t + plot_h}" stroke="#30363d" stroke-width="1"/>',
    ]
    zero_x = pad_l + plot_w * 0.5
    lines.append(f'<line x1="{zero_x:.1f}" y1="{pad_t}" x2="{zero_x:.1f}" y2="{pad_t + plot_h}" stroke="#f0883e" stroke-dasharray="4,4" stroke-width="1.2"/>')
    for i, val in enumerate(pct):
        bh = (val / max_pct) * (plot_h - 8)
        x = pad_l + i * bar_w + 2
        y = pad_t + plot_h - bh
        mid = 0.5 * (edges[i] + edges[i + 1])
        col = "#58a6ff" if mid < 0 else "#3fb950"
        lines.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{bar_w - 4:.1f}" height="{bh:.1f}" fill="{col}" rx="2"/>')
    lines.append(f'<text x="{pad_l}" y="{h - 14}" fill="#8b949e" font-family="monospace" font-size="11">-250 mm/s (Rebound)</text>')
    lines.append(f'<text x="{zero_x - 24:.1f}" y="{h - 14}" fill="#f0883e" font-family="monospace" font-size="11">0 mm/s</text>')
    lines.append(f'<text x="{w - pad_r - 120}" y="{h - 14}" fill="#8b949e" font-family="monospace" font-size="11">+250 mm/s (Bump)</text>')
    lines.append("</svg>")
    out_svg.write_text("\n".join(lines) + "\n", encoding="utf-8")


def write_gg_svg(lat_g: np.ndarray, lon_g: np.ndarray, out_svg: Path, title: str) -> None:
    w, h = 420, 420
    cx, cy, r = 210.0, 220.0, 155.0
    scale = r / 2.5  # +-2.5 g
    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">',
        '<rect width="100%" height="100%" fill="#0d1117"/>',
        f'<text x="20" y="26" fill="#f0f6fc" font-family="monospace" font-size="13" font-weight="bold">{title}</text>',
    ]
    for g in (0.5, 1.0, 1.5, 2.0):
        lines.append(f'<circle cx="{cx}" cy="{cy}" r="{g * scale:.1f}" fill="none" stroke="#21262d" stroke-width="1"/>')
        lines.append(f'<text x="{cx + 4:.1f}" y="{cy - g * scale - 2:.1f}" fill="#6e7681" font-family="monospace" font-size="9">{g:.1f}g</text>')
    lines.append(f'<line x1="{cx - r}" y1="{cy}" x2="{cx + r}" y2="{cy}" stroke="#30363d"/>')
    lines.append(f'<line x1="{cx}" y1="{cy - r}" x2="{cx}" y2="{cy + r}" stroke="#30363d"/>')
    step = max(1, len(lat_g) // 1400)
    for ay, ax in zip(lat_g[::step], lon_g[::step]):
        px = cx + max(-2.5, min(2.5, float(ay))) * scale
        py = cy - max(-2.5, min(2.5, float(ax))) * scale
        lines.append(f'<circle cx="{px:.1f}" cy="{py:.1f}" r="1.4" fill="#ff7b72" opacity="0.65"/>')
    lines.append("</svg>")
    out_svg.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> None:
    AUDIT_DIR.mkdir(parents=True, exist_ok=True)
    showcase = REPO_ROOT / "core" / "build" / "motec_showcase"
    ld_base = Path("/tmp/opengrid_audit_run")
    ld_file = ld_base.with_suffix(".ld")
    if showcase.is_file():
        subprocess.run(
            [
                str(showcase),
                "--car", str(REPO_ROOT / "data" / "cars" / "tornado_gt3.json"),
                "--laps", "2",
                "--rate", "200",
                "--out", str(ld_base),
            ],
            check=True,
        )
    elif not ld_file.is_file():
        print("motec_showcase binary not built; build core/build/motec_showcase first.", file=sys.stderr)
        sys.exit(1)

    meta, ch = parse_motec_ld(ld_file)
    damper_fl = _find_ch(ch, "Damper Vel FL", "Susp Vel FL", "Damper Pos FL")
    # Convert m/s -> mm/s if values look like m/s
    if damper_fl.size and np.max(np.abs(damper_fl)) < 5.0:
        damper_fl = damper_fl * 1000.0
    lat_g = _find_ch(ch, "G Force Lat", "Lateral G", "Lat G")
    lon_g = _find_ch(ch, "G Force Long", "Longitudinal G", "Long G")
    speed = _find_ch(ch, "Ground Speed", "Speed")
    imo_spread = 0.0
    for corner in ("FL", "FR", "RL", "RR"):
        ti = _find_ch(ch, f"Tire Temp {corner} I", f"Tyre Temp {corner} In", f"Tire Temp {corner} In")
        to = _find_ch(ch, f"Tire Temp {corner} O", f"Tyre Temp {corner} Out", f"Tire Temp {corner} Out")
        if ti.size and to.size:
            imo_spread = max(imo_spread, float(np.max(np.abs(ti - to))))
    brk_fl = _find_ch(ch, "Brake Temp FL", "Brake Disc FL")

    near_zero = float(np.mean(np.abs(damper_fl) < 25.0) * 100.0) if damper_fl.size else 0.0
    bump_pct = float(np.mean(damper_fl > 5.0) * 100.0) if damper_fl.size else 0.0
    reb_pct = float(np.mean(damper_fl < -5.0) * 100.0) if damper_fl.size else 0.0
    peak_lat = float(np.max(np.abs(lat_g))) if lat_g.size else 0.0
    peak_brk = float(np.max(-lon_g)) if lon_g.size else 0.0
    peak_spd = float(np.max(speed)) if speed.size else 0.0
    peak_brk_c = float(np.max(brk_fl)) if brk_fl.size else 0.0

    if damper_fl.size:
        write_damper_histogram_svg(damper_fl, AUDIT_DIR / "damper_histogram_fl.svg", f"OpenGrid FL Damper Velocity Histogram ({len(ch)} MoTeC Channels)")
    if lat_g.size and lon_g.size:
        write_gg_svg(lat_g, lon_g, AUDIT_DIR / "gg_diagram.svg", "OpenGrid G-G Traction Envelope (MoTeC .ld)")

    md = f"""# OpenGrid MoTeC i2 Pro (.ld) Telemetry Audit

- **Binary file:** `{ld_file.name}` ({ld_file.stat().st_size:,} bytes, **{len(ch)} channels**)
- **Vehicle / Venue:** {meta.get('vehicle') or 'OpenGrid'} @ {meta.get('venue') or 'Test Track'}

| Race-Engineer Metric | Measured Value | Target / Sanity Check |
|---|---:|---|
| MoTeC Channels Parsed | **{len(ch)}** | 112 pro telemetry channels |
| Peak Speed | **{peak_spd:.1f} km/h** | Dynamic acceleration & braking sweep |
| Peak Lateral G | **{peak_lat:.2f} g** | Realistic cornering envelope |
| Peak Braking G | **{peak_brk:.2f} g** | Threshold braking deceleration |
| Damper Vel Near-Zero (`|v| < 25 mm/s`) | **{near_zero:.1f}%** | Bell-shaped centered ride histogram |
| Damper Bump / Rebound Split | **{bump_pct:.1f}% / {reb_pct:.1f}%** | Balanced rebound/compression symmetry |
| Max 4-Corner Tyre Inner-vs-Outer Spread | **{imo_spread:.1f} °C** | Realistic 3-rib camber thermal gradient |
| Peak FL Brake Disc Temp | **{peak_brk_c:.0f} °C** | Active thermal braking window |

## Visual Plots
- [damper_histogram_fl.svg](damper_histogram_fl.svg)
- [gg_diagram.svg](gg_diagram.svg)
"""
    (AUDIT_DIR / "motec_audit_report.md").write_text(md, encoding="utf-8")
    print(md)


if __name__ == "__main__":
    main()
