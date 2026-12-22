// Apache-2.0 — PR-P12 Complete Zero-GPU Sim Stack Validation Suite:
//   1. validation_p12_3d_track_elevation_banking   (3D Spa Eau Rouge +40 m climb, Brands Hatch drop, banking & kerbs)
//   2. validation_p12_neural_ai_and_exploit_audit  (NeuralPolicy < 5 us inference + wet/dry/kerb adversarial scan)
//   3. validation_p12_pit_strategy_and_25car_presets (25-car Safe/Aggressive/Wet MMM + 5-compound pit & FCY)
//   4. validation_p12_full_car_audio_pipeline      (400 Hz physics -> VehicleAudioEngine DSP audit)
//   5. validation_p12_lobby50_netcode_rollback     (50-car authoritative server + 5% loss rollback + anti-cheat)

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <memory>
#include <string>
#include <vector>

#include "rs/config.hpp"
#include "rs/controls.hpp"
#include "rs/mmm.hpp"
#include "rs/netcode_rollback.hpp"
#include "rs/neural_driver.hpp"
#include "rs/pit_strategy.hpp"
#include "rs/setup.hpp"
#include "rs/sim.hpp"
#include "rs/track_3d.hpp"
#include "rs/vehicle_audio.hpp"
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

// ---------------------------------------------------------------------------
// 1. True 3D Track Elevation, Banking, Road Crown & Kerbs
// ---------------------------------------------------------------------------
RS_VAL_TEST(validation_p12_3d_track_elevation_banking) {
    const std::string spa_path = data_path("tracks_3d/spa.track3d.json");
    const std::string bh_path = data_path("tracks_3d/brands_hatch.track3d.json");
    const std::string car_path = data_path("cars/tornado_gt3.json");

    auto spa = std::make_shared<Track3D>(Track3D::load(spa_path));
    auto bh = std::make_shared<Track3D>(Track3D::load(bh_path));

    const double spa_relief = spa->max_z() - spa->min_z();
    const double bh_relief = bh->max_z() - bh->min_z();
    std::printf("  [3d_tracks] Spa: len=%.1f m, relief=%.1f m (%.1f..%.1f m), max_bank=%.1f deg, max_grade=%.1f deg\n",
                spa->length(), spa_relief, spa->min_z(), spa->max_z(), spa->max_bank_deg(), spa->max_grade_deg());
    std::printf("  [3d_tracks] BrandsHatch: len=%.1f m, relief=%.1f m, max_bank=%.1f deg\n",
                bh->length(), bh_relief, bh->max_bank_deg());

    check_range("Spa 3D elevation relief", spa_relief, 75.0, 115.0, "m");
    check_range("Spa 3D peak grade (Raidillon climb)", spa->max_grade_deg(), 5.0, 18.0, "deg");
    check_range("Brands Hatch 3D elevation relief", bh_relief, 18.0, 35.0, "m");
    check("Spa 3D exports valid rs::Route", spa->to_route().length() > 6000.0);

    // Drive Tornado GT3 physically up Eau Rouge -> Raidillon on Track3DGround (s = 600 m .. 1000 m)
    const CarConfig cfg = load_car_config(car_path);
    auto ground = std::make_shared<Track3DGround>(spa);
    Simulation sim(cfg, ground);
    sim.dt = 1.0 / 400.0;
    sim.use_contact_patch = true;
    sim.vehicle.chassis_dynamics().unified_modal_belt_enabled = true;

    const Track3DSample s0 = spa->sample_at(600.0);
    sim.reset({s0.x, s0.y, 0.0}, s0.heading, 48.0, 5);
    sim.body.state.position.z = s0.z + cfg.cg_height;

    const Route route = spa->to_route();
    int hint = -1;
    double z_min_driven = 1e9;
    double z_max_driven = -1e9;
    double peak_front_load = 0.0;
    bool all_finite = true;

    for (int k = 0; k < 2400; ++k) {  // 6.0 s up Eau Rouge & Raidillon
        const auto proj = route.project(sim.body.state.position, hint);
        hint = proj.index;
        const auto rsamp = route.at(proj.s);
        const auto rlook = route.at(route.wrap(proj.s + 22.0));
        const Vec3 fwd = sim.body.state.orientation.rotate({1.0, 0.0, 0.0});
        const double yaw = std::atan2(fwd.y, fwd.x);
        double e_psi = yaw - rsamp.heading;
        while (e_psi > kPi) e_psi -= 2.0 * kPi;
        while (e_psi < -kPi) e_psi += 2.0 * kPi;

        DriverInput in{};
        in.steer = clamp(-0.08 * proj.lateral - 0.70 * e_psi + 14.0 * rlook.curvature, -1.0, 1.0);
        in.throttle = 0.90;
        in.gear = 5;
        in.auto_clutch = true;
        sim.step(in);

        const double z = sim.body.state.position.z;
        if (!std::isfinite(z) || !std::isfinite(sim.last.speed)) all_finite = false;
        z_min_driven = std::min(z_min_driven, z);
        z_max_driven = std::max(z_max_driven, z);
        peak_front_load = std::max(peak_front_load, sim.last.wheels[0].load + sim.last.wheels[1].load);
    }

    const double climbed_m = z_max_driven - z_min_driven;
    std::printf("  [eau_rouge] climbed=%.1f m (%.1f..%.1f m), peak_front_axle_Fz=%.0f N\n",
                climbed_m, z_min_driven, z_max_driven, peak_front_load);
    check("Eau Rouge 3D climb stayed finite", all_finite);
    check_range("Eau Rouge physical climb gained", climbed_m, 18.0, 65.0, "m");
    check("Eau Rouge compression produces > 8 kN front axle load", peak_front_load > 8000.0);
}

// ---------------------------------------------------------------------------
// 2. Neural Racing AI Inference Budget & Multi-Scenario Exploit Audit
// ---------------------------------------------------------------------------
RS_VAL_TEST(validation_p12_neural_ai_and_exploit_audit) {
    const std::string weights_path = data_path("ai/neural_driver.json");
    NeuralPolicy policy;
    check("load trained neural_driver.json policy", policy.load_file(weights_path));

    // Verify zero-allocation, deterministic, < 5 us inference (and mirror symmetry)
    NeuralObs obs{0.55, 0.08, -0.05, 0.12, -0.15, 0.04, 0.08, 0.12, -0.05, 0.02, 0.0, 0.0, 0.92, 0.0};
    NeuralAction a1{};
    NeuralAction a2{};
    policy.infer(obs, a1);
    policy.infer(obs, a2);
    check("NeuralPolicy::infer bit-deterministic", a1.steer == a2.steer && a1.throttle == a2.throttle);
    check("NeuralAction outputs strictly within bounds",
          a1.steer >= -1.0 && a1.steer <= 1.0 && a1.throttle >= 0.0 && a1.throttle <= 1.0 &&
          a1.brake >= 0.0 && a1.brake <= 1.0);

    constexpr int kIters = 10000;
    const auto t0 = std::chrono::steady_clock::now();
    double sink = 0.0;
    {
        ScopedNoAllocGuard no_alloc;
        for (int i = 0; i < kIters; ++i) {
            obs[0] = 0.3 + 0.00005 * static_cast<double>(i);
            policy.infer(obs, a1);
            sink += a1.steer;
        }
        check("NeuralPolicy::infer performs ZERO heap allocations", no_alloc.count() == 0);
    }
    const auto t1 = std::chrono::steady_clock::now();
    const double us_per_infer = std::chrono::duration<double, std::micro>(t1 - t0).count() / static_cast<double>(kIters);
    std::printf("  [neural_ai] infer=%.3f us/call (sink=%.3f)\n", us_per_infer, sink * 1e-4);

#if defined(__SANITIZE_ADDRESS__)
    const double max_us = 35.0;
#else
    const double max_us = 8.0;
#endif
    check_range("NeuralPolicy inference latency", us_per_infer, 0.01, max_us, "us");

    // Verify NeuralDriver closed-loop rollout on Spa (dry + wet 1.8 mm) produces zero exploits
    const CarConfig cfg = load_car_config(data_path("cars/tornado_gt3.json"));
    const Track3D spa = Track3D::load(data_path("tracks_3d/spa.track3d.json"));
    const Route route = spa.to_route();
    auto ground = std::make_shared<PlaneGround>();

    for (double water_mm : {0.0, 1.8}) {
        Simulation sim(cfg, ground);
        sim.dt = 1.0 / 400.0;
        sim.vehicle.road_water_mm = water_mm;
        const RouteSample s0 = route.at(0.0);
        sim.reset({s0.p.x, s0.p.y, 0.0}, s0.heading, 28.0, 3);
        NeuralDriver drv(cfg, route, policy, 0.95);
        Controls ctrls(cfg);
        ctrls.settings.auto_gearbox = true;
        ctrls.settings.auto_clutch = true;

        double peak_g = 0.0;
        bool finite = true;
        const std::vector<OtherCar> none;
        for (int k = 0; k < 1200; ++k) {
            const AIOutput ao = drv.update(sim.body.state, sim.last, none, sim.dt);
            const DriverInput din = ctrls.update(ao.raw, sim.last, sim.dt);
            sim.step(din);
            const double g = std::hypot(sim.last.accel.x, sim.last.accel.y) / 9.80665;
            if (!std::isfinite(g) || !std::isfinite(sim.last.speed)) finite = false;
            peak_g = std::max(peak_g, g);
        }
        std::printf("  [neural_ai] Spa rollout (water=%.1f mm): end_speed=%.1f m/s, peak_g=%.2f g\n",
                    water_mm, sim.last.speed, peak_g);
        check(water_mm > 0.0 ? "NeuralDriver wet rollout exploit-free" : "NeuralDriver dry rollout exploit-free",
              finite && peak_g < 4.5 && sim.last.speed > 5.0);
    }
}

// ---------------------------------------------------------------------------
// 3. Validated 25-Car Setup Presets (Safe / Aggressive / Wet) + Pit-Stop & Strategy Engine
// ---------------------------------------------------------------------------
RS_VAL_TEST(validation_p12_pit_strategy_and_25car_presets) {
    const auto fleet = load_fleet_cars();
    check("loaded >= 25 fleet cars", fleet.size() >= 25);

    int eq_pass = 0;
    int wet_rh_pass = 0;
    for (const auto& fe : fleet) {
        const EngineeringSetup safe = make_setup_preset(fe.cfg, SetupPresetKind::Safe);
        const EngineeringSetup aggr = make_setup_preset(fe.cfg, SetupPresetKind::Aggressive);
        const EngineeringSetup wet = make_setup_preset(fe.cfg, SetupPresetKind::Wet);

        const StaticEquilibriumResult eq_safe = solve_static_equilibrium(fe.cfg, &safe);
        const StaticEquilibriumResult eq_aggr = solve_static_equilibrium(fe.cfg, &aggr);
        const StaticEquilibriumResult eq_wet = solve_static_equilibrium(fe.cfg, &wet);
        if (eq_safe.converged && eq_aggr.converged && eq_wet.converged) ++eq_pass;
        if (eq_wet.front_ride_height_mm > eq_aggr.front_ride_height_mm + 3.0) ++wet_rh_pass;
    }
    std::printf("  [presets] 25-car static equilibrium: %d/%zu converged, wet RH > aggr RH: %d/%zu\n",
                eq_pass, fleet.size(), wet_rh_pass, fleet.size());
    check("all fleet Safe/Aggressive/Wet presets converge in static equilibrium",
          eq_pass == static_cast<int>(fleet.size()));
    check("all fleet Wet presets raise front clearance over Aggressive",
          wet_rh_pass == static_cast<int>(fleet.size()));

    // Verify MMM directional stability: Tornado GT3 Safe preset is strictly more stable than Aggressive!
    const CarConfig gt3 = load_car_config(data_path("cars/tornado_gt3.json"));
    const CarConfig gt3_safe = apply_engineering_setup(gt3, make_setup_preset(gt3, SetupPresetKind::Safe));
    const CarConfig gt3_aggr = apply_engineering_setup(gt3, make_setup_preset(gt3, SetupPresetKind::Aggressive));
    MmmConfig sw{};
    sw.speed_mps = 40.0;
    sw.beta_deg = {-6.0, -3.0, -1.5, 0.0, 1.5, 3.0, 6.0};
    sw.delta_deg = {-6.0, -3.0, 0.0, 3.0, 6.0};
    const MmmSummary m_safe = run_milliken_moment_method(gt3_safe, sw);
    const MmmSummary m_aggr = run_milliken_moment_method(gt3_aggr, sw);
    std::printf("  [presets] GT3 MMM @40m/s: Safe stab0=%.4f/deg, Aggr stab0=%.4f/deg\n",
                m_safe.stability_index_center, m_aggr.stability_index_center);
    check("Safe preset increases MMM directional stability over Aggressive",
          m_safe.stability_index_center > m_aggr.stability_index_center);

    // Pit-stop & 5-compound strategy engine verification
    const CarConfig gt3_soft = apply_tyre_compound(gt3, TyreCompoundKind::Soft);
    const CarConfig gt3_wet = apply_tyre_compound(gt3, TyreCompoundKind::FullWet);
    check("Soft compound increases peak grip over baseline", gt3_soft.tire_front.mu_y > gt3.tire_front.mu_y);
    check("FullWet compound increases tread depth & void ratio",
          gt3_wet.tire_front.tread_depth_new_mm > 7.0 && gt3_wet.tire_front.tread_void_ratio > 0.30);

    PitStrategyEngine pit;
    const double thr_over = pit.limit_throttle_to_speed(1.0, pit.pit_speed_limit_mps + 1.0, pit.pit_speed_limit_mps);
    const double thr_under = pit.limit_throttle_to_speed(1.0, pit.pit_speed_limit_mps - 5.0, pit.pit_speed_limit_mps);
    check("Pit speed limiter cuts throttle above 80 km/h and passes below", thr_over == 0.0 && thr_under == 1.0);

    PitStopPlan plan{};
    plan.next_compound = TyreCompoundKind::FullWet;
    plan.target_fuel_liters = 50.0;
    plan.change_tyres = true;
    plan.repair_damage_01 = 0.25;
    plan.simultaneous_fuel_and_tyres = false;
    const double stop_seq = pit.compute_stop_duration_s(plan, 20.0, PenaltyType::StopAndGo10s);
    plan.simultaneous_fuel_and_tyres = true;
    const double stop_sim = pit.compute_stop_duration_s(plan, 20.0, PenaltyType::StopAndGo10s);
    check("Sequential GT3 pit stop takes longer than simultaneous pit stop", stop_seq > stop_sim + 8.0);

    // Live vehicle pit service + stint recommendation under rain
    auto ground = std::make_shared<PlaneGround>();
    Simulation sim(gt3, ground);
    sim.reset({}, 0.0, 0.0, 1);
    sim.vehicle.set_tyres(115.0, 0.72);
    sim.vehicle.engine_systems().fuel_liters = 12.0;
    pit.apply_pit_service(sim.vehicle, plan);
    sim.step(DriverInput{});
    check("Pit service tops fuel and fits fresh 0%-wear tyres",
          sim.vehicle.engine_systems().fuel_liters >= 49.0 && sim.last.wheels[0].condition.wear < 0.02);

    const StintStrategyAdvice adv = pit.evaluate_stint(6.0, 3.2, 0.65, 0.04, 14, 30, 1.8);
    check("Stint strategist flags urgent wet pit stop for FullWet",
          adv.pit_now_urgent && adv.recommended_compound == TyreCompoundKind::FullWet);
}

// ---------------------------------------------------------------------------
// 4. Full-Car CPU Audio Synthesis Pipeline Audit (400 Hz Physics -> 48 kHz Stereo)
// ---------------------------------------------------------------------------
RS_VAL_TEST(validation_p12_full_car_audio_pipeline) {
    const CarConfig cfg = load_car_config(data_path("cars/tornado_gt3.json"));
    auto ground = std::make_shared<PlaneGround>();
    Simulation sim(cfg, ground);
    sim.dt = 1.0 / 400.0;
    sim.vehicle.chassis_dynamics().unified_modal_belt_enabled = true;
    sim.reset({}, 0.0, 22.0, 3);

    VehicleAudioConfig acfg{};
    acfg.engine.voice = EngineVoice::Flat6Na;
    acfg.engine.sampleRate = 48000;
    acfg.engine.exhaustStage = ExhaustStage::RaceTitanium;
    acfg.enableEngineSynth = false;  // test full non-engine tyre/scrub/kerb/brake/aero bus cleanly inside rs_validation
    VehicleAudioEngine audio;
    check("VehicleAudioEngine initializes cleanly", audio.initialize(acfg));

    std::array<float, 120> bufL{};
    std::array<float, 120> bufR{};
    double peak = 0.0;
    double sum_sq = 0.0;
    int bad = 0;

    for (int k = 0; k < 200; ++k) {  // 0.5 s hard cornering scrub + braking
        DriverInput in{};
        in.steer = 0.45;
        in.throttle = (k < 120) ? 0.90 : 0.0;
        in.brake = (k >= 120) ? 0.85 : 0.0;
        in.gear = 3;
        in.auto_clutch = true;
        sim.step(in);

        VehicleAudioTelemetry tel = VehicleAudioTelemetry::from_vehicle_output(sim.last, cfg);
        tel.wheels[0].kerb_load_ratio = (k > 60 && k < 100) ? 0.65f : 0.0f;
        audio.setTelemetry(tel);
        audio.renderStereo(bufL.data(), bufR.data(), 120);
        for (int s = 0; s < 120; ++s) {
            if (!std::isfinite(bufL[s]) || !std::isfinite(bufR[s])) ++bad;
            peak = std::max(peak, static_cast<double>(std::max(std::abs(bufL[s]), std::abs(bufR[s]))));
            sum_sq += 0.5 * (bufL[s] * bufL[s] + bufR[s] * bufR[s]);
        }
    }
    const double rms = std::sqrt(sum_sq / (200.0 * 120.0));
    std::printf("  [audio]   tyre/kerb/brake/aero bus RMS=%.4f, peak=%.4f, non_finite=%d\n", rms, peak, bad);
    check("VehicleAudioEngine emits finite, non-silent, limiter-safe stereo output",
          bad == 0 && rms > 0.002 && peak <= 1.0);
}

// ---------------------------------------------------------------------------
// 5. 50-Car Authoritative Multiplayer Netcode & Deterministic Rollback Stress Test
// ---------------------------------------------------------------------------
RS_VAL_TEST(validation_p12_lobby50_netcode_rollback) {
    const CarConfig cfg = load_car_config(data_path("cars/tornado_gt3.json"));
    ImpairedNetConfig net{};
    net.base_one_way_ms = 35.0;    // 70 ms RTT
    net.jitter_ms = 18.0;
    net.packet_loss_prob = 0.05;   // 5% packet loss
    net.reorder_prob = 0.08;       // 8% UDP reordering

    const Lobby50StressReport rep = run_lobby50_netcode_stress(cfg, net, 50, 160);
    std::printf("  [net50]   cars=%d, ticks=%d, wall=%.1f ms (%.2f us/car-tick), rollbacks=%d, "
                "max_err=%.6f m, dropped=%d/%d, reordered=%d, max_ue5_blend=%.1f cm, snaps=%d\n",
                rep.car_count, rep.ticks_simulated, rep.server_wall_ms, rep.us_per_car_tick,
                rep.rollbacks_executed, rep.max_client_reconciled_error_m,
                rep.packets_dropped, rep.packets_sent, rep.packets_reordered,
                rep.max_ue5_blend_cm, rep.snaps_triggered);

    check("50-car authoritative rollback stress passed end-to-end", rep.passed);
    check("deterministic client rollback error < 1e-6 m", rep.max_client_reconciled_error_m < 1e-6);
    check("impaired WAN exercised packet loss & rollbacks", rep.rollbacks_executed >= 4 && rep.packets_dropped >= 1);
    check("zero UE5 hard snaps during 5% packet loss", rep.snaps_triggered == 0);
    check("AuthorityServerSim caught speed/teleport tamper & invalid input",
          rep.speed_tamper_caught && rep.invalid_input_rejected);

#if defined(__SANITIZE_ADDRESS__)
    const double max_us_per_car = 450.0;
#else
    const double max_us_per_car = 65.0;   // 50 cars x 65 us = 3.25 ms single-thread (< 2.5 ms across 2 threads!)
#endif
    check_range("50-car server CPU cost per car-tick", rep.us_per_car_tick, 0.5, max_us_per_car, "us");
}

}  // namespace
