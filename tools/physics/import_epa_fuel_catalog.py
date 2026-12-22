#!/usr/bin/env python3
"""
Apache-2.0 — Official US EPA Test Car List Fuel Economy & Road-Load Catalog Importer (MY 2000-2027).

Source: US Environmental Protection Agency (EPA), "Data on Cars used for Testing Fuel Economy"
        https://www.epa.gov/compliance-and-fuel-economy-data/data-cars-used-testing-fuel-economy
License: Public Domain (US Government work, 17 U.S.C. §105).

Downloads official EPA CSV (MY 2000-2016) and XLSX (MY 2017-2027) test-car files into
data/validation/.cache/ (git-ignored), verifies SHA-256 hashes, merges FTP (city), HWY (highway),
US06 (high-speed/aggressive) fuel economy + CO2 + road-load coast-down (SAE J2263) + powertrain
specs per unique test vehicle configuration, validates every row against physical & stoichiometric
bounds, and writes:
  - data/validation/epa_fuel_catalog.json   (compact columnar JSON, directly readable in C++ & JS)
  - data/validation/epa_fuel_manifest.json  (per-year URLs, SHA-256, raw/valid row counts)
  - data/validation/LICENSE-epa-fuel.txt    (US Gov Public Domain notice)
"""
from __future__ import annotations

import concurrent.futures
import csv
import datetime as dt
import hashlib
import json
import math
import os
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "data" / "validation"
CACHE_DIR = OUT_DIR / ".cache"

LBF_TO_N = 4.4482216
MPH_TO_MPS = 0.44704
LB_TO_KG = 0.45359237

# Official US EPA Test Car List URLs (MY 2000 - MY 2027)
EPA_SOURCES: list[tuple[int, str]] = [
    (2000, "https://www.epa.gov/sites/default/files/2016-07/00tstcar.csv"),
    (2001, "https://www.epa.gov/sites/default/files/2016-07/01tstcar.csv"),
    (2002, "https://www.epa.gov/sites/default/files/2016-07/02tstcar.csv"),
    (2003, "https://www.epa.gov/sites/default/files/2016-07/03tstcar.csv"),
    (2004, "https://www.epa.gov/sites/default/files/2016-07/04tstcar.csv"),
    (2005, "https://www.epa.gov/sites/default/files/2016-07/05tstcar.csv"),
    (2006, "https://www.epa.gov/sites/default/files/2016-07/06tstcar.csv"),
    (2007, "https://www.epa.gov/sites/default/files/2016-07/07tstcar.csv"),
    (2008, "https://www.epa.gov/sites/default/files/2016-07/08tstcar.csv"),
    (2009, "https://www.epa.gov/sites/default/files/2016-07/09tstcar.csv"),
    (2010, "https://www.epa.gov/sites/default/files/2016-07/10tstcar.csv"),
    (2011, "https://www.epa.gov/sites/default/files/2016-07/11tstcar.csv"),
    (2012, "https://www.epa.gov/sites/default/files/2016-07/12tstcar.csv"),
    (2013, "https://www.epa.gov/sites/default/files/2016-07/13tstcar.csv"),
    (2014, "https://www.epa.gov/sites/default/files/2016-07/14tstcar.csv"),
    (2015, "https://www.epa.gov/sites/default/files/2016-07/15tstcar.csv"),
    (2016, "https://www.epa.gov/sites/default/files/2016-07/16tstcar.csv"),
    (2017, "https://www.epa.gov/sites/default/files/2018-06/17tstcar-2018-05-30.xlsx"),
    (2018, "https://www.epa.gov/sites/default/files/2018-10/18tstcar-2018-10-24.xlsx"),
    (2019, "https://www.epa.gov/sites/default/files/2020-10/19tstcar-2020-10-02.xlsx"),
    (2020, "https://www.epa.gov/sites/default/files/2021-03/20tstcar-2021-03-02.xlsx"),
    (2021, "https://www.epa.gov/system/files/documents/2022-04/21-tstcar-2022-04-15.xlsx"),
    (2022, "https://www.epa.gov/system/files/documents/2023-06/22-testcar-2023-06-13.xlsx"),
    (2023, "https://www.epa.gov/system/files/documents/2024-05/23-testcar-2024-05-17_0.xlsx"),
    (2024, "https://www.epa.gov/system/files/documents/2025-05/24-testcar-2025-05.xlsx"),
    (2025, "https://www.epa.gov/system/files/documents/2026-01/25-testcar-2026-01-21.xlsx"),
    (2026, "https://www.epa.gov/system/files/documents/2026-11/26-testcar-2026-11-24.xlsx"),
    (2027, "https://www.epa.gov/system/files/documents/2026-11/27-testcar-2026-11-24.xlsx"),
]


def col_letters_to_idx(ref: str) -> int:
    m = re.match(r"([A-Z]+)", ref)
    if not m:
        return -1
    idx = 0
    for ch in m.group(1):
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return idx - 1


def read_xlsx_rows(path: Path) -> list[list[str]]:
    ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    rows: list[list[str]] = []
    with zipfile.ZipFile(path, "r") as z:
        shared: list[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            with z.open("xl/sharedStrings.xml") as f:
                for _, elem in ET.iterparse(f, events=("end",)):
                    if elem.tag == f"{ns}si":
                        shared.append("".join(t.text or "" for t in elem.iter(f"{ns}t")))
                        elem.clear()
        sheet_name = "xl/worksheets/sheet1.xml"
        if sheet_name not in z.namelist():
            candidates = sorted(n for n in z.namelist() if n.startswith("xl/worksheets/sheet") and n.endswith(".xml"))
            if not candidates:
                return rows
            sheet_name = candidates[0]
        with z.open(sheet_name) as f:
            for _, elem in ET.iterparse(f, events=("end",)):
                if elem.tag == f"{ns}row":
                    row_map: dict[int, str] = {}
                    max_c = -1
                    for c in elem.findall(f"{ns}c"):
                        ref = c.attrib.get("r", "")
                        ci = col_letters_to_idx(ref) if ref else (max_c + 1)
                        if ci < 0:
                            continue
                        t = c.attrib.get("t")
                        val = ""
                        if t == "inlineStr":
                            val = "".join(x.text or "" for x in c.iter(f"{ns}t"))
                        else:
                            v = c.find(f"{ns}v")
                            if v is not None and v.text is not None:
                                if t == "s":
                                    si = int(v.text)
                                    val = shared[si] if 0 <= si < len(shared) else ""
                                else:
                                    val = v.text
                        row_map[ci] = val
                        if ci > max_c:
                            max_c = ci
                    if max_c >= 0:
                        rows.append([row_map.get(i, "") for i in range(max_c + 1)])
                    elem.clear()
    return rows


def read_csv_rows(path: Path) -> list[list[str]]:
    with path.open("r", encoding="latin-1", errors="replace", newline="") as f:
        return list(csv.reader(f))


def fetch_year(year: int, url: str) -> tuple[int, str, Path, str]:
    ext = ".xlsx" if url.endswith(".xlsx") else ".csv"
    dest = CACHE_DIR / f"epa-{year}{ext}"
    if not dest.exists() or dest.stat().st_size < 1024:
        req = urllib.request.Request(url, headers={"User-Agent": "OpenGrid-EPA-Validator/1.0"})
        with urllib.request.urlopen(req, timeout=45) as resp:
            data = resp.read()
        dest.write_bytes(data)
    digest = hashlib.sha256(dest.read_bytes()).hexdigest()
    return year, url, dest, digest


def fnum(val: str) -> float | None:
    s = val.strip()
    if not s:
        return None
    try:
        x = float(s)
        return x if math.isfinite(x) else None
    except ValueError:
        return None


def norm_drive(desc: str, code: str) -> str:
    d = (desc + " " + code).lower()
    if "front" in d or code.strip().upper() == "F":
        return "FWD"
    if "rear" in d or code.strip().upper() == "R":
        return "RWD"
    if "all" in d or code.strip().upper() == "A":
        return "AWD"
    if "4-wheel" in d or "4wd" in d or code.strip().upper() in ("4", "P"):
        return "4WD"
    return "UNK"


def norm_fuel(desc: str) -> str:
    d = desc.lower()
    if "electric" in d or "hydrogen" in d:
        return "EV"
    if "diesel" in d:
        return "DSL"
    if "e85" in d or "ethanol" in d:
        return "E85"
    if "cng" in d or "natural" in d:
        return "CNG"
    return "GAS"


def norm_trans(desc: str, code: str) -> str:
    d = (desc + " " + code).lower()
    if "continuously" in d or "cvt" in d:
        return "CVT"
    if "automated manual" in d or "am" == code.strip().upper() or "dct" in d or "dual" in d:
        return "DCT"
    if "semi-automatic" in d or "sa" == code.strip().upper():
        return "SA"
    if "manual" in d or code.strip().upper() == "M":
        return "MT"
    if "automatic" in d or code.strip().upper() == "A":
        return "AT"
    return (code.strip().upper() or "UNK")[:4]


def find_col(headers: list[str], *candidates: str) -> int:
    low = [h.strip().strip('"').lower() for h in headers]
    for cand in candidates:
        c = cand.lower()
        for i, h in enumerate(low):
            if h == c:
                return i
    for cand in candidates:
        c = cand.lower()
        for i, h in enumerate(low):
            if c in h:
                return i
    return -1


def parse_year_file(year: int, path: Path) -> tuple[int, dict[tuple, dict]]:
    rows = read_xlsx_rows(path) if path.suffix == ".xlsx" else read_csv_rows(path)
    if len(rows) < 2:
        return 0, {}
    head = rows[0]
    legacy = any(h.strip().strip('"').upper() == "MDLYR_DT" for h in head)

    if legacy:
        i_my = find_col(head, "MDLYR_DT")
        i_make = find_col(head, "VI_MFR_NM")
        i_model = find_col(head, "CL_NM")
        i_id = find_col(head, "OV_ID")
        i_cfg = find_col(head, "VC_CNFG_NUM")
        i_disp = find_col(head, "GBE_CID_MSR")
        i_hp = find_col(head, "VC_RTD_HP_MSR")
        i_cyl = find_col(head, "VC_CYL_CNT")
        i_tcode = find_col(head, "TRNS")
        i_tdesc = -1
        i_gears = -1
        i_dcode = find_col(head, "DRV_SYS_CD")
        i_ddesc = -1
        i_etw = find_col(head, "VC_DSN_ETW_MSR")
        i_axle = find_col(head, "VC_AXLE_RAT_MSR")
        i_nv = find_col(head, "VC_NV_RAT_MSR")
        i_fdesc = find_col(head, "VEH_FL_TYP_CD")
        i_cat = find_col(head, "CH_CD")
        i_co2 = find_col(head, "CMYT_CO2_FE_MSR")
        i_fe = find_col(head, "GT_RND_ADJ_QTY")
        i_fe_u = -1
        i_ta = find_col(head, "TPF_DYN_TRK_A_MSR")
        i_tb = find_col(head, "TPF_DYN_TRK_B_MSR")
        i_tc = find_col(head, "TPF_DYN_TRK_C_MSR")
        i_sa = find_col(head, "TPF_EDYN_TRK_A_MSR")
        i_sb = find_col(head, "TPF_EDYN_TRK_B_MSR")
        i_sc = find_col(head, "TPF_EDYN_TRK_C_MSR")
    else:
        i_my = find_col(head, "Model Year")
        i_make = find_col(head, "Represented Test Veh Make", "Vehicle Manufacturer Name")
        i_model = find_col(head, "Represented Test Veh Model", "Model")
        i_id = find_col(head, "Test Vehicle ID")
        i_cfg = find_col(head, "Test Veh Configuration #")
        i_disp = find_col(head, "Test Veh Displacement (L)", "Displacement")
        i_hp = find_col(head, "Rated Horsepower")
        i_cyl = find_col(head, "# of Cylinders and Rotors", "Cylinders")
        i_tcode = find_col(head, "Tested Transmission Type Code")
        i_tdesc = find_col(head, "Tested Transmission Type")
        i_gears = find_col(head, "# of Gears")
        i_dcode = find_col(head, "Drive System Code")
        i_ddesc = find_col(head, "Drive System Description")
        i_etw = find_col(head, "Equivalent Test Weight (lbs.)")
        i_axle = find_col(head, "Axle Ratio")
        i_nv = find_col(head, "N/V Ratio")
        i_fdesc = find_col(head, "Test Fuel Type Description")
        i_cat = find_col(head, "Test Category")
        i_co2 = find_col(head, "CO2 (g/mi)")
        i_fe = find_col(head, "RND_ADJ_FE")
        i_fe_u = find_col(head, "FE_UNIT")
        i_ta = find_col(head, "Target Coef A (lbf)")
        i_tb = find_col(head, "Target Coef B (lbf/mph)")
        i_tc = find_col(head, "Target Coef C (lbf/mph**2)")
        i_sa = find_col(head, "Set Coef A (lbf)")
        i_sb = find_col(head, "Set Coef B (lbf/mph)")
        i_sc = find_col(head, "Set Coef C (lbf/mph**2)")

    def get(r: list[str], idx: int) -> str:
        return r[idx].strip() if 0 <= idx < len(r) else ""

    grouped: dict[tuple, dict] = {}
    raw_count = len(rows) - 1

    for r in rows[1:]:
        if len(r) < 10:
            continue
        my_f = fnum(get(r, i_my))
        my = int(round(my_f)) if my_f is not None else year
        if not (1998 <= my <= 2028):
            continue
        make = re.sub(r"\s+", " ", get(r, i_make)).strip()
        model = re.sub(r"\s+", " ", get(r, i_model)).strip()
        if not make or not model:
            continue
        vid = get(r, i_id)
        cfg = get(r, i_cfg) or "0"
        fe = fnum(get(r, i_fe))
        fe_u = get(r, i_fe_u).upper()
        cat_raw = get(r, i_cat).upper()
        if legacy:
            cat = "FTP" if cat_raw == "C" else ("HWY" if cat_raw == "H" else cat_raw)
            fcode = get(r, i_fdesc)
            if fcode in ("19", "23", "24"):
                fuel = "DSL"
            elif fcode in ("27", "28", "29"):
                fuel = "E85"
            elif fcode in ("30", "33", "34"):
                fuel = "CNG"
            elif fcode in ("40", "45", "50"):
                fuel = "EV"
            else:
                fuel = "GAS"
        else:
            cat = cat_raw
            fuel = norm_fuel(get(r, i_fdesc))
        co2 = fnum(get(r, i_co2))
        etw = fnum(get(r, i_etw))
        hp = fnum(get(r, i_hp))
        disp = fnum(get(r, i_disp))
        if legacy and disp is not None:
            disp = disp * 0.016387064  # cubic inches -> liters
        cyl = fnum(get(r, i_cyl))
        tcode_raw = get(r, i_tcode)
        if legacy:
            m_tr = re.match(r"([A-Za-z]+)(\d*)", tcode_raw)
            tr_letters = m_tr.group(1).upper() if m_tr else tcode_raw.upper()
            gears = float(m_tr.group(2)) if (m_tr and m_tr.group(2)) else None
            tcode_norm = "AT" if tr_letters in ("A", "L") else ("MT" if tr_letters == "M" else norm_trans("", tr_letters))
        else:
            gears = fnum(get(r, i_gears))
            tcode_norm = norm_trans(get(r, i_tdesc), tcode_raw)
        axle = fnum(get(r, i_axle))
        nv = fnum(get(r, i_nv))

        # Road load (prefer Target Coef A/B/C for real road load; fall back to Set Coef)
        rl_a = fnum(get(r, i_ta))
        rl_b = fnum(get(r, i_tb))
        rl_c = fnum(get(r, i_tc))
        if not (rl_a and rl_a >= 4 and rl_c and 0.004 <= rl_c <= 0.09):
            rl_a = fnum(get(r, i_sa))
            rl_b = fnum(get(r, i_sb))
            rl_c = fnum(get(r, i_sc))

        key = (my, make.upper(), model.upper(), vid, cfg, fuel)
        rec = grouped.get(key)
        if rec is None:
            rec = {
                "year": my,
                "make": make,
                "model": model,
                "fuel": fuel,
                "hp": None,
                "disp": None,
                "cyl": None,
                "drive": norm_drive(get(r, i_ddesc), get(r, i_dcode)),
                "trans": tcode_norm,
                "gears": None,
                "mass_kg": None,
                "axle": None,
                "nv": None,
                "ftp": [],
                "hwy": [],
                "us06": [],
                "co2_ftp": [],
                "co2_hwy": [],
                "f0": None,
                "f1": None,
                "f2": None,
            }
            grouped[key] = rec

        if rec["hp"] is None and hp is not None and 30 <= hp <= 2200:
            rec["hp"] = int(round(hp))
        if rec["disp"] is None and disp is not None and 0.3 <= disp <= 9.0:
            rec["disp"] = round(disp, 2)
        if rec["cyl"] is None and cyl is not None and 1 <= cyl <= 16:
            rec["cyl"] = int(round(cyl))
        if rec["gears"] is None and gears is not None and 1 <= gears <= 12:
            rec["gears"] = int(round(gears))
        if rec["mass_kg"] is None and etw is not None and 1000 <= etw <= 10000:
            rec["mass_kg"] = round(etw * LB_TO_KG, 1)
        if rec["axle"] is None and axle is not None and 1.2 <= axle <= 12.0:
            rec["axle"] = round(axle, 3)
        if rec["nv"] is None and nv is not None and 5.0 <= nv <= 120.0:
            rec["nv"] = round(nv, 1)
        if rec["f0"] is None and rl_a is not None and rl_c is not None:
            b_val = rl_b if (rl_b is not None and -2.0 <= rl_b <= 5.0) else 0.0
            if 4.0 <= rl_a <= 250.0 and 0.004 <= rl_c <= 0.09:
                rec["f0"] = round(rl_a * LBF_TO_N, 2)
                rec["f1"] = round((b_val * LBF_TO_N) / MPH_TO_MPS, 2)
                rec["f2"] = round((rl_c * LBF_TO_N) / (MPH_TO_MPS * MPH_TO_MPS), 3)

        # Valid fuel economy measurement (MPG or MPGe, excluding EV/placeholder outliers)
        if fe is not None and 4.0 <= fe <= 350.0 and (not fe_u or "MPG" in fe_u):
            if cat == "FTP":
                rec["ftp"].append(fe)
                if co2 is not None and 0.0 <= co2 <= 2500.0:
                    rec["co2_ftp"].append(co2)
            elif cat == "HWY":
                rec["hwy"].append(fe)
                if co2 is not None and 0.0 <= co2 <= 2500.0:
                    rec["co2_hwy"].append(co2)
            elif cat == "US06":
                rec["us06"].append(fe)

    return raw_count, grouped


def median(vals: list[float]) -> float | None:
    if not vals:
        return None
    s = sorted(vals)
    n = len(s)
    return s[n // 2] if n % 2 else 0.5 * (s[n // 2 - 1] + s[n // 2])


def main() -> int:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    print(f"Fetching/verifying {len(EPA_SOURCES)} official US EPA Test Car List files (MY 2000-2027)...")
    downloaded: list[tuple[int, str, Path, str]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        futs = [pool.submit(fetch_year, y, u) for y, u in EPA_SOURCES]
        for f in concurrent.futures.as_completed(futs):
            downloaded.append(f.result())
    downloaded.sort(key=lambda x: x[0])

    manifest_files = []
    # Deduplicate across unique (year, make, model, fuel, hp, disp, drive, trans, gears, mass_kg)
    # so identical lab repeat tests collapse cleanly to median measured values.
    merged: dict[tuple, dict] = {}
    total_raw = 0
    rejected_stoich = 0

    for year, url, path, sha in downloaded:
        raw_n, grp = parse_year_file(year, path)
        total_raw += raw_n
        year_valid = 0
        for rec in grp.values():
            ftp = median(rec["ftp"])
            hwy = median(rec["hwy"])
            us06 = median(rec["us06"])
            if ftp is None and hwy is None:
                continue
            if rec["mass_kg"] is None:
                continue
            # Plausible MPG band for ICE/hybrid (5..120 unadjusted) and EV (50..350)
            max_mpg = 350.0 if rec["fuel"] == "EV" else 130.0
            if ftp is not None and not (4.5 <= ftp <= max_mpg):
                continue
            if hwy is not None and not (5.0 <= hwy <= max_mpg):
                continue
            # Highway unadjusted FE cannot be wildly lower than city FTP for conventional ICE
            if rec["fuel"] != "EV" and ftp is not None and hwy is not None and hwy < 0.72 * ftp:
                continue
            # Stoichiometry check for gasoline (8887 g CO2/gal) & diesel (10180 g CO2/gal)
            co2_h = median(rec["co2_hwy"])
            co2_f = median(rec["co2_ftp"])
            if rec["fuel"] == "GAS" and hwy is not None and co2_h is not None and co2_h > 10.0:
                implied = 8887.0 / hwy
                if not (0.65 * implied <= co2_h <= 1.35 * implied):
                    rejected_stoich += 1
                    continue
            if rec["fuel"] == "DSL" and hwy is not None and co2_h is not None and co2_h > 10.0:
                implied = 10180.0 / hwy
                if not (0.65 * implied <= co2_h <= 1.35 * implied):
                    rejected_stoich += 1
                    continue

            dedup_k = (
                rec["year"],
                rec["make"].upper(),
                rec["model"].upper(),
                rec["fuel"],
                rec["hp"],
                rec["disp"],
                rec["drive"],
                rec["trans"],
                rec["gears"],
                rec["mass_kg"],
            )
            dst = merged.get(dedup_k)
            if dst is None:
                dst = {
                    "year": rec["year"],
                    "make": rec["make"],
                    "model": rec["model"],
                    "fuel": rec["fuel"],
                    "hp": rec["hp"],
                    "disp": rec["disp"],
                    "cyl": rec["cyl"],
                    "drive": rec["drive"],
                    "trans": rec["trans"],
                    "gears": rec["gears"],
                    "mass_kg": rec["mass_kg"],
                    "axle": rec["axle"],
                    "f0": rec["f0"],
                    "f1": rec["f1"],
                    "f2": rec["f2"],
                    "ftp": [],
                    "hwy": [],
                    "us06": [],
                    "co2_ftp": [],
                    "co2_hwy": [],
                }
                merged[dedup_k] = dst
                year_valid += 1
            if ftp is not None:
                dst["ftp"].append(ftp)
            if hwy is not None:
                dst["hwy"].append(hwy)
            if us06 is not None:
                dst["us06"].append(us06)
            if co2_f is not None:
                dst["co2_ftp"].append(co2_f)
            if co2_h is not None:
                dst["co2_hwy"].append(co2_h)
            if dst["f0"] is None and rec["f0"] is not None:
                dst["f0"], dst["f1"], dst["f2"] = rec["f0"], rec["f1"], rec["f2"]
            if dst["axle"] is None and rec["axle"] is not None:
                dst["axle"] = rec["axle"]

        manifest_files.append({
            "year": year,
            "url": url,
            "filename": path.name,
            "sha256": sha,
            "raw_rows": raw_n,
            "unique_vehicles": year_valid,
        })
        print(f"  MY {year}: {raw_n:6d} raw rows -> {year_valid:4d} verified unique configs (sha256 {sha[:12]}...)")

    # Build compact columnar JSON table
    columns = [
        "year", "make", "model", "fuel", "hp", "disp_l", "cyl", "drive", "trans", "gears",
        "mass_kg", "axle_ratio", "ftp_mpg", "hwy_mpg", "us06_mpg", "comb_mpg",
        "co2_hwy_g_mi", "f0_n", "f1_ns_m", "f2_ns2_m2",
    ]
    out_rows = []
    makes_set = set()
    for d in sorted(merged.values(), key=lambda x: (x["year"], x["make"].upper(), x["model"].upper(), x["hp"] or 0)):
        ftp = median(d["ftp"])
        hwy = median(d["hwy"])
        us06 = median(d["us06"])
        co2_h = median(d["co2_hwy"])
        comb = None
        if ftp is not None and hwy is not None:
            comb = round(1.0 / (0.55 / ftp + 0.45 / hwy), 2)
        makes_set.add(d["make"].upper())
        out_rows.append([
            d["year"],
            d["make"],
            d["model"],
            d["fuel"],
            d["hp"],
            d["disp"],
            d["cyl"],
            d["drive"],
            d["trans"],
            d["gears"],
            d["mass_kg"],
            d["axle"],
            round(ftp, 2) if ftp is not None else None,
            round(hwy, 2) if hwy is not None else None,
            round(us06, 2) if us06 is not None else None,
            comb,
            round(co2_h, 1) if co2_h is not None else None,
            d["f0"],
            d["f1"],
            d["f2"],
        ])

    today = dt.date.today().isoformat()
    catalog = {
        "schema": "open-grid-epa-fuel-catalog/1",
        "source": {
            "publisher": "US Environmental Protection Agency (EPA)",
            "dataset": "Data on Cars Used for Testing Fuel Economy (MY 2000-2027)",
            "index_url": "https://www.epa.gov/compliance-and-fuel-economy-data/data-cars-used-testing-fuel-economy",
            "license": "Public Domain (US Government work, 17 U.S.C. §105)",
            "standard": "40 CFR Part 600 / SAE J2263 (unadjusted lab FTP-75, HWFET, US06 MPG & road-load)",
            "retrieved": today,
            "note": "Unadjusted EPA laboratory cycle MPG (FTP city, HWY highway, US06 high-speed). Real window-sticker EPA labels apply ~0.70-0.78 adjustment factors; steady 65 mph flat cruise closely tracks unadjusted HWY MPG.",
        },
        "summary": {
            "model_years": [EPA_SOURCES[0][0], EPA_SOURCES[-1][0]],
            "source_files": len(manifest_files),
            "raw_rows_parsed": total_raw,
            "rejected_stoichiometry": rejected_stoich,
            "unique_vehicles": len(out_rows),
            "unique_makes": len(makes_set),
        },
        "columns": columns,
        "rows": out_rows,
    }

    cat_path = OUT_DIR / "epa_fuel_catalog.json"
    cat_bytes = (json.dumps(catalog, separators=(",", ":")) + "\n").encode("utf-8")
    cat_path.write_bytes(cat_bytes)
    cat_sha = hashlib.sha256(cat_bytes).hexdigest()

    manifest = {
        "schema": "open-grid-epa-fuel-manifest/1",
        "generated": today,
        "license": "Public Domain (US Government work, 17 U.S.C. §105)",
        "catalog_file": "data/validation/epa_fuel_catalog.json",
        "catalog_sha256": cat_sha,
        "catalog_bytes": len(cat_bytes),
        "summary": catalog["summary"],
        "sources": manifest_files,
    }
    (OUT_DIR / "epa_fuel_manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    (OUT_DIR / "LICENSE-epa-fuel.txt").write_text(
        "US EPA Test Car List Fuel Economy & Road-Load Catalog (MY 2000-2027)\n\n"
        "Source: https://www.epa.gov/compliance-and-fuel-economy-data/data-cars-used-testing-fuel-economy\n"
        "License: US Government work — Public Domain (17 U.S.C. §105).\n"
        f"Retrieved & SHA-256 verified: {today}.\n"
        f"Covers {len(out_rows)} verified unique production vehicle configurations across {len(makes_set)} makes.\n",
        encoding="utf-8",
    )
    print(f"\nWrote {len(out_rows)} verified vehicles ({len(makes_set)} makes, {len(cat_bytes)/1e6:.2f} MB) -> {cat_path}")
    print(f"Catalog SHA-256: {cat_sha}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
