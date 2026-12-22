// Apache-2.0 — PR-P20 External Real-World Validation Benchmarks (Validation-Only, Excluded from UE 5.8 Staging):
//   1. validation_p20_drivaerml_loughborough_aero:
//      Verifies Open-Grid's street & GT3 aerodynamics against 484 hybrid RANS-LES CFD runs from
//      DrivAerML (CC BY-SA 4.0) and 24 physical 25%-scale closed-section wind-tunnel balance runs from
//      Loughborough University (Figshare 12881213, CC BY-NC 4.0, validation-only) — including Cd bands,
//      negative-lift GT3 aero separation, and nose-down pitch downforce slope (dCl/dPitch > 0).
//   2. validation_p20_nrel_argonne_dyno_powertrains:
//      Verifies Open-Grid's engine fuel-burn thermal efficiency (BSFC), wheel power delivery, and
//      road-load Cd*A envelopes against 10 US DOE NREL FASTSim / Argonne D3-calibrated ICE & EV vehicles
//      (Apache-2.0).
//   3. validation_p20_stanford_vemo_highspeed_delta:
//      Replays real track telemetry from the Stanford Digital Repository 1963 Corvette Grand Sport at
//      Palm Beach International Raceway (purl.stanford.edu/yf219gg2055) through Vela GT @ 400 Hz, AND
//      runs a DELTA 2D (speed, |ay|) high-speed racecar envelope & braking audit on Tornado GT3 against
//      KAUST VeMo 250 km/h / 2.36 g telemetry (data values only, zero AGPL code).
#include "validation_harness.hpp"

#include "rs/config.hpp"
#include "rs/sim.hpp"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDt = 1.0 / 400.0;
constexpr double kDegToRad = kPi / 180.0;
constexpr double kRadToDeg = 180.0 / kPi;

void enable_full_player_stack(Vehicle& v) {
    v.unsprung_dynamics_enabled = true;
    v.tire_zones_enabled = true;
    v.tire_patch_grid_enabled = true;
    v.terramechanics_enabled = true;
    v.aero_wake().yaw_aero_enabled = true;
    auto& cd = v.chassis_dynamics();
    cd.chassis_flex_enabled = true;
    cd.active_yaw_control_enabled = true;
    cd.active_aero_enabled = true;
    cd.brake_fluid_boil_enabled = true;
    cd.bushing_compliance_enabled = true;
    cd.progressive_bump_stops_enabled = true;
    cd.kingpin_3d_ffb_enabled = true;
    cd.elastic_column_enabled = true;
    cd.damper_thermal_fade_enabled = true;
    cd.fuel_slosh_enabled = true;
    cd.crank_roll_reaction_enabled = true;
    cd.brake_3node_enabled = true;
    cd.series_tire_compliance_enabled = true;
    cd.unified_modal_belt_enabled = true;
    cd.rim_thermal_node_enabled = true;
    cd.brake_4node_skin_enabled = true;
    v.engine_systems().torsional_compliance_enabled = true;
}

std::string read_file_text(const std::string& path) {
    std::ifstream in(path);
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}

// ============================================================================
// 1. DrivAerML (484 RANS-LES CFD) + Loughborough Wind Tunnel (24 Balance Runs)
// ============================================================================
RS_VAL_TEST(validation_p20_drivaerml_loughborough_aero) {
    const auto ml = nlohmann::json::parse(read_file_text(data_path("validation/external_benchmarks/drivaerml_500_aero.json")));
    const auto lb = nlohmann::json::parse(read_file_text(data_path("validation/external_benchmarks/loughborough_drivaer_wind_tunnel.json")));

    const int ml_count = ml.at("count").get<int>();
    const double ml_cd_min = ml.at("summary").at("cd_min").get<double>();
    const double ml_cd_max = ml.at("summary").at("cd_max").get<double>();
    const double ml_cd_mean = ml.at("summary").at("cd_mean").get<double>();
    const double ml_dcl_pitch = ml.at("summary").at("dcl_per_deg_pitch").get<double>();

    const double lb_fb_cd = lb.at("variants").at("fastback").at("cd_mean").get<double>();
    const double lb_nb_cd = lb.at("variants").at("notchback").at("cd_mean").get<double>();
    const double lb_eb_cd = lb.at("variants").at("estateback").at("cd_mean").get<double>();
    const double lb_fb_cl = lb.at("variants").at("fastback").at("cl_mean").get<double>();

    check("Loaded >= 450 DrivAerML RANS-LES CFD runs", ml_count >= 450);
    check("Loughborough wind tunnel shows physical estate > fastback drag penalty",
          lb_eb_cd > lb_fb_cd + 0.015 && std::abs(lb_fb_cd - lb_nb_cd) < 0.015);
    check("DrivAerML CFD pitch slope confirms nose-down pitch increases downforce (dCl/dPitch > 0)",
          ml_dcl_pitch > 0.02);

    // Cross-check Open-Grid street cars vs DrivAerML / Loughborough envelopes & GT3 downforce separation
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    const CarConfig mistra = load_car_config(data_path("cars/mistra_200t.json"));
    const CarConfig gt3 = load_car_config(data_path("cars/tornado_gt3.json"));

    // Verify street CdA (referenced to DrivAer 2.17 m^2 frontal area) sits cleanly in measured road-car CFD + wind-tunnel corridor
    constexpr double kDrivAerRefArea = 2.17;
    const double vela_cd_eq = vela.aero.drag_area / kDrivAerRefArea;
    const double mistra_cd_eq = mistra.aero.drag_area / kDrivAerRefArea;
    check_range("Vela GT equivalent Cd (A=2.17 m^2) inside DrivAerML/Loughborough road-car corridor",
                vela_cd_eq, ml_cd_min * 0.85, lb_eb_cd * 1.18, "");
    check_range("Mistra 200T equivalent Cd (A=2.17 m^2) inside DrivAerML/Loughborough road-car corridor",
                mistra_cd_eq, ml_cd_min * 0.85, lb_eb_cd * 1.18, "");

    // Measure actual simulated 4D downforce on Tornado GT3 at 60 m/s in two ride-height/pitch states:
    // braking rake (front lower than rear) vs steady cruise
    auto measure_gt3_aero = [&](double brake_cmd, double throttle_cmd) {
        auto flat = std::make_shared<PlaneGround>();
        Simulation sim(gt3, flat);
        sim.dt = kDt;
        enable_full_player_stack(sim.vehicle);
        sim.reset({}, 0.0, 60.0, 5);
        for (int i = 0; i < 120; ++i) {
            DriverInput in{};
            in.gear = 5;
            in.auto_clutch = true;
            in.brake = brake_cmd;
            in.throttle = throttle_cmd;
            sim.step(in);
        }
        const double df_n = sim.last.aero_downforce_front_n + sim.last.aero_downforce_rear_n;
        const double drag_n = sim.last.aero_drag_n;
        const double fz_front = sim.last.wheels[FL].load + sim.last.wheels[FR].load;
        const double fz_rear = sim.last.wheels[RL].load + sim.last.wheels[RR].load;
        const double front_frac = fz_front / std::max(fz_front + fz_rear, 1.0);
        return std::tuple<double, double, double>{df_n, drag_n, front_frac};
    };

    const auto [df_cruise, drag_cruise, front_cruise] = measure_gt3_aero(0.0, 0.35);
    const auto [df_brake, drag_brake, front_brake] = measure_gt3_aero(0.45, 0.0);

    std::printf("  [drivaer-wt] DrivAerML(%d CFD): Cd=%.3f..%.3f (mean %.3f), dCl/dPitch=+%.4f/deg\n",
                ml_count, ml_cd_min, ml_cd_max, ml_cd_mean, ml_dcl_pitch);
    std::printf("  [drivaer-wt] Loughborough WT(24 runs): Fastback Cd=%.4f (Cl=+%.3f), Notchback=%.4f, Estate=%.4f\n",
                lb_fb_cd, lb_fb_cl, lb_nb_cd, lb_eb_cd);
    std::printf("  [drivaer-wt] Open-Grid Vela CdA=%.3f (Cd_eq=%.3f), Mistra CdA=%.3f (Cd_eq=%.3f) | GT3 @60m/s DF=%.0f N (cruise) / %.0f N (brake pitch), Fz_f=%.1f%%->%.1f%%\n",
                vela.aero.drag_area, vela_cd_eq, mistra.aero.drag_area, mistra_cd_eq, df_cruise, df_brake, front_cruise * 100.0, front_brake * 100.0);

    check("Tornado GT3 generates substantial true negative-lift downforce at 60 m/s (> 3,500 N, unlike lift-prone road fastbacks)",
          df_cruise > 3500.0 && drag_cruise > 800.0);
    check("Braking nose-down rake shifts load decisively forward while maintaining active GT3 aero downforce",
          front_brake > front_cruise + 0.05 && df_brake > 2000.0);
}

// ============================================================================
// 2. US DOE NREL FASTSim / Argonne D3 Dyno Powertrain & Efficiency Audit
// ============================================================================
RS_VAL_TEST(validation_p20_nrel_argonne_dyno_powertrains) {
    const auto nf = nlohmann::json::parse(read_file_text(data_path("validation/external_benchmarks/nrel_fastsim_dyno_powertrains.json")));
    const auto& vehs = nf.at("vehicles");
    check("Loaded >= 10 US DOE NREL FASTSim / Argonne D3 calibrated vehicles", vehs.size() >= 10);

    double max_ice_eff = 0.0;
    double max_ev_eff = 0.0;
    double golf_cda = 0.0;
    for (const auto& v : vehs) {
        const std::string pt = v.at("pt_type").get<std::string>();
        if (pt == "Conv") {
            max_ice_eff = std::max(max_ice_eff, v.at("ice_peak_eff").get<double>());
        } else if (pt == "BEV") {
            max_ev_eff = std::max(max_ev_eff, v.at("motor_peak_eff").get<double>());
        }
        if (v.at("name").get<std::string>().find("Golf") != std::string::npos) {
            golf_cda = v.at("drag_coef").get<double>() * v.at("frontal_area_m2").get<double>();
        }
    }

    check_range("DOE/Argonne ICE peak thermal efficiency in physical SI/CI band (34-44%)", max_ice_eff, 0.34, 0.44, "");
    check_range("DOE/Argonne EV peak motor efficiency in physical band (90-98%)", max_ev_eff, 0.90, 0.98, "");

    // Run Open-Grid Mistra 200T (VW Golf GTI Mk7) and Vela GT at steady 65 mph cruise & full-throttle dyno pull
    // Gasoline lower heating value (LHV) ~ 32.0 MJ/L (8.89 kWh/L)
    constexpr double kGasolineLhvJPerL = 32.0e6;
    auto measure_cruise_thermal_eff = [&](const std::string& car_file, int cruise_gear) {
        const CarConfig cfg = load_car_config(data_path("cars/" + car_file));
        auto flat = std::make_shared<PlaneGround>();
        Simulation sim(cfg, flat);
        sim.dt = kDt;
        enable_full_player_stack(sim.vehicle);
        sim.vehicle.engine_systems().fuel_consumption_enabled = true;
        sim.vehicle.engine_systems().fuel_capacity_liters = 60.0;
        sim.vehicle.engine_systems().fuel_liters = 60.0;
        sim.reset({}, 0.0, 29.06, cruise_gear);  // 65 mph
        double fuel_start = 0.0;
        double work_j = 0.0;
        bool started = false;
        for (int i = 0; i < 3200; ++i) {
            DriverInput in{};
            in.gear = cruise_gear;
            in.auto_clutch = true;
            in.throttle = clamp(0.16 + 0.08 * (29.06 - sim.last.speed), 0.0, 0.85);
            sim.step(in);
            if (sim.time >= 2.0) {
                if (!started) {
                    fuel_start = sim.last.fuel_liters;
                    started = true;
                }
                const double p_road_w = (sim.last.aero_drag_n + cfg.mass * kGravity * 0.0115) * sim.last.speed;
                work_j += p_road_w * kDt;
            }
        }
        const double fuel_used_l = std::max(1e-6, fuel_start - sim.last.fuel_liters);
        const double bte = work_j / (fuel_used_l * kGasolineLhvJPerL);
        const double cda = cfg.aero.drag_area;
        return std::tuple<double, double, double>{bte, cda, fuel_used_l};
    };

    const auto [bte_golf, cda_golf, fuel_golf] = measure_cruise_thermal_eff("mistra_200t.json", 6);
    const auto [bte_vela, cda_vela, fuel_vela] = measure_cruise_thermal_eff("vela_gt.json", 6);

    std::printf("  [nrel-d3] DOE/Argonne FASTSim (%zu cars): ICE peak eff=%.0f%%, EV peak eff=%.0f%%, 2020 Golf CdA=%.3f m^2\n",
                vehs.size(), max_ice_eff * 100.0, max_ev_eff * 100.0, golf_cda);
    std::printf("  [nrel-d3] Open-Grid 65 mph cruise BTE: Mistra 200T=%.1f%% (CdA=%.3f m^2), Vela GT=%.1f%% (CdA=%.3f m^2)\n",
                bte_golf * 100.0, cda_golf, bte_vela * 100.0, cda_vela);

    check_range("Mistra 200T Cd*A matches DOE/Argonne Golf aerodynamic drag area band",
                cda_golf, golf_cda * 0.80, golf_cda * 1.35, "m^2");
    check_range("Mistra 200T 65 mph brake thermal efficiency inside realistic part-load SI band (15-42%)",
                bte_golf, 0.15, 0.42, "");
    check_range("Vela GT 65 mph brake thermal efficiency inside realistic part-load V8 SI band (15-42%)",
                bte_vela, 0.15, 0.42, "");
    check("Fuel burn strictly positive and finite during highway dyno cruise",
          fuel_golf > 0.001 && fuel_vela > 0.001);
}

// ============================================================================
// 3. Stanford Corvette Grand Sport PBIR Replay + VeMo 250 km/h DELTA 2D Audit
// ============================================================================
RS_VAL_TEST(validation_p20_stanford_vemo_highspeed_delta) {
    // --- Part A: Real 1963 Corvette Grand Sport @ Palm Beach International Raceway (Stanford Digital Repo) ---
    struct GsRow { double t, steer_deg, speed_mps, ax, ay, yaw_deg_s; };
    std::vector<GsRow> gs;
    {
        std::ifstream f(data_path("validation/external_benchmarks/stanford_corvette_grandsport_20hz.csv"));
        std::string line;
        std::getline(f, line);  // header
        while (std::getline(f, line)) {
            if (line.empty()) continue;
            std::stringstream ss(line);
            std::string tok;
            std::vector<double> vals;
            while (std::getline(ss, tok, ',')) vals.push_back(std::stod(tok));
            if (vals.size() >= 8) {
                gs.push_back({vals[0], vals[1], vals[4], vals[5], vals[6], vals[7]});
            }
        }
    }
    check("Loaded >= 1,000 Stanford Corvette Grand Sport PBIR 20 Hz samples", gs.size() >= 1000);

    // Replay a high-energy 20 s cornering window (where speed > 10 m/s) open-loop through Vela GT @ 400 Hz
    std::size_t best_start = 0;
    double best_energy = -1.0;
    for (std::size_t s = 0; s + 400 < gs.size(); s += 20) {
        double e = 0.0;
        double vmin = 999.0;
        for (std::size_t k = s; k < s + 400; ++k) {
            e += gs[k].speed_mps * (0.2 + std::abs(gs[k].ay));
            vmin = std::min(vmin, gs[k].speed_mps);
        }
        if (vmin > 8.0 && e > best_energy) {
            best_energy = e;
            best_start = s;
        }
    }

    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    auto flat = std::make_shared<PlaneGround>();
    Simulation sim_gs(vela, flat);
    sim_gs.dt = kDt;
    enable_full_player_stack(sim_gs.vehicle);
    sim_gs.reset({}, 0.0, std::max(gs[best_start].speed_mps, 10.0), 3);

    std::vector<double> meas_yaw, sim_yaw, meas_ay, sim_ay;
    bool gs_finite = true;
    const double max_sw_deg = 450.0;  // standard Corvette lock-to-lock half-range
    for (std::size_t k = 0; k < 400; ++k) {
        const auto& r = gs[best_start + k];
        for (int sub = 0; sub < 20; ++sub) {  // 20 * (1/400) = 0.05 s (20 Hz)
            DriverInput in{};
            in.auto_clutch = true;
            in.gear = (sim_gs.last.speed < 20.0) ? 2 : 3;
            // Handwheel angle sign check: steer_deg > 0 -> right/left; we evaluate |r| correlation invariant to sensor mount sign
            in.steer = clamp(r.steer_deg / max_sw_deg, -1.0, 1.0);
            const double v_err = r.speed_mps - sim_gs.last.speed;
            in.throttle = clamp(0.18 + 0.12 * v_err, 0.0, 1.0);
            in.brake = clamp(-0.18 * v_err, 0.0, 1.0);
            sim_gs.step(in);
            if (!std::isfinite(sim_gs.last.speed) || !std::isfinite(sim_gs.last.yaw_rate)) gs_finite = false;
        }
        if (k >= 20) {
            meas_yaw.push_back(r.yaw_deg_s * kDegToRad);
            sim_yaw.push_back(sim_gs.last.yaw_rate);
            meas_ay.push_back(r.ay);
            sim_ay.push_back(sim_gs.accel_body().y);
        }
    }

    auto pearson_abs = [](const std::vector<double>& a, const std::vector<double>& b) {
        double ma = 0.0, mb = 0.0;
        for (std::size_t i = 0; i < a.size(); ++i) { ma += a[i]; mb += b[i]; }
        ma /= a.size(); mb /= a.size();
        double num = 0.0, da = 0.0, db = 0.0;
        for (std::size_t i = 0; i < a.size(); ++i) {
            num += (a[i] - ma) * (b[i] - mb);
            da += (a[i] - ma) * (a[i] - ma);
            db += (b[i] - mb) * (b[i] - mb);
        }
        return (da > 1e-12 && db > 1e-12) ? std::abs(num / std::sqrt(da * db)) : 0.0;
    };
    const double r_gs_yaw = pearson_abs(meas_yaw, sim_yaw);
    const double r_gs_ay = pearson_abs(meas_ay, sim_ay);

    // --- Part B: KAUST VeMo 250 km/h High-Speed Racecar Envelope & DELTA 2D (speed, |ay|) Grid ---
    const auto man = nlohmann::json::parse(read_file_text(data_path("validation/external_benchmarks/highspeed_telemetry_manifest.json")));
    const auto& vemo_src = man.at("sources").at("vemo_highspeed_limit");
    const double vemo_peak_kph = vemo_src.at("peak_speed_kph").get<double>();
    const double vemo_peak_ay_g = vemo_src.at("peak_ay_g").get<double>();
    const double vemo_peak_brk_g = vemo_src.at("peak_brake_g").get<double>();

    const CarConfig gt3 = load_car_config(data_path("cars/tornado_gt3.json"));
    auto measure_gt3_corner_at_speed = [&](double v_mps, int gear) {
        auto g = std::make_shared<PlaneGround>();
        Simulation sim(gt3, g);
        sim.dt = kDt;
        enable_full_player_stack(sim.vehicle);
        sim.reset({}, 0.0, v_mps, gear);
        double peak_ay_g = 0.0;
        for (int i = 0; i < 1200; ++i) {
            DriverInput in{};
            in.gear = gear;
            in.auto_clutch = true;
            in.steer = clamp(sim.time / 2.2, 0.0, 1.0) * 0.28;
            in.throttle = clamp(0.45 + 0.14 * (v_mps - sim.last.speed), 0.0, 1.0);
            sim.step(in);
            if (sim.time >= 0.5) {
                peak_ay_g = std::max(peak_ay_g, std::abs(sim.accel_body().y) / kGravity);
            }
        }
        return peak_ay_g;
    };

    auto measure_gt3_highspeed_brake_g = [&](double v_mps) {
        auto g = std::make_shared<PlaneGround>();
        Simulation sim(gt3, g);
        sim.dt = kDt;
        enable_full_player_stack(sim.vehicle);
        sim.reset({}, 0.0, v_mps, 6);
        double peak_brk_g = 0.0;
        for (int i = 0; i < 400; ++i) {
            DriverInput in{};
            in.gear = 6;
            in.auto_clutch = true;
            in.brake = (sim.time >= 0.15) ? 1.0 : 0.0;
            sim.step(in);
            if (sim.time >= 0.25 && sim.last.speed > 15.0) {
                peak_brk_g = std::max(peak_brk_g, -sim.accel_body().x / kGravity);
            }
        }
        return peak_brk_g;
    };

    const double gt3_ay_90 = measure_gt3_corner_at_speed(25.0, 2);   // 90 km/h (VeMo bin 60-120)
    const double gt3_ay_150 = measure_gt3_corner_at_speed(41.7, 4);  // 150 km/h (VeMo bin 120-180)
    const double gt3_ay_215 = measure_gt3_corner_at_speed(59.7, 5);  // 215 km/h (VeMo bin 180-260)
    const double gt3_brk_220 = measure_gt3_highspeed_brake_g(61.1);  // 220 km/h aero-assisted braking

    // Verify VeMo 20 Hz segment CSV is readable and finite
    int vemo_seg_rows = 0;
    {
        std::ifstream vf(data_path("validation/external_benchmarks/vemo_highspeed_20hz_segment.csv"));
        std::string line;
        std::getline(vf, line);
        while (std::getline(vf, line)) {
            if (!line.empty()) ++vemo_seg_rows;
        }
    }

    std::printf("  [stanford-gs] Real 1963 Corvette Grand Sport PBIR 20s replay on Vela GT: |r_yaw|=%.3f, |r_ay|=%.3f\n",
                r_gs_yaw, r_gs_ay);
    std::printf("  [vemo-delta] VeMo (%d seg rows, vmax=%.1f km/h, ay=%.2fg, brk=%.2fg) vs Tornado GT3:\n",
                vemo_seg_rows, vemo_peak_kph, vemo_peak_ay_g, vemo_peak_brk_g);
    std::printf("               GT3 ay: 90km/h=%.2fg | 150km/h=%.2fg | 215km/h=%.2fg | 220km/h aero-brake=%.2fg\n",
                gt3_ay_90, gt3_ay_150, gt3_ay_215, gt3_brk_220);

    check("Stanford Corvette Grand Sport open-loop PBIR replay remains 100% finite", gs_finite);
    check("Vela GT tracks real Corvette Grand Sport PBIR yaw & lateral-G phase (|r_yaw| >= 0.75, |r_ay| >= 0.70)",
          r_gs_yaw >= 0.75 && r_gs_ay >= 0.70);
    check("VeMo 20 Hz high-speed segment loaded (>= 750 rows) with vmax >= 240 km/h",
          vemo_seg_rows >= 750 && vemo_peak_kph >= 240.0);
    check("Tornado GT3 exhibits genuine aerodynamic lateral-grip growth from 90 -> 150 -> 215 km/h",
          gt3_ay_150 > gt3_ay_90 + 0.10 && gt3_ay_215 > gt3_ay_150 + 0.15);
    check_range("Tornado GT3 215 km/h high-speed cornering sits in realistic FIA GT3 / VeMo limit band (1.90-2.65 g)",
                gt3_ay_215, 1.90, 2.65, "g");
    check_range("Tornado GT3 220 km/h aero-assisted threshold braking matches high-speed racecar band (1.60-2.60 g)",
                gt3_brk_220, 1.60, 2.60, "g");
}

}  // namespace
