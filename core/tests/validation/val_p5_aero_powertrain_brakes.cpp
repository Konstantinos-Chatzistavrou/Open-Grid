// Apache-2.0 — PR-P5 Validation Suite:
//   1. Unified 4D Aerodynamic Map (front_rh, rear_rh, yaw, steer) calibrated to DrivAerStar/WindsorML +
//      V5 Track Surface Evolution (rubber-water inversion +0.08 -> -0.18 at 10..50 um & 15-20 C solar/shadow delta)
//   2. Powertrain, Differentials & EV/Hybrid Fidelity:
//      - MVEM intake manifold plenum ODE (45 ms single-TB vs 12 ms ITB)
//      - Longitudinal crank inertial roll reaction torque (RWD/AWD vs FWD)
//      - Torsen ATB (TBR on split-mu + open when lifted) & Viscous LSD
//      - 1-DOF Turbocharger Rotor Speed ODE + 48V/MGU-H eBoost anti-lag
//      - EV/Hybrid battery I*R_int voltage sag, inverter thermal derating (> 95 C), instant ABS regen cut
//   3. 3-Node Brake Thermals (93.4%/6.6% rotor/pad -> fluid), smooth double-exponential pad mu(T),
//      and curb/hub lateral impact pad knock-back dead-travel & hydraulic pump-up recovery.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <iomanip>
#include <memory>
#include <nlohmann/json.hpp>
#include "rs/config.hpp"
#include "rs/det_math.hpp"
#include "rs/sim.hpp"
#include "rs/street_surface.hpp"
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDt400 = 1.0 / 400.0;

struct SplitMuGround final : Ground {
    double mu_left = 1.05;
    double mu_right = 0.28;
    WheelContact raycast(const WheelRay& ray) const override {
        WheelContact c{};
        if (ray.direction.z >= -1e-6) return c;
        const double t = -ray.origin.z / ray.direction.z;
        if (t < 0.0 || t > ray.length) return c;
        c.hit = true;
        c.distance = t;
        c.point = ray.origin + ray.direction * t;
        c.normal = {0.0, 0.0, 1.0};
        c.surface_mu_mult = (c.point.y >= 0.0) ? mu_left : mu_right;
        return c;
    }
};

struct LiftedRRGround final : Ground {
    WheelContact raycast(const WheelRay& ray) const override {
        WheelContact c{};
        if (ray.direction.z >= -1e-6) return c;
        // Deep drop pit under right-rear wheel (y < -0.25, x < 0.0) so RR hangs unloaded (Fz = 0)
        const double ground_z = (ray.origin.y < -0.25 && ray.origin.x < 0.0) ? -1.5 : 0.0;
        const double t = (ground_z - ray.origin.z) / ray.direction.z;
        if (t < 0.0 || t > ray.length) return c;
        c.hit = true;
        c.distance = t;
        c.point = ray.origin + ray.direction * t;
        c.normal = {0.0, 0.0, 1.0};
        return c;
    }
};

struct LowMuGround final : Ground {
    double mu_mult = 0.22;
    WheelContact raycast(const WheelRay& ray) const override {
        WheelContact c{};
        if (ray.direction.z >= -1e-6) return c;
        const double t = -ray.origin.z / ray.direction.z;
        if (t < 0.0 || t > ray.length) return c;
        c.hit = true;
        c.distance = t;
        c.point = ray.origin + ray.direction * t;
        c.normal = {0.0, 0.0, 1.0};
        c.surface_mu_mult = mu_mult;
        return c;
    }
};

static CarConfig load_vela() {
    return load_car_config(data_path("cars/vela_gt.json"));
}

static CarConfig load_fwd_car() {
    auto cfg = load_car_config(data_path("cars/vela_gt.json"));
    cfg.drivetrain.layout = "fwd";
    return cfg;
}

// ============================================================================
// Test 1: 4D Aero Map (DrivAerStar/WindsorML) & V5 Track Surface Evolution
// ============================================================================
RS_VAL_TEST(validation_p5_aero4d_and_track_evo) {
    // 1A. Direct table query verification of AeroMap4D::make_drivaer_gt
    const AeroMap4D map = AeroMap4D::make_drivaer_gt(0.68, 0.42, 0.42, 0.11, 0.125);
    check("AeroMap4D::make_drivaer_gt is valid", map.valid());

    double clf0 = 0, clr0 = 0, cd0 = 0, cy0 = 0, cn0 = 0;
    map.sample(0.11, 0.125, 0.0, 0.0, clf0, clr0, cd0, cy0, cn0);

    double clf_low = 0, clr_low = 0, cd_low = 0, cy_low = 0, cn_low = 0;
    map.sample(0.06, 0.08, 0.0, 0.0, clf_low, clr_low, cd_low, cy_low, cn_low);

    double clf_yaw = 0, clr_yaw = 0, cd_yaw = 0, cy_yaw = 0, cn_yaw = 0;
    map.sample(0.11, 0.125, 0.22, 0.0, clf_yaw, clr_yaw, cd_yaw, cy_yaw, cn_yaw);

    double clf_nyaw = 0, clr_nyaw = 0, cd_nyaw = 0, cy_nyaw = 0, cn_nyaw = 0;
    map.sample(0.11, 0.125, -0.22, 0.0, clf_nyaw, clr_nyaw, cd_nyaw, cy_nyaw, cn_nyaw);

    double clf_str = 0, clr_str = 0, cd_str = 0, cy_str = 0, cn_str = 0;
    map.sample(0.11, 0.125, 0.0, 0.35, clf_str, clr_str, cd_str, cy_str, cn_str);

    // Ground-effect downforce gain at lower ride height
    check_range("4D aero ground-effect total ClA gain", (clf_low + clr_low) - (clf0 + clr0), 0.04, 0.40, "m^2");
    // DrivAerStar yaw polar: drag rises with yaw, rear downforce sheds with yaw, Cy/Cn are odd in yaw
    check_range("4D aero yaw drag rise (+12.6 deg yaw)", cd_yaw - cd0, 0.04, 0.35, "m^2");
    check_range("4D aero rear DF loss in yaw", clr0 - clr_yaw, 0.01, 0.25, "m^2");
    check("4D aero side force Cy is odd in yaw sign",
          std::abs(cy_yaw) > 0.15 && std::abs(cy_yaw + cy_nyaw) < 1e-12);
    check("4D aero yaw moment Cn is odd in yaw sign",
          std::abs(cn_yaw) > 0.05 && std::abs(cn_yaw + cn_nyaw) < 1e-12);
    check_range("4D aero front steer exposed-tyre drag rise", cd_str - cd0, 0.005, 0.12, "m^2");

    // 1B. Full 400 Hz vehicle simulation with AeroMap4D active + zero-allocation check
    CarConfig cfg = load_vela();
    cfg.aero.map_4d = AeroMap4D::make_drivaer_gt(cfg.aero.drag_area, cfg.aero.lift_area,
                                                 cfg.aero.front_balance, 0.11, 0.125);
    const auto flat = std::make_shared<PlaneGround>();
    Simulation sim(cfg, flat);
    sim.dt = kDt400;
    sim.reset({}, 0.0, 50.0, 5); // 4th gear
    DriverInput in{};
    in.throttle = 0.55;
    in.steer = 0.15;

    {
        ScopedNoAllocGuard no_alloc;
        for (int i = 0; i < 400; ++i) {
            sim.step(in);
        }
        check("4D aero 400 Hz tick zero heap allocations", no_alloc.count() == 0);
    }
    const double total_df = sim.last.aero_downforce_front_n + sim.last.aero_downforce_rear_n;
    check_range("4D aero active vehicle speed finite", sim.last.speed, 25.0, 75.0, "m/s");
    check_range("4D aero active vehicle downforce > 0", total_df, 50.0, 5000.0, "N");

    // 1C. V5 StreetSurfaceEvolution: rubber-water inversion (+0.08 dry -> -0.18 wet across 10..50 um)
    // and urban solar vs building-shadow asphalt temperature delta (15-20 C)
    StreetSurfaceEvolution surf(400.0, 6.0, 0.02);
    surf.set_v5_rubber_inversion(true);
    for (int i = 0; i < 1200; ++i) {
        surf.deposit_wheel(20.0, 0.0, 8000.0, 40.0, 4000.0, 0.1);
    }
    const StreetSurfaceSample s_dry = surf.sample(20.0, 0.0, 26.0, 0.90);
    check_range("V5 dry rubbered line grip bonus", s_dry.effective_mu_mult - 1.0, 0.05, 0.085, "dmu");

    // Rain to build up >= 0.05 mm (50 um) wet film
    for (int i = 0; i < 15; ++i) {
        surf.step_weather(25.0, 20.0, 2.0);
    }
    const StreetSurfaceSample s_wet = surf.sample(20.0, 0.0, 26.0, 0.90);
    check_range("V5 wet rubbered line water depth >= 50 um", s_wet.water_mm, 0.05, 5.0, "mm");
    check_range("V5 wet rubbered line inverted grip drop", 1.0 - s_wet.effective_mu_mult, 0.12, 0.22, "dmu");
    check("V5 wet off-line cleaner asphalt grippier than wet rubber groove",
          surf.sample(20.0, 3.5, 26.0, 0.90).effective_mu_mult > s_wet.effective_mu_mult + 0.08);

    // Dry solar vs urban canyon shadow asphalt temperature check
    StreetSurfaceEvolution dry_city(400.0, 6.0, 0.02);
    const double t_sun = dry_city.solar_track_temp_c(20.0, 0.0, 26.0, 0.95);
    const double t_shadow = dry_city.solar_track_temp_c(65.0, 0.0, 26.0, 0.95);
    check_range("Urban solar sunlit vs canyon shadow delta", t_sun - t_shadow, 14.0, 20.0, "C");

    // Export JSON summary
    nlohmann::json j;
    j["aero_4d"] = {{"cd0", cd0}, {"cd_yaw", cd_yaw}, {"clr0", clr0}, {"clr_yaw", clr_yaw},
                    {"cy_yaw", cy_yaw}, {"cn_yaw", cn_yaw}, {"cd_steer", cd_str}};
    j["track_evo"] = {{"dry_mu_mult", s_dry.effective_mu_mult}, {"wet_mu_mult", s_wet.effective_mu_mult},
                      {"t_sun_c", t_sun}, {"t_shadow_c", t_shadow}};
    std::ofstream ofs(out_path("pr_p5_aero4d_track_evo.json"));
    ofs << std::setw(2) << j << "\n";
}

// ============================================================================
// Test 2: Powertrain (MVEM, Crank Roll, Turbo ODE+eBoost), Torsen/Viscous & EV
// ============================================================================
RS_VAL_TEST(validation_p5_powertrain_diffs_ev) {
    const auto flat = std::make_shared<PlaneGround>();

    // 2A. MVEM Intake Manifold Plenum ODE: Single-TB (45 ms) vs ITB (12 ms) throttle step response
    auto run_mvem = [&](double tau_s) {
        CarConfig cfg = load_vela();
        Simulation sim(cfg, flat);
        sim.dt = kDt400;
        sim.vehicle.engine_systems().mvem_plenum_enabled = true;
        sim.vehicle.engine_systems().plenum_tau_s = tau_s;
        sim.reset({}, 0.0, 28.0, 4); // 3rd gear
        DriverInput in{};
        in.gear = 4;
        in.throttle = 0.0;
        for (int i = 0; i < 80; ++i) sim.step(in); // settle at closed-throttle vacuum
        const double p_vac = sim.vehicle.engine_systems().manifold_pressure_bar;
        in.throttle = 1.0;
        for (int i = 0; i < 8; ++i) sim.step(in);  // 20 ms after WOT snap
        const double p_at_20ms = sim.vehicle.engine_systems().manifold_pressure_bar;
        for (int i = 0; i < 120; ++i) sim.step(in);
        const double p_wot = sim.vehicle.engine_systems().manifold_pressure_bar;
        return std::array<double, 3>{p_vac, p_at_20ms, p_wot};
    };
    const auto mv_tb = run_mvem(0.045);
    const auto mv_itb = run_mvem(0.012);
    check_range("MVEM idle vacuum pressure", mv_tb[0], 0.25, 0.55, "bar");
    check_range("MVEM WOT steady plenum pressure", mv_tb[2], 0.90, 1.15, "bar");
    check("MVEM ITB (12 ms) fills manifold faster at 20 ms than single-TB (45 ms)",
          mv_itb[1] > mv_tb[1] + 0.12);

    // 2B. Longitudinal Crank Inertial Roll Reaction Torque (RWD rocks chassis on neutral rev; FWD = 0)
    auto measure_crank_roll = [&](const CarConfig& cfg) {
        Simulation sim(cfg, flat);
        sim.dt = kDt400;
        sim.vehicle.chassis_dynamics().crank_roll_reaction_enabled = true;
        sim.reset({}, 0.0, 0.0, 1); // gear 1 = neutral
        DriverInput in{};
        in.gear = 1;
        in.throttle = 0.0;
        for (int i = 0; i < 40; ++i) sim.step(in);
        in.throttle = 1.0;
        double peak_roll_vel = 0.0;
        for (int i = 0; i < 140; ++i) {
            sim.step(in);
            const Vec3 w_body = sim.body.state.orientation.inv_rotate(sim.body.state.angular_velocity);
            peak_roll_vel = std::max(peak_roll_vel, std::abs(w_body.x));
        }
        return peak_roll_vel;
    };
    const double rwd_roll = measure_crank_roll(load_vela());
    const double fwd_roll = measure_crank_roll(load_fwd_car());
    check_range("Crank inertial roll reaction on RWD neutral blip", rwd_roll, 0.010, 0.60, "rad/s");
    check("Transverse FWD has negligible crank roll reaction", fwd_roll < 0.005);

    // 2C. Torsen ATB & Viscous LSD: split-mu traction gain vs Open + Torsen goes open when 1 wheel lifted
    auto run_split_mu_accel = [](const std::string& diff_type, double tbr, double visc) {
        CarConfig cfg = load_vela();
        cfg.drivetrain.rear_diff.type = diff_type;
        cfg.drivetrain.rear_diff.preload = 0.0;
        cfg.drivetrain.rear_diff.torque_bias_ratio = tbr;
        cfg.drivetrain.rear_diff.viscous_coeff_nms_per_rads = visc;
        auto g = std::make_shared<SplitMuGround>();
        Simulation sim(cfg, g);
        sim.dt = kDt400;
        sim.vehicle.assists().tc = false;
        sim.vehicle.assists().esc = false;
        sim.reset({}, 0.0, 4.0, 2); // 1st gear
        DriverInput in{};
        in.gear = 2;
        in.throttle = 0.85;
        for (int i = 0; i < 400; ++i) { // 1.0 s straight-line split-mu launch (counter-steer to hold heading)
            in.steer = clamp(-0.8 * sim.last.yaw_rate, -0.35, 0.35);
            sim.step(in);
        }
        return sim.last.speed;
    };
    const double v_open = run_split_mu_accel("open", 3.0, 25.0);
    const double v_torsen = run_split_mu_accel("torsen", 3.5, 25.0);
    const double v_visc = run_split_mu_accel("viscous", 3.0, 25.0);
    std::printf("         Split-mu 1s accel: Open=%.2f m/s, Torsen=%.2f m/s, Viscous=%.2f m/s\n",
                v_open, v_torsen, v_visc);
    check("Torsen ATB accelerates faster than Open diff on split-mu", v_torsen > v_open + 0.5);
    check("Viscous LSD accelerates faster than Open diff on split-mu", v_visc > v_open + 0.5);

    // Torsen lifted-wheel zero-preload test: with RR in a pit (Fz=0), Torsen transmits ~0 torque to RL (goes open)
    {
        CarConfig cfg = load_vela();
        cfg.drivetrain.rear_diff.type = "torsen";
        cfg.drivetrain.rear_diff.preload = 0.0;
        cfg.drivetrain.rear_diff.torque_bias_ratio = 3.5;
        auto pit = std::make_shared<LiftedRRGround>();
        Simulation sim(cfg, pit);
        sim.dt = kDt400;
        sim.vehicle.assists().tc = false;
        sim.reset({}, 0.0, 0.0, 2); // 1st gear
        DriverInput in{};
        in.gear = 2;
        in.throttle = 0.70;
        for (int i = 0; i < 240; ++i) sim.step(in);
        check("Torsen ATB spins lifted RR wheel freely (goes open with zero preload)",
              sim.last.wheels[RR].angular_velocity > sim.last.wheels[RL].angular_velocity + 15.0 && sim.last.speed < 2.5);
    }

    // 2D. 1-DOF Turbocharger Rotor Speed ODE + 48V/MGU-H eBoost Anti-Lag
    auto run_turbo_spool = [&](double eboost_kw) {
        CarConfig cfg = load_vela();
        Simulation sim(cfg, flat);
        sim.dt = kDt400;
        auto& es = sim.vehicle.engine_systems();
        es.turbo_stage = 2; // Sport 1.15 bar
        es.turbo_ode_enabled = true;
        es.turbo_eboost_kw = eboost_kw;
        sim.reset({}, 0.0, 22.0, 3); // 2nd gear
        DriverInput in{};
        in.gear = 3;
        in.throttle = 1.0;
        double t_to_0p8_bar = 99.0;
        double max_omega = 0.0;
        for (int i = 0; i < 800; ++i) {
            sim.step(in);
            max_omega = std::max(max_omega, sim.vehicle.engine_systems().turbo_rotor_omega_rads);
            if (t_to_0p8_bar > 50.0 && sim.vehicle.engine_systems().boost_bar >= 0.80) {
                t_to_0p8_bar = i * kDt400;
            }
        }
        return std::pair<double, double>{t_to_0p8_bar, max_omega};
    };
    const auto [t_lag, w_lag] = run_turbo_spool(0.0);
    const auto [t_eboost, w_eboost] = run_turbo_spool(12.0);
    std::printf("         Turbo 1-DOF spool to 0.80 bar: no-eBoost=%.3fs (w_max=%.0f rad/s), 12kW eBoost=%.3fs\n",
                t_lag, w_lag, t_eboost);
    check_range("Turbo 1-DOF shaft spools to realistic rotor omega", w_lag, 8000.0, 20000.0, "rad/s");
    check_range("Turbo 1-DOF spool time (no eBoost)", t_lag, 0.10, 2.0, "s");
    check("Turbo 12 kW eBoost cuts spool time to 0.80 bar significantly", t_eboost < t_lag * 0.75);

    // 2E. EV/Hybrid Battery I*R_int Voltage Sag, Inverter Thermal Derating (> 95 C), Instant ABS Regen Cut
    {
        CarConfig cfg = load_vela();
        cfg.drivetrain.hybrid.enabled = true;
        cfg.drivetrain.hybrid.max_deploy_kw = 220.0;
        cfg.drivetrain.hybrid.max_regen_kw = 160.0;
        cfg.drivetrain.hybrid.battery_capacity_mj = 12.0;
        Simulation sim(cfg, flat);
        sim.dt = kDt400;
        sim.vehicle.engine_systems().hybrid_inverter_temp_c = 88.0; // start warm to verify > 95 C derate quickly
        sim.reset({}, 0.0, 35.0, 4); // 3rd gear
        DriverInput in{};
        in.gear = 4;
        in.throttle = 1.0;
        double max_sag_v = 0.0;
        double min_derate = 1.0;
        double max_inv_c = 0.0;
        for (int i = 0; i < 1200; ++i) { // 3.0 s full deploy
            sim.step(in);
            const auto& es = sim.vehicle.engine_systems();
            max_sag_v = std::max(max_sag_v, es.hybrid_voltage_sag_v);
            min_derate = std::min(min_derate, es.hybrid_inverter_derate);
            max_inv_c = std::max(max_inv_c, es.hybrid_inverter_temp_c);
        }
        check_range("EV/Hybrid HV pack ohmic voltage sag under 220 kW load", max_sag_v, 8.0, 120.0, "V");
        check_range("EV/Hybrid inverter heats past 95 C under sustained load", max_inv_c, 95.0, 155.0, "C");
        check_range("EV/Hybrid inverter thermal derate active (< 0.96)", min_derate, 0.40, 0.96, "scale");

        // Now slam brakes on slippery ice to trigger ABS and confirm instant MGU-K regen cut!
        auto ice = std::make_shared<LowMuGround>();
        Simulation ice_sim(cfg, ice);
        ice_sim.dt = kDt400;
        ice_sim.vehicle.assists().abs = true;
        ice_sim.reset({}, 0.0, 35.0, 4);
        DriverInput bin{};
        bin.gear = 4;
        bin.throttle = 0.0;
        bin.brake = 1.0;
        bool saw_abs_regen_cut = false;
        double regen_when_cut = 0.0;
        for (int i = 0; i < 240; ++i) {
            ice_sim.step(bin);
            const auto& es = ice_sim.vehicle.engine_systems();
            if (es.hybrid_abs_regen_cut) {
                saw_abs_regen_cut = true;
                regen_when_cut = std::max(regen_when_cut, es.hybrid_regen_kw);
            }
        }
        check("EV/Hybrid ABS instantly cuts MGU-K regen to 0 kW", saw_abs_regen_cut && regen_when_cut < 1e-6);
    }
}

// ============================================================================
// Test 3: 3-Node Brake Thermals, Smooth Double-Exp Pad Mu & Curb Pad Knock-Back
// ============================================================================
RS_VAL_TEST(validation_p5_brakes_3node_knockback) {
    // 3A. Smooth double-exponential pad mu(T) shape check (cold -> working plateau -> fade)
    const double mu_cold = brake_pad_mu_double_exp(30.0, BrakeDiscType::CastIron);
    const double mu_work = brake_pad_mu_double_exp(420.0, BrakeDiscType::CastIron);
    const double mu_fade = brake_pad_mu_double_exp(900.0, BrakeDiscType::CastIron);
    check_range("Double-exp CastIron cold pad mu (30 C)", mu_cold, 0.85, 0.96, "mu");
    check_range("Double-exp CastIron working plateau mu (420 C)", mu_work, 0.96, 1.02, "mu");
    check_range("Double-exp CastIron faded pad mu (900 C)", mu_fade, 0.45, 0.85, "mu");
    check("Double-exp pad mu peaks in working window (cold < work > fade)",
          mu_work > mu_cold && mu_work > mu_fade + 0.12);

    // 3B. 3-node thermal network (93.4% rotor / 6.6% pad -> fluid) under repeated heavy braking + zero-alloc
    const auto flat = std::make_shared<PlaneGround>();
    CarConfig cfg = load_vela();
    Simulation sim(cfg, flat);
    sim.dt = kDt400;
    sim.vehicle.chassis_dynamics().brake_3node_enabled = true;
    sim.vehicle.assists().abs = true; // threshold ABS braking keeps wheels rotating so kinetic energy dumps into discs/pads!
    sim.reset({}, 0.0, 65.0, 6); // 5th gear
    DriverInput idle{};
    idle.gear = 6;
    idle.clutch = 1.0;
    sim.step(idle);
    const double t_disc_start = sim.last.wheels[FL].brake_temp_c;
    const double t_pad_start = sim.last.wheels[FL].brake_pad_temp_c;
    DriverInput in{};
    in.gear = 6;
    in.clutch = 1.0;
    in.brake = 0.90;
    double peak_rotor_c = 0.0;
    double peak_pad_c = 0.0;
    {
        ScopedNoAllocGuard no_alloc;
        for (int i = 0; i < 800; ++i) { // 2.0 s hard stop from 234 km/h
            sim.step(in);
            peak_rotor_c = std::max(peak_rotor_c, sim.last.wheels[FL].brake_temp_c);
            peak_pad_c = std::max(peak_pad_c, sim.last.wheels[FL].brake_pad_temp_c);
        }
        check("3-node brakes 400 Hz tick zero heap allocations", no_alloc.count() == 0);
    }
    check_range("3-node rotor front temp rise (65 m/s stop)", peak_rotor_c - t_disc_start, 80.0, 600.0, "dC");
    check_range("3-node pad front temp rise (6.6% partition + conduction)", peak_pad_c - t_pad_start, 40.0, 450.0, "dC");
    check("3-node rotor hotter than pad during acute braking pulse", peak_rotor_c > peak_pad_c);

    // 3C. Curb Pad Knock-Back: strike sharp apex kerb with 16-pt footprint -> piston retracted -> pumps back out
    CarConfig kcfg = load_vela();
    auto kerb = std::make_shared<LateralCurbGround>(0.72, 0.085); // 85 mm apex kerb clipping left tires (+Y)
    Simulation ksim(kcfg, kerb);
    ksim.dt = kDt400;
    ksim.use_footprint_16 = true;
    ksim.vehicle.chassis_dynamics().brake_3node_enabled = true;
    ksim.reset({}, 0.0, 32.0, 4);
    DriverInput kin{};
    kin.gear = 4;
    kin.throttle = 0.35;
    kin.steer = 0.14; // turn left onto raised lateral apex kerb with lateral hub load
    double peak_kb_mm = 0.0;
    for (int i = 0; i < 320; ++i) { // 0.8 s riding apex kerb
        ksim.step(kin);
        peak_kb_mm = std::max(peak_kb_mm,
                              std::max(ksim.last.wheels[FL].pad_knockback_mm, ksim.last.wheels[RL].pad_knockback_mm));
    }
    check_range("Curb strike induces measurable brake pad knock-back", peak_kb_mm, 0.12, 0.60, "mm");

    // Now press brake firmly and verify hydraulic fluid pumps the piston back out cleanly to ~0 mm
    kin.throttle = 0.0;
    kin.steer = 0.0;
    kin.brake = 0.90;
    for (int i = 0; i < 60; ++i) { // 150 ms firm pedal press
        ksim.step(kin);
    }
    const double rem_kb_mm = std::max(ksim.last.wheels[FL].pad_knockback_mm, ksim.last.wheels[RL].pad_knockback_mm);
    check("Firm brake press pumps pad knock-back back out cleanly", rem_kb_mm < 0.02);
}

}  // namespace
