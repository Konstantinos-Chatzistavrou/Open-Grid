#!/usr/bin/env python3
"""
Apache-2.0 — OpenGrid Headless RL Environment (Gymnasium-Compatible) & Automated Physics Exploit Detector.

Wraps the native 400 Hz C++20 shared library (`libopengrid_capi.so` / `.dylib` / `.dll`) directly
via Python `ctypes` with ZERO external package requirements (inherits `gymnasium.Env` if installed,
and works cleanly standalone otherwise).

Usage:
  # Run baseline pure-pursuit rollout + automated physics exploit detector + MoTeC .ld export:
  python3 tools/rl/opengrid_env.py --car tornado_gt3 --track Spa --steps 1500 --motec-out /tmp/opengrid_rl_spa

  # Import in PPO / SAC training scripts (Stable-Baselines3, CleanRL, TorchRL):
  from tools.rl.opengrid_env import OpenGridRLEnv
  env = OpenGridRLEnv(car="tornado_gt3", track="Spa")
  obs, info = env.reset()
  obs, reward, terminated, truncated, info = env.step([steer, throttle, brake])
"""

from __future__ import annotations

import argparse
import ctypes
import math
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

try:
    import numpy as np  # type: ignore
except ImportError:
    np = None  # type: ignore

try:
    import gymnasium as gym  # type: ignore
    from gymnasium import spaces  # type: ignore
    _HAS_GYMNASIUM = True
except ImportError:
    gym = None  # type: ignore
    spaces = None  # type: ignore
    _HAS_GYMNASIUM = False


REPO_ROOT = Path(__file__).resolve().parents[2]


class OgStepInput(ctypes.Structure):
    _fields_ = [
        ("steer", ctypes.c_double),
        ("throttle", ctypes.c_double),
        ("brake", ctypes.c_double),
        ("clutch", ctypes.c_double),
        ("handbrake", ctypes.c_double),
        ("gear", ctypes.c_int32),
        ("shift_up", ctypes.c_int32),
        ("shift_down", ctypes.c_int32),
        ("use_controls", ctypes.c_int32),
        ("input_device", ctypes.c_int32),
        ("auto_gearbox", ctypes.c_int32),
        ("auto_clutch", ctypes.c_int32),
    ]


class OgWheelObs(ctypes.Structure):
    _fields_ = [
        ("contact", ctypes.c_int32),
        ("_pad0", ctypes.c_int32),
        ("load_n", ctypes.c_double),
        ("slip_ratio", ctypes.c_double),
        ("slip_angle_rad", ctypes.c_double),
        ("camber_rad", ctypes.c_double),
        ("fx_n", ctypes.c_double),
        ("fy_n", ctypes.c_double),
        ("mz_nm", ctypes.c_double),
        ("pneumatic_trail_m", ctypes.c_double),
        ("adhesion_ratio", ctypes.c_double),
        ("temp_inner_c", ctypes.c_double),
        ("temp_middle_c", ctypes.c_double),
        ("temp_outer_c", ctypes.c_double),
        ("temp_carcass_c", ctypes.c_double),
        ("rim_temp_c", ctypes.c_double),
        ("pressure_kpa", ctypes.c_double),
        ("wear", ctypes.c_double),
        ("kerb_load_ratio", ctypes.c_double),
        ("brake_disc_c", ctypes.c_double),
        ("brake_skin_c", ctypes.c_double),
        ("brake_glaze", ctypes.c_double),
        ("belt_torsion_rad", ctypes.c_double),
        ("belt_lateral_m", ctypes.c_double),
        ("belt_vertical_m", ctypes.c_double),
        ("world_x", ctypes.c_double),
        ("world_y", ctypes.c_double),
        ("world_z", ctypes.c_double),
        ("susp_compression_m", ctypes.c_double),
        ("susp_vel_mps", ctypes.c_double),
    ]


class OgTelemetryObs(ctypes.Structure):
    _fields_ = [
        ("time_s", ctypes.c_double),
        ("pos_x", ctypes.c_double),
        ("pos_y", ctypes.c_double),
        ("pos_z", ctypes.c_double),
        ("yaw_rad", ctypes.c_double),
        ("pitch_rad", ctypes.c_double),
        ("roll_rad", ctypes.c_double),
        ("speed_mps", ctypes.c_double),
        ("vx_body_mps", ctypes.c_double),
        ("vy_body_mps", ctypes.c_double),
        ("yaw_rate_rads", ctypes.c_double),
        ("sideslip_rad", ctypes.c_double),
        ("ax_mps2", ctypes.c_double),
        ("ay_mps2", ctypes.c_double),
        ("az_mps2", ctypes.c_double),
        ("engine_rpm", ctypes.c_double),
        ("engine_max_rpm", ctypes.c_double),
        ("throttle_applied", ctypes.c_double),
        ("brake_applied", ctypes.c_double),
        ("steer_rack_torque_nm", ctypes.c_double),
        ("steering_column_torque_nm", ctypes.c_double),
        ("front_adhesion_ratio", ctypes.c_double),
        ("front_ride_height_m", ctypes.c_double),
        ("rear_ride_height_m", ctypes.c_double),
        ("aero_df_front_n", ctypes.c_double),
        ("aero_df_rear_n", ctypes.c_double),
        ("track_s_m", ctypes.c_double),
        ("track_length_m", ctypes.c_double),
        ("track_e_y_m", ctypes.c_double),
        ("track_e_psi_rad", ctypes.c_double),
        ("track_half_width_m", ctypes.c_double),
        ("curv_lookahead", ctypes.c_double * 4),
        ("lap_time_s", ctypes.c_double),
        ("last_lap_s", ctypes.c_double),
        ("best_lap_s", ctypes.c_double),
        ("distance_m", ctypes.c_double),
        ("abs_abuse_s", ctypes.c_double),
        ("off_track_s", ctypes.c_double),
        ("peak_total_g", ctypes.c_double),
        ("gear", ctypes.c_int32),
        ("lap_count", ctypes.c_int32),
        ("abs_active", ctypes.c_int32),
        ("tc_active", ctypes.c_int32),
        ("kerb_hit_count", ctypes.c_int32),
        ("nan_detected", ctypes.c_int32),
        ("_pad1", ctypes.c_int32),
        ("_pad2", ctypes.c_int32),
        ("wheels", OgWheelObs * 4),
    ]


def find_capi_library(explicit_path: Optional[str] = None) -> Path:
    if explicit_path:
        p = Path(explicit_path)
        if p.is_file():
            return p
        raise FileNotFoundError(f"OpenGrid C-API library not found at {explicit_path}")

    env_path = os.environ.get("OPENGRID_CAPI_LIB")
    if env_path and Path(env_path).is_file():
        return Path(env_path)

    if sys.platform.startswith("win"):
        names = ["opengrid_capi.dll", "Release/opengrid_capi.dll"]
    elif sys.platform == "darwin":
        names = ["libopengrid_capi.dylib"]
    else:
        names = ["libopengrid_capi.so"]

    for build_dir in [REPO_ROOT / "core" / "build", REPO_ROOT / "core" / "build-release", Path.cwd()]:
        for name in names:
            cand = build_dir / name
            if cand.is_file():
                return cand
    raise FileNotFoundError(
        "Could not locate libopengrid_capi. Build it with:\n"
        "  cmake -S core -B core/build -DCMAKE_BUILD_TYPE=Release && cmake --build core/build --target opengrid_capi -j"
    )


def load_capi(lib_path: Optional[str] = None) -> ctypes.CDLL:
    path = find_capi_library(lib_path)
    lib = ctypes.CDLL(str(path))

    lib.og_capi_abi_version.argtypes = []
    lib.og_capi_abi_version.restype = ctypes.c_uint32

    lib.og_sim_create.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int32]
    lib.og_sim_create.restype = ctypes.c_void_p

    lib.og_sim_destroy.argtypes = [ctypes.c_void_p]
    lib.og_sim_destroy.restype = None

    lib.og_sim_reset.argtypes = [
        ctypes.c_void_p, ctypes.c_double, ctypes.c_double, ctypes.c_double, ctypes.c_double, ctypes.c_int32
    ]
    lib.og_sim_reset.restype = ctypes.c_int32

    lib.og_sim_reset_on_track.argtypes = [ctypes.c_void_p, ctypes.c_double, ctypes.c_double, ctypes.c_int32]
    lib.og_sim_reset_on_track.restype = ctypes.c_int32

    lib.og_sim_step.argtypes = [
        ctypes.c_void_p, ctypes.POINTER(OgStepInput), ctypes.c_int32, ctypes.POINTER(OgTelemetryObs)
    ]
    lib.og_sim_step.restype = ctypes.c_int32

    lib.og_sim_observe.argtypes = [ctypes.c_void_p, ctypes.POINTER(OgTelemetryObs)]
    lib.og_sim_observe.restype = ctypes.c_int32

    lib.og_sim_set_road_water.argtypes = [ctypes.c_void_p, ctypes.c_double]
    lib.og_sim_set_road_water.restype = None

    lib.og_sim_set_assists.argtypes = [ctypes.c_void_p, ctypes.c_int32, ctypes.c_int32, ctypes.c_int32]
    lib.og_sim_set_assists.restype = None

    lib.og_sim_motec_start.argtypes = [ctypes.c_void_p, ctypes.c_double, ctypes.c_char_p, ctypes.c_char_p]
    lib.og_sim_motec_start.restype = ctypes.c_int32

    lib.og_sim_motec_write.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
    lib.og_sim_motec_write.restype = ctypes.c_int32

    lib.og_sim_motec_sample_count.argtypes = [ctypes.c_void_p]
    lib.og_sim_motec_sample_count.restype = ctypes.c_int32

    lib.og_sim_get_track_points.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_double), ctypes.c_int32]
    lib.og_sim_get_track_points.restype = ctypes.c_int32

    lib.og_sim_last_error.argtypes = []
    lib.og_sim_last_error.restype = ctypes.c_char_p

    abi = lib.og_capi_abi_version()
    if abi != 1:
        raise RuntimeError(f"Unexpected OpenGrid C-API ABI version {abi} (expected 1)")
    return lib


def resolve_car_path(car: str) -> Path:
    p = Path(car)
    if p.is_file():
        return p
    cand = REPO_ROOT / "data" / "cars" / (car if car.endswith(".json") else f"{car}.json")
    if cand.is_file():
        return cand
    raise FileNotFoundError(f"Car config not found: {car}")


def resolve_track_path(track: Optional[str]) -> Optional[Path]:
    if not track or track.lower() in ("none", "skidpad"):
        return None
    p = Path(track)
    if p.is_file():
        return p
    for base in [
        REPO_ROOT / "data" / "tracks_3d",
        REPO_ROOT / "data" / "validation" / "tracks-extra",
        REPO_ROOT / "data" / "validation" / "racetrack-database",
        REPO_ROOT / "data" / "tracks",
    ]:
        for suffix in ("", ".track3d.json", ".csv", ".json"):
            cand = base / f"{track}{suffix}"
            if cand.is_file():
                return cand
            cand_low = base / f"{track.lower()}{suffix}"
            if cand_low.is_file():
                return cand_low
    raise FileNotFoundError(f"Track file not found: {track}")


_BaseEnv = gym.Env if _HAS_GYMNASIUM else object


class OpenGridRLEnv(_BaseEnv):
    """
    20-D continuous observation, 3-D continuous action ([steer, throttle, brake]) RL environment
    backed by OpenGrid's deterministic 400 Hz C++20 physics engine.
    Default policy control rate: 50 Hz (8 physics substeps per env.step()).
    """

    OBS_DIM = 20

    def __init__(
        self,
        car: str = "tornado_gt3",
        track: Optional[str] = "Spa",
        skidpad_mode: bool = False,
        substeps: int = 8,
        max_steps: int = 4000,
        start_speed_mps: float = 25.0,
        lib_path: Optional[str] = None,
    ) -> None:
        super().__init__()
        self.lib = load_capi(lib_path)
        self.car_path = resolve_car_path(car)
        self.track_path = resolve_track_path(track)
        self.skidpad_mode = bool(skidpad_mode or self.track_path is None)
        self.substeps = max(1, int(substeps))
        self.max_steps = int(max_steps)
        self.start_speed_mps = float(start_speed_mps)

        track_bytes = str(self.track_path).encode("utf-8") if self.track_path else None
        self.handle = self.lib.og_sim_create(
            str(self.car_path).encode("utf-8"),
            track_bytes,
            1 if self.skidpad_mode else 0,
        )
        if not self.handle:
            err = self.lib.og_sim_last_error().decode("utf-8", errors="replace")
            raise RuntimeError(f"og_sim_create failed: {err}")

        self.obs_raw = OgTelemetryObs()
        self.step_count = 0
        self.prev_s = 0.0
        self.max_g_seen = 0.0
        self.max_slip_angle_deg = 0.0

        if _HAS_GYMNASIUM and np is not None:
            self.action_space = spaces.Box(
                low=np.array([-1.0, 0.0, 0.0], dtype=np.float32),
                high=np.array([1.0, 1.0, 1.0], dtype=np.float32),
                dtype=np.float32,
            )
            self.observation_space = spaces.Box(
                low=-np.inf, high=np.inf, shape=(self.OBS_DIM,), dtype=np.float32
            )

    def _obs_vector(self, o: OgTelemetryObs) -> Any:
        vec = [
            o.speed_mps / 80.0,
            o.vx_body_mps / 80.0,
            o.vy_body_mps / 20.0,
            o.yaw_rate_rads,
            o.sideslip_rad,
            o.ax_mps2 / 25.0,
            o.ay_mps2 / 25.0,
            o.track_e_y_m / max(o.track_half_width_m, 1.0),
            o.track_e_psi_rad,
            o.curv_lookahead[0] * 50.0,
            o.curv_lookahead[1] * 50.0,
            o.curv_lookahead[2] * 50.0,
            o.curv_lookahead[3] * 50.0,
            o.front_adhesion_ratio,
            o.steering_column_torque_nm / 25.0,
            o.wheels[0].slip_angle_rad,
            o.wheels[1].slip_angle_rad,
            o.wheels[2].slip_angle_rad,
            o.wheels[3].slip_angle_rad,
            o.engine_rpm / max(o.engine_max_rpm, 1000.0),
        ]
        if np is not None:
            return np.asarray(vec, dtype=np.float32)
        return vec

    def reset(
        self,
        *,
        seed: Optional[int] = None,
        options: Optional[Dict[str, Any]] = None,
    ) -> Tuple[Any, Dict[str, Any]]:
        opts = options or {}
        s_m = float(opts.get("s_m", 0.0))
        speed = float(opts.get("speed_mps", self.start_speed_mps))
        gear = int(opts.get("gear", 3 if speed > 15.0 else 2))
        if self.track_path is not None:
            self.lib.og_sim_reset_on_track(self.handle, s_m, speed, gear)
        else:
            self.lib.og_sim_reset(self.handle, 0.0, 0.0, 0.0, speed, gear)
        self.lib.og_sim_observe(self.handle, ctypes.byref(self.obs_raw))
        self.step_count = 0
        self.prev_s = self.obs_raw.track_s_m
        self.max_g_seen = 0.0
        self.max_slip_angle_deg = 0.0
        return self._obs_vector(self.obs_raw), {"raw": self.obs_raw}

    def step(self, action: Any) -> Tuple[Any, float, bool, bool, Dict[str, Any]]:
        steer = float(max(-1.0, min(1.0, action[0])))
        throttle = float(max(0.0, min(1.0, action[1])))
        brake = float(max(0.0, min(1.0, action[2])))

        inp = OgStepInput(
            steer=steer,
            throttle=throttle,
            brake=brake,
            clutch=0.0,
            handbrake=0.0,
            gear=-1,
            shift_up=0,
            shift_down=0,
            use_controls=0,
            input_device=2,
            auto_gearbox=1,
            auto_clutch=1,
        )
        self.lib.og_sim_step(self.handle, ctypes.byref(inp), self.substeps, ctypes.byref(self.obs_raw))
        self.step_count += 1
        o = self.obs_raw

        # Arc-length progress (handles closed-circuit wraparound)
        if o.track_length_m > 1.0:
            ds = o.track_s_m - self.prev_s
            if ds < -0.5 * o.track_length_m:
                ds += o.track_length_m
            elif ds > 0.5 * o.track_length_m:
                ds -= o.track_length_m
            self.prev_s = o.track_s_m
        else:
            ds = o.speed_mps * (self.substeps / 400.0)

        off_track = abs(o.track_e_y_m) > o.track_half_width_m
        lat_pen = 0.25 * (o.track_e_y_m / max(o.track_half_width_m, 1.0)) ** 2
        slip_pen = 0.15 * abs(o.sideslip_rad)
        reward = float(ds - lat_pen - slip_pen - (2.0 if off_track else 0.0))

        total_g = math.hypot(o.ax_mps2, o.ay_mps2) / 9.80665
        if total_g > self.max_g_seen:
            self.max_g_seen = total_g
        for w in range(4):
            sa = abs(math.degrees(o.wheels[w].slip_angle_rad))
            if sa > self.max_slip_angle_deg:
                self.max_slip_angle_deg = sa

        terminated = bool(o.nan_detected or abs(o.track_e_y_m) > o.track_half_width_m + 10.0)
        truncated = self.step_count >= self.max_steps
        info = {
            "speed_mps": o.speed_mps,
            "track_s_m": o.track_s_m,
            "track_e_y_m": o.track_e_y_m,
            "lap_count": o.lap_count,
            "abs_abuse_s": o.abs_abuse_s,
            "off_track_s": o.off_track_s,
            "peak_total_g": o.peak_total_g,
            "kerb_hit_count": o.kerb_hit_count,
            "nan_detected": bool(o.nan_detected),
            "front_adhesion_ratio": o.front_adhesion_ratio,
        }
        return self._obs_vector(o), reward, terminated, truncated, info

    def start_motec(self, rate_hz: float = 60.0, driver: str = "OpenGrid RL Agent", venue: Optional[str] = None) -> None:
        v = venue or (self.track_path.stem if self.track_path else "Skidpad")
        self.lib.og_sim_motec_start(self.handle, float(rate_hz), driver.encode("utf-8"), v.encode("utf-8"))

    def write_motec(self, base_path: str) -> int:
        rc = self.lib.og_sim_motec_write(self.handle, str(base_path).encode("utf-8"))
        if rc != 0:
            err = self.lib.og_sim_last_error().decode("utf-8", errors="replace")
            raise RuntimeError(f"og_sim_motec_write failed: {err}")
        return int(self.lib.og_sim_motec_sample_count(self.handle))

    def exploit_report(self) -> Dict[str, Any]:
        o = self.obs_raw
        flags: List[str] = []
        if o.nan_detected:
            flags.append("NAN_STATE_DETECTED")
        if o.peak_total_g > 4.5:
            flags.append(f"UNPHYSICAL_G_SPIKE({o.peak_total_g:.2f}g)")
        if o.time_s > 2.0 and (o.abs_abuse_s / max(o.time_s, 1e-6)) > 0.35:
            flags.append(f"ABS_100PCT_ABUSE({o.abs_abuse_s:.2f}s)")
        return {
            "clean": len(flags) == 0,
            "flags": flags,
            "sim_time_s": o.time_s,
            "distance_m": o.distance_m,
            "peak_total_g": o.peak_total_g,
            "abs_abuse_s": o.abs_abuse_s,
            "off_track_s": o.off_track_s,
            "kerb_hit_count": o.kerb_hit_count,
            "max_wheel_slip_deg": self.max_slip_angle_deg,
        }

    def close(self) -> None:
        if getattr(self, "handle", None):
            self.lib.og_sim_destroy(self.handle)
            self.handle = None

    def __del__(self) -> None:
        self.close()


def pure_pursuit_policy(o: OgTelemetryObs) -> Tuple[float, float, float]:
    """Lightweight closed-loop driver for automated RL env smoke testing & exploit scanning."""
    k_near = o.curv_lookahead[0]
    k_mid = o.curv_lookahead[1]
    k_far = max(abs(o.curv_lookahead[1]), abs(o.curv_lookahead[2]), abs(o.curv_lookahead[3]))
    # Cornering speed target (conservative ~1.35 g)
    v_target = min(72.0, math.sqrt(13.2 / max(k_far, 1e-4)))
    steer = -0.10 * o.track_e_y_m - 0.85 * o.track_e_psi_rad + 14.0 * k_near + 8.0 * k_mid
    steer = max(-1.0, min(1.0, steer))
    dv = v_target - o.speed_mps
    if dv >= 0.0:
        throttle = min(1.0, 0.25 + 0.12 * dv)
        brake = 0.0
    else:
        throttle = 0.0
        brake = min(0.85, -0.10 * dv)
    return steer, throttle, brake


def main() -> int:
    ap = argparse.ArgumentParser(description="OpenGrid C-API RL Environment + Automated Exploit Detector")
    ap.add_argument("--car", default="tornado_gt3", help="Car name or JSON path (default: tornado_gt3)")
    ap.add_argument("--track", default="Spa", help="Track name/CSV/JSON or 'skidpad' (default: Spa)")
    ap.add_argument("--steps", type=int, default=1000, help="RL control steps at 50 Hz (default: 1000 = 20 s)")
    ap.add_argument("--substeps", type=int, default=8, help="400 Hz physics substeps per step (default: 8)")
    ap.add_argument("--motec-out", default=None, help="Optional base path to export MoTeC .ld/.ldx")
    args = ap.parse_args()

    env = OpenGridRLEnv(car=args.car, track=args.track, substeps=args.substeps, max_steps=args.steps)
    try:
        env.reset()
        if args.motec_out:
            env.start_motec(rate_hz=60.0)

        t0 = time.perf_counter()
        total_reward = 0.0
        steps_ran = 0
        for _ in range(args.steps):
            action = pure_pursuit_policy(env.obs_raw)
            _, rew, term, trunc, _ = env.step(action)
            total_reward += rew
            steps_ran += 1
            if term or trunc:
                break
        wall = max(time.perf_counter() - t0, 1e-9)
        physics_ticks = steps_ran * args.substeps
        report = env.exploit_report()

        print(f"OpenGrid RL Rollout: car={env.car_path.stem} track={args.track} gymnasium={_HAS_GYMNASIUM}")
        print(
            f"  steps={steps_ran} ({physics_ticks} x 400Hz ticks in {wall:.3f}s -> "
            f"{physics_ticks / wall:,.0f} ticks/s, {physics_ticks / wall / 400.0:.1f}x real-time)"
        )
        print(
            f"  sim_time={report['sim_time_s']:.2f}s  dist={report['distance_m']:.1f}m  "
            f"peak_g={report['peak_total_g']:.2f}g  off_track={report['off_track_s']:.2f}s  "
            f"abs_abuse={report['abs_abuse_s']:.2f}s  reward={total_reward:.1f}"
        )
        print(f"  exploit_detector: {'CLEAN' if report['clean'] else 'FLAGS: ' + ', '.join(report['flags'])}")

        if args.motec_out:
            n_rows = env.write_motec(args.motec_out)
            print(f"  motec_export: {args.motec_out}.ld (+ .ldx), {n_rows} samples @ 60 Hz")

        return 0 if report["clean"] else 2
    finally:
        env.close()


if __name__ == "__main__":
    raise SystemExit(main())
