// Apache-2.0 — Clean-room Anti-Exploit Barrier Contact, Sidewall-vs-Tread Friction & Multi-Car Bump-Drafting Solver (V5).
#include "rs/contact.hpp"
#include <algorithm>
#include <cmath>

namespace rs::contact {

BarrierContactOutput evaluate_barrier_contact(const BarrierContactInput& in, double dt) {
    BarrierContactOutput out;
    if (in.penetration_m <= 1e-6 || in.mass_kg <= 1.0) return out;
    out.active = true;

    const Vec3 n = length(in.barrier_normal_world) > 1e-6 ? normalized(in.barrier_normal_world) : Vec3{0.0, 1.0, 0.0};
    const Vec3 v_pt = in.velocity_world + cross(in.angular_velocity_world, in.contact_point_rel_cg);
    const double vn = dot(v_pt, n);  // < 0 moving into barrier
    const Vec3 v_tan_vec = v_pt - n * vn;
    const double vt = length(v_tan_vec);
    out.tangential_speed_mps = vt;

    // Barrier stiffness & damping by material archetype (low restitution prevents pinball bouncing)
    double k_pen = 1.6e5;
    double c_pen = 9.5e3;
    double mu_base = 0.34;
    double mu_speed_slope = 0.0045;
    double mu_cap = 0.72;
    switch (in.material) {
        case BarrierMaterial::SteelGuardrail:
            k_pen = 1.2e5; c_pen = 8.0e3; mu_base = 0.28; mu_speed_slope = 0.0038; mu_cap = 0.62;
            break;
        case BarrierMaterial::TireBarrier:
            k_pen = 0.75e5; c_pen = 11.5e3; mu_base = 0.48; mu_speed_slope = 0.0055; mu_cap = 0.88;
            break;
        case BarrierMaterial::ConcreteWall:
        default:
            break;
    }

    // Normal contact force (strictly outward >= 0)
    const double fn_spring = k_pen * clamp(in.penetration_m, 0.0, 0.45);
    const double fn_damp = (vn < 0.0) ? (-c_pen * vn) : (-0.25 * c_pen * vn);
    const double fn = std::max(0.0, fn_spring + fn_damp);
    out.normal_force_n = fn;
    out.normal_impulse_ns = fn * std::max(dt, 1e-4);

    // Anti-wall-ride velocity-dependent snag friction & sidewall-vs-tread tyre contact friction clamp
    double mu = clamp(mu_base + mu_speed_slope * std::min(vt, 60.0), mu_base, mu_cap);
    if (in.wheel_contact) {
        // Clamp sidewall friction <= 0.55 so tyre sidewall rubs never climb vertical walls; tread face <= 1.05
        mu = in.is_sidewall_hit ? std::min(mu + 0.14, 0.55) : clamp(mu + 0.45, 0.55, 1.05);
    }
    out.effective_mu = mu;

    Vec3 f_tan{};
    if (vt > 1e-4 && fn > 0.0) {
        const double smooth_reg = rs::det::tanh(vt / 0.35);
        const double ft_mag = mu * fn * smooth_reg;
        f_tan = v_tan_vec * (-ft_mag / vt);
        out.friction_force_n = ft_mag;
    }

    // Clamp vertical component of tyre sidewall scrape so wheel contact cannot launch car upward ("wheel-climb")
    if (in.wheel_contact && in.is_sidewall_hit && f_tan.z > 0.20 * fn) {
        f_tan.z = 0.20 * fn;
    }

    out.force_world = n * fn + f_tan;
    // Contact moment about CG: tangential scrape on front outer corner creates realistic nose-in yaw moment
    out.torque_world = cross(in.contact_point_rel_cg, out.force_world);
    return out;
}

BumperDraftOutput evaluate_bump_draft(const BumperDraftInput& in) {
    BumperDraftOutput out;
    const Vec3 fb = length(in.fwd_b) > 1e-6 ? normalized(in.fwd_b) : Vec3{1.0, 0.0, 0.0};
    Vec3 left_b = cross({0.0, 0.0, 1.0}, fb);
    left_b = length(left_b) > 1e-6 ? normalized(left_b) : Vec3{0.0, 1.0, 0.0};

    // Vector from lead car B to trailing car A
    const Vec3 rel_ba = in.pos_a - in.pos_b;
    const double lon_gap = -dot(rel_ba, fb) - (in.half_length_a + in.half_length_b);
    const double lat_off = dot(rel_ba, left_b);
    if (lon_gap > 0.02 || std::abs(lat_off) > in.half_width_b * 1.15) return out;

    // Closing speed along lead car forward axis (positive = car A faster than car B)
    const double v_close = dot(in.vel_a - in.vel_b, fb);
    if (v_close <= 0.05) return out;

    out.contacting = true;
    out.closing_speed_mps = v_close;
    // Smooth low-restitution viscoelastic bumper coupling (e = 0.12)
    constexpr double e_bump = 0.12;
    const double inv_m_sum = (1.0 / std::max(in.mass_a, 100.0)) + (1.0 / std::max(in.mass_b, 100.0));

    // Clean aligned bump-drafting within 0.28 m lateral offset transfers pure longitudinal momentum with zero spinout;
    // off-center bumper taps (> 0.28 m) induce realistic corner-lever yaw impulse on the lead car!
    const double abs_lat = std::abs(lat_off);
    double eff_lever = 0.0;
    if (abs_lat <= 0.28) {
        out.aligned_bump_draft = true;
    } else {
        eff_lever = (lat_off > 0.0 ? 1.0 : -1.0) * (abs_lat - 0.28);
    }

    const double inv_rot = (eff_lever * eff_lever) / std::max(in.izz_b, 200.0);
    const double j_mag = (1.0 + e_bump) * v_close / (inv_m_sum + inv_rot);

    // Equal and opposite linear impulses conserve momentum exactly (p_a + p_b = const)
    out.impulse_on_b_world = fb * j_mag;
    out.impulse_on_a_world = fb * (-j_mag);
    // Contact point on rear bumper of B is r = (-half_length_b, lat_off); r x (+j_mag, 0) = (0, 0, -lat_off * j_mag)
    // Pushing the LEFT rear bumper (+lat_off) forward (+X) yaws car B to the RIGHT (-Z)!
    out.yaw_impulse_b_nms = -eff_lever * j_mag;
    return out;
}

}  // namespace rs::contact
