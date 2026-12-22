#!/usr/bin/env python3
"""Apache-2.0 — Ingest PR-P21 validation-only benchmarks:
  1. Zenodo 17232645 (Tan & Foo 2025, CC BY 4.0) — ISO 8608 Class A-E suspension benchmark (.mat)
  2. TUM CommonRoad Vehicle Models v3.0.2 (BSD) — BMW 320i, Ford Escort, VW Vanagon multi-body specs
  3. TUMFTM TAM__long_acc_control (Apache-2.0) — Indy Autonomous / A2RL racecar longitudinal/brake/engine configs

All outputs live strictly in data/validation/external_benchmarks/ (excluded from UE 5.8 staging).
"""
from __future__ import annotations

import hashlib
import io
import json
import math
import pathlib
import struct
import urllib.request
import zipfile
import zlib
import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "data" / "validation" / "external_benchmarks"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def fetch_bytes(url: str, timeout: int = 120) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "OpenGrid-Validator/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def sha256_hex(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


# ============================================================================
# Pure-Python MATLAB v5 .mat 1D/2D numeric array reader (zero scipy required)
# ============================================================================
def _read_mat_element(buf: bytes, pos: int):
    # Check small data element (upper 16 bits of first uint32 != 0)
    first_u32 = struct.unpack_from("<I", buf, pos)[0]
    if (first_u32 >> 16) != 0:
        dtype = first_u32 & 0xFFFF
        nbytes = (first_u32 >> 16) & 0xFFFF
        data = buf[pos + 4 : pos + 4 + nbytes]
        return dtype, data, pos + 8
    dtype, nbytes = struct.unpack_from("<II", buf, pos)
    data = buf[pos + 8 : pos + 8 + nbytes]
    pad = 0 if dtype == 15 else (8 - (nbytes % 8)) % 8
    return dtype, data, pos + 8 + nbytes + pad


def parse_mat_v5_numeric(raw: bytes) -> dict[str, np.ndarray]:
    if not raw.startswith(b"MATLAB 5.0 MAT-file"):
        raise ValueError("Not a MATLAB 5.0 MAT-file")
    out: dict[str, np.ndarray] = {}
    pos = 128
    n = len(raw)
    dtype_map = {
        1: np.int8, 2: np.uint8, 3: np.int16, 4: np.uint16,
        5: np.int32, 6: np.uint32, 7: np.float32, 9: np.float64,
        12: np.int64, 13: np.uint64,
    }
    while pos + 8 <= n:
        dtype, data, pos = _read_mat_element(raw, pos)
        if dtype == 15:  # miCOMPRESSED
            decomp = zlib.decompress(data)
            sub_dtype, sub_data, _ = _read_mat_element(decomp, 0)
            dtype, data = sub_dtype, sub_data
        if dtype != 14:  # miMATRIX
            continue
        p = 0
        _, flags_b, p = _read_mat_element(data, p)
        flags0 = struct.unpack_from("<I", flags_b, 0)[0]
        mx_class = flags0 & 0xFF
        _, dims_b, p = _read_mat_element(data, p)
        dims = struct.unpack_from(f"<{len(dims_b)//4}i", dims_b, 0)
        _, name_b, p = _read_mat_element(data, p)
        name = name_b.decode("ascii", errors="ignore").strip("\x00")
        # Numeric array classes: 6=double, 7=single, 8..15=int/uint
        if mx_class in (6, 7, 8, 9, 10, 11, 12, 13, 14, 15):
            arr_dtype, arr_b, p = _read_mat_element(data, p)
            if arr_dtype in dtype_map:
                arr = np.frombuffer(arr_b, dtype=dtype_map[arr_dtype]).astype(np.float64)
                out[name] = arr.reshape(dims, order="F").ravel()
    return out


def ingest_zenodo_17232645() -> dict:
    print("[1/3] Fetching Zenodo 17232645 (Tan & Foo 2025 ISO 8608 Suspension Benchmark, CC BY 4.0)...")
    url = "https://zenodo.org/api/records/17232645/files/suspension_dataset.mat/content"
    raw = fetch_bytes(url, timeout=180)
    h = sha256_hex(raw)
    mats = parse_mat_v5_numeric(raw)
    print(f"  Parsed {len(mats)} MAT arrays: {sorted(mats.keys())[:15]}")

    classes = {}
    for cls in ("A", "B", "C", "D", "E"):
        road = mats[f"hx{cls}"]
        body = mats[f"bodyxsuppressed{cls}"]
        tire = mats[f"tirexsuppressed{cls}"]
        road_s = mats[f"hs{cls}"]
        body_s = mats[f"bodysuppressed{cls}"]
        tire_s = mats[f"tiresuppressed{cls}"]
        rms = lambda a: float(np.sqrt(np.mean(a * a)))
        classes[cls] = {
            "samples": int(road.size),
            "dx_m": 0.02,
            "length_m": round(road.size * 0.02, 2),
            "standard": {
                "road_rms_m": round(rms(road), 6),
                "road_peak_m": round(float(np.max(np.abs(road))), 6),
                "body_rms_m": round(rms(body), 6),
                "tire_rms_m": round(rms(tire), 6),
                "body_to_road_rms_ratio": round(rms(body) / max(rms(road), 1e-12), 4),
                "tire_to_road_rms_ratio": round(rms(tire) / max(rms(road), 1e-12), 4),
            },
            "harmonic_suppressed": {
                "road_rms_m": round(rms(road_s), 6),
                "body_rms_m": round(rms(body_s), 6),
                "tire_rms_m": round(rms(tire_s), 6),
            },
        }

    # Export real 200 m profile slices (every 10th sample -> dx = 0.20 m, 1000 points) for Class B & Class D
    # so Open-Grid's 400 Hz suspension can literally drive directly over Zenodo 17232645 road profiles!
    out = {
        "source": "Tan & Foo (2025) — Benchmark vehicle suspension data based on ISO 8608 road profiles",
        "url": "https://zenodo.org/records/17232645",
        "license": "CC BY 4.0",
        "upstream_mat_sha256": h,
        "classes": classes,
        "profile_200m_dx02m": {
            "dx_m": 0.20,
            "class_B_m": [round(float(x), 6) for x in mats["hxB"][:10000:10]],
            "class_D_m": [round(float(x), 6) for x in mats["hxD"][:10000:10]],
        },
    }
    p = OUT_DIR / "zenodo_17232645_iso8608_suspension.json"
    p.write_text(json.dumps(out, indent=2) + "\n")
    print(f"  -> Wrote {p.relative_to(ROOT)} (Class A road RMS={classes['A']['standard']['road_rms_m']*1000:.2f} mm .. Class E={classes['E']['standard']['road_rms_m']*1000:.2f} mm)")
    return out


def parse_flat_yaml(text: str) -> dict:
    """Minimal dependency-free parser for CommonRoad / TUMFTM YAML parameter files."""
    res: dict = {}
    stack: list[tuple[int, dict]] = [(-1, res)]
    for raw_line in text.splitlines():
        line = raw_line.split("#", 1)[0].rstrip()
        if not line.strip():
            continue
        indent = len(line) - len(line.lstrip(" "))
        stripped = line.strip()
        if stripped.startswith("- "):
            # Append to last list if any
            continue
        if ":" not in stripped:
            continue
        k, v = stripped.split(":", 1)
        k = k.strip().strip("'\"")
        v = v.strip()
        while len(stack) > 1 and indent <= stack[-1][0]:
            stack.pop()
        cur = stack[-1][1]
        if v == "":
            sub: dict = {}
            cur[k] = sub
            stack.append((indent, sub))
        else:
            if v.startswith("[") and v.endswith("]"):
                items = []
                for tok in v[1:-1].split(","):
                    tok = tok.strip()
                    if not tok:
                        continue
                    try:
                        items.append(float(tok))
                    except ValueError:
                        items.append(tok.strip("'\""))
                cur[k] = items
            else:
                try:
                    cur[k] = float(v)
                except ValueError:
                    cur[k] = v.strip("'\"")
    return res


def ingest_commonroad() -> dict:
    print("[2/3] Fetching TUM CommonRoad Vehicle Models v3.0.2 (BSD)...")
    url = "https://files.pythonhosted.org/packages/c3/05/0bcea75e39bcb98192bfe908d2e53d636f87d0d9a365dcd95ffe5c1d9373/commonroad_vehicle_models-3.0.2-py3-none-any.whl"
    zb = fetch_bytes(url)
    whash = sha256_hex(zb)
    names = {
        "parameters_vehicle1.yaml": "Ford Escort (CommonRoad vehicle1)",
        "parameters_vehicle2.yaml": "BMW 320i (CommonRoad vehicle2)",
        "parameters_vehicle3.yaml": "VW Vanagon (CommonRoad vehicle3)",
    }
    vehicles = {}
    tire_params = {}
    with zipfile.ZipFile(io.BytesIO(zb)) as zf:
        tire_txt = zf.read("vehiclemodels/parameters/parameters_tire.yaml").decode("utf-8")
        tire_params = parse_flat_yaml(tire_txt)
        for fn, label in names.items():
            txt = zf.read(f"vehiclemodels/parameters/{fn}").decode("utf-8")
            d = parse_flat_yaml(txt)
            # Compute theoretical quarter-car sprung ride frequency f_ride = (1/2pi)*sqrt(K_sf / (m_s_front/2))
            m = float(d.get("m", 1200.0))
            m_s = float(d.get("m_s", m * 0.85))
            a = float(d.get("a", 1.3))
            b = float(d.get("b", 1.3))
            k_sf = float(d.get("K_sf", 20000.0))
            k_sr = float(d.get("K_sr", 20000.0))
            m_sf_corner = (m_s * b / (a + b)) * 0.5
            m_sr_corner = (m_s * a / (a + b)) * 0.5
            f_front_hz = (1.0 / (2.0 * math.pi)) * math.sqrt(k_sf / max(m_sf_corner, 1.0))
            f_rear_hz = (1.0 / (2.0 * math.pi)) * math.sqrt(k_sr / max(m_sr_corner, 1.0))
            vehicles[label] = {
                "file": fn,
                "mass_kg": m,
                "sprung_mass_kg": m_s,
                "unsprung_front_kg": float(d.get("m_uf", 0.0)),
                "unsprung_rear_kg": float(d.get("m_ur", 0.0)),
                "wheelbase_m": round(a + b, 4),
                "a_m": a,
                "b_m": b,
                "track_front_m": float(d.get("T_f", 1.5)),
                "track_rear_m": float(d.get("T_r", 1.5)),
                "cg_height_m": float(d.get("h_cg", 0.55)),
                "roll_center_front_m": float(d.get("h_raf", 0.0)),
                "roll_center_rear_m": float(d.get("h_rar", 0.0)),
                "I_xx_kgm2": float(d.get("I_Phi_s", 0.0)),
                "I_yy_kgm2": float(d.get("I_y_s", 0.0)),
                "I_zz_kgm2": float(d.get("I_z", 0.0)),
                "spring_front_n_per_m": k_sf,
                "spring_rear_n_per_m": k_sr,
                "damper_front_ns_per_m": float(d.get("K_sdf", 0.0)),
                "damper_rear_ns_per_m": float(d.get("K_sdr", 0.0)),
                "ride_freq_front_hz": round(f_front_hz, 3),
                "ride_freq_rear_hz": round(f_rear_hz, 3),
            }

    out = {
        "source": "TUM CommonRoad Vehicle Models v3.0.2 (Althoff & Würsching, Technical University of Munich)",
        "url": "https://commonroad.in.tum.de/",
        "license": "BSD-3-Clause",
        "upstream_wheel_sha256": whash,
        "count": len(vehicles),
        "vehicles": vehicles,
        "pacejka_reference_tire": tire_params,
    }
    p = OUT_DIR / "commonroad_tum_vehicles.json"
    p.write_text(json.dumps(out, indent=2) + "\n")
    for k, v in vehicles.items():
        print(f"  -> {k}: m={v['mass_kg']} kg, wb={v['wheelbase_m']} m, f_ride={v['ride_freq_front_hz']}/{v['ride_freq_rear_hz']} Hz, RC={v['roll_center_front_m']*1000:.0f}/{v['roll_center_rear_m']*1000:.0f} mm")
    return out


def ingest_tumftm_tam() -> dict:
    print("[3/3] Fetching TUMFTM TAM__long_acc_control (Apache-2.0, Indy Autonomous / A2RL)...")
    base = "https://raw.githubusercontent.com/TUMFTM/TAM__long_acc_control/main/"
    files = [
        "config/brake_temperature_controller_config.yml",
        "config/dummy_engine_map.yml",
        "config/gear_shift_controller_config.yml",
        "config/longitudinal_controller_config.yml",
        "config/vehicle_handler/DummyVehicle/vehicle_config.yaml",
        "config/vehicle_handler/DummyVehicle/tire_config.yaml",
    ]
    configs = {}
    hashes = {}
    for rel in files:
        b = fetch_bytes(base + rel)
        hashes[rel] = sha256_hex(b)
        configs[pathlib.Path(rel).stem] = parse_flat_yaml(b.decode("utf-8"))

    out = {
        "source": "TUMFTM TAM__long_acc_control (Indy Autonomous Challenge / A2RL racecar longitudinal & brake-temp control)",
        "url": "https://github.com/TUMFTM/TAM__long_acc_control",
        "license": "Apache-2.0",
        "upstream_sha256": hashes,
        "count": len(configs),
        "configs": configs,
    }
    p = OUT_DIR / "tumftm_tam_racecar.json"
    p.write_text(json.dumps(out, indent=2) + "\n")
    print(f"  -> Wrote {p.relative_to(ROOT)} ({len(configs)} Apache-2.0 TUMFTM racecar configs)")
    return out


def main() -> None:
    ingest_zenodo_17232645()
    ingest_commonroad()
    ingest_tumftm_tam()
    print("PR-P21 benchmarks (Zenodo 17232645, CommonRoad 3.0.2, TUMFTM TAM) ingested cleanly!")


if __name__ == "__main__":
    main()
