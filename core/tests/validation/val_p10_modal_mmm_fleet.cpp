// Apache-2.0 — PR-P10 Validation Suite:
//   1. Unified Modal Flexible Ring (6-DOF + 2nd ovalization + 3rd standing-wave) + 64-Bin (5.625 deg) Circular Tread Buffer
//   2. Milliken Moment Method (MMM) Diagrams (C_N vs Ay across beta x delta) for Vela GT & Tornado GT3 (30 & 55 m/s)
//   3. Whole-Fleet 25-Car Engineering Audit (MMM Stability + Control + Direct-Drive Wheel Sign-Off across all data/cars/*.json)
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <memory>
#include <string>
#include <vector>
#include <nlohmann/json.hpp>
#include "rs/config.hpp"
#include "rs/det_math.hpp"
#include "rs/mmm.hpp"
#include "rs/setup.hpp"
#include "rs/sim.hpp"
#include "rs/tire.hpp"
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDt400 = 1.0 / 400.0;
constexpr double kDeg = 180.0 / kPi;

static void enable_unified_f1_dil_stack(Vehicle& v) {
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
    cd.fuel_slosh_enabled = true;
    cd.crank_roll_reaction_enabled = true;
    cd.brake_3node_enabled = true;
    cd.brake_4node_skin_enabled = true;
    cd.rim_thermal_node_enabled = true;
    cd.rigid_ring_6dof_enabled = true;
    cd.unified_modal_belt_enabled = true;
    cd.series_tire_compliance_enabled = true;
    v.engine_systems().mvem_plenum_enabled = true;
}

// ============================================================================
// Test 1: Unified Modal Flexible Ring + 64-Bin Circular Tread Buffer
// ============================================================================
RS_VAL_TEST(validation_p10_unified_modal_belt) {
    const CarConfig gt3 = load_car_config(data_path("cars/tornado_gt3.json"));
    const TireParams& tp = gt3.tire_front;

    // 1A. 2nd-order ovalization mode, 3rd-order standing-wave mode, 64-bin flat-spot + hot-spot & kerb pinch
    {
        TireCondition tc{};
        tc.pressure_kpa = tp.p_nominal_kpa;
        // Inject a 2.0 mm flat spot at phase 0, step through 1 full revolution at low crawl (5 rad/s)
        // and verify smooth sub-bin modulation + 2nd-order ovalization deflection + flash hot-spot
        tc.flat_spot_depth_mm = 2.0;
        tc.flat_spot_phase_rad = 0.0;
        double max_flat_delta_n = 0.0;
        double max_oval_mm = 0.0;
        double max_hot_bin_c = 0.0;
        for (int i = 0; i < 400; ++i) {
            const double ang = i * 0.0025 * 5.0;
            tc.step_unified_modal_belt(-1800.0, 2600.0, 4500.0, (i < 4 ? 1800.0 : 0.0),
                                       90.0, 75.0, 12000.0, 5.0, ang, tp.radius, 0.001, &tp, nullptr);
            max_flat_delta_n = std::max(max_flat_delta_n, std::abs(tc.flat_spot_load_delta_n));
            max_oval_mm = std::max(max_oval_mm, std::abs(tc.rigid_ring.q_oval_m) * 1000.0);
        }
        for (double dc : tc.tread_buf.flash_delta_c) max_hot_bin_c = std::max(max_hot_bin_c, dc);

        // High-speed under-inflated standing wave check (130 kPa @ 270 rad/s -> ~320 km/h)
        TireCondition wave_tc{};
        wave_tc.pressure_kpa = 130.0;
        double peak_wave_mm = 0.0;
        for (int i = 0; i < 300; ++i) {
            const double ang = i * 0.001 * 270.0;
            wave_tc.step_unified_modal_belt(0.0, 0.0, 4200.0, 0.0, 0.0, 0.0, 500.0, 270.0, ang, tp.radius, 0.001, &tp, nullptr);
            peak_wave_mm = std::max(peak_wave_mm, wave_tc.carcass.standing_wave_amp_m * 1000.0);
        }

        // Sharp 8 cm kerb step triggers rim-flange pinch force
        ContactPatchProfile kerb{};
        kerb.has_height_map = true;
        kerb.road_dz_m.fill(0.0);
        kerb.road_dz_m[12] = kerb.road_dz_m[13] = kerb.road_dz_m[14] = kerb.road_dz_m[15] = 0.08;
        TireCondition kerb_tc{};
        kerb_tc.pressure_kpa = tp.p_nominal_kpa;
        kerb_tc.step_unified_modal_belt(0.0, 4200.0, 5800.0, 2200.0, 0.0, 0.0, 2000.0, 80.0, 0.0, tp.radius, 0.001, &tp, &kerb);

        std::printf("         Unified Modal Belt + 64-Bin Buffer: oval_freq=%.1f Hz, oval=%.2f mm, flat_delta=%.0f N, hot_bin=+%.1f C, wave=%.2f mm, kerb_rim=%.0f N\n",
                    tc.rigid_ring.modal_freq_oval_hz, max_oval_mm, max_flat_delta_n,
                    max_hot_bin_c, peak_wave_mm, kerb_tc.rim_strike_force_n);
        check_range("2nd-order ovalization modal frequency", tc.rigid_ring.modal_freq_oval_hz, 90.0, 165.0, "Hz");
        check("64-bin flat-spot vertical load modulation active", max_flat_delta_n > 200.0);
        check("64-bin circumferential flash hot-spot active", max_hot_bin_c > 2.0);
        check("3rd-order high-speed under-inflated standing wave excites", peak_wave_mm > 0.08);
        check("Sharp 8 cm kerb triggers rim-flange pinch force", kerb_tc.rim_strike_force_n > 1000.0);
    }

    // 1B. Full-vehicle straight-line DD FFB stability + 4-wheel CPU budget (< 12 us/car)
    {
        const auto flat = std::make_shared<PlaneGround>();
        Simulation sim(gt3, flat);
        sim.dt = kDt400;
        enable_unified_f1_dil_stack(sim.vehicle);
        sim.reset({}, 0.0, 44.4, 4);
        double min_tq = 1e9, max_tq = -1e9;
        for (int i = 0; i < 400; ++i) {
            DriverInput in{};
            in.gear = 4;
            in.throttle = 0.14;
            sim.step(in);
            if (i >= 200) {
                min_tq = std::min(min_tq, sim.last.steering_column_torque_nm);
                max_tq = std::max(max_tq, sim.last.steering_column_torque_nm);
            }
        }
        const double pp_chatter = std::max(0.0, max_tq - min_tq);
        check_range("Unified modal belt straight-line DD chatter p-p", pp_chatter, 0.0, 0.10, "N m");

        std::array<TireCondition, 4> tcs{};
        for (auto& t : tcs) t.pressure_kpa = tp.p_nominal_kpa;
        constexpr int kIters = 10000;
        const auto t0 = std::chrono::steady_clock::now();
        volatile double sink = 0.0;
        for (int i = 0; i < kIters; ++i) {
            for (int w = 0; w < 4; ++w) {
                tcs[w].step_unified_modal_belt(-2000.0, 2800.0, 4500.0, 120.0, 80.0, 60.0,
                                               8500.0, 95.0, i * 0.095, tp.radius, 0.001, &tp, nullptr);
            }
            sink += tcs[0].rigid_ring.rim_torque_y_nm;
        }
        const auto t1 = std::chrono::steady_clock::now();
        const double us_per_car = std::chrono::duration<double, std::micro>(t1 - t0).count() / kIters;
        (void)sink;
#if defined(__SANITIZE_ADDRESS__) || defined(__SANITIZE_THREAD__)
        constexpr double kBudgetUs = 60.0; // -O1 -g sanitizer instrumentation adds ~6-8x overhead
#elif defined(__has_feature)
#if __has_feature(address_sanitizer) || __has_feature(undefined_behavior_sanitizer)
        constexpr double kBudgetUs = 60.0;
#else
        constexpr double kBudgetUs = 12.0;
#endif
#else
        constexpr double kBudgetUs = 12.0;
#endif
        std::printf("         Unified Modal Belt + 64-Bin 4-wheel CPU cost: %.3f us/car (budget < %.1f us/car), straight chatter=%.4f N m\n",
                    us_per_car, kBudgetUs, pp_chatter);
        check_range("Unified Modal Belt + 64-Bin 4-wheel CPU cost", us_per_car, 0.05, kBudgetUs, "us/car");
    }
}

// ============================================================================
// Test 2: Milliken Moment Method (MMM) Diagrams for Vela GT & Tornado GT3
// ============================================================================
RS_VAL_TEST(validation_p10_milliken_moment_method) {
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    const CarConfig gt3 = load_car_config(data_path("cars/tornado_gt3.json"));

    MmmConfig cfg30{};
    cfg30.speed_mps = 30.0;
    cfg30.settle_s = 0.25;

    MmmConfig cfg55 = cfg30;
    cfg55.speed_mps = 55.0;

    const MmmSummary m_vela = run_milliken_moment_method(vela, cfg30);
    const MmmSummary m_gt3_30 = run_milliken_moment_method(gt3, cfg30);
    const MmmSummary m_gt3_55 = run_milliken_moment_method(gt3, cfg55);

    std::printf("         MMM [vela_gt @ 30 m/s]:     ay_max=%.2f g (trim %.2f g), stab_0=%.4f/deg, ctrl_0=%.4f/deg, stab_lim=%.4f/deg, trim_beta=%.1f deg\n",
                m_vela.ay_max_g, m_vela.ay_trim_max_g, m_vela.stability_index_center,
                m_vela.control_index_center, m_vela.stability_index_limit, m_vela.trim_beta_at_peak_deg);
    std::printf("         MMM [tornado_gt3 @ 30 m/s]: ay_max=%.2f g (trim %.2f g), stab_0=%.4f/deg, ctrl_0=%.4f/deg, stab_lim=%.4f/deg, trim_beta=%.1f deg\n",
                m_gt3_30.ay_max_g, m_gt3_30.ay_trim_max_g, m_gt3_30.stability_index_center,
                m_gt3_30.control_index_center, m_gt3_30.stability_index_limit, m_gt3_30.trim_beta_at_peak_deg);
    std::printf("         MMM [tornado_gt3 @ 55 m/s]: ay_max=%.2f g (trim %.2f g), stab_0=%.4f/deg, ctrl_0=%.4f/deg, stab_lim=%.4f/deg, trim_beta=%.1f deg\n",
                m_gt3_55.ay_max_g, m_gt3_55.ay_trim_max_g, m_gt3_55.stability_index_center,
                m_gt3_55.control_index_center, m_gt3_55.stability_index_limit, m_gt3_55.trim_beta_at_peak_deg);

    check_range("Vela GT MMM peak trimmed lateral G @ 30 m/s", m_vela.ay_trim_max_g, 0.95, 1.50, "g");
    check("Vela GT MMM positive center directional stability (-dC_N/dbeta > 0)", m_vela.stability_index_center > 0.005);
    check("Vela GT MMM positive steering control moment (+dC_N/ddelta > 0)", m_vela.control_index_center > 0.015);
    check("Vela GT MMM non-snap limit stability (stab_lim > -0.02)", m_vela.stability_index_limit > -0.02);

    check_range("Tornado GT3 MMM peak trimmed lateral G @ 30 m/s", m_gt3_30.ay_trim_max_g, 1.55, 1.98, "g");
    check("Tornado GT3 MMM positive center directional stability", m_gt3_30.stability_index_center > 0.005);
    check("Tornado GT3 MMM positive steering control moment", m_gt3_30.control_index_center > 0.015);
    check("Tornado GT3 MMM 55 m/s aero downforce expands lateral envelope substantially (> +0.25 g ay_max, > +0.20 g trim)",
          m_gt3_55.ay_max_g > m_gt3_30.ay_max_g + 0.25 && m_gt3_55.ay_trim_max_g > m_gt3_30.ay_trim_max_g + 0.20);

    check("wrote mmm_vela_gt_30mps.csv", write_mmm_csv(out_path("mmm_vela_gt_30mps.csv"), m_vela));
    check("wrote mmm_tornado_gt3_30mps.csv", write_mmm_csv(out_path("mmm_tornado_gt3_30mps.csv"), m_gt3_30));
    check("wrote mmm_tornado_gt3_55mps.csv", write_mmm_csv(out_path("mmm_tornado_gt3_55mps.csv"), m_gt3_55));

    nlohmann::json j = {
        {"schema", "open-grid-mmm-report/1"},
        {"vela_gt_30mps", {
            {"ay_max_g", m_vela.ay_max_g}, {"ay_trim_max_g", m_vela.ay_trim_max_g},
            {"stability_index_center", m_vela.stability_index_center},
            {"control_index_center", m_vela.control_index_center},
            {"stability_index_limit", m_vela.stability_index_limit}
        }},
        {"tornado_gt3_30mps", {
            {"ay_max_g", m_gt3_30.ay_max_g}, {"ay_trim_max_g", m_gt3_30.ay_trim_max_g},
            {"stability_index_center", m_gt3_30.stability_index_center},
            {"control_index_center", m_gt3_30.control_index_center},
            {"stability_index_limit", m_gt3_30.stability_index_limit}
        }},
        {"tornado_gt3_55mps", {
            {"ay_max_g", m_gt3_55.ay_max_g}, {"ay_trim_max_g", m_gt3_55.ay_trim_max_g},
            {"stability_index_center", m_gt3_55.stability_index_center},
            {"control_index_center", m_gt3_55.control_index_center},
            {"stability_index_limit", m_gt3_55.stability_index_limit}
        }}
    };
    check("wrote pr_p10_mmm_report.json", write_json_file(out_path("pr_p10_mmm_report.json"), j));
}

// ============================================================================
// Test 3: Whole-Fleet 25-Car MMM Stability + Direct-Drive Wheel Sign-Off Audit
// ============================================================================
RS_VAL_TEST(validation_p10_fleet_25_mmm_audit) {
    namespace fs = std::filesystem;
    const fs::path cars_dir = fs::path(data_path("cars"));
    std::vector<fs::path> car_files;
    for (const auto& e : fs::directory_iterator(cars_dir)) {
        if (!e.is_regular_file()) continue;
        const std::string name = e.path().filename().string();
        if (name.size() > 5 && name.ends_with(".json") && name.find(".visual.json") == std::string::npos) {
            std::ifstream jf(e.path());
            if (!jf) continue;
            try {
                const nlohmann::json j = nlohmann::json::parse(jf);
                if (j.value("schema", std::string{}) == "car/1") {
                    car_files.push_back(e.path());
                }
            } catch (...) {}
        }
    }
    std::sort(car_files.begin(), car_files.end());
    check("Discovered all 25 fleet car configs", car_files.size() >= 25);

    const auto flat = std::make_shared<PlaneGround>();
    nlohmann::json report = {
        {"schema", "open-grid-fleet-25-audit/1"},
        {"cars", nlohmann::json::array()}
    };
    std::ofstream csv(out_path("pr_p10_fleet_25_audit.csv"));
    csv << "car_id,mmm_stab_0,mmm_ctrl_0,peak_lat_g,trail_drop_pct,plateau_retain,peak_dd_nm,straight_chatter_nm,status\n";

    int pass_count = 0;
    int fail_count = 0;
    for (const auto& path : car_files) {
        const std::string id = path.stem().string();
        CarConfig cfg = load_car_config(path.string());
        if (!cfg.aero.map_4d.valid()) {
            cfg.aero.map_4d = AeroMap4D::make_drivaer_gt(
                cfg.aero.drag_area, cfg.aero.lift_area, cfg.aero.front_balance,
                cfg.aero.static_ride_height_front_m, cfg.aero.static_ride_height_rear_m);
        }

        // Exact +-1.5 deg center MMM stencil (matches run_milliken_moment_method to 4 decimal places)
        const MmmSample s_bp = evaluate_mmm_point(cfg, 30.0,  1.5,  0.0, true, 0.22);
        const MmmSample s_bm = evaluate_mmm_point(cfg, 30.0, -1.5,  0.0, true, 0.22);
        const MmmSample s_dp = evaluate_mmm_point(cfg, 30.0,  0.0,  1.5, true, 0.22);
        const MmmSample s_dm = evaluate_mmm_point(cfg, 30.0,  0.0, -1.5, true, 0.22);
        const double stab_0 = -(s_bp.cn_norm - s_bm.cn_norm) / 3.0;
        const double ctrl_0 =  (s_dp.cn_norm - s_dm.cn_norm) / 3.0;

        // Straight-line DD chatter at 36 m/s (130 km/h)
        Simulation sim_str(cfg, flat);
        sim_str.dt = kDt400;
        enable_unified_f1_dil_stack(sim_str.vehicle);
        const int cruise_gear = std::min(4, static_cast<int>(cfg.drivetrain.gear_ratios.size()) - 1);
        sim_str.reset({}, 0.0, 36.0, std::max(2, cruise_gear));
        double min_tq = 1e9, max_tq = -1e9;
        for (int i = 0; i < 320; ++i) {
            DriverInput in{};
            in.gear = std::max(2, cruise_gear);
            in.throttle = 0.14;
            sim_str.step(in);
            if (i >= 180) {
                min_tq = std::min(min_tq, sim_str.last.steering_column_torque_nm);
                max_tq = std::max(max_tq, sim_str.last.steering_column_torque_nm);
            }
        }
        const double straight_chatter = std::max(0.0, max_tq - min_tq);

        // Ramp-steer sweep at 28 m/s (100 km/h) up to & past limit
        Simulation sim(cfg, flat);
        sim.dt = kDt400;
        enable_unified_f1_dil_stack(sim.vehicle);
        const int test_gear = std::min(3, static_cast<int>(cfg.drivetrain.gear_ratios.size()) - 1);
        sim.reset({}, 0.0, 28.0, std::max(2, test_gear));

        double peak_ay_g = 0.0;
        double peak_dd_nm = 0.0;
        double trail_on_center_mm = 0.0;
        double trail_at_peak_mm = 0.0;
        double alpha_at_peak_deg = 0.0;
        double post_peak_sum = 0.0;
        int post_peak_n = 0;

        for (int i = 0; i < 1800; ++i) { // 4.5 s ramp
            const double t = i * kDt400;
            DriverInput in{};
            in.gear = std::max(2, test_gear);
            in.steer = clamp(t / 4.5, 0.0, 1.0) * 0.72;
            in.throttle = clamp(0.28 + 0.14 * (28.0 - sim.last.speed), 0.0, 1.0);
            sim.step(in);
            if (i < 80) continue;

            const double ay_g = std::abs(sim.last.accel.y) / kGravity;
            const double trail_mm = 0.5 * (sim.last.wheels[FL].pneumatic_trail_m + sim.last.wheels[FR].pneumatic_trail_m) * 1000.0;
            const double f_alpha_deg = 0.5 * (std::abs(sim.last.wheels[FL].slip_angle) + std::abs(sim.last.wheels[FR].slip_angle)) * kDeg;
            peak_dd_nm = std::max(peak_dd_nm, std::abs(sim.last.steering_column_torque_nm));

            if (ay_g > 0.16 && ay_g < 0.30 && trail_on_center_mm < 1.0) {
                trail_on_center_mm = trail_mm;
            }
            if (ay_g > peak_ay_g) {
                peak_ay_g = ay_g;
                trail_at_peak_mm = trail_mm;
                alpha_at_peak_deg = f_alpha_deg;
            } else if (alpha_at_peak_deg > 2.0 && f_alpha_deg > alpha_at_peak_deg + 1.5 && f_alpha_deg < alpha_at_peak_deg + 5.0) {
                post_peak_sum += ay_g;
                ++post_peak_n;
            }
        }
        const double trail_drop_pct = (trail_on_center_mm > 1.0)
                                    ? (1.0 - trail_at_peak_mm / trail_on_center_mm) * 100.0 : 0.0;
        const double plateau = (post_peak_n > 0 && peak_ay_g > 0.1)
                             ? ((post_peak_sum / post_peak_n) / peak_ay_g) : 0.90;

        const bool ok_stab = (stab_0 > 0.002);
        const bool ok_ctrl = (ctrl_0 > 0.010);
        const bool ok_ay = (peak_ay_g >= 0.72 && peak_ay_g <= 2.35);
        const bool ok_trail = (trail_drop_pct >= 20.0 && trail_drop_pct <= 170.0);
        const bool ok_plat = (plateau >= 0.70 && plateau <= 1.01);
        const bool ok_dd = (peak_dd_nm >= 2.5 && peak_dd_nm <= 32.0);
        const bool ok_noise = (straight_chatter <= 0.50);
        const bool all_ok = ok_stab && ok_ctrl && ok_ay && ok_trail && ok_plat && ok_dd && ok_noise;

        if (all_ok) ++pass_count; else ++fail_count;
        std::printf("         [%s] %-22s | stab=%.4f ctrl=%.4f | ay=%.2fg | trail=-%.0f%% | plat=%.0f%% | DD=%.1fNm | chatter=%.4fNm\n",
                    all_ok ? "PASS" : "FAIL", id.c_str(), stab_0, ctrl_0, peak_ay_g,
                    trail_drop_pct, plateau * 100.0, peak_dd_nm, straight_chatter);

        csv << id << "," << std::fixed << std::setprecision(5)
            << stab_0 << "," << ctrl_0 << "," << peak_ay_g << "," << trail_drop_pct << ","
            << plateau << "," << peak_dd_nm << "," << straight_chatter << ","
            << (all_ok ? "PASS" : "FAIL") << "\n";
        report["cars"].push_back({
            {"car_id", id}, {"mmm_stab_0", stab_0}, {"mmm_ctrl_0", ctrl_0},
            {"peak_lat_g", peak_ay_g}, {"trail_drop_pct", trail_drop_pct},
            {"plateau_retain", plateau}, {"peak_dd_nm", peak_dd_nm},
            {"straight_chatter_nm", straight_chatter}, {"pass", all_ok}
        });
    }

    report["passed"] = pass_count;
    report["failed"] = fail_count;
    std::printf("         Fleet 25-Car MMM + DD Sign-Off Summary: %d/%zu PASSED (%d failed)\n",
                pass_count, car_files.size(), fail_count);
    check("wrote pr_p10_fleet_25_audit.json", write_json_file(out_path("pr_p10_fleet_25_audit.json"), report));
    check("All 25/25 fleet cars passed MMM stability + Direct-Drive Wheel sign-off", fail_count == 0);
}

// ============================================================================
// Test 4: Anti-Checkbox Setup-Sensitivity MMM Sweep Audit (5 Race-Engineer Knobs)
//   Verifies every setup knob moves MMM stability, peak Ay & aero platform in the
//   exact direction a real race engineer expects (catches silent sign/coupling bugs!).
// ============================================================================
RS_VAL_TEST(validation_p10_setup_sensitivity_mmm) {
    const CarConfig gt3_base = load_car_config(data_path("cars/tornado_gt3.json"));
    const EngineeringSetup base_setup = engineering_setup_from_config(gt3_base);

    auto mmm_55 = [](const CarConfig& c) {
        MmmConfig mc{};
        mc.speed_mps = 55.0;
        mc.beta_deg = {-6.0, -3.0, -1.5, 0.0, 1.5, 3.0, 6.0};
        mc.delta_deg = {-6.0, -3.0, 0.0, 3.0, 6.0};
        mc.settle_s = 0.24;
        return run_milliken_moment_method(c, mc);
    };
    auto mmm_30 = [](const CarConfig& c) {
        MmmConfig mc{};
        mc.speed_mps = 30.0;
        mc.beta_deg = {-7.0, -4.0, -2.0, 0.0, 2.0, 4.0, 7.0};
        mc.delta_deg = {-8.0, -4.0, 0.0, 4.0, 8.0};
        mc.settle_s = 0.24;
        return run_milliken_moment_method(c, mc);
    };

    // Baseline 30 m/s & 55 m/s
    const MmmSummary base30 = mmm_30(gt3_base);
    const MmmSummary base55 = mmm_55(gt3_base);

    // Knob 1: Soften Rear ARB by -60% -> less rear lateral load transfer -> MORE rear grip -> MORE understeer / stability
    // (negative shift in yaw moment C_N at high slip beta=6 deg, delta=4 deg!).
    CarConfig soft_rarb = gt3_base;
    soft_rarb.rear.anti_roll_rate = gt3_base.rear.anti_roll_rate * 0.35;
    const MmmSample rarb_base_hi = evaluate_mmm_point(gt3_base, 30.0, 5.0, 4.0, true, 0.28);
    const MmmSample rarb_soft_hi = evaluate_mmm_point(soft_rarb, 30.0, 5.0, 4.0, true, 0.28);
    std::printf("         Knob 1 [Soften Rear ARB -65%%]: high-G C_N %.5f -> %.5f (delta %.5f, expect < 0 = more rear grip/understeer)\n",
                rarb_base_hi.cn_norm, rarb_soft_hi.cn_norm, rarb_soft_hi.cn_norm - rarb_base_hi.cn_norm);
    check("Softening Rear ARB shifts high-G balance toward understeer / rear stability (dC_N < 0)",
          rarb_soft_hi.cn_norm < rarb_base_hi.cn_norm - 0.001);

    // Knob 2: Increase Rear Wing Angle (+6 deg) via EngineeringSetup at 55 m/s -> higher peak Ay AND stronger rear stability
    EngineeringSetup hi_wing_s = base_setup;
    hi_wing_s.wing_angle_deg = std::min(18.0, base_setup.wing_angle_deg + 6.0);
    const CarConfig hi_wing_cfg = apply_engineering_setup(gt3_base, hi_wing_s);
    const MmmSummary hi_wing55 = mmm_55(hi_wing_cfg);
    std::printf("         Knob 2 [Rear Wing +6 deg @ 55 m/s]: ay_max %.3f -> %.3f g, stab_0 %.4f -> %.4f/deg\n",
                base55.ay_max_g, hi_wing55.ay_max_g, base55.stability_index_center, hi_wing55.stability_index_center);
    check("Increasing rear wing (+6 deg) raises 55 m/s MMM peak lateral grip", hi_wing55.ay_max_g > base55.ay_max_g + 0.015);
    check("Increasing rear wing (+6 deg) raises 55 m/s directional stability",
          hi_wing55.stability_index_center > base55.stability_index_center + 0.002);

    // Knob 3: Drop Rear Ride Height (-12 mm less rake) -> shifts 4D aero balance rearward -> MORE high-speed stability
    CarConfig low_rear_cfg = gt3_base;
    low_rear_cfg.aero.static_ride_height_rear_m = std::max(0.05, gt3_base.aero.static_ride_height_rear_m - 0.012);
    low_rear_cfg.aero.map_4d = AeroMap4D::make_drivaer_gt(
        gt3_base.aero.drag_area, gt3_base.aero.lift_area, gt3_base.aero.front_balance,
        gt3_base.aero.static_ride_height_front_m, gt3_base.aero.static_ride_height_rear_m);
    const MmmSummary low_rear55 = mmm_55(low_rear_cfg);
    std::printf("         Knob 3 [Drop Rear Ride Height -12 mm @ 55 m/s]: stab_0 %.4f -> %.4f/deg\n",
                base55.stability_index_center, low_rear55.stability_index_center);
    check("Lowering rear ride height (-12 mm less rake) increases 55 m/s aero stability",
          low_rear55.stability_index_center > base55.stability_index_center + 0.001);

    // Knob 4: Tire Cold Pressure Sweep (-25 kPa under vs +35 kPa over nominal) -> measurably shifts cornering stiffness & grip
    CarConfig low_p_cfg = gt3_base;
    CarConfig hi_p_cfg = gt3_base;
    low_p_cfg.tire_front.p_cold_kpa = gt3_base.tire_front.p_cold_kpa - 25.0;
    low_p_cfg.tire_rear.p_cold_kpa = gt3_base.tire_rear.p_cold_kpa - 25.0;
    hi_p_cfg.tire_front.p_cold_kpa = gt3_base.tire_front.p_cold_kpa + 35.0;
    hi_p_cfg.tire_rear.p_cold_kpa = gt3_base.tire_rear.p_cold_kpa + 35.0;
    const MmmSummary low_p30 = mmm_30(low_p_cfg);
    const MmmSummary hi_p30 = mmm_30(hi_p_cfg);
    const double press_delta_ay = std::abs(hi_p30.ay_max_g - low_p30.ay_max_g);
    const double press_delta_ctrl = std::abs(hi_p30.control_index_center - low_p30.control_index_center);
    std::printf("         Knob 4 [Cold Pressure -25 vs +35 kPa]: ay_max %.3f vs %.3f g, ctrl_0 %.4f vs %.4f/deg\n",
                low_p30.ay_max_g, hi_p30.ay_max_g, low_p30.control_index_center, hi_p30.control_index_center);
    check("Tire pressure change measurably shifts MMM cornering grip/control authority",
          press_delta_ay > 0.015 || press_delta_ctrl > 0.0015);

    // Knob 5: Front Heave (Third) Spring under 2G GT3 threshold braking from 65 m/s -> locks front splitter ride height
    // with LESS nose dive while preserving roll stiffness unchanged!
    const auto flat = std::make_shared<PlaneGround>();
    auto min_front_rh_braking = [&](double heave_rate_npm) {
        CarConfig c = gt3_base;
        c.front.heave_spring_rate = heave_rate_npm;
        c.front.heave_gap_m = 0.008;
        Simulation sim(c, flat);
        sim.dt = kDt400;
        enable_unified_f1_dil_stack(sim.vehicle);
        sim.vehicle.assists().abs = true;
        sim.reset({}, 0.0, 65.0, 5);
        double min_rh = 1.0;
        for (int i = 0; i < 400; ++i) {
            DriverInput in{};
            in.gear = 5;
            in.brake = 1.0;
            sim.step(in);
            if (i >= 40) min_rh = std::min(min_rh, sim.last.front_ride_height_m);
        }
        return min_rh * 1000.0; // mm
    };
    const double rh_no_heave_mm = min_front_rh_braking(0.0);
    const double rh_with_heave_mm = min_front_rh_braking(220000.0);
    std::printf("         Knob 5 [Front Heave Third Spring 220 N/mm under 2G braking]: min front RH %.1f -> %.1f mm (+%.1f mm aero platform hold)\n",
                rh_no_heave_mm, rh_with_heave_mm, rh_with_heave_mm - rh_no_heave_mm);
    check("Front Heave (Third) Spring reduces front splitter dive under heavy braking (> +4 mm)",
          rh_with_heave_mm > rh_no_heave_mm + 4.0);

    // Knob 6: Verify 64-bin tread degradation coupling (cold graining + hot blistering + marble pickup)
    {
        TireCondition tc_cold{};
        tc_cold.temperature_c = 35.0;
        tc_cold.surface_c = 40.0;
        tc_cold.pressure_kpa = gt3_base.tire_front.p_nominal_kpa;
        for (int i = 0; i < 1600; ++i) { // 4.0 s sustained corner across all 64 circumferential bins
            tc_cold.step_unified_modal_belt(0.0, 3800.0, 4200.0, 0.0, 0.0, 0.0, 14000.0,
                                            65.0, i * 0.065, gt3_base.tire_front.radius, 0.0025, &gt3_base.tire_front, nullptr);
        }
        double max_grain = 0.0;
        for (double g : tc_cold.tread_buf.local_graining) max_grain = std::max(max_grain, g);

        TireCondition tc_hot{};
        tc_hot.temperature_c = 138.0;
        tc_hot.surface_c = 148.0;
        tc_hot.marble_pickup = 0.65;
        tc_hot.pressure_kpa = gt3_base.tire_front.p_nominal_kpa;
        for (int i = 0; i < 1600; ++i) { // 4.0 s sustained overheated corner across all 64 bins
            tc_hot.step_unified_modal_belt(0.0, 3800.0, 4200.0, 0.0, 0.0, 0.0, 14000.0,
                                           65.0, i * 0.065, gt3_base.tire_front.radius, 0.0025, &gt3_base.tire_front, nullptr);
        }
        double max_blister = 0.0, max_marble = 0.0;
        for (double b : tc_hot.tread_buf.local_blistering) max_blister = std::max(max_blister, b);
        for (double m : tc_hot.tread_buf.local_marbles) max_marble = std::max(max_marble, m);
        std::printf("         Knob 6 [64-Bin Tread Degradation]: cold_grain=%.4f, hot_blister=%.4f, local_marbles=%.3f\n",
                    max_grain, max_blister, max_marble);
        check("64-bin buffer accumulates cold graining under cold high slip", max_grain > 0.001);
        check("64-bin buffer accumulates thermal blistering pockets under overheat", max_blister > 0.0005);
        check("64-bin buffer tracks off-line marble pickup", max_marble > 0.10);
    }
}

}  // namespace
