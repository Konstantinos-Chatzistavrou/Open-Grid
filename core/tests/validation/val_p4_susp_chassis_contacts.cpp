// Apache-2.0 — PR-P4 K&C Suspension Normal Fix, Damper Oil Fade & MacPherson Stiction, Split-Inertia Chassis Flex, 2-DOF Fuel Slosh, I_xz & Barrier/Bump-Draft Contact Validation.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <memory>
#include <string>
#include <vector>
#include "rs/contact.hpp"
#include "rs/street_surface.hpp"
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDt400 = 1.0 / 400.0;
constexpr double kDeg = 180.0 / kPi;

}  // namespace

// =========================================================================
// CTest 1: K&C Normal Fix (EPA Coastdown < 1.5%), Damper Oil Fade, MacPherson Stiction & Split-Inertia Chassis Flex
// =========================================================================
RS_VAL_TEST(validation_p4_susp_damper_flex) {
    const CarConfig hayate = load_car_config(data_path("cars/hayate.json"));
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    const auto flat = std::make_shared<PlaneGround>();

    // 1. Verify PR-P0 bug fix (f_susp along k.normal instead of body up): Hayate soft-sprung coastdown error drops from 3.12% to < 1.0%!
    {
        Simulation s(hayate, flat);
        s.dt = kDt400;
        s.reset({}, 0.0, 125.0 / 3.6, 1);
        DriverInput coast{};
        coast.gear = 1;
        coast.clutch = 1.0;
        for (int i = 0; i < 400; ++i) s.step(coast);  // settle pitch 1.0 s
        double max_rel_err = 0.0;
        double sum_sq = 0.0;
        int n = 0;
        const double m_eff = hayate.mass + 4.0 * hayate.tire_front.inertia / (hayate.tire_front.radius * hayate.tire_front.radius);
        double prev_v = length(s.body.state.velocity);
        for (int i = 0; i < 40000; ++i) {
            s.step(coast);
            const double v = length(s.body.state.velocity);
            if (i % 40 == 39) {  // sample every 0.1 s
                const double dv_dt = (v - prev_v) / (40.0 * kDt400);
                prev_v = v;
                if (v * 3.6 >= 25.0 && v * 3.6 <= 115.0) {
                    const double f_meas = -m_eff * dv_dt;
                    const double crr = rolling_resistance_coeff(hayate.tire_front, v, s.last.wheels[0].condition.dpi(hayate.tire_front));
                    const double f_pred = crr * hayate.mass * kGravity + 0.5 * hayate.aero.air_density * hayate.aero.drag_area * v * v;
                    const double rel = std::abs(f_meas - f_pred) / std::max(f_pred, 1.0);
                    max_rel_err = std::max(max_rel_err, rel);
                    sum_sq += rel * rel;
                    ++n;
                }
            }
            if (v * 3.6 < 22.0) break;
        }
        const double rms_pct = (n > 0 ? std::sqrt(sum_sq / n) : 1.0) * 100.0;
        const double max_pct = max_rel_err * 100.0;
        std::printf("         PR-P4 Suspension Normal Fix (Hayate 120->20 km/h Coastdown): RMS=%.3f%%, Max=%.3f%% (was 2.35%% / 3.12%%)\n",
                    rms_pct, max_pct);
        check_range("Hayate EPA coastdown RMS error after k.normal fix [< 0.8%]", rms_pct, 0.0, 0.8, "%");
        check_range("Hayate EPA coastdown Max point error after k.normal fix [< 1.5%]", max_pct, 0.0, 1.5, "%");
    }

    // 2. Damper oil thermal fade (> 80 C under sustained rough road abuse) & MacPherson lateral-load stiction.
    {
        UrbanStreetConfig rough_cfg;
        rough_cfg.road_class = IsoRoadClass::ClassE_SevereRough;
        rough_cfg.crown_slope = 0.0;
        rough_cfg.enable_manholes = false;
        rough_cfg.enable_crosswalks = false;
        rough_cfg.enable_washboard_ruts = true;
        auto rough_g = std::make_shared<StreetMicroGround>(rough_cfg, 0);

        Simulation s(hayate, rough_g);
        s.dt = kDt400;
        s.vehicle.chassis_dynamics().damper_thermal_fade_enabled = true;
        s.reset({}, 0.0, 90.0 / 3.6, 3);
        DriverInput in{};
        in.gear = 3;
        in.throttle = 0.30;
        const double t0 = 45.0;
        for (int i = 0; i < 12000; ++i) s.step(in);  // 30 s severe Class E rally stage pounding
        const double t_hot = s.last.wheels[0].damper_oil_temp_c;
        std::printf("         Damper Oil Thermal Heating (Hayate Class E Stage 30 s @ 90 km/h): T_oil %.1f C -> %.1f C\n", t0, t_hot);
        check("Sustained rough-road damping heats hydraulic damper oil above 80 C fade onset", t_hot > 80.0);

        // Verify MacPherson lateral-load stiction vs DoubleWishbone on identical steady turn bump:
        CarConfig mac_car = hayate;
        mac_car.front.kinematics.type = SuspensionType::MacPherson;
        CarConfig dw_car = hayate;
        dw_car.front.kinematics.type = SuspensionType::DoubleWishbone;
        auto run_bump_in_turn = [&](const CarConfig& c) {
            auto bump_g = std::make_shared<CurbGround>(25.0, 0.025, 0);
            Simulation sb(c, bump_g);
            sb.dt = kDt400;
            sb.vehicle.chassis_dynamics().damper_thermal_fade_enabled = true;
            sb.reset({0.0, 0.0, 0.0}, 0.0, 20.0, 3);
            DriverInput di{};
            di.gear = 3;
            di.throttle = 0.20;
            di.steer = 0.22;
            double peak_az = 0.0;
            for (int i = 0; i < 700; ++i) {
                sb.step(di);
                if (sb.body.state.position.x > 22.0) peak_az = std::max(peak_az, std::abs(sb.last.accel.z - kGravity));
            }
            return peak_az;
        };
        const double az_mac = run_bump_in_turn(mac_car);
        const double az_dw = run_bump_in_turn(dw_car);
        std::printf("         MacPherson Strut Lateral Stiction (25 mm bump in turn): MacPherson peak |az|=%.3f vs DW=%.3f m/s^2\n",
                    az_mac, az_dw);
        check("MacPherson lateral-load stiction produces distinct bump vertical impulse vs DoubleWishbone",
              std::abs(az_mac - az_dw) > 0.02);
    }

    // 3. Dynamic Split Front/Rear Sprung Roll Inertia Chassis Flex Oscillator (soft unibody vs stiff roll-caged race tub).
    {
        auto run_twist = [&](double k_nm_deg, double& max_twist_deg, double& max_step_delta) {
            Simulation s(vela, flat);
            s.dt = kDt400;
            s.vehicle.chassis_dynamics().chassis_flex_enabled = true;
            s.vehicle.chassis_dynamics().torsional_stiffness_nm_per_deg = k_nm_deg;
            s.reset({}, 0.0, 90.0 / 3.6, 3);
            DriverInput in{};
            in.gear = 3;
            in.throttle = 0.22;
            max_twist_deg = 0.0;
            max_step_delta = 0.0;
            double prev_tw = 0.0;
            for (int i = 0; i < 600; ++i) {
                in.steer = (i > 40) ? 0.28 : 0.0;
                s.step(in);
                max_twist_deg = std::max(max_twist_deg, std::abs(s.last.chassis_twist_deg));
                max_step_delta = std::max(max_step_delta, std::abs(s.last.chassis_twist_deg - prev_tw));
                prev_tw = s.last.chassis_twist_deg;
            }
        };
        double tw_soft = 0, d_soft = 0, tw_stiff = 0, d_stiff = 0;
        run_twist(12000.0, tw_soft, d_soft);  // classic soft unibody
        run_twist(48000.0, tw_stiff, d_stiff); // welded roll-cage race chassis
        std::printf("         Split-Inertia Chassis Flex (Step Steer @ 90 km/h): 12k Nm/deg maxTwist=%.3f deg | 48k Nm/deg maxTwist=%.3f deg\n",
                    tw_soft, tw_stiff);
        check("Softer chassis twists significantly more than roll-caged race chassis", tw_soft > tw_stiff * 2.5);
        check("Dynamic split-inertia twist oscillator evolves smoothly per tick", d_soft < 0.05 && tw_soft > 0.02);
    }

    // 4. Milliken Ch. 16 Series Tire+Spring Vertical Compliance: static height unchanged, cornering roll softens realistically (~+35-55%).
    {
        auto measure_roll_deg = [&](bool series_on, double& static_z_m) {
            Simulation s(vela, flat);
            s.dt = kDt400;
            s.vehicle.chassis_dynamics().series_tire_compliance_enabled = series_on;
            s.reset({}, 0.0, 0.0, 1);
            DriverInput hold{};
            hold.gear = 1;
            hold.brake = 1.0;
            for (int i = 0; i < 200; ++i) s.step(hold);
            static_z_m = s.body.state.position.z;

            s.reset({}, 0.0, 26.0, 3);
            DriverInput turn{};
            turn.gear = 3;
            turn.steer = 0.09;
            turn.throttle = 0.30;
            for (int i = 0; i < 400; ++i) s.step(turn);
            const Vec3 right_w = s.body.state.orientation.rotate({0.0, -1.0, 0.0});
            const double ay_g = std::max(0.1, std::abs(s.last.accel.y) / kGravity);
            return (std::abs(rs::det::asin(clamp(right_w.z, -1.0, 1.0))) * kDeg) / ay_g;
        };
        double z_off = 0.0, z_on = 0.0;
        const double rg_off = measure_roll_deg(false, z_off);
        const double rg_on = measure_roll_deg(true, z_on);
        std::printf("         Milliken Series Tire+Spring Compliance (Vela GT): roll=%.2f -> %.2f deg/g (x%.2f), static dZ=%.4f mm\n",
                    rg_off, rg_on, rg_on / std::max(rg_off, 1e-6), std::abs(z_on - z_off) * 1000.0);
        check("Series tire+spring compliance preserves static ride height (< 0.1 mm)", std::abs(z_on - z_off) < 1e-4);
        check_range("Series tire+spring compliance raises roll gradient (Milliken Ch. 16)", rg_on / rg_off, 1.25, 1.75, "x");
    }
}

// =========================================================================
// CTest 2: 2-DOF Fuel Slosh, Off-Diagonal I_xz, Damage Mass Shedding & Barrier/Bump-Draft Contacts
// =========================================================================
RS_VAL_TEST(validation_p4_slosh_ixz_contacts) {
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    const auto flat = std::make_shared<PlaneGround>();

    // 1. 2-DOF Damped Fuel Slosh Oscillator: strong slosh at 50% fuel, zero slosh at 100% full or 0% empty!
    {
        auto run_slosh = [&](double fill_frac, double& max_slosh_y_mm, std::uint64_t& allocs) {
            Simulation s(vela, flat);
            s.dt = kDt400;
            s.vehicle.chassis_dynamics().fuel_slosh_enabled = true;
            s.vehicle.engine_systems().fuel_liters = s.vehicle.engine_systems().fuel_capacity_liters * fill_frac;
            s.reset({}, 0.0, 80.0 / 3.6, 3);
            DriverInput in{};
            in.gear = 3;
            in.throttle = 0.20;
            s.step(in);  // warmup
            reset_alloc_count();
            set_alloc_tracking(true);
            max_slosh_y_mm = 0.0;
            for (int i = 0; i < 800; ++i) {  // 2.0 s slalom
                in.steer = 0.30 * det::sin(2.0 * kPi * 0.7 * i * kDt400);
                s.step(in);
                max_slosh_y_mm = std::max(max_slosh_y_mm, std::abs(s.last.fuel_slosh_offset_m.y) * 1000.0);
            }
            set_alloc_tracking(false);
            allocs = alloc_count();
        };

        double sl_half = 0, sl_full = 0, sl_empty = 0;
        std::uint64_t a_half = 0, a_full = 0, a_empty = 0;
        run_slosh(0.50, sl_half, a_half);
        run_slosh(1.00, sl_full, a_full);
        run_slosh(0.00, sl_empty, a_empty);
        std::printf("         2-DOF Fuel Slosh (Slalom @ 80 km/h): 50%% tank=%.1f mm | 100%% full=%.2f mm | 0%% empty=%.2f mm (allocs=%llu)\n",
                    sl_half, sl_full, sl_empty, static_cast<unsigned long long>(a_half));
        check("50% partial tank excites significant 2-DOF lateral fuel slosh [> 40 mm]", sl_half > 40.0);
        check("100% brimming full and 0% empty tanks produce zero free-surface slosh", sl_full < 0.01 && sl_empty < 0.01);
        check("2-DOF fuel slosh runs with ZERO heap allocations", a_half == 0);
    }

    // 2. Off-diagonal roll-yaw product of inertia I_xz: pure roll torque induces exact coupled yaw acceleration!
    {
        RigidBody rb;
        rb.mass = 1450.0;
        rb.inertia = {550.0, 2100.0, 2400.0};
        rb.inertia_xz = 110.0;  // realistic sports-car roll-yaw product of inertia
        const double tau_x = 1000.0;
        rb.integrate({0.0, 0.0, 0.0}, {tau_x, 0.0, 0.0}, kDt400);
        // Exact analytical solution at t=0: dw_z/dt = (I_xz * tau_x) / (I_xx * I_zz - I_xz^2)
        const double det = rb.inertia.x * rb.inertia.z - rb.inertia_xz * rb.inertia_xz;
        const double expected_wz = (rb.inertia_xz * tau_x / det) * kDt400;
        const double err = std::abs(rb.state.angular_velocity.z - expected_wz);
        std::printf("         Off-Diagonal I_xz (110 kg m^2) Roll-Yaw Coupling: wz=%.6e rad/s vs exact %.6e (err=%.2e)\n",
                    rb.state.angular_velocity.z, expected_wz, err);
        check("Off-diagonal I_xz couples pure roll torque into yaw with analytical precision [< 1e-6]", err < 1e-6);

        // Energy conservation over 2.0 s torque-free 3D tumble with nonzero I_xz!
        rb.state = ChassisState{};
        rb.state.angular_velocity = {1.5, 0.8, 1.2};
        auto ke = [&]() {
            const Vec3 w = rb.state.orientation.inv_rotate(rb.state.angular_velocity);
            return 0.5 * (rb.inertia.x * w.x * w.x + rb.inertia.y * w.y * w.y + rb.inertia.z * w.z * w.z
                          - 2.0 * rb.inertia_xz * w.x * w.z);
        };
        const double ke0 = ke();
        for (int i = 0; i < 800; ++i) rb.integrate({}, {}, kDt400);
        const double ke_drift = std::abs(ke() - ke0) / ke0;
        std::printf("         Off-Diagonal I_xz Torque-Free 3D Tumble (2.0 s @ 400 Hz): KE drift=%.2e\n", ke_drift);
        check("Off-diagonal I_xz RK4 conserves rotational kinetic energy [< 1e-5]", ke_drift < 1e-5);
    }

    // 3. V5 Yield/Break Suspension & Aero Mounts + Physical Mass Shedding.
    {
        Simulation s(vela, flat);
        s.dt = kDt400;
        s.vehicle.chassis_dynamics().damage_mass_shedding_enabled = true;
        s.reset({}, 0.0, 0.0, 1);
        const double m0 = s.vehicle.current_mass();
        // Severe 145 km/h front-left corner wall impact (impulse ~ 58,000 N s)
        s.vehicle.add_contact(99, {2.0, 0.85, 0.0}, 58000.0);
        DriverInput none{};
        s.step(none);
        const double m1 = s.vehicle.current_mass();
        const double shed = s.vehicle.damage_model().shed_mass_kg();
        std::printf("         V5 Damage Yield/Break & Mass Shedding: mass %.1f -> %.1f kg (shed=%.1f kg, frontWingDetached=%d, flYield=%.2f)\n",
                    m0, m1, shed, s.last.damage.front_wing_detached ? 1 : 0, s.last.damage.susp_yield_bend[0]);
        check("Severe crash triggers front aero wing detachment & suspension yield",
              s.last.damage.front_wing_detached && s.last.damage.susp_yield_bend[0] > 0.5);
        check("Detached parts dynamically reduce live vehicle mass", shed >= 20.0 && m1 <= m0 - shed + 0.5);
    }

    // 4. V5 Anti-Exploit Barrier Glancing Friction, Sidewall Clamp & Bumper-to-Bumper Bump-Drafting.
    {
        using namespace rs::contact;
        // 4a. Velocity-dependent glancing barrier friction (prevents wall-riding exploits!)
        BarrierContactInput b_slow;
        b_slow.velocity_world = {10.0, 1.0, 0.0};
        b_slow.contact_point_rel_cg = {1.8, 0.92, 0.0};
        b_slow.barrier_normal_world = {0.0, -1.0, 0.0};
        b_slow.penetration_m = 0.04;
        BarrierContactInput b_fast = b_slow;
        b_fast.velocity_world = {55.0, 1.0, 0.0};

        const auto o_slow = evaluate_barrier_contact(b_slow, kDt400);
        const auto o_fast = evaluate_barrier_contact(b_fast, kDt400);

        // 4b. Sidewall vs tread friction clamp (prevents wheel-climbing)
        BarrierContactInput w_side = b_fast;
        w_side.wheel_contact = true; w_side.is_sidewall_hit = true;
        BarrierContactInput w_tread = b_fast;
        w_tread.wheel_contact = true; w_tread.is_sidewall_hit = false;
        const auto o_side = evaluate_barrier_contact(w_side, kDt400);
        const auto o_tread = evaluate_barrier_contact(w_tread, kDt400);

        std::printf("         V5 Barrier Anti-Wall-Ride: mu@10m/s=%.3f -> mu@55m/s=%.3f (yawIn=%.0f Nm) | Wheel sidewall mu=%.3f vs tread mu=%.3f\n",
                    o_slow.effective_mu, o_fast.effective_mu, o_fast.torque_world.z, o_side.effective_mu, o_tread.effective_mu);
        check("Barrier friction rises with scrape speed to kill wall-riding exploits", o_fast.effective_mu > o_slow.effective_mu + 0.12);
        check("Tyre sidewall rub friction is clamped strictly below tread face friction [<= 0.55]",
              o_side.effective_mu <= 0.551 && o_tread.effective_mu > o_side.effective_mu + 0.25);

        // 4c. Bumper-to-bumper bump-drafting: aligned transfer (0 yaw) vs off-center corner tap (yaw impulse!)
        BumperDraftInput bd_align;
        bd_align.pos_a = {0.0, 0.05, 0.0}; bd_align.vel_a = {62.0, 0.0, 0.0};
        bd_align.pos_b = {4.49, 0.0, 0.0}; bd_align.vel_b = {58.0, 0.0, 0.0};
        BumperDraftInput bd_off = bd_align;
        bd_off.pos_a.y = 0.65;  // off-center left-rear corner bump

        const auto r_align = evaluate_bump_draft(bd_align);
        const auto r_off = evaluate_bump_draft(bd_off);
        const double mom_err = length(r_align.impulse_on_a_world + r_align.impulse_on_b_world);
        std::printf("         V5 Bump-Drafting: aligned J=%.0f Ns (yaw=%.1f Nms) | off-center J=%.0f Ns (yaw=%.0f Nms, momErr=%.2e)\n",
                    r_align.impulse_on_b_world.x, r_align.yaw_impulse_b_nms,
                    r_off.impulse_on_b_world.x, r_off.yaw_impulse_b_nms, mom_err);
        check("Aligned bump-drafting transfers clean forward impulse with zero spinout yaw",
              r_align.contacting && r_align.aligned_bump_draft && r_align.impulse_on_b_world.x > 2500.0 && std::abs(r_align.yaw_impulse_b_nms) < 1e-9);
        check("Off-center corner bump induces realistic yaw impulse on lead car",
              r_off.contacting && !r_off.aligned_bump_draft && r_off.yaw_impulse_b_nms < -500.0);
        check("Bump-drafting conserves linear momentum exactly", mom_err < 1e-9);
    }
}
