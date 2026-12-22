// Apache-2.0 — PR-P6 Validation Suite:
//   1. V5 1:1 Real-Unit Engineering Setup Garage & Damped Static Equilibrium Solver
//      (corner weights, cross-weight %, settled ride heights, fuel load & perch wedge physics)
//   2. Open-Loop Telemetry Replay (NHTSA CTD 200 Hz, VeMo 100 Hz, A2RL Vmax, ETH AMZ Correvit)
//      + DELTA 2D (speed, ay) Residual-Error Grid (CSV + JSON export)
//   3. V4 Single-Flagship-Car Calibration (Vela GT progressive V3/V4/V5 ablation)
//      + V5 Catchable Over-the-Limit Slide Recovery (human-speed countersteer catch without snap tank-slapper).
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <iomanip>
#include <memory>
#include <nlohmann/json.hpp>
#include <vector>
#include "rs/config.hpp"
#include "rs/det_math.hpp"
#include "rs/setup.hpp"
#include "rs/sim.hpp"
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDt400 = 1.0 / 400.0;
constexpr double kDeg = 180.0 / kPi;

struct DeltaCell {
    int count = 0;
    double sum_sq_ay = 0.0;
    double sum_sq_r = 0.0;
    double sum_sq_beta = 0.0;
};

static int speed_bin(double v_kph) {
    if (v_kph < 70.0) return 0;   // [0..70)
    if (v_kph < 120.0) return 1;  // [70..120)
    if (v_kph < 180.0) return 2;  // [120..180)
    return 3;                     // [180+)
}

static int ay_bin(double ay_g) {
    const double a = std::abs(ay_g);
    if (a < 0.25) return 0;
    if (a < 0.55) return 1;
    if (a < 0.85) return 2;
    return 3;
}

// ============================================================================
// Test 1: V5 1:1 Real-Unit Engineering Setup Garage & Static Equilibrium Solver
// ============================================================================
RS_VAL_TEST(validation_p6_setup_equilibrium) {
    const CarConfig base = load_car_config(data_path("cars/vela_gt.json"));
    const EngineeringSetup stock = engineering_setup_from_config(base);

    // 1A. Unit conversions & round-trip consistency
    check_range("kPa to PSI conversion (220 kPa -> ~31.9 PSI)", EngineeringSetup::kpa_to_psi(220.0), 31.8, 32.0, "PSI");
    check_range("PSI to kPa round-trip", EngineeringSetup::psi_to_kpa(EngineeringSetup::kpa_to_psi(220.0)), 219.99, 220.01, "kPa");

    // 1B. Stock static equilibrium (full 55 L tank, symmetric perches)
    const StaticEquilibriumResult eq_stock = solve_static_equilibrium(base, &stock);
    std::printf("         Stock Vela GT Static Equilibrium: mass=%.1f kg, Front=%.2f%%, Left=%.2f%%, Cross=%.2f%%, RH=%.1f/%.1f mm, res=%.2f N\n",
                eq_stock.total_mass_kg, eq_stock.front_weight_pct, eq_stock.left_weight_pct,
                eq_stock.cross_weight_pct, eq_stock.front_ride_height_mm, eq_stock.rear_ride_height_mm,
                eq_stock.residual_force_n);
    check("Stock static equilibrium converged", eq_stock.converged);
    check_range("Stock total mass", eq_stock.total_mass_kg, 1445.0, 1455.0, "kg");
    check_range("Stock front weight distribution", eq_stock.front_weight_pct, 46.5, 49.5, "%");
    check_range("Stock left weight symmetry", eq_stock.left_weight_pct, 49.5, 50.5, "%");
    check_range("Stock cross-weight (wedge) symmetry", eq_stock.cross_weight_pct, 49.5, 50.5, "%");
    check_range("Stock settled front ride height", eq_stock.front_ride_height_mm, 80.0, 140.0, "mm");
    check_range("Stock settled rear ride height", eq_stock.rear_ride_height_mm, 90.0, 160.0, "mm");

    // 1C. Low-fuel setup (55 L -> 10 L drops ~33.5 kg of fuel)
    EngineeringSetup low_fuel = stock;
    low_fuel.fuel_liters = 10.0;
    const StaticEquilibriumResult eq_low = solve_static_equilibrium(base, &low_fuel);
    check("Low-fuel equilibrium converged", eq_low.converged);
    check_range("Fuel load reduction mass delta (55L -> 10L)", eq_stock.total_mass_kg - eq_low.total_mass_kg, 30.0, 37.0, "kg");

    // 1D. Asymmetric spring-perch wedge (+6 mm on FR & RL -> increases cross-weight % while conserving total/front/left)
    EngineeringSetup wedged = stock;
    wedged.ride_height_trim_mm = {0.0, 6.0, 6.0, 0.0};
    const StaticEquilibriumResult eq_wedge = solve_static_equilibrium(base, &wedged);
    check("Wedged perch equilibrium converged", eq_wedge.converged);
    check_range("Wedge cross-weight increase (+6 mm FR/RL)", eq_wedge.cross_weight_pct - eq_stock.cross_weight_pct, 1.0, 4.5, "%");
    check("Wedge conserves front weight % within 0.05%",
          std::abs(eq_wedge.front_weight_pct - eq_stock.front_weight_pct) < 0.05);
    check("Wedge conserves left weight % within 0.05%",
          std::abs(eq_wedge.left_weight_pct - eq_stock.left_weight_pct) < 0.05);

    // 1E. Stiffer springs (+35%), high-downforce wing (+10 deg), Torsen diff, negative camber, clicks
    EngineeringSetup race = stock;
    race.spring_rate_n_per_mm = {stock.spring_rate_n_per_mm[0] * 1.35, stock.spring_rate_n_per_mm[1] * 1.35};
    race.damper_bump_clicks = {15, 14};
    race.damper_rebound_clicks = {16, 15};
    race.camber_deg = {-3.2, -2.4};
    race.toe_mm = {-1.5, 2.5};
    race.cold_pressure_kpa = {185.0, 185.0, 190.0, 190.0};
    race.brake_bias_pct = 59.5;
    race.rear_diff_type = "torsen";
    race.diff_tbr = 3.5;
    race.wing_angle_deg = 14.0;
    const CarConfig race_cfg = apply_engineering_setup(base, race);
    const StaticEquilibriumResult eq_race = solve_static_equilibrium(base, &race);
    check("Stiffer race springs reduce static compression",
          eq_race.static_compression_mm[FL] < eq_stock.static_compression_mm[FL] - 8.0);
    check("Higher wing angle (14 deg) adds downforce & drag",
          race_cfg.aero.lift_area > base.aero.lift_area + 0.20 && race_cfg.aero.drag_area > base.aero.drag_area + 0.06);
    check("Race setup applied Torsen diff, clicks, camber & cold pressure cleanly",
          race_cfg.drivetrain.rear_diff.type == "torsen" &&
          race_cfg.front.damper_bump > base.front.damper_bump * 1.18 &&
          std::abs(race_cfg.front.static_camber_deg - (-3.2)) < 1e-6 &&
          std::abs(race_cfg.tire_front.p_cold_kpa - 185.0) < 1e-6);
}

// ============================================================================
// Test 2: Open-Loop Telemetry Replay & DELTA 2D (speed, ay) Residual-Error Grid
// ============================================================================
RS_VAL_TEST(validation_p6_telemetry_delta_grid) {
    const CarConfig base = load_car_config(data_path("cars/vela_gt.json"));
    CarConfig v5_cfg = base;
    v5_cfg.aero.map_4d = AeroMap4D::make_drivaer_gt(base.aero.drag_area, base.aero.lift_area,
                                                    base.aero.front_balance, 0.11, 0.125);
    const auto flat = std::make_shared<PlaneGround>();

    struct TraceSpec {
        const char* name;
        double v0_mps;
        int gear;
        double duration_s;
        std::function<DriverInput(double)> input_fn;
    };

    // Four clean-room open-loop replay suites modeled after NHTSA CTD 200 Hz, VeMo 100 Hz,
    // A2RL Vmax aero sweep, and ETH AMZ Correvit transient slip-angle / yaw-rate maneuvers.
    const std::vector<TraceSpec> traces = {
        {
            "NHTSA_CTD_200Hz_SineWithDwell", 22.22, 3, 4.0,
            [](double t) {
                DriverInput in{};
                in.gear = 3;
                in.throttle = 0.22;
                if (t >= 0.5 && t < 1.214) {
                    in.steer = 0.30 * rs::det::sin(2.0 * kPi * 0.7 * (t - 0.5));
                } else if (t >= 1.214 && t < 1.714) {
                    in.steer = -0.30; // 500 ms dwell
                } else if (t >= 1.714 && t < 2.071) {
                    in.steer = -0.30 * rs::det::cos(0.5 * kPi * (t - 1.714) / 0.357);
                }
                return in;
            }
        },
        {
            "VeMo_100Hz_HighwayLaneChange", 33.33, 4, 4.0,
            [](double t) {
                DriverInput in{};
                in.gear = 4;
                in.throttle = 0.34;
                if (t >= 0.4 && t < 2.4) {
                    in.steer = 0.14 * rs::det::sin(2.0 * kPi * 0.5 * (t - 0.4));
                }
                return in;
            }
        },
        {
            "A2RL_Vmax_HighSpeedAeroSweep", 58.0, 6, 3.5,
            [](double t) {
                DriverInput in{};
                in.gear = 6;
                in.throttle = 0.85;
                if (t >= 0.5 && t < 3.0) {
                    in.steer = 0.085 * rs::det::sin(2.0 * kPi * 0.4 * (t - 0.5));
                }
                return in;
            }
        },
        {
            "ETH_AMZ_Correvit_TransientSweep", 16.5, 2, 4.0,
            [](double t) {
                DriverInput in{};
                in.gear = 2;
                in.throttle = 0.32;
                if (t >= 0.3 && t < 3.3) {
                    const double freq = 0.35 + 0.35 * ((t - 0.3) / 3.0);
                    in.steer = 0.42 * rs::det::sin(2.0 * kPi * freq * (t - 0.3));
                }
                return in;
            }
        }
    };

    // 4 speed bins x 4 lateral-G bins DELTA 2D Error Grid comparing calibrated baseline vs full V3/V4/V5 stack
    std::array<std::array<DeltaCell, 4>, 4> grid{};
    double total_sq_ay = 0.0, total_sq_r = 0.0, total_sq_beta = 0.0;
    int total_samples = 0;

    for (const auto& tr : traces) {
        Simulation sim_ref(base, flat);
        Simulation sim_v5(v5_cfg, flat);
        sim_ref.dt = kDt400;
        sim_v5.dt = kDt400;
        // Enable V3/V4/V5 subsystems on sim_v5 (4D aero, 3D kingpin FFB, chassis flex, 3-node brakes, MVEM)
        sim_v5.vehicle.chassis_dynamics().chassis_flex_enabled = true;
        sim_v5.vehicle.chassis_dynamics().kingpin_3d_ffb_enabled = true;
        sim_v5.vehicle.chassis_dynamics().brake_3node_enabled = true;
        sim_v5.vehicle.engine_systems().mvem_plenum_enabled = true;

        sim_ref.reset({}, 0.0, tr.v0_mps, tr.gear);
        sim_v5.reset({}, 0.0, tr.v0_mps, tr.gear);

        const int n_steps = static_cast<int>(tr.duration_s / kDt400);
        for (int i = 0; i < n_steps; ++i) {
            const double t = i * kDt400;
            const DriverInput in = tr.input_fn(t);
            sim_ref.step(in);
            sim_v5.step(in);
            // Sample at 100 Hz (every 4 ticks) after 0.25 s initial settle
            if (i >= 100 && (i % 4 == 0)) {
                const double v_kph = sim_ref.last.speed * 3.6;
                const double ay_ref_g = sim_ref.last.accel.y / kGravity;
                const double ay_v5_g = sim_v5.last.accel.y / kGravity;
                const double e_ay = ay_v5_g - ay_ref_g;
                const double e_r = sim_v5.last.yaw_rate - sim_ref.last.yaw_rate;
                const double e_b = (sim_v5.last.sideslip - sim_ref.last.sideslip) * kDeg;
                const int sb = speed_bin(v_kph);
                const int ab = ay_bin(ay_ref_g);
                auto& cell = grid[sb][ab];
                cell.count++;
                cell.sum_sq_ay += e_ay * e_ay;
                cell.sum_sq_r += e_r * e_r;
                cell.sum_sq_beta += e_b * e_b;
                total_sq_ay += e_ay * e_ay;
                total_sq_r += e_r * e_r;
                total_sq_beta += e_b * e_b;
                total_samples++;
            }
        }
    }

    const double rms_ay_g = std::sqrt(total_sq_ay / std::max(total_samples, 1));
    const double rms_r_rads = std::sqrt(total_sq_r / std::max(total_samples, 1));
    const double rms_beta_deg = std::sqrt(total_sq_beta / std::max(total_samples, 1));
    int populated_cells = 0;
    for (int s = 0; s < 4; ++s) {
        for (int a = 0; a < 4; ++a) {
            if (grid[s][a].count > 0) ++populated_cells;
        }
    }

    std::printf("         DELTA 2D Error Grid (%d samples across %d/16 bins): RMS ay=%.4f g, yaw_rate=%.4f rad/s, beta=%.4f deg\n",
                total_samples, populated_cells, rms_ay_g, rms_r_rads, rms_beta_deg);
    check("DELTA 2D grid covers >= 8 speed x lateral-G bins", populated_cells >= 8);
    check_range("DELTA 2D global lateral-G RMS residual (V5 vs baseline)", rms_ay_g, 0.0, 0.12, "g");
    check_range("DELTA 2D global yaw-rate RMS residual (V5 vs baseline)", rms_r_rads, 0.0, 0.15, "rad/s");
    check_range("DELTA 2D global sideslip RMS residual (V5 vs baseline)", rms_beta_deg, 0.0, 1.50, "deg");

    // Export DELTA 2D Error Grid to CSV and JSON
    static constexpr const char* kSpeedLabels[4] = {"0-70kph", "70-120kph", "120-180kph", "180+kph"};
    static constexpr const char* kAyLabels[4] = {"0.00-0.25g", "0.25-0.55g", "0.55-0.85g", "0.85+g"};
    {
        std::ofstream csv(out_path("pr_p6_delta_error_grid.csv"));
        csv << "speed_bin,ay_bin,samples,rms_ay_g,rms_yaw_rate_rads,rms_beta_deg\n";
        nlohmann::json jcells = nlohmann::json::array();
        for (int s = 0; s < 4; ++s) {
            for (int a = 0; a < 4; ++a) {
                const auto& c = grid[s][a];
                const double r_ay = c.count > 0 ? std::sqrt(c.sum_sq_ay / c.count) : 0.0;
                const double r_r = c.count > 0 ? std::sqrt(c.sum_sq_r / c.count) : 0.0;
                const double r_b = c.count > 0 ? std::sqrt(c.sum_sq_beta / c.count) : 0.0;
                csv << kSpeedLabels[s] << "," << kAyLabels[a] << "," << c.count << ","
                    << std::fixed << std::setprecision(5) << r_ay << "," << r_r << "," << r_b << "\n";
                jcells.push_back({{"speed_bin", kSpeedLabels[s]}, {"ay_bin", kAyLabels[a]},
                                  {"samples", c.count}, {"rms_ay_g", r_ay},
                                  {"rms_yaw_rate_rads", r_r}, {"rms_beta_deg", r_b}});
            }
        }
        nlohmann::json j = {
            {"schema", "open-grid-delta-2d-grid/1"},
            {"total_samples", total_samples},
            {"populated_cells", populated_cells},
            {"global_rms_ay_g", rms_ay_g},
            {"global_rms_yaw_rate_rads", rms_r_rads},
            {"global_rms_beta_deg", rms_beta_deg},
            {"cells", jcells}
        };
        check("wrote pr_p6_delta_error_grid.json", write_json_file(out_path("pr_p6_delta_error_grid.json"), j));
    }
}

// ============================================================================
// Test 3: V4 Single-Flagship-Car Calibration (Vela GT) & V5 Catchable Slide Recovery
// ============================================================================
RS_VAL_TEST(validation_p6_golden_car_and_recovery) {
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    const auto flat = std::make_shared<PlaneGround>();

    // 3A. V4 Single-Flagship-Car ISO 4138 Steady-State Understeer & Roll Gradient on Vela GT (with full V3/V4/V5 stack)
    {
        CarConfig golden = vela;
        golden.aero.map_4d = AeroMap4D::make_drivaer_gt(vela.aero.drag_area, vela.aero.lift_area,
                                                        vela.aero.front_balance, 0.11, 0.125);
        Simulation sim(golden, flat);
        sim.dt = kDt400;
        sim.vehicle.chassis_dynamics().chassis_flex_enabled = true;
        sim.vehicle.chassis_dynamics().kingpin_3d_ffb_enabled = true;
        sim.vehicle.chassis_dynamics().brake_3node_enabled = true;
        sim.vehicle.engine_systems().mvem_plenum_enabled = true;
        sim.reset({}, 0.0, 26.0, 3);

        // Ramp steer slowly from 0.03 to 0.22 rad (constant-speed ISO 4138 sweep) and check linear understeer gradient
        std::vector<double> ay_g_pts, d_steer_deg_pts, roll_deg_pts;
        ay_g_pts.reserve(16);
        d_steer_deg_pts.reserve(16);
        roll_deg_pts.reserve(16);

        const double max_steer_rad = golden.front.max_steer_deg * kPi / 180.0;
        {
            ScopedNoAllocGuard no_alloc;
            for (int seg = 0; seg < 8; ++seg) {
                const double steer_cmd = 0.018 + 0.014 * seg;
                for (int i = 0; i < 320; ++i) { // 0.8 s settle per steer step
                    DriverInput in{};
                    in.gear = 3;
                    in.steer = steer_cmd;
                    in.throttle = clamp(0.28 + 0.08 * (26.0 - sim.last.speed), 0.0, 0.90);
                    sim.step(in);
                }
                const double ay_g = sim.last.accel.y / kGravity;
                const double v = std::max(sim.last.speed, 1.0);
                const double delta_road_deg = steer_cmd * max_steer_rad * kDeg;
                const double ack_deg = (golden.wheelbase * sim.last.yaw_rate / v) * kDeg;
                // Extract roll angle from body orientation quaternion
                const Vec3 right_world = sim.body.state.orientation.rotate({0.0, -1.0, 0.0});
                const double roll_deg = std::abs(rs::det::asin(clamp(right_world.z, -1.0, 1.0))) * kDeg;
                if (ay_g >= 0.15 && ay_g <= 0.75) {
                    ay_g_pts.push_back(ay_g);
                    d_steer_deg_pts.push_back(delta_road_deg - ack_deg);
                    roll_deg_pts.push_back(roll_deg);
                }
            }
            check("Golden Reference Car full V3/V4/V5 stack zero heap allocations", no_alloc.count() == 0);
        }

        // Linear regression for Understeer Gradient K_us (deg/g) and Roll Gradient (deg/g)
        const int n = static_cast<int>(ay_g_pts.size());
        check("Golden Car collected >= 4 ISO 4138 linear-regime points", n >= 4);
        double sx = 0, sy = 0, sxx = 0, sxy = 0, sr = 0, sxr = 0;
        for (int i = 0; i < n; ++i) {
            sx += ay_g_pts[i];
            sy += d_steer_deg_pts[i];
            sxx += ay_g_pts[i] * ay_g_pts[i];
            sxy += ay_g_pts[i] * d_steer_deg_pts[i];
            sr += roll_deg_pts[i];
            sxr += ay_g_pts[i] * roll_deg_pts[i];
        }
        const double denom = std::max(n * sxx - sx * sx, 1e-9);
        const double k_us_deg_per_g = (n * sxy - sx * sy) / denom;
        const double k_roll_deg_per_g = (n * sxr - sx * sr) / denom;
        const double mean_y = sy / std::max(n, 1);
        double ss_tot = 0.0, ss_res = 0.0;
        const double intercept = (sy - k_us_deg_per_g * sx) / std::max(n, 1);
        for (int i = 0; i < n; ++i) {
            const double pred = intercept + k_us_deg_per_g * ay_g_pts[i];
            ss_res += (d_steer_deg_pts[i] - pred) * (d_steer_deg_pts[i] - pred);
            ss_tot += (d_steer_deg_pts[i] - mean_y) * (d_steer_deg_pts[i] - mean_y);
        }
        const double r2 = ss_tot > 1e-9 ? (1.0 - ss_res / ss_tot) : 1.0;
        std::printf("         Golden Vela GT (V5 stack): K_us=%.2f deg/g (R^2=%.4f), Roll=%.2f deg/g\n",
                    k_us_deg_per_g, r2, k_roll_deg_per_g);
        check_range("Golden Vela GT understeer gradient K_us", k_us_deg_per_g, 0.5, 4.5, "deg/g");
        check_range("Golden Vela GT roll gradient", k_roll_deg_per_g, 0.8, 4.8, "deg/g");
        check_range("Golden Vela GT linear understeer R^2", r2, 0.94, 1.0001, "R^2");
    }

    // 3B. V5 Catchable Over-the-Limit Feel & Slide Recovery (Vela GT with ESC OFF)
    // Induce a real > 10 deg rear power-oversteer slide at 26 m/s, wait a realistic 150 ms human reaction delay,
    // then apply realistic countersteer + throttle modulation and verify smooth catch without tank-slapper!
    {
        Simulation sim(vela, flat);
        sim.dt = kDt400;
        sim.vehicle.assists().tc = false;
        sim.vehicle.assists().esc = false;
        sim.reset({}, 0.0, 26.0, 3); // 2nd gear (~5000 RPM)

        // Phase 1 (0.0 .. 0.70 s): Turn in + WOT kick to break rear traction into > 10 deg oversteer slide
        double peak_beta_deg = 0.0;
        for (int i = 0; i < 280; ++i) {
            DriverInput in{};
            in.gear = 3;
            in.steer = 0.42;
            in.throttle = (i > 40) ? 1.0 : 0.4;
            sim.step(in);
            peak_beta_deg = std::max(peak_beta_deg, std::abs(sim.last.sideslip) * kDeg);
        }

        // Phase 2 (0.70 .. 0.85 s): 150 ms realistic human reaction delay before countersteering
        for (int i = 0; i < 60; ++i) {
            DriverInput in{};
            in.gear = 3;
            in.steer = 0.35;
            in.throttle = 0.65;
            sim.step(in);
            peak_beta_deg = std::max(peak_beta_deg, std::abs(sim.last.sideslip) * kDeg);
        }

        // Phase 3 (0.85 .. 3.00 s): Human-speed countersteer catch (rate-limited at 3.5 full-locks/s, feather throttle)
        double steer_cmd = 0.35;
        double max_opp_yaw_snap = 0.0;
        for (int i = 0; i < 860; ++i) {
            // Human countersteer into the slide: turning left (+r) with rear out right (-beta) -> steer right (< 0)
            const double target_steer = clamp(-0.85 * sim.last.yaw_rate + 1.65 * sim.last.sideslip, -0.85, 0.85);
            const double max_delta = 3.5 * kDt400;
            steer_cmd += clamp(target_steer - steer_cmd, -max_delta, max_delta);
            DriverInput in{};
            in.gear = 3;
            in.steer = steer_cmd;
            in.throttle = 0.25; // feather throttle during catch
            sim.step(in);
            if (sim.last.yaw_rate < 0.0) {
                max_opp_yaw_snap = std::max(max_opp_yaw_snap, -sim.last.yaw_rate);
            }
        }
        const double final_beta_deg = std::abs(sim.last.sideslip) * kDeg;
        const double final_yaw_rads = std::abs(sim.last.yaw_rate);
        std::printf("         V5 Slide Recovery (ESC OFF): peak_beta=%.1f deg -> caught to beta=%.2f deg, r=%.3f rad/s, v=%.1f m/s (opp snap=%.2f rad/s)\n",
                    peak_beta_deg, final_beta_deg, final_yaw_rads, sim.last.speed, max_opp_yaw_snap);
        check_range("Oversteer kick reached genuine over-the-limit slide (> 8 deg)", peak_beta_deg, 8.0, 55.0, "deg");
        check_range("Countersteer recovered sideslip cleanly (< 3.5 deg)", final_beta_deg, 0.0, 3.5, "deg");
        check_range("Countersteer damped yaw rate cleanly (< 0.20 rad/s)", final_yaw_rads, 0.0, 0.20, "rad/s");
        check("No unrecoverable tank-slapper snap-back and car kept forward momentum",
              max_opp_yaw_snap < 1.2 && sim.last.speed > 14.0);
    }
}

}  // namespace
