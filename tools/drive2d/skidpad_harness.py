#!/usr/bin/env python3
"""
Apache-2.0 — OpenGrid Zero-GPU 60 FPS 2D Skidpad / Cone / Kerb / Circuit Controller Drive Harness.

Drives the exact native 400 Hz C++20 `rs_core` physics engine (`libopengrid_capi`) from your browser
with an Xbox / PlayStation / Wheel Gamepad or Keyboard at a locked 60 FPS even on low-spec laptops
(zero WebGPU, zero Three.js, zero external dependencies).

Features:
  - Painted 5 cm rumble kerbs, skidpad apex kerb arc, 3.5 mm standing-water puddle, and slalom cones
    (matching SkidpadGround in core/src/c_api.cpp 1:1) + live switcher to Spa/BrandsHatch/Monza/Silverstone/Suzuka
  - Live 25-car fleet switcher, wet-road slider, ABS/TC/ESC & auto-gearbox toggles
  - Race-Engineer HUD: 400 Hz DD steering column torque, front adhesion & pneumatic-trail collapse bar,
    live G-G friction circle trail, 4-wheel I/M/O + Rim + PSI + 4-node brake skin temperatures
  - One-click 112-channel MoTeC i2 Pro (.ld / .ldx) session export

Usage:
  python3 tools/drive2d/skidpad_harness.py --port 8765
  # Then open http://127.0.0.1:8765 in any browser (or pass --open)
"""

from __future__ import annotations

import argparse
import ctypes
import json
import math
import sys
import tempfile
import threading
import time
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "tools" / "rl"))

from opengrid_env import (  # noqa: E402
    OgStepInput,
    OgTelemetryObs,
    load_capi,
    resolve_car_path,
    resolve_track_path,
)


def list_fleet_cars() -> List[str]:
    cars: List[str] = []
    for p in sorted((REPO_ROOT / "data" / "cars").glob("*.json")):
        try:
            with p.open("r", encoding="utf-8") as f:
                head = f.read(512)
            if '"car/1"' in head:
                cars.append(p.stem)
        except OSError:
            continue
    return cars or ["tornado_gt3", "vela_gt"]


class SimSession:
    def __init__(self, car: str = "tornado_gt3", track: str = "skidpad", lib_path: Optional[str] = None) -> None:
        self.lib = load_capi(lib_path)
        self.lock = threading.Lock()
        self.handle: Optional[int] = None
        self.obs = OgTelemetryObs()
        self.car_name = car
        self.track_name = track
        self.water_mm = 0.0
        self.abs_on = True
        self.tc_on = True
        self.esc_on = False
        self._create(car, track)

    def _create(self, car: str, track: str) -> None:
        if self.handle:
            self.lib.og_sim_destroy(self.handle)
            self.handle = None
        car_path = resolve_car_path(car)
        track_path = resolve_track_path(track)
        skidpad = 1 if track_path is None else 0
        self.handle = self.lib.og_sim_create(
            str(car_path).encode("utf-8"),
            str(track_path).encode("utf-8") if track_path else None,
            skidpad,
        )
        if not self.handle:
            err = self.lib.og_sim_last_error().decode("utf-8", errors="replace")
            raise RuntimeError(f"og_sim_create failed: {err}")
        self.car_name = car_path.stem
        self.track_name = track_path.stem if track_path else "skidpad"
        self.lib.og_sim_set_road_water(self.handle, self.water_mm)
        self.lib.og_sim_set_assists(
            self.handle, int(self.abs_on), int(self.tc_on), int(self.esc_on)
        )
        if track_path is not None:
            self.lib.og_sim_reset_on_track(self.handle, 0.0, 0.0, 2)
        else:
            self.lib.og_sim_reset(self.handle, 0.0, 0.0, 0.0, 0.0, 2)
        self.lib.og_sim_motec_start(
            self.handle,
            60.0,
            b"OpenGrid 2D Driver",
            self.track_name.encode("utf-8"),
        )
        self.lib.og_sim_observe(self.handle, ctypes.byref(self.obs))

    def switch(self, car: str, track: str) -> Dict[str, Any]:
        with self.lock:
            self._create(car, track)
            return self._serialize()

    def reset(self) -> Dict[str, Any]:
        with self.lock:
            if self.track_name != "skidpad":
                self.lib.og_sim_reset_on_track(self.handle, 0.0, 0.0, 2)
            else:
                self.lib.og_sim_reset(self.handle, 0.0, 0.0, 0.0, 0.0, 2)
            self.lib.og_sim_motec_start(
                self.handle,
                60.0,
                b"OpenGrid 2D Driver",
                self.track_name.encode("utf-8"),
            )
            self.lib.og_sim_observe(self.handle, ctypes.byref(self.obs))
            return self._serialize()

    def configure(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        with self.lock:
            if "water_mm" in payload:
                self.water_mm = max(0.0, min(5.0, float(payload["water_mm"])))
                self.lib.og_sim_set_road_water(self.handle, self.water_mm)
            if any(k in payload for k in ("abs", "tc", "esc")):
                self.abs_on = bool(payload.get("abs", self.abs_on))
                self.tc_on = bool(payload.get("tc", self.tc_on))
                self.esc_on = bool(payload.get("esc", self.esc_on))
                self.lib.og_sim_set_assists(
                    self.handle, int(self.abs_on), int(self.tc_on), int(self.esc_on)
                )
            return {
                "water_mm": self.water_mm,
                "abs": self.abs_on,
                "tc": self.tc_on,
                "esc": self.esc_on,
            }

    def step(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        with self.lock:
            substeps = max(1, min(32, int(payload.get("substeps", 7))))
            inp = OgStepInput(
                steer=float(payload.get("steer", 0.0)),
                throttle=float(payload.get("throttle", 0.0)),
                brake=float(payload.get("brake", 0.0)),
                clutch=float(payload.get("clutch", 0.0)),
                handbrake=float(payload.get("handbrake", 0.0)),
                gear=int(payload.get("gear", -1)),
                shift_up=1 if payload.get("shift_up") else 0,
                shift_down=1 if payload.get("shift_down") else 0,
                use_controls=1 if payload.get("use_controls", True) else 0,
                input_device=int(payload.get("input_device", 0)),
                auto_gearbox=1 if payload.get("auto_gearbox", True) else 0,
                auto_clutch=1 if payload.get("auto_clutch", True) else 0,
            )
            self.lib.og_sim_step(self.handle, ctypes.byref(inp), substeps, ctypes.byref(self.obs))
            return self._serialize()

    def track_points(self) -> List[List[float]]:
        with self.lock:
            max_pts = 2048
            buf = (ctypes.c_double * (max_pts * 4))()
            n = self.lib.og_sim_get_track_points(self.handle, buf, max_pts)
            out: List[List[float]] = []
            for i in range(n):
                out.append([
                    round(buf[i * 4 + 0], 2),
                    round(buf[i * 4 + 1], 2),
                    round(buf[i * 4 + 2], 2),
                    round(buf[i * 4 + 3], 2),
                ])
            return out

    def export_motec(self) -> Dict[str, Any]:
        with self.lock:
            ts = time.strftime("%Y%m%d_%H%M%S")
            out_dir = Path(tempfile.gettempdir()) / "opengrid_motec_2d"
            out_dir.mkdir(parents=True, exist_ok=True)
            base = out_dir / f"{self.car_name}_{self.track_name}_{ts}"
            rc = self.lib.og_sim_motec_write(self.handle, str(base).encode("utf-8"))
            if rc != 0:
                err = self.lib.og_sim_last_error().decode("utf-8", errors="replace")
                raise RuntimeError(err)
            samples = int(self.lib.og_sim_motec_sample_count(self.handle))
            return {
                "ok": True,
                "ld_path": f"{base}.ld",
                "ldx_path": f"{base}.ldx",
                "samples": samples,
            }

    def _serialize(self) -> Dict[str, Any]:
        o = self.obs
        wheels = []
        for i in range(4):
            w = o.wheels[i]
            wheels.append({
                "contact": bool(w.contact),
                "load_n": round(w.load_n, 1),
                "sr": round(w.slip_ratio, 3),
                "sa_deg": round(math.degrees(w.slip_angle_rad), 2),
                "pt_mm": round(w.pneumatic_trail_m * 1000.0, 1),
                "adh": round(w.adhesion_ratio, 3),
                "ti": round(w.temp_inner_c, 1),
                "tm": round(w.temp_middle_c, 1),
                "to": round(w.temp_outer_c, 1),
                "rim": round(w.rim_temp_c, 1),
                "psi": round(w.pressure_kpa * 0.1450377, 1),
                "kerb": round(w.kerb_load_ratio, 2),
                "b_disc": round(w.brake_disc_c, 0),
                "b_skin": round(w.brake_skin_c, 0),
                "b_glaze": round(w.brake_glaze, 3),
                "belt_y_mm": round(w.belt_lateral_m * 1000.0, 2),
                "belt_z_mm": round(w.belt_vertical_m * 1000.0, 2),
                "wx": round(w.world_x, 3),
                "wy": round(w.world_y, 3),
            })
        return {
            "car": self.car_name,
            "track": self.track_name,
            "t": round(o.time_s, 3),
            "x": round(o.pos_x, 3),
            "y": round(o.pos_y, 3),
            "yaw": round(o.yaw_rad, 4),
            "kmh": round(o.speed_mps * 3.6, 1),
            "vx": round(o.vx_body_mps, 2),
            "vy": round(o.vy_body_mps, 2),
            "beta_deg": round(math.degrees(o.sideslip_rad), 2),
            "yaw_rate": round(o.yaw_rate_rads, 3),
            "ax_g": round(o.ax_mps2 / 9.80665, 3),
            "ay_g": round(o.ay_mps2 / 9.80665, 3),
            "rpm": round(o.engine_rpm, 0),
            "max_rpm": round(o.engine_max_rpm, 0),
            "gear": int(o.gear),
            "thr": round(o.throttle_applied, 2),
            "brk": round(o.brake_applied, 2),
            "ffb_col": round(o.steering_column_torque_nm, 2),
            "ffb_rack": round(o.steer_rack_torque_nm, 2),
            "front_adh": round(o.front_adhesion_ratio, 3),
            "rh_f_mm": round(o.front_ride_height_m * 1000.0, 1),
            "rh_r_mm": round(o.rear_ride_height_m * 1000.0, 1),
            "df_f_n": round(o.aero_df_front_n, 0),
            "df_r_n": round(o.aero_df_rear_n, 0),
            "abs": bool(o.abs_active),
            "tc": bool(o.tc_active),
            "kerb_hits": int(o.kerb_hit_count),
            "dist_m": round(o.distance_m, 1),
            "motec_rows": int(self.lib.og_sim_motec_sample_count(self.handle)),
            "wheels": wheels,
        }

    def close(self) -> None:
        with self.lock:
            if self.handle:
                self.lib.og_sim_destroy(self.handle)
                self.handle = None


INDEX_HTML = r"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>OpenGrid 400Hz Zero-GPU 2D Physics Harness</title>
<style>
  :root {
    --bg: #0c0f14; --panel: #151a23; --border: #252e3f;
    --text: #e6edf7; --muted: #8b9bb4; --accent: #38bdf8;
    --good: #22c55e; --warn: #f59e0b; --bad: #ef4444;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  body { background: var(--bg); color: var(--text); height: 100vh; display: grid; grid-template-columns: 1fr 370px; overflow: hidden; }
  #canvas-wrap { position: relative; width: 100%; height: 100%; }
  canvas#world { width: 100%; height: 100%; display: block; background: #10151d; }
  #topbar {
    position: absolute; top: 10px; left: 10px; display: flex; gap: 8px; flex-wrap: wrap; align-items: center;
    background: rgba(16, 21, 29, 0.88); border: 1px solid var(--border); padding: 7px 10px; border-radius: 8px;
  }
  select, button, input[type=range] {
    background: #1b2230; color: var(--text); border: 1px solid #324056; border-radius: 5px;
    padding: 4px 8px; font-size: 12px; cursor: pointer;
  }
  button:hover { border-color: var(--accent); }
  label { font-size: 11px; color: var(--muted); display: inline-flex; align-items: center; gap: 4px; }
  #hud {
    background: var(--panel); border-left: 1px solid var(--border); padding: 10px 12px;
    display: flex; flex-direction: column; gap: 10px; overflow-y: auto; font-size: 12px;
  }
  .card { background: #10151e; border: 1px solid var(--border); border-radius: 7px; padding: 8px 10px; }
  .card h3 { font-size: 11px; color: var(--accent); text-transform: uppercase; letter-spacing: 0.08em; margin-bottom: 6px; }
  .row { display: flex; justify-content: space-between; align-items: baseline; margin: 2px 0; }
  .big { font-size: 28px; font-weight: 700; color: #fff; }
  .bar-bg { width: 100%; height: 9px; background: #1d2533; border-radius: 4px; overflow: hidden; position: relative; }
  .bar-fill { height: 100%; transition: width 0.03s linear; }
  .bipolar-zero { position: absolute; left: 50%; top: 0; bottom: 0; width: 2px; background: #64748b; }
  .grid4 { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
  .wbox { background: #151c27; border: 1px solid #243043; border-radius: 5px; padding: 5px 6px; font-size: 11px; }
  .wtitle { font-weight: 700; color: var(--accent); display: flex; justify-content: space-between; }
  .pill { display: inline-block; padding: 1px 5px; border-radius: 3px; font-size: 10px; font-weight: 700; }
  .pill.on { background: var(--warn); color: #000; }
  .pill.off { background: #1f2937; color: #64748b; }
  #toast {
    position: absolute; bottom: 12px; left: 12px; background: rgba(15, 23, 42, 0.94);
    border: 1px solid var(--accent); color: #e2e8f0; padding: 7px 12px; border-radius: 6px;
    font-size: 12px; display: none; max-width: 720px;
  }
  #help {
    position: absolute; bottom: 12px; right: 12px; background: rgba(16, 21, 29, 0.82);
    border: 1px solid var(--border); padding: 6px 9px; border-radius: 6px; font-size: 11px; color: var(--muted);
  }
</style>
</head>
<body>
  <div id="canvas-wrap">
    <canvas id="world"></canvas>
    <div id="topbar">
      <select id="carSel"></select>
      <select id="trackSel">
        <option value="skidpad">Skidpad + Kerbs + Puddle</option>
        <option value="BrandsHatch">Brands Hatch</option>
        <option value="Spa">Spa-Francorchamps</option>
        <option value="Monza">Monza</option>
        <option value="Silverstone">Silverstone</option>
        <option value="Suzuka">Suzuka</option>
      </select>
      <label>Water <input id="waterRng" type="range" min="0" max="3" step="0.1" value="0" style="width:70px" /><span id="waterVal">0.0mm</span></label>
      <label><input id="absChk" type="checkbox" checked />ABS</label>
      <label><input id="tcChk" type="checkbox" checked />TC</label>
      <label><input id="autoChk" type="checkbox" checked />Auto</label>
      <button id="resetBtn">Reset (R)</button>
      <button id="motecBtn">Export MoTeC .ld (M)</button>
    </div>
    <div id="toast"></div>
    <div id="help">Keys: WASD/Arrows • Space Handbrake • Q/E Shift • R Reset • M MoTeC | Gamepad: Auto-Detected</div>
  </div>

  <div id="hud">
    <div class="card">
      <h3>Chassis & Powertrain (400 Hz C++20)</h3>
      <div class="row">
        <div><span class="big" id="kmh">0</span> <span style="color:var(--muted)">km/h</span></div>
        <div><span class="big" id="gear">1</span> <span id="padBadge" class="pill off">KB</span></div>
      </div>
      <div class="bar-bg" style="margin:5px 0"><div id="rpmBar" class="bar-fill" style="width:0%;background:var(--accent)"></div></div>
      <div class="row"><span>RPM: <b id="rpm">0</b></span><span>β: <b id="beta">0.0°</b></span><span>FPS: <b id="fps">60</b></span></div>
      <div class="row">
        <span>RH F/R: <b id="rh">0/0</b> mm</span>
        <span>DF F/R: <b id="df">0/0</b> N</span>
      </div>
      <div class="row">
        <span><span id="absPill" class="pill off">ABS</span> <span id="tcPill" class="pill off">TC</span></span>
        <span>Kerbs: <b id="kerbs">0</b> • MoTeC: <b id="mrows">0</b></span>
      </div>
    </div>

    <div class="card">
      <h3>Direct-Drive FFB & Limit Feel</h3>
      <div class="row"><span>Column Torque (400Hz)</span><b id="ffbVal">0.00 N·m</b></div>
      <div class="bar-bg" style="margin:4px 0">
        <div class="bipolar-zero"></div>
        <div id="ffbBar" class="bar-fill" style="position:absolute;left:50%;width:0%;background:var(--accent)"></div>
      </div>
      <div class="row"><span>Front Adhesion (Scrub Cue)</span><b id="adhVal">100%</b></div>
      <div class="bar-bg" style="margin:4px 0"><div id="adhBar" class="bar-fill" style="width:100%;background:var(--good)"></div></div>
      <div class="row"><span>Pneumatic Trail FL / FR</span><b id="ptVal">0 / 0 mm</b></div>
    </div>

    <div class="card" style="display:flex;align-items:center;justify-content:space-between;gap:10px">
      <canvas id="gg" width="132" height="132" style="background:#0a0e14;border:1px solid #243043;border-radius:6px"></canvas>
      <div style="flex:1">
        <h3>G-G Friction Circle</h3>
        <div class="row"><span>Lat Ay</span><b id="ayG">0.00 g</b></div>
        <div class="row"><span>Lon Ax</span><b id="axG">0.00 g</b></div>
        <div class="row"><span>Total</span><b id="totG">0.00 g</b></div>
        <div class="row"><span>Thr / Brk</span><b id="pedals">0 / 0%</b></div>
      </div>
    </div>

    <div class="card">
      <h3>4-Corner Tyres (I/M/O • Rim • PSI • 4-Node Brake)</h3>
      <div class="grid4" id="wheelsGrid"></div>
    </div>
  </div>

<script>
const worldCanvas = document.getElementById('world');
const ctx = worldCanvas.getContext('2d');
const ggCanvas = document.getElementById('gg');
const ggCtx = ggCanvas.getContext('2d');

let state = null;
let trackPts = [];
const trail = [];
const ggTrail = [];
const keys = {};
let shiftUpReq = false, shiftDownReq = false;
let lastPadButtons = [];
let busy = false;
let fpsFrames = 0, fpsLast = performance.now();

const CONES = [
  [15, -3.5], [28, 3.5], [41, -3.5], [54, 3.5], [67, -3.5], [80, 3.5], [93, -3.5],
  [112, -5], [112, 5]
];

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(el._t);
  el._t = setTimeout(() => el.style.display = 'none', 4500);
}

function resize() {
  worldCanvas.width = worldCanvas.clientWidth * devicePixelRatio;
  worldCanvas.height = worldCanvas.clientHeight * devicePixelRatio;
}
window.addEventListener('resize', resize);
resize();

window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (['arrowup','arrowdown','arrowleft','arrowright',' '].includes(k)) e.preventDefault();
  if (!keys[k]) {
    if (k === 'e') shiftUpReq = true;
    if (k === 'q') shiftDownReq = true;
    if (k === 'r') doReset();
    if (k === 'm') doMotec();
  }
  keys[k] = true;
});
window.addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });

function readInputs() {
  let steer = 0, throttle = 0, brake = 0, handbrake = 0, device = 0;
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  let pad = null;
  for (const p of pads) { if (p && p.connected) { pad = p; break; } }

  if (pad) {
    device = 1;
    steer = -(pad.axes[0] || 0);
    if (Math.abs(steer) < 0.05) steer = 0;
    throttle = pad.buttons[7] ? pad.buttons[7].value : 0;
    brake = pad.buttons[6] ? pad.buttons[6].value : 0;
    handbrake = (pad.buttons[0] && pad.buttons[0].pressed) ? 1 : 0;
    const rb = pad.buttons[5] && pad.buttons[5].pressed;
    const lb = pad.buttons[4] && pad.buttons[4].pressed;
    const yBtn = pad.buttons[3] && pad.buttons[3].pressed;
    if (rb && !lastPadButtons[5]) shiftUpReq = true;
    if (lb && !lastPadButtons[4]) shiftDownReq = true;
    if (yBtn && !lastPadButtons[3]) doReset();
    lastPadButtons = pad.buttons.map(b => b.pressed);
    document.getElementById('padBadge').textContent = 'PAD';
    document.getElementById('padBadge').className = 'pill on';
  } else {
    document.getElementById('padBadge').textContent = 'KB';
    document.getElementById('padBadge').className = 'pill off';
  }

  // Keyboard overrides / combines
  if (keys['a'] || keys['arrowleft']) { steer = 1; device = 0; }
  else if (keys['d'] || keys['arrowright']) { steer = -1; device = 0; }
  if (keys['w'] || keys['arrowup']) { throttle = 1; device = 0; }
  if (keys['s'] || keys['arrowdown']) { brake = 1; device = 0; }
  if (keys[' ']) handbrake = 1;

  const su = shiftUpReq, sd = shiftDownReq;
  shiftUpReq = false; shiftDownReq = false;
  return {
    steer, throttle, brake, handbrake,
    shift_up: su, shift_down: sd,
    use_controls: true,
    input_device: device,
    auto_gearbox: document.getElementById('autoChk').checked,
    auto_clutch: true,
    substeps: 7
  };
}

async function api(path, body) {
  const res = await fetch(path, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  } : undefined);
  return await res.json();
}

async function doReset() {
  trail.length = 0; ggTrail.length = 0;
  state = await api('/api/reset', {});
}

async function doMotec() {
  const r = await api('/api/motec', {});
  if (r.ok) showToast(`MoTeC exported (${r.samples} samples): ${r.ld_path}`);
  else showToast(`MoTeC export error: ${r.error || 'unknown'}`);
}

async function doSwitch() {
  trail.length = 0; ggTrail.length = 0;
  const car = document.getElementById('carSel').value;
  const track = document.getElementById('trackSel').value;
  state = await api('/api/switch', { car, track });
  trackPts = await api('/api/track');
}

async function doConfig() {
  const water_mm = parseFloat(document.getElementById('waterRng').value);
  document.getElementById('waterVal').textContent = water_mm.toFixed(1) + 'mm';
  await api('/api/config', {
    water_mm,
    abs: document.getElementById('absChk').checked,
    tc: document.getElementById('tcChk').checked,
    esc: false
  });
}

function tempColor(c) {
  if (c < 55) return '#38bdf8';
  if (c < 98) return '#22c55e';
  if (c < 118) return '#f59e0b';
  return '#ef4444';
}

function renderHUD(s) {
  document.getElementById('kmh').textContent = Math.round(Math.abs(s.kmh));
  const gNames = ['R', 'N', '1', '2', '3', '4', '5', '6', '7', '8'];
  document.getElementById('gear').textContent = gNames[s.gear] ?? String(s.gear - 1);
  document.getElementById('rpm').textContent = Math.round(s.rpm);
  const rpmPct = Math.min(100, (s.rpm / Math.max(s.max_rpm, 1000)) * 100);
  const rpmBar = document.getElementById('rpmBar');
  rpmBar.style.width = rpmPct + '%';
  rpmBar.style.background = rpmPct > 92 ? '#ef4444' : rpmPct > 80 ? '#f59e0b' : '#38bdf8';
  document.getElementById('beta').textContent = s.beta_deg.toFixed(1) + '°';
  document.getElementById('rh').textContent = `${s.rh_f_mm.toFixed(0)}/${s.rh_r_mm.toFixed(0)}`;
  document.getElementById('df').textContent = `${Math.round(s.df_f_n)}/${Math.round(s.df_r_n)}`;
  document.getElementById('absPill').className = 'pill ' + (s.abs ? 'on' : 'off');
  document.getElementById('tcPill').className = 'pill ' + (s.tc ? 'on' : 'off');
  document.getElementById('kerbs').textContent = s.kerb_hits;
  document.getElementById('mrows').textContent = s.motec_rows;

  document.getElementById('ffbVal').textContent = `${s.ffb_col.toFixed(2)} N·m`;
  const ffbNorm = Math.max(-1, Math.min(1, s.ffb_col / 18.0));
  const ffbBar = document.getElementById('ffbBar');
  if (ffbNorm >= 0) {
    ffbBar.style.left = '50%';
    ffbBar.style.width = (ffbNorm * 50) + '%';
    ffbBar.style.background = '#38bdf8';
  } else {
    ffbBar.style.left = (50 + ffbNorm * 50) + '%';
    ffbBar.style.width = (-ffbNorm * 50) + '%';
    ffbBar.style.background = '#f472b6';
  }

  const adhPct = Math.round(s.front_adh * 100);
  document.getElementById('adhVal').textContent = adhPct + '%';
  const adhBar = document.getElementById('adhBar');
  adhBar.style.width = adhPct + '%';
  adhBar.style.background = adhPct > 70 ? '#22c55e' : adhPct > 40 ? '#f59e0b' : '#ef4444';
  document.getElementById('ptVal').textContent = `${s.wheels[0].pt_mm.toFixed(1)} / ${s.wheels[1].pt_mm.toFixed(1)} mm`;

  document.getElementById('ayG').textContent = s.ay_g.toFixed(2) + ' g';
  document.getElementById('axG').textContent = s.ax_g.toFixed(2) + ' g';
  document.getElementById('totG').textContent = Math.hypot(s.ax_g, s.ay_g).toFixed(2) + ' g';
  document.getElementById('pedals').textContent = `${Math.round(s.thr * 100)} / ${Math.round(s.brk * 100)}%`;

  // G-G plot
  ggTrail.push([s.ay_g, s.ax_g]);
  if (ggTrail.length > 180) ggTrail.shift();
  const W = ggCanvas.width, H = ggCanvas.height, cx = W / 2, cy = H / 2, sc = 24;
  ggCtx.clearRect(0, 0, W, H);
  ggCtx.strokeStyle = '#1e293b'; ggCtx.lineWidth = 1;
  for (const r of [1, 2]) {
    ggCtx.beginPath(); ggCtx.arc(cx, cy, r * sc, 0, Math.PI * 2); ggCtx.stroke();
  }
  ggCtx.beginPath(); ggCtx.moveTo(0, cy); ggCtx.lineTo(W, cy); ggCtx.moveTo(cx, 0); ggCtx.lineTo(cx, H); ggCtx.stroke();
  for (let i = 0; i < ggTrail.length; i++) {
    const [ay, ax] = ggTrail[i];
    ggCtx.fillStyle = `rgba(56,189,248,${(i + 1) / ggTrail.length * 0.65})`;
    ggCtx.fillRect(cx - ay * sc - 1.5, cy - ax * sc - 1.5, 3, 3);
  }
  ggCtx.fillStyle = '#facc15';
  ggCtx.beginPath(); ggCtx.arc(cx - s.ay_g * sc, cy - s.ax_g * sc, 4, 0, Math.PI * 2); ggCtx.fill();

  const names = ['FL', 'FR', 'RL', 'RR'];
  const grid = document.getElementById('wheelsGrid');
  grid.innerHTML = s.wheels.map((w, i) => `
    <div class="wbox">
      <div class="wtitle"><span>${names[i]}</span><span>${w.psi.toFixed(1)} PSI</span></div>
      <div class="row"><span>α ${w.sa_deg.toFixed(1)}°</span><span>κ ${(w.sr * 100).toFixed(0)}%</span></div>
      <div class="row"><span>Fz ${Math.round(w.load_n)}N</span><span>Rim ${w.rim.toFixed(0)}°</span></div>
      <div class="row">
        <span style="color:${tempColor(w.ti)}">${w.ti.toFixed(0)}</span>/
        <span style="color:${tempColor(w.tm)}">${w.tm.toFixed(0)}</span>/
        <span style="color:${tempColor(w.to)}">${w.to.toFixed(0)}°C</span>
      </div>
      <div class="row"><span>Brk ${w.b_disc}/${w.b_skin}°</span><span>Belt ${w.belt_z_mm.toFixed(1)}mm</span></div>
    </div>
  `).join('');
}

function renderWorld(s) {
  const W = worldCanvas.width, H = worldCanvas.height;
  const ppm = 9.0 * devicePixelRatio; // pixels per metre
  ctx.clearRect(0, 0, W, H);
  ctx.save();
  ctx.translate(W * 0.5, H * 0.5);
  ctx.scale(1, -1); // world +Y is UP (ISO 8855 right-handed)
  ctx.translate(-s.x * ppm, -s.y * ppm);

  // Asphalt grid (10 m)
  const minX = Math.floor((s.x - W / ppm) / 10) * 10;
  const maxX = Math.ceil((s.x + W / ppm) / 10) * 10;
  const minY = Math.floor((s.y - H / ppm) / 10) * 10;
  const maxY = Math.ceil((s.y + H / ppm) / 10) * 10;
  ctx.strokeStyle = '#192230';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let gx = minX; gx <= maxX; gx += 10) { ctx.moveTo(gx * ppm, minY * ppm); ctx.lineTo(gx * ppm, maxY * ppm); }
  for (let gy = minY; gy <= maxY; gy += 10) { ctx.moveTo(minX * ppm, gy * ppm); ctx.lineTo(maxX * ppm, gy * ppm); }
  ctx.stroke();

  if (s.track === 'skidpad') {
    // Skidpad reference circle centered at (0, 36), R=24m
    ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(0, 36 * ppm, 24 * ppm, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 36 * ppm, 34 * ppm, 0, Math.PI * 2); ctx.stroke();

    // Standing-water puddle zone: x in [-55, -20], y in [-12, 12]
    ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.7)';
    ctx.lineWidth = 2;
    ctx.fillRect(-55 * ppm, -12 * ppm, 35 * ppm, 24 * ppm);
    ctx.strokeRect(-55 * ppm, -12 * ppm, 35 * ppm, 24 * ppm);

    // Straight 5 cm rumble kerb strip: x in [35, 75], y in [2.6, 4.4]
    for (let kx = 35; kx < 75; kx += 2.0) {
      ctx.fillStyle = (Math.floor(kx / 2) % 2 === 0) ? '#dc2626' : '#f8fafc';
      ctx.fillRect(kx * ppm, 2.6 * ppm, 2.0 * ppm, 1.8 * ppm);
    }

    // Skidpad inner apex kerb arc: r in [22.2, 24.0], x >= 0 around (0, 36)
    for (let i = 0; i < 24; i++) {
      const a0 = -Math.PI / 2 + (i / 24) * Math.PI;
      const a1 = -Math.PI / 2 + ((i + 1) / 24) * Math.PI;
      ctx.strokeStyle = (i % 2 === 0) ? '#dc2626' : '#f8fafc';
      ctx.lineWidth = 1.8 * ppm;
      ctx.beginPath();
      ctx.arc(0, 36 * ppm, 23.1 * ppm, a0, a1);
      ctx.stroke();
    }

    // Slalom cones
    for (const [cx, cy] of CONES) {
      ctx.fillStyle = '#f97316';
      ctx.beginPath(); ctx.arc(cx * ppm, cy * ppm, 0.45 * ppm, 0, Math.PI * 2); ctx.fill();
    }
  } else if (trackPts.length > 3) {
    // Circuit surface + centerline
    ctx.strokeStyle = '#243044';
    ctx.lineWidth = 14.0 * ppm;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trackPts.forEach((p, idx) => idx === 0 ? ctx.moveTo(p[0] * ppm, p[1] * ppm) : ctx.lineTo(p[0] * ppm, p[1] * ppm));
    ctx.closePath();
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // Adhesion-colored trajectory ribbon
  trail.push([s.x, s.y, s.front_adh]);
  if (trail.length > 400) trail.shift();
  for (let i = 1; i < trail.length; i++) {
    const [x0, y0] = trail[i - 1], [x1, y1, adh] = trail[i];
    ctx.strokeStyle = adh > 0.72 ? '#22c55e' : adh > 0.42 ? '#f59e0b' : '#ef4444';
    ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(x0 * ppm, y0 * ppm); ctx.lineTo(x1 * ppm, y1 * ppm); ctx.stroke();
  }

  // Car body (4.5 m x 1.95 m)
  ctx.save();
  ctx.translate(s.x * ppm, s.y * ppm);
  ctx.rotate(s.yaw);
  ctx.fillStyle = '#38bdf8';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.fillRect(-2.25 * ppm, -0.97 * ppm, 4.5 * ppm, 1.94 * ppm);
  ctx.strokeRect(-2.25 * ppm, -0.97 * ppm, 4.5 * ppm, 1.94 * ppm);
  // Windshield / nose arrow
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0.2 * ppm, -0.72 * ppm, 1.0 * ppm, 1.44 * ppm);
  ctx.restore();

  // Four physical wheels from rs_core world coordinates
  for (const w of s.wheels) {
    ctx.fillStyle = w.kerb > 0.15 ? '#facc15' : tempColor(w.tm);
    ctx.beginPath();
    ctx.arc(w.wx * ppm, w.wy * ppm, 0.34 * ppm, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

async function tick() {
  if (!busy) {
    busy = true;
    try {
      state = await api('/api/step', readInputs());
      renderWorld(state);
      renderHUD(state);
      fpsFrames++;
      const now = performance.now();
      if (now - fpsLast >= 500) {
        document.getElementById('fps').textContent = Math.round(fpsFrames * 1000 / (now - fpsLast));
        fpsFrames = 0; fpsLast = now;
      }
    } catch (e) {
      console.error(e);
    } finally {
      busy = false;
    }
  }
  requestAnimationFrame(tick);
}

async function boot() {
  const info = await api('/api/info');
  const carSel = document.getElementById('carSel');
  for (const c of info.cars) {
    const opt = document.createElement('option');
    opt.value = c; opt.textContent = c;
    if (c === info.car) opt.selected = true;
    carSel.appendChild(opt);
  }
  document.getElementById('trackSel').value = info.track;
  trackPts = await api('/api/track');

  carSel.addEventListener('change', doSwitch);
  document.getElementById('trackSel').addEventListener('change', doSwitch);
  document.getElementById('waterRng').addEventListener('input', doConfig);
  document.getElementById('absChk').addEventListener('change', doConfig);
  document.getElementById('tcChk').addEventListener('change', doConfig);
  document.getElementById('resetBtn').addEventListener('click', doReset);
  document.getElementById('motecBtn').addEventListener('click', doMotec);

  requestAnimationFrame(tick);
}
boot();
</script>
</body>
</html>
"""


def make_handler(session: SimSession, fleet_cars: List[str]):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            return

        def _send_json(self, obj: Any, status: int = HTTPStatus.OK) -> None:
            raw = json.dumps(obj).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _read_json(self) -> Dict[str, Any]:
            n = int(self.headers.get("Content-Length", "0"))
            if n <= 0:
                return {}
            return json.loads(self.rfile.read(n).decode("utf-8"))

        def do_GET(self) -> None:
            if self.path in ("/", "/index.html"):
                raw = INDEX_HTML.encode("utf-8")
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
            elif self.path == "/api/info":
                self._send_json({"car": session.car_name, "track": session.track_name, "cars": fleet_cars})
            elif self.path == "/api/track":
                self._send_json(session.track_points())
            else:
                self.send_error(HTTPStatus.NOT_FOUND)

        def do_POST(self) -> None:
            try:
                body = self._read_json()
                if self.path == "/api/step":
                    self._send_json(session.step(body))
                elif self.path == "/api/reset":
                    self._send_json(session.reset())
                elif self.path == "/api/switch":
                    self._send_json(session.switch(str(body.get("car", session.car_name)), str(body.get("track", session.track_name))))
                elif self.path == "/api/config":
                    self._send_json(session.configure(body))
                elif self.path == "/api/motec":
                    self._send_json(session.export_motec())
                else:
                    self.send_error(HTTPStatus.NOT_FOUND)
            except Exception as e:
                self._send_json({"ok": False, "error": str(e)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)

    return Handler


def main() -> int:
    ap = argparse.ArgumentParser(description="OpenGrid Zero-GPU 60 FPS 2D Physics Drive Harness")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--car", default="tornado_gt3")
    ap.add_argument("--track", default="skidpad")
    ap.add_argument("--open", action="store_true", help="Open browser tab automatically")
    args = ap.parse_args()

    fleet = list_fleet_cars()
    session = SimSession(car=args.car, track=args.track)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(session, fleet))
    url = f"http://{args.host}:{args.port}"
    print(f"OpenGrid Zero-GPU 2D Physics Harness (400 Hz C++20) -> {url}")
    print(f"  car={session.car_name}  track={session.track_name}  fleet={len(fleet)} cars")
    print("  Press Ctrl+C to stop.")
    if args.open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        session.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
