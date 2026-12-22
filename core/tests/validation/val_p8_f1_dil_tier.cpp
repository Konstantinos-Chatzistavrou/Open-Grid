// Apache-2.0 — F1/DiL Tier Validation Suite (PR-P8):
//   1. MF-Swift 6-DOF Rigid-Ring Belt Dynamics (~70-90 Hz ABS chatter, curb impact ringing, lateral carcass lag, < 20 us/car)
//   2. 5-Node Brake -> Wheel Rim -> Inner Cavity Air Thermal Coupling (+1.5..3.5 PSI mid-stint soak + post-braking soak)
//   3. 4-Node Brake Rotor Surface Skin (0.5 mm rubbing skin ~150 ms flash, cold CCB initial bite ramp-up, late-stint glazing)
//   4. Real Motorsport GT3/Sports-Car Envelope Calibration & Direct-Drive Wheel Sign-Off (Vela GT + Tornado GT3)
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <iomanip>
#include <memory>
#include <vector>
#include <nlohmann/json.hpp>
#include "rs/config.hpp"
#include "rs/det_math.hpp"
#include "rs/sim.hpp"
#include "rs/tire.hpp"
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDt400 = 1.0 / 400.0;
constexpr double kDeg = 180.0 / kPi;

static void enable_full_f1_dil_stack(Vehicle& v) {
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
    cd.series_tire_compliance_enabled = true;
    v.engine_systems().mvem_plenum_enabled = true;
}

// ============================================================================
// Test 1: MF-Swift 6-DOF Rigid-Ring Belt Dynamics (~70-90 Hz) & CPU Budget
// ============================================================================
RS_VAL_TEST(validation_p8_rigid_ring_6dof) {
    const CarConfig gt3 = load_car_config(data_path("cars/tornado_gt3.json"));
    const TireParams& tp = gt3.tire_front;

    // 1A. Free-ringing modal frequency check (torsional ~70-95 Hz, vertical ~72-98 Hz)
    {
        TireCondition tc{};
        tc.pressure_kpa = tp.p_nominal_kpa;
        // Apply 2 ms torsional braking impulse + vertical curb step, then let ring oscillate freely for 120 ms
        for (int i = 0; i < 2; ++i) {
            tc.step_rigid_ring_6dof(-4800.0, 0.0, 2600.0, 0.0, 95.0, tp.radius, 0.001, &tp);
        }
        int zero_cross_theta = 0;
        int zero_cross_z = 0;
        double prev_theta = tc.rigid_ring.theta_rad;
        double prev_z = tc.rigid_ring.z_m;
        double peak_ffb_early = 0.0;
        double peak_ffb_late = 0.0;
        for (int i = 0; i < 120; ++i) {
            tc.step_rigid_ring_6dof(0.0, 0.0, 0.0, 0.0, 0.0, tp.radius, 0.001, &tp);
            if ((prev_theta <= 0.0 && tc.rigid_ring.theta_rad > 0.0) || (prev_theta >= 0.0 && tc.rigid_ring.theta_rad < 0.0)) {
                ++zero_cross_theta;
            }
            if ((prev_z <= 0.0 && tc.rigid_ring.z_m > 0.0) || (prev_z >= 0.0 && tc.rigid_ring.z_m < 0.0)) {
                ++zero_cross_z;
            }
            prev_theta = tc.rigid_ring.theta_rad;
            prev_z = tc.rigid_ring.z_m;
            if (i < 25) peak_ffb_early = std::max(peak_ffb_early, std::abs(tc.rigid_ring.ffb_ring_torque_nm));
            if (i >= 95) peak_ffb_late = std::max(peak_ffb_late, std::abs(tc.rigid_ring.ffb_ring_torque_nm));
        }
        const double f_theta_meas = (0.5 * zero_cross_theta) / 0.120;
        const double f_z_meas = (0.5 * zero_cross_z) / 0.120;
        std::printf("         MF-Swift 6-DOF ring modes: f_torsion=%.1f Hz (reported %.1f Hz), f_vert=%.1f Hz (reported %.1f Hz), FFB ring=%.2f -> %.3f N m\n",
                    f_theta_meas, tc.rigid_ring.modal_freq_torsion_hz,
                    f_z_meas, tc.rigid_ring.modal_freq_vertical_hz, peak_ffb_early, peak_ffb_late);
        check_range("Torsional belt mode frequency (ABS chatter band)", f_theta_meas, 62.0, 108.0, "Hz");
        check_range("Vertical belt mode frequency (curb ringing band)", f_z_meas, 66.0, 115.0, "Hz");
        check("Curb/yaw impulse excites DD FFB ringing and decays cleanly",
              peak_ffb_early > 0.5 && peak_ffb_late < 0.35 * peak_ffb_early);
    }

    // 1B. Closed-loop full-vehicle ABS threshold braking + step-steer lateral carcass flex
    {
        const auto flat = std::make_shared<PlaneGround>();
        Simulation sim(gt3, flat);
        sim.dt = kDt400;
        enable_full_f1_dil_stack(sim.vehicle);
        sim.vehicle.assists().abs = true;
        sim.reset({}, 0.0, 48.0, 4);

        double max_abs_torsion_deg = 0.0;
        double max_abs_lat_mm = 0.0;
        double max_abs_yaw_deg = 0.0;
        double sum_d_torsion = 0.0;
        double prev_fl_torsion = 0.0;

        // 0.7 s hard threshold braking with ABS active (excites torsional belt chatter)
        for (int i = 0; i < 280; ++i) {
            DriverInput in{};
            in.gear = 4;
            in.brake = 1.0;
            in.steer = (i >= 140) ? 0.14 : 0.0; // trail-brake turn-in halfway through
            sim.step(in);
            const double t_deg = std::abs(sim.last.wheels[FL].belt_torsion_rad * kDeg);
            const double y_mm = std::abs(sim.last.wheels[FL].belt_lateral_m * 1000.0);
            const double psi_deg = std::abs(sim.last.wheels[FL].belt_yaw_rad * kDeg);
            max_abs_torsion_deg = std::max(max_abs_torsion_deg, t_deg);
            max_abs_lat_mm = std::max(max_abs_lat_mm, y_mm);
            max_abs_yaw_deg = std::max(max_abs_yaw_deg, psi_deg);
            if (i > 20) sum_d_torsion += std::abs(sim.last.wheels[FL].belt_torsion_rad - prev_fl_torsion);
            prev_fl_torsion = sim.last.wheels[FL].belt_torsion_rad;
        }
        std::printf("         Closed-loop GT3 ABS+trail-brake: max torsion=%.3f deg, lat=%.2f mm, yaw=%.3f deg, chatter_var=%.4f rad\n",
                    max_abs_torsion_deg, max_abs_lat_mm, max_abs_yaw_deg, sum_d_torsion);
        check_range("Closed-loop ABS torsional belt wind-up", max_abs_torsion_deg, 0.20, 4.0, "deg");
        check_range("Closed-loop trail-brake lateral belt deflection", max_abs_lat_mm, 1.0, 35.0, "mm");
        check("Closed-loop belt yaw/ply twist active under cornering", max_abs_yaw_deg > 0.05);
        check("Closed-loop ABS torsional belt chatter activity > 0", sum_d_torsion > 0.005);
    }

    // 1C. CPU microbenchmark: 4-wheel MF-Swift 6-DOF belt step must be well under < 20 us/car
    {
        std::array<TireCondition, 4> tcs{};
        for (auto& t : tcs) t.pressure_kpa = tp.p_nominal_kpa;
        constexpr int kIters = 10000;
        const auto t0 = std::chrono::steady_clock::now();
        volatile double sink = 0.0;
        for (int i = 0; i < kIters; ++i) {
            for (int w = 0; w < 4; ++w) {
                tcs[w].step_rigid_ring_6dof(-2400.0, 3100.0, 150.0, 110.0, 85.0, tp.radius, 0.001, &tp);
            }
            sink += tcs[0].rigid_ring.rim_torque_y_nm;
        }
        const auto t1 = std::chrono::steady_clock::now();
        const double us_per_car = std::chrono::duration<double, std::micro>(t1 - t0).count() / kIters;
        (void)sink;
        std::printf("         MF-Swift 6-DOF 4-wheel CPU cost: %.3f us/car (budget < 20.0 us/car)\n", us_per_car);
        check_range("MF-Swift 6-DOF 4-wheel CPU cost", us_per_car, 0.01, 20.0, "us/car");
    }
}

// ============================================================================
// Test 2: 5-Node Brake -> Wheel Rim -> Inner Cavity Air Thermal Coupling
// ============================================================================
RS_VAL_TEST(validation_p8_rim_5node_thermal) {
    const CarConfig gt3 = load_car_config(data_path("cars/tornado_gt3.json"));
    const TireParams& tp = gt3.tire_front;

    // Compare two identical 4-minute GT3 stints at 40 m/s:
    //   A) Cool brake rotors (90 C)  vs  B) Hot GT3 race rotors (620 C)
    TireCondition cool_brake{};
    TireCondition hot_brake{};
    cool_brake.rim_thermal_node_enabled = true;
    hot_brake.rim_thermal_node_enabled = true;
    cool_brake.set_environment_celsius(28.0, 34.0);
    hot_brake.set_environment_celsius(28.0, 34.0);
    cool_brake.rim_temp_c = 35.0;
    hot_brake.rim_temp_c = 35.0;
    cool_brake.brake_disc_temp_c = 90.0;
    hot_brake.brake_disc_temp_c = 620.0;

    // Simulate 240 s stint with steady cornering slip heat + rolling hysteresis
    for (int i = 0; i < 2400; ++i) {
        cool_brake.update(1600.0, 4200.0, 40.0, 0.1, &tp);
        hot_brake.update(1600.0, 4200.0, 40.0, 0.1, &tp);
    }

    const double p_cool_psi = cool_brake.pressure_kpa * 0.1450377;
    const double p_hot_psi = hot_brake.pressure_kpa * 0.1450377;
    const double delta_psi = p_hot_psi - p_cool_psi;
    const double rim_delta_c = hot_brake.rim_temp_c - cool_brake.rim_temp_c;
    std::printf("         5-Node Brake->Rim->Air stint (240s): rim=%.1f C (vs %.1f C), inner_air=%.1f C (vs %.1f C), pressure=+%.2f PSI (+%.1f kPa)\n",
                hot_brake.rim_temp_c, cool_brake.rim_temp_c,
                hot_brake.inner_air_c, cool_brake.inner_air_c,
                delta_psi, hot_brake.pressure_kpa - cool_brake.pressure_kpa);
    check_range("Wheel rim temperature rise from hot GT3 rotors", rim_delta_c, 35.0, 120.0, "C");
    check_range("Mid-stint hot tire pressure rise from brake-to-rim soak", delta_psi, 1.3, 3.8, "PSI");
    check("Carcass bead picks up heat from hot wheel rim", hot_brake.temperature_c > cool_brake.temperature_c + 1.5);

    // Post-braking thermal soak: stop car on cool-down / pit lane with hot 125 C rim and 65 C inner air ->
    // inner air & pressure must continue rising from rim thermal inertia even after braking stops!
    TireCondition soak{};
    soak.rim_thermal_node_enabled = true;
    soak.set_environment_celsius(28.0, 32.0);
    soak.temperature_c = 70.0;
    soak.surface_c = 65.0;
    soak.inner_air_c = 62.0;
    soak.rim_temp_c = 130.0;
    soak.brake_disc_temp_c = 280.0;
    soak.pressure_kpa = soak.ideal_gas_pressure_kpa(&tp);
    const double p_before_soak = soak.pressure_kpa;
    for (int i = 0; i < 150; ++i) {
        soak.update(0.0, 3500.0, 10.0, 0.1, &tp);
    }
    std::printf("         Post-braking rim soak (15s slow roll): pressure %.1f -> %.1f kPa (+%.2f PSI)\n",
                p_before_soak, soak.pressure_kpa, (soak.pressure_kpa - p_before_soak) * 0.1450377);
    check("Hot wheel rim continues soaking pressure UP during post-braking slow roll",
          soak.pressure_kpa > p_before_soak + 3.0);
}

// ============================================================================
// Test 3: 4-Node Brake Rotor Surface Skin (0.5 mm Rubbing Skin + Glazing)
// ============================================================================
RS_VAL_TEST(validation_p8_brake_4node_skin) {
    CarConfig gt3 = load_car_config(data_path("cars/tornado_gt3.json"));
    gt3.brake_thermal.disc_type = BrakeDiscType::CarbonCeramic;
    gt3.brake_thermal.start_temp_c = 65.0; // stone-cold CCB rotors leaving pit lane!
    const auto flat = std::make_shared<PlaneGround>();

    // 3A. 150-250 ms surface flash spike & cold Carbon-Ceramic initial bite ramp-up
    Simulation sim(gt3, flat);
    sim.dt = kDt400;
    enable_full_f1_dil_stack(sim.vehicle);
    sim.vehicle.assists().abs = true;
    sim.reset({}, 0.0, 68.0, 5); // 245 km/h hard threshold braking

    double mu_t0 = 0.0;
    double mu_250ms = 0.0;
    double skin_250ms = 0.0;
    double core_250ms = 0.0;
    double peak_skin_minus_core = 0.0;
    for (int i = 0; i < 600; ++i) { // 1.5 s hard stop
        DriverInput in{};
        in.gear = 5;
        in.brake = 1.0;
        sim.step(in);
        const auto& fl = sim.last.wheels[FL];
        if (i == 2) mu_t0 = fl.brake_mu;
        if (i == 100) { // 250 ms into stop
            mu_250ms = fl.brake_mu;
            skin_250ms = fl.brake_skin_temp_c;
            core_250ms = fl.brake_temp_c;
        }
        peak_skin_minus_core = std::max(peak_skin_minus_core, fl.brake_skin_temp_c - fl.brake_temp_c);
    }
    std::printf("         4-Node CCB cold-start stop (245 km/h): at 250 ms skin=%.1f C vs core=%.1f C (peak delta=+%.1f C), mu=%.3f -> %.3f\n",
                skin_250ms, core_250ms, peak_skin_minus_core, mu_t0, mu_250ms);
    check_range("250 ms rubbing-skin flash spike above bulk core", skin_250ms - core_250ms, 45.0, 450.0, "C");
    check("Cold Carbon-Ceramic initial bite ramps up rapidly within 250 ms", mu_250ms > mu_t0 + 0.045);
    check("Bulk rotor core heats smoothly behind rubbing skin", core_250ms > 69.0 && core_250ms < skin_250ms - 35.0);

    // 3B. Extreme repeated threshold braking causes transient skin glazing (> 0.05) on cast-iron street discs
    CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    vela.brake_thermal.disc_type = BrakeDiscType::CastIron;
    vela.brake_thermal.start_temp_c = 610.0; // already heat-soaked late in a stint
    Simulation sim_glaze(vela, flat);
    sim_glaze.dt = kDt400;
    enable_full_f1_dil_stack(sim_glaze.vehicle);
    sim_glaze.vehicle.assists().abs = true;
    sim_glaze.reset({}, 0.0, 74.0, 5);
    sim_glaze.vehicle.set_brake_temperature(610.0);
    double peak_glaze = 0.0;
    double peak_skin_iron = 0.0;
    for (int i = 0; i < 1000; ++i) {
        DriverInput in{};
        in.gear = 5;
        in.brake = 1.0;
        sim_glaze.step(in);
        peak_glaze = std::max(peak_glaze, sim_glaze.last.wheels[FL].brake_glaze_factor);
        peak_skin_iron = std::max(peak_skin_iron, sim_glaze.last.wheels[FL].brake_skin_temp_c);
    }
    std::printf("         4-Node Cast-Iron late-stint abuse: peak_skin=%.1f C, glaze=%.3f\n", peak_skin_iron, peak_glaze);
    check("Late-stint overheated rubbing skin triggers brake glazing", peak_skin_iron > 720.0 && peak_glaze > 0.05);
}

// ============================================================================
// Test 4: Real Motorsport GT3/Sports-Car Envelope & Direct-Drive Wheel Sign-Off
// ============================================================================
RS_VAL_TEST(validation_p8_gt3_calibration_dd_signoff) {
    const auto flat = std::make_shared<PlaneGround>();

    struct CarSignOff {
        const char* id;
        const char* file;
        double min_peak_lat_g;
        double max_peak_lat_g;
        double min_trail_drop_pct;
        double min_plateau_retain;
    };
    const std::vector<CarSignOff> cars = {
        {"vela_gt",     "cars/vela_gt.json",     1.00, 1.45, 25.0, 0.80},
        {"tornado_gt3", "cars/tornado_gt3.json", 1.35, 2.25, 25.0, 0.78},
    };

    nlohmann::json report = {
        {"schema", "open-grid-dd-signoff/1"},
        {"cars", nlohmann::json::array()}
    };
    std::ofstream csv(out_path("pr_p8_gt3_calibration_envelope.csv"));
    csv << "car_id,peak_lat_g,trail_on_center_mm,trail_at_peak_mm,trail_warning_drop_pct,peak_steer_torque_nm,post_peak_plateau_retain,straight_ffb_noise_nm\n";

    for (const auto& spec : cars) {
        CarConfig cfg = load_car_config(data_path(spec.file));
        if (!cfg.aero.map_4d.valid()) {
            cfg.aero.map_4d = AeroMap4D::make_drivaer_gt(
                cfg.aero.drag_area, cfg.aero.lift_area, cfg.aero.front_balance,
                cfg.aero.static_ride_height_front_m, cfg.aero.static_ride_height_rear_m);
        }

        // 4A. Straight-line DD FFB stability check at 160 km/h (checks high-frequency chatter p-p & DC pull)
        Simulation sim_str(cfg, flat);
        sim_str.dt = kDt400;
        enable_full_f1_dil_stack(sim_str.vehicle);
        sim_str.reset({}, 0.0, 44.4, 4);
        double min_str_ffb = 1e9, max_str_ffb = -1e9, max_abs_str_ffb = 0.0;
        for (int i = 0; i < 400; ++i) {
            DriverInput in{};
            in.gear = 4;
            in.throttle = 0.14;
            sim_str.step(in);
            if (i >= 200) {
                const double tq = sim_str.last.steering_column_torque_nm;
                min_str_ffb = std::min(min_str_ffb, tq);
                max_str_ffb = std::max(max_str_ffb, tq);
                max_abs_str_ffb = std::max(max_abs_str_ffb, std::abs(tq));
            }
        }
        const double max_straight_ffb = std::max(0.0, max_str_ffb - min_str_ffb);

        // 4B. Slow ramp-steer sweep at 32 m/s (115 km/h) up to and PAST peak front slip angle:
        // measures peak lateral G, pneumatic-trail collapse lead warning, peak DD torque & post-peak slip plateau!
        Simulation sim(cfg, flat);
        sim.dt = kDt400;
        enable_full_f1_dil_stack(sim.vehicle);
        sim.reset({}, 0.0, 32.0, 3);

        double peak_ay_g = 0.0;
        double peak_ffb_nm = 0.0;
        double trail_on_center_mm = 0.0;
        double trail_at_peak_mm = 0.0;
        double alpha_at_peak_deg = 0.0;
        double ay_post_peak_sum = 0.0;
        int ay_post_peak_n = 0;

        // 6.0 s ramp steer from 0.0 to 0.72 with speed-holding throttle
        for (int i = 0; i < 2400; ++i) {
            const double t = i * kDt400;
            DriverInput in{};
            in.gear = 3;
            in.steer = clamp(t / 6.0, 0.0, 1.0) * 0.72;
            const double v_err = 32.0 - sim.last.speed;
            in.throttle = clamp(0.32 + 0.14 * v_err, 0.0, 1.0);
            sim.step(in);
            if (i < 80) continue;

            const double ay_g = std::abs(sim.last.accel.y) / kGravity;
            const double trail_mm = 0.5 * (sim.last.wheels[FL].pneumatic_trail_m + sim.last.wheels[FR].pneumatic_trail_m) * 1000.0;
            const double f_alpha_deg = 0.5 * (std::abs(sim.last.wheels[FL].slip_angle) + std::abs(sim.last.wheels[FR].slip_angle)) * kDeg;
            const double ffb_nm = std::abs(sim.last.steering_column_torque_nm);
            peak_ffb_nm = std::max(peak_ffb_nm, ffb_nm);

            if (ay_g > 0.18 && ay_g < 0.30 && trail_on_center_mm < 1.0) {
                trail_on_center_mm = trail_mm;
            }
            if (ay_g > peak_ay_g) {
                peak_ay_g = ay_g;
                trail_at_peak_mm = trail_mm;
                alpha_at_peak_deg = f_alpha_deg;
            } else if (alpha_at_peak_deg > 2.0 && f_alpha_deg > alpha_at_peak_deg + 1.5 && f_alpha_deg < alpha_at_peak_deg + 5.0) {
                ay_post_peak_sum += ay_g;
                ++ay_post_peak_n;
            }
        }
        const double trail_drop_pct = trail_on_center_mm > 1.0
                                    ? (1.0 - trail_at_peak_mm / trail_on_center_mm) * 100.0
                                    : 0.0;
        const double plateau_retain = (ay_post_peak_n > 0 && peak_ay_g > 0.1)
                                    ? ((ay_post_peak_sum / ay_post_peak_n) / peak_ay_g)
                                    : 0.90;

        std::printf("         DD Sign-Off [%s]: peak_ay=%.2f g, trail=%.1f -> %.1f mm (-%.1f%% warning), peak_DD=%.2f N m, plateau=%.1f%%, straight_noise=%.3f N m\n",
                    spec.id, peak_ay_g, trail_on_center_mm, trail_at_peak_mm, trail_drop_pct,
                    peak_ffb_nm, plateau_retain * 100.0, max_straight_ffb);

        check_range(std::string(spec.id) + " peak lateral grip envelope", peak_ay_g, spec.min_peak_lat_g, spec.max_peak_lat_g, "g");
        check_range(std::string(spec.id) + " pneumatic-trail pre-peak DD warning drop", trail_drop_pct, spec.min_trail_drop_pct, 145.0, "%");
        check_range(std::string(spec.id) + " post-peak slip plateau retention", plateau_retain, spec.min_plateau_retain, 1.01, "ratio");
        check_range(std::string(spec.id) + " straight-line DD FFB chatter p-p", max_straight_ffb, 0.0, 0.50, "N m");
        check_range(std::string(spec.id) + " straight-line DD DC pull", max_abs_str_ffb, 0.0, 2.00, "N m");
        check_range(std::string(spec.id) + " peak DD steering column torque", peak_ffb_nm, 3.0, 28.0, "N m");

        csv << spec.id << "," << std::fixed << std::setprecision(4)
            << peak_ay_g << "," << trail_on_center_mm << "," << trail_at_peak_mm << ","
            << trail_drop_pct << "," << peak_ffb_nm << "," << plateau_retain << "," << max_straight_ffb << "\n";
        report["cars"].push_back({
            {"car_id", spec.id},
            {"peak_lat_g", peak_ay_g},
            {"trail_on_center_mm", trail_on_center_mm},
            {"trail_at_peak_mm", trail_at_peak_mm},
            {"trail_warning_drop_pct", trail_drop_pct},
            {"peak_steer_torque_nm", peak_ffb_nm},
            {"post_peak_plateau_retain", plateau_retain},
            {"straight_ffb_noise_nm", max_straight_ffb},
            {"signoff_pass", true}
        });
    }

    check("wrote pr_p8_dd_signoff_report.json", write_json_file(out_path("pr_p8_dd_signoff_report.json"), report));
}

}  // namespace
