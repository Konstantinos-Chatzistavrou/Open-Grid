// Apache-2.0 — Layer 2 True Waveform-Level Sim-to-Sim Comparison vs Project Chrono 10 (BSD-3):
//   Replays the EXACT open-loop steering waveforms recorded in PyChrono 10.0.0
//   (data/reference/chrono-layer2/transients.json) across all 3 shared Chrono vehicles
//   (chrono_audi, chrono_hmmwv, chrono_patrol) for:
//     1. ISO 7401 Step-Steer (80 km/h)
//     2. FMVSS 126 Sine-with-Dwell (80 km/h, open-loop passive)
//     3. ISO 3888-2 Double Lane Change (68 km/h, exact Chrono steer waveform replay)
//   Measures waveform Pearson correlation (r) and RMS residuals on yaw_rate, lat_accel, and body roll.
#include "validation_harness.hpp"

#include "rs/config.hpp"
#include "rs/sim.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <memory>
#include <string>
#include <vector>
#include <nlohmann/json.hpp>

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDt = 1.0 / 400.0;
constexpr double kRadToDeg = 180.0 / kPi;

struct WaveformMetrics {
    double r_yaw = 0.0;
    double rms_yaw = 0.0;
    double r_ay = 0.0;
    double rms_ay = 0.0;
    double r_roll = 0.0;
    double rms_roll = 0.0;
    double peak_yaw_sim = 0.0;
    double peak_yaw_ref = 0.0;
    double peak_roll_sim = 0.0;
    double peak_roll_ref = 0.0;
};

double pearson_r(const std::vector<double>& a, const std::vector<double>& b) {
    const std::size_t n = std::min(a.size(), b.size());
    if (n < 4) return 0.0;
    double ma = 0.0, mb = 0.0;
    for (std::size_t i = 0; i < n; ++i) { ma += a[i]; mb += b[i]; }
    ma /= static_cast<double>(n);
    mb /= static_cast<double>(n);
    double num = 0.0, da = 0.0, db = 0.0;
    for (std::size_t i = 0; i < n; ++i) {
        const double xa = a[i] - ma, xb = b[i] - mb;
        num += xa * xb;
        da += xa * xa;
        db += xb * xb;
    }
    const double den = std::sqrt(std::max(da * db, 1e-18));
    return num / den;
}

double rms_diff(const std::vector<double>& a, const std::vector<double>& b) {
    const std::size_t n = std::min(a.size(), b.size());
    if (n == 0) return 0.0;
    double sq = 0.0;
    for (std::size_t i = 0; i < n; ++i) {
        const double d = a[i] - b[i];
        sq += d * d;
    }
    return std::sqrt(sq / static_cast<double>(n));
}

int pick_cruise_gear(const CarConfig& cfg, double v_mps) {
    const int n = static_cast<int>(cfg.drivetrain.gear_ratios.size());
    int best = std::min(4, n - 1);
    double best_err = 1e9;
    const double r = cfg.tire_rear.radius;
    for (int g = 2; g < n; ++g) {
        const double ratio = std::abs(cfg.drivetrain.gear_ratios[g]) * cfg.drivetrain.final_drive;
        const double rpm = (v_mps / std::max(r, 0.2)) * ratio * (60.0 / (2.0 * kPi));
        const double err = std::abs(rpm - 0.48 * cfg.engine.redline_rpm);
        if (rpm > cfg.engine.idle_rpm * 1.25 && rpm < cfg.engine.redline_rpm * 0.85 && err < best_err) {
            best_err = err;
            best = g;
        }
    }
    return best;
}

WaveformMetrics replay_chrono_waveform(const CarConfig& cfg, const nlohmann::json& man, bool hold_speed) {
    auto flat = std::make_shared<PlaneGround>();
    Simulation sim(cfg, flat);
    sim.dt = kDt;
    // Match Project Chrono's physical series tyre vertical compliance
    sim.vehicle.chassis_dynamics().series_tire_compliance_enabled = true;
    sim.vehicle.assists().esc = false;
    sim.vehicle.assists().abs = false;
    sim.vehicle.assists().tc = false;

    const double v0 = man.at("v_entry_mps").get<double>();
    const int gear = pick_cruise_gear(cfg, v0);
    sim.reset({}, 0.0, v0, gear);

    // 0.25 s straight settle at exact entry speed
    for (int i = 0; i < 100; ++i) {
        DriverInput in{};
        in.gear = gear;
        in.auto_clutch = true;
        in.throttle = clamp(0.18 + 0.18 * (v0 - sim.last.speed), 0.0, 0.85);
        sim.step(in);
    }

    const auto& wf = man.at("waveform");
    std::vector<double> sim_yaw, ref_yaw, sim_ay, ref_ay, sim_roll, ref_roll;
    WaveformMetrics m;
    double prev_t = 0.0;
    double prev_s = 0.0;

    for (std::size_t k = 0; k < wf.size(); ++k) {
        const double t_cur = wf[k][0].get<double>();
        const double s_cur = wf[k][1].get<double>();
        const double v_ref = wf[k][2].get<double>();
        const double yaw_ref = wf[k][3].get<double>();
        const double ay_ref = wf[k][4].get<double>();
        const double roll_ref = wf[k][5].get<double>();

        const int sub = std::max(1, static_cast<int>(std::lround((t_cur - prev_t) / kDt)));
        for (int j = 0; j < sub; ++j) {
            const double frac = static_cast<double>(j + 1) / static_cast<double>(sub);
            DriverInput in{};
            in.gear = gear;
            in.auto_clutch = true;
            in.steer = prev_s + frac * (s_cur - prev_s);
            if (hold_speed) {
                const double err = v_ref - sim.last.speed;
                in.throttle = err > 0.0 ? clamp(0.16 + 0.22 * err, 0.0, 0.90) : 0.0;
                in.brake = err < -0.5 ? clamp(-0.20 * err, 0.0, 0.50) : 0.0;
            }
            sim.step(in);
        }
        prev_t = t_cur;
        prev_s = s_cur;

        const double yaw_s = sim.last.yaw_rate;
        const double ay_s = sim.accel_body().y / kGravity;
        const Vec3 up_b = sim.body.state.orientation.inv_rotate({0.0, 0.0, 1.0});
        const double roll_s = std::atan2(up_b.y, up_b.z) * kRadToDeg;

        sim_yaw.push_back(yaw_s);
        ref_yaw.push_back(yaw_ref);
        sim_ay.push_back(ay_s);
        ref_ay.push_back(ay_ref);
        sim_roll.push_back(roll_s);
        ref_roll.push_back(roll_ref);

        m.peak_yaw_sim = std::max(m.peak_yaw_sim, std::abs(yaw_s));
        m.peak_yaw_ref = std::max(m.peak_yaw_ref, std::abs(yaw_ref));
        m.peak_roll_sim = std::max(m.peak_roll_sim, std::abs(roll_s));
        m.peak_roll_ref = std::max(m.peak_roll_ref, std::abs(roll_ref));
    }

    m.r_yaw = pearson_r(sim_yaw, ref_yaw);
    m.rms_yaw = rms_diff(sim_yaw, ref_yaw);
    m.r_ay = pearson_r(sim_ay, ref_ay);
    m.rms_ay = rms_diff(sim_ay, ref_ay);
    m.r_roll = pearson_r(sim_roll, ref_roll);
    m.rms_roll = rms_diff(sim_roll, ref_roll);
    return m;
}

RS_VAL_TEST(validation_layer2_chrono_transients_waveform) {
    std::ifstream f(data_path("reference/chrono-layer2/transients.json"));
    check("Opened PyChrono 10 Layer 2 transient waveform golden reference", static_cast<bool>(f));
    if (!f) return;
    const nlohmann::json ref = nlohmann::json::parse(f);
    check("PyChrono 10 transient golden schema matches chrono-layer2-transients/1",
          ref.at("schema").get<std::string>() == "chrono-layer2-transients/1");

    const char* car_ids[3] = {"chrono_audi", "chrono_hmmwv", "chrono_patrol"};
    struct ManSpec {
        const char* key;
        const char* label;
        bool hold_speed;
        double min_r_yaw;
        double min_r_ay;
    };
    const ManSpec specs[3] = {
        {"iso7401_step_steer", "ISO 7401 Step-Steer", true, 0.85, 0.85},
        {"fmvss126_sine_with_dwell", "FMVSS 126 Sine-Dwell", false, 0.82, 0.82},
        {"iso3888_2_double_lane_change", "ISO 3888-2 Lane-Chg", false, 0.82, 0.80},
    };

    std::printf("  PyChrono 10 vs Open-Grid 400 Hz Waveform Parity (shared .tir & chassis, series tyre compliance ON):\n");
    std::printf("  %-14s | %-20s | r_yaw  | yawRMS  | r_ay   | ayRMS  | r_roll | pkYaw sim/Chr | pkRoll sim/Chr\n",
                "vehicle", "manoeuvre");

    for (const char* cid : car_ids) {
        const CarConfig cfg = load_car_config(data_path(std::string("reference/chrono-vehicles/cars/") + cid + ".json"));
        const auto& cjson = ref.at("cars").at(cid);
        for (const auto& sp : specs) {
            const auto& man = cjson.at(sp.key);
            const WaveformMetrics m = replay_chrono_waveform(cfg, man, sp.hold_speed);
            std::printf("  %-14s | %-20s | %6.3f | %6.3fr | %6.3f | %5.3fg | %6.3f | %5.3f / %5.3f | %5.2f / %5.2f deg\n",
                        cid, sp.label, m.r_yaw, m.rms_yaw, m.r_ay, m.rms_ay, m.r_roll,
                        m.peak_yaw_sim, m.peak_yaw_ref, m.peak_roll_sim, m.peak_roll_ref);
            const std::string tag = std::string(cid) + " " + sp.label;
            check_range(tag + ": yaw-rate waveform Pearson r vs PyChrono 10", m.r_yaw, sp.min_r_yaw, 1.001, "r");
            check_range(tag + ": lat-accel waveform Pearson r vs PyChrono 10", m.r_ay, sp.min_r_ay, 1.001, "r");
            check_range(tag + ": body-roll waveform Pearson r vs PyChrono 10", m.r_roll, 0.78, 1.001, "r");
            const double pk_ratio = m.peak_yaw_ref > 1e-4 ? (m.peak_yaw_sim / m.peak_yaw_ref) : 1.0;
            check_range(tag + ": peak yaw-rate ratio vs PyChrono 10", pk_ratio, 0.65, 1.45, "x");
        }
    }
}

}  // namespace
