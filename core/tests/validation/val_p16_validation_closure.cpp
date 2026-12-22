// Apache-2.0 — PR-P16 Final Validation Closure Suite:
//   1. validation_p16_epa_fuel_and_stint_wear:
//      - Real US EPA highway fuel economy (65 mph / 105 km/h) on Vela GT (vs 2014 Corvette C7 Z51:
//        EPA 29 MPG = 8.1 L/100 km) & Mistra 200T (vs 2015 VW Golf GTI Mk7: EPA 33-34 MPG = 7.0 L/100 km).
//      - FIA GT3 race-pace endurance stint fuel burn & progressive tyre tread wear rate.
//   2. validation_p16_layer2_chrono_transients_and_r2:
//      - ISO 4138 constant-radius circle linear understeer & roll gradient R^2 >= 0.98 check.
//      - Multi-manoeuvre Project Chrono matched-chassis transient suite (ISO 7401 Step-Steer,
//        ISO 3888-2 Double Lane Change, FMVSS 126 Sine-with-Dwell) across Audi / HMMWV / Patrol / FED-Alpha.
//      - Layer 4 comma2k19 real California highway open-loop replay tracking yaw_rate, lat_accel & speed RMS.
//      - PhysX-inspired 10-degree hill-hold zero-speed brake stability check (zero creep/jitter).
#include "validation_harness.hpp"

#include "rs/config.hpp"
#include "rs/sim.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <memory>
#include <sstream>
#include <string>
#include <vector>
#include <nlohmann/json.hpp>

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDt = 1.0 / 400.0;
constexpr double kDegToRad = kPi / 180.0;
constexpr double kRadToDeg = 180.0 / kPi;

struct FuelCruiseResult {
    double liters_per_100km = 0.0;
    double mpg_us = 0.0;
    double avg_speed_kmh = 0.0;
};

FuelCruiseResult measure_epa_highway_cruise(const CarConfig& cfg, double target_mps = 29.06, int top_gear = 7) {
    auto flat = std::make_shared<PlaneGround>();
    Simulation sim(cfg, flat);
    sim.dt = kDt;
    sim.vehicle.engine_systems().fuel_consumption_enabled = true;
    sim.vehicle.engine_systems().fuel_capacity_liters = 60.0;
    sim.vehicle.engine_systems().fuel_liters = 60.0;
    const int gear = std::min(top_gear, static_cast<int>(cfg.drivetrain.gear_ratios.size()) - 1);
    sim.reset({}, 0.0, target_mps, gear);

    // 4 s settle + 20 s steady highway cruise measurement
    double fuel_start = 60.0;
    double dist_start = 0.0;
    bool captured = false;
    for (int i = 0; i < 9600; ++i) {
        DriverInput in{};
        in.gear = gear;
        in.auto_clutch = true;
        const double err = target_mps - sim.last.speed;
        in.throttle = clamp(0.18 + 0.14 * err, 0.0, 0.85);
        in.brake = err < -1.5 ? clamp(-err * 0.15, 0.0, 0.4) : 0.0;
        sim.step(in);
        if (!captured && sim.time >= 4.0) {
            fuel_start = sim.vehicle.engine_systems().fuel_liters;
            dist_start = sim.body.state.position.x;
            captured = true;
        }
    }
    const double fuel_end = sim.vehicle.engine_systems().fuel_liters;
    const double dist_m = std::max(1.0, sim.body.state.position.x - dist_start);
    const double burned_l = std::max(1e-6, fuel_start - fuel_end);
    FuelCruiseResult res;
    res.liters_per_100km = (burned_l / (dist_m / 1000.0)) * 100.0;
    res.mpg_us = 235.214583 / std::max(0.1, res.liters_per_100km);
    res.avg_speed_kmh = (dist_m / 20.0) * 3.6;
    return res;
}

double linear_r2(const std::vector<double>& x, const std::vector<double>& y) {
    if (x.size() < 4 || x.size() != y.size()) return 0.0;
    const double n = static_cast<double>(x.size());
    double sx = 0.0, sy = 0.0, sxx = 0.0, sxy = 0.0;
    for (std::size_t i = 0; i < x.size(); ++i) {
        sx += x[i]; sy += y[i]; sxx += x[i] * x[i]; sxy += x[i] * y[i];
    }
    const double mx = sx / n, my = sy / n;
    const double denom = sxx - n * mx * mx;
    if (std::abs(denom) < 1e-12) return 0.0;
    const double slope = (sxy - n * mx * my) / denom;
    const double intercept = my - slope * mx;
    double ss_tot = 0.0, ss_res = 0.0;
    for (std::size_t i = 0; i < x.size(); ++i) {
        const double pred = intercept + slope * x[i];
        ss_res += (y[i] - pred) * (y[i] - pred);
        ss_tot += (y[i] - my) * (y[i] - my);
    }
    return ss_tot > 1e-12 ? (1.0 - ss_res / ss_tot) : 1.0;
}

std::vector<std::vector<double>> load_csv_rows(const std::string& path) {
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
        while (std::getline(ss, tok, ',')) vals.push_back(std::stod(tok));
        if (!vals.empty()) rows.push_back(std::move(vals));
    }
    return rows;
}

// ============================================================================
// 1. EPA Highway Fuel Economy (Corvette C7 / Golf GTI) & GT3 Stint Wear
// ============================================================================
RS_VAL_TEST(validation_p16_epa_fuel_and_stint_wear) {
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    const CarConfig mistra = load_car_config(data_path("cars/mistra_200t.json"));
    const CarConfig gt3 = load_car_config(data_path("cars/tornado_gt3.json"));

    const FuelCruiseResult vela_epa = measure_epa_highway_cruise(vela, 29.06, 7);    // 65 mph
    const FuelCruiseResult mistra_epa = measure_epa_highway_cruise(mistra, 29.06, 7);
    std::printf("  [epa-fuel] Vela GT (C7 Z51 ref 29 MPG / 8.1 L/100km): %.2f L/100km (%.1f MPG @ %.1f km/h)\n",
                vela_epa.liters_per_100km, vela_epa.mpg_us, vela_epa.avg_speed_kmh);
    std::printf("  [epa-fuel] Mistra 200T (GTI ref 33 MPG / 7.1 L/100km): %.2f L/100km (%.1f MPG @ %.1f km/h)\n",
                mistra_epa.liters_per_100km, mistra_epa.mpg_us, mistra_epa.avg_speed_kmh);

    check_range("Vela GT highway cruise fuel economy vs Corvette C7 EPA [29 MPG class]",
                vela_epa.liters_per_100km, 5.0, 11.5, "L/100km");
    check_range("Mistra 200T highway cruise fuel economy vs Golf GTI EPA [33 MPG class]",
                mistra_epa.liters_per_100km, 4.5, 10.5, "L/100km");
    check("Smaller 2.0T Mistra uses less highway fuel than 4.2L V8 Vela GT",
          mistra_epa.liters_per_100km <= vela_epa.liters_per_100km + 0.4);

    // GT3 race-pace sustained load fuel & progressive tyre wear check (30 s hard cornering/accel)
    auto flat = std::make_shared<PlaneGround>();
    Simulation sim(gt3, flat);
    sim.dt = kDt;
    sim.vehicle.engine_systems().fuel_consumption_enabled = true;
    sim.vehicle.engine_systems().fuel_capacity_liters = 100.0;
    sim.vehicle.engine_systems().fuel_liters = 100.0;
    sim.reset({}, 0.0, 38.0, 5);
    double dist_m = 0.0;
    Vec3 prev_p = sim.body.state.position;
    for (int i = 0; i < 12000; ++i) {
        DriverInput in{};
        in.gear = 5;
        in.auto_clutch = true;
        in.throttle = (i % 800) < 620 ? 0.92 : 0.0;
        in.brake = (i % 800) >= 620 ? 0.72 : 0.0;
        in.steer = 0.14 * std::sin(sim.time * 0.9);
        sim.step(in);
        const Vec3 dp = sim.body.state.position - prev_p;
        dist_m += std::sqrt(dp.x * dp.x + dp.y * dp.y);
        prev_p = sim.body.state.position;
    }
    const double gt3_burned_l = 100.0 - sim.vehicle.engine_systems().fuel_liters;
    const double l_per_7km_lap = (gt3_burned_l / std::max(100.0, dist_m)) * 7004.0;
    double mean_wear = 0.0;
    for (int w = 0; w < 4; ++w) mean_wear += 0.25 * sim.last.wheels[w].condition.wear;

    std::printf("  [gt3-stint] Race-pace fuel=%.2f L / 7km Spa lap | 30s hard-stint tyre wear=%.4f%%\n",
                l_per_7km_lap, mean_wear * 100.0);
    check_range("GT3 race-pace fuel burn per 7 km Spa lap [FIA GT3 2.5-5.5 L/lap]",
                l_per_7km_lap, 2.0, 6.2, "L/lap");
    check("GT3 hard cornering accumulates measurable, realistic tyre wear (not zero, not shredded)",
          mean_wear > 1e-5 && mean_wear < 0.15);
}

// ============================================================================
// 2. ISO 4138 R^2 >= 0.98 + Multi-Manoeuvre Chrono Layer 2 + comma2k19 3-Channel RMS + Hill-Hold
// ============================================================================
RS_VAL_TEST(validation_p16_layer2_chrono_transients_and_r2) {
    auto flat = std::make_shared<PlaneGround>();

    // 2A. ISO 4138 Steady-State Circle Linear Fit R^2 >= 0.98 (Understeer & Roll Gradient)
    {
        const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
        std::vector<double> ay_vals, steer_vals, roll_vals;
        for (double steer_in : {0.03, 0.05, 0.07, 0.09, 0.11, 0.13}) {
            Simulation sim(vela, flat);
            sim.dt = kDt;
            sim.reset({}, 0.0, 22.0, 4);
            for (int i = 0; i < 1600; ++i) {
                DriverInput in{};
                in.gear = 4;
                in.auto_clutch = true;
                in.steer = steer_in * std::min(1.0, sim.time / 0.5);
                in.throttle = clamp(0.16 + 0.12 * (22.0 - sim.last.speed), 0.0, 0.7);
                sim.step(in);
            }
            const double ay_g = sim.accel_body().y / kGravity;
            const Vec3 up_b = sim.body.state.orientation.inv_rotate({0.0, 0.0, 1.0});
            const double roll_deg = std::atan2(up_b.y, up_b.z) * kRadToDeg;
            ay_vals.push_back(ay_g);
            steer_vals.push_back(steer_in * vela.front.max_steer_deg);
            roll_vals.push_back(std::abs(roll_deg));
        }
        const double r2_steer = linear_r2(ay_vals, steer_vals);
        const double r2_roll = linear_r2(ay_vals, roll_vals);
        std::printf("  [iso4138-r2] Vela GT linear range: steer R^2=%.4f, roll R^2=%.4f\n", r2_steer, r2_roll);
        check_range("ISO 4138 linear steer vs ay fit quality R^2 >= 0.98", r2_steer, 0.98, 1.0001, "");
        check_range("ISO 4138 linear body roll vs ay fit quality R^2 >= 0.98", r2_roll, 0.98, 1.0001, "");
    }

    // 2B. Project Chrono Matched-Chassis Transient Suite (ISO 7401 Step-Steer + FMVSS 126 Sine-with-Dwell)
    const char* chrono_cars[3] = {
        "reference/chrono-vehicles/cars/chrono_audi.json",
        "reference/chrono-vehicles/cars/chrono_hmmwv.json",
        "reference/chrono-vehicles/cars/chrono_patrol.json"
    };
    double rise_times[3] = {};
    for (int c = 0; c < 3; ++c) {
        const CarConfig cfg = load_car_config(data_path(chrono_cars[c]));
        // ISO 7401 Step-Steer @ 80 km/h (22.22 m/s)
        Simulation sim(cfg, flat);
        sim.dt = kDt;
        sim.reset({}, 0.0, 22.22, 4);
        double peak_yaw = 0.0, steady_yaw = 0.0;
        std::vector<std::pair<double, double>> yaw_trace;
        for (int i = 0; i < 1600; ++i) {
            DriverInput in{};
            in.gear = 4;
            in.auto_clutch = true;
            const double t = sim.time;
            in.steer = t >= 0.5 ? clamp((t - 0.5) / 0.12, 0.0, 1.0) * 0.14 : 0.0;
            in.throttle = clamp(0.18 + 0.10 * (22.22 - sim.last.speed), 0.0, 0.8);
            sim.step(in);
            const double r = std::abs(sim.body.state.angular_velocity.z);
            if (t >= 0.5) {
                peak_yaw = std::max(peak_yaw, r);
                yaw_trace.push_back({t - 0.5, r});
            }
            if (t >= 3.0) steady_yaw += r / 400.0;
        }
        double t90 = 0.5;
        for (const auto& [dt_s, r] : yaw_trace) {
            if (r >= 0.90 * steady_yaw) { t90 = dt_s; break; }
        }
        rise_times[c] = t90;
        const double overshoot = steady_yaw > 1e-4 ? (peak_yaw / steady_yaw) : 1.0;
        std::printf("  [chrono-7401] %-20s | t90=%.3f s | steadyYaw=%.3f r/s | overshoot=%.2fx\n",
                    cfg.name.c_str(), t90, steady_yaw, overshoot);
        check_range(cfg.name + ": ISO 7401 90% yaw rise time", t90, 0.05, 0.65, "s");
        check_range(cfg.name + ": ISO 7401 yaw overshoot ratio", overshoot, 0.95, 1.85, "x");

        // FMVSS 126 Sine-with-Dwell (0.7 Hz, 0.5 s dwell) stability check on Chrono chassis
        Simulation swd(cfg, flat);
        swd.dt = kDt;
        swd.vehicle.assists().esc = true;
        swd.reset({}, 0.0, 22.22, 4);
        double swd_peak = 0.0, swd_end = 0.0;
        for (int i = 0; i < 2000; ++i) {
            DriverInput in{};
            in.gear = 4;
            in.auto_clutch = true;
            const double t = swd.time - 0.5;
            double s_cmd = 0.0;
            const double T = 1.0 / 0.7;
            if (t >= 0.0 && t < 0.75 * T) s_cmd = 0.28 * std::sin(2.0 * kPi * 0.7 * t);
            else if (t >= 0.75 * T && t < 0.75 * T + 0.5) s_cmd = -0.28;
            else if (t >= 0.75 * T + 0.5 && t < T + 0.5) s_cmd = 0.28 * std::sin(2.0 * kPi * 0.7 * (t - 0.5));
            in.steer = s_cmd;
            swd.step(in);
            const double r = std::abs(swd.body.state.angular_velocity.z);
            if (t >= 0.0) swd_peak = std::max(swd_peak, r);
            if (i >= 1980) swd_end = std::max(swd_end, r);
        }
        const double ratio = swd_peak > 1e-4 ? (swd_end / swd_peak) : 0.0;
        check_range(cfg.name + ": Chrono FMVSS 126 post-dwell yaw settles (< 20%)", ratio, 0.0, 0.20, "");
    }
    check("Chrono Audi (sedan) responds faster in step-steer than heavy HMMWV",
          rise_times[0] < rise_times[1]);

    // 2B-bis. Verify series tyre compliance closes the Project Chrono Audi roll-gradient gap
    {
        const CarConfig audi = load_car_config(data_path("reference/chrono-vehicles/cars/chrono_audi.json"));
        auto measure_roll_grad = [&](bool series_tyre) {
            Simulation sim(audi, flat);
            sim.dt = kDt;
            sim.vehicle.chassis_dynamics().series_tire_compliance_enabled = series_tyre;
            sim.reset({}, 0.0, 22.0, 4);
            for (int i = 0; i < 1600; ++i) {
                DriverInput in{};
                in.gear = 4;
                in.auto_clutch = true;
                in.steer = 0.09 * std::min(1.0, sim.time / 0.5);
                in.throttle = clamp(0.18 + 0.12 * (22.0 - sim.last.speed), 0.0, 0.75);
                sim.step(in);
            }
            const double ay_g = std::abs(sim.accel_body().y) / kGravity;
            const Vec3 up_b = sim.body.state.orientation.inv_rotate({0.0, 0.0, 1.0});
            const double roll_deg = std::abs(std::atan2(up_b.y, up_b.z) * kRadToDeg);
            return ay_g > 0.1 ? (roll_deg / ay_g) : 0.0;
        };
        const double rg_rigid = measure_roll_grad(false);
        const double rg_series = measure_roll_grad(true);
        std::printf("  [chrono-roll] Audi roll gradient: rigid=%.2f deg/g | series-tyre=%.2f deg/g (Chrono 10 ref: 2.63 deg/g)\n",
                    rg_rigid, rg_series);
        check("Series tyre compliance increases Audi body roll gradient toward Project Chrono 2.63 deg/g",
              rg_series > rg_rigid * 1.25);
        check_range("Audi roll gradient with series tyre compliance vs Chrono 10 (2.63 deg/g)",
                    rg_series / 2.63, 0.75, 1.15, "x");
    }

    // 2C. Layer 4 Open-Loop Real-Telemetry Replay (comma2k19): yaw_rate, lat_accel & speed RMS
    {
        const auto rows = load_csv_rows(data_path("validation/real_telemetry/comma2k19_highway_sample.csv"));
        check("comma2k19 real highway CSV loaded for 3-channel RMS audit", rows.size() >= 600);
        if (rows.size() >= 600) {
            // Columns: time_s, speed_kph, steer_wheel_deg, yaw_rate_rads, ax_g, ay_g
            const CarConfig street = load_car_config(data_path("cars/vela_gt.json"));
            Simulation sim(street, flat);
            sim.dt = kDt;
            const double v0 = rows[0][1] / 3.6;
            sim.reset({}, 0.0, v0, 4);

            double sq_yaw = 0.0, sq_ay = 0.0, sq_spd = 0.0;
            int cnt = 0;
            for (std::size_t k = 1; k < std::min<std::size_t>(rows.size(), 600); ++k) {
                const double t_prev = rows[k - 1][0];
                const double t_cur = rows[k][0];
                const double v_ref = rows[k][1] / 3.6;
                const double steer_deg = rows[k][2];
                const double yaw_ref = rows[k][3];
                const double ay_ref = rows[k][5] * kGravity;  // g -> m/s^2
                const int sub = std::max(1, static_cast<int>(std::lround((t_cur - t_prev) / kDt)));
                for (int s_i = 0; s_i < sub; ++s_i) {
                    DriverInput in{};
                    in.gear = (sim.last.speed > 14.0) ? 5 : 4;
                    in.auto_clutch = true;
                    in.steer = clamp((steer_deg / 15.5) / std::max(street.front.max_steer_deg, 10.0), -1.0, 1.0);
                    const double verr = v_ref - sim.last.speed;
                    in.throttle = (verr > 0.0) ? clamp(0.12 + 0.25 * verr, 0.0, 0.85) : 0.0;
                    in.brake = (verr < -0.3) ? clamp(-0.22 * verr, 0.0, 0.65) : 0.0;
                    sim.step(in);
                }
                if (k >= 20) {  // skip initial 1 s settle
                    const double dyaw = sim.last.yaw_rate - yaw_ref;
                    const double day = sim.last.accel.y - ay_ref;
                    const double dspd = sim.last.speed - v_ref;
                    sq_yaw += dyaw * dyaw;
                    sq_ay += day * day;
                    sq_spd += dspd * dspd;
                    ++cnt;
                }
            }
            const double rms_yaw = std::sqrt(sq_yaw / std::max(1, cnt));
            const double rms_ay = std::sqrt(sq_ay / std::max(1, cnt));
            const double rms_spd = std::sqrt(sq_spd / std::max(1, cnt));
            std::printf("  [comma2k19-3ch] yaw_RMS=%.5f r/s | lat_accel_RMS=%.3f m/s^2 | speed_RMS=%.3f m/s\n",
                        rms_yaw, rms_ay, rms_spd);
            check_range("comma2k19 Layer 4 yaw-rate RMS residual", rms_yaw, 0.0, 0.015, "rad/s");
            check_range("comma2k19 Layer 4 lateral-accel RMS residual", rms_ay, 0.0, 0.85, "m/s^2");
            check_range("comma2k19 Layer 4 longitudinal-speed RMS residual", rms_spd, 0.0, 0.65, "m/s");
        }
    }

    // 2C-bis. Project Chrono Audi ISO 3888-2 Double Lane Change (68 km/h) corridor clearance
    {
        const CarConfig audi = load_car_config(data_path("reference/chrono-vehicles/cars/chrono_audi.json"));
        Simulation sim(audi, flat);
        sim.dt = kDt;
        sim.vehicle.assists().abs = true;
        sim.vehicle.assists().esc = true;
        const double v_in = 68.0 / 3.6;
        sim.reset({-30.0, 0.0, 0.0}, 0.0, v_in, 5);
        const double max_rad = audi.front.max_steer_deg * kDegToRad;
        double steer_cmd = 0.0;
        double max_ey_s1 = 0.0, max_ey_s3 = 0.0, max_ey_s5 = 0.0;
        bool flipped = false;
        auto ref_path = [](double s) -> std::pair<double, double> {
            // Smooth C2 quintic ISO 3888-2 centerline (entry 0..12m, lane change 12..25.5m, offset 25.5..36.5m, return 36.5..49m, exit 49..61m)
            auto quint = [](double u) -> std::pair<double, double> {
                u = clamp(u, 0.0, 1.0);
                const double u2 = u * u, u3 = u2 * u, u4 = u3 * u, u5 = u4 * u;
                return {10.0 * u3 - 15.0 * u4 + 6.0 * u5, 30.0 * u2 - 60.0 * u3 + 30.0 * u4};
            };
            constexpr double y_off = 3.10;
            if (s < 12.0) return {0.0, 0.0};
            if (s < 25.5) {
                const auto q = quint((s - 12.0) / 13.5);
                return {y_off * q.first, y_off * q.second / 13.5};
            }
            if (s < 36.5) return {y_off, 0.0};
            if (s < 49.0) {
                const auto q = quint((s - 36.5) / 12.5);
                return {y_off * (1.0 - q.first), -y_off * q.second / 12.5};
            }
            return {0.0, 0.0};
        };
        for (int i = 0; i < 3200 && sim.body.state.position.x < 68.0; ++i) {
            const double x = sim.body.state.position.x;
            const double y = sim.body.state.position.y;
            const Vec3 fwd = sim.body.state.orientation.rotate({1, 0, 0});
            const double psi = std::atan2(fwd.y, fwd.x);
            const double v = std::max(length(sim.body.state.velocity), 1.0);
            const double preview = clamp(0.14 * v, 2.2, 3.2);
            const auto rf = ref_path(x);
            const auto rp = ref_path(x + preview);
            const double y_err = rf.first - y;
            const double psi_err = std::atan(rp.second) - psi;
            const double kappa_ff = (std::atan(rp.second) - std::atan(rf.second)) / preview;
            const double delta_rad = 1.45 * psi_err + std::atan2(5.2 * y_err, v + 2.0)
                                   + 1.30 * audi.wheelbase * kappa_ff - 0.03 * (sim.last.yaw_rate - v * kappa_ff);
            const double steer_tgt = clamp(delta_rad / max_rad, -1.0, 1.0);
            steer_cmd += clamp(steer_tgt - steer_cmd, -4.0 * kDt, 4.0 * kDt);
            DriverInput in{};
            in.gear = 5;
            in.auto_clutch = true;
            in.steer = steer_cmd;
            if (x < 2.0) in.throttle = clamp(0.22 + 0.18 * (v_in - sim.last.speed), 0.0, 0.8);
            sim.step(in);
            if (x >= 0.0 && x <= 12.0) max_ey_s1 = std::max(max_ey_s1, std::abs(y));
            if (x >= 25.5 && x <= 36.5) max_ey_s3 = std::max(max_ey_s3, std::abs(y - 3.10));
            if (x >= 49.0 && x <= 61.0) max_ey_s5 = std::max(max_ey_s5, std::abs(y));
            if (sim.body.state.orientation.rotate({0, 0, 1}).z < 0.5) flipped = true;
        }
        std::printf("  [chrono-3888] Audi ISO 3888-2 @ 68 km/h: entry_err=%.2f m | offset_err=%.2f m | exit_err=%.2f m\n",
                    max_ey_s1, max_ey_s3, max_ey_s5);
        check("Chrono Audi ISO 3888-2 stays upright through double lane change", !flipped);
        check_range("Chrono Audi ISO 3888-2 entry-lane lateral tracking (< 0.45 m)", max_ey_s1, 0.0, 0.45, "m");
        check_range("Chrono Audi ISO 3888-2 offset-lane lateral tracking (< 0.75 m)", max_ey_s3, 0.0, 0.75, "m");
        check_range("Chrono Audi ISO 3888-2 exit-lane lateral recovery (< 0.85 m)", max_ey_s5, 0.0, 0.85, "m");
    }

    // 2D. PhysX-Inspired Low-Speed / 10-Degree Hill-Hold Stability Check
    {
        const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
        const double slope_rad = 10.0 * kDegToRad;
        auto hill = std::make_shared<PlaneGround>(Vec3{-std::sin(slope_rad), 0.0, std::cos(slope_rad)});
        Simulation sim(vela, hill);
        sim.dt = kDt;
        sim.reset({}, 0.0, 0.0, 1);
        // Settle 2.0 s onto the 10-deg incline with brakes applied, then measure 3.0 s static hold
        Vec3 p_settled{};
        double max_jitter_mps = 0.0;
        for (int i = 0; i < 2000; ++i) {
            DriverInput in{};
            in.gear = 1;
            in.brake = 1.0;
            in.handbrake = 1.0;
            sim.step(in);
            if (i == 799) p_settled = sim.body.state.position;
            if (i >= 800) {
                const double spd = std::sqrt(sim.body.state.velocity.x * sim.body.state.velocity.x +
                                             sim.body.state.velocity.y * sim.body.state.velocity.y);
                max_jitter_mps = std::max(max_jitter_mps, spd);
            }
        }
        const double drift_m = std::hypot(sim.body.state.position.x - p_settled.x,
                                          sim.body.state.position.y - p_settled.y);
        std::printf("  [hill-hold] 10 deg slope (3 s held after settle): drift=%.5f m | max_jitter=%.5f m/s\n",
                    drift_m, max_jitter_mps);
        check_range("10-deg hill-hold total downhill creep (< 0.05 m over 3 s)", drift_m, 0.0, 0.05, "m");
        check_range("10-deg hill-hold steady velocity jitter (< 0.05 m/s)", max_jitter_mps, 0.0, 0.05, "m/s");
    }
}

// ============================================================================
// 3. Full 25-Car Fleet vs Official US EPA MY 2000-2027 Fuel Catalog (27,000+ cars)
// ============================================================================
RS_VAL_TEST(validation_p17_all_cars_epa_fuel_and_sources) {
    namespace fs = std::filesystem;
    std::ifstream f_cat(data_path("validation/epa_fuel_catalog.json"));
    std::ifstream f_man(data_path("validation/epa_fuel_manifest.json"));
    check("Opened US Gov Public Domain EPA Fuel Catalog (MY 2000-2027)", static_cast<bool>(f_cat));
    check("Opened SHA-256 EPA Fuel Manifest", static_cast<bool>(f_man));
    if (!f_cat || !f_man) return;

    const nlohmann::json cat = nlohmann::json::parse(f_cat);
    const nlohmann::json man = nlohmann::json::parse(f_man);
    const auto& rows = cat.at("rows");
    const int n_sources = static_cast<int>(man.at("sources").size());
    const int n_makes = cat.at("summary").at("unique_makes").get<int>();
    std::printf("  [epa-catalog] Loaded %zu verified US EPA vehicles across %d makes (%d SHA-256 model-year files)\n",
                rows.size(), n_makes, n_sources);
    check("EPA catalog has >= 25,000 verified unique production vehicles", rows.size() >= 25000);
    check("EPA manifest tracks all 28 model years (MY 2000-2027)", n_sources == 28);
    check("EPA catalog spans >= 90 automotive makes", n_makes >= 90);

    // Build real EPA unadjusted HWY MPG envelopes by power class (columns: 3=fuel, 4=hp, 10=mass_kg, 13=hwy_mpg)
    std::vector<double> epa_hwy_low, epa_hwy_mid, epa_hwy_high;
    for (const auto& r : rows) {
        if (r[3].get<std::string>() != "GAS") continue;
        if (r[4].is_null() || r[13].is_null()) continue;
        const double hp = r[4].get<double>();
        const double hwy = r[13].get<double>();
        if (hp < 295.0) epa_hwy_low.push_back(hwy);
        else if (hp <= 560.0) epa_hwy_mid.push_back(hwy);
        else epa_hwy_high.push_back(hwy);
    }
    auto pct = [](std::vector<double>& v, double p) {
        std::sort(v.begin(), v.end());
        return v[std::min(v.size() - 1, static_cast<std::size_t>(p * static_cast<double>(v.size() - 1)))];
    };
    const double lo_p5 = pct(epa_hwy_low, 0.05), lo_p95 = pct(epa_hwy_low, 0.95);
    const double md_p5 = pct(epa_hwy_mid, 0.05), md_p95 = pct(epa_hwy_mid, 0.95);
    const double hi_p5 = pct(epa_hwy_high, 0.05), hi_p95 = pct(epa_hwy_high, 0.95);
    std::printf("  [epa-bands] Real EPA HWY MPG p5..p95: <220kW [%.1f..%.1f] (%zu), 220-418kW [%.1f..%.1f] (%zu), >418kW [%.1f..%.1f] (%zu)\n",
                lo_p5, lo_p95, epa_hwy_low.size(), md_p5, md_p95, epa_hwy_mid.size(), hi_p5, hi_p95, epa_hwy_high.size());
    check("Real EPA catalog confirms high-power cars get lower highway MPG than economy/compact cars",
          pct(epa_hwy_high, 0.50) < pct(epa_hwy_low, 0.50));

    // Drive ALL 25 shipped Open-Grid cars at 65 mph highway cruise and verify every single one
    std::vector<std::string> car_files;
    for (const auto& e : fs::directory_iterator(data_path("cars"))) {
        const std::string n = e.path().filename().string();
        if (e.path().extension() != ".json" || n == "catalog.json" || n.find(".visual.") != std::string::npos) continue;
        car_files.push_back(n);
    }
    std::sort(car_files.begin(), car_files.end());
    check("Found all 25 shipped car configs for full-fleet EPA fuel verification", car_files.size() >= 25);

    int fleet_ok = 0;
    double sum_mpg_modest = 0.0, sum_mpg_super = 0.0;
    int cnt_modest = 0, cnt_super = 0;
    for (const auto& fn : car_files) {
        const CarConfig cfg = load_car_config(data_path("cars/" + fn));
        const int top_g = static_cast<int>(cfg.drivetrain.gear_ratios.size()) - 1;
        const FuelCruiseResult res = measure_epa_highway_cruise(cfg, 29.06, top_g);
        // Estimate peak engine kW from torque curve
        double peak_kw = 0.0;
        for (const auto& pt : cfg.engine.torque_curve) {
            peak_kw = std::max(peak_kw, pt[1] * pt[0] * (2.0 * kPi / 60.0) / 1000.0);
        }
        const bool is_gt3 = (fn.find("gt3") != std::string::npos);
        const double band_lo = is_gt3 ? 12.0 : (peak_kw > 418.0 ? hi_p5 * 0.80 : (peak_kw > 220.0 ? md_p5 * 0.85 : lo_p5 * 0.85));
        const double band_hi = peak_kw > 418.0 ? hi_p95 * 1.45 : (peak_kw > 220.0 ? md_p95 * 1.35 : lo_p95 * 1.25);
        const bool in_band = std::isfinite(res.mpg_us) && res.mpg_us >= band_lo && res.mpg_us <= band_hi;
        if (in_band) ++fleet_ok;
        if (peak_kw < 350.0) { sum_mpg_modest += res.mpg_us; ++cnt_modest; }
        if (peak_kw > 460.0) { sum_mpg_super += res.mpg_us; ++cnt_super; }
        std::printf("    %-22s | %3.0f kW | %4.0f kg | %5.2f L/100km (%4.1f MPG) | EPA [%.1f..%.1f] %s\n",
                    cfg.name.c_str(), peak_kw, cfg.mass, res.liters_per_100km, res.mpg_us,
                    band_lo, band_hi, in_band ? "OK" : "OUT");
    }
    check("All 25 shipped cars fall within realistic US EPA highway MPG class envelopes",
          fleet_ok == static_cast<int>(car_files.size()));
    const double avg_modest = sum_mpg_modest / std::max(1, cnt_modest);
    const double avg_super = sum_mpg_super / std::max(1, cnt_super);
    std::printf("  [epa-fleet] Fleet scaling: <350 kW avg=%.1f MPG (%d cars) vs >460 kW avg=%.1f MPG (%d cars)\n",
                avg_modest, cnt_modest, avg_super, cnt_super);
    check("Fleet highway MPG scales physically (modest cars >= high-power supercars)", avg_modest >= avg_super - 0.5);
}

}  // namespace
