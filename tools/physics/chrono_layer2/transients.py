#!/usr/bin/env python3
"""Layer 2 Project Chrono 10 transient manoeuvres (ISO 7401 Step-Steer, FMVSS 126 Sine-with-Dwell,
ISO 3888-2 Double Lane Change) on the exact same Chrono vehicle files used by iso4138_circle.py.

Captures 25 Hz time-series waveforms + scalar handling metrics for Audi, HMMWV, and Nissan Patrol
so Open-Grid's C++20 core can run true waveform-for-waveform sim-to-sim comparison against PyChrono 10.

Usage:
  micromamba run -n chrono python -I tools/physics/chrono_layer2/transients.py all data/reference/chrono-layer2/transients.json
"""
import json, math, os, subprocess, sys, tempfile, time

import pychrono as chrono
import pychrono.vehicle as veh

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.abspath(os.path.join(HERE, '..', '..', '..', 'data', 'reference', 'chrono-vehicles'))

VEHICLES = {
    'chrono_audi': dict(
        vehicle='audi/json/audi_Vehicle.json',
        engine='audi/json/audi_EngineSimpleMap.json',
        trans='audi/json/audi_AutomaticTransmissionSimpleMap.json',
        tire='audi/json/audi_Pac02Tire.json',
        tir='audi/json/audi_Pac02Tire.tir',
    ),
    'chrono_hmmwv': dict(
        vehicle='hmmwv/vehicle/HMMWV_Vehicle_4WD.json',
        engine='hmmwv/powertrain/HMMWV_EngineSimpleMap.json',
        trans='hmmwv/powertrain/HMMWV_AutomaticTransmissionSimpleMap.json',
        tire='hmmwv/tire/HMMWV_Pac02Tire.json',
        tir='hmmwv/tire/HMMWV_Pac02Tire.tir',
    ),
    'chrono_patrol': dict(
        vehicle='Nissan_Patrol/json/suv_Vehicle.json',
        engine='Nissan_Patrol/json/suv_EngineSimple.json',
        trans='Nissan_Patrol/json/suv_AutomaticTransmissionSimpleMap.json',
        tire='Nissan_Patrol/json/suv_Pac02Tire.json',
        tir='Nissan_Patrol/json/suv_Pac02Tire.tir',
    ),
}

G = 9.80665
STEP = 2e-3          # 500 Hz PyChrono Pac02 standard step
SAMPLE_EVERY = 20    # 25 Hz waveform output (dt = 0.04 s)


def clamp(x, lo, hi):
    return lo if x < lo else (hi if x > hi else x)


def init_chrono_vehicle(car_id):
    f = VEHICLES[car_id]
    veh.SetVehicleDataPath(DATA + os.sep)
    vehicle = veh.WheeledVehicle(veh.GetVehicleDataFile(f['vehicle']), chrono.ChContactMethod_NSC, False, False)
    system = vehicle.GetSystem()
    system.SetGravitationalAcceleration(chrono.ChVector3d(0, 0, -G))
    vehicle.Initialize(chrono.ChCoordsysd(chrono.ChVector3d(0, 0, 0.6), chrono.QUNIT))
    vehicle.GetChassis().SetFixed(False)

    engine = veh.ReadEngineJSON(veh.GetVehicleDataFile(f['engine']))
    trans = veh.ReadTransmissionJSON(veh.GetVehicleDataFile(f['trans']))
    vehicle.InitializePowertrain(veh.ChPowertrainAssembly(engine, trans))

    with open(os.path.join(DATA, f['tire'])) as fh:
        tj = json.load(fh)
    tj['TIR Specification File'] = f['tir']
    tmp = tempfile.NamedTemporaryFile('w', suffix='.json', delete=False)
    json.dump(tj, tmp)
    tmp.close()
    for axle in vehicle.GetAxles():
        for wheel in axle.GetWheels():
            tire = veh.ReadTireJSON(tmp.name)
            vehicle.InitializeTire(tire, wheel, chrono.VisualizationType_NONE)
    os.unlink(tmp.name)

    tire_mu0 = tj.get('Coefficient of Friction', 0.8)
    terrain = veh.RigidTerrain(system)
    mat = chrono.ChContactMaterialNSC()
    mat.SetFriction(tire_mu0)
    mat.SetRestitution(0.01)
    terrain.AddPatch(mat, chrono.ChCoordsysd(chrono.ChVector3d(600, 0, 0), chrono.QUNIT), 2000, 400, 2.0)
    terrain.Initialize()

    with open(os.path.join(DATA, f['vehicle'])) as fh:
        vj = json.load(fh)
    max_steer_deg = vj.get('Maximum Steering Angle (deg)', 25.0)
    L = vehicle.GetSpindlePos(0, veh.LEFT).x - vehicle.GetSpindlePos(1, veh.LEFT).x
    return vehicle, terrain, tire_mu0, L, max_steer_deg


def read_state(vehicle):
    chassis = vehicle.GetChassisBody()
    pos = chassis.GetPos()
    rot = chassis.GetRot()
    vel_b = rot.RotateBack(chassis.GetPosDt())
    acc_b = rot.RotateBack(chassis.GetPosDt2())
    ang_b = rot.RotateBack(chassis.GetAngVelParent())
    up_b = rot.RotateBack(chrono.ChVector3d(0, 0, 1))
    fwd_w = rot.Rotate(chrono.ChVector3d(1, 0, 0))
    yaw = math.atan2(fwd_w.y, fwd_w.x)
    roll_deg = math.degrees(math.atan2(up_b.y, up_b.z))
    beta_deg = math.degrees(math.atan2(vel_b.y, max(abs(vel_b.x), 0.5)))
    return dict(
        x=pos.x, y=pos.y, vx=vel_b.x, vy=vel_b.y,
        ay_g=acc_b.y / G, yaw_rate=ang_b.z,
        roll_deg=roll_deg, beta_deg=beta_deg, yaw=yaw,
    )


def accelerate_and_settle(vehicle, terrain, target_mps):
    """Accelerate straight along +X to target_mps and hold steady for 1.5 s."""
    t = 0.0
    int_err = 0.0
    settled_s = 0.0
    inp = veh.DriverInputs()
    while t < 35.0:
        st = read_state(vehicle)
        err = target_mps - st['vx']
        int_err = clamp(int_err + err * STEP, -2.0, 2.0)
        u = 0.35 * err + 0.08 * int_err
        inp.m_throttle = clamp(u, 0.0, 1.0)
        inp.m_braking = clamp(-u, 0.0, 0.6)
        # Straight-line heading stabilization during run-up
        inp.m_steering = clamp(-0.25 * st['y'] - 1.2 * st['yaw'] - 0.15 * st['yaw_rate'], -0.25, 0.25)
        terrain.Synchronize(t)
        vehicle.Synchronize(t, inp, terrain)
        terrain.Advance(STEP)
        vehicle.Advance(STEP)
        t += STEP
        if abs(err) < 0.25 and abs(st['yaw']) < 0.01 and abs(st['yaw_rate']) < 0.01:
            settled_s += STEP
            if settled_s >= 1.5:
                break
        else:
            settled_s = 0.0
    return t, int_err


def run_step_steer(car_id):
    v_target = 22.2222  # 80 km/h
    steer_amp = 0.14
    ramp_t0 = 0.20
    ramp_dur = 0.12
    dur = 3.50
    vehicle, terrain, mu0, L, max_steer_deg = init_chrono_vehicle(car_id)
    t, int_err = accelerate_and_settle(vehicle, terrain, v_target)
    t0 = t
    inp = veh.DriverInputs()

    rows = []
    peak_yaw = 0.0
    steady_yaw_sum = 0.0
    steady_ay_sum = 0.0
    steady_roll_sum = 0.0
    steady_beta_sum = 0.0
    steady_n = 0
    yaw_hist = []

    n = 0
    while t - t0 <= dur + 1e-9:
        tr = t - t0
        st = read_state(vehicle)
        if tr < ramp_t0:
            s_cmd = 0.0
        elif tr < ramp_t0 + ramp_dur:
            s_cmd = steer_amp * ((tr - ramp_t0) / ramp_dur)
        else:
            s_cmd = steer_amp

        err = v_target - st['vx']
        int_err = clamp(int_err + err * STEP, -2.0, 2.0)
        u = 0.30 * err + 0.06 * int_err
        inp.m_throttle = clamp(u, 0.0, 1.0)
        inp.m_braking = clamp(-u, 0.0, 0.5)
        inp.m_steering = s_cmd

        terrain.Synchronize(t)
        vehicle.Synchronize(t, inp, terrain)
        terrain.Advance(STEP)
        vehicle.Advance(STEP)
        t += STEP

        st_post = read_state(vehicle)
        tr_post = t - t0
        if tr_post >= ramp_t0:
            peak_yaw = max(peak_yaw, abs(st_post['yaw_rate']))
            yaw_hist.append((tr_post - ramp_t0, abs(st_post['yaw_rate'])))
        if tr_post >= 2.50:
            steady_yaw_sum += abs(st_post['yaw_rate'])
            steady_ay_sum += abs(st_post['ay_g'])
            steady_roll_sum += abs(st_post['roll_deg'])
            steady_beta_sum += abs(st_post['beta_deg'])
            steady_n += 1
        if n % SAMPLE_EVERY == 0:
            rows.append([
                round(tr_post, 4), round(s_cmd, 4), round(st_post['vx'], 3),
                round(st_post['yaw_rate'], 5), round(st_post['ay_g'], 4),
                round(st_post['roll_deg'], 4), round(st_post['beta_deg'], 4),
            ])
        n += 1

    steady_yaw = steady_yaw_sum / max(1, steady_n)
    t90 = 0.0
    for dt_s, r in yaw_hist:
        if r >= 0.90 * steady_yaw:
            t90 = dt_s
            break
    return dict(
        v_entry_mps=round(v_target, 4),
        steer_amp=steer_amp,
        ramp_t0_s=ramp_t0,
        ramp_dur_s=ramp_dur,
        wheelbase_m=round(L, 4),
        max_steer_deg=max_steer_deg,
        tire_mu0=mu0,
        t90_s=round(t90, 4),
        steady_yaw_rads=round(steady_yaw, 5),
        peak_yaw_rads=round(peak_yaw, 5),
        overshoot=round(peak_yaw / max(steady_yaw, 1e-6), 4),
        steady_ay_g=round(steady_ay_sum / max(1, steady_n), 4),
        steady_roll_deg=round(steady_roll_sum / max(1, steady_n), 4),
        steady_beta_deg=round(steady_beta_sum / max(1, steady_n), 4),
        waveform=rows,
    )


def run_sine_with_dwell(car_id):
    v_target = 22.2222  # 80 km/h
    steer_amp = 0.22
    freq_hz = 0.7
    T = 1.0 / freq_hz
    dwell_s = 0.50
    t_cos = T + dwell_s  # Completion of Steer (~1.9286 s)
    dur = 4.00

    vehicle, terrain, mu0, L, max_steer_deg = init_chrono_vehicle(car_id)
    t, _ = accelerate_and_settle(vehicle, terrain, v_target)
    t0 = t
    st0 = read_state(vehicle)
    x0, y0, yaw0 = st0['x'], st0['y'], st0['yaw']
    cy, sy = math.cos(yaw0), math.sin(yaw0)

    inp = veh.DriverInputs()
    rows = []
    peak_yaw = 0.0
    peak_ay = 0.0
    peak_roll = 0.0
    yaw_at_1s = None
    yaw_at_175s = None
    lat_disp_107s = None

    n = 0
    while t - t0 <= dur + 1e-9:
        tr = t - t0
        if tr < 0.75 * T:
            s_cmd = steer_amp * math.sin(2.0 * math.pi * freq_hz * tr)
        elif tr < 0.75 * T + dwell_s:
            s_cmd = -steer_amp
        elif tr < T + dwell_s:
            s_cmd = steer_amp * math.sin(2.0 * math.pi * freq_hz * (tr - dwell_s))
        else:
            s_cmd = 0.0

        inp.m_throttle = 0.0  # NHTSA FMVSS 126 throttle-off coasting
        inp.m_braking = 0.0
        inp.m_steering = s_cmd

        terrain.Synchronize(t)
        vehicle.Synchronize(t, inp, terrain)
        terrain.Advance(STEP)
        vehicle.Advance(STEP)
        t += STEP

        st = read_state(vehicle)
        tr_post = t - t0
        y_rel = -(st['x'] - x0) * sy + (st['y'] - y0) * cy
        peak_yaw = max(peak_yaw, abs(st['yaw_rate']))
        peak_ay = max(peak_ay, abs(st['ay_g']))
        peak_roll = max(peak_roll, abs(st['roll_deg']))
        if lat_disp_107s is None and tr_post >= 1.07:
            lat_disp_107s = abs(y_rel)
        if yaw_at_1s is None and tr_post >= t_cos + 1.00:
            yaw_at_1s = abs(st['yaw_rate'])
        if yaw_at_175s is None and tr_post >= t_cos + 1.75:
            yaw_at_175s = abs(st['yaw_rate'])
        if n % SAMPLE_EVERY == 0:
            rows.append([
                round(tr_post, 4), round(s_cmd, 4), round(st['vx'], 3),
                round(st['yaw_rate'], 5), round(st['ay_g'], 4),
                round(st['roll_deg'], 4), round(st['beta_deg'], 4),
            ])
        n += 1

    return dict(
        v_entry_mps=round(v_target, 4),
        steer_amp=steer_amp,
        freq_hz=freq_hz,
        dwell_s=dwell_s,
        t_cos_s=round(t_cos, 4),
        peak_yaw_rads=round(peak_yaw, 5),
        peak_ay_g=round(peak_ay, 4),
        peak_roll_deg=round(peak_roll, 4),
        lat_disp_107s_m=round(lat_disp_107s or 0.0, 4),
        yaw_1s_ratio=round((yaw_at_1s or 0.0) / max(peak_yaw, 1e-6), 4),
        yaw_175s_ratio=round((yaw_at_175s or 0.0) / max(peak_yaw, 1e-6), 4),
        waveform=rows,
    )


def iso3888_ref(s):
    def quint(u):
        u = clamp(u, 0.0, 1.0)
        return (
            10 * u**3 - 15 * u**4 + 6 * u**5,
            30 * u**2 - 60 * u**3 + 30 * u**4,
        )
    y_off = 3.10
    if s < 12.0:
        return 0.0, 0.0
    if s < 25.5:
        q, dq = quint((s - 12.0) / 13.5)
        return y_off * q, y_off * dq / 13.5
    if s < 36.5:
        return y_off, 0.0
    if s < 49.0:
        q, dq = quint((s - 36.5) / 12.5)
        return y_off * (1.0 - q), -y_off * dq / 12.5
    return 0.0, 0.0


def run_iso3888_lane_change(car_id):
    v_target = 68.0 / 3.6  # 18.8889 m/s (68 km/h)
    vehicle, terrain, mu0, L, max_steer_deg = init_chrono_vehicle(car_id)
    t, _ = accelerate_and_settle(vehicle, terrain, v_target)
    t0 = t
    st0 = read_state(vehicle)
    x0, y0, yaw0 = st0['x'], st0['y'], st0['yaw']
    cy, sy = math.cos(yaw0), math.sin(yaw0)
    max_rad = math.radians(max_steer_deg)

    inp = veh.DriverInputs()
    steer_cmd = 0.0
    rows = []
    max_ey_s1 = 0.0
    max_ey_s3 = 0.0
    max_ey_s5 = 0.0
    peak_yaw = 0.0
    peak_ay = 0.0
    peak_roll = 0.0

    n = 0
    while t - t0 <= 4.6:
        st = read_state(vehicle)
        dx, dy = st['x'] - x0, st['y'] - y0
        x_rel = dx * cy + dy * sy
        y_rel = -dx * sy + dy * cy
        psi = st['yaw'] - yaw0
        v = max(st['vx'], 1.0)
        preview = clamp(0.14 * v, 2.2, 3.2)
        yf, dyf = iso3888_ref(x_rel)
        yp, dyp = iso3888_ref(x_rel + preview)
        y_err = yf - y_rel
        psi_err = math.atan(dyp) - psi
        kappa_ff = (math.atan(dyp) - math.atan(dyf)) / preview
        delta_rad = 1.45 * psi_err + math.atan2(5.2 * y_err, v + 2.0) + 1.30 * L * kappa_ff - 0.03 * (st['yaw_rate'] - v * kappa_ff)
        steer_tgt = clamp(delta_rad / max_rad, -1.0, 1.0)
        steer_cmd += clamp(steer_tgt - steer_cmd, -4.0 * STEP, 4.0 * STEP)

        inp.m_throttle = 0.0
        inp.m_braking = 0.0
        inp.m_steering = steer_cmd
        terrain.Synchronize(t)
        vehicle.Synchronize(t, inp, terrain)
        terrain.Advance(STEP)
        vehicle.Advance(STEP)
        t += STEP

        st_post = read_state(vehicle)
        tr_post = t - t0
        dx2, dy2 = st_post['x'] - x0, st_post['y'] - y0
        xr = dx2 * cy + dy2 * sy
        yr = -dx2 * sy + dy2 * cy
        if 0.0 <= xr <= 12.0:
            max_ey_s1 = max(max_ey_s1, abs(yr))
        if 25.5 <= xr <= 36.5:
            max_ey_s3 = max(max_ey_s3, abs(yr - 3.10))
        if 49.0 <= xr <= 61.0:
            max_ey_s5 = max(max_ey_s5, abs(yr))
        peak_yaw = max(peak_yaw, abs(st_post['yaw_rate']))
        peak_ay = max(peak_ay, abs(st_post['ay_g']))
        peak_roll = max(peak_roll, abs(st_post['roll_deg']))
        if n % SAMPLE_EVERY == 0:
            rows.append([
                round(tr_post, 4), round(steer_cmd, 4), round(st_post['vx'], 3),
                round(st_post['yaw_rate'], 5), round(st_post['ay_g'], 4),
                round(st_post['roll_deg'], 4), round(st_post['beta_deg'], 4),
                round(xr, 3), round(yr, 4),
            ])
        n += 1
        if xr >= 66.0:
            break

    return dict(
        v_entry_mps=round(v_target, 4),
        entry_err_m=round(max_ey_s1, 4),
        offset_err_m=round(max_ey_s3, 4),
        exit_err_m=round(max_ey_s5, 4),
        peak_yaw_rads=round(peak_yaw, 5),
        peak_ay_g=round(peak_ay, 4),
        peak_roll_deg=round(peak_roll, 4),
        waveform=rows,
    )


RUNNERS = {
    'iso7401_step_steer': run_step_steer,
    'fmvss126_sine_with_dwell': run_sine_with_dwell,
    'iso3888_2_double_lane_change': run_iso3888_lane_change,
}


def build_all(out_path):
    wall0 = time.time()
    cars_out = {}
    for car_id in VEHICLES:
        cars_out[car_id] = {}
        for man_name in RUNNERS:
            tmp = tempfile.NamedTemporaryFile(suffix='.json', delete=False)
            tmp.close()
            subprocess.run(
                [sys.executable, '-I', os.path.abspath(__file__), car_id, man_name, tmp.name],
                check=True,
            )
            with open(tmp.name) as fh:
                cars_out[car_id][man_name] = json.load(fh)
            os.unlink(tmp.name)
            m = cars_out[car_id][man_name]
            print(f"  [PyChrono 10] {car_id:<14s} | {man_name:<28s} | {len(m['waveform']):3d} pts | peak_yaw={m['peak_yaw_rads']:.3f} r/s")

    payload = {
        'schema': 'chrono-layer2-transients/1',
        'generator': 'tools/physics/chrono_layer2/transients.py',
        'chrono': {
            'package': 'pychrono 10.0.0 (conda, channel projectchrono)',
            'version': getattr(chrono, 'CHRONO_VERSION', '10.0.0'),
            'licence': 'BSD-3-Clause',
            'step_s': STEP,
            'sample_hz': int(round(1.0 / (STEP * SAMPLE_EVERY))),
            'tyre': 'Pac02 (PAC2002) using exact shared .tir files',
        },
        'waveform_columns': {
            'iso7401_step_steer': ['t_s', 'steer', 'v_mps', 'yaw_rate_rads', 'ay_g', 'roll_deg', 'beta_deg'],
            'fmvss126_sine_with_dwell': ['t_s', 'steer', 'v_mps', 'yaw_rate_rads', 'ay_g', 'roll_deg', 'beta_deg'],
            'iso3888_2_double_lane_change': ['t_s', 'steer', 'v_mps', 'yaw_rate_rads', 'ay_g', 'roll_deg', 'beta_deg', 'x_m', 'y_m'],
        },
        'cars': cars_out,
    }
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, 'w') as fh:
        json.dump(payload, fh, separators=(',', ':'))
        fh.write('\n')
    print(f"Wrote PyChrono 10 transient golden reference ({time.time() - wall0:.1f} s) -> {out_path}")


if __name__ == '__main__':
    if sys.argv[1] == 'all':
        build_all(sys.argv[2])
        sys.exit(0)
    car_id, man_name, out_p = sys.argv[1], sys.argv[2], sys.argv[3]
    res = RUNNERS[man_name](car_id)
    with open(out_p, 'w') as fh:
        json.dump(res, fh)
