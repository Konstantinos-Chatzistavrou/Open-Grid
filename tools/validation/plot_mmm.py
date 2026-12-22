#!/usr/bin/env python3
"""
Zero-dependency Milliken Moment Method (MMM) SVG Diagram Plotter.

Reads an Open-Grid MMM CSV (beta_deg, delta_deg, ay_g, yaw_moment_nm, cn_norm, ...)
and generates a clean, publication-grade SVG plot of constant-beta and constant-delta
curves on the (Ay [g], C_N) plane — the classic Milliken RCVD Ch. 6 diagram.

Usage:
  python3 tools/validation/plot_mmm.py core/build/validation_out/mmm_vela_gt.csv --title "Vela GT MMM @ 30 m/s"
"""

import argparse
import csv
import pathlib
from collections import defaultdict


def render_mmm_svg(csv_path: pathlib.Path, out_svg: pathlib.Path, title: str) -> None:
    rows = []
    with csv_path.open("r", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            rows.append({
                "beta": float(r["beta_deg"]),
                "delta": float(r["delta_deg"]),
                "ay": float(r["ay_g"]),
                "cn": float(r["cn_norm"]),
            })
    if not rows:
        raise ValueError(f"No rows in {csv_path}")

    by_beta = defaultdict(list)
    by_delta = defaultdict(list)
    for r in rows:
        by_beta[r["beta"]].append(r)
        by_delta[r["delta"]].append(r)

    max_ay = max(1.0, max(abs(r["ay"]) for r in rows) * 1.12)
    max_cn = max(0.05, max(abs(r["cn"]) for r in rows) * 1.15)

    w, h = 900, 620
    pad_l, pad_r, pad_t, pad_b = 78, 36, 54, 62
    pw, ph = w - pad_l - pad_r, h - pad_t - pad_b

    def sx(ay: float) -> float:
        return pad_l + (ay + max_ay) / (2.0 * max_ay) * pw

    def sy(cn: float) -> float:
        return pad_t + (max_cn - cn) / (2.0 * max_cn) * ph

    svg = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">',
        '<rect width="100%" height="100%" fill="#0f131a"/>',
        f'<text x="{w/2:.1f}" y="30" fill="#eef3ff" font-family="sans-serif" font-size="18" font-weight="bold" text-anchor="middle">{title}</text>',
        f'<rect x="{pad_l}" y="{pad_t}" width="{pw}" height="{ph}" fill="#151b24" stroke="#2a3444" stroke-width="1.2"/>',
        # Axes (C_N = 0 trim line & Ay = 0 center line)
        f'<line x1="{pad_l}" y1="{sy(0.0):.1f}" x2="{pad_l+pw}" y2="{sy(0.0):.1f}" stroke="#7c8da6" stroke-width="1.4" stroke-dasharray="5,4"/>',
        f'<line x1="{sx(0.0):.1f}" y1="{pad_t}" x2="{sx(0.0):.1f}" y2="{pad_t+ph}" stroke="#7c8da6" stroke-width="1.4" stroke-dasharray="5,4"/>',
    ]

    # Constant-beta curves (blue-cyan family)
    for b, pts in sorted(by_beta.items()):
        pts.sort(key=lambda p: p["delta"])
        d = " ".join(f"{'M' if i == 0 else 'L'}{sx(p['ay']):.1f},{sy(p['cn']):.1f}" for i, p in enumerate(pts))
        col = "#38bdf8" if abs(b) < 1e-6 else "#1d7fa8"
        sw = 2.0 if abs(b) < 1e-6 else 1.2
        svg.append(f'<path d="{d}" fill="none" stroke="{col}" stroke-width="{sw}" opacity="0.9"/>')

    # Constant-delta curves (amber-orange family)
    for dl, pts in sorted(by_delta.items()):
        pts.sort(key=lambda p: p["beta"])
        d = " ".join(f"{'M' if i == 0 else 'L'}{sx(p['ay']):.1f},{sy(p['cn']):.1f}" for i, p in enumerate(pts))
        col = "#f59e0b" if abs(dl) < 1e-6 else "#c97422"
        sw = 2.0 if abs(dl) < 1e-6 else 1.2
        svg.append(f'<path d="{d}" fill="none" stroke="{col}" stroke-width="{sw}" opacity="0.85"/>')

    # Axis labels + legend
    svg.append(f'<text x="{w/2:.1f}" y="{h-18}" fill="#cbd5e1" font-family="sans-serif" font-size="14" text-anchor="middle">Lateral Acceleration Ay (g)  [±{max_ay:.2f} g]</text>')
    svg.append(f'<text x="24" y="{h/2:.1f}" fill="#cbd5e1" font-family="sans-serif" font-size="14" text-anchor="middle" transform="rotate(-90 24 {h/2:.1f})">Normalized Yaw Moment C_N = Nz / (W·L)  [±{max_cn:.3f}]</text>')
    svg.append(f'<text x="{pad_l+12}" y="{pad_t+22}" fill="#38bdf8" font-family="sans-serif" font-size="12">Blue: constant body slip β</text>')
    svg.append(f'<text x="{pad_l+12}" y="{pad_t+40}" fill="#f59e0b" font-family="sans-serif" font-size="12">Amber: constant steer δ   |   Dashed horizontal: C_N = 0 trim locus</text>')
    svg.append("</svg>\n")
    out_svg.write_text("\n".join(svg), encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser(description="Plot Open-Grid Milliken Moment Method CSV to SVG")
    ap.add_argument("csv", type=pathlib.Path)
    ap.add_argument("--out", type=pathlib.Path, default=None)
    ap.add_argument("--title", type=str, default=None)
    args = ap.parse_args()
    out_svg = args.out or args.csv.with_suffix(".svg")
    title = args.title or f"Open-Grid Milliken Moment Method — {args.csv.stem}"
    render_mmm_svg(args.csv, out_svg, title)
    print(f"Wrote MMM SVG -> {out_svg}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
