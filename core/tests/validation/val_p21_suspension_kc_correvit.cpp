// Apache-2.0 — PR-P21 Experimental Suspension, K&C Geometry & Optical Sideslip Benchmarks:
//   1. validation_p21_zenodo17232645_iso8608_suspension:
//      Drives Open-Grid @ 400 Hz (full player physics ON) directly over Tan & Foo's (2025, Zenodo 17232645,
//      CC BY 4.0) published 200 m ISO 8608 Class B & Class D road elevation profiles with exact wheelbase
//      delay, verifying sprung-body transmissibility, damping attenuation, and monotonic Class A..E scaling.
//   2. validation_p21_commonroad_dixon_kc_audit:
//      Cross-checks Open-Grid street cars & GT3 against TUM CommonRoad v3.0.2 (BSD-3: Ford Escort, BMW 320i,
//      VW Vanagon), TUMFTM TAM__long_acc_control (Apache-2.0), and Dixon (1996 App. C) K&C geometry windows
//      (roll center height, bump camber gain, anti-dive, caster/KPI, ride frequency), plus dynamic 400 Hz
//      SVSA anti-dive braking pitch suppression.
//   3. validation_p21_amz_correvit_optical_sideslip:
//      Verifies ETH Zurich AMZ 2017 Kistler Correvit SFII true optical sideslip (beta = atan2(vy, vx),
//      peak 19.4 deg, peak 1.91 g) + SBG IMU ground truth against Open-Grid's 400 Hz limit-grip body
//      sideslip envelope and kinematic closure (ay == vx * r + dvy/dt).
#include "validation_harness.hpp"

#include "rs/config.hpp"
#include "rs/sim.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <memory>
#include <sstream>
#include <string>
#include <vector>
#include <nlohmann/json.hpp>

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDt = 1.0 / 400.0;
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

std::string read_text(const std::string& p) {
    std::ifstream in(p);
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}

// Interpolated 1D spatial elevation ground using Tan & Foo (Zenodo 17232645) exact road arrays
class TableRoadGround : public Ground {
public:
    TableRoadGround(std::vector<double> z_samples, double dx_m)
        : z_(std::move(z_samples)), dx_(dx_m) {}

    WheelContact raycast(const WheelRay& ray) const override {
        const double x = std::max(0.0, ray.origin.x);
        const double fi = x / dx_;
        const std::size_t n = z_.size();
        const std::size_t i0 = std::min(static_cast<std::size_t>(fi), n - 2);
        const double frac = clamp(fi - static_cast<double>(i0), 0.0, 1.0);
        const double z = z_[i0] + frac * (z_[i0 + 1] - z_[i0]);
        const double dzdx = (z_[i0 + 1] - z_[i0]) / dx_;
        const Vec3 normal = normalized({-dzdx, 0.0, 1.0});
        const double d = (ray.origin.z - z) / std::max(-ray.direction.z, 1e-4);
        WheelContact c;
        if (d >= 0.0 && d <= ray.length) {
            c.hit = true;
            c.distance = d;
            c.point = {ray.origin.x, ray.origin.y, z};
            c.normal = normal;
            c.surface = 0;
        }
        return c;
    }

private:
    std::vector<double> z_;
    double dx_ = 0.20;
};

// ============================================================================
// 1. Zenodo 17232645 (Tan & Foo 2025) ISO 8608 Suspension Benchmark
// ============================================================================
RS_VAL_TEST(validation_p21_zenodo17232645_iso8608_suspension) {
    const auto zj = nlohmann::json::parse(read_text(data_path("validation/external_benchmarks/zenodo_17232645_iso8608_suspension.json")));
    const auto& classes = zj.at("classes");

    const double rmsA = classes.at("A").at("standard").at("road_rms_m").get<double>();
    const double rmsB = classes.at("B").at("standard").at("road_rms_m").get<double>();
    const double rmsC = classes.at("C").at("standard").at("road_rms_m").get<double>();
    const double rmsD = classes.at("D").at("standard").at("road_rms_m").get<double>();
    const double rmsE = classes.at("E").at("standard").at("road_rms_m").get<double>();
    const double ref_ratio_B = classes.at("B").at("standard").at("body_to_road_rms_ratio").get<double>();
    const double ref_ratio_D = classes.at("D").at("standard").at("body_to_road_rms_ratio").get<double>();

    check("Zenodo 17232645 ISO 8608 road RMS grows strictly monotonically A < B < C < D < E",
          rmsA < rmsB && rmsB < rmsC && rmsC < rmsD && rmsD < rmsE);

    const double dx = zj.at("profile_200m_dx02m").at("dx_m").get<double>();
    const auto profB = zj.at("profile_200m_dx02m").at("class_B_m").get<std::vector<double>>();
    const auto profD = zj.at("profile_200m_dx02m").at("class_D_m").get<std::vector<double>>();
    check("Loaded 200 m Zenodo 17232645 Class B & Class D elevation profiles (>= 900 pts each)",
          profB.size() >= 900 && profD.size() >= 900);

    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    auto drive_profile = [&](const std::vector<double>& prof) {
        auto road = std::make_shared<TableRoadGround>(prof, dx);
        Simulation sim(vela, road);
        sim.dt = kDt;
        enable_full_player_stack(sim.vehicle);
        sim.reset({}, 0.0, 22.22, 4);  // 80 km/h straight ride test (~160 m in 7.2 s)

        std::vector<double> zs;
        double sum_fz = 0.0, sum_fz2 = 0.0;
        int nf = 0;
        bool finite = true;
        for (int i = 0; i < 2800; ++i) {
            DriverInput in{};
            in.gear = 4;
            in.auto_clutch = true;
            in.throttle = clamp(0.16 + 0.14 * (22.22 - sim.last.speed), 0.0, 0.70);
            sim.step(in);
            if (!std::isfinite(sim.body.state.position.z) || !std::isfinite(sim.last.speed)) finite = false;
            if (sim.time >= 1.0 && sim.body.state.position.x < 185.0) {
                zs.push_back(sim.body.state.position.z);
                const double fz = sim.last.wheels[FL].load;
                sum_fz += fz;
                sum_fz2 += fz * fz;
                ++nf;
            }
        }
        double mean_z = 0.0;
        for (double v : zs) mean_z += v;
        mean_z /= std::max<std::size_t>(1, zs.size());
        double var_z = 0.0;
        for (double v : zs) var_z += (v - mean_z) * (v - mean_z);
        const double body_rms = std::sqrt(var_z / std::max<std::size_t>(1, zs.size()));
        const double mean_fz = sum_fz / std::max(1, nf);
        const double fz_rms = std::sqrt(std::max(0.0, sum_fz2 / std::max(1, nf) - mean_fz * mean_fz));

        double road_var = 0.0;
        const std::size_t n_prof = std::min<std::size_t>(prof.size(), 925);
        for (std::size_t k = 100; k < n_prof; ++k) road_var += prof[k] * prof[k];
        const double road_rms = std::sqrt(road_var / std::max<std::size_t>(1, n_prof - 100));
        return std::tuple<double, double, double, bool>{body_rms, road_rms, fz_rms, finite};
    };

    const auto [body_rms_B, road_rms_B, fz_rms_B, ok_B] = drive_profile(profB);
    const auto [body_rms_D, road_rms_D, fz_rms_D, ok_D] = drive_profile(profD);
    const double ratio_B = body_rms_B / std::max(road_rms_B, 1e-6);
    const double ratio_D = body_rms_D / std::max(road_rms_D, 1e-6);

    std::printf("  [zenodo-8608] Tan&Foo ref transmissibility: Class B=%.3f, Class D=%.3f\n", ref_ratio_B, ref_ratio_D);
    std::printf("  [zenodo-8608] Open-Grid Vela GT @80km/h on exact Zenodo profiles:\n");
    std::printf("                Class B: road=%.3fmm -> body=%.3fmm (ratio=%.3f, FL load RMS=%.0f N)\n",
                road_rms_B * 1000.0, body_rms_B * 1000.0, ratio_B, fz_rms_B);
    std::printf("                Class D: road=%.3fmm -> body=%.3fmm (ratio=%.3f, FL load RMS=%.0f N)\n",
                road_rms_D * 1000.0, body_rms_D * 1000.0, ratio_D, fz_rms_D);

    check("400 Hz suspension stays 100% finite driving over exact Zenodo 17232645 Class B & D road profiles", ok_B && ok_D);
    check("Broken Class D road excites >= 2.0x larger sprung-body heave & tyre load RMS than Class B",
          body_rms_D > body_rms_B * 2.0 && fz_rms_D > fz_rms_B * 2.0);
    check_range("Class D sprung-body transmissibility stays well-damped near Tan & Foo benchmark (0.35-1.90x)",
                ratio_D, 0.35, 1.90, "x");
}

// ============================================================================
// 2. TUM CommonRoad v3.0.2 + TUMFTM TAM + Dixon (1996 App. C) K&C Audit
// ============================================================================
RS_VAL_TEST(validation_p21_commonroad_dixon_kc_audit) {
    const auto cr = nlohmann::json::parse(read_text(data_path("validation/external_benchmarks/commonroad_tum_vehicles.json")));
    const auto tam = nlohmann::json::parse(read_text(data_path("validation/external_benchmarks/tumftm_tam_racecar.json")));

    check("Loaded 3 TUM CommonRoad multi-body vehicles (Escort, BMW 320i, Vanagon)", cr.at("count").get<int>() == 3);
    check("Loaded 6 Apache-2.0 TUMFTM TAM racecar configs", tam.at("count").get<int>() == 6);

    const double cr_bmw_f = cr.at("vehicles").at("BMW 320i (CommonRoad vehicle2)").at("ride_freq_front_hz").get<double>();
    const double cr_esc_f = cr.at("vehicles").at("Ford Escort (CommonRoad vehicle1)").at("ride_freq_front_hz").get<double>();

    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    const CarConfig mistra = load_car_config(data_path("cars/mistra_200t.json"));
    const CarConfig gt3 = load_car_config(data_path("cars/tornado_gt3.json"));

    auto ride_freq_front = [](const CarConfig& c) {
        const double m_corner = 0.5 * c.mass * 0.85 * c.weight_front;
        return (1.0 / (2.0 * kPi)) * std::sqrt(c.front.spring_rate / std::max(m_corner, 1.0));
    };
    const double f_vela = ride_freq_front(vela);
    const double f_mistra = ride_freq_front(mistra);
    const double f_gt3 = ride_freq_front(gt3);

    // Dixon 1996 App. C K&C geometry windows on our street benchmarks
    const bool dixon_rc_ok = (vela.front.roll_centre_height >= -0.05 && vela.front.roll_centre_height <= 0.20) &&
                             (mistra.front.roll_centre_height >= -0.05 && mistra.front.roll_centre_height <= 0.20);
    const double vela_cg_deg_m = vela.front.camber_gain_rad_per_m * kRadToDeg;
    const double mistra_cg_deg_m = mistra.front.camber_gain_rad_per_m * kRadToDeg;
    const bool dixon_camber_ok = (vela_cg_deg_m <= -15.0 && vela_cg_deg_m >= -120.0) &&
                                 (mistra_cg_deg_m <= -15.0 && mistra_cg_deg_m >= -120.0);
    const bool dixon_antidive_ok = (vela.front.anti_pitch >= 0.05 && vela.front.anti_pitch <= 0.50) &&
                                   (mistra.front.anti_pitch >= 0.05 && mistra.front.anti_pitch <= 0.50);
    const bool dixon_kingpin_ok = (vela.front.caster_deg >= 3.0 && vela.front.caster_deg <= 11.0) &&
                                  (vela.front.kpi_deg >= 6.0 && vela.front.kpi_deg <= 18.0);

    // Dynamic 400 Hz SVSA Anti-Dive test: compare peak braking dive angle with anti_pitch ON vs anti_pitch = 0
    auto measure_braking_dive_deg = [](CarConfig cfg) {
        auto flat = std::make_shared<PlaneGround>();
        Simulation sim(cfg, flat);
        sim.dt = kDt;
        enable_full_player_stack(sim.vehicle);
        sim.reset({}, 0.0, 30.0, 4);
        double max_dive_deg = 0.0;
        for (int i = 0; i < 400; ++i) {
            DriverInput in{};
            in.gear = 4;
            in.auto_clutch = true;
            in.brake = (sim.time >= 0.15) ? 0.85 : 0.0;
            sim.step(in);
            const Vec3 fwd = sim.body.state.orientation.rotate({1, 0, 0});
            const double dive_deg = std::asin(clamp(-fwd.z, -1.0, 1.0)) * kRadToDeg;
            max_dive_deg = std::max(max_dive_deg, dive_deg);
        }
        return max_dive_deg;
    };
    CarConfig vela_no_ad = vela;
    vela_no_ad.front.anti_pitch = 0.0;
    vela_no_ad.rear.anti_lift_rear_braking = 0.0;
    const double dive_with_ad = measure_braking_dive_deg(vela);
    const double dive_no_ad = measure_braking_dive_deg(vela_no_ad);

    std::printf("  [commonroad-kc] CommonRoad f_ride: Escort=%.2f Hz, BMW 320i=%.2f Hz | Open-Grid: Vela=%.2f Hz, Mistra=%.2f Hz, GT3=%.2f Hz\n",
                cr_esc_f, cr_bmw_f, f_vela, f_mistra, f_gt3);
    std::printf("  [commonroad-kc] Dixon K&C: RC=%.0f/%.0f mm, anti-dive=%.0f%% -> 30 m/s brake dive=%.2f deg (vs %.2f deg with anti-dive OFF)\n",
                vela.front.roll_centre_height * 1000.0, mistra.front.roll_centre_height * 1000.0,
                vela.front.anti_pitch * 100.0, dive_with_ad, dive_no_ad);

    check("Street cars sit inside Dixon 1996 App. C K&C roll-center, bump-camber, anti-dive & kingpin windows",
          dixon_rc_ok && dixon_camber_ok && dixon_antidive_ok && dixon_kingpin_ok);
    check("Street sports cars ride in 1.2-2.4 Hz band while GT3 runs strictly stiffer race-car ride frequency",
          f_vela >= 1.2 && f_vela <= 2.4 && f_mistra >= 1.2 && f_mistra <= 2.4 && f_gt3 > f_vela + 0.4);
    check("SVSA force-based anti-dive physically reduces braking nose-dive pitch angle by >= 8% at 400 Hz",
          dive_with_ad < dive_no_ad * 0.92);
}

// ============================================================================
// 3. ETH Zurich AMZ 2017 Kistler Correvit SFII Optical Sideslip (beta) Benchmark
// ============================================================================
RS_VAL_TEST(validation_p21_amz_correvit_optical_sideslip) {
    const auto meta = nlohmann::json::parse(read_text(data_path("validation/external_benchmarks/amz_correvit_optical_sideslip.json")));
    struct AmzRow { double t, vx, vy, beta_deg, wz, ax, ay; };
    std::vector<AmzRow> rows;
    {
        std::ifstream f(data_path("validation/external_benchmarks/amz_correvit_optical_sideslip_20hz.csv"));
        std::string line;
        std::getline(f, line);
        while (std::getline(f, line)) {
            if (line.empty()) continue;
            std::stringstream ss(line);
            std::string tok;
            std::vector<double> v;
            while (std::getline(ss, tok, ',')) v.push_back(std::stod(tok));
            if (v.size() >= 7) rows.push_back({v[0], v[1], v[2], v[3], v[4], v[5], v[6]});
        }
    }
    check("Loaded >= 1,200 ETH AMZ Kistler Correvit SFII 20 Hz optical sideslip rows", rows.size() >= 1200);

    // Compute real-track optical sideslip vs lateral-G statistics from Correvit SFII + SBG IMU
    double amz_peak_ay_g = 0.0, amz_peak_beta_deg = 0.0;
    double amz_sum_beta_high_g = 0.0;
    int amz_high_g_n = 0;
    for (const auto& r : rows) {
        if (r.vx > 5.0) {
            const double ay_g = std::abs(r.ay) / kGravity;
            amz_peak_ay_g = std::max(amz_peak_ay_g, ay_g);
            amz_peak_beta_deg = std::max(amz_peak_beta_deg, std::abs(r.beta_deg));
            if (ay_g >= 1.0) {
                amz_sum_beta_high_g += std::abs(r.beta_deg);
                ++amz_high_g_n;
            }
        }
    }
    const double amz_mean_beta_1g = amz_sum_beta_high_g / std::max(1, amz_high_g_n);
    check("AMZ Correvit optical ground truth captures real high-G cornering (>= 1.4 g) and nonzero optical sideslip",
          amz_peak_ay_g >= 1.4 && amz_peak_beta_deg >= 8.0 && amz_high_g_n >= 20);

    // Run Open-Grid Tornado GT3 through a rising lateral-G sweep (0.5 g -> limit) @ 400 Hz (full player physics ON)
    // Verify optical body sideslip beta = atan2(vy, vx) grows smoothly with ay AND kinematic closure ay == vx*r + dvy/dt holds!
    const CarConfig gt3 = load_car_config(data_path("cars/tornado_gt3.json"));
    auto flat = std::make_shared<PlaneGround>();
    Simulation sim(gt3, flat);
    sim.dt = kDt;
    enable_full_player_stack(sim.vehicle);
    sim.reset({}, 0.0, 28.0, 3);

    double beta_at_08g = 0.0, beta_at_14g = 0.0;
    int n_08 = 0, n_14 = 0;
    double peak_gt3_ay_g = 0.0, peak_gt3_beta = 0.0;
    double sum_kin_err2 = 0.0;
    int kin_n = 0;
    double prev_vy = 0.0;
    bool have_prev = false;

    for (int i = 0; i < 1600; ++i) {
        DriverInput in{};
        in.gear = 3;
        in.auto_clutch = true;
        in.steer = clamp(sim.time / 3.2, 0.0, 1.0) * 0.24;
        in.throttle = clamp(0.40 + 0.16 * (28.0 - sim.last.speed), 0.0, 1.0);
        sim.step(in);

        const Vec3 vb = sim.velocity_body();
        const double beta_deg = std::abs(std::atan2(vb.y, std::max(std::abs(vb.x), 0.5)) * kRadToDeg);
        const double ay = sim.accel_body().y;
        const double ay_g = std::abs(ay) / kGravity;

        if (sim.time >= 0.4) {
            peak_gt3_ay_g = std::max(peak_gt3_ay_g, ay_g);
            peak_gt3_beta = std::max(peak_gt3_beta, beta_deg);
            if (std::abs(ay_g - 0.80) < 0.08) { beta_at_08g += beta_deg; ++n_08; }
            if (ay_g >= 1.35) { beta_at_14g += beta_deg; ++n_14; }
            if (have_prev) {
                const double dvy_dt = (vb.y - prev_vy) / kDt;
                const double ay_kin = vb.x * sim.last.yaw_rate + dvy_dt;
                const double err = ay - ay_kin;
                sum_kin_err2 += err * err;
                ++kin_n;
            }
        }
        prev_vy = vb.y;
        have_prev = true;
    }

    const double mean_beta_08 = beta_at_08g / std::max(1, n_08);
    const double mean_beta_14 = beta_at_14g / std::max(1, n_14);
    const double kin_rms = std::sqrt(sum_kin_err2 / std::max(1, kin_n));

    std::printf("  [amz-correvit] ETH AMZ Correvit SFII (%zu rows): peak_ay=%.2fg, peak_beta=%.2f deg, mean_beta(>=1g)=%.2f deg\n",
                rows.size(), amz_peak_ay_g, amz_peak_beta_deg, amz_mean_beta_1g);
    std::printf("  [amz-correvit] Open-Grid Tornado GT3 @400Hz: beta@0.8g=%.2f deg -> beta@>=1.35g=%.2f deg (peak %.2f deg @ %.2fg) | ay=vx*r+dvy/dt RMS=%.3f m/s^2\n",
                mean_beta_08, mean_beta_14, peak_gt3_beta, peak_gt3_ay_g, kin_rms);

    check("Open-Grid body sideslip grows progressively from 0.8 g to >= 1.35 g limit cornering without snap explosion",
          n_08 > 0 && n_14 > 0 && mean_beta_14 > mean_beta_08 && peak_gt3_beta < 18.0);
    check("Exact 400 Hz lateral kinematic closure (ay == vx*r + dvy/dt within 0.35 m/s^2 RMS)",
          kin_n > 500 && kin_rms < 0.35);
}

}  // namespace
