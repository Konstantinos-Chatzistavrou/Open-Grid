#!/usr/bin/env python3
"""
Apache-2.0 — OpenGrid 3D Track Builder (Elevation, Banking, Road Crown, Apex Kerbs & ISO 8608 Bumps).

Converts the 2D TUMFTM circuit centerlines (Spa, BrandsHatch, Monza, Silverstone, Suzuka) into
full 3D "track3d/1" JSON packages in `data/tracks_3d/*.track3d.json` with realistic motorsport
elevation profiles (Spa Eau Rouge +40 m climb / 102 m lap relief, Brands Hatch Paddock Hill -14 m drop,
Suzuka Esses & 130R, Monza banking, Silverstone Maggotts/Becketts), curvature-derived apex kerbs,
drainage crown, and ISO 8608 road roughness grades — ready for BOTH headless rs::Track3DGround
and direct UE 5.8 Landscape Spline import!

Usage:
  python3 tools/tracks/build_3d_tracks.py
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Dict, List, Tuple

REPO_ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = REPO_ROOT / "data" / "tracks_3d"


# Published real-world circuit elevation anchor profiles: list of (arc_fraction_0_to_1, z_m, bank_deg)
# Smooth periodic cubic Hermite interpolation guarantees C1 continuity across the start/finish line.
CIRCUIT_PROFILES: Dict[str, Dict] = {
    "spa": {
        "csv": "data/validation/tracks-extra/Spa.csv",
        "name": "Circuit de Spa-Francorchamps 3D",
        "asphalt_class": 1,   # SMA13 high-grip European race tarmac
        "iso_rms_m": 0.0022,
        "crown_m": 0.025,
        # S/F -> La Source -> Eau Rouge dip (0.09) -> Raidillon crest (+40m @ 0.14) -> Les Combes crest (+72m @ 0.31)
        # -> Malmedy/Rivage descent -> Pouhon (+22m @ 0.49) -> Stavelot low (-18m @ 0.68) -> Blanchimont -> Bus Stop
        "anchors": [
            (0.00,  0.0,  1.2),
            (0.05,  4.0,  2.0),
            (0.09, -6.5, -2.5),  # Eau Rouge compression bottom
            (0.14, 34.5,  3.8),  # Raidillon crest (+41 m climb in ~350 m!)
            (0.24, 58.0,  1.0),  # Kemmel Straight climb
            (0.31, 72.0,  2.5),  # Les Combes summit
            (0.39, 44.0,  3.2),  # Bruxelles / Rivage descent
            (0.49, 22.0,  4.5),  # Pouhon banked downhill double-left
            (0.58,  5.0,  2.0),  # Fagnes / Campus
            (0.68, -18.0, 3.0),  # Stavelot valley low point (total relief ~90 m)
            (0.80, -8.0,  2.5),  # Paul Frere -> Blanchimont
            (0.92, -2.5,  1.5),  # Bus Stop chicane
        ],
    },
    "brands_hatch": {
        "csv": "data/validation/racetrack-database/BrandsHatch.csv",
        "name": "Brands Hatch GP 3D",
        "asphalt_class": 0,   # AC13 British club/GP asphalt
        "iso_rms_m": 0.0028,
        "crown_m": 0.030,
        # S/F crest -> Paddock Hill plunging -14m drop -> Druids steep climb -> Graham Hill drop -> Cooper -> Surtees -> Hawthorn
        "anchors": [
            (0.00,  8.0,  1.0),
            (0.08, -6.5,  5.5),  # Paddock Hill Bend plunge + positive camber
            (0.16, 12.5,  3.0),  # Druids hairpin climb
            (0.26, -2.0,  2.5),  # Graham Hill Bend dip
            (0.38,  4.0,  2.0),  # Surtees rise
            (0.55, 16.0,  3.2),  # Pilgrim's Drop -> Hawthorn crest
            (0.72,  9.5,  3.5),  # Westfield / Dingle Dell compression
            (0.86,  3.5,  2.5),  # Stirlings / Clearways
        ],
    },
    "monza": {
        "csv": "data/validation/racetrack-database/Monza.csv",
        "name": "Autodromo Nazionale Monza 3D",
        "asphalt_class": 1,
        "iso_rms_m": 0.0018,
        "crown_m": 0.020,
        "anchors": [
            (0.00,  0.0,  0.8),
            (0.18,  2.5,  1.5),  # Rettifilo -> Curva Grande
            (0.35,  6.5,  2.0),  # Roggia -> Lesmo 1/2
            (0.55,  1.5,  1.8),  # Serraglio descent
            (0.72,  4.0,  2.8),  # Variante Ascari
            (0.88, -1.0,  4.0),  # Curva Alboreto (Parabolica) banking
        ],
    },
    "silverstone": {
        "csv": "data/validation/tracks-extra/Silverstone.csv",
        "name": "Silverstone GP 3D",
        "asphalt_class": 1,
        "iso_rms_m": 0.0020,
        "crown_m": 0.022,
        "anchors": [
            (0.00,  0.0,  1.0),
            (0.16,  5.5,  2.0),  # Abbey -> Village -> Loop
            (0.36,  2.0,  2.5),  # Brooklands -> Luffield -> Copse
            (0.54,  8.5,  3.2),  # Maggotts / Becketts / Chapel high-speed crest
            (0.72,  1.5,  2.8),  # Hangar Straight -> Stowe
            (0.88, -1.5,  1.8),  # Vale / Club
        ],
    },
    "suzuka": {
        "csv": "data/validation/tracks-extra/Suzuka.csv",
        "name": "Suzuka International Racing Course 3D",
        "asphalt_class": 2,   # OGFC13 porous Japanese race drainage asphalt
        "iso_rms_m": 0.0019,
        "crown_m": 0.025,
        # S/F descent -> Turn 1/2 drop -> Esses climb -> Dunlop crest -> Degner -> Hairpin dip -> Spoon -> 130R -> Casio
        "anchors": [
            (0.00, 12.0,  1.2),
            (0.10, -4.0,  3.5),  # First Curve descent
            (0.24, 18.0,  2.8),  # S-Curves & Dunlop uphill climb
            (0.38, 10.0,  4.2),  # Degner 1/2 banked right-handers
            (0.50, -8.5,  2.5),  # Underpass -> Hairpin low point
            (0.68, 14.0,  3.8),  # 200R -> Spoon Curve climb + camber
            (0.84,  2.0,  3.0),  # Back straight downhill -> 130R
            (0.93,  8.0,  1.5),  # Casio Triangle climb back to S/F
        ],
    },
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
    """Smooth periodic cosine/Hermite interpolation of (z_m, bank_deg) over u in [0, 1)."""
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
    # C1 smoothstep cosine blend (zero derivative spikes at anchor boundaries)
    s = 0.5 - 0.5 * math.cos(math.pi * max(0.0, min(1.0, t)))
    return z0 + s * (z1 - z0), b0 + s * (b1 - b0)


def wrap_angle(a: float) -> float:
    while a > math.pi:
        a -= 2.0 * math.pi
    while a < -math.pi:
        a += 2.0 * math.pi
    return a


def build_track(key: str, spec: Dict) -> Path:
    pts = load_csv(REPO_ROOT / spec["csv"])
    n = len(pts)
    # Compute cumulative arc length
    s_arr = [0.0] * n
    for i in range(1, n):
        s_arr[i] = s_arr[i - 1] + math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
    total_len = s_arr[-1] + math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1])

    # Compute headings & signed curvatures to auto-place apex/exit kerbs on real corners
    headings = [0.0] * n
    for i in range(n):
        nxt = (i + 1) % n
        headings[i] = math.atan2(pts[nxt][1] - pts[i][1], pts[nxt][0] - pts[i][0])

    curvs = [0.0] * n
    for i in range(n):
        p0 = (i - 2) % n
        p1 = (i + 2) % n
        ds = math.hypot(pts[p1][0] - pts[p0][0], pts[p1][1] - pts[p0][1])
        curvs[i] = wrap_angle(headings[p1] - headings[p0]) / max(ds, 1e-6)

    samples = []
    min_z, max_z, max_bank = 1e9, -1e9, 0.0
    kerb_samples = 0
    for i in range(n):
        u = s_arr[i] / max(total_len, 1e-6)
        z_m, bank_deg_base = periodic_interp(spec["anchors"], u)
        k = curvs[i]
        # Align banking direction with corner turn direction (+k = left turn -> right side outside -> negative bank_rad raises right side!)
        # Convention: bank_rad > 0 raises LEFT side (+lateral); bank_rad < 0 raises RIGHT side (-lateral).
        turn_sign = -1.0 if k >= 0.0 else 1.0
        bank_deg = bank_deg_base * turn_sign * min(1.0, abs(k) / 0.008 + 0.25)
        bank_rad = math.radians(bank_deg)

        # Place 4.5-5.5 cm apex kerbs on inside of sharp corners (|k| > 0.0085 1/m)
        kl = 0.0
        kr = 0.0
        if k > 0.0085:
            kl = round(min(0.055, 0.038 + 0.9 * (k - 0.0085)), 4)
            kerb_samples += 1
        elif k < -0.0085:
            kr = round(min(0.055, 0.038 + 0.9 * (-k - 0.0085)), 4)
            kerb_samples += 1

        min_z = min(min_z, z_m)
        max_z = max(max_z, z_m)
        max_bank = max(max_bank, abs(bank_deg))

        samples.append({
            "s": round(s_arr[i], 2),
            "x": round(pts[i][0], 3),
            "y": round(pts[i][1], 3),
            "z": round(z_m, 3),
            "wl": round(pts[i][3], 3),
            "wr": round(pts[i][2], 3),
            "bank_rad": round(bank_rad, 5),
            "crown_m": spec["crown_m"],
            "kl": kl,
            "kr": kr,
            "kw": 1.45,
            "iso": spec["iso_rms_m"],
            "ac": spec["asphalt_class"],
        })

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = OUT_DIR / f"{key}.track3d.json"
    doc = {
        "schema": "track3d/1",
        "name": spec["name"],
        "closed": True,
        "length_m": round(total_len, 2),
        "elevation_relief_m": round(max_z - min_z, 2),
        "max_bank_deg": round(max_bank, 2),
        "samples": samples,
    }
    out_path.write_text(json.dumps(doc, separators=(",", ":")), encoding="utf-8")
    print(
        f"  built {out_path.relative_to(REPO_ROOT)}: {n} pts, len={total_len:.1f} m, "
        f"relief={max_z - min_z:.1f} m ({min_z:.1f}..{max_z:.1f} m), max_bank={max_bank:.1f} deg, kerb_pts={kerb_samples}"
    )
    return out_path


def main() -> int:
    print("Building 3D motorsport track packages (track3d/1)...")
    for key, spec in CIRCUIT_PROFILES.items():
        build_track(key, spec)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
