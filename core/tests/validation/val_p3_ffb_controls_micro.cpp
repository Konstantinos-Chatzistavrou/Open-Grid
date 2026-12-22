// Apache-2.0 — PR-P3 Steering Rack/FFB (Caster Jacking + Parking Scrub), Active Chassis Controls (Lenzo DYC ESC, EBD, 4WS, MR Skyhook) & V4 Micro-Surface Validation.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <memory>
#include <string>
#include <vector>
#include "rs/street_surface.hpp"
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDt400 = 1.0 / 400.0;
constexpr double kDeg = 180.0 / kPi;

}  // namespace

// =========================================================================
// CTest 1: 3D Kingpin Caster Jacking, Low-Speed Parking Scrub & ISO 13674 FFB
// =========================================================================
RS_VAL_TEST(validation_p3_steering_ffb_on_center) {
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));

    const auto flat = std::make_shared<PlaneGround>();

    // 1. Low-speed parking scrub (0..20 km/h): strong bore-twist resistance at standstill, vanishing above 20 km/h.
    auto measure_turn_torque = [&](double speed_mps) {
        Simulation s(vela, flat);
        s.dt = kDt400;
        s.vehicle.chassis_dynamics().kingpin_3d_ffb_enabled = true;
        s.reset({}, 0.0, speed_mps, 1);
        DriverInput in{};
        in.gear = 1;
        in.clutch = 1.0;
        for (int i = 0; i < 120; ++i) s.step(in);  // settle 0.3 s
        double peak_abs_tq = 0.0;
        for (int i = 0; i < 160; ++i) {  // smooth steering ramp 0 -> 0.5 over 0.4 s
            in.steer = 0.5 * (static_cast<double>(i) / 160.0);
            s.step(in);
            if (i >= 40) peak_abs_tq = std::max(peak_abs_tq, std::abs(s.last.steer_torque));
        }
        return peak_abs_tq;
    };

    const double tq_static = measure_turn_torque(0.0);
    const double tq_crawl = measure_turn_torque(2.8);  // ~10 km/h
    // Also verify parking scrub vanishes at 25 km/h by comparing ramp vs static hold at same steer angle
    double tq_25_ramp = 0.0, tq_25_hold = 0.0;
    {
        Simulation s(vela, flat);
        s.dt = kDt400;
        s.vehicle.chassis_dynamics().kingpin_3d_ffb_enabled = true;
        s.reset({}, 0.0, 25.0 / 3.6, 2);
        DriverInput in{};
        in.gear = 2;
        in.clutch = 1.0;
        for (int i = 0; i < 100; ++i) s.step(in);
        for (int i = 0; i < 80; ++i) {
            in.steer = 0.05 * (static_cast<double>(i) / 80.0);
            s.step(in);
        }
        tq_25_ramp = s.last.steer_torque;
        for (int i = 0; i < 80; ++i) {
            in.steer = 0.05;
            s.step(in);
        }
        tq_25_hold = s.last.steer_torque;
    }

    std::printf("         Low-Speed Parking Scrub (kingpin_3d_ffb): standstill=%.1f Nm, 10 km/h=%.1f Nm, 25 km/h ramp=%.1f vs hold=%.1f Nm\n",
                tq_static, tq_crawl, tq_25_ramp, tq_25_hold);
    check("Parking scrub at standstill produces realistic dry-steer resistance [> 180 Nm rack]", tq_static > 180.0);
    check("Parking scrub decreases monotonically from standstill to 10 km/h", tq_static > tq_crawl * 1.25);

    // 2. Explicit caster jacking & ISO 13674-1 On-Center Weave (100 km/h, 0.2 Hz) with full 3D FFB + elastic column.
    {
        auto run_weave = [&](bool kingpin_3d, bool elastic_col, double& r2_out, double& peak_rim_nm, std::uint64_t& allocs_out) {
            Simulation s(vela, flat);
            s.dt = kDt400;
            s.vehicle.chassis_dynamics().kingpin_3d_ffb_enabled = kingpin_3d;
            s.vehicle.chassis_dynamics().elastic_column_enabled = elastic_col;
            s.reset({}, 0.0, 100.0 / 3.6, 4);
            DriverInput in{};
            in.gear = 4;
            in.throttle = 0.22;
            for (int i = 0; i < 200; ++i) s.step(in);  // warmup 0.5 s
            std::vector<double> ay_v, tq_v;
            ay_v.reserve(2400);
            tq_v.reserve(2400);
            reset_alloc_count();
            set_alloc_tracking(true);
            peak_rim_nm = 0.0;
            for (int i = 0; i < 2400; ++i) {  // 6.0 s (1.2 full 0.2 Hz weave cycles)
                const double t = i * kDt400;
                in.steer = 0.085 * det::sin(2.0 * kPi * 0.20 * t);
                s.step(in);
                if (i >= 400) {
                    const double ay = s.last.accel.y;
                    const double rim = -s.last.steering_column_torque_nm;
                    ay_v.push_back(ay);
                    tq_v.push_back(rim);
                    peak_rim_nm = std::max(peak_rim_nm, std::abs(rim));
                }
            }
            set_alloc_tracking(false);
            allocs_out = alloc_count();
            // Linear regression R^2 between lateral accel ay and steering rim torque
            double mx = 0.0, my = 0.0;
            for (std::size_t k = 0; k < ay_v.size(); ++k) { mx += ay_v[k]; my += tq_v[k]; }
            mx /= ay_v.size();
            my /= tq_v.size();
            double sxx = 0.0, syy = 0.0, sxy = 0.0;
            for (std::size_t k = 0; k < ay_v.size(); ++k) {
                const double dx = ay_v[k] - mx, dy = tq_v[k] - my;
                sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
            }
            r2_out = (sxx > 1e-9 && syy > 1e-9) ? (sxy * sxy) / (sxx * syy) : 0.0;
        };

        double r2_base = 0.0, peak_base = 0.0, r2_3d = 0.0, peak_3d = 0.0;
        std::uint64_t alloc_base = 0, alloc_3d = 0;
        run_weave(false, false, r2_base, peak_base, alloc_base);
        run_weave(true, true, r2_3d, peak_3d, alloc_3d);
        std::printf("         ISO 13674 On-Center Weave (100 km/h @ 0.2 Hz): Base rim=%.2f Nm (R2=%.4f) | 3D+CasterJack+Elastic rim=%.2f Nm (R2=%.4f, allocs=%llu)\n",
                    peak_base, r2_base, peak_3d, r2_3d, static_cast<unsigned long long>(alloc_3d));
        check("Caster jacking + KPI adds measurable self-centering feel over 2D trail baseline", peak_3d > peak_base * 1.05);
        check_range("ISO 13674 on-center FFB torque linearity R^2 [>= 0.90]", r2_3d, 0.90, 1.0, "-");
        check("ISO 13674 3D FFB + elastic column zero heap allocations", alloc_3d == 0);
    }
}

// =========================================================================
// CTest 2: Active Controls — Lenzo DYC ESC, EBD, Active 4WS & MR Skyhook
// =========================================================================
RS_VAL_TEST(validation_p3_active_controls) {
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    const auto flat = std::make_shared<PlaneGround>();

    // 1. Lenzo SISO DYC ESC on FMVSS 126 Sine-with-Dwell (80 km/h, 0.7 Hz, high-amplitude steer).
    {
        auto run_swd = [&](bool esc_on, bool lenzo_on, double& peak_r, double& r_1s, double& r_175s, double& max_blend_f) {
            Simulation s(vela, flat);
            s.dt = kDt400;
            s.vehicle.assists().abs = true;
            s.vehicle.assists().esc = esc_on;
            s.vehicle.assists().esc_lenzo_dyc = lenzo_on;
            s.reset({}, 0.0, 80.0 / 3.6, 3);
            DriverInput in{};
            in.gear = 3;
            in.clutch = 1.0;
            constexpr double f_hz = 0.7;
            constexpr double T = 1.0 / f_hz;
            constexpr double amp = 0.72;
            double t_end_steer = 0.0;
            peak_r = 0.0;
            r_1s = 0.0;
            r_175s = 0.0;
            max_blend_f = 0.0;
            bool got_1s = false, got_175s = false;
            for (int i = 0; i < 2000; ++i) {  // 5.0 s
                const double t = i * kDt400;
                double st = 0.0;
                if (t < 0.75 * T) {
                    st = amp * det::sin(2.0 * kPi * f_hz * t);
                } else if (t < 0.75 * T + 0.5) {
                    st = -amp;
                } else if (t < T + 0.5) {
                    st = amp * det::sin(2.0 * kPi * f_hz * (t - 0.5));
                    t_end_steer = T + 0.5;
                } else {
                    st = 0.0;
                }
                in.steer = st;
                s.step(in);
                const double ar = std::abs(s.last.yaw_rate);
                if (t <= t_end_steer + 0.2) peak_r = std::max(peak_r, ar);
                max_blend_f = std::max(max_blend_f, s.last.assists.esc_lenzo_blend_f);
                if (t_end_steer > 0.0 && !got_1s && t >= t_end_steer + 1.0) { r_1s = ar; got_1s = true; }
                if (t_end_steer > 0.0 && !got_175s && t >= t_end_steer + 1.75) { r_175s = ar; got_175s = true; }
            }
        };

        double pr_off = 0, r1_off = 0, r175_off = 0, f_off = 0;
        double pr_dyc = 0, r1_dyc = 0, r175_dyc = 0, f_dyc = 0;
        run_swd(false, false, pr_off, r1_off, r175_off, f_off);
        run_swd(true, true, pr_dyc, r1_dyc, r175_dyc, f_dyc);
        const double ratio_1s = r1_dyc / std::max(pr_dyc, 1e-4);
        const double ratio_175s = r175_dyc / std::max(pr_dyc, 1e-4);
        std::printf("         FMVSS 126 Sine-with-Dwell (80 km/h): ESC-OFF peak=%.2f (t+1s=%.2f) | Lenzo-DYC peak=%.2f, r1s/rp=%.3f, r1.75s/rp=%.3f, maxF=%.2f\n",
                    pr_off, r1_off, pr_dyc, ratio_1s, ratio_175s, f_dyc);
        check("Lenzo SISO DYC ESC activates sideslip reference blend F(|beta|) > 0.15", f_dyc > 0.15);
        check_range("FMVSS 126 Lenzo DYC 1.0 s yaw damping ratio [<= 0.35]", ratio_1s, 0.0, 0.35, "-");
        check_range("FMVSS 126 Lenzo DYC 1.75 s yaw damping ratio [<= 0.20]", ratio_175s, 0.0, 0.20, "-");
        check("Lenzo DYC reduces peak yaw overshoot vs ESC-OFF", pr_dyc < pr_off);
    }

    // 2. EBD (Electronic Brakeforce Distribution) on ISO 7975 Braking-in-Turn (ABS OFF, rear-biased setup).
    {
        CarConfig rear_bias_car = vela;
        rear_bias_car.brake_bias_front = 0.50;  // intentionally rear-heavy without EBD -> provokes rear lockup in turn!
        auto run_bit = [&](bool ebd_on, double& min_ebd_scale, double& max_yaw_rate, double& min_rear_spin_ratio) {
            Simulation s(rear_bias_car, flat);
            s.dt = kDt400;
            s.vehicle.assists().abs = false;
            s.vehicle.assists().esc = false;
            s.vehicle.assists().ebd = ebd_on;
            s.reset({}, 0.0, 90.0 / 3.6, 3);
            DriverInput in{};
            in.gear = 3;
            in.throttle = 0.25;
            in.steer = 0.16;
            for (int i = 0; i < 400; ++i) s.step(in);  // establish ~0.5 g steady turn
            in.throttle = 0.0;
            in.clutch = 1.0;
            min_ebd_scale = 1.0;
            max_yaw_rate = 0.0;
            min_rear_spin_ratio = 1.0;
            for (int i = 0; i < 600; ++i) {  // 1.5 s firm braking in turn
                in.brake = std::min(0.68, (i * kDt400) / 0.15 * 0.68);
                s.step(in);
                min_ebd_scale = std::min(min_ebd_scale, s.last.assists.ebd_rear_scale);
                max_yaw_rate = std::max(max_yaw_rate, std::abs(s.last.yaw_rate));
                const double v = std::max(length(s.body.state.velocity), 1.0);
                if (v > 6.0) {
                    const double r_rl = s.last.wheels[2].angular_velocity * rear_bias_car.tire_rear.radius / v;
                    const double r_rr = s.last.wheels[3].angular_velocity * rear_bias_car.tire_rear.radius / v;
                    min_rear_spin_ratio = std::min({min_rear_spin_ratio, r_rl, r_rr});
                }
            }
        };

        double ebd_off_sc = 1, yr_off = 0, rs_off = 1;
        double ebd_on_sc = 1, yr_on = 0, rs_on = 1;
        run_bit(false, ebd_off_sc, yr_off, rs_off);
        run_bit(true, ebd_on_sc, yr_on, rs_on);
        std::printf("         ISO 7975 Braking-in-Turn (ABS=OFF, 50/50 bias): EBD-OFF maxYaw=%.2f rad/s (minRearSpin=%.2f) | EBD-ON maxYaw=%.2f rad/s (minRearSpin=%.2f, ebdScale=%.2f)\n",
                    yr_off, rs_off, yr_on, rs_on, ebd_on_sc);
        check("EBD actively reduces rear brake pressure in braking-in-turn [scale < 0.85]", ebd_on_sc < 0.85);
        check("EBD stabilizes yaw rate vs EBD-OFF under rear-biased braking-in-turn", yr_on < yr_off * 0.92);
    }

    // 3. Active Four-Wheel Steering (4WS): counter-phase agility at 30 km/h + in-phase stability at 110 km/h.
    {
        auto measure_low_speed_yaw = [&](bool en_4ws, double& rear_steer_deg) {
            Simulation s(vela, flat);
            s.dt = kDt400;
            s.vehicle.chassis_dynamics().active_4ws_enabled = en_4ws;
            s.reset({}, 0.0, 30.0 / 3.6, 2);
            DriverInput in{};
            in.gear = 2;
            in.throttle = 0.14;
            in.steer = 0.60;
            for (int i = 0; i < 600; ++i) s.step(in);
            rear_steer_deg = s.last.rear_steer_angle_rad * kDeg;
            return std::abs(s.last.yaw_rate);
        };
        double rs_2ws_lo = 0, rs_4ws_lo = 0;
        const double yaw_2ws_lo = measure_low_speed_yaw(false, rs_2ws_lo);
        const double yaw_4ws_lo = measure_low_speed_yaw(true, rs_4ws_lo);

        auto measure_high_speed_beta = [&](bool en_4ws, double& rear_steer_deg) {
            Simulation s(vela, flat);
            s.dt = kDt400;
            s.vehicle.chassis_dynamics().active_4ws_enabled = en_4ws;
            s.reset({}, 0.0, 110.0 / 3.6, 4);
            DriverInput in{};
            in.gear = 4;
            in.throttle = 0.25;
            double max_beta = 0.0;
            for (int i = 0; i < 600; ++i) {
                in.steer = (i < 300) ? 0.12 : 0.0;
                s.step(in);
                if (i == 200) rear_steer_deg = s.last.rear_steer_angle_rad * kDeg;
                max_beta = std::max(max_beta, std::abs(s.last.sideslip));
            }
            return max_beta;
        };
        double rs_2ws_hi = 0, rs_4ws_hi = 0;
        const double beta_2ws_hi = measure_high_speed_beta(false, rs_2ws_hi);
        const double beta_4ws_hi = measure_high_speed_beta(true, rs_4ws_hi);

        std::printf("         Active 4WS: @30 km/h rear=%.2f deg (yaw 2WS=%.3f -> 4WS=%.3f rad/s) | @110 km/h rear=%+.2f deg (max|beta| 2WS=%.2f -> 4WS=%.2f deg)\n",
                    rs_4ws_lo, yaw_2ws_lo, yaw_4ws_lo, rs_4ws_hi, beta_2ws_hi * kDeg, beta_4ws_hi * kDeg);
        check("4WS low speed (< 50 km/h): counter-phase rear steer increases yaw agility", rs_4ws_lo < -1.0 && yaw_4ws_lo > yaw_2ws_lo * 1.06);
        check("4WS high speed (> 80 km/h): in-phase rear steer reduces high-speed sideslip", rs_4ws_hi > 0.10 && beta_4ws_hi < beta_2ws_hi * 0.90);
    }

    // 4. MR Skyhook / Groundhook Semi-Active Dampers (14 ms lag) on ISO 8608 Class C rough road.
    {
        UrbanStreetConfig ucfg;
        ucfg.road_class = IsoRoadClass::ClassC_WornStreet;
        ucfg.crown_slope = 0.0;
        ucfg.enable_manholes = false;
        ucfg.enable_crosswalks = false;
        auto rough_g = std::make_shared<StreetMicroGround>(ucfg, 0);

        auto run_ride = [&](bool mr_on, double& rms_az, double& mr_span, double& max_step_jump, std::uint64_t& allocs_out) {
            Simulation s(vela, rough_g);
            s.dt = kDt400;
            s.vehicle.unsprung_dynamics_enabled = true;
            s.vehicle.chassis_dynamics().mr_dampers_enabled = mr_on;
            s.vehicle.chassis_dynamics().mr_tau_s = 0.014;
            s.reset({0.0, 0.0, 0.0}, 0.0, 60.0 / 3.6, 3);
            DriverInput in{};
            in.gear = 3;
            in.throttle = 0.18;
            for (int i = 0; i < 200; ++i) s.step(in);
            reset_alloc_count();
            set_alloc_tracking(true);
            double sum_az2 = 0.0;
            double mn = 10.0, mx = 0.0, prev_sc = s.last.wheels[0].mr_damper_scale;
            max_step_jump = 0.0;
            const int n_steps = 1200;  // 3.0 s
            for (int i = 0; i < n_steps; ++i) {
                s.step(in);
                const double az_dev = s.last.accel.z - kGravity;
                sum_az2 += az_dev * az_dev;
                const double sc = s.last.wheels[0].mr_damper_scale;
                mn = std::min(mn, sc);
                mx = std::max(mx, sc);
                max_step_jump = std::max(max_step_jump, std::abs(sc - prev_sc));
                prev_sc = sc;
            }
            set_alloc_tracking(false);
            allocs_out = alloc_count();
            rms_az = std::sqrt(sum_az2 / n_steps);
            mr_span = mx - mn;
        };

        double az_pass = 0, span_pass = 0, jump_pass = 0;
        double az_mr = 0, span_mr = 0, jump_mr = 0;
        std::uint64_t alloc_pass = 0, alloc_mr = 0;
        run_ride(false, az_pass, span_pass, jump_pass, alloc_pass);
        run_ride(true, az_mr, span_mr, jump_mr, alloc_mr);
        std::printf("         MR Skyhook/Groundhook Ride (Class C @ 60 km/h): Passive RMS az=%.3f m/s^2 | MR RMS az=%.3f m/s^2 (scaleSpan=%.2f, maxTickStep=%.3f, allocs=%llu)\n",
                    az_pass, az_mr, span_mr, jump_mr, static_cast<unsigned long long>(alloc_mr));
        check("MR dampers modulate actively across Skyhook/Groundhook range [span > 0.35]", span_mr > 0.35);
        check("MR 14 ms actuator lag keeps single-tick scale step smooth [< 0.35/tick]", jump_mr < 0.35);
        check("MR Skyhook/Groundhook reduces sprung vertical RMS acceleration on rough road", az_mr < az_pass);
        check("MR Skyhook/Groundhook zero heap allocations in hot loop", alloc_mr == 0);
    }
}

// =========================================================================
// CTest 3: V4 Micro-Surface — ISO 8608 Class A..E & Braking-Zone Washboard
// =========================================================================
RS_VAL_TEST(validation_p3_micro_surface) {
    // 1. ISO 8608 Class A -> B -> C -> D -> E strict monotonic elevation RMS progression.
    const std::array<IsoRoadClass, 5> classes = {
        IsoRoadClass::ClassA_Highway, IsoRoadClass::ClassB_CityAvenue,
        IsoRoadClass::ClassC_WornStreet, IsoRoadClass::ClassD_BrokenCobble,
        IsoRoadClass::ClassE_SevereRough
    };
    std::array<double, 5> rms_mm{};
    for (std::size_t ci = 0; ci < classes.size(); ++ci) {
        UrbanStreetConfig cfg;
        cfg.road_class = classes[ci];
        cfg.crown_slope = 0.0;
        cfg.enable_manholes = false;
        cfg.enable_crosswalks = false;
        cfg.enable_expansion_joints = false;
        StreetMicroGround g(cfg, 0);
        double sum2 = 0.0;
        constexpr int kN = 1000;
        for (int i = 0; i < kN; ++i) {
            const double z = g.height_at(i * 0.25, 0.0);
            sum2 += z * z;
        }
        rms_mm[ci] = std::sqrt(sum2 / kN) * 1000.0;
    }
    std::printf("         StreetMicroGround ISO 8608 RMS (mm): A=%.2f | B=%.2f | C=%.2f | D=%.2f | E=%.2f\n",
                rms_mm[0], rms_mm[1], rms_mm[2], rms_mm[3], rms_mm[4]);
    for (int i = 0; i < 4; ++i) {
        check("ISO 8608 strict monotonic RMS Class " + std::to_string(i) + " < " + std::to_string(i + 1),
              rms_mm[i + 1] > rms_mm[i] * 1.7);
    }

    // 2. V4 Intersection braking-zone washboard ruts (0.95 m wavelength, 6 mm depth in [24..38] m ahead of crosswalk).
    UrbanStreetConfig wb_off_cfg;
    wb_off_cfg.road_class = IsoRoadClass::ClassA_Highway;
    wb_off_cfg.crown_slope = 0.0;
    wb_off_cfg.enable_manholes = false;
    wb_off_cfg.enable_expansion_joints = false;
    wb_off_cfg.enable_washboard_ruts = false;

    UrbanStreetConfig wb_on_cfg = wb_off_cfg;
    wb_on_cfg.enable_washboard_ruts = true;
    wb_on_cfg.washboard_wavelength_m = 0.95;
    wb_on_cfg.washboard_depth_m = 0.006;

    StreetMicroGround g_off(wb_off_cfg, 0);
    StreetMicroGround g_on(wb_on_cfg, 0);
    double max_diff_zone_mm = 0.0, max_diff_out_mm = 0.0;
    for (int i = 0; i < 400; ++i) {
        const double x = 24.0 + i * 0.035;
        max_diff_zone_mm = std::max(max_diff_zone_mm, std::abs(g_on.height_at(x, 1.5) - g_off.height_at(x, 1.5)) * 1000.0);
    }
    for (int i = 0; i < 200; ++i) {
        const double x = 50.0 + i * 0.1;
        max_diff_out_mm = std::max(max_diff_out_mm, std::abs(g_on.height_at(x, 1.5) - g_off.height_at(x, 1.5)) * 1000.0);
    }
    std::printf("         V4 Braking-Zone Washboard (0.95 m, 6 mm): in-zone peak delta=%.2f mm, out-of-zone delta=%.4f mm\n",
                max_diff_zone_mm, max_diff_out_mm);
    check_range("Washboard braking-zone depth in [3..8 mm]", max_diff_zone_mm, 3.0, 8.0, "mm");
    check("Washboard zero elevation perturbation outside braking zone", max_diff_out_mm < 1e-9);

    // 3. Full-car braking over washboard zone produces stronger suspension velocity excitation than smooth asphalt.
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    auto run_wb_brake = [&](const UrbanStreetConfig& cfg) {
        auto g = std::make_shared<StreetMicroGround>(cfg, 0);
        Simulation s(vela, g);
        s.dt = kDt400;
        s.vehicle.unsprung_dynamics_enabled = true;
        s.vehicle.assists().abs = true;
        s.reset({22.0, 1.5, 0.0}, 0.0, 50.0 / 3.6, 2);
        DriverInput in{};
        in.gear = 2;
        in.clutch = 1.0;
        in.brake = 0.65;
        double sum_v2 = 0.0;
        int n = 0;
        for (int i = 0; i < 400; ++i) {
            s.step(in);
            if (s.body.state.position.x >= 24.5 && s.body.state.position.x <= 37.5) {
                const double sv = s.last.wheels[0].susp_vel_mps;
                sum_v2 += sv * sv;
                ++n;
            }
        }
        return n > 0 ? std::sqrt(sum_v2 / n) : 0.0;
    };
    const double sv_smooth = run_wb_brake(wb_off_cfg);
    const double sv_wb = run_wb_brake(wb_on_cfg);
    std::printf("         Full-Car Washboard Braking Excitation (50 km/h): smooth suspVel RMS=%.3f m/s | washboard=%.3f m/s\n",
                sv_smooth, sv_wb);
    check("Washboard braking zone excites suspension velocity measurably above smooth road", sv_wb > sv_smooth * 1.4);

    nlohmann::json rep = {
        {"schema", "open-grid-val-p3-micro/1"},
        {"iso8608_rms_mm", {{"A", rms_mm[0]}, {"B", rms_mm[1]}, {"C", rms_mm[2]}, {"D", rms_mm[3]}, {"E", rms_mm[4]}}},
        {"washboard_peak_mm", max_diff_zone_mm},
        {"washboard_susp_vel_rms_mps", {{"smooth", sv_smooth}, {"washboard", sv_wb}}}
    };
    check("wrote p3_micro_surface.json", write_json_file(out_path("p3_micro_surface.json"), rep));
}
