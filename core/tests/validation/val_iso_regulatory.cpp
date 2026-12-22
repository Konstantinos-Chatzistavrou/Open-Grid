// Apache-2.0 — PR-P1 Regulatory, On-Center & Ride Comfort Validation Suite (400 Hz):
//   1. ISO 13674-1 (Weave) & ISO 13674-2 (Transition) On-Center Handling (steering torque, hysteresis, EPS feel)
//   2. ISO 3888-2 Severe Double Lane Change (Moose Test, 61 m corridor)
//   3. NHTSA FMVSS 126 Sine-with-Dwell ESC Pass/Fail (80 km/h, 0.7 Hz + 500 ms dwell)
//   4. NHTSA FMVSS 135 100 km/h Dry (SN 81) & Wet (SN 20) Braking + ABS Zero-Lockup (> 15 km/h)
//   5. ISO 8608 Class A-E Road Roughness & ISO 2631-4 W_k Primary Ride Comfort / Wheel-Hop
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <memory>
#include <string>
#include <utility>
#include <vector>
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDeg = 180.0 / kPi;
constexpr double kRad = kPi / 180.0;
constexpr double kDt400 = 1.0 / 400.0;

CarConfig load_car(const char* id) {
    return load_car_config(data_path(std::string("cars/") + id + ".json"));
}

int pick_gear(const CarConfig& cfg, double v_mps) {
    const double r = cfg.tire_rear.radius;
    const double fd = cfg.drivetrain.final_drive;
    const double target_rpm = 0.65 * cfg.engine.redline_rpm;
    int best = 2;
    double best_err = 1e18;
    for (int g = 2; g < static_cast<int>(cfg.drivetrain.gear_ratios.size()); ++g) {
        const double ratio = std::abs(cfg.drivetrain.gear_ratios[g]) * fd;
        const double rpm = (v_mps / std::max(r, 0.1)) * ratio * 60.0 / (2.0 * kPi);
        if (rpm > cfg.engine.redline_rpm * 0.92) continue;
        const double err = std::abs(rpm - target_rpm);
        if (err < best_err) { best_err = err; best = g; }
    }
    return best;
}

double body_heading(const Simulation& s) {
    const Vec3 fwd = s.body.state.orientation.rotate({1.0, 0.0, 0.0});
    return det::atan2(fwd.y, fwd.x);
}

double body_sideslip_deg(const Simulation& s) {
    const Vec3 vb = s.velocity_body();
    return det::atan2(vb.y, std::max(std::abs(vb.x), 0.5)) * kDeg;
}

struct SpeedPI {
    double integral = 0.0;
    void apply(const Simulation& s, double target_v, DriverInput& in) {
        const double v_fwd = dot(s.body.state.velocity, s.body.state.orientation.rotate({1.0, 0.0, 0.0}));
        const double err = target_v - v_fwd;
        integral = clamp(integral + err * s.dt, -5.0, 5.0);
        const double u = 0.28 * err + 0.09 * integral;
        in.throttle = clamp(u, 0.0, 1.0);
        in.brake = clamp(-u * 0.5, 0.0, 1.0);
    }
};

// =========================================================================
// ISO 3888-2 61 m Corridor Helper
// =========================================================================
struct MooseCorridor {
    double car_width = 1.85, front_len = 2.15, rear_len = 2.15;
    double x1_end = 12.0, x3_start = 25.5, x3_end = 36.5, x5_start = 49.0, x5_end = 61.0;
    double w1 = 0.0, y_r1 = 0.0, y_l1 = 0.0;
    double w3 = 0.0, y_r3 = 0.0, y_l3 = 0.0, y_c3 = 0.0;
    double w5 = 0.0, y_r5 = 0.0, y_l5 = 0.0, y_c5 = 0.0;

    explicit MooseCorridor(const CarConfig& cfg) {
        car_width = std::max(cfg.front.track, cfg.rear.track) + 0.26;
        front_len = cfg.dist_cg_front + 0.85;
        rear_len = cfg.dist_cg_rear + 0.80;
        w1 = 1.1 * car_width + 0.25;
        y_r1 = -0.5 * w1;
        y_l1 = +0.5 * w1;
        w3 = car_width + 1.0;
        y_r3 = y_l1 + 1.0;
        y_l3 = y_r3 + w3;
        y_c3 = 0.5 * (y_r3 + y_l3);
        w5 = std::max(1.3 * car_width + 0.25, 3.0);
        y_r5 = y_r1;
        y_l5 = y_r5 + w5;
        y_c5 = 0.5 * (y_r5 + y_l5);
    }

    double point_clearance(double px, double py) const {
        if (px >= 0.0 && px <= x1_end) return std::min(py - y_r1, y_l1 - py);
        if (px >= x3_start && px <= x3_end) return std::min(py - y_r3, y_l3 - py);
        if (px >= x5_start && px <= x5_end) return std::min(py - y_r5, y_l5 - py);
        return 100.0;
    }

    std::array<double, 3> gate_clearances(const ChassisState& st) const {
        const double hw = 0.5 * car_width;
        const std::array<Vec3, 6> pts = {{
            {front_len, +hw, 0.0}, {front_len, -hw, 0.0},
            {0.0, +hw, 0.0}, {0.0, -hw, 0.0},
            {-rear_len, +hw, 0.0}, {-rear_len, -hw, 0.0}
        }};
        std::array<double, 3> mc{100.0, 100.0, 100.0};
        for (const Vec3& loc : pts) {
            const Vec3 w = st.position + st.orientation.rotate(loc);
            if (w.x >= 0.0 && w.x <= x1_end) mc[0] = std::min(mc[0], std::min(w.y - y_r1, y_l1 - w.y));
            if (w.x >= x3_start && w.x <= x3_end) mc[1] = std::min(mc[1], std::min(w.y - y_r3, y_l3 - w.y));
            if (w.x >= x5_start && w.x <= x5_end) mc[2] = std::min(mc[2], std::min(w.y - y_r5, y_l5 - w.y));
        }
        return mc;
    }

    std::pair<double, double> reference_path(double x) const {
        auto quintic = [](double u) -> std::pair<double, double> {
            const double s = clamp(u, 0.0, 1.0);
            return {s * s * s * (10.0 + s * (-15.0 + 6.0 * s)),
                    30.0 * s * s * (1.0 - s) * (1.0 - s)};
        };
        // CG trajectory tuned to the exact ISO 3888-2 gate boundaries (front bumper +2.15 m, rear bumper -2.15 m):
        //   Gate 1 [0..12.0]: stays on y=0 until front bumper exits x=12.0 (CG ~9.85 m)
        //   Gate 3 [25.5..36.5]: reaches Gate 3 center by CG ~24.0 m, holds until CG ~35.0 m
        //   Gate 5 [49.0..61.0]: returns inside Gate 5 by CG ~47.8 m
        const double y_tgt3 = y_c3 + 0.14;
        const double y_tgt5 = y_c5 + 0.10;
        const double x_a0 = 9.4, x_a1 = 22.4, x_b0 = 35.8, x_b1 = 48.8;
        if (x <= x_a0) return {0.0, 0.0};
        if (x < x_a1) {
            const double len = x_a1 - x_a0;
            const auto q = quintic((x - x_a0) / len);
            return {y_tgt3 * q.first, y_tgt3 * q.second / len};
        }
        if (x <= x_b0) return {y_tgt3, 0.0};
        if (x < x_b1) {
            const double len = x_b1 - x_b0;
            const auto q = quintic((x - x_b0) / len);
            const double dy = y_tgt5 - y_tgt3;
            return {y_tgt3 + dy * q.first, dy * q.second / len};
        }
        return {y_tgt5, 0.0};
    }
};

struct MooseResult {
    double entry_kmh = 0.0;
    double min_clear_m = 0.0;
    std::array<double, 3> gate_clear{100.0, 100.0, 100.0};
    double peak_ay_g = 0.0;
    double peak_beta_deg = 0.0;
    bool passed = false;
};

MooseResult run_moose(const CarConfig& cfg, double entry_kmh) {
    const MooseCorridor track(cfg);
    const double v_in = entry_kmh / 3.6;
    const int gear = pick_gear(cfg, v_in);
    auto ground = std::make_shared<PlaneGround>(Vec3{0.0, 0.0, 1.0}, 0);
    Simulation s(cfg, ground);
    s.dt = kDt400;
    s.reset({-45.0, 0.0, 0.0}, 0.0, v_in, gear);
    s.vehicle.assists().abs = true;
    s.vehicle.assists().esc = true;

    SpeedPI pi;
    const double max_rad = cfg.front.max_steer_deg * kRad;
    double steer_cmd = 0.0;
    std::array<double, 3> min_g{100.0, 100.0, 100.0};
    double peak_ay = 0.0, peak_beta = 0.0;

    while (s.body.state.position.x < track.x5_end + track.rear_len + 2.0 && s.time < 12.0) {
        const double x = s.body.state.position.x;
        const double y = s.body.state.position.y;
        const double psi = body_heading(s);
        const double v = std::max(length(s.body.state.velocity), 1.0);

        const double preview = clamp(0.135 * v, 2.3, 3.1);
        const auto rf = track.reference_path(x);
        const auto rp = track.reference_path(x + preview);

        const double y_err = rf.first - y;
        const double psi_err = det::atan(rp.second) - psi;
        const double kappa_ff = (det::atan(rp.second) - det::atan(rf.second)) / preview;
        const double delta_rad = 1.45 * psi_err + det::atan2(5.5 * y_err, v + 2.0)
                               + 1.35 * cfg.wheelbase * kappa_ff - 0.03 * (s.last.yaw_rate - v * kappa_ff);
        const double steer_tgt = clamp(delta_rad / max_rad, -1.0, 1.0);
        const double max_step = 4.0 * s.dt;
        steer_cmd += clamp(steer_tgt - steer_cmd, -max_step, max_step);

        DriverInput in{};
        in.gear = gear;
        in.steer = steer_cmd;
        if (x < 2.0) pi.apply(s, v_in, in);
        s.step(in);

        if (x >= -track.front_len && x <= track.x5_end + track.rear_len) {
            const auto gc = track.gate_clearances(s.body.state);
            for (int g = 0; g < 3; ++g) min_g[g] = std::min(min_g[g], gc[g]);
            peak_ay = std::max(peak_ay, std::abs(s.accel_body().y) / kGravity);
            peak_beta = std::max(peak_beta, std::abs(body_sideslip_deg(s)));
        }
    }

    const double min_clear = std::min({min_g[0], min_g[1], min_g[2]});
    MooseResult res;
    res.entry_kmh = entry_kmh;
    res.min_clear_m = min_clear;
    res.gate_clear = min_g;
    res.peak_ay_g = peak_ay;
    res.peak_beta_deg = peak_beta;
    res.passed = (min_clear >= 0.0) && (peak_beta < 12.0) && (s.body.state.position.x >= track.x5_end);
    return res;
}

// =========================================================================
// ISO 8608 Class A-E Spatial PSD Road Profile (Zero-Allocation Raycast)
// =========================================================================
class Iso8608Ground : public Ground {
public:
    static constexpr int kHarmonics = 48;

    explicit Iso8608Ground(double gd_n0_m3, std::uint32_t seed = 1337u, int surface = 0)
        : surface_(surface) {
        // ISO 8608 PSD: G_d(n) = G_d(n0) * (n / n0)^(-w), n0 = 0.1 cycles/m, w = 2.0
        // Spatial frequency band n in [0.02, 4.0] cycles/m (wavelengths 0.25 m .. 50 m).
        constexpr double kN0 = 0.1;
        constexpr double kNMin = 0.02;
        constexpr double kNMax = 4.0;
        const double log_min = std::log(kNMin);
        const double log_max = std::log(kNMax);

        std::uint32_t rng = seed;
        auto next_u01 = [&]() -> double {
            rng = rng * 1664525u + 1013904223u;
            return static_cast<double>(rng & 0x00FFFFFFu) / static_cast<double>(0x01000000u);
        };

        for (int i = 0; i < kHarmonics; ++i) {
            const double u0 = static_cast<double>(i) / static_cast<double>(kHarmonics);
            const double u1 = static_cast<double>(i + 1) / static_cast<double>(kHarmonics);
            const double n_lo = std::exp(log_min + u0 * (log_max - log_min));
            const double n_hi = std::exp(log_min + u1 * (log_max - log_min));
            const double n_mid = 0.5 * (n_lo + n_hi);
            const double dn = n_hi - n_lo;
            const double gd = gd_n0_m3 * (kN0 / n_mid) * (kN0 / n_mid);
            omega_x_[i] = 2.0 * kPi * n_mid;
            amp_[i] = std::sqrt(2.0 * gd * dn);
            phase_l_[i] = 2.0 * kPi * next_u01();
            // Partial right-track correlation (high coherence at long wavelengths, decorrelated at short wavelengths)
            const double coh = clamp(std::exp(-n_mid * 0.8), 0.15, 0.98);
            const double dphi = (1.0 - coh) * 2.0 * kPi * (next_u01() - 0.5);
            phase_r_[i] = phase_l_[i] + dphi;
        }
    }

    double height_at(double x, double y) const {
        // Smoothly ramp profile in over x in [0, 10] m so car settles cleanly before entering ISO section.
        const double env = clamp((x - 5.0) / 10.0, 0.0, 1.0);
        if (env <= 0.0) return 0.0;
        const bool left_side = (y >= 0.0);
        const auto& ph = left_side ? phase_l_ : phase_r_;
        double z = 0.0;
        for (int i = 0; i < kHarmonics; ++i) {
            z += amp_[i] * det::sin(omega_x_[i] * x + ph[i]);
        }
        return env * z;
    }

    WheelContact raycast(const WheelRay& ray) const override {
        WheelContact c;
        if (ray.direction.z >= -1e-6) return c;
        const double z_g = height_at(ray.origin.x, ray.origin.y);
        const double t = (z_g - ray.origin.z) / ray.direction.z;
        if (t < 0.0 || t > ray.length) return c;
        constexpr double eps = 0.04;
        const double dz_dx = (height_at(ray.origin.x + eps, ray.origin.y)
                            - height_at(ray.origin.x - eps, ray.origin.y)) / (2.0 * eps);
        c.hit = true;
        c.distance = t;
        c.point = ray.origin + ray.direction * t;
        c.normal = normalized(Vec3{-dz_dx, 0.0, 1.0});
        c.surface = surface_;
        return c;
    }

private:
    std::array<double, kHarmonics> omega_x_{};
    std::array<double, kHarmonics> amp_{};
    std::array<double, kHarmonics> phase_l_{};
    std::array<double, kHarmonics> phase_r_{};
    int surface_;
};

// Simple 2nd-order digital bandpass filter approximating ISO 2631-1/4 W_k vertical comfort weighting (4..12.5 Hz peak).
struct WkFilter {
    double b0 = 0.0, b1 = 0.0, b2 = 0.0, a1 = 0.0, a2 = 0.0;
    double x1 = 0.0, x2 = 0.0, y1 = 0.0, y2 = 0.0;

    explicit WkFilter(double fs_hz) {
        // Bilinear-transform biquad bandpass centered at f0 = 7.0 Hz, Q = 0.72 (matches ISO 2631 W_k main lobe 4..12.5 Hz)
        const double w0 = 2.0 * kPi * 7.0 / fs_hz;
        const double alpha = det::sin(w0) / (2.0 * 0.72);
        const double c0 = det::cos(w0);
        const double a0 = 1.0 + alpha;
        b0 = alpha / a0;
        b1 = 0.0;
        b2 = -alpha / a0;
        a1 = (-2.0 * c0) / a0;
        a2 = (1.0 - alpha) / a0;
    }

    double step(double x) {
        const double y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1; x1 = x;
        y2 = y1; y1 = y;
        return y;
    }
};

}  // namespace

// =========================================================================
// CTest: ISO 13674-1 (Weave) & ISO 13674-2 (Transition) On-Center Handling
// =========================================================================
RS_VAL_TEST(validation_iso13674_on_center) {
    const CarConfig vela = load_car("vela_gt");
    constexpr double kSpeed = 100.0 / 3.6;
    const int gear = pick_gear(vela, kSpeed);
    const double sw_ratio = vela.steering.steer_ratio;
    const double max_rw_deg = vela.front.max_steer_deg;
    auto ground = std::make_shared<PlaneGround>(Vec3{0.0, 0.0, 1.0}, 0);

    // 1. Calibrate weave amplitude for ~0.20 g peak lateral accel at 0.20 Hz.
    double weave_amp = 0.032;
    for (int it = 0; it < 3; ++it) {
        Simulation s(vela, ground);
        s.dt = kDt400;
        s.vehicle.chassis_dynamics().kingpin_3d_ffb_enabled = true;
        s.reset({}, 0.0, kSpeed, gear);
        SpeedPI pi;
        double ay_pk = 0.0;
        while (s.time < 6.0) {
            DriverInput in{};
            in.gear = gear;
            pi.apply(s, kSpeed, in);
            in.steer = weave_amp * det::sin(2.0 * kPi * 0.20 * s.time);
            s.step(in);
            if (s.time > 1.0) ay_pk = std::max(ay_pk, std::abs(s.accel_body().y) / kGravity);
        }
        if (ay_pk > 0.02) weave_amp = clamp(weave_amp * (0.20 / ay_pk), 0.005, 0.20);
    }

    // 2. ISO 13674-1 Weave Test (3 cycles at 0.20 Hz = 15 s after 5 s settle -> 20 s total).
    TelemetryMeta meta;
    meta.vehicle = "Vela GT";
    meta.venue = "ISO 13674 On-Center Pad";
    meta.event = "PR-P1 ISO 13674-1 Weave 0.20 Hz";
    meta.sample_rate_hz = 100.0;
    TelemetryRecorder rec(meta);

    Simulation sw(vela, ground);
    sw.dt = kDt400;
    sw.vehicle.chassis_dynamics().kingpin_3d_ffb_enabled = true;
    sw.reset({}, 0.0, kSpeed, gear);
    SpeedPI pi;

    double ay_peak = 0.0, trq_peak = 0.0;
    double sum_abs_trq_at_ay0 = 0.0, sum_abs_sw_at_ay0 = 0.0;
    int n_ay0 = 0;
    double s_ay_sw = 0.0, s_sw_sw = 0.0;      // steering sensitivity d(ay)/d(sw_deg)
    double s_trq_ay = 0.0, s_ay_ay = 0.0;     // torque gradient d(trq)/d(ay_g)
    double ay_sin = 0.0, ay_cos = 0.0;
    int n_meas = 0, step_idx = 0;

    while (sw.time < 20.0) {
        DriverInput in{};
        in.gear = gear;
        pi.apply(sw, kSpeed, in);
        const double ph = 2.0 * kPi * 0.20 * sw.time;
        in.steer = weave_amp * det::sin(ph);
        sw.step(in);
        ++step_idx;
        if (sw.time >= 5.0 && (step_idx % 4 == 0)) rec.record(sw, in, sw.time * kSpeed);

        if (sw.time >= 5.0) {
            const double sw_deg = in.steer * max_rw_deg * sw_ratio;
            const double ay_g = sw.accel_body().y / kGravity;
            // Negate column torque to measure driver effort magnitude resisting self-aligning torque
            const double effort_nm = -sw.last.steering_column_torque_nm;
            ay_peak = std::max(ay_peak, std::abs(ay_g));
            trq_peak = std::max(trq_peak, std::abs(effort_nm));

            if (std::abs(ay_g) < 0.01) {
                sum_abs_trq_at_ay0 += std::abs(effort_nm);
                sum_abs_sw_at_ay0 += std::abs(sw_deg);
                ++n_ay0;
            }
            s_ay_sw += ay_g * sw_deg;
            s_sw_sw += sw_deg * sw_deg;
            s_trq_ay += effort_nm * ay_g;
            s_ay_ay += ay_g * ay_g;

            ay_sin += ay_g * det::sin(ph);
            ay_cos += ay_g * det::cos(ph);
            ++n_meas;
        }
    }

    const double steer_sens_g_per_100deg = s_sw_sw > 1e-9 ? (s_ay_sw / s_sw_sw) * 100.0 : 0.0;
    const double trq_grad_nm_per_g = s_ay_ay > 1e-9 ? (s_trq_ay / s_ay_ay) : 0.0;
    const double trq_hyst_nm = n_ay0 > 0 ? (2.0 * sum_abs_trq_at_ay0 / n_ay0) : 0.0;
    const double sw_hyst_deg = n_ay0 > 0 ? (2.0 * sum_abs_sw_at_ay0 / n_ay0) : 0.0;
    const double phase_deg = det::atan2(ay_cos, ay_sin) * kDeg;
    const double time_lag_ms = (-phase_deg / (360.0 * 0.20)) * 1000.0;

    // 3. ISO 13674-2 Transition Test: slow ramp 0 -> 0.20 g over 2.0 s from straight line.
    Simulation st(vela, ground);
    st.dt = kDt400;
    st.vehicle.chassis_dynamics().kingpin_3d_ffb_enabled = true;
    st.reset({}, 0.0, kSpeed, gear);
    SpeedPI pi_t;
    double trans_trq_01g = 0.0, trans_trq_02g = 0.0;
    bool got_01 = false, got_02 = false;
    while (st.time < 3.5) {
        DriverInput in{};
        in.gear = gear;
        pi_t.apply(st, kSpeed, in);
        in.steer = (st.time < 0.5) ? 0.0 : weave_amp * std::min(1.0, (st.time - 0.5) / 2.0);
        st.step(in);
        const double ay_g = st.accel_body().y / kGravity;
        const double effort_nm = -st.last.steering_column_torque_nm;
        if (!got_01 && ay_g >= 0.10) { trans_trq_01g = effort_nm; got_01 = true; }
        if (!got_02 && ay_g >= 0.18) { trans_trq_02g = effort_nm; got_02 = true; }
    }

    std::printf("         ISO 13674-1/2 On-Center (Vela GT, 100 km/h, 3D kingpin FFB + Power Steering):\n"
                "           Weave (0.20 Hz, peak %.3fg): SteerSens=%.2f g/100deg, TrqGrad=%.2f Nm/g, TrqHyst=%.2f Nm, SwHyst=%.2f deg, Lag=%.1f ms\n"
                "           Transition ramp: Effort@0.10g=%.2f Nm, Effort@0.18g=%.2f Nm (monotonic build-up)\n",
                ay_peak, steer_sens_g_per_100deg, trq_grad_nm_per_g, trq_hyst_nm, sw_hyst_deg, time_lag_ms,
                trans_trq_01g, trans_trq_02g);

    check_range("ISO 13674-1: peak lateral accel", ay_peak, 0.17, 0.23, "g");
    check_range("ISO 13674-1: steering sensitivity [0.6..2.5 g/100deg]", steer_sens_g_per_100deg, 0.6, 2.5, "g/100d");
    check_range("ISO 13674-1: positive steering torque gradient (self-centering)", trq_grad_nm_per_g, 3.0, 45.0, "Nm/g");
    check_range("ISO 13674-1: lateral accel phase lag [< 250 ms]", time_lag_ms, 0.0, 250.0, "ms");
    check("ISO 13674-2: steering effort builds monotonically from 0.10 g to 0.18 g",
          got_01 && got_02 && trans_trq_02g > trans_trq_01g * 1.35);

    const std::string csv_p = out_path("iso13674_weave_vela_gt.csv");
    check("exported iso13674_weave_vela_gt.csv", rec.write_csv(csv_p) && std::filesystem::file_size(csv_p) > 500);
    nlohmann::json rep = {
        {"schema", "open-grid-val-iso13674/1"},
        {"weave", {{"ay_peak_g", ay_peak}, {"trq_peak_nm", trq_peak}, {"steer_sens_g_per_100deg", steer_sens_g_per_100deg},
                   {"trq_grad_nm_per_g", trq_grad_nm_per_g}, {"trq_hyst_nm", trq_hyst_nm},
                   {"sw_hyst_deg", sw_hyst_deg}, {"time_lag_ms", time_lag_ms}}},
        {"transition", {{"effort_010g_nm", trans_trq_01g}, {"effort_018g_nm", trans_trq_02g}}}
    };
    check("wrote iso13674_on_center.json", write_json_file(out_path("iso13674_on_center.json"), rep));
}

// =========================================================================
// CTest: ISO 3888-2 Moose Test + NHTSA FMVSS 126 + FMVSS 135 Dry/Wet
// =========================================================================
RS_VAL_TEST(validation_iso3888_and_fmvss) {
    const CarConfig vela = load_car("vela_gt");
    const CarConfig mistra = load_car("mistra_200t");

    // 1. ISO 3888-2 Moose Test at 400 Hz
    const MooseResult v72 = run_moose(vela, 72.0);
    const MooseResult v77 = run_moose(vela, 77.0);
    const MooseResult m72 = run_moose(mistra, 72.0);
    std::printf("         ISO 3888-2 Moose Test (61 m corridor, 400 Hz, ESC ON):\n"
                "           Vela GT @ 72 km/h: minClear=%+.3f m (G1=%+.2f G3=%+.2f G5=%+.2f), peakAy=%.2fg, peakBeta=%.2fd (%s)\n"
                "           Vela GT @ 77 km/h: minClear=%+.3f m (G1=%+.2f G3=%+.2f G5=%+.2f), peakAy=%.2fg, peakBeta=%.2fd (%s)\n"
                "           Mistra  @ 72 km/h: minClear=%+.3f m (G1=%+.2f G3=%+.2f G5=%+.2f), peakAy=%.2fg, peakBeta=%.2fd (%s)\n",
                v72.min_clear_m, v72.gate_clear[0], v72.gate_clear[1], v72.gate_clear[2], v72.peak_ay_g, v72.peak_beta_deg, v72.passed ? "PASS" : "FAIL",
                v77.min_clear_m, v77.gate_clear[0], v77.gate_clear[1], v77.gate_clear[2], v77.peak_ay_g, v77.peak_beta_deg, v77.passed ? "PASS" : "FAIL",
                m72.min_clear_m, m72.gate_clear[0], m72.gate_clear[1], m72.gate_clear[2], m72.peak_ay_g, m72.peak_beta_deg, m72.passed ? "PASS" : "FAIL");
    check("ISO 3888-2: Vela GT clears 72 km/h Teknikens Varld threshold", v72.passed);
    check("ISO 3888-2: Vela GT clears 77 km/h km77 sports benchmark", v77.passed);
    check("ISO 3888-2: Mistra 200T clears 72 km/h threshold", m72.passed);

    // 2. NHTSA FMVSS 126 Sine-with-Dwell (80 km/h, 0.7 Hz + 500 ms dwell, calibrated delta_0.3g)
    auto ground = std::make_shared<PlaneGround>(Vec3{0.0, 0.0, 1.0}, 0);
    double delta_03g_frac = 0.04;
    {
        // FMVSS 126 S7.6 slowly increasing steer at 80 km/h -> find steer fraction for 0.30 g lateral acceleration.
        Simulation s(vela, ground);
        s.dt = kDt400;
        const double v80 = 80.0 / 3.6;
        const int g80 = pick_gear(vela, v80);
        s.reset({}, 0.0, v80, g80);
        SpeedPI pi;
        while (s.time < 6.0) {
            DriverInput in{};
            in.gear = g80;
            pi.apply(s, v80, in);
            in.steer = clamp(0.03 * s.time, 0.0, 0.25);
            s.step(in);
            if (s.accel_body().y / kGravity >= 0.30) {
                delta_03g_frac = in.steer;
                break;
            }
        }
    }

    const double f = 0.7;
    const double t_q3 = 0.75 / f;
    const double dwell = 0.50;
    const double t_cos = 1.0 / f + dwell;
    const double amp_65 = clamp(6.5 * delta_03g_frac, 0.15, 0.90);

    auto run_swd = [&](bool esc_on, TelemetryRecorder* rec) {
        Simulation s(vela, ground);
        s.dt = kDt400;
        s.vehicle.assists().esc = esc_on;
        s.reset({}, 0.0, 80.0 / 3.6, 1);
        DriverInput in{};
        in.gear = 1;
        in.clutch = 1.0;
        const Vec3 p0 = s.body.state.position;
        double peak_r = 0.0, r_1s = 0.0, r_175s = 0.0, lat_107 = 0.0;
        int step_idx = 0;
        while (s.time < t_cos + 2.0) {
            const double t = s.time;
            if (t < t_q3) in.steer = amp_65 * det::sin(2.0 * kPi * f * t);
            else if (t < t_q3 + dwell) in.steer = -amp_65;
            else if (t < t_cos) in.steer = amp_65 * det::sin(2.0 * kPi * f * (t - dwell));
            else in.steer = 0.0;
            s.step(in);
            ++step_idx;
            if (rec && (step_idx % 4 == 0)) rec->record(s, in, s.time * (80.0 / 3.6));

            const double r = std::abs(s.last.yaw_rate);
            if (t > 0.5 / f && t < t_cos + 0.5) peak_r = std::max(peak_r, r);
            if (std::abs(t - (t_cos + 1.0)) < 0.5 * s.dt) r_1s = r;
            if (std::abs(t - (t_cos + 1.75)) < 0.5 * s.dt) r_175s = r;
            if (std::abs(t - 1.07) < 0.5 * s.dt) lat_107 = std::abs(s.body.state.position.y - p0.y);
        }
        return std::array<double, 4>{peak_r, peak_r > 1e-6 ? r_1s / peak_r : 1.0,
                                     peak_r > 1e-6 ? r_175s / peak_r : 1.0, lat_107};
    };

    TelemetryMeta meta126;
    meta126.vehicle = "Vela GT";
    meta126.venue = "NHTSA FMVSS 126 Pad";
    meta126.event = "PR-P1 FMVSS 126 Sine-with-Dwell";
    meta126.sample_rate_hz = 100.0;
    TelemetryRecorder rec126(meta126);

    const auto swd_on = run_swd(true, &rec126);
    const auto swd_off = run_swd(false, nullptr);
    std::printf("         NHTSA FMVSS 126 Sine-with-Dwell (80 km/h, d0.3g=%.2f deg, A=6.5x=%.1f deg):\n"
                "           ESC ON : peakYaw=%.2f r/s | 1.0s=%.1f%% (<=35%%) | 1.75s=%.1f%% (<=20%%) | lat@1.07s=%.2f m (>=1.83 m)\n"
                "           ESC OFF: peakYaw=%.2f r/s | 1.0s=%.1f%% | 1.75s=%.1f%% | lat@1.07s=%.2f m\n",
                delta_03g_frac * vela.front.max_steer_deg, amp_65 * vela.front.max_steer_deg,
                swd_on[0], swd_on[1] * 100.0, swd_on[2] * 100.0, swd_on[3],
                swd_off[0], swd_off[1] * 100.0, swd_off[2] * 100.0, swd_off[3]);

    check_range("FMVSS 126 ESC ON: yaw ratio at COS + 1.0 s [<= 0.35]", swd_on[1], 0.0, 0.35, "-");
    check_range("FMVSS 126 ESC ON: yaw ratio at COS + 1.75 s [<= 0.20]", swd_on[2], 0.0, 0.20, "-");
    check_range("FMVSS 126 ESC ON: lateral displacement at 1.07 s [>= 1.83 m]", swd_on[3], 1.83, 20.0, "m");

    // 3. NHTSA FMVSS 135 100 km/h Dry (SN 81) & Wet (SN 20) Braking + Zero Lockup > 15 km/h
    struct BrakeStopMetrics {
        double dist_m = 0.0;
        double mean_decel_g = 0.0;
        bool locked_above_15kmh = false;
        double min_wheel_speed_ratio_gt15 = 1.0;
    };

    auto run_fmvss135 = [&](double road_water_mm, double surface_grip_scale, bool abs_on) {
        CarConfig c = vela;
        for (auto& sg : c.surface_grip) sg.second *= surface_grip_scale;
        Simulation s(c, ground);
        s.dt = kDt400;
        s.vehicle.assists().abs = abs_on;
        s.vehicle.road_water_mm = road_water_mm;
        constexpr double kV100 = 100.0 / 3.6;
        s.reset({}, 0.0, kV100, 1);
        const double x0 = s.body.state.position.x;

        BrakeStopMetrics bm;
        while (s.time < 12.0) {
            DriverInput in{};
            in.gear = 1;
            in.clutch = 1.0;
            in.brake = std::min(1.0, s.time / 0.12);
            s.step(in);
            const double v = length(s.body.state.velocity);
            if (v > (15.0 / 3.6)) {
                for (int w = 0; w < 4; ++w) {
                    const double vr = s.last.wheels[w].angular_velocity * c.tire(w).radius;
                    const double ratio = vr / std::max(v, 0.1);
                    bm.min_wheel_speed_ratio_gt15 = std::min(bm.min_wheel_speed_ratio_gt15, ratio);
                    if (ratio < 0.15) bm.locked_above_15kmh = true;
                }
            }
            if (v < 0.3) break;
        }
        bm.dist_m = s.body.state.position.x - x0;
        bm.mean_decel_g = (kV100 * kV100) / (2.0 * std::max(bm.dist_m, 1.0) * kGravity);
        return bm;
    };

    const BrakeStopMetrics dry_abs = run_fmvss135(0.0, 1.0, true);
    const BrakeStopMetrics dry_noabs = run_fmvss135(0.0, 1.0, false);
    const BrakeStopMetrics wet_abs = run_fmvss135(1.0, 0.90, true);  // 1 mm rain wet asphalt (~SN 20-35 wet)

    std::printf("         NHTSA FMVSS 135 100 -> 0 km/h Braking (Vela GT, 400 Hz):\n"
                "           Dry ABS ON : %.2f m (%.2f g) | min(wR/v >15kmh)=%.2f | lockup=%s\n"
                "           Dry ABS OFF: %.2f m (%.2f g) | min(wR/v >15kmh)=%.2f | lockup=%s\n"
                "           Wet ABS ON : %.2f m (%.2f g) | min(wR/v >15kmh)=%.2f | lockup=%s\n",
                dry_abs.dist_m, dry_abs.mean_decel_g, dry_abs.min_wheel_speed_ratio_gt15, dry_abs.locked_above_15kmh ? "YES" : "NO",
                dry_noabs.dist_m, dry_noabs.mean_decel_g, dry_noabs.min_wheel_speed_ratio_gt15, dry_noabs.locked_above_15kmh ? "YES" : "NO",
                wet_abs.dist_m, wet_abs.mean_decel_g, wet_abs.min_wheel_speed_ratio_gt15, wet_abs.locked_above_15kmh ? "YES" : "NO");

    check_range("FMVSS 135 Dry ABS: 100-0 km/h stopping distance [< 40 m]", dry_abs.dist_m, 28.0, 40.0, "m");
    check("FMVSS 135 Dry ABS: zero wheel lockup above 15 km/h", !dry_abs.locked_above_15kmh);
    check("FMVSS 135 Dry ABS beats locked-wheel stop", dry_abs.dist_m < dry_noabs.dist_m - 5.0);
    check_range("FMVSS 135 Wet ABS: 100-0 km/h stopping distance [within legal 70 m]", wet_abs.dist_m, 36.0, 68.0, "m");
    check("FMVSS 135 Wet ABS: zero wheel lockup above 15 km/h", !wet_abs.locked_above_15kmh);
    check("FMVSS 135 Wet stop longer than dry stop", wet_abs.dist_m > dry_abs.dist_m + 3.0);

    const std::string csv126 = out_path("fmvss126_vela_gt.csv");
    const std::string motec126 = out_path("fmvss126_vela_gt");
    check("exported fmvss126_vela_gt.csv", rec126.write_csv(csv126) && std::filesystem::file_size(csv126) > 500);
    check("exported fmvss126_vela_gt.ld", rec126.write_motec(motec126) && std::filesystem::file_size(motec126 + ".ld") > 500);
    nlohmann::json rep = {
        {"schema", "open-grid-val-iso3888-fmvss/1"},
        {"iso3888_2", {
            {"vela_72", {{"min_clear_m", v72.min_clear_m}, {"passed", v72.passed}}},
            {"vela_77", {{"min_clear_m", v77.min_clear_m}, {"passed", v77.passed}}},
            {"mistra_72", {{"min_clear_m", m72.min_clear_m}, {"passed", m72.passed}}}
        }},
        {"fmvss126", {
            {"delta_03g_deg", delta_03g_frac * vela.front.max_steer_deg},
            {"esc_on", {{"peak_yaw_rads", swd_on[0]}, {"ratio_1s", swd_on[1]}, {"ratio_175s", swd_on[2]}, {"lat_107s_m", swd_on[3]}}},
            {"esc_off", {{"peak_yaw_rads", swd_off[0]}, {"ratio_1s", swd_off[1]}, {"ratio_175s", swd_off[2]}, {"lat_107s_m", swd_off[3]}}}
        }},
        {"fmvss135", {
            {"dry_abs", {{"dist_m", dry_abs.dist_m}, {"mean_decel_g", dry_abs.mean_decel_g}, {"locked_gt15", dry_abs.locked_above_15kmh}}},
            {"dry_noabs", {{"dist_m", dry_noabs.dist_m}, {"mean_decel_g", dry_noabs.mean_decel_g}, {"locked_gt15", dry_noabs.locked_above_15kmh}}},
            {"wet_abs", {{"dist_m", wet_abs.dist_m}, {"mean_decel_g", wet_abs.mean_decel_g}, {"locked_gt15", wet_abs.locked_above_15kmh}}}
        }}
    };
    check("wrote iso3888_fmvss_summary.json", write_json_file(out_path("iso3888_fmvss_summary.json"), rep));
}

// =========================================================================
// CTest: ISO 8608 Class A-E Road Roughness & ISO 2631-4 Primary Ride Comfort
// =========================================================================
RS_VAL_TEST(validation_iso8608_ride) {
    const CarConfig vela = load_car("vela_gt");
    constexpr double kSpeed = 80.0 / 3.6;
    const int gear = pick_gear(vela, kSpeed);

    struct ClassDef { const char* name; double gd_n0; };
    const std::array<ClassDef, 5> classes = {{
        {"Class A", 16e-6},
        {"Class B", 64e-6},
        {"Class C", 256e-6},
        {"Class D", 1024e-6},
        {"Class E", 4096e-6}
    }};

    struct RideMetrics {
        std::string cls;
        double az_rms = 0.0;
        double wk_rms = 0.0;
        double dlc = 0.0;
        double susp_rms_mm = 0.0;
        double unsprung_v_rms = 0.0;
    };

    std::vector<RideMetrics> results;
    nlohmann::json cls_j = nlohmann::json::array();

    TelemetryMeta meta;
    meta.vehicle = "Vela GT";
    meta.venue = "ISO 8608 Class C Road";
    meta.event = "PR-P1 ISO 8608 Ride Comfort";
    meta.sample_rate_hz = 100.0;
    TelemetryRecorder rec_c(meta);

    std::printf("         ISO 8608 Class A-E & ISO 2631-4 Ride Comfort (Vela GT @ 80 km/h, 200 m, 400 Hz, unsprung 2-DOF ON):\n");
    std::printf("         %-8s | %10s | %10s | %8s | %10s | %10s\n",
                "ISO", "a_z RMS", "W_k RMS", "DLC", "SuspRMS", "HopVelRMS");

    for (std::size_t ci = 0; ci < classes.size(); ++ci) {
        auto ground = std::make_shared<Iso8608Ground>(classes[ci].gd_n0, 2026u, 0);
        Simulation s(vela, ground);
        s.dt = kDt400;
        s.use_contact_patch = true;
        s.vehicle.unsprung_dynamics_enabled = true;
        s.reset({}, 0.0, kSpeed, gear);

        SpeedPI pi;
        WkFilter wk(400.0);

        double az_sq = 0.0, wk_sq = 0.0, fz_sum = 0.0, fz_sq = 0.0, susp_sq = 0.0, uv_sq = 0.0;
        int n = 0, step_idx = 0;

        while (s.body.state.position.x < 220.0 && s.time < 15.0) {
            DriverInput in{};
            in.gear = gear;
            pi.apply(s, kSpeed, in);
            s.step(in);
            ++step_idx;
            if (ci == 2 && s.body.state.position.x >= 20.0 && (step_idx % 4 == 0)) {
                rec_c.record(s, in, s.body.state.position.x);
            }
            if (s.body.state.position.x >= 20.0) {
                const double az = s.accel_body().z;
                const double az_wk = wk.step(az);
                az_sq += az * az;
                wk_sq += az_wk * az_wk;
                for (int w = 0; w < 4; ++w) {
                    const double fz = s.last.wheels[w].load;
                    fz_sum += fz;
                    fz_sq += fz * fz;
                    const double dz = s.last.wheels[w].compression - vela.wheels[w].static_compression;
                    susp_sq += dz * dz;
                    uv_sq += s.last.wheels[w].unsprung_vel_mps * s.last.wheels[w].unsprung_vel_mps;
                }
                ++n;
            }
        }

        const double inv_n = n > 0 ? 1.0 / static_cast<double>(n) : 0.0;
        const double inv_4n = n > 0 ? 1.0 / static_cast<double>(4 * n) : 0.0;
        const double fz_mean = fz_sum * inv_4n;
        const double fz_var = std::max(0.0, fz_sq * inv_4n - fz_mean * fz_mean);

        RideMetrics rm;
        rm.cls = classes[ci].name;
        rm.az_rms = std::sqrt(az_sq * inv_n);
        rm.wk_rms = std::sqrt(wk_sq * inv_n);
        rm.dlc = fz_mean > 1.0 ? (std::sqrt(fz_var) / fz_mean) : 0.0;
        rm.susp_rms_mm = std::sqrt(susp_sq * inv_4n) * 1000.0;
        rm.unsprung_v_rms = std::sqrt(uv_sq * inv_4n);
        results.push_back(rm);

        std::printf("         %-8s | %6.3f m/s2| %6.3f m/s2| %8.3f | %7.2f mm | %6.3f m/s\n",
                    rm.cls.c_str(), rm.az_rms, rm.wk_rms, rm.dlc, rm.susp_rms_mm, rm.unsprung_v_rms);

        cls_j.push_back({
            {"class", rm.cls}, {"gd_n0_m3", classes[ci].gd_n0}, {"az_rms_mps2", rm.az_rms},
            {"wk_rms_mps2", rm.wk_rms}, {"dlc", rm.dlc},
            {"susp_rms_mm", rm.susp_rms_mm}, {"unsprung_v_rms_mps", rm.unsprung_v_rms}
        });
    }

    // Monotonic scaling across Classes A -> B -> C -> D -> E (each class quadruples PSD -> ~2x RMS).
    for (std::size_t i = 1; i < results.size(); ++i) {
        check("ISO 8608: a_z RMS increases strictly " + results[i - 1].cls + " -> " + results[i].cls,
              results[i].az_rms > results[i - 1].az_rms * 1.45);
        check("ISO 8608: DLC increases strictly " + results[i - 1].cls + " -> " + results[i].cls,
              results[i].dlc > results[i - 1].dlc * 1.30);
    }
    check_range("ISO 2631-4 Class A highway W_k comfort [< 0.50 m/s^2]", results[0].wk_rms, 0.01, 0.50, "m/s2");
    check_range("ISO 8608 Class C average road DLC [0.05..0.55]", results[2].dlc, 0.05, 0.55, "-");
    check("ISO 8608 Class E rough road stays finite and bounded", std::isfinite(results[4].az_rms) && results[4].az_rms < 25.0);

    const std::string csv_c = out_path("iso8608_classC_vela_gt.csv");
    check("exported iso8608_classC_vela_gt.csv", rec_c.write_csv(csv_c) && std::filesystem::file_size(csv_c) > 500);
    nlohmann::json rep = {{"schema", "open-grid-val-iso8608/1"}, {"speed_kmh", 80.0}, {"classes", cls_j}};
    check("wrote iso8608_ride_summary.json", write_json_file(out_path("iso8608_ride_summary.json"), rep));
}
