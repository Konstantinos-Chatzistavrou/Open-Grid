// Apache-2.0 — Milliken Moment Method (MMM) Diagram Engine (Milliken & Milliken RCVD Ch. 6).
#include "rs/mmm.hpp"
#include <algorithm>
#include <cmath>
#include <fstream>
#include <iomanip>
#include <memory>
#include "rs/det_math.hpp"
#include "rs/sim.hpp"

namespace rs {
namespace {

constexpr double kDt400 = 1.0 / 400.0;
constexpr double kRadPerDeg = kPi / 180.0;
constexpr double kDegPerRad = 180.0 / kPi;

void configure_mmm_vehicle(Vehicle& v, bool full_stack) {
    if (!full_stack) return;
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
    cd.fuel_slosh_enabled = false; // tethered quasi-static rig: steady fuel CG
    cd.crank_roll_reaction_enabled = false;
    cd.brake_3node_enabled = true;
    cd.brake_4node_skin_enabled = true;
    cd.rim_thermal_node_enabled = true;
    cd.rigid_ring_6dof_enabled = true;
    cd.unified_modal_belt_enabled = true;
    cd.series_tire_compliance_enabled = true;
    v.engine_systems().mvem_plenum_enabled = true;
}

}  // namespace

MmmSample evaluate_mmm_point(const CarConfig& base_cfg, double speed_mps, double beta_deg, double delta_deg,
                             bool enable_full_f1_dil_stack, double settle_s) {
    CarConfig cfg = base_cfg;
    if (enable_full_f1_dil_stack && !cfg.aero.map_4d.valid()) {
        cfg.aero.map_4d = AeroMap4D::make_drivaer_gt(
            cfg.aero.drag_area, cfg.aero.lift_area, cfg.aero.front_balance,
            cfg.aero.static_ride_height_front_m, cfg.aero.static_ride_height_rear_m);
    }

    const PlaneGround ground;
    Vehicle veh(cfg);
    configure_mmm_vehicle(veh, enable_full_f1_dil_stack);
    veh.assists().abs = false;
    veh.assists().tc = false;
    veh.assists().esc = false;
    veh.assists().esc_lenzo_dyc = false;
    veh.damage_enabled = false;

    const double v = std::max(speed_mps, 8.0);
    const double beta_rad = beta_deg * kRadPerDeg;
    const double max_steer = std::max(cfg.front.max_steer_deg, 10.0);
    const double steer_norm = clamp(delta_deg / max_steer, -1.0, 1.0);

    // Milliken RCVD Ch. 6 sign convention: +beta_deg -> v_y = -V*sin(beta) -> positive slip angle -> +Ay left.
    const double vx_body = v * rs::det::cos(beta_rad);
    const double vy_body = -v * rs::det::sin(beta_rad);

    veh.reset_motion(vx_body, 3);

    // Tethered quasi-static rig: heave (z), roll (phi), and pitch (theta) integrate freely under real
    // suspension, ARB, aero & lateral load transfer, while (vx_body, vy_body) stay pinned and yaw rate
    // tracks exact steady-state path curvature omega_z = ay / V (Milliken curved-path MMM).
    double z = cfg.cg_height;
    double vz = 0.0;
    double roll = 0.0, vroll = 0.0;
    double pitch = 0.0, vpitch = 0.0;
    double ay_filt = 0.0;

    const double mass = std::max(veh.current_mass(), 200.0);
    const double ixx = std::max(cfg.inertia_xx, 80.0);
    const double iyy = std::max(cfg.inertia_yy, 200.0);
    const double weight_l = mass * kGravity * std::max(cfg.wheelbase, 1.0);

    DriverInput in{};
    in.gear = 3;
    in.steer = steer_norm;
    in.throttle = 0.0;
    in.clutch = 1.0; // free-rolling tires isolate pure lateral/yaw MMM envelope (Milliken Ch. 6)

    const int n_steps = std::max(60, static_cast<int>(std::ceil(settle_s / kDt400)));
    VehicleOutput last_out{};
    for (int i = 0; i < n_steps; ++i) {
        // Orientation from roll (about X) and pitch (about Y), yaw = 0 in tethered frame
        const Quat q_roll = Quat::from_axis_angle({1.0, 0.0, 0.0}, roll);
        const Quat q_pitch = Quat::from_axis_angle({0.0, 1.0, 0.0}, pitch);
        const Quat q = (q_pitch * q_roll).normalized();

        ChassisState cs{};
        cs.position = {0.0, 0.0, z};
        cs.orientation = q;
        cs.velocity = q.rotate({vx_body, vy_body, vz});
        const double omega_z = clamp(ay_filt / v, -1.8, 1.8);
        cs.angular_velocity = q.rotate({vroll, vpitch, omega_z});

        const auto rays = veh.wheel_rays(cs);
        std::array<WheelContact, 4> contacts{};
        for (int w = 0; w < 4; ++w) {
            contacts[w] = ground.raycast(rays[w]);
        }

        veh.set_input(in);
        last_out = veh.update(cs, contacts, kDt400);

        const Vec3 f_body = q.inv_rotate(last_out.force);
        const Vec3 t_body = q.inv_rotate(last_out.torque);

        // Smooth curved-path lateral acceleration feedback for steady-state yaw rate omega_z = ay / V
        const double ay_now = clamp(f_body.y / mass, -35.0, 35.0);
        ay_filt += (ay_now - ay_filt) * 0.12;

        // Free heave, roll & pitch with light numerical settling damper (vanishes at steady state v=0)
        const double az = (last_out.force.z / mass) - kGravity;
        const double a_roll = t_body.x / ixx;
        const double a_pitch = t_body.y / iyy;
        vz = (vz + az * kDt400) * 0.96;
        vroll = (vroll + a_roll * kDt400) * 0.94;
        vpitch = (vpitch + a_pitch * kDt400) * 0.94;
        z = clamp(z + vz * kDt400, 0.15, 1.50);
        roll = clamp(roll + vroll * kDt400, -0.25, 0.25);
        pitch = clamp(pitch + vpitch * kDt400, -0.20, 0.20);
    }

    const Quat q_end = (Quat::from_axis_angle({0.0, 1.0, 0.0}, pitch)
                        * Quat::from_axis_angle({1.0, 0.0, 0.0}, roll)).normalized();
    const Vec3 f_end = q_end.inv_rotate(last_out.force);
    const Vec3 t_end = q_end.inv_rotate(last_out.torque);

    MmmSample s{};
    s.beta_deg = beta_deg;
    s.delta_deg = delta_deg;
    s.ay_g = f_end.y / (mass * kGravity);
    s.yaw_moment_nm = t_end.z;
    s.cn_norm = t_end.z / weight_l;
    s.roll_deg = roll * kDegPerRad;
    s.steer_torque_nm = last_out.steering_column_torque_nm;
    s.front_trail_mm = 0.5 * (last_out.wheels[FL].pneumatic_trail_m + last_out.wheels[FR].pneumatic_trail_m) * 1000.0;
    return s;
}

MmmSummary run_milliken_moment_method(const CarConfig& cfg, const MmmConfig& mmm_cfg) {
    MmmSummary out{};
    out.speed_mps = mmm_cfg.speed_mps;
    const size_t nb = mmm_cfg.beta_deg.size();
    const size_t nd = mmm_cfg.delta_deg.size();
    out.samples.reserve(nb * nd);

    // Grid stored as [bi * nd + di]
    for (size_t bi = 0; bi < nb; ++bi) {
        for (size_t di = 0; di < nd; ++di) {
            const MmmSample s = evaluate_mmm_point(cfg, mmm_cfg.speed_mps,
                                                   mmm_cfg.beta_deg[bi], mmm_cfg.delta_deg[di],
                                                   mmm_cfg.enable_full_f1_dil_stack, mmm_cfg.settle_s);
            out.ay_max_g = std::max(out.ay_max_g, std::abs(s.ay_g));
            out.samples.push_back(s);
        }
    }

    // Center indices (closest to 0 deg)
    auto find_zero = [](const std::vector<double>& v) {
        size_t best = 0;
        double best_a = 1e9;
        for (size_t i = 0; i < v.size(); ++i) {
            if (std::abs(v[i]) < best_a) { best_a = std::abs(v[i]); best = i; }
        }
        return best;
    };
    const size_t b0 = find_zero(mmm_cfg.beta_deg);
    const size_t d0 = find_zero(mmm_cfg.delta_deg);
    auto at = [&](size_t bi, size_t di) -> const MmmSample& { return out.samples[bi * nd + di]; };

    out.trim_cn_symmetry_err = std::abs(at(b0, d0).cn_norm);

    // Center stability index (-dC_N/dbeta at delta=0) & control moment (+dC_N/ddelta at beta=0)
    if (b0 > 0 && b0 + 1 < nb) {
        const double d_beta = mmm_cfg.beta_deg[b0 + 1] - mmm_cfg.beta_deg[b0 - 1];
        out.stability_index_center = -(at(b0 + 1, d0).cn_norm - at(b0 - 1, d0).cn_norm) / std::max(d_beta, 1e-6);
    }
    if (d0 > 0 && d0 + 1 < nd) {
        const double d_delta = mmm_cfg.delta_deg[d0 + 1] - mmm_cfg.delta_deg[d0 - 1];
        out.control_index_center = (at(b0, d0 + 1).cn_norm - at(b0, d0 - 1).cn_norm) / std::max(d_delta, 1e-6);
    }

    // Trace the trimmed (C_N = 0) locus across beta_deg >= 0 by interpolating steer delta where C_N crosses zero
    struct TrimPt { double beta_deg; double delta_deg; double ay_g; size_t bi; size_t di; };
    std::vector<TrimPt> trim_pts;
    for (size_t bi = b0; bi < nb; ++bi) {
        for (size_t di = 0; di + 1 < nd; ++di) {
            const auto& s0 = at(bi, di);
            const auto& s1 = at(bi, di + 1);
            if ((s0.cn_norm <= 0.0 && s1.cn_norm >= 0.0) || (s0.cn_norm >= 0.0 && s1.cn_norm <= 0.0)) {
                const double denom = s1.cn_norm - s0.cn_norm;
                const double t = (std::abs(denom) > 1e-12) ? clamp(-s0.cn_norm / denom, 0.0, 1.0) : 0.5;
                const double d_trim = s0.delta_deg + t * (s1.delta_deg - s0.delta_deg);
                const double ay_trim = s0.ay_g + t * (s1.ay_g - s0.ay_g);
                if (ay_trim >= -0.05) {
                    trim_pts.push_back({mmm_cfg.beta_deg[bi], d_trim, ay_trim, bi, di});
                    if (ay_trim > out.ay_trim_max_g) {
                        out.ay_trim_max_g = ay_trim;
                        out.trim_beta_at_peak_deg = mmm_cfg.beta_deg[bi];
                    }
                }
            }
        }
    }

    // Extract trim steer angle at 0.5 * ay_trim_max and stability index near 85-95% of trimmed peak grip
    if (!trim_pts.empty()) {
        const double half_target = 0.5 * out.ay_trim_max_g;
        double best_half_err = 1e9;
        TrimPt lim_pt = trim_pts.front();
        double best_lim_err = 1e9;
        for (const auto& tp : trim_pts) {
            const double eh = std::abs(tp.ay_g - half_target);
            if (eh < best_half_err) { best_half_err = eh; out.trim_delta_at_half_g_deg = tp.delta_deg; }
            const double el = std::abs(tp.ay_g - 0.88 * out.ay_trim_max_g);
            if (el < best_lim_err && tp.bi > 0 && tp.bi + 1 < nb) { best_lim_err = el; lim_pt = tp; }
        }
        if (lim_pt.bi > 0 && lim_pt.bi + 1 < nb) {
            const double d_beta = mmm_cfg.beta_deg[lim_pt.bi + 1] - mmm_cfg.beta_deg[lim_pt.bi - 1];
            const size_t di = std::min(lim_pt.di, nd - 1);
            out.stability_index_limit = -(at(lim_pt.bi + 1, di).cn_norm - at(lim_pt.bi - 1, di).cn_norm)
                                      / std::max(d_beta, 1e-6);
        } else {
            out.stability_index_limit = out.stability_index_center;
        }
    }
    return out;
}

bool write_mmm_csv(const std::string& path, const MmmSummary& summary) {
    std::ofstream f(path);
    if (!f) return false;
    f << "beta_deg,delta_deg,ay_g,yaw_moment_nm,cn_norm,roll_deg,steer_torque_nm,front_trail_mm\n";
    f << std::fixed << std::setprecision(5);
    for (const auto& s : summary.samples) {
        f << s.beta_deg << "," << s.delta_deg << "," << s.ay_g << "," << s.yaw_moment_nm << ","
          << s.cn_norm << "," << s.roll_deg << "," << s.steer_torque_nm << "," << s.front_trail_mm << "\n";
    }
    return static_cast<bool>(f);
}

}  // namespace rs
