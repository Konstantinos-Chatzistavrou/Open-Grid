// Apache-2.0 — PR-P1 ISO Handling Characterization Suite (400 Hz):
//   1. ISO 4138 Steady-State Circle (R = 100 m, R^2 >= 0.98) + Symmetric & 45-deg Angled Speed-Bump
//   2. ISO 7401 Lateral Transient Response: Step Steer, Pulse Steer & Frequency Response Sweep (0.25..3.0 Hz)
//   3. ISO 7975 Braking in a Turn (ABS+ESC vs ABS-only) & ISO 9816 Throttle Release in a Turn (LSD vs Open + FWD)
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
    int best_gear = 2;
    double best_err = 1e18;
    for (int g = 2; g < static_cast<int>(cfg.drivetrain.gear_ratios.size()); ++g) {
        const double ratio = std::abs(cfg.drivetrain.gear_ratios[g]) * fd;
        const double rpm = (v_mps / std::max(r, 0.1)) * ratio * 60.0 / (2.0 * kPi);
        if (rpm > cfg.engine.redline_rpm * 0.92) continue;
        const double err = std::abs(rpm - target_rpm);
        if (err < best_err) {
            best_err = err;
            best_gear = g;
        }
    }
    return best_gear;
}

double body_roll_deg(const Simulation& s) {
    const Vec3 up_b = s.body.state.orientation.inv_rotate({0.0, 0.0, 1.0});
    return det::atan2(up_b.y, up_b.z) * kDeg;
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

double pure_pursuit_circle(const Simulation& s, const Vec3& center, double radius, double lookahead) {
    const ChassisState& st = s.body.state;
    const double th = det::atan2(st.position.y - center.y, st.position.x - center.x) + lookahead / radius;
    const Vec3 target{center.x + radius * det::cos(th), center.y + radius * det::sin(th), st.position.z};
    const Vec3 loc = st.orientation.inv_rotate(target - st.position);
    const double eta = det::atan2(loc.y, loc.x);
    const double delta = det::atan(2.0 * s.vehicle.config().wheelbase * det::sin(eta) / lookahead);
    return clamp(delta / (s.vehicle.config().front.max_steer_deg * kRad), -1.0, 1.0);
}

struct LinearFit {
    double slope = 0.0;
    double intercept = 0.0;
    double r2 = 0.0;
};

LinearFit ols_linear(const std::vector<std::pair<double, double>>& pts) {
    LinearFit out;
    if (pts.size() < 3) return out;
    double sx = 0.0, sy = 0.0;
    for (const auto& p : pts) { sx += p.first; sy += p.second; }
    const double n = static_cast<double>(pts.size());
    const double mx = sx / n, my = sy / n;
    double sxx = 0.0, syy = 0.0, sxy = 0.0;
    for (const auto& p : pts) {
        const double dx = p.first - mx;
        const double dy = p.second - my;
        sxx += dx * dx;
        syy += dy * dy;
        sxy += dx * dy;
    }
    if (sxx < 1e-12) return out;
    out.slope = sxy / sxx;
    out.intercept = my - out.slope * mx;
    out.r2 = (syy > 1e-12) ? clamp((sxy * sxy) / (sxx * syy), 0.0, 1.0) : 1.0;
    return out;
}

double first_crossing_time(const std::vector<std::pair<double, double>>& trace, double target_abs) {
    for (std::size_t i = 1; i < trace.size(); ++i) {
        const double y0 = std::abs(trace[i - 1].second);
        const double y1 = std::abs(trace[i].second);
        if (y1 >= target_abs) {
            if (y0 >= target_abs || y1 <= y0 + 1e-12) return trace[i].first;
            const double frac = (target_abs - y0) / (y1 - y0);
            return trace[i - 1].first + frac * (trace[i].first - trace[i - 1].first);
        }
    }
    return 99.0;
}

// Deterministic raised sinusoidal speed-bump ground (symmetric or angled across the cornering path).
class SpeedBumpGround : public Ground {
public:
    SpeedBumpGround(Vec3 center_xy, Vec3 normal_dir_xy, double height_m, double length_m, int surface = 0)
        : cx_(center_xy.x), cy_(center_xy.y), h_(height_m), half_len_(0.5 * length_m), surface_(surface) {
        const double l = std::hypot(normal_dir_xy.x, normal_dir_xy.y);
        nx_ = l > 1e-9 ? normal_dir_xy.x / l : 1.0;
        ny_ = l > 1e-9 ? normal_dir_xy.y / l : 0.0;
    }

    double height_at(double x, double y) const {
        const double s = (x - cx_) * nx_ + (y - cy_) * ny_;
        if (std::abs(s) >= half_len_) return 0.0;
        const double u = (s + half_len_) / (2.0 * half_len_);  // 0..1
        return h_ * det::sin(kPi * u);
    }

    Vec3 normal_at(double x, double y) const {
        const double s = (x - cx_) * nx_ + (y - cy_) * ny_;
        if (std::abs(s) >= half_len_) return {0.0, 0.0, 1.0};
        const double u = (s + half_len_) / (2.0 * half_len_);
        const double dh_ds = h_ * (kPi / (2.0 * half_len_)) * det::cos(kPi * u);
        return normalized(Vec3{-dh_ds * nx_, -dh_ds * ny_, 1.0});
    }

    WheelContact raycast(const WheelRay& ray) const override {
        WheelContact c;
        if (ray.direction.z >= -1e-6) return c;
        double t = (height_at(ray.origin.x, ray.origin.y) - ray.origin.z) / ray.direction.z;
        for (int it = 0; it < 2; ++it) {
            const Vec3 p = ray.origin + ray.direction * std::max(0.0, t);
            t = (height_at(p.x, p.y) - ray.origin.z) / ray.direction.z;
        }
        if (t < 0.0 || t > ray.length) return c;
        c.hit = true;
        c.distance = t;
        c.point = ray.origin + ray.direction * t;
        c.normal = normal_at(c.point.x, c.point.y);
        c.surface = surface_;
        return c;
    }

private:
    double cx_, cy_, nx_, ny_, h_, half_len_;
    int surface_;
};

// =========================================================================
// 1. ISO 4138 Steady-State Circle + Symmetric & Angled Speed-Bump
// =========================================================================
struct Iso4138Metrics {
    std::string id;
    std::string name;
    double k_us_deg_per_g = 0.0;
    double k_us_r2 = 0.0;
    double roll_deg_per_g = 0.0;
    double roll_r2 = 0.0;
    double ay_max_g = 0.0;
    double beta_05g_deg = 0.0;
};

Iso4138Metrics run_iso4138(const char* id, TelemetryRecorder* recorder = nullptr) {
    const CarConfig cfg = load_car(id);
    constexpr double kRadius = 100.0;
    constexpr double kRamp = 0.25;
    constexpr double kSettle = 4.0;
    const double v0 = std::sqrt(0.10 * kGravity * kRadius);

    auto ground = std::make_shared<PlaneGround>(Vec3{0.0, 0.0, 1.0}, 0);
    Simulation s(cfg, ground);
    s.dt = kDt400;
    int gear = pick_gear(cfg, v0);
    s.reset({}, 0.0, v0, gear);

    SpeedPI pi;
    double v_target = v0;
    double r_int = 0.0;
    double ay_filt = 0.0;
    double max_ay = 0.0;
    double last_shift_t = -10.0;
    double beta_05_sum = 0.0;
    int beta_05_n = 0;

    std::vector<std::pair<double, double>> pts_us;
    std::vector<std::pair<double, double>> pts_roll;
    int step_idx = 0;

    while (s.time < 150.0) {
        const double v_cur = length(s.body.state.velocity);
        const int want_g = pick_gear(cfg, v_cur);
        if (want_g != gear && s.time - last_shift_t > 1.2) {
            gear = want_g;
            last_shift_t = s.time;
        }

        const double r_cur = std::hypot(s.body.state.position.x, s.body.state.position.y - kRadius);
        const double r_err = r_cur - kRadius;
        r_int = clamp(r_int + r_err * s.dt, -2.5, 2.5);

        DriverInput in{};
        in.gear = gear;
        in.auto_clutch = true;
        in.steer = clamp(pure_pursuit_circle(s, {0.0, kRadius, 0.0}, kRadius, 12.0)
                         + 0.008 * r_err + 0.004 * r_int, -1.0, 1.0);
        pi.apply(s, v_target, in);
        s.step(in);
        ++step_idx;

        if (recorder && (step_idx % 8 == 0)) recorder->record(s, in, v_cur * s.time);

        if (s.time >= kSettle) v_target += kRamp * s.dt;
        ay_filt += (s.accel_body().y - ay_filt) * (s.dt / 0.5);
        const double ay_g = ay_filt / kGravity;

        if (s.time > kSettle + 1.0 && std::abs(r_err) < 1.5) max_ay = std::max(max_ay, ay_g);

        if (s.time > kSettle + 0.5 && s.time - last_shift_t > 0.8 && std::abs(r_err) < 1.2 && (step_idx % 20 == 0)) {
            const double v_long = std::max(s.velocity_body().x, 1.0);
            const double delta_deg = in.steer * cfg.front.max_steer_deg;
            const double ack_deg = (cfg.wheelbase * s.last.yaw_rate / v_long) * kDeg;
            if (ay_g >= 0.20 && ay_g <= 0.55) {
                pts_us.emplace_back(ay_g, delta_deg - ack_deg);
                pts_roll.emplace_back(ay_g, body_roll_deg(s));
            }
            if (std::abs(ay_g - 0.50) <= 0.03) {
                beta_05_sum += body_sideslip_deg(s);
                ++beta_05_n;
            }
        }
        if (s.time > kSettle + 2.0 && std::abs(r_err) > 5.0) break;
    }

    const LinearFit fit_us = ols_linear(pts_us);
    const LinearFit fit_roll = ols_linear(pts_roll);

    Iso4138Metrics out;
    out.id = id;
    out.name = cfg.name;
    out.k_us_deg_per_g = fit_us.slope;
    out.k_us_r2 = fit_us.r2;
    out.roll_deg_per_g = fit_roll.slope;
    out.roll_r2 = fit_roll.r2;
    out.ay_max_g = max_ay;
    out.beta_05g_deg = beta_05_n > 0 ? (beta_05_sum / beta_05_n) : 0.0;
    return out;
}

struct CornerBumpMetrics {
    bool angled = false;
    double peak_fz_delta_n = 0.0;
    double peak_roll_rate_dps = 0.0;
    double peak_yaw_disturb_dps = 0.0;
    double peak_twist_deg = 0.0;
    double settle_time_s = 0.0;
    bool stable_after = false;
};

CornerBumpMetrics run_iso4138_speed_bump(const CarConfig& cfg, bool angled_45deg) {
    // Steady 0.50 g corner on R = 60 m (~17.15 m/s) hitting a 55 mm x 0.90 m speed bump at azimuth theta = +pi/2 (x = R, y = R).
    constexpr double kRadius = 60.0;
    const double v_target = std::sqrt(0.50 * kGravity * kRadius);
    const int gear = pick_gear(cfg, v_target);

    // At circle point (R, R) heading along +Y, perpendicular bump normal is (0, 1); 45-deg angled is (0.707, 0.707).
    const Vec3 bump_center{kRadius, kRadius, 0.0};
    const Vec3 bump_normal = angled_45deg ? Vec3{0.70710678, 0.70710678, 0.0} : Vec3{0.0, 1.0, 0.0};
    auto ground = std::make_shared<SpeedBumpGround>(bump_center, bump_normal, 0.055, 0.90, 0);

    Simulation s(cfg, ground);
    s.dt = kDt400;
    s.use_contact_patch = true;
    s.vehicle.unsprung_dynamics_enabled = true;
    s.vehicle.chassis_dynamics().chassis_flex_enabled = true;
    s.reset({}, 0.0, v_target, gear);

    SpeedPI pi;
    double r_int = 0.0;
    double r_ref_sum = 0.0;
    int r_ref_n = 0;
    double r_steady = v_target / kRadius;
    double fz_base_sum = 0.0;
    int fz_base_n = 0;

    bool hit_bump = false;
    double t_bump = -1.0;
    double last_disturb_t = -1.0;
    CornerBumpMetrics m;
    m.angled = angled_45deg;

    while (s.time < 12.0) {
        const double r_cur = std::hypot(s.body.state.position.x, s.body.state.position.y - kRadius);
        const double r_err = r_cur - kRadius;
        r_int = clamp(r_int + r_err * s.dt, -2.0, 2.0);

        DriverInput in{};
        in.gear = gear;
        in.auto_clutch = true;
        in.steer = clamp(pure_pursuit_circle(s, {0.0, kRadius, 0.0}, kRadius, 10.0)
                         + 0.009 * r_err + 0.004 * r_int, -1.0, 1.0);
        pi.apply(s, v_target, in);
        s.step(in);

        const double dist_bump = std::hypot(s.body.state.position.x - bump_center.x,
                                            s.body.state.position.y - bump_center.y);
        if (!hit_bump && dist_bump > 10.0 && s.time > 2.5) {
            r_ref_sum += s.last.yaw_rate;
            ++r_ref_n;
            r_steady = r_ref_sum / r_ref_n;
            for (int w = 0; w < 4; ++w) { fz_base_sum += s.last.wheels[w].load; ++fz_base_n; }
        }
        if (!hit_bump && dist_bump < 2.2 && s.time > 2.0) {
            hit_bump = true;
            t_bump = s.time;
            last_disturb_t = s.time;
        }
        if (hit_bump) {
            const double fz_nom = fz_base_n > 0 ? (fz_base_sum / fz_base_n) : (0.25 * cfg.mass * kGravity);
            for (int w = 0; w < 4; ++w) {
                m.peak_fz_delta_n = std::max(m.peak_fz_delta_n, std::abs(s.last.wheels[w].load - fz_nom));
            }
            const Vec3 wb = s.body.state.orientation.inv_rotate(s.body.state.angular_velocity);
            m.peak_roll_rate_dps = std::max(m.peak_roll_rate_dps, std::abs(wb.x) * kDeg);
            const double yaw_dist = std::abs(s.last.yaw_rate - r_steady);
            m.peak_yaw_disturb_dps = std::max(m.peak_yaw_disturb_dps, yaw_dist * kDeg);
            m.peak_twist_deg = std::max(m.peak_twist_deg, std::abs(s.last.chassis_twist_deg));
            if (yaw_dist > 0.05) last_disturb_t = s.time;
            if (s.time > t_bump + 3.0) {
                m.settle_time_s = std::max(0.0, last_disturb_t - t_bump);
                m.stable_after = (std::abs(body_sideslip_deg(s)) < 8.0) && (std::abs(r_err) < 4.0);
                break;
            }
        }
    }
    return m;
}

// =========================================================================
// 2. ISO 7401 Step Steer, Pulse Steer & 0.25..3.0 Hz Frequency Response
// =========================================================================
struct Iso7401Step {
    double steer_deg = 0.0;
    double ay_ss_g = 0.0;
    double t_r_s = 0.0;
    double t_ay_s = 0.0;
    double u_r_pct = 0.0;
    double zeta = 1.0;
    double yaw_gain = 0.0;
};

Iso7401Step run_iso7401_step(const CarConfig& cfg, double& out_steer_frac, TelemetryRecorder* rec = nullptr) {
    constexpr double kSpeed = 100.0 / 3.6;
    constexpr double kTargetAy = 0.40 * kGravity;
    constexpr double kRamp = 0.10;
    const int gear = pick_gear(cfg, kSpeed);
    const double max_rad = cfg.front.max_steer_deg * kRad;

    double steer_frac = clamp((cfg.wheelbase * kTargetAy / (kSpeed * kSpeed)) * 1.4 / max_rad, 0.005, 0.30);
    auto ground = std::make_shared<PlaneGround>(Vec3{0.0, 0.0, 1.0}, 0);

    for (int iter = 0; iter < 3; ++iter) {
        Simulation s(cfg, ground);
        s.dt = kDt400;
        s.reset({}, 0.0, kSpeed, gear);
        SpeedPI pi;
        double ay_sum = 0.0;
        int n = 0;
        while (s.time < 3.0) {
            DriverInput in{};
            in.gear = gear;
            pi.apply(s, kSpeed, in);
            in.steer = s.time < 0.5 ? 0.0 : steer_frac * std::min(1.0, (s.time - 0.5) / kRamp);
            s.step(in);
            if (s.time > 2.2) { ay_sum += s.accel_body().y; ++n; }
        }
        const double ay_meas = n > 0 ? ay_sum / n : kTargetAy;
        if (ay_meas > 0.2) steer_frac = clamp(steer_frac * (kTargetAy / ay_meas), 0.005, 0.35);
    }
    out_steer_frac = steer_frac;

    constexpr double kRampStart = 1.0;
    constexpr double kT0 = kRampStart + 0.5 * kRamp;
    Simulation s(cfg, ground);
    s.dt = kDt400;
    s.reset({}, 0.0, kSpeed, gear);
    SpeedPI pi;

    std::vector<std::pair<double, double>> tr_r, tr_ay;
    double r_ss_sum = 0.0, ay_ss_sum = 0.0, r_peak = 0.0;
    int ss_n = 0, step_idx = 0;

    while (s.time < kT0 + 3.5) {
        DriverInput in{};
        in.gear = gear;
        pi.apply(s, kSpeed, in);
        in.steer = s.time < kRampStart ? 0.0 : steer_frac * std::min(1.0, (s.time - kRampStart) / kRamp);
        s.step(in);
        ++step_idx;
        if (rec && (step_idx % 4 == 0)) rec->record(s, in, s.time * kSpeed);

        const double t_rel = s.time - kT0;
        if (t_rel >= -0.05) {
            tr_r.emplace_back(t_rel, s.last.yaw_rate);
            tr_ay.emplace_back(t_rel, s.accel_body().y);
            if (t_rel >= 0.0 && t_rel <= 2.0) r_peak = std::max(r_peak, std::abs(s.last.yaw_rate));
            if (t_rel >= 2.0 && t_rel <= 3.0) {
                r_ss_sum += s.last.yaw_rate;
                ay_ss_sum += s.accel_body().y;
                ++ss_n;
            }
        }
    }

    const double r_ss = ss_n > 0 ? r_ss_sum / ss_n : 0.0;
    const double ay_ss = ss_n > 0 ? ay_ss_sum / ss_n : 0.0;
    const double u_frac = std::abs(r_ss) > 1e-6 ? std::max(0.0, (r_peak - std::abs(r_ss)) / std::abs(r_ss)) : 0.0;

    Iso7401Step out;
    out.steer_deg = steer_frac * cfg.front.max_steer_deg;
    out.ay_ss_g = ay_ss / kGravity;
    out.t_r_s = first_crossing_time(tr_r, 0.90 * std::abs(r_ss));
    out.t_ay_s = first_crossing_time(tr_ay, 0.90 * std::abs(ay_ss));
    out.u_r_pct = u_frac * 100.0;
    if (u_frac > 1e-4) {
        const double ln_u = std::log(u_frac);
        out.zeta = -ln_u / std::sqrt(kPi * kPi + ln_u * ln_u);
    } else {
        out.zeta = 1.0;
    }
    out.yaw_gain = std::abs(r_ss) / (steer_frac * max_rad);
    return out;
}

struct Iso7401Pulse {
    double peak_r_dps = 0.0;
    double peak_ay_g = 0.0;
    double residual_r_ratio_1s = 0.0;
};

Iso7401Pulse run_iso7401_pulse(const CarConfig& cfg, double steer_frac_04g) {
    constexpr double kSpeed = 100.0 / 3.6;
    constexpr double kPulseStart = 0.5;
    constexpr double kPulseDur = 0.40;
    const int gear = pick_gear(cfg, kSpeed);
    auto ground = std::make_shared<PlaneGround>(Vec3{0.0, 0.0, 1.0}, 0);

    Simulation s(cfg, ground);
    s.dt = kDt400;
    s.reset({}, 0.0, kSpeed, gear);
    SpeedPI pi;

    Iso7401Pulse out;
    double r_at_1s = 0.0;
    while (s.time < kPulseStart + kPulseDur + 1.5) {
        DriverInput in{};
        in.gear = gear;
        pi.apply(s, kSpeed, in);
        if (s.time >= kPulseStart && s.time <= kPulseStart + kPulseDur) {
            const double u = (s.time - kPulseStart) / kPulseDur;
            in.steer = (1.25 * steer_frac_04g) * det::sin(kPi * u);
        }
        s.step(in);
        out.peak_r_dps = std::max(out.peak_r_dps, std::abs(s.last.yaw_rate) * kDeg);
        out.peak_ay_g = std::max(out.peak_ay_g, std::abs(s.accel_body().y) / kGravity);
        if (std::abs(s.time - (kPulseStart + kPulseDur + 1.0)) < 0.5 * s.dt) {
            r_at_1s = std::abs(s.last.yaw_rate) * kDeg;
        }
    }
    out.residual_r_ratio_1s = out.peak_r_dps > 1e-4 ? (r_at_1s / out.peak_r_dps) : 1.0;
    return out;
}

struct FreqPoint {
    double freq_hz = 0.0;
    double yaw_gain = 0.0;       // (rad/s) / rad
    double yaw_phase_deg = 0.0;  // negative = lag
    double ay_gain = 0.0;        // (m/s^2) / rad
    double ay_phase_deg = 0.0;   // negative = lag
};

FreqPoint run_iso7401_sine_freq(const CarConfig& cfg, double steer_frac_amp, double freq_hz) {
    constexpr double kSpeed = 100.0 / 3.6;
    const int gear = pick_gear(cfg, kSpeed);
    const double max_rad = cfg.front.max_steer_deg * kRad;
    const double delta_amp = steer_frac_amp * max_rad;
    const double period = 1.0 / freq_hz;
    const double t_settle = 0.4 + 1.5 * period;
    const double t_meas = 3.0 * period;
    const double t_end = t_settle + t_meas;

    auto ground = std::make_shared<PlaneGround>(Vec3{0.0, 0.0, 1.0}, 0);
    Simulation s(cfg, ground);
    s.dt = kDt400;
    s.reset({}, 0.0, kSpeed, gear);
    SpeedPI pi;

    double rc = 0.0, rs_acc = 0.0, ac = 0.0, as_acc = 0.0;
    int n = 0;

    while (s.time < t_end) {
        DriverInput in{};
        in.gear = gear;
        pi.apply(s, kSpeed, in);
        const double phase = 2.0 * kPi * freq_hz * std::max(0.0, s.time - 0.4);
        in.steer = (s.time >= 0.4) ? (steer_frac_amp * det::sin(phase)) : 0.0;
        s.step(in);

        if (s.time >= t_settle) {
            const double ph = 2.0 * kPi * freq_hz * (s.time - 0.4);
            const double sn = det::sin(ph);
            const double cs = det::cos(ph);
            rc += s.last.yaw_rate * sn;
            rs_acc += s.last.yaw_rate * cs;
            ac += s.accel_body().y * sn;
            as_acc += s.accel_body().y * cs;
            ++n;
        }
    }

    const double scale = n > 0 ? (2.0 / static_cast<double>(n)) : 0.0;
    const double r_in = rc * scale, r_quad = rs_acc * scale;
    const double a_in = ac * scale, a_quad = as_acc * scale;

    FreqPoint fp;
    fp.freq_hz = freq_hz;
    fp.yaw_gain = std::hypot(r_in, r_quad) / std::max(delta_amp, 1e-9);
    fp.yaw_phase_deg = det::atan2(r_quad, r_in) * kDeg;
    if (fp.yaw_phase_deg > 10.0) fp.yaw_phase_deg -= 360.0;
    fp.ay_gain = std::hypot(a_in, a_quad) / std::max(delta_amp, 1e-9);
    fp.ay_phase_deg = det::atan2(a_quad, a_in) * kDeg;
    if (fp.ay_phase_deg > 10.0) fp.ay_phase_deg -= 360.0;
    return fp;
}

// =========================================================================
// 3. ISO 7975 Braking in a Turn & ISO 9816 Throttle Release in a Turn
// =========================================================================
struct TurnDisturbanceMetrics {
    std::string label;
    double ay0_g = 0.0;
    double ax_mean_g = 0.0;
    double r_ratio_1s = 0.0;
    double beta_0_deg = 0.0;
    double beta_1s_deg = 0.0;
    double peak_beta_deg = 0.0;
    double curv_ratio_1s = 0.0;
};

TurnDisturbanceMetrics run_turn_event(const CarConfig& cfg, const std::string& label, bool is_braking,
                                      bool esc_on, double brake_pedal, TelemetryRecorder* rec = nullptr) {
    constexpr double kV0 = 100.0 / 3.6;
    constexpr double kRadius = (kV0 * kV0) / (0.50 * kGravity);
    constexpr double kTEvent = 6.0;
    const int gear = is_braking ? pick_gear(cfg, kV0) : 4;  // 3rd gear (idx 4) for strong ISO 9816 engine braking

    auto ground = std::make_shared<PlaneGround>(Vec3{0.0, 0.0, 1.0}, 0);
    Simulation s(cfg, ground);
    s.dt = kDt400;
    s.reset({}, 0.0, kV0, gear);
    s.vehicle.assists().abs = is_braking;
    s.vehicle.assists().esc = esc_on;

    SpeedPI pi;
    double r_int = 0.0;
    double steer_sum = 0.0, r0_sum = 0.0, ay0_sum = 0.0, b0_sum = 0.0;
    int ss_n = 0;
    double steer_hold = 0.0, r0 = 0.0, ay0 = 0.0, b0 = 0.0;
    double ax_sum = 0.0;
    int ax_n = 0;
    double peak_beta = 0.0;
    bool got_1s = false;
    int step_idx = 0;

    TurnDisturbanceMetrics res;
    res.label = label;

    while (s.time < kTEvent + 1.5) {
        DriverInput in{};
        in.gear = gear;
        if (s.time < kTEvent) {
            const double r_cur = std::hypot(s.body.state.position.x, s.body.state.position.y - kRadius);
            const double r_err = r_cur - kRadius;
            r_int = clamp(r_int + r_err * s.dt, -2.5, 2.5);
            in.steer = clamp(pure_pursuit_circle(s, {0.0, kRadius, 0.0}, kRadius, 14.0)
                             + 0.006 * r_err + 0.003 * r_int, -1.0, 1.0);
            pi.apply(s, kV0, in);
            if (s.time >= kTEvent - 1.5) {
                steer_sum += in.steer;
                r0_sum += s.last.yaw_rate;
                ay0_sum += s.accel_body().y;
                b0_sum += body_sideslip_deg(s);
                ++ss_n;
            }
            steer_hold = ss_n > 0 ? steer_sum / ss_n : in.steer;
            r0 = ss_n > 0 ? r0_sum / ss_n : s.last.yaw_rate;
            ay0 = ss_n > 0 ? ay0_sum / ss_n : s.accel_body().y;
            b0 = ss_n > 0 ? b0_sum / ss_n : body_sideslip_deg(s);
        } else {
            const double te = s.time - kTEvent;
            in.steer = steer_hold;  // open-loop fixed steering wheel
            in.throttle = 0.0;
            if (is_braking) {
                in.clutch = 1.0;
                in.brake = brake_pedal * std::min(1.0, te / 0.15);
            } else {
                // ISO 9816: clutch remains ENGAGED so engine braking & coast-ramp LSD act through driven wheels
                in.clutch = 0.0;
                in.brake = 0.0;
            }
        }

        s.step(in);
        ++step_idx;
        if (rec && s.time >= kTEvent - 1.0 && (step_idx % 4 == 0)) rec->record(s, in, s.time * kV0);

        if (s.time >= kTEvent) {
            const double te = s.time - kTEvent;
            const double bd = body_sideslip_deg(s);
            peak_beta = std::max(peak_beta, std::abs(bd));
            if (te >= 0.15 && te <= 1.0) {
                ax_sum += -s.accel_body().x;
                ++ax_n;
            }
            if (!got_1s && te >= 1.0) {
                got_1s = true;
                const double v1 = length(s.body.state.velocity);
                res.ay0_g = ay0 / kGravity;
                res.ax_mean_g = ax_n > 0 ? (ax_sum / ax_n) / kGravity : 0.0;
                res.r_ratio_1s = std::abs(r0) > 1e-6 ? (s.last.yaw_rate / r0) : 0.0;
                res.beta_0_deg = b0;
                res.beta_1s_deg = bd;
                res.curv_ratio_1s = (s.last.yaw_rate / std::max(v1, 1.0)) * kRadius;
            }
        }
    }
    res.peak_beta_deg = peak_beta;
    return res;
}

}  // namespace

// =========================================================================
// CTest: ISO 4138 Steady-State Circle + Symmetric & Angled Speed-Bump
// =========================================================================
RS_VAL_TEST(validation_iso4138_circle_and_bump) {
    TelemetryMeta meta;
    meta.vehicle = "Vela GT";
    meta.venue = "ISO 4138 100m Skidpad";
    meta.event = "PR-P1 ISO 4138 Steady Circle";
    meta.sample_rate_hz = 50.0;
    TelemetryRecorder vela_rec(meta);

    const std::array<const char*, 4> ids = {"vela_gt", "kestrel_gt", "mistra_200t", "hayate"};
    nlohmann::json cars_j = nlohmann::json::array();

    std::printf("         ISO 4138 Constant-Radius Circle (R = 100 m, 400 Hz, linear fit 0.20..0.55 g):\n");
    std::printf("         %-16s | %9s | %7s | %9s | %7s | %8s | %8s\n",
                "Car", "K_us", "K_us R2", "RollGrad", "Roll R2", "a_y,max", "beta@0.5g");
    for (const char* id : ids) {
        const Iso4138Metrics m = run_iso4138(id, std::string(id) == "vela_gt" ? &vela_rec : nullptr);
        std::printf("         %-16s | %5.2f d/g | %7.4f | %5.2f d/g | %7.4f | %6.3f g | %6.2f d\n",
                    m.name.c_str(), m.k_us_deg_per_g, m.k_us_r2, m.roll_deg_per_g, m.roll_r2,
                    m.ay_max_g, m.beta_05g_deg);
        check_range(m.name + ": K_us understeer gradient", m.k_us_deg_per_g, 0.3, 5.5, "deg/g");
        check_range(m.name + ": K_us linear fit R^2 [>= 0.98]", m.k_us_r2, 0.98, 1.0, "-");
        check_range(m.name + ": Roll gradient", m.roll_deg_per_g, 0.6, 4.5, "deg/g");
        check_range(m.name + ": Roll gradient linear fit R^2 [>= 0.98]", m.roll_r2, 0.98, 1.0, "-");
        cars_j.push_back({
            {"id", m.id}, {"name", m.name}, {"k_us_deg_per_g", m.k_us_deg_per_g}, {"k_us_r2", m.k_us_r2},
            {"roll_deg_per_g", m.roll_deg_per_g}, {"roll_r2", m.roll_r2},
            {"ay_max_g", m.ay_max_g}, {"beta_05g_deg", m.beta_05g_deg}
        });
    }

    // Part B: Constant-radius cornering with symmetric vs 45-deg angled speed-bump (Vela GT).
    const CarConfig vela = load_car("vela_gt");
    const CornerBumpMetrics sym = run_iso4138_speed_bump(vela, false);
    const CornerBumpMetrics ang = run_iso4138_speed_bump(vela, true);
    std::printf("         ISO 4138 Cornering Speed-Bump (Vela GT, R=60 m, 0.50 g, h=55 mm, L=0.90 m, K_body ON):\n"
                "           Symmetric: dFz_peak=%.0f N, rollRate=%.1f deg/s, yawDist=%.1f deg/s, twist=%.3f deg, settle=%.2f s\n"
                "           45-deg:    dFz_peak=%.0f N, rollRate=%.1f deg/s, yawDist=%.1f deg/s, twist=%.3f deg, settle=%.2f s\n",
                sym.peak_fz_delta_n, sym.peak_roll_rate_dps, sym.peak_yaw_disturb_dps, sym.peak_twist_deg, sym.settle_time_s,
                ang.peak_fz_delta_n, ang.peak_roll_rate_dps, ang.peak_yaw_disturb_dps, ang.peak_twist_deg, ang.settle_time_s);

    check("ISO 4138 symmetric speed-bump: car recovers stably without spin", sym.stable_after);
    check("ISO 4138 45-deg angled speed-bump: car recovers stably without spin", ang.stable_after);
    check("ISO 4138 speed-bump excites measurable vertical load & roll response",
          sym.peak_fz_delta_n > 1500.0 && ang.peak_fz_delta_n > 1500.0 && ang.peak_roll_rate_dps > 3.0);
    check("ISO 4138 45-deg angled bump induces asymmetric roll/twist >= symmetric",
          ang.peak_roll_rate_dps >= sym.peak_roll_rate_dps * 0.90 && ang.peak_twist_deg > 0.05);

    const std::string csv_p = out_path("iso4138_vela_gt.csv");
    const std::string motec_b = out_path("iso4138_vela_gt");
    check("exported iso4138_vela_gt.csv", vela_rec.write_csv(csv_p) && std::filesystem::file_size(csv_p) > 500);
    check("exported iso4138_vela_gt.ld", vela_rec.write_motec(motec_b) && std::filesystem::file_size(motec_b + ".ld") > 500);
    nlohmann::json rep = {
        {"schema", "open-grid-val-iso4138/1"},
        {"cars", cars_j},
        {"speed_bump_vela_gt", {
            {"symmetric", {{"peak_fz_delta_n", sym.peak_fz_delta_n}, {"peak_roll_rate_dps", sym.peak_roll_rate_dps},
                           {"peak_yaw_disturb_dps", sym.peak_yaw_disturb_dps}, {"peak_twist_deg", sym.peak_twist_deg},
                           {"settle_time_s", sym.settle_time_s}, {"stable", sym.stable_after}}},
            {"angled_45deg", {{"peak_fz_delta_n", ang.peak_fz_delta_n}, {"peak_roll_rate_dps", ang.peak_roll_rate_dps},
                              {"peak_yaw_disturb_dps", ang.peak_yaw_disturb_dps}, {"peak_twist_deg", ang.peak_twist_deg},
                              {"settle_time_s", ang.settle_time_s}, {"stable", ang.stable_after}}}
        }}
    };
    check("wrote iso4138_summary.json", write_json_file(out_path("iso4138_summary.json"), rep));
}

// =========================================================================
// CTest: ISO 7401 Step Steer, Pulse Steer & Frequency Response up to 3 Hz
// =========================================================================
RS_VAL_TEST(validation_iso7401_transient_freq) {
    const CarConfig vela = load_car("vela_gt");
    TelemetryMeta meta;
    meta.vehicle = "Vela GT";
    meta.venue = "ISO 7401 Straight Pad";
    meta.event = "PR-P1 ISO 7401 Step Steer";
    meta.sample_rate_hz = 100.0;
    TelemetryRecorder rec(meta);

    double steer_frac_04g = 0.0;
    const Iso7401Step step = run_iso7401_step(vela, steer_frac_04g, &rec);
    const Iso7401Pulse pulse = run_iso7401_pulse(vela, steer_frac_04g);

    std::printf("         ISO 7401 Step Steer (Vela GT, 100 km/h, 0.40 g): delta=%.2f deg, Tr=%.3f s, Tay=%.3f s, Ur=%.1f%%, zeta=%.2f, Gain=%.2f 1/s\n",
                step.steer_deg, step.t_r_s, step.t_ay_s, step.u_r_pct, step.zeta, step.yaw_gain);
    std::printf("         ISO 7401 Pulse Steer (0.40 s half-sine): peak_r=%.2f deg/s, peak_ay=%.2f g, residual@1s=%.3f\n",
                pulse.peak_r_dps, pulse.peak_ay_g, pulse.residual_r_ratio_1s);

    check_range("ISO 7401 step: steady a_y", step.ay_ss_g, 0.36, 0.44, "g");
    check_range("ISO 7401 step: 90% yaw response time T_r", step.t_r_s, 0.06, 0.24, "s");
    check_range("ISO 7401 step: 90% lateral accel time T_ay", step.t_ay_s, 0.12, 0.40, "s");
    check_range("ISO 7401 step: yaw overshoot U_r", step.u_r_pct, 0.0, 35.0, "%");
    check_range("ISO 7401 step: estimated yaw damping ratio zeta", step.zeta, 0.30, 1.00, "-");
    check_range("ISO 7401 pulse: yaw residual ratio 1.0 s post-pulse", pulse.residual_r_ratio_1s, 0.0, 0.12, "-");

    // Frequency response sweep up to 3.0 Hz (amplitude 0.85 * steer_frac_04g -> linear regime)
    const std::array<double, 8> freqs = {0.25, 0.50, 0.75, 1.00, 1.50, 2.00, 2.50, 3.00};
    std::vector<FreqPoint> sweep;
    nlohmann::json freq_j = nlohmann::json::array();
    std::printf("         ISO 7401 Frequency Response (Vela GT, 100 km/h, 0.25..3.00 Hz):\n");
    std::printf("           %7s | %10s | %11s | %10s | %11s\n", "FreqHz", "YawGain", "YawPhase", "AyGain", "AyPhase");
    for (double f : freqs) {
        const FreqPoint fp = run_iso7401_sine_freq(vela, 0.85 * steer_frac_04g, f);
        sweep.push_back(fp);
        std::printf("           %7.2f | %7.2f 1/s| %7.1f deg | %6.1f m/s2| %7.1f deg\n",
                    fp.freq_hz, fp.yaw_gain, fp.yaw_phase_deg, fp.ay_gain, fp.ay_phase_deg);
        freq_j.push_back({
            {"freq_hz", fp.freq_hz}, {"yaw_gain_1_per_s", fp.yaw_gain}, {"yaw_phase_deg", fp.yaw_phase_deg},
            {"ay_gain_mps2_per_rad", fp.ay_gain}, {"ay_phase_deg", fp.ay_phase_deg}
        });
    }

    // Physical Bode checks: 0.25 Hz near steady gain, yaw phase lag deepens from 0.25 Hz to 3.0 Hz, high-freq gain rolls off.
    check_range("ISO 7401 Bode: 0.25 Hz yaw gain vs steady step gain", sweep.front().yaw_gain / step.yaw_gain, 0.85, 1.15, "x");
    check("ISO 7401 Bode: yaw phase lag at 3.0 Hz exceeds phase lag at 0.25 Hz",
          sweep.back().yaw_phase_deg < sweep.front().yaw_phase_deg - 15.0);
    check("ISO 7401 Bode: lateral accel phase lags yaw phase at 2.0 Hz",
          sweep[5].ay_phase_deg < sweep[5].yaw_phase_deg);
    check("ISO 7401 Bode: 3.0 Hz yaw gain rolls off below low/mid-band peak",
          sweep.back().yaw_gain < std::max(sweep[0].yaw_gain, sweep[3].yaw_gain));

    const std::string csv_p = out_path("iso7401_step_vela_gt.csv");
    check("exported iso7401_step_vela_gt.csv", rec.write_csv(csv_p) && std::filesystem::file_size(csv_p) > 500);
    nlohmann::json rep = {
        {"schema", "open-grid-val-iso7401/1"},
        {"step", {{"steer_deg", step.steer_deg}, {"ay_ss_g", step.ay_ss_g}, {"t_r_s", step.t_r_s},
                  {"t_ay_s", step.t_ay_s}, {"u_r_pct", step.u_r_pct}, {"zeta", step.zeta}, {"yaw_gain", step.yaw_gain}}},
        {"pulse", {{"peak_r_dps", pulse.peak_r_dps}, {"peak_ay_g", pulse.peak_ay_g},
                   {"residual_r_ratio_1s", pulse.residual_r_ratio_1s}}},
        {"frequency_response", freq_j}
    };
    check("wrote iso7401_freq_response.json", write_json_file(out_path("iso7401_freq_response.json"), rep));
}

// =========================================================================
// CTest: ISO 7975 Braking in a Turn & ISO 9816 Throttle Release in a Turn
// =========================================================================
RS_VAL_TEST(validation_iso7975_and_9816) {
    const CarConfig vela = load_car("vela_gt");
    CarConfig vela_open = vela;
    vela_open.drivetrain.rear_diff.type = "open";
    vela_open.drivetrain.rear_diff.preload = 0.0;
    vela_open.drivetrain.rear_diff.power_ramp = 0.0;
    vela_open.drivetrain.rear_diff.coast_ramp = 0.0;
    const CarConfig mistra = load_car("mistra_200t");

    // Calibrate ~0.50 g brake pedal for ISO 7975
    double pedal = 0.45;
    for (int it = 0; it < 3; ++it) {
        const auto probe = run_turn_event(vela, "cal", true, true, pedal);
        if (probe.ax_mean_g > 0.05) pedal = clamp(pedal * (0.50 / probe.ax_mean_g), 0.15, 0.95);
    }

    const TurnDisturbanceMetrics b_esc = run_turn_event(vela, "ISO7975 Vela ABS+ESC", true, true, pedal);
    const TurnDisturbanceMetrics b_no = run_turn_event(vela, "ISO7975 Vela ABS-only", true, false, pedal);

    TelemetryMeta meta;
    meta.vehicle = "Vela GT";
    meta.venue = "ISO 9816 157m Turn";
    meta.event = "PR-P1 ISO 9816 Throttle Release";
    meta.sample_rate_hz = 100.0;
    TelemetryRecorder rec9816(meta);

    const TurnDisturbanceMetrics l_lsd = run_turn_event(vela, "ISO9816 Vela LSD", false, false, 0.0, &rec9816);
    const TurnDisturbanceMetrics l_open = run_turn_event(vela_open, "ISO9816 Vela OpenDiff", false, false, 0.0);
    const TurnDisturbanceMetrics l_fwd = run_turn_event(mistra, "ISO9816 Mistra FWD", false, false, 0.0);

    std::printf("         ISO 7975 (Braking in Turn) & ISO 9816 (Throttle Release in Turn) @ 100 km/h, 0.50 g, 400 Hz:\n");
    for (const auto& r : {b_esc, b_no, l_lsd, l_open, l_fwd}) {
        std::printf("           %-22s | ay0=%.2fg | ax=%.3fg | r1/r0=%.3f | b0=%+.2fd -> b1=%+.2fd | curvR=%.3f\n",
                    r.label.c_str(), r.ay0_g, r.ax_mean_g, r.r_ratio_1s, r.beta_0_deg, r.beta_1s_deg, r.curv_ratio_1s);
    }

    // ISO 7975 checks
    check_range("ISO 7975 ABS+ESC: mean decel", b_esc.ax_mean_g, 0.35, 0.65, "g");
    check_range("ISO 7975 ABS+ESC: |sideslip| at 1.0 s", std::abs(b_esc.beta_1s_deg), 0.0, 10.0, "deg");
    check_range("ISO 7975 ABS-only: |sideslip| at 1.0 s", std::abs(b_no.beta_1s_deg), 0.0, 15.0, "deg");
    check("ISO 7975 ABS+ESC: curvature remains inward (no spin/plough)", b_esc.curv_ratio_1s > 0.5 && b_esc.curv_ratio_1s < 2.5);

    // ISO 9816 checks: engine braking produces positive deceleration, path tightens gently without spinning out.
    check_range("ISO 9816 Vela LSD: engine-braking decel", l_lsd.ax_mean_g, 0.04, 0.35, "g");
    check_range("ISO 9816 Vela LSD: curvature ratio at 1.0 s (lift-off tuck-in)", l_lsd.curv_ratio_1s, 0.90, 1.75, "-");
    check_range("ISO 9816 Vela LSD: |sideslip| at 1.0 s (controlled)", std::abs(l_lsd.beta_1s_deg), 0.0, 10.0, "deg");
    check_range("ISO 9816 Mistra FWD: engine-braking decel", l_fwd.ax_mean_g, 0.04, 0.35, "g");
    check_range("ISO 9816 Mistra FWD: curvature ratio at 1.0 s", l_fwd.curv_ratio_1s, 0.90, 1.75, "-");

    const std::string csv_p = out_path("iso9816_vela_gt.csv");
    check("exported iso9816_vela_gt.csv", rec9816.write_csv(csv_p) && std::filesystem::file_size(csv_p) > 500);
    auto to_j = [](const TurnDisturbanceMetrics& r) {
        return nlohmann::json{
            {"label", r.label}, {"ay0_g", r.ay0_g}, {"ax_mean_g", r.ax_mean_g},
            {"r_ratio_1s", r.r_ratio_1s}, {"beta_0_deg", r.beta_0_deg}, {"beta_1s_deg", r.beta_1s_deg},
            {"peak_beta_deg", r.peak_beta_deg}, {"curv_ratio_1s", r.curv_ratio_1s}
        };
    };
    nlohmann::json rep = {
        {"schema", "open-grid-val-iso7975-9816/1"},
        {"iso7975", {to_j(b_esc), to_j(b_no)}},
        {"iso9816", {to_j(l_lsd), to_j(l_open), to_j(l_fwd)}}
    };
    check("wrote iso7975_9816_summary.json", write_json_file(out_path("iso7975_9816_summary.json"), rep));
}
