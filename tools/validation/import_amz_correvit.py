#!/usr/bin/env python3
"""Apache-2.0 — Extract Kistler Correvit SFII optical sideslip (beta) & IMU telemetry
from ETH Zurich AMZ Driverless 2017 ROS 1 (.bag) dataset into a compact 20 Hz CSV.

Validation-only data extract (data/validation/external_benchmarks/ — strictly excluded from
UE 5.8 runtime staging by tools/ue5/stage_ue5_data.mjs). Zero external source code imported.
"""
from __future__ import annotations

import bz2
import csv
import hashlib
import io
import json
import math
import pathlib
import struct
import tarfile
import tempfile
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "data" / "validation" / "external_benchmarks"
URL = "https://www.dropbox.com/s/7x75ks6vo2npfv3/AMZ_driverless_2017_dataset.bag.tar.gz?dl=1"


def parse_header_fields(hdr: bytes) -> dict[str, bytes]:
    fields: dict[str, bytes] = {}
    p = 0
    n = len(hdr)
    while p + 4 <= n:
        flen = struct.unpack_from("<I", hdr, p)[0]
        p += 4
        chunk = hdr[p : p + flen]
        p += flen
        eq = chunk.find(b"=")
        if eq > 0:
            fields[chunk[:eq].decode("ascii", errors="ignore")] = chunk[eq + 1 :]
    return fields


def iter_rosbag_records(stream):
    magic = stream.readline()
    if not magic.startswith(b"#ROSBAG V2.0"):
        raise ValueError(f"Unsupported ROS bag header: {magic!r}")
    while True:
        hl_b = stream.read(4)
        if len(hl_b) < 4:
            break
        hlen = struct.unpack("<I", hl_b)[0]
        hdr = parse_header_fields(stream.read(hlen))
        dlen = struct.unpack("<I", stream.read(4))[0]
        data = stream.read(dlen)
        op = hdr.get("op", b"\x00")[0]
        yield op, hdr, data


def parse_bag_bytes(bag_stream):
    conns: dict[int, dict[str, str]] = {}
    correvit = []  # (t_s, vx, vy)
    imu = []       # (t_s, yaw_rate, ax, ay)

    def handle_record(op, hdr, data):
        if op == 7:  # CONNECTION
            cid = struct.unpack("<I", hdr["conn"])[0]
            topic = hdr.get("topic", b"").decode("utf-8", errors="ignore")
            cfields = parse_header_fields(data)
            mtype = cfields.get("type", b"").decode("utf-8", errors="ignore")
            conns[cid] = {"topic": topic, "type": mtype}
        elif op == 2:  # MESSAGE_DATA
            cid = struct.unpack("<I", hdr["conn"])[0]
            sec, nsec = struct.unpack("<II", hdr["time"])
            t = sec + nsec * 1e-9
            info = conns.get(cid)
            if not info:
                return
            topic = info["topic"]
            mtype = info["type"]
            # geometry_msgs/TwistStamped: Header(seq u32, stamp u32+u32, frame_id str) + 6x float64 (lin xyz, ang xyz)
            if "optical" in topic.lower() or ("twiststamped" in mtype.lower() and "speed" in topic.lower()):
                if len(data) < 16:
                    return
                flen = struct.unpack_from("<I", data, 12)[0]
                off = 16 + flen
                if off + 48 <= len(data):
                    vx, vy, vz, wx, wy, wz = struct.unpack_from("<6d", data, off)
                    correvit.append((t, vx, vy))
            # sensor_msgs/Imu: Header + quat(4d) + cov(9d) + ang_vel(3d) + cov(9d) + lin_acc(3d) + cov(9d)
            elif mtype == "sensor_msgs/Imu":
                if len(data) < 16:
                    return
                flen = struct.unpack_from("<I", data, 12)[0]
                off = 16 + flen
                # ang_vel starts at off + (4 + 9)*8 = off + 104; lin_acc starts at off + (4+9+3+9)*8 = off + 200
                if off + 224 <= len(data):
                    wx, wy, wz = struct.unpack_from("<3d", data, off + 104)
                    ax, ay, az = struct.unpack_from("<3d", data, off + 200)
                    imu.append((t, wz, ax, ay))

    for op, hdr, data in iter_rosbag_records(bag_stream):
        if op == 5:  # CHUNK
            comp = hdr.get("compression", b"none").decode("ascii", errors="ignore")
            raw = bz2.decompress(data) if comp == "bz2" else data
            p = 0
            n = len(raw)
            while p + 4 <= n:
                hlen = struct.unpack_from("<I", raw, p)[0]
                p += 4
                sub_hdr = parse_header_fields(raw[p : p + hlen])
                p += hlen
                dlen = struct.unpack_from("<I", raw, p)[0]
                p += 4
                sub_data = raw[p : p + dlen]
                p += dlen
                handle_record(sub_hdr.get("op", b"\x00")[0], sub_hdr, sub_data)
        else:
            handle_record(op, hdr, data)

    return conns, correvit, imu


def main() -> None:
    print("Downloading ETH Zurich AMZ 2017 ROS bag (252 MB) to temporary directory...")
    with tempfile.TemporaryDirectory() as tmpdir:
        tgz_path = pathlib.Path(tmpdir) / "amz.tar.gz"
        req = urllib.request.Request(URL, headers={"User-Agent": "OpenGrid-Validator/1.0"})
        h = hashlib.sha256()
        with urllib.request.urlopen(req, timeout=300) as r, tgz_path.open("wb") as out:
            while True:
                chunk = r.read(1 << 20)
                if not chunk:
                    break
                h.update(chunk)
                out.write(chunk)
        archive_sha = h.hexdigest()
        print(f"Downloaded {tgz_path.stat().st_size / 1e6:.1f} MB (SHA-256 {archive_sha[:12]}...)")

        with tarfile.open(tgz_path, "r:gz") as tf:
            bag_members = [m for m in tf.getmembers() if m.name.endswith(".bag")]
            print("Bag files inside archive:", [m.name for m in bag_members])
            if not bag_members:
                raise RuntimeError("No .bag file found in AMZ archive")
            fobj = tf.extractfile(bag_members[0])
            conns, correvit, imu = parse_bag_bytes(fobj)

        print("Topics discovered:")
        for cid, info in sorted(conns.items()):
            print(f"  [{cid}] {info['topic']} ({info['type']})")
        print(f"Extracted {len(correvit)} Correvit optical speed messages, {len(imu)} IMU messages")

        if not correvit:
            raise RuntimeError("No Correvit optical_speed_sensor messages parsed!")

        correvit.sort()
        imu.sort()
        t0 = correvit[0][0]
        # Resample onto clean 20 Hz grid over active driving segment (vx > 2.0 m/s)
        active = [c for c in correvit if c[1] > 2.0]
        t_start = active[0][0]
        t_end = active[-1][0]
        duration = min(t_end - t_start, 90.0)

        out_csv = OUT_DIR / "amz_correvit_optical_sideslip_20hz.csv"
        ci, ii = 0, 0
        rows = []
        peak_vx = 0.0
        peak_beta_deg = 0.0
        peak_ay = 0.0
        n_steps = int(duration * 20.0)
        for k in range(n_steps):
            tk = t_start + k * 0.05
            while ci + 1 < len(correvit) and correvit[ci + 1][0] <= tk:
                ci += 1
            while ii + 1 < len(imu) and imu[ii + 1][0] <= tk:
                ii += 1
            _, vx, vy = correvit[ci]
            _, wz, ax, ay = imu[ii] if imu else (tk, 0.0, 0.0, 0.0)
            beta_deg = math.degrees(math.atan2(vy, max(abs(vx), 0.5))) if vx > 1.5 else 0.0
            if vx > 4.0:
                peak_vx = max(peak_vx, vx)
                peak_beta_deg = max(peak_beta_deg, abs(beta_deg))
                peak_ay = max(peak_ay, abs(ay))
            rows.append([
                f"{k * 0.05:.2f}",
                f"{vx:.4f}",
                f"{vy:.4f}",
                f"{beta_deg:.3f}",
                f"{wz:.5f}",
                f"{ax:.4f}",
                f"{ay:.4f}",
            ])

        with out_csv.open("w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["t_s", "vx_mps", "vy_mps", "optical_beta_deg", "yaw_rate_rads", "ax_mps2", "ay_mps2"])
            w.writerows(rows)

        meta = {
            "source": "ETH Zurich AMZ Driverless 2017 Track Dataset (Kistler Correvit SFII optical sideslip + SBG Ellipse-N IMU)",
            "url": "https://github.com/AMZ-Racing/fsd-resources",
            "license_note": "Validation-only telemetry extract (data values only, zero GPL code); strictly excluded from UE 5.8 staging",
            "upstream_archive_sha256": archive_sha,
            "correvit_messages": len(correvit),
            "imu_messages": len(imu),
            "exported_20hz_rows": len(rows),
            "peak_vx_mps": round(peak_vx, 3),
            "peak_optical_beta_deg": round(peak_beta_deg, 3),
            "peak_ay_mps2": round(peak_ay, 3),
            "csv": out_csv.name,
        }
        (OUT_DIR / "amz_correvit_optical_sideslip.json").write_text(json.dumps(meta, indent=2) + "\n")
        print(f"-> Wrote {out_csv.relative_to(ROOT)} ({len(rows)} rows, vmax={peak_vx:.1f} m/s, peak optical beta={peak_beta_deg:.2f} deg, peak ay={peak_ay/9.80665:.2f} g)")


if __name__ == "__main__":
    main()
