// Apache-2.0 — Real-World Permissive Telemetry & Reference Oracles (PR-P9):
//   1. Traqmate Portland International Raceway 20 Hz Real Racecar G-G Envelope (Apache-2.0, djhedges/exit_speed)
//   2. comma2k19 Real California Highway CAN + IMU Open-Loop Replay (MIT, commaai/comma2k19)
//   3. TUMFTM Open-Car-Dynamics Double-Track MF52 Racecar Reference Oracle (Apache-2.0, TUMFTM/Open-Car-Dynamics)
//   4. NHTSA Public-Domain NCAP Fishhook (80.5 km/h) & VRTC 0.85 g J-Turn Limit Handling (US Gov Public Domain)
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <memory>
#include <sstream>
#include <string>
#include <vector>
#include <nlohmann/json.hpp>
#include "rs/config.hpp"
#include "rs/det_math.hpp"
#include "rs/sim.hpp"
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDt400 = 1.0 / 400.0;
constexpr double kDeg = 180.0 / kPi;

static void enable_f1_dil_stack(Vehicle& v) {
    v.unsprung_dynamics_enabled = true;
    v.tire_zones_enabled = true;
    v.terramechanics_enabled = true;
    v.aero_wake().yaw_aero_enabled = true;
    auto& cd = v.chassis_dynamics();
    cd.chassis_flex_enabled = true;
    cd.kingpin_3d_ffb_enabled = true;
    cd.elastic_column_enabled = true;
    cd.bushing_compliance_enabled = true;
    cd.progressive_bump_stops_enabled = true;
    cd.damper_thermal_fade_enabled = true;
    cd.fuel_slosh_enabled = true;
    cd.crank_roll_reaction_enabled = true;
    cd.brake_3node_enabled = true;
    cd.brake_4node_skin_enabled = true;
    cd.rim_thermal_node_enabled = true;
    cd.rigid_ring_6dof_enabled = true;
    cd.series_tire_compliance_enabled = true;
    v.engine_systems().mvem_plenum_enabled = true;
}

static std::vector<std::vector<double>> load_csv_numeric(const std::string& path) {
    std::ifstream f(path);
    std::vector<std::vector<double>> rows;
    if (!f) return rows;
    std::string line;
    bool first = true;
    while (std::getline(f, line)) {
        if (first) { first = false; continue; }
        if (line.empty()) continue;
        std::vector<double> vals;
        std::stringstream ss(line);
        std::string tok;
        while (std::getline(ss, tok, ',')) {
            vals.push_back(std::stod(tok));
        }
        if (!vals.empty()) rows.push_back(std::move(vals));
    }
    return rows;
}

// ============================================================================
// Test 1: Apache-2.0 Traqmate Portland International Raceway G-G Envelope
// ============================================================================
RS_VAL_TEST(validation_p9_traqmate_portland_gg) {
    const auto rows = load_csv_numeric(data_path("validation/real_telemetry/traqmate_portland_lap.csv"));
    check("Loaded real Apache-2.0 Traqmate Portland Raceway CSV (>= 1500 rows)", rows.size() >= 1500);
    if (rows.size() < 100) return;

    // Columns: time_s, speed_kph, heading_deg, yaw_rate_rads, ax_g, ay_g, rpm
    // Compute 99th-percentile real track G-G envelope (robust against single-sample GPS/IMU curb spikes)
    std::vector<double> lat_abs, brk_abs, comb_trail;
    double real_vmax_kph = 0.0;
    for (const auto& r : rows) {
        if (r.size() < 6) continue;
        const double v_kph = r[1];
        const double ax_g = r[4];
        const double ay_g = r[5];
        real_vmax_kph = std::max(real_vmax_kph, v_kph);
        lat_abs.push_back(std::abs(ay_g));
        if (ax_g < -0.15) brk_abs.push_back(-ax_g);
        if (ax_g < -0.25 && std::abs(ay_g) > 0.35) {
            comb_trail.push_back(rs::det::hypot(ax_g, ay_g));
        }
    }
    auto pct99 = [](std::vector<double>& v) {
        if (v.empty()) return 0.0;
        std::sort(v.begin(), v.end());
        return v[std::min(v.size() - 1, static_cast<size_t>(0.99 * v.size()))];
    };
    const double real_lat_p99 = pct99(lat_abs);
    const double real_brk_p99 = pct99(brk_abs);
    const double real_trail_p99 = pct99(comb_trail);

    // Measure Open-Grid Vela GT (track-capable sports coupe) G-G envelope: pure braking, pure cornering, & trail-braking
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    const auto flat = std::make_shared<PlaneGround>();

    // Pure threshold braking from 160 km/h
    double sim_brk_g = 0.0;
    {
        Simulation sim(vela, flat);
        sim.dt = kDt400;
        enable_f1_dil_stack(sim.vehicle);
        sim.vehicle.assists().abs = true;
        sim.reset({}, 0.0, 44.4, 4);
        for (int i = 0; i < 600; ++i) {
            DriverInput in{};
            in.gear = 4;
            in.brake = 1.0;
            sim.step(in);
            if (i >= 40 && sim.last.speed > 10.0) {
                sim_brk_g = std::max(sim_brk_g, -sim.last.accel.x / kGravity);
            }
        }
    }

    // Pure steady cornering + combined trail-braking from 130 km/h
    double sim_lat_g = 0.0;
    double sim_trail_g = 0.0;
    {
        Simulation sim(vela, flat);
        sim.dt = kDt400;
        enable_f1_dil_stack(sim.vehicle);
        sim.vehicle.assists().abs = true;
        sim.reset({}, 0.0, 36.0, 3);
        for (int i = 0; i < 1000; ++i) {
            DriverInput in{};
            in.gear = 3;
            in.steer = clamp(i / 450.0, 0.0, 1.0) * 0.42;
            in.throttle = (i < 600) ? 0.35 : 0.0;
            in.brake = (i >= 600 && i < 820) ? 0.72 : 0.0;
            sim.step(in);
            if (i >= 80 && sim.last.speed > 14.0) {
                const double ax = sim.last.accel.x / kGravity;
                const double ay = sim.last.accel.y / kGravity;
                sim_lat_g = std::max(sim_lat_g, std::abs(ay));
                if (ax < -0.25 && std::abs(ay) > 0.35) {
                    sim_trail_g = std::max(sim_trail_g, rs::det::hypot(ax, ay));
                }
            }
        }
    }

    std::printf("         Real Portland Traqmate (VW Corrado racecar): vmax=%.1f kph, p99 lat=%.2f g, brk=%.2f g, trail=%.2f g\n",
                real_vmax_kph, real_lat_p99, real_brk_p99, real_trail_p99);
    std::printf("         Open-Grid Vela GT (full F1/DiL stack):       lat=%.2f g, brk=%.2f g, trail=%.2f g\n",
                sim_lat_g, sim_brk_g, sim_trail_g);

    check_range("Real Traqmate Portland p99 lateral G sanity", real_lat_p99, 0.90, 1.45, "g");
    check_range("Real Traqmate Portland p99 braking G sanity", real_brk_p99, 0.65, 1.25, "g");
    check_range("Vela GT lateral G within realistic track coupe band vs Portland racecar",
                sim_lat_g, real_lat_p99 * 0.85, real_lat_p99 * 1.35, "g");
    check_range("Vela GT threshold braking G matches/exceeds real club racecar",
                sim_brk_g, real_brk_p99 * 0.95, 1.55, "g");
    check_range("Vela GT combined trail-braking friction circle vs real track data",
                sim_trail_g, real_trail_p99 * 0.85, 1.55, "g");
}

// ============================================================================
// Test 2: MIT comma2k19 Real California Highway CAN + IMU Open-Loop Replay
// ============================================================================
RS_VAL_TEST(validation_p9_comma2k19_highway_replay) {
    const auto rows = load_csv_numeric(data_path("validation/real_telemetry/comma2k19_highway_sample.csv"));
    check("Loaded real MIT comma2k19 highway CSV (>= 1000 rows)", rows.size() >= 1000);
    if (rows.size() < 200) return;

    // Columns: time_s, speed_kph, steer_wheel_deg, yaw_rate_rads, ax_g, ay_g
    // Replay the first 30 s of real recorded highway steering + speed through a street car (Vela GT)
    const CarConfig street = load_car_config(data_path("cars/vela_gt.json"));
    const auto flat = std::make_shared<PlaneGround>();
    Simulation sim(street, flat);
    sim.dt = kDt400;
    enable_f1_dil_stack(sim.vehicle);

    const double v0_mps = rows[0][1] / 3.6;
    sim.reset({}, 0.0, v0_mps, 3);

    // Street-car steering wheel to road-wheel ratio (~15.5:1) -> normalized DriverInput::steer
    const double max_road_steer_deg = street.front.max_steer_deg;
    constexpr double kStreetSteerRatio = 15.5;

    std::vector<double> ref_r, sim_r;
    const size_t n_samples = std::min<size_t>(rows.size(), 600); // 30 s @ 20 Hz
    ref_r.reserve(n_samples);
    sim_r.reserve(n_samples);

    // Sub-step 20 ticks of 400 Hz per 20 Hz CSV sample (20 * 0.0025 s = 0.05 s)
    for (size_t i = 0; i < n_samples; ++i) {
        const double target_v_mps = rows[i][1] / 3.6;
        const double steer_wheel_deg = rows[i][2];
        const double road_wheel_deg = steer_wheel_deg / kStreetSteerRatio;
        const double steer_norm = clamp(road_wheel_deg / std::max(max_road_steer_deg, 10.0), -1.0, 1.0);

        for (int k = 0; k < 20; ++k) {
            DriverInput in{};
            in.gear = (sim.last.speed > 14.0) ? 4 : 3;
            in.steer = steer_norm;
            const double v_err = target_v_mps - sim.last.speed;
            in.throttle = (v_err > 0.0) ? clamp(0.12 + 0.25 * v_err, 0.0, 0.85) : 0.0;
            in.brake = (v_err < -0.3) ? clamp(-0.22 * v_err, 0.0, 0.65) : 0.0;
            sim.step(in);
        }
        if (i >= 20) { // skip initial 1 s settle
            ref_r.push_back(rows[i][3]);
            sim_r.push_back(sim.last.yaw_rate);
        }
    }

    // Compute RMS yaw-rate residual and Pearson correlation between REAL recorded highway IMU and Open-Grid
    const size_t m = ref_r.size();
    double mean_ref = 0.0, mean_sim = 0.0;
    double sq_err = 0.0;
    for (size_t i = 0; i < m; ++i) {
        mean_ref += ref_r[i];
        mean_sim += sim_r[i];
        const double e = sim_r[i] - ref_r[i];
        sq_err += e * e;
    }
    mean_ref /= m;
    mean_sim /= m;
    double num = 0.0, den_ref = 0.0, den_sim = 0.0;
    for (size_t i = 0; i < m; ++i) {
        const double dr = ref_r[i] - mean_ref;
        const double ds = sim_r[i] - mean_sim;
        num += dr * ds;
        den_ref += dr * dr;
        den_sim += ds * ds;
    }
    const double pearson_r = num / std::sqrt(std::max(den_ref * den_sim, 1e-12));
    const double rms_yaw_rads = std::sqrt(sq_err / m);
    std::printf("         comma2k19 real highway open-loop replay (%zu samples): yaw RMS=%.5f rad/s, Pearson r=%.3f\n",
                m, rms_yaw_rads, pearson_r);

    check_range("comma2k19 real highway open-loop yaw-rate RMS residual", rms_yaw_rads, 0.0, 0.015, "rad/s");
    check_range("comma2k19 real highway open-loop yaw-rate correlation", pearson_r, 0.62, 1.00, "r");
}

// ============================================================================
// Test 3: Apache-2.0 TUMFTM/Open-Car-Dynamics Double-Track MF52 Racecar Oracle
// ============================================================================
RS_VAL_TEST(validation_p9_tumftm_mf52_oracle) {
    std::ifstream f(data_path("validation/real_telemetry/tumftm_rwd_lsd_mf52_ref.json"));
    check("Opened Apache-2.0 TUMFTM/Open-Car-Dynamics reference JSON", static_cast<bool>(f));
    if (!f) return;
    const nlohmann::json j = nlohmann::json::parse(f);

    // Build an Open-Grid CarConfig directly from the Apache-2.0 TUMFTM double-track MF52 parameters
    CarConfig cfg = load_car_config(data_path("cars/tornado_gt3.json"));
    cfg.mass = j.at("vehicle_dynamics_double_track.mass_vehicle_kg").get<double>();
    cfg.wheelbase = j.at("vehicle_dynamics_double_track.wheelbase_m").get<double>();
    const double lf = j.at("vehicle_dynamics_double_track.cog.distance_from_front_axle_m").get<double>();
    cfg.weight_front = clamp(1.0 - lf / std::max(cfg.wheelbase, 1.0), 0.30, 0.70);
    cfg.cg_height = j.at("vehicle_dynamics_double_track.cog.height_m").get<double>();
    cfg.inertia_xx = j.at("vehicle_dynamics_double_track.moment_of_inertia_kgpm2.x").get<double>();
    cfg.inertia_yy = j.at("vehicle_dynamics_double_track.moment_of_inertia_kgpm2.y").get<double>();
    cfg.inertia_zz = j.at("vehicle_dynamics_double_track.moment_of_inertia_kgpm2.z").get<double>();
    cfg.front.track = j.at("vehicle_dynamics_double_track.track_width_m.front").get<double>();
    cfg.rear.track = j.at("vehicle_dynamics_double_track.track_width_m.rear").get<double>();
    cfg.front.spring_rate = j.at("vehicle_dynamics_double_track.suspension.vehicle_spring_stiffness_Npm.front").get<double>();
    cfg.rear.spring_rate = j.at("vehicle_dynamics_double_track.suspension.vehicle_spring_stiffness_Npm.rear").get<double>();
    cfg.front.anti_roll_rate = j.at("vehicle_dynamics_double_track.suspension.antirollbar_virtual_spring_stiffness_Npm.front").get<double>();
    cfg.rear.anti_roll_rate = j.at("vehicle_dynamics_double_track.suspension.antirollbar_virtual_spring_stiffness_Npm.rear").get<double>();
    const double area = j.at("vehicle_dynamics_double_track.aerodynamics.A_m2").get<double>();
    const double cd = j.at("vehicle_dynamics_double_track.aerodynamics.c_d").get<double>();
    const double cl_down = -j.at("vehicle_dynamics_double_track.aerodynamics.c_l").get<double>(); // TUMFTM negative = downforce
    cfg.aero.drag_area = cd * area;
    cfg.aero.lift_area = cl_down * area;
    cfg.aero.map_4d = AeroMap4D{}; // evaluate exact TUMFTM quadratic C_L/C_D directly

    auto apply_tum_tire = [&](TireParams& tp, const std::string& pfx) {
        tp.fz0 = j.at(pfx + ".FNOMIN").get<double>();
        tp.mu_x = j.at(pfx + ".PDX1").get<double>() * j.at(pfx + ".LMUX").get<double>();
        tp.mu_y = j.at(pfx + ".PDY1").get<double>() * j.at(pfx + ".LMUY").get<double>();
        tp.pdx2 = j.at(pfx + ".PDX2").get<double>();
        tp.pdy2 = j.at(pfx + ".PDY2").get<double>();
        tp.cx = j.at(pfx + ".PCX1").get<double>();
        tp.cy = j.at(pfx + ".PCY1").get<double>();
        tp.ex = j.at(pfx + ".PEX1").get<double>();
        tp.ey = j.at(pfx + ".PEY1").get<double>();
        tp.kx = j.at(pfx + ".PKX1").get<double>();
        tp.pky1 = std::abs(j.at(pfx + ".PKY1").get<double>());
        tp.pky2 = j.at(pfx + ".PKY2").get<double>();
        tp.radius = j.at("vehicle_dynamics_double_track.tire.rolling_radius_m.front").get<double>();
    };
    apply_tum_tire(cfg.tire_front, "vehicle_dynamics_double_track.z.tire_model.front_left");
    apply_tum_tire(cfg.tire_rear, "vehicle_dynamics_double_track.z.tire_model.rear_left");
    cfg.finalize();

    // Compare steady-state peak cornering G at low speed (30 m/s) vs high speed (65 m/s) against analytical
    // aero-scaled grip prediction: ay_max(v) ~ mu_eff * (g + 0.5*rho*Cl*A*v^2 / m)
    const auto flat = std::make_shared<PlaneGround>();
    auto peak_ay_at = [&](double v_mps, int gear) {
        Simulation sim(cfg, flat);
        sim.dt = kDt400;
        enable_f1_dil_stack(sim.vehicle);
        sim.reset({}, 0.0, v_mps, gear);
        double peak = 0.0;
        for (int i = 0; i < 1600; ++i) {
            DriverInput in{};
            in.gear = gear;
            in.steer = clamp(i / 1200.0, 0.0, 1.0) * 0.35;
            in.throttle = clamp(0.40 + 0.15 * (v_mps - sim.last.speed), 0.0, 1.0);
            sim.step(in);
            if (i >= 120) peak = std::max(peak, std::abs(sim.last.accel.y) / kGravity);
        }
        return peak;
    };
    const double ay_30 = peak_ay_at(30.0, 3);
    const double ay_65 = peak_ay_at(65.0, 5);
    // Theoretical downforce multiplier from 30 -> 65 m/s: (1 + df65/mg) / (1 + df30/mg)
    const double mg = cfg.mass * kGravity;
    const double df30 = 0.5 * 1.225 * cfg.aero.lift_area * 30.0 * 30.0;
    const double df65 = 0.5 * 1.225 * cfg.aero.lift_area * 65.0 * 65.0;
    const double expected_ratio = (1.0 + df65 / mg) / (1.0 + df30 / mg);
    const double meas_ratio = ay_65 / std::max(ay_30, 0.1);
    std::printf("         TUMFTM Apache-2.0 MF52 Racecar (m=%.0f kg, Cl*A=%.2f): ay(30m/s)=%.2f g, ay(65m/s)=%.2f g, aero gain=%.2fx (theory %.2fx)\n",
                cfg.mass, cfg.aero.lift_area, ay_30, ay_65, meas_ratio, expected_ratio);
    check_range("TUMFTM racecar 30 m/s cornering envelope", ay_30, 1.05, 1.85, "g");
    check_range("TUMFTM racecar 65 m/s high-downforce cornering envelope", ay_65, 1.45, 2.75, "g");
    check_range("TUMFTM v^2 aerodynamic cornering gain vs theoretical scaling",
                meas_ratio, expected_ratio * 0.72, expected_ratio * 1.25, "x");
}

// ============================================================================
// Test 4: NHTSA Public-Domain NCAP Fishhook (80.5 km/h) & VRTC 0.85 g J-Turn
// ============================================================================
RS_VAL_TEST(validation_p9_nhtsa_fishhook_jturn) {
    std::ifstream f(data_path("validation/real_telemetry/nhtsa_vrtc_envelopes.json"));
    check("Opened US Gov Public Domain NHTSA VRTC envelopes JSON", static_cast<bool>(f));
    if (!f) return;
    const nlohmann::json env = nlohmann::json::parse(f);

    const double v_entry_mps = env.at("fishhook").at("entry_speed_kph").get<double>() / 3.6;
    const double max_roll_deg = env.at("fishhook").at("max_roll_angle_deg_sports_car").get<double>();
    const double j_target_ay = env.at("j_turn_limit").at("target_steady_ay_g").get<double>();
    const double j_rise_min = env.at("j_turn_limit").at("yaw_rise_time_min_s").get<double>();
    const double j_rise_max = env.at("j_turn_limit").at("yaw_rise_time_max_s").get<double>();
    const double j_overshoot_max = env.at("j_turn_limit").at("max_yaw_overshoot_ratio").get<double>();
    const double j_beta_max = env.at("j_turn_limit").at("max_steady_sideslip_deg").get<double>();

    const auto flat = std::make_shared<PlaneGround>();
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));

    // 4A. NHTSA NCAP Dynamic Rollover Fishhook (80.5 km/h): rapid steer left -> hold until roll-rate reverses -> rapid countersteer right -> hold 3 s
    {
        Simulation sim(vela, flat);
        sim.dt = kDt400;
        enable_f1_dil_stack(sim.vehicle);
        sim.vehicle.assists().esc = true;
        sim.vehicle.assists().esc_lenzo_dyc = true;
        sim.reset({}, 0.0, v_entry_mps, 3);

        // Ramp rate 720 deg/s at steering wheel (~48 deg/s road wheel -> ~1.6 norm/s)
        const double steer_amp = 0.48; // aggressive ~6.5 * A equivalent
        const double ramp_rate = 2.0;  // norm/s
        int phase = 0; // 0=settle, 1=ramp_left, 2=dwell_until_roll_reversal, 3=countersteer_right, 4=hold_right, 5=release
        double steer_cmd = 0.0;
        double phase_t = 0.0;
        double max_abs_roll_deg = 0.0;
        double two_wheel_lift_s = 0.0;
        double final_yaw_rate = 0.0;

        for (int i = 0; i < 2000; ++i) { // 5.0 s maneuver
            phase_t += kDt400;
            const Vec3 omega_body = sim.body.state.orientation.inv_rotate(sim.body.state.angular_velocity);
            const double roll_rate = omega_body.x;
            const Vec3 body_right = sim.body.state.orientation.rotate({0.0, -1.0, 0.0});
            const double roll_deg = rs::det::asin(clamp(body_right.z, -1.0, 1.0)) * kDeg;
            max_abs_roll_deg = std::max(max_abs_roll_deg, std::abs(roll_deg));

            if (phase == 0 && phase_t >= 0.30) { phase = 1; phase_t = 0.0; }
            else if (phase == 1) {
                steer_cmd = std::min(steer_amp, steer_cmd + ramp_rate * kDt400);
                if (steer_cmd >= steer_amp - 1e-6) { phase = 2; phase_t = 0.0; }
            } else if (phase == 2) {
                // Reverse countersteer as soon as roll velocity crosses zero (or after 0.25 s dwell)
                if ((phase_t > 0.08 && std::abs(roll_rate) < 0.03) || phase_t >= 0.25) {
                    phase = 3;
                    phase_t = 0.0;
                }
            } else if (phase == 3) {
                steer_cmd = std::max(-steer_amp, steer_cmd - ramp_rate * kDt400);
                if (steer_cmd <= -steer_amp + 1e-6) { phase = 4; phase_t = 0.0; }
            } else if (phase == 4 && phase_t >= 1.50) {
                phase = 5;
                phase_t = 0.0;
            } else if (phase == 5) {
                steer_cmd *= std::max(0.0, 1.0 - 4.0 * kDt400);
            }

            DriverInput in{};
            in.gear = 3;
            in.steer = steer_cmd;
            in.throttle = (phase == 0) ? 0.18 : 0.0; // NHTSA Fishhook throttle-off during maneuver
            sim.step(in);

            const bool left_lifted = (!sim.last.wheels[FL].contact && !sim.last.wheels[RL].contact);
            const bool right_lifted = (!sim.last.wheels[FR].contact && !sim.last.wheels[RR].contact);
            if (left_lifted || right_lifted) two_wheel_lift_s += kDt400;
            if (i == 1999) final_yaw_rate = std::abs(sim.last.yaw_rate);
        }

        std::printf("         NHTSA NCAP Fishhook (80.5 kph): max_roll=%.2f deg, 2-wheel lift=%.3f s, final_yaw=%.3f rad/s\n",
                    max_abs_roll_deg, two_wheel_lift_s, final_yaw_rate);
        check("NHTSA NCAP Fishhook: zero simultaneous two-wheel lift (5-star rollover pass)", two_wheel_lift_s == 0.0);
        check_range("NHTSA NCAP Fishhook: peak body roll angle", max_abs_roll_deg, 0.5, max_roll_deg, "deg");
        check_range("NHTSA NCAP Fishhook: settled post-maneuver yaw rate", final_yaw_rate, 0.0, 0.35, "rad/s");
    }

    // 4B. NHTSA VRTC 0.85 g Limit J-Turn (80.5 km/h step steer over 0.15 s, hold 2.5 s)
    {
        Simulation sim(vela, flat);
        sim.dt = kDt400;
        enable_f1_dil_stack(sim.vehicle);
        sim.reset({}, 0.0, v_entry_mps, 3);

        // Steer target producing ~0.85 g steady lateral accel at 22.36 m/s
        const double steer_j = 0.165;
        std::vector<double> t_hist, r_hist, ay_hist, beta_hist;
        for (int i = 0; i < 1200; ++i) { // 3.0 s
            const double t = i * kDt400;
            DriverInput in{};
            in.gear = 3;
            in.steer = (t < 0.30) ? 0.0 : clamp((t - 0.30) / 0.15, 0.0, 1.0) * steer_j;
            in.throttle = clamp(0.24 + 0.15 * (v_entry_mps - sim.last.speed), 0.0, 0.85);
            sim.step(in);
            if (t >= 0.30) {
                t_hist.push_back(t - 0.30);
                r_hist.push_back(sim.last.yaw_rate);
                ay_hist.push_back(std::abs(sim.last.accel.y) / kGravity);
                beta_hist.push_back(std::abs(sim.last.sideslip) * kDeg);
            }
        }
        // Steady-state averages over last 0.6 s
        double r_ss = 0.0, ay_ss = 0.0, beta_ss = 0.0;
        const size_t n_ss = 240;
        for (size_t i = r_hist.size() - n_ss; i < r_hist.size(); ++i) {
            r_ss += r_hist[i];
            ay_ss += ay_hist[i];
            beta_ss += beta_hist[i];
        }
        r_ss /= n_ss;
        ay_ss /= n_ss;
        beta_ss /= n_ss;

        double r_peak = 0.0;
        double t_90 = 0.0;
        for (size_t i = 0; i < r_hist.size(); ++i) {
            r_peak = std::max(r_peak, r_hist[i]);
            if (t_90 == 0.0 && r_hist[i] >= 0.90 * r_ss) t_90 = t_hist[i];
        }
        const double overshoot = r_peak / std::max(r_ss, 1e-4);
        std::printf("         NHTSA VRTC Limit J-Turn (80.5 kph): steady ay=%.2f g, yaw_rise=%.3f s, overshoot=%.2fx, beta=%.2f deg\n",
                    ay_ss, t_90, overshoot, beta_ss);
        check_range("NHTSA VRTC J-Turn steady lateral G near 0.85 g target", ay_ss, j_target_ay - 0.15, j_target_ay + 0.25, "g");
        check_range("NHTSA VRTC J-Turn 90% yaw-rate rise time", t_90, j_rise_min, j_rise_max, "s");
        check_range("NHTSA VRTC J-Turn yaw overshoot ratio", overshoot, 0.95, j_overshoot_max, "x");
        check_range("NHTSA VRTC J-Turn steady sideslip angle", beta_ss, 0.1, j_beta_max, "deg");
    }
}

}  // namespace
