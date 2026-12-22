#!/usr/bin/env python3
"""
Open-Grid Motorsport Telemetry (MoTeC CSV) Calibration & Direct-Drive Wheel Sign-Off Tool.

Ingests a real motorsport MoTeC CSV trace (or Open-Grid telemetry CSV) alongside a simulated
Open-Grid trace, computes the 4x4 (speed_bin x ay_bin) DELTA 2D RMS residual grid, evaluates
Direct-Drive Wheel FFB sign-off metrics (pneumatic-trail warning drop, post-peak slip plateau,
rack noise floor), and prints concrete TireParams / SteeringParams calibration deltas.

Usage:
  python3 tools/validation/motec_calibrate.py \\
      --ref real_gt3_motec.csv --sim opengrid_sim.csv \\
      --car data/cars/tornado_gt3.json --out calibration_report.json

  # Or verify the latest C++ validation DD sign-off + DELTA grid artifacts directly:
  python3 tools/validation/motec_calibrate.py --check-validation-dir core/build/validation_out
"""

import argparse
import csv
import json
import math
import pathlib
import sys
from typing import Dict, List, Tuple


SPEED_LABELS = ("0-70kph", "70-120kph", "120-180kph", "180+kph")
AY_LABELS = ("0.00-0.25g", "0.25-0.55g", "0.55-0.85g", "0.85+g")


def speed_bin(v_kph: float) -> int:
    if v_kph < 70.0:
        return 0
    if v_kph < 120.0:
        return 1
    if v_kph < 180.0:
        return 2
    return 3


def ay_bin(ay_g: float) -> int:
    a = abs(ay_g)
    if a < 0.25:
        return 0
    if a < 0.55:
        return 1
    if a < 0.85:
        return 2
    return 3


def _pick_col(headers: List[str], candidates: Tuple[str, ...]) -> str:
    lower_map = {h.strip().lower(): h for h in headers}
    for cand in candidates:
        if cand in lower_map:
            return lower_map[cand]
    for h in headers:
        hl = h.strip().lower()
        for cand in candidates:
            if cand in hl:
                return h
    return ""


def load_motec_csv(path: pathlib.Path) -> List[Dict[str, float]]:
    """Parse either standard CSV or MoTeC i2 Pro CSV (auto-skips metadata preamble rows)."""
    lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    header_idx = 0
    for idx, line in enumerate(lines[:40]):
        low = line.lower()
        if ("time" in low or "speed" in low) and ("," in line):
            header_idx = idx
            break

    reader = csv.DictReader(lines[header_idx:])
    headers = reader.fieldnames or []
    col_t = _pick_col(headers, ("time", "t_s", "timestamp"))
    col_v = _pick_col(headers, ("speed_kph", "ground speed", "corr speed", "speed", "vx_mps"))
    col_ay = _pick_col(headers, ("ay_g", "g force lat", "lat_g", "ay_mps2"))
    col_r = _pick_col(headers, ("yaw_rate_rads", "yaw rate", "yaw_rate"))
    col_beta = _pick_col(headers, ("sideslip_deg", "body slip", "beta_deg", "sideslip"))
    col_ffb = _pick_col(headers, ("steer_torque_nm", "steering torque", "ffb_nm"))

    rows: List[Dict[str, float]] = []
    for raw in reader:
        try:
            t_val = float(raw[col_t]) if col_t and raw.get(col_t) else float(len(rows)) * 0.01
            v_val = float(raw[col_v]) if col_v and raw.get(col_v) else 0.0
            if "mps" in col_v.lower():
                v_val *= 3.6
            ay_val = float(raw[col_ay]) if col_ay and raw.get(col_ay) else 0.0
            if "mps2" in col_ay.lower():
                ay_val /= 9.80665
            r_val = float(raw[col_r]) if col_r and raw.get(col_r) else 0.0
            if "deg" in col_r.lower():
                r_val *= math.pi / 180.0
            b_val = float(raw[col_beta]) if col_beta and raw.get(col_beta) else 0.0
            ffb_val = float(raw[col_ffb]) if col_ffb and raw.get(col_ffb) else 0.0
            rows.append({
                "t": t_val,
                "v_kph": v_val,
                "ay_g": ay_val,
                "yaw_rate_rads": r_val,
                "beta_deg": b_val,
                "ffb_nm": ffb_val,
            })
        except (ValueError, TypeError):
            continue
    return rows


def compute_delta_grid(
    ref_rows: List[Dict[str, float]],
    sim_rows: List[Dict[str, float]],
) -> Dict[str, object]:
    n = min(len(ref_rows), len(sim_rows))
    if n == 0:
        raise ValueError("Empty telemetry trace(s) supplied.")

    bins = [[{"n": 0, "sq_ay": 0.0, "sq_r": 0.0, "sq_b": 0.0, "bias_ay": 0.0} for _ in range(4)] for _ in range(4)]
    tot_sq_ay = tot_sq_r = tot_sq_b = tot_bias_ay = 0.0
    hi_speed_bias_ay = 0.0
    hi_speed_n = 0

    for i in range(n):
        ref = ref_rows[i]
        sim = sim_rows[i]
        e_ay = sim["ay_g"] - ref["ay_g"]
        e_r = sim["yaw_rate_rads"] - ref["yaw_rate_rads"]
        e_b = sim["beta_deg"] - ref["beta_deg"]
        sb = speed_bin(ref["v_kph"])
        ab = ay_bin(ref["ay_g"])
        cell = bins[sb][ab]
        cell["n"] += 1
        cell["sq_ay"] += e_ay * e_ay
        cell["sq_r"] += e_r * e_r
        cell["sq_b"] += e_b * e_b
        cell["bias_ay"] += (abs(sim["ay_g"]) - abs(ref["ay_g"]))
        tot_sq_ay += e_ay * e_ay
        tot_sq_r += e_r * e_r
        tot_sq_b += e_b * e_b
        tot_bias_ay += (abs(sim["ay_g"]) - abs(ref["ay_g"]))
        if sb >= 2 and ab >= 2:
            hi_speed_bias_ay += (abs(sim["ay_g"]) - abs(ref["ay_g"]))
            hi_speed_n += 1

    rms_ay = math.sqrt(tot_sq_ay / n)
    rms_r = math.sqrt(tot_sq_r / n)
    rms_b = math.sqrt(tot_sq_b / n)
    mean_ay_bias = tot_bias_ay / n
    hi_spd_bias = (hi_speed_bias_ay / hi_speed_n) if hi_speed_n > 0 else 0.0

    recommendations = []
    if abs(mean_ay_bias) > 0.025:
        pct = -mean_ay_bias / 1.15 * 100.0
        recommendations.append(
            f"Scale TireParams mu_y (PDY1) by {pct:+.2f}% to cancel global lateral-G bias ({mean_ay_bias:+.3f} g)."
        )
    if abs(hi_spd_bias) > 0.03:
        pct_df = -hi_spd_bias / 0.45 * 100.0
        recommendations.append(
            f"Adjust AeroParams lift_area / AeroMap4D CL by {pct_df:+.2f}% to close high-speed (>120 kph) aero grip residual ({hi_spd_bias:+.3f} g)."
        )
    if rms_b > 1.2:
        recommendations.append(
            f"Tune rear TireParams pky1 / pey1 to tighten sideslip RMS ({rms_b:.2f} deg -> target < 1.0 deg)."
        )
    if not recommendations:
        recommendations.append("DELTA 2D residuals within target motorsport calibration envelope (< 0.025 g bias, < 1.2 deg sideslip).")

    cells_out = []
    for s in range(4):
        for a in range(4):
            c = bins[s][a]
            cnt = c["n"]
            cells_out.append({
                "speed_bin": SPEED_LABELS[s],
                "ay_bin": AY_LABELS[a],
                "samples": cnt,
                "rms_ay_g": math.sqrt(c["sq_ay"] / cnt) if cnt else 0.0,
                "rms_yaw_rate_rads": math.sqrt(c["sq_r"] / cnt) if cnt else 0.0,
                "rms_beta_deg": math.sqrt(c["sq_b"] / cnt) if cnt else 0.0,
            })

    return {
        "schema": "open-grid-motec-calibration/1",
        "samples": n,
        "global_rms_ay_g": round(rms_ay, 5),
        "global_rms_yaw_rate_rads": round(rms_r, 5),
        "global_rms_beta_deg": round(rms_b, 5),
        "recommendations": recommendations,
        "cells": cells_out,
    }


def check_validation_artifacts(val_dir: pathlib.Path) -> int:
    dd_path = val_dir / "pr_p8_dd_signoff_report.json"
    delta_path = val_dir / "pr_p6_delta_error_grid.json"
    ok = True
    if dd_path.exists():
        dd = json.loads(dd_path.read_text(encoding="utf-8"))
        print(f"[OK] Loaded DD Sign-Off Report: {dd_path}")
        for car in dd.get("cars", []):
            print(
                f"  - {car['car_id']}: peak={car['peak_lat_g']:.2f} g | "
                f"trail warning=-{car['trail_warning_drop_pct']:.1f}% | "
                f"plateau={car['post_peak_plateau_retain']*100:.1f}% | "
                f"peak DD={car['peak_steer_torque_nm']:.2f} Nm | "
                f"straight noise={car['straight_ffb_noise_nm']:.3f} Nm"
            )
            if not car.get("signoff_pass", False):
                ok = False
    else:
        print(f"[WARN] Missing {dd_path} (run rs_validation validation_p8_gt3_calibration_dd_signoff)")
        ok = False

    if delta_path.exists():
        dg = json.loads(delta_path.read_text(encoding="utf-8"))
        print(
            f"[OK] Loaded DELTA 2D Grid: {dg['total_samples']} samples, "
            f"RMS ay={dg['global_rms_ay_g']:.4f} g, r={dg['global_rms_yaw_rate_rads']:.4f} rad/s, "
            f"beta={dg['global_rms_beta_deg']:.4f} deg"
        )
    return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description="Open-Grid MoTeC Telemetry Calibrator & DD Sign-Off Tool")
    ap.add_argument("--ref", type=pathlib.Path, help="Reference real-world MoTeC CSV trace")
    ap.add_argument("--sim", type=pathlib.Path, help="Simulated Open-Grid CSV trace")
    ap.add_argument("--out", type=pathlib.Path, help="Output JSON calibration report path")
    ap.add_argument("--check-validation-dir", type=pathlib.Path, help="Verify C++ rs_validation DD sign-off & DELTA artifacts")
    args = ap.parse_args()

    if args.check_validation_dir:
        return check_validation_artifacts(args.check_validation_dir)

    if not args.ref or not args.sim:
        ap.error("Provide either --check-validation-dir DIR or both --ref and --sim CSV paths.")

    ref_rows = load_motec_csv(args.ref)
    sim_rows = load_motec_csv(args.sim)
    report = compute_delta_grid(ref_rows, sim_rows)
    text = json.dumps(report, indent=2)
    if args.out:
        args.out.write_text(text + "\n", encoding="utf-8")
        print(f"Wrote calibration report -> {args.out}")
    else:
        print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
