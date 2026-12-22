// Apache-2.0 — Clean-room Anti-Exploit Barrier Contact, Sidewall-vs-Tread Friction & Multi-Car Bump-Drafting Solver (V5).
#pragma once
#include "rs/math.hpp"

namespace rs::contact {

enum class BarrierMaterial : int {
    ConcreteWall = 0, // rigid concrete barrier (high snag friction at speed)
    SteelGuardrail = 1, // Armco/W-beam steel guardrail (moderate friction, slight compliance)
    TireBarrier = 2   // energy-absorbing tire stack (higher drag, lower restitution)
};

struct BarrierContactInput {
    Vec3 velocity_world{};          // m/s, vehicle CG velocity
    Vec3 angular_velocity_world{};  // rad/s, vehicle angular velocity
    Vec3 contact_point_rel_cg{};    // m, world-frame vector from CG to contact point
    Vec3 barrier_normal_world{0, 1, 0}; // unit normal pointing FROM barrier INTO vehicle
    double penetration_m = 0.0;     // m, overlap depth (> 0 when touching)
    double mass_kg = 1450.0;        // kg
    double yaw_inertia_kgm2 = 2350.0; // kg m^2
    bool wheel_contact = false;     // true when contact is a tyre/wheel rubbing barrier (uses sidewall/tread clamp)
    bool is_sidewall_hit = true;    // true = tyre sidewall rub (clamped mu ~0.55); false = tread face (mu ~1.05)
    BarrierMaterial material = BarrierMaterial::ConcreteWall;
};

struct BarrierContactOutput {
    bool active = false;
    Vec3 force_world{};             // N, total barrier normal + anti-wall-ride tangential scrub force
    Vec3 torque_world{};            // N m, yaw-in + roll contact torque about CG
    double effective_mu = 0.0;      // speed-dependent wall friction coefficient
    double normal_force_n = 0.0;    // N, outward normal push
    double friction_force_n = 0.0;  // N, tangential drag opposing wall-riding
    double normal_impulse_ns = 0.0; // N s, equivalent normal impulse over dt for DamageModel
    double tangential_speed_mps = 0.0; // m/s, tangential scrape speed
};

// Evaluates anti-wall-ride glancing barrier contact:
//   - Penalty normal force + velocity damping (low restitution e ~ 0.10-0.18, zero bounce exploits)
//   - Speed-dependent snagging friction mu(v_t) = mu_0 + k_v * min(v_t, 60) -> prevents wall-riding faster than cornering!
//   - Sidewall-vs-tread tyre contact friction clamp (prevents vertical wheel-climbing launches)
//   - Realistic corner-arm yaw torque that pulls the nose into the wall when scraping forward
BarrierContactOutput evaluate_barrier_contact(const BarrierContactInput& in, double dt);

struct BumperDraftInput {
    Vec3 pos_a{}, vel_a{}, fwd_a{1, 0, 0};
    double mass_a = 1450.0, izz_a = 2350.0;
    Vec3 pos_b{}, vel_b{}, fwd_b{1, 0, 0}; // lead car being bumped from behind by car A
    double mass_b = 1450.0, izz_b = 2350.0;
    double half_length_a = 2.25;
    double half_length_b = 2.25;
    double half_width_b = 0.92;
};

struct BumperDraftOutput {
    bool contacting = false;
    bool aligned_bump_draft = false; // true when lateral offset < 0.28 m -> clean longitudinal energy transfer
    Vec3 impulse_on_a_world{};       // N s, impulse applied to trailing car A
    Vec3 impulse_on_b_world{};       // N s, equal & opposite impulse applied to lead car B
    double yaw_impulse_b_nms = 0.0;  // N m s, off-center bump yaw torque impulse on lead car B
    double closing_speed_mps = 0.0;  // m/s
};

// Evaluates bumper-to-bumper bump-drafting impulse coupling (exact linear & angular momentum conservation).
BumperDraftOutput evaluate_bump_draft(const BumperDraftInput& in);

}  // namespace rs::contact
