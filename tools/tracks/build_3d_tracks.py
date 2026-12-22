#!/usr/bin/env python3
"""
Apache-2.0 — OpenGrid Unified 3D Track & City Route Builder (27 Full 3D Tracks + UE 5.8 DataTable).

Builds full 3D "track3d/1" JSON packages in `data/tracks_3d/*.track3d.json`:
  1. 5 real GP circuits (Spa, Brands Hatch, Monza, Silverstone, Suzuka) from TUMFTM CSVs + published 3D elevation/banking.
  2. 3 iconic elevation-monster 3D tracks (Laguna Corkscrew, Mount Panorama Bathurst, Hakone Mountain Touge).
  3. All 19 real-world city street circuits from `data/tracks/*_route.json`, preserving their authentic DEM elevation `z`
     while adding street banking/crown, urban kerbs, ISO 8608 asphalt roughness, and asphalt void drainage classes.
  4. Exports UE 5.8 DataTable `data/ue5/tracks_catalog_dt.csv` for direct Unreal Engine 5.8 Landscape Spline import.

Usage:
  python3 tools/tracks/build_3d_tracks.py
"""

from __future__ import annotations

import csv
import json
import math
from pathlib import Path
from typing import Dict, List, Tuple

REPO_ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = REPO_ROOT / "data" / "tracks_3d"
UE5_DT_PATH = REPO_ROOT / "data" / "ue5" / "tracks_catalog_dt.csv"


CIRCUIT_PROFILES: Dict[str, Dict] = {
    "spa": {
        "csv": "data/validation/tracks-extra/Spa.csv",
        "name": "Circuit de Spa-Francorchamps 3D",
        "category": "GP_Circuit",
        "asphalt_class": 1,
        "iso_rms_m": 0.0022,
        "crown_m": 0.025,
        "default_weather": "Overcast",
        "default_tod": "15:30",
        "anchors": [
            (0.00, 0.0, 1.2), (0.05, 4.0, 2.0), (0.09, -6.5, -2.5), (0.14, 34.5, 3.8),
            (0.24, 58.0, 1.0), (0.31, 72.0, 2.5), (0.39, 44.0, 3.2), (0.49, 22.0, 4.5),
            (0.58, 5.0, 2.0), (0.68, -18.0, 3.0), (0.80, -8.0, 2.5), (0.92, -2.5, 1.5),
        ],
    },
    "brands_hatch": {
        "csv": "data/validation/racetrack-database/BrandsHatch.csv",
        "name": "Brands Hatch GP 3D",
        "category": "GP_Circuit",
        "asphalt_class": 0,
        "iso_rms_m": 0.0028,
        "crown_m": 0.030,
        "default_weather": "Cloudy",
        "default_tod": "14:00",
        "anchors": [
            (0.00, 8.0, 1.0), (0.08, -6.5, 5.5), (0.16, 12.5, 3.0), (0.26, -2.0, 2.5),
            (0.38, 4.0, 2.0), (0.55, 16.0, 3.2), (0.72, 9.5, 3.5), (0.86, 3.5, 2.5),
        ],
    },
    "monza": {
        "csv": "data/validation/racetrack-database/Monza.csv",
        "name": "Autodromo Nazionale Monza 3D",
        "category": "GP_Circuit",
        "asphalt_class": 1,
        "iso_rms_m": 0.0018,
        "crown_m": 0.020,
        "default_weather": "Clear",
        "default_tod": "16:30",
        "anchors": [
            (0.00, 0.0, 0.8), (0.18, 2.5, 1.5), (0.35, 6.5, 2.0),
            (0.55, 1.5, 1.8), (0.72, 4.0, 2.8), (0.88, -1.0, 4.0),
        ],
    },
    "silverstone": {
        "csv": "data/validation/tracks-extra/Silverstone.csv",
        "name": "Silverstone GP 3D",
        "category": "GP_Circuit",
        "asphalt_class": 1,
        "iso_rms_m": 0.0020,
        "crown_m": 0.022,
        "default_weather": "LightRain",
        "default_tod": "13:30",
        "anchors": [
            (0.00, 0.0, 1.0), (0.16, 5.5, 2.0), (0.36, 2.0, 2.5),
            (0.54, 8.5, 3.2), (0.72, 1.5, 2.8), (0.88, -1.5, 1.8),
        ],
    },
    "suzuka": {
        "csv": "data/validation/tracks-extra/Suzuka.csv",
        "name": "Suzuka International Racing Course 3D",
        "category": "GP_Circuit",
        "asphalt_class": 2,
        "iso_rms_m": 0.0019,
        "crown_m": 0.025,
        "default_weather": "GoldenHour",
        "default_tod": "17:15",
        "anchors": [
            (0.00, 12.0, 1.2), (0.10, -4.0, 3.5), (0.24, 18.0, 2.8), (0.38, 10.0, 4.2),
            (0.50, -8.5, 2.5), (0.68, 14.0, 3.8), (0.84, 2.0, 3.0), (0.93, 8.0, 1.5),
        ],
    },
}


# 3 Clean-Room Parametric Elevation-Monster 3D Circuits (closed smooth Fourier loops + real motorsport relief)
ELEVATION_MONSTERS: Dict[str, Dict] = {
    "laguna_corkscrew": {
        "name": "Monterey Corkscrew Raceway 3D",
        "category": "Elevation_Circuit",
        "n_pts": 720,
        "rx": 520.0,
        "ry": 340.0,
        "harmonics": [(2, 110.0, -70.0), (3, -65.0, 85.0), (5, 35.0, 28.0)],
        "width": 6.5,
        "asphalt_class": 0,
        "iso_rms_m": 0.0024,
        "crown_m": 0.024,
        "default_weather": "GoldenHour",
        "default_tod": "17:45",
        "anchors": [
            (0.00, 0.0, 1.5), (0.18, 6.0, 2.5), (0.35, 28.0, 3.0), (0.52, 55.0, 2.0),
            (0.60, 36.0, 5.2),  # Famous -19 m blind plunging corkscrew drop!
            (0.74, 14.0, 4.0), (0.88, 3.0, 2.5),
        ],
    },
    "mount_panorama": {
        "name": "Mount Panorama Ridge 3D",
        "category": "Elevation_Circuit",
        "n_pts": 1200,
        "rx": 920.0,
        "ry": 520.0,
        "harmonics": [(2, 180.0, 95.0), (3, -110.0, -85.0), (4, 65.0, -55.0), (6, -32.0, 40.0)],
        "width": 6.0,
        "asphalt_class": 0,
        "iso_rms_m": 0.0031,
        "crown_m": 0.028,
        "default_weather": "Clear",
        "default_tod": "11:00",
        "anchors": [
            (0.00, 0.0, 1.0), (0.16, 48.0, 2.0), (0.32, 128.0, 3.5), (0.44, 174.0, 4.5),  # Skyline summit (+174 m!)
            (0.54, 118.0, 6.0),  # The Dipper & Esses plunge
            (0.66, 52.0, 3.5), (0.82, 8.0, 2.0), (0.94, 1.5, 1.5),
        ],
    },
    "hakone_touge": {
        "name": "Hakone Midnight Mountain Pass 3D",
        "category": "Mountain_Touge",
        "n_pts": 1080,
        "rx": 740.0,
        "ry": 460.0,
        "harmonics": [(2, -140.0, 110.0), (3, 95.0, -90.0), (5, -62.0, 58.0), (7, 42.0, 36.0)],
        "width": 4.8,
        "asphalt_class": 2,
        "iso_rms_m": 0.0034,
        "crown_m": 0.032,
        "default_weather": "NightMist",
        "default_tod": "01:30",
        "anchors": [
            (0.00, 0.0, 1.5), (0.14, 38.0, 3.8), (0.28, 86.0, 4.5), (0.45, 145.0, 5.0),  # Mountain pass summit
            (0.62, 92.0, 4.2), (0.78, 36.0, 3.5), (0.91, 9.0, 2.0),
        ],
    },
}


CITY_ASPHALT_META: Dict[str, Tuple[int, float, str, str]] = {
    # city_stem -> (asphalt_class, iso_rms_m, default_weather, default_tod)
    "tokyo": (2, 0.0018, "NightRain", "23:30"),
    "nyc": (0, 0.0036, "NightWet", "22:45"),
    "sanfrancisco": (0, 0.0032, "GoldenHour", "18:15"),
    "crete": (0, 0.0038, "Clear", "16:45"),
    "lisbon": (0, 0.0042, "GoldenHour", "19:00"),
    "london": (1, 0.0028, "LightRain", "21:30"),
    "paris": (0, 0.0035, "NightWet", "22:00"),
    "berlin": (1, 0.0024, "Overcast", "20:00"),
    "miami": (2, 0.0021, "NightNeon", "23:00"),
    "losangeles": (0, 0.0029, "Sunset", "18:45"),
    "seoul": (2, 0.0020, "NightNeon", "23:15"),
    "singapore": (2, 0.0017, "NightRain", "22:30"),
    "barcelona": (1, 0.0025, "GoldenHour", "18:30"),
    "madrid": (1, 0.0024, "Clear", "17:30"),
    "amsterdam": (0, 0.0034, "LightRain", "21:00"),
    "chicago": (0, 0.0035, "NightWet", "22:15"),
    "melbourne": (1, 0.0023, "Clear", "16:00"),
    "toronto": (0, 0.0031, "Overcast", "20:30"),
    "city": (0, 0.0030, "NightWet", "22:00"),
}


def load_csv(path: Path) -> List[Tuple[float, float, float, float]]:
    pts = []
    for line in path.read_text(encoding="utf-8").splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        parts = [p for p in s.replace(",", " ").split() if p]
        if len(parts) >= 4:
            pts.append((float(parts[0]), float(parts[1]), float(parts[2]), float(parts[3])))
    return pts


def periodic_interp(anchors: List[Tuple[float, float, float]], u: float) -> Tuple[float, float]:
    n = len(anchors)
    u = u % 1.0
    idx = 0
    for i in range(n):
        if anchors[i][0] <= u:
            idx = i
    j = (idx + 1) % n
    u0, z0, b0 = anchors[idx]
    u1, z1, b1 = anchors[j]
    span = (u1 - u0) if j > idx else (1.0 - u0 + u1)
    t = (u - u0) / max(span, 1e-6)
    s = 0.5 - 0.5 * math.cos(math.pi * max(0.0, min(1.0, t)))
    return z0 + s * (z1 - z0), b0 + s * (b1 - b0)


def wrap_angle(a: float) -> float:
    while a > math.pi:
        a -= 2.0 * math.pi
    while a < -math.pi:
        a += 2.0 * math.pi
    return a


def finalize_track3d(
    key: str,
    name: str,
    category: str,
    xyzw: List[Tuple[float, float, float, float, float]],  # x, y, z, wl, wr
    bank_deg_fn,
    asphalt_class: int,
    iso_rms_m: float,
    crown_m: float,
    default_weather: str,
    default_tod: str,
    kerb_curv_thresh: float = 0.0085,
) -> Dict:
    n = len(xyzw)
    s_arr = [0.0] * n
    for i in range(1, n):
        s_arr[i] = s_arr[i - 1] + math.hypot(xyzw[i][0] - xyzw[i - 1][0], xyzw[i][1] - xyzw[i - 1][1])
    total_len = s_arr[-1] + math.hypot(xyzw[0][0] - xyzw[-1][0], xyzw[0][1] - xyzw[-1][1])

    headings = [0.0] * n
    for i in range(n):
        nxt = (i + 1) % n
        headings[i] = math.atan2(xyzw[nxt][1] - xyzw[i][1], xyzw[nxt][0] - xyzw[i][0])

    curvs = [0.0] * n
    for i in range(n):
        p0 = (i - 2) % n
        p1 = (i + 2) % n
        ds = math.hypot(xyzw[p1][0] - xyzw[p0][0], xyzw[p1][1] - xyzw[p0][1])
        curvs[i] = wrap_angle(headings[p1] - headings[p0]) / max(ds, 1e-6)

    samples = []
    min_z, max_z, max_bank, max_grade = 1e9, -1e9, 0.0, 0.0
    for i in range(n):
        x, y, z, wl, wr = xyzw[i]
        u = s_arr[i] / max(total_len, 1e-6)
        k = curvs[i]
        bank_deg = bank_deg_fn(u, k)
        bank_rad = math.radians(bank_deg)

        p0 = (i - 1) % n
        p1 = (i + 1) % n
        ds_g = math.hypot(xyzw[p1][0] - xyzw[p0][0], xyzw[p1][1] - xyzw[p0][1])
        grade_deg = abs(math.degrees(math.atan2(xyzw[p1][2] - xyzw[p0][2], max(ds_g, 1e-3))))

        kl = 0.0
        kr = 0.0
        if k > kerb_curv_thresh:
            kl = round(min(0.055, 0.038 + 0.9 * (k - kerb_curv_thresh)), 4)
        elif k < -kerb_curv_thresh:
            kr = round(min(0.055, 0.038 + 0.9 * (-k - kerb_curv_thresh)), 4)

        min_z = min(min_z, z)
        max_z = max(max_z, z)
        max_bank = max(max_bank, abs(bank_deg))
        max_grade = max(max_grade, grade_deg)

        samples.append({
            "s": round(s_arr[i], 2),
            "x": round(x, 3),
            "y": round(y, 3),
            "z": round(z, 3),
            "wl": round(wl, 3),
            "wr": round(wr, 3),
            "bank_rad": round(bank_rad, 5),
            "crown_m": crown_m,
            "kl": kl,
            "kr": kr,
            "kw": 1.45,
            "iso": iso_rms_m,
            "ac": asphalt_class,
        })

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = OUT_DIR / f"{key}.track3d.json"
    doc = {
        "schema": "track3d/1",
        "name": name,
        "category": category,
        "closed": True,
        "length_m": round(total_len, 2),
        "elevation_relief_m": round(max_z - min_z, 2),
        "max_bank_deg": round(max_bank, 2),
        "max_grade_deg": round(max_grade, 2),
        "samples": samples,
    }
    out_path.write_text(json.dumps(doc, separators=(",", ":")), encoding="utf-8")
    return {
        "RowName": key,
        "DisplayName": name,
        "Category": category,
        "Track3DPath": f"tracks_3d/{key}.track3d.json",
        "LengthM": round(total_len, 1),
        "ElevationReliefM": round(max_z - min_z, 1),
        "MaxBankDeg": round(max_bank, 2),
        "MaxGradeDeg": round(max_grade, 2),
        "AsphaltClass": ["AC13_Dense", "SMA13_StoneMastic", "OGFC13_Porous"][asphalt_class],
        "DefaultWeather": default_weather,
        "DefaultTimeOfDay": default_tod,
    }


def build_gp_circuit(key: str, spec: Dict) -> Dict:
    pts = load_csv(REPO_ROOT / spec["csv"])
    n = len(pts)
    s_arr = [0.0] * n
    for i in range(1, n):
        s_arr[i] = s_arr[i - 1] + math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
    total = s_arr[-1] + math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1])
    xyzw = []
    for i, (x, y, wr, wl) in enumerate(pts):
        z, _ = periodic_interp(spec["anchors"], s_arr[i] / max(total, 1e-6))
        xyzw.append((x, y, z, wl, wr))

    def bank_fn(u: float, k: float) -> float:
        _, b_base = periodic_interp(spec["anchors"], u)
        turn_sign = -1.0 if k >= 0.0 else 1.0
        return b_base * turn_sign * min(1.0, abs(k) / 0.008 + 0.25)

    return finalize_track3d(
        key, spec["name"], spec["category"], xyzw, bank_fn,
        spec["asphalt_class"], spec["iso_rms_m"], spec["crown_m"],
        spec["default_weather"], spec["default_tod"],
    )


def build_elevation_monster(key: str, spec: Dict) -> Dict:
    n = spec["n_pts"]
    xyzw = []
    for i in range(n):
        u = i / n
        th = 2.0 * math.pi * u
        x = spec["rx"] * math.cos(th)
        y = spec["ry"] * math.sin(th)
        for freq, ax, ay in spec["harmonics"]:
            x += ax * math.cos(freq * th)
            y += ay * math.sin(freq * th)
        z, _ = periodic_interp(spec["anchors"], u)
        w = spec["width"]
        xyzw.append((x, y, z, w, w))

    def bank_fn(u: float, k: float) -> float:
        _, b_base = periodic_interp(spec["anchors"], u)
        turn_sign = -1.0 if k >= 0.0 else 1.0
        return b_base * turn_sign * min(1.0, abs(k) / 0.007 + 0.30)

    return finalize_track3d(
        key, spec["name"], spec["category"], xyzw, bank_fn,
        spec["asphalt_class"], spec["iso_rms_m"], spec["crown_m"],
        spec["default_weather"], spec["default_tod"], kerb_curv_thresh=0.0065,
    )


def build_city_route_3d(route_path: Path) -> Dict:
    raw = json.loads(route_path.read_text(encoding="utf-8"))
    stem = route_path.stem.replace("_route", "")
    key = f"city_{stem}"
    name = raw.get("name", f"{stem.title()} Street Circuit") + " 3D"
    samples = raw.get("samples", [])
    # Deduplicate/preserve real DEM z elevations from the city route JSON
    xyzw = []
    for s in samples:
        xyzw.append((
            float(s["x"]),
            float(s["y"]),
            float(s.get("z", 0.0)),
            float(s.get("width_left", 5.0)),
            float(s.get("width_right", 5.0)),
        ))

    ac, iso_m, weather, tod = CITY_ASPHALT_META.get(stem, (0, 0.0028, "NightWet", "22:00"))

    def city_bank(u: float, k: float) -> float:
        # Realistic subtle urban road super-elevation (1.0 - 2.6 deg on sweepers)
        turn_sign = -1.0 if k >= 0.0 else 1.0
        return turn_sign * min(2.6, abs(k) * 140.0)

    return finalize_track3d(
        key, name, "World_City_Street", xyzw, city_bank,
        ac, iso_m, 0.028, weather, tod, kerb_curv_thresh=0.014,
    )


def main() -> int:
    rows: List[Dict] = []
    print("Building 27 full 3D track packages (5 GP + 3 Elevation Monsters + 19 World Cities)...")
    for key, spec in CIRCUIT_PROFILES.items():
        rows.append(build_gp_circuit(key, spec))
    for key, spec in ELEVATION_MONSTERS.items():
        rows.append(build_elevation_monster(key, spec))
    for p in sorted((REPO_ROOT / "data" / "tracks").glob("*_route.json")):
        rows.append(build_city_route_3d(p))

    UE5_DT_PATH.parent.mkdir(parents=True, exist_ok=True)
    fieldnames = [
        "RowName", "DisplayName", "Category", "Track3DPath",
        "LengthM", "ElevationReliefM", "MaxBankDeg", "MaxGradeDeg",
        "AsphaltClass", "DefaultWeather", "DefaultTimeOfDay",
    ]
    with UE5_DT_PATH.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=fieldnames)
        w.writeheader()
        w.writerows(rows)

    print(f"Built {len(rows)} 3D tracks -> data/tracks_3d/ and exported UE 5.8 DataTable {UE5_DT_PATH.relative_to(REPO_ROOT)}")
    for r in rows[:10]:
        print(f"  {r['RowName']:22s} | {r['Category']:17s} | len={r['LengthM']:6.1f}m | relief={r['ElevationReliefM']:5.1f}m | bank={r['MaxBankDeg']:4.1f}deg")
    print(f"  ... ({len(rows) - 10} more city 3D tracks exported)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
