// Apache-2.0 — Zero-Allocation C2-Continuous Predictive Frenet-Quintic Trajectory Planner.
#include "rs/frenet_planner.hpp"

#include <algorithm>
#include <cmath>
#include "rs/math.hpp"

namespace rs {
namespace {

struct QuinticCoeffs {
    double a0, a1, a2, a3, a4, a5;

    double eval(double t) const noexcept {
        return a0 + t * (a1 + t * (a2 + t * (a3 + t * (a4 + t * a5))));
    }
    double eval_d1(double t) const noexcept {
        return a1 + t * (2.0 * a2 + t * (3.0 * a3 + t * (4.0 * a4 + t * 5.0 * a5)));
    }
    double eval_d2(double t) const noexcept {
        return 2.0 * a2 + t * (6.0 * a3 + t * (12.0 * a4 + t * 20.0 * a5));
    }
    double eval_d3(double t) const noexcept {
        return 6.0 * a3 + t * (24.0 * a4 + t * 60.0 * a5);
    }
};

// Closed-form C2 quintic boundary solver: d(0)=d0, d'(0)=v0, d''(0)=a0 -> d(T)=df, d'(T)=0, d''(T)=0.
QuinticCoeffs solve_quintic(double d0, double v0, double a0, double df, double T) noexcept {
    const double T2 = T * T;
    const double T3 = T2 * T;
    const double T4 = T3 * T;
    const double T5 = T4 * T;

    const double c0 = d0;
    const double c1 = v0;
    const double c2 = 0.5 * a0;

    const double rhs0 = df - (c0 + c1 * T + c2 * T2);
    const double rhs1 = -(c1 + 2.0 * c2 * T);
    const double rhs2 = -(2.0 * c2);

    const double c3 = (10.0 * rhs0) / T3 - (4.0 * rhs1) / T2 + (0.5 * rhs2) / T;
    const double c4 = (-15.0 * rhs0) / T4 + (7.0 * rhs1) / T3 - rhs2 / T2;
    const double c5 = (6.0 * rhs0) / T5 - (3.0 * rhs1) / T4 + (0.5 * rhs2) / T3;
    return {c0, c1, c2, c3, c4, c5};
}

}  // namespace

FrenetPlanResult FrenetPlanner::plan(const FrenetPlanInput& in, double dt) noexcept {
    FrenetPlanResult out{};
    const double lo = std::min(in.min_lat, in.max_lat);
    const double hi = std::max(in.min_lat, in.max_lat);
    const double des = clamp(in.desired_lat, lo, hi);
    const double span = std::max(0.2, hi - lo);
    const double ego_v = std::max(0.0, in.ego_v);
    const double T = clamp(kHorizonS * clamp(18.0 / std::max(ego_v, 10.0), 0.65, 1.25), 1.3, 2.8);
    const double step_dt = clamp(dt, 1e-4, 0.1);
    const std::size_t n_obs = std::min(in.obstacle_count, kFrenetMaxObstacles);

    // Build up to 9 lateral candidates spanning road width + desired_lat + current d0
    std::array<double, kFrenetMaxCandidates> cands{};
    cands[0] = des;
    cands[1] = clamp(in.d0, lo, hi);
    for (std::size_t i = 2; i < kFrenetMaxCandidates; ++i) {
        const double frac = static_cast<double>(i - 2) / static_cast<double>(kFrenetMaxCandidates - 3);
        cands[i] = lo + frac * span;
    }

    const double grip_pen = 1.0 / clamp(in.wet_grip, 0.35, 1.0);
    double best_cost = 1e18;
    bool any_clear = false;
    QuinticCoeffs best_q = solve_quintic(in.d0, in.d_dot0, in.d_ddot0, des, T);
    double best_final = des;
    double best_min_clear = 1e9;
    double best_blocked_cap = 1e9;

    for (std::size_t ci = 0; ci < kFrenetMaxCandidates; ++ci) {
        const double df = cands[ci];
        const QuinticCoeffs q = solve_quintic(in.d0, in.d_dot0, in.d_ddot0, df, T);

        double cost = 0.0;
        double min_clear = 1e9;
        bool hard_collision = false;
        double local_speed_cap = 1e9;

        // Track boundary & jerk cost over predictive horizon
        for (int ti = 1; ti <= kTimeSteps; ++ti) {
            const double t = (static_cast<double>(ti) / static_cast<double>(kTimeSteps)) * T;
            const double d = q.eval(t);
            const double d2 = q.eval_d2(t);
            const double d3 = q.eval_d3(t);

            if (d < lo - 0.12 || d > hi + 0.12) {
                cost += 5000.0 + 400.0 * (std::max(lo - d, d - hi));
            }
            // Lateral acceleration & jerk smoothness (stricter in rain)
            cost += (0.045 * d2 * d2 + 0.008 * d3 * d3) * grip_pen;

            // Spatiotemporal obstacle clearance check
            for (std::size_t oi = 0; oi < n_obs; ++oi) {
                const FrenetObstacle& ob = in.obstacles[oi];
                const double rel_s = ob.ds + (ob.v - ego_v) * t;
                const double abs_s = std::abs(rel_s);
                const double abs_d = std::abs(d - ob.lat);
                const double s_lim = ob.clear_s * (ob.is_block ? 1.15 : 1.0);
                const double d_lim = ob.clear_lat * (1.08 - 0.18 * clamp(in.boldness, 0.0, 1.0));

                if (abs_s < s_lim + 2.5) {
                    const double clear = abs_d - d_lim;
                    min_clear = std::min(min_clear, std::hypot(std::max(0.0, abs_s - s_lim), std::max(0.0, clear)));
                    if (abs_s < s_lim && abs_d < d_lim) {
                        hard_collision = true;
                        const double pen = (d_lim - abs_d) * (s_lim - abs_s);
                        cost += (ob.is_block ? 26000.0 : 14000.0) + 2500.0 * pen;
                        if (ob.ds > 0.0) {
                            const double safe_v = std::max(0.0, ob.v + (ob.ds - s_lim) * 0.65);
                            local_speed_cap = std::min(local_speed_cap, safe_v);
                        }
                    } else if (abs_d < d_lim + 1.15) {
                        const double prox = (d_lim + 1.15 - abs_d) / 1.15;
                        cost += (ob.is_block ? 42.0 : 18.0) * prox * prox;
                    }
                }
            }
        }

        // Preference for desired racing line / lane offset
        const double dev = df - des;
        cost += 1.65 * dev * dev;

        // Anti-oscillation side hysteresis when already committed to one side
        if (in.prev_side != 0.0 && std::abs(dev) > 0.4) {
            if (dev * in.prev_side < 0.0) cost += 6.5;
        }

        if (!hard_collision) any_clear = true;
        if (cost < best_cost) {
            best_cost = cost;
            best_q = q;
            best_final = df;
            best_min_clear = min_clear;
            best_blocked_cap = local_speed_cap;
        }
    }

    const double eval_t = std::min(0.45, T);
    out.target_lat = clamp(best_q.eval(eval_t), lo, hi);
    out.final_lat = clamp(best_final, lo, hi);
    out.next_dot = clamp(best_q.eval_d1(step_dt), -6.5, 6.5);
    out.next_ddot = clamp(best_q.eval_d2(step_dt), -12.0, 12.0);
    out.min_clearance_m = best_min_clear;
    out.all_blocked = !any_clear;
    out.blocked_speed_cap = any_clear ? 1e9 : best_blocked_cap;
    const double delta_from_des = best_final - des;
    out.evasion_active = std::abs(delta_from_des) > 0.6;
    out.chosen_side = std::abs(delta_from_des) > 0.45 ? (delta_from_des > 0.0 ? 1.0 : -1.0) : 0.0;
    return out;
}

}  // namespace rs
