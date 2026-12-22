// ISO 4138 constant-radius circle and the helpers the ISO handling tests share.
// Moved out of test_iso_handling.cpp unchanged (the functions are now inline in namespace iso_test) so test_layer2_chrono.cpp
// can run the same procedure on the Chrono-converted cars.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <string>
#include <utility>
#include <vector>
#include "harness.hpp"
#include "measure.hpp"

namespace iso_test {

using namespace rs;

constexpr double kDeg = 180.0 / kPi;
constexpr double kRad = kPi / 180.0;

inline CarConfig load_car(const char* id) {
    return load_car_config(test::data_path(std::string("cars/") + id + ".json"));
}

// Yaw-invariant chassis roll angle (deg; positive when rolling right during a left +Y turn).
inline double body_roll_deg(const Simulation& s) {
    const Vec3 up_b = s.body.state.orientation.inv_rotate({0, 0, 1});
    return std::atan2(up_b.y, up_b.z) * kDeg;
}

inline double body_heading(const Simulation& s) {
    const Vec3 fwd = s.body.state.orientation.rotate({1, 0, 0});
    return std::atan2(fwd.y, fwd.x);
}

inline double body_sideslip_deg(const Simulation& s) {
    const Vec3 vb = s.velocity_body();
    return std::atan2(vb.y, std::max(std::abs(vb.x), 0.5)) * kDeg;
}

// Ordinary least-squares linear regression slope dY/dX over (x, y) samples.
inline double ols_slope(const std::vector<std::pair<double, double>>& pts) {
    if (pts.size() < 2) return 0.0;
    double sx = 0.0, sy = 0.0;
    for (const auto& p : pts) {
        sx += p.first;
        sy += p.second;
    }
    const double mx = sx / static_cast<double>(pts.size());
    const double my = sy / static_cast<double>(pts.size());
    double num = 0.0, den = 0.0;
    for (const auto& p : pts) {
        const double dx = p.first - mx;
        num += dx * (p.second - my);
        den += dx * dx;
    }
    return den > 1e-12 ? num / den : 0.0;
}

// Mean y for samples whose x lies within [x_target - half_win, x_target + half_win].
inline double mean_near_x(const std::vector<std::pair<double, double>>& pts, double x_target, double half_win) {
    double sum = 0.0;
    int count = 0;
    for (const auto& p : pts) {
        if (std::abs(p.first - x_target) <= half_win) {
            sum += p.second;
            ++count;
        }
    }
    return count > 0 ? sum / count : 0.0;
}

// Linearly interpolated crossing time where |signal| first reaches target_abs.
inline double first_crossing_time(const std::vector<std::pair<double, double>>& trace, double target_abs) {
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

// =========================================================================
// 1. ISO 4138 Constant-Radius Steady-State Circular Driving Behaviour
// =========================================================================
struct Iso4138Result {
    std::string name;
    double k_us_steer = 0.0;    // deg/g, linear OLS slope of (delta_wheel - L*r/v) over 0.25..0.55 g
    double k_us_slip = 0.0;     // deg/g, linear OLS slope of (alpha_f - alpha_r) over 0.25..0.55 g
    double roll_grad = 0.0;     // deg/g, linear OLS slope of body roll over 0.25..0.55 g
    double beta_05g = 0.0;      // deg, sideslip angle at 0.50 g
    double beta_08g = 0.0;      // deg, sideslip angle at 0.80 g
    double ay_max_g = 0.0;      // g, maximum sustained lateral acceleration on R = 100 m circle
};

inline Iso4138Result run_iso4138(const CarConfig& cfg, bool player_physics = false) {
    constexpr double kRadius = 100.0;
    constexpr double kRamp = 0.25;         // m/s^2 quasi-static speed ramp per ISO 4138
    constexpr double kSettleSec = 4.0;
    const double v0 = std::sqrt(0.10 * kGravity * kRadius);   // ~9.90 m/s (~0.10 g entry)
    const double L = cfg.wheelbase;

    auto s = test::make_sim(cfg);
    if (player_physics) test::enable_game_models(s->vehicle);
    int cur_gear = rs::sheet::gear_for(cfg, v0);
    s->reset({}, 0.0, v0, cur_gear);
    test::SpeedController sc;

    double v_target = v0;
    double r_int = 0.0;
    double ay_filt = 0.0;
    double max_ay = 0.0;
    double last_shift_t = -10.0;

    std::vector<std::pair<double, double>> pts_us_steer;
    std::vector<std::pair<double, double>> pts_us_slip;
    std::vector<std::pair<double, double>> pts_roll;
    std::vector<std::pair<double, double>> pts_beta;

    while (s->time < 160.0) {
        const double v_cur = test::speed(*s);
        const int want_gear = rs::sheet::gear_for(cfg, v_cur);
        if (want_gear != cur_gear && s->time - last_shift_t > 1.0) {
            cur_gear = want_gear;
            last_shift_t = s->time;
        }

        const double r_cur = std::hypot(s->body.state.position.x, s->body.state.position.y - kRadius);
        const double r_err = r_cur - kRadius;   // + = outside circle -> steer left (+)
        r_int = clamp(r_int + r_err * s->dt, -2.5, 2.5);

        DriverInput in;
        in.gear = cur_gear;
        in.auto_clutch = true;
        const double steer_pp = test::steer_circle(*s, {0.0, kRadius, 0.0}, kRadius, 12.0);
        in.steer = clamp(steer_pp + 0.008 * r_err + 0.004 * r_int, -1.0, 1.0);
        sc.apply(*s, v_target, in);
        s->step(in);

        if (s->time >= kSettleSec) v_target += kRamp * s->dt;

        ay_filt += (s->accel_body().y - ay_filt) * (s->dt / 0.5);
        const double ay_g = ay_filt / kGravity;
        const double abs_r_err = std::abs(r_err);

        if (s->time > kSettleSec + 1.0 && abs_r_err < 1.5) {
            max_ay = std::max(max_ay, ay_g);
        }

        // Sample quasi-static points outside gear-shift transients.
        if (s->time > kSettleSec + 0.5 && s->time - last_shift_t > 0.6 && abs_r_err < 1.2) {
            const double v_long = std::max(s->velocity_body().x, 1.0);
            const double delta_cmd_deg = in.steer * cfg.front.max_steer_deg;
            const double ack_deg = (L * s->last.yaw_rate / v_long) * kDeg;
            const double delta_us_deg = delta_cmd_deg - ack_deg;

            const double alpha_f_deg = 0.5 * (s->last.wheels[FL].slip_angle + s->last.wheels[FR].slip_angle) * kDeg;
            const double alpha_r_deg = 0.5 * (s->last.wheels[RL].slip_angle + s->last.wheels[RR].slip_angle) * kDeg;
            const double roll_d = body_roll_deg(*s);
            const double beta_d = body_sideslip_deg(*s);

            if (ay_g >= 0.25 && ay_g <= 0.55) {
                pts_us_steer.emplace_back(ay_g, delta_us_deg);
                pts_us_slip.emplace_back(ay_g, alpha_f_deg - alpha_r_deg);
                pts_roll.emplace_back(ay_g, roll_d);
            }
            if (ay_g >= 0.15) {
                pts_beta.emplace_back(ay_g, beta_d);
            }
        }

        if (s->time > kSettleSec + 2.0 && abs_r_err > 5.0) break;
    }

    Iso4138Result out;
    out.name = cfg.name;
    out.k_us_steer = ols_slope(pts_us_steer);
    out.k_us_slip = ols_slope(pts_us_slip);
    out.roll_grad = ols_slope(pts_roll);
    out.beta_05g = mean_near_x(pts_beta, 0.50, 0.03);
    out.beta_08g = mean_near_x(pts_beta, 0.80, 0.03);
    out.ay_max_g = max_ay;
    return out;
}

}  // namespace iso_test
