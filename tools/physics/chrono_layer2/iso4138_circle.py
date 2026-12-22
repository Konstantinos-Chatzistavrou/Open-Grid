#!/usr/bin/env python3
"""ISO 4138 constant-radius circle on a complete Project Chrono vehicle (PyChrono 10, BSD-3).

Layer 2 of docs/validation.md: the same manoeuvre the Open Grid core runs in core/tests/test_iso_handling.cpp
(R = 100 m, speed ramp 0.25 m/s^2 from ~0.10 g, K_us / roll gradient / sideslip fitted over 0.25-0.55 g) is run on the
same Chrono vehicle files that tools/physics/chrono_to_cars.mjs converted into data/reference/chrono-vehicles/cars/.
Both sides use Chrono's own Pac02 .tir tyre file, so a difference is the chassis, suspension, load transfer and tyre
dynamics, not the tyre data.

One car:   micromamba run -n chrono python -I tools/physics/chrono_layer2/iso4138_circle.py chrono_audi out.json
Reference: micromamba run -n chrono python -I tools/physics/chrono_layer2/iso4138_circle.py all data/reference/chrono-layer2/iso4138_circle.json
Environment: micromamba create -n chrono -c projectchrono -c conda-forge pychrono=10.0.0 python=3.12   (the PyPI package named pychrono is an unrelated timer library)
"""
import json, math, sys, os, tempfile, time

import pychrono as chrono
import pychrono.vehicle as veh

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.abspath(os.path.join(HERE, '..', '..', '..', 'data', 'reference', 'chrono-vehicles'))

# vehicle files exactly as tools/physics/chrono_to_cars.mjs reads them; the transmission is Chrono's automatic map so
# the driver needs no gear logic (the converter takes gear ratios from the manual box for the Audi: noted in the output).
VEHICLES = {
    'chrono_audi': dict(vehicle='audi/json/audi_Vehicle.json', engine='audi/json/audi_EngineSimpleMap.json',
                        trans='audi/json/audi_AutomaticTransmissionSimpleMap.json', tire='audi/json/audi_Pac02Tire.json', tir='audi/json/audi_Pac02Tire.tir'),
    'chrono_hmmwv': dict(vehicle='hmmwv/vehicle/HMMWV_Vehicle_4WD.json', engine='hmmwv/powertrain/HMMWV_EngineSimpleMap.json',
                         trans='hmmwv/powertrain/HMMWV_AutomaticTransmissionSimpleMap.json', tire='hmmwv/tire/HMMWV_Pac02Tire.json', tir='hmmwv/tire/HMMWV_Pac02Tire.tir'),
    'chrono_patrol': dict(vehicle='Nissan_Patrol/json/suv_Vehicle.json', engine='Nissan_Patrol/json/suv_EngineSimple.json',
                          trans='Nissan_Patrol/json/suv_AutomaticTransmissionSimpleMap.json', tire='Nissan_Patrol/json/suv_Pac02Tire.json', tir='Nissan_Patrol/json/suv_Pac02Tire.tir'),
}

G = 9.80665
R = 100.0            # circle radius, m
RAMP = 0.25          # m/s^2
SETTLE = 4.0         # s at the entry speed before the ramp starts
RUN = 160.0          # straight run-up before the circle, m
STEP = 2e-3          # s; Chrono vehicle demos use 2 ms with Pac02 tyres
T_END = 170.0


def ols_slope(pts):
    if len(pts) < 2: return 0.0
    mx = sum(p[0] for p in pts) / len(pts); my = sum(p[1] for p in pts) / len(pts)
    num = sum((p[0] - mx) * (p[1] - my) for p in pts); den = sum((p[0] - mx) ** 2 for p in pts)
    return num / den if den > 1e-12 else 0.0


def mean_near(pts, x, half):
    v = [p[1] for p in pts if abs(p[0] - x) <= half]
    return sum(v) / len(v) if v else None


def run(car_id, mu):
    f = VEHICLES[car_id]
    veh.SetVehicleDataPath(DATA + os.sep)
    # the vehicle owns its system, so vehicle.Advance() steps the dynamics (an external system would need DoStepDynamics)
    vehicle = veh.WheeledVehicle(veh.GetVehicleDataFile(f['vehicle']), chrono.ChContactMethod_NSC, False, False)
    system = vehicle.GetSystem()
    system.SetGravitationalAcceleration(chrono.ChVector3d(0, 0, -G))
    vehicle.Initialize(chrono.ChCoordsysd(chrono.ChVector3d(-RUN + 0.0, 0, 0.6), chrono.QUNIT))
    vehicle.GetChassis().SetFixed(False)
    engine = veh.ReadEngineJSON(veh.GetVehicleDataFile(f['engine']))
    trans = veh.ReadTransmissionJSON(veh.GetVehicleDataFile(f['trans']))
    vehicle.InitializePowertrain(veh.ChPowertrainAssembly(engine, trans))
    tire_mu0 = None
    # the tyre JSON names its .tir by a path that is not always where the repo keeps it (Patrol: suv/ vs Nissan_Patrol/), so the
    # JSON is rewritten to the converter's .tir path in a temp file; nothing else in it changes
    with open(os.path.join(DATA, f['tire'])) as fh:
        tj = json.load(fh)
    tj['TIR Specification File'] = f['tir']
    tmp = tempfile.NamedTemporaryFile('w', suffix='.json', delete=False); json.dump(tj, tmp); tmp.close()
    for axle in vehicle.GetAxles():
        for wheel in axle.GetWheels():
            tire = veh.ReadTireJSON(tmp.name)
            vehicle.InitializeTire(tire, wheel, chrono.VisualizationType_NONE)
    os.unlink(tmp.name)
    # terrain friction equal to the tyre file's own "Coefficient of Friction" leaves the .tir forces unscaled
    tire_mu0 = tj.get('Coefficient of Friction', 0.8)
    terrain_mu = tire_mu0 if mu is None else mu
    terrain = veh.RigidTerrain(system)
    mat = chrono.ChContactMaterialNSC(); mat.SetFriction(terrain_mu); mat.SetRestitution(0.01)
    terrain.AddPatch(mat, chrono.ChCoordsysd(chrono.ChVector3d(0, 0, 0), chrono.QUNIT), 1200, 1200, 2.0)
    terrain.Initialize()

    path = veh.CirclePath(chrono.ChVector3d(-RUN, 0, 0.0), R, RUN, True, 12)
    # CirclePath(start, R, run, left_turn): a straight of length `run`, then a left circle about (start.x + run, start.y + R)
    cx, cy = -RUN + RUN, R
    v0 = math.sqrt(0.10 * G * R)
    drv = veh.ChPathFollowerDriver(vehicle, path, 'circle', v0)
    drv.GetSteeringController().SetLookAheadDistance(8.0)
    drv.GetSteeringController().SetGains(0.5, 0.0, 0.0)
    drv.GetSpeedController().SetGains(0.6, 0.05, 0.0)
    drv.Initialize()

    chassis = vehicle.GetChassisBody()
    L = vehicle.GetSpindlePos(0, veh.LEFT).x - vehicle.GetSpindlePos(1, veh.LEFT).x   # spindle to spindle, the geometric wheelbase
    max_steer_deg = None
    try: max_steer_deg = math.degrees(vehicle.GetMaxSteeringAngle())
    except Exception: pass
    with open(os.path.join(DATA, f['vehicle'])) as fh: vj = json.load(fh)
    max_steer_deg = vj.get('Maximum Steering Angle (deg)', max_steer_deg)

    t = 0.0; v_target = v0; ay_filt = 0.0; last_gear = None; last_shift_t = -10.0
    on_circle_t = None; max_ay = 0.0
    us_cmd, roll_pts, beta_pts = [], [], []
    rows = []
    wall0 = time.time(); n = 0
    while t < T_END:
        inp = drv.GetInputs()
        drv.Synchronize(t); terrain.Synchronize(t); vehicle.Synchronize(t, inp, terrain)
        drv.Advance(STEP); terrain.Advance(STEP); vehicle.Advance(STEP)
        t += STEP; n += 1

        pos = chassis.GetPos()
        r_cur = math.hypot(pos.x - cx, pos.y - cy)
        r_err = r_cur - R
        rot = chassis.GetRot()
        vel_b = rot.RotateBack(chassis.GetPosDt())
        acc_b = rot.RotateBack(chassis.GetPosDt2())
        gear = vehicle.GetTransmission().GetCurrentGear()
        if last_gear is not None and gear != last_gear: last_shift_t = t
        last_gear = gear

        # on the circle once within one radius-band of it and past the straight run-up
        if on_circle_t is None and pos.x > -RUN + RUN * 0.0 - 1.0 and abs(r_err) < 3.0 and vel_b.x > 0.9 * v0:
            on_circle_t = t
        if on_circle_t is not None:
            if t - on_circle_t >= SETTLE: v_target += RAMP * STEP
            drv.SetDesiredSpeed(v_target)
            ay_filt += (acc_b.y - ay_filt) * (STEP / 0.5)
            ay_g = ay_filt / G
            if t - on_circle_t > SETTLE + 1.0 and abs(r_err) < 1.5: max_ay = max(max_ay, ay_g)
            if t - on_circle_t > SETTLE + 0.5 and t - last_shift_t > 0.6 and abs(r_err) < 1.2 and n % 5 == 0:
                vx = max(vel_b.x, 1.0)
                yaw_rate = rot.RotateBack(chassis.GetAngVelParent()).z
                ack = math.degrees(L * yaw_rate / vx)
                steer_in = inp.m_steering
                d_cmd = steer_in * (max_steer_deg or 25.0)
                up = rot.RotateBack(chrono.ChVector3d(0, 0, 1))
                roll = math.degrees(math.atan2(up.y, up.z))
                beta = math.degrees(math.atan2(vel_b.y, max(abs(vel_b.x), 0.5)))
                rows.append((ay_g, d_cmd - ack, roll, beta))
                if 0.25 <= ay_g <= 0.55:
                    us_cmd.append((ay_g, d_cmd - ack)); roll_pts.append((ay_g, roll))
                if ay_g >= 0.15: beta_pts.append((ay_g, beta))
            if t - on_circle_t > SETTLE + 2.0 and abs(r_err) > 5.0: break
    out = dict(car=car_id, chrono_version=chrono.CHRONO_VERSION if hasattr(chrono, 'CHRONO_VERSION') else '10.0.0',
               step_s=STEP, radius_m=R, ramp_mps2=RAMP, tire_mu0=tire_mu0, terrain_mu=terrain_mu,
               wheelbase_m=L, max_steer_deg=max_steer_deg, sim_time_s=round(t, 2), wall_s=round(time.time() - wall0, 1),
               samples_fit=len(us_cmd),
               k_us_steer=ols_slope(us_cmd), roll_grad=ols_slope(roll_pts),
               beta_05g=mean_near(beta_pts, 0.50, 0.03), beta_08g=mean_near(beta_pts, 0.80, 0.03), ay_max_g=max_ay,
               rows_every_5=[[round(x, 4) for x in r] for r in rows[::10]])
    return out


META = {
    "schema": "chrono-layer2/1",
    "what": "Project Chrono run of the ISO 4138 constant-radius circle on the same vehicle files tools/physics/chrono_to_cars.mjs converts into data/reference/chrono-vehicles/cars/. Chrono is an independent simulator, not a measured car.",
    "generator": "tools/physics/chrono_layer2/iso4138_circle.py",
    "chrono": {"package": "pychrono 10.0.0 (conda, channel projectchrono)", "licence": "BSD-3-Clause",
               "tyre": "Pac02 (PAC2002) with the vehicle's own .tir, terrain friction set to the tyre file's Coefficient of Friction so the .tir forces are not rescaled",
               "driver": "ChPathFollowerDriver on a CirclePath, 2 ms step, rigid flat terrain, Chrono's own automatic simple-map transmission"},
    "procedure": {"radius_m": 100, "entry_speed": "0.10 g (9.9 m/s)", "ramp_mps2": 0.25, "settle_s": 4, "fit": "0.25-0.55 g",
                  "k_us": "slope of (commanded road-wheel angle - wheelbase*yaw_rate/speed) against a_y, as core/tests/iso4138.hpp",
                  "roll": "slope of yaw-invariant body roll angle against a_y", "ay_filter_s": 0.5},
    "known_limits": [
        "Chrono keeps the Audi's transmission as an automatic map; the converted car uses the manual box's ratios. At a steady circle this only changes which gear is held.",
        "Terrain friction equal to the tyre file's mu0 is assumed to leave the .tir forces unscaled; this was not checked against a Pac02 force sweep.",
        "The commanded steer angle is steering input x the vehicle file's stated maximum steering angle, the same definition the core test uses; Chrono's roll steer is not in it."],
}


def build_reference(out_path):
    """Run every car in its own process (Chrono keeps global state) and write the committed reference file."""
    import subprocess
    cars, samples = {}, {}
    for car in VEHICLES:
        tmp = tempfile.NamedTemporaryFile(suffix='.json', delete=False); tmp.close()
        subprocess.run([sys.executable, '-I', os.path.abspath(__file__), car, tmp.name], check=True, stdout=subprocess.DEVNULL)
        r = json.load(open(tmp.name)); os.unlink(tmp.name)
        samples[car] = r.pop('rows_every_5')[::4]
        for k in ('car', 'wall_s'): r.pop(k, None)
        cars[car] = {k: (round(v, 4) if isinstance(v, float) else v) for k, v in r.items()}
    out = dict(META, cars=cars, samples_ay_k_us_roll_beta=samples,
               samples_note="columns: a_y (g), K_us term (deg), body roll (deg), sideslip (deg); thinned for size, for plotting only; the fit values above use every sample")
    with open(out_path, 'w') as fh: json.dump(out, fh, separators=(',', ':'))


if __name__ == '__main__':
    car = sys.argv[1]; path = sys.argv[2]
    if car == 'all':
        build_reference(path); print('wrote', path); sys.exit(0)
    mu = float(sys.argv[3]) if len(sys.argv) > 3 else None
    res = run(car, mu)
    with open(path, 'w') as fh: json.dump(res, fh, indent=1)
    print({k: v for k, v in res.items() if k != 'rows_every_5'})
