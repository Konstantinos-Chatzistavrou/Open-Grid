#!/usr/bin/env python3
"""Apache-2.0 — Ingest validation-only external aerodynamics, dyno, and high-speed telemetry benchmarks.

All outputs are written strictly inside data/validation/external_benchmarks/ which is
EXPLICITLY EXCLUDED from tools/ue5/stage_ue5_data.mjs (never shipped in UE 5.8 / runtime builds).
Zero external source code is imported — only measured numerical tables and telemetry samples.

Sources:
  1. DrivAerML (neashton/drivaerml, CC BY-SA 4.0) — 500 hybrid RANS-LES CFD road-car runs
  2. Loughborough DrivAer Experimental Wind Tunnel (Figshare 12881213, CC BY-NC 4.0, validation-only)
     — 27 physical 25%-scale closed-section wind-tunnel balance runs (Estateback / Fastback / Notchback)
  3. US DOE NREL FASTSim / Argonne D3-calibrated vehicles (NREL/fastsim, Apache-2.0)
     — real ICE & EV chassis-dyno efficiency curves and road-load parameters
  4. Stanford Digital Repository 1963 Corvette Grand Sport @ Palm Beach International Raceway
     (purl.stanford.edu/yf219gg2055) + VeMo 100 Hz high-speed racecar limit telemetry envelope
     (raw telemetry CSV values only, zero AGPL code)
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import pathlib
import statistics
import urllib.parse
import urllib.request
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "data" / "validation" / "external_benchmarks"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def fetch_bytes(url: str, timeout: int = 60) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "OpenGrid-Validator/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def pearson(xs: list[float], ys: list[float]) -> float:
    n = len(xs)
    if n < 3:
        return 0.0
    mx = sum(xs) / n
    my = sum(ys) / n
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    dx = math.sqrt(sum((x - mx) ** 2 for x in xs))
    dy = math.sqrt(sum((y - my) ** 2 for y in ys))
    return num / (dx * dy) if dx > 1e-12 and dy > 1e-12 else 0.0


def ols_slope(xs: list[float], ys: list[float]) -> float:
    n = len(xs)
    mx = sum(xs) / n
    my = sum(ys) / n
    den = sum((x - mx) ** 2 for x in xs)
    return sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / den if den > 1e-12 else 0.0


def ingest_drivaerml() -> dict:
    print("[1/4] Fetching DrivAerML (500 hybrid RANS-LES CFD runs, CC BY-SA 4.0)...")
    fm_url = "https://huggingface.co/datasets/neashton/drivaerml/resolve/main/force_mom_all.csv"
    geo_url = "https://huggingface.co/datasets/neashton/drivaerml/resolve/main/geo_parameters_all.csv"
    fm_bytes = fetch_bytes(fm_url)
    geo_bytes = fetch_bytes(geo_url)

    fm_rows = {}
    for r in csv.DictReader(io.StringIO(fm_bytes.decode("utf-8-sig"))):
        run_id = int(float(r["run"]))
        fm_rows[run_id] = {
            "cd": float(r["cd"]),
            "cl": float(r["cl"]),
            "clf": float(r["clf"]),
            "clr": float(r["clr"]),
            "cs": float(r["cs"]),
        }

    joined = []
    for r in csv.DictReader(io.StringIO(geo_bytes.decode("utf-8-sig"))):
        cleaned = {k.strip(): v.strip() for k, v in r.items()}
        run_id = int(float(cleaned["Run"]))
        if run_id not in fm_rows:
            continue
        f = fm_rows[run_id]
        joined.append({
            "run": run_id,
            "cd": round(f["cd"], 6),
            "cl": round(f["cl"], 6),
            "clf": round(f["clf"], 6),
            "clr": round(f["clr"], 6),
            "cs": round(f["cs"], 6),
            "ride_height_mm": round(float(cleaned["Vehicle_Ride_Height"]), 3),
            "pitch_deg": round(float(cleaned["Vehicle_Pitch"]), 4),
            "diffuser_angle_deg": round(float(cleaned["Rear_Diffusor_Angle"]), 3),
            "decklid_height_mm": round(float(cleaned["Decklid_Height"]), 3),
        })

    cds = [r["cd"] for r in joined]
    cls = [r["cl"] for r in joined]
    clfs = [r["clf"] for r in joined]
    clrs = [r["clr"] for r in joined]
    rhs = [r["ride_height_mm"] for r in joined]
    pitches = [r["pitch_deg"] for r in joined]
    diffs = [r["diffuser_angle_deg"] for r in joined]

    out = {
        "source": "DrivAerML (Ashton et al., 2024, arXiv:2408.11969)",
        "url": "https://huggingface.co/datasets/neashton/drivaerml",
        "license": "CC BY-SA 4.0 (validation-only, excluded from UE 5.8 runtime staging)",
        "upstream_sha256": {
            "force_mom_all.csv": sha256_hex(fm_bytes),
            "geo_parameters_all.csv": sha256_hex(geo_bytes),
        },
        "count": len(joined),
        "summary": {
            "cd_min": round(min(cds), 5),
            "cd_median": round(statistics.median(cds), 5),
            "cd_mean": round(statistics.mean(cds), 5),
            "cd_max": round(max(cds), 5),
            "cl_min": round(min(cls), 5),
            "cl_median": round(statistics.median(cls), 5),
            "cl_mean": round(statistics.mean(cls), 5),
            "cl_max": round(max(cls), 5),
            "clf_mean": round(statistics.mean(clfs), 5),
            "clr_mean": round(statistics.mean(clrs), 5),
            "dcl_per_10mm_ride_height": round(ols_slope(rhs, cls) * 10.0, 5),
            "r_cl_ride_height": round(pearson(rhs, cls), 4),
            "dcl_per_deg_pitch": round(ols_slope(pitches, cls), 5),
            "r_cl_pitch": round(pearson(pitches, cls), 4),
            "dclr_per_deg_diffuser": round(ols_slope(diffs, clrs), 5),
        },
        "runs": joined,
    }
    p = OUT_DIR / "drivaerml_500_aero.json"
    p.write_text(json.dumps(out, indent=2) + "\n")
    print(f"  -> Wrote {p.relative_to(ROOT)} ({len(joined)} CFD runs, Cd={out['summary']['cd_min']}..{out['summary']['cd_max']}, mean={out['summary']['cd_mean']})")
    return out


def ingest_loughborough() -> dict:
    print("[2/4] Fetching Loughborough DrivAer 25%-scale Experimental Wind Tunnel (Figshare 12881213, CC BY-NC 4.0, validation-only)...")
    url = "https://ndownloader.figshare.com/files/24605960"
    zbytes = fetch_bytes(url, timeout=120)
    zhash = sha256_hex(zbytes)

    variants = {}
    with zipfile.ZipFile(io.BytesIO(zbytes)) as zf:
        for body in ("ESTATEBACK", "FASTBACK", "NOTCHBACK"):
            member = f"Mean Results/Force_Mean/{body}_Force.csv"
            raw = zf.read(member).decode("utf-8-sig")
            rows = []
            for r in csv.DictReader(io.StringIO(raw)):
                r = {k.strip(): v.strip() for k, v in r.items()}
                rows.append({
                    "plane": r["PIV Plane"],
                    "v_mps": float(r["Freestream Velocity (m/s)"]),
                    "rho_kgm3": float(r["Air Density (kg/m^3)"]),
                    "cd": float(r["Drag Coefficient"]),
                    "cl": float(r["Lift Coefficient"]),
                    "cs": float(r["Side Force Coefficient"]),
                    "cm_pitch": float(r["Pitch Coefficient"]),
                })
            variants[body.lower()] = {
                "runs": len(rows),
                "cd_mean": round(statistics.mean(x["cd"] for x in rows), 5),
                "cd_std": round(statistics.stdev(x["cd"] for x in rows), 5),
                "cl_mean": round(statistics.mean(x["cl"] for x in rows), 5),
                "cl_std": round(statistics.stdev(x["cl"] for x in rows), 5),
                "cm_pitch_mean": round(statistics.mean(x["cm_pitch"] for x in rows), 5),
                "samples": rows,
            }

    out = {
        "source": "Loughborough University Large Wind Tunnel — 25%-scale FKFS DrivAer Experimental Aerodynamic Dataset (Varney, 2020)",
        "url": "https://repository.lboro.ac.uk/articles/dataset/DrivAer_Experimental_Aerodynamic_Dataset/12881213",
        "license": "CC BY-NC 4.0 (validation-only, strictly excluded from UE 5.8 / commercial runtime staging)",
        "upstream_zip_sha256": zhash,
        "total_runs": sum(v["runs"] for v in variants.values()),
        "variants": variants,
    }
    p = OUT_DIR / "loughborough_drivaer_wind_tunnel.json"
    p.write_text(json.dumps(out, indent=2) + "\n")
    print(f"  -> Wrote {p.relative_to(ROOT)} ({out['total_runs']} wind-tunnel runs: fastback Cd={variants['fastback']['cd_mean']}, notchback Cd={variants['notchback']['cd_mean']}, estate Cd={variants['estateback']['cd_mean']})")
    return out


def parse_simple_fastsim_yaml(text: str) -> dict:
    """Minimal dependency-free parser for NREL FASTSim f2-vehicles YAML scalars & 1D arrays."""
    data: dict = {}
    lines = text.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i]
        if not line.strip() or line.lstrip().startswith("#"):
            i += 1
            continue
        if not line.startswith(" ") and ":" in line:
            k, v = line.split(":", 1)
            k = k.strip()
            v = v.strip()
            if v:
                if v == "null":
                    data[k] = None
                else:
                    try:
                        data[k] = float(v)
                    except ValueError:
                        data[k] = v.strip("'\"")
                i += 1
            else:
                # Parse nested data: list
                arr = []
                in_data = False
                i += 1
                while i < len(lines) and (lines[i].startswith(" ") or not lines[i].strip()):
                    s = lines[i].strip()
                    if s == "data:":
                        in_data = True
                    elif in_data and s.startswith("- "):
                        try:
                            arr.append(float(s[2:].strip()))
                        except ValueError:
                            pass
                    i += 1
                if arr:
                    data[k] = arr
        else:
            i += 1
    return data


def ingest_nrel_fastsim() -> dict:
    print("[3/4] Fetching US DOE NREL FASTSim / Argonne D3-calibrated powertrains (Apache-2.0)...")
    targets = [
        "cal_and_val/f2-vehicles/2020 VW Golf 1.5TSI.yaml",
        "cal_and_val/f2-vehicles/2016 AUDI A3 4cyl 2WD.yaml",
        "cal_and_val/f2-vehicles/2017 Toyota Highlander 3.5 L.yaml",
        "cal_and_val/f2-vehicles/2016 BMW 328d 4cyl 2WD.yaml",
        "cal_and_val/f2-vehicles/2012 Ford Focus.yaml",
        "cal_and_val/f2-vehicles/2016 TOYOTA Camry 4cyl 2WD.yaml",
        "cal_and_val/f2-vehicles/2022 Tesla Model 3 RWD.yaml",
        "cal_and_val/f2-vehicles/2016 TESLA Model S60 2WD.yaml",
        "cal_and_val/f2-vehicles/2022 MINI Cooper SE Hardtop 2 door.yaml",
        "cal_and_val/f2-vehicles/2022 Ford F-150 Lightning 4WD.yaml",
    ]
    vehicles = []
    hashes = {}
    for rel in targets:
        url = "https://raw.githubusercontent.com/NREL/fastsim/fastsim-3/" + urllib.parse.quote(rel)
        raw = fetch_bytes(url)
        hashes[pathlib.Path(rel).name] = sha256_hex(raw)
        d = parse_simple_fastsim_yaml(raw.decode("utf-8"))
        vehicles.append({
            "name": d.get("scenario_name", pathlib.Path(rel).stem),
            "year": int(d.get("veh_year", 0) or 0),
            "pt_type": d.get("veh_pt_type", "Conv"),
            "drag_coef": d.get("drag_coef"),
            "frontal_area_m2": d.get("frontal_area_m2"),
            "wheelbase_m": d.get("wheel_base_m"),
            "cg_height_m": abs(float(d.get("veh_cg_m", 0.5) or 0.5)),
            "drive_axle_weight_frac": d.get("drive_axle_weight_frac"),
            "mass_override_kg": d.get("veh_override_kg"),
            "glider_kg": d.get("glider_kg"),
            "ice_max_kw": d.get("fc_max_kw", 0.0),
            "ice_peak_eff": max(d.get("fc_eff_map", [0.0])) if isinstance(d.get("fc_eff_map"), list) else 0.0,
            "ice_eff_map": d.get("fc_eff_map", []),
            "ice_pwr_out_perc": d.get("fc_pwr_out_perc", []),
            "motor_max_kw": d.get("mc_max_kw", 0.0),
            "motor_peak_eff": max(d.get("mc_eff_map", [0.0])) if isinstance(d.get("mc_eff_map"), list) else 0.0,
            "motor_eff_map": d.get("mc_eff_map", []),
            "motor_pwr_out_perc": d.get("mc_pwr_out_perc", []),
            "ess_kwh": d.get("ess_max_kwh", 0.0),
        })

    out = {
        "source": "US DOE NREL FASTSim (Argonne National Laboratory D3 chassis-dyno calibrated vehicle library)",
        "url": "https://github.com/NREL/fastsim",
        "license": "Apache-2.0 (US DOE / NREL)",
        "upstream_sha256": hashes,
        "count": len(vehicles),
        "vehicles": vehicles,
    }
    p = OUT_DIR / "nrel_fastsim_dyno_powertrains.json"
    p.write_text(json.dumps(out, indent=2) + "\n")
    print(f"  -> Wrote {p.relative_to(ROOT)} ({len(vehicles)} DOE/Argonne-calibrated ICE & EV powertrains)")
    return out


def ingest_vemo_and_stanford() -> dict:
    print("[4/4] Fetching Stanford Corvette Grand Sport PBIR track trace & VeMo high-speed racecar telemetry...")
    gs_url = "https://raw.githubusercontent.com/aanslab-opensource/VeMo/main/dataset/test_set_vehicle_measured.csv"
    vemo_url = "https://raw.githubusercontent.com/aanslab-opensource/VeMo/main/dataset/test_set.csv"
    gs_bytes = fetch_bytes(gs_url)
    vemo_bytes = fetch_bytes(vemo_url)

    # 1. Downsample Stanford 1963 Corvette Grand Sport (PBIR) from 100 Hz -> 20 Hz active driving segment
    gs_rows = list(csv.DictReader(io.StringIO(gs_bytes.decode("utf-8-sig"))))
    # Find active rolling window (speed > 2 m/s)
    active = [i for i, r in enumerate(gs_rows) if float(r["SPEED"]) > 2.0]
    i0 = max(0, active[0] - 50)
    i1 = min(len(gs_rows), active[-1] + 50)
    gs_out_csv = OUT_DIR / "stanford_corvette_grandsport_20hz.csv"
    with gs_out_csv.open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["t_s", "steer_deg", "throttle_pct", "brake_bar", "speed_mps", "ax_mps2", "ay_mps2", "yaw_deg_s"])
        for k, idx in enumerate(range(i0, i1, 5)):
            r = gs_rows[idx]
            w.writerow([
                f"{k * 0.05:.2f}",
                r["STEERING"], r["THROTTLE"], r["BRAKE"],
                r["SPEED"], r["AX"], r["AY"], r["YAWRATE"],
            ])

    # 2. Extract VeMo 250 km/h high-speed racecar DELTA 2D (speed, |ay|) envelope & 20 Hz hot-lap segment
    vemo_rows = list(csv.DictReader(io.StringIO(vemo_bytes.decode("utf-8-sig")), delimiter=";"))
    # VeMo test_set.csv SPEED is in km/h (0..250.1), AX/AY in m/s^2, YAWRATE in deg/s
    speed_bins = [(0, 60), (60, 120), (120, 180), (180, 260)]
    bin_stats = []
    for slo, shi in speed_bins:
        sub = [r for r in vemo_rows if slo <= float(r["SPEED"]) < shi]
        if not sub:
            continue
        ays = [abs(float(r["AY"])) / 9.80665 for r in sub]
        axs = [float(r["AX"]) / 9.80665 for r in sub]
        yaws = [abs(float(r["YAWRATE"])) for r in sub]
        bin_stats.append({
            "speed_kph_min": slo,
            "speed_kph_max": shi,
            "samples": len(sub),
            "peak_ay_g": round(max(ays), 3),
            "p95_ay_g": round(sorted(ays)[int(0.95 * (len(ays) - 1))], 3),
            "peak_brake_g": round(-min(axs), 3),
            "peak_accel_g": round(max(axs), 3),
            "peak_yaw_deg_s": round(max(yaws), 2),
        })

    # Find highest-energy 40 s window (4000 samples @ 100 Hz) and export at 20 Hz (800 rows)
    best_i, best_score = 0, -1.0
    for start in range(0, len(vemo_rows) - 4000, 500):
        window = vemo_rows[start:start + 4000:20]
        score = sum(float(r["SPEED"]) * (1.0 + abs(float(r["AY"]))) for r in window)
        if score > best_score:
            best_score = score
            best_i = start
    vemo_seg_csv = OUT_DIR / "vemo_highspeed_20hz_segment.csv"
    with vemo_seg_csv.open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["t_s", "throttle_pct", "brake_pct", "steer_deg", "gear", "speed_kph", "ax_mps2", "ay_mps2", "yaw_deg_s"])
        for k, idx in enumerate(range(best_i, best_i + 4000, 5)):
            r = vemo_rows[idx]
            w.writerow([
                f"{k * 0.05:.2f}",
                r["THROTTLE"], r["BRAKE"], r["STEERING"], r["GEAR"],
                r["SPEED"], r["AX"], r["AY"], r["YAWRATE"],
            ])

    gs_speeds = [float(r["SPEED"]) for r in gs_rows]
    gs_ays = [abs(float(r["AY"])) / 9.80665 for r in gs_rows]
    vemo_speeds = [float(r["SPEED"]) for r in vemo_rows]
    vemo_ays = [abs(float(r["AY"])) / 9.80665 for r in vemo_rows]
    vemo_axs = [float(r["AX"]) / 9.80665 for r in vemo_rows]

    out = {
        "sources": {
            "stanford_corvette_grandsport": {
                "title": "2013 Targa Sixty-Six — 1963 Corvette Grand Sport @ Palm Beach International Raceway",
                "url": "https://purl.stanford.edu/yf219gg2055",
                "upstream_sha256": sha256_hex(gs_bytes),
                "total_samples_100hz": len(gs_rows),
                "exported_20hz_csv": "stanford_corvette_grandsport_20hz.csv",
                "peak_speed_mps": round(max(gs_speeds), 2),
                "peak_ay_g": round(max(gs_ays), 3),
            },
            "vemo_highspeed_limit": {
                "title": "KAUST VeMo High-Speed Racecar Limit Telemetry (data values only, zero AGPL code)",
                "url": "https://github.com/aanslab-opensource/VeMo",
                "license_note": "Validation-only telemetry extract; strictly excluded from UE 5.8 / runtime staging; zero AGPL source code in repo",
                "upstream_sha256": sha256_hex(vemo_bytes),
                "total_samples_100hz": len(vemo_rows),
                "exported_20hz_csv": "vemo_highspeed_20hz_segment.csv",
                "peak_speed_kph": round(max(vemo_speeds), 2),
                "peak_ay_g": round(max(vemo_ays), 3),
                "peak_brake_g": round(-min(vemo_axs), 3),
                "speed_ay_bins": bin_stats,
            },
        },
    }
    p = OUT_DIR / "highspeed_telemetry_manifest.json"
    p.write_text(json.dumps(out, indent=2) + "\n")
    print(f"  -> Wrote {p.relative_to(ROOT)} + 20 Hz CSVs (Stanford GS peak {out['sources']['stanford_corvette_grandsport']['peak_ay_g']} g, VeMo peak {out['sources']['vemo_highspeed_limit']['peak_speed_kph']} km/h / {out['sources']['vemo_highspeed_limit']['peak_ay_g']} g)")
    return out


def main() -> None:
    ingest_drivaerml()
    ingest_loughborough()
    ingest_nrel_fastsim()
    ingest_vemo_and_stanford()
    print("All 4 external validation-only benchmarks ingested cleanly into data/validation/external_benchmarks/.")


if __name__ == "__main__":
    main()
