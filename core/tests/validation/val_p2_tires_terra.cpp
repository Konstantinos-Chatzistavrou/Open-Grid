// Apache-2.0 — PR-P2 Tire Enveloping, Regularization, 3-Rib Thermals, Persson Wet/Split-Mu & Bekker-Wong Terramechanics Validation.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <memory>
#include <string>
#include <vector>
#include "rs/pinnacle.hpp"
#include "rs/terramechanics.hpp"
#include "rs/tire.hpp"
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDt400 = 1.0 / 400.0;
constexpr double kDeg = 180.0 / kPi;

// Split-mu ground: left half (y >= 0) uses dry surface, right half (y < 0) uses wet/low-mu surface + water film.
class SplitMuGround : public Ground {
public:
    SplitMuGround(int left_surf, int right_surf, double right_water_mm, int left_void_cls = 0, int right_void_cls = 0)
        : ls_(left_surf), rs_(right_surf), rw_(right_water_mm), lvc_(left_void_cls), rvc_(right_void_cls) {}

    WheelContact raycast(const WheelRay& ray) const override {
        WheelContact c;
        if (ray.direction.z >= -1e-6) return c;
        const double t = -ray.origin.z / ray.direction.z;
        if (t < 0.0 || t > ray.length) return c;
        c.hit = true;
        c.distance = t;
        c.point = ray.origin + ray.direction * t;
        c.normal = {0.0, 0.0, 1.0};
        const bool is_left = (c.point.y >= 0.0);
        c.surface = is_left ? ls_ : rs_;
        c.water_depth_mm = is_left ? 0.0 : rw_;
        c.asphalt_void_class = is_left ? lvc_ : rvc_;
        return c;
    }

private:
    int ls_, rs_;
    double rw_;
    int lvc_, rvc_;
};

// Uniform ground with selectable asphalt void class, water film, and soil rut pass count.
class SurfaceTestGround : public Ground {
public:
    SurfaceTestGround(int surface, double water_mm, int void_cls = 0, double rut_passes = 0.0)
        : surf_(surface), water_(water_mm), vcls_(void_cls), rut_(rut_passes) {}

    WheelContact raycast(const WheelRay& ray) const override {
        WheelContact c;
        if (ray.direction.z >= -1e-6) return c;
        const double t = -ray.origin.z / ray.direction.z;
        if (t < 0.0 || t > ray.length) return c;
        c.hit = true;
        c.distance = t;
        c.point = ray.origin + ray.direction * t;
        c.normal = {0.0, 0.0, 1.0};
        c.surface = surf_;
        c.water_depth_mm = water_;
        c.asphalt_void_class = vcls_;
        c.soil_rut_passes = rut_;
        return c;
    }

private:
    int surf_;
    double water_;
    int vcls_;
    double rut_;
};

}  // namespace

// =========================================================================
// CTest 1: Tandem Elliptical Cam Enveloping, Standing Wave, Regularization & 3-Rib I/M/O
// =========================================================================
RS_VAL_TEST(validation_p2_enveloping_and_spin) {
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    const TireParams& tp = vela.tire_front;

    // 1. MF-Swift tandem elliptical cam filter over a 55 mm step and a 0.40 m wavelength cleat.
    {
        const double x_step[3] = {-0.09, 0.0, +0.09};
        const double z_flat[3] = {0.0, 0.0, 0.0};
        const double z_ramp[3] = {0.0, 0.0, 0.055};
        const double z_crest[3] = {0.0, 0.040, 0.0};

        const EnvelopingResult e_flat = evaluate_tandem_cam(z_flat, x_step, 3, tp, 0.09, 0.015, 0.0, 0.0);
        const EnvelopingResult e_ramp = evaluate_tandem_cam(z_ramp, x_step, 3, tp, 0.09, 0.025, 0.4, 0.0);
        const EnvelopingResult e_crest = evaluate_tandem_cam(z_crest, x_step, 3, tp, 0.09, 0.020, 0.0, 0.0);

        std::printf("         MF-Swift Tandem Elliptical Cam Enveloping:\n"
                    "           Flat : h=%.4f m, slope=%+.3f, curv=%+.2f 1/m, Fz=%.0f N, Re=%.4f m\n"
                    "           Step : h=%.4f m, slope=%+.3f, curv=%+.2f 1/m, Fz=%.0f N, Re=%.4f m\n"
                    "           Crest: h=%.4f m, slope=%+.3f, curv=%+.2f 1/m, Fz=%.0f N, Re=%.4f m\n",
                    e_flat.effective_height_m, e_flat.effective_slope_tan, e_flat.effective_curvature, e_flat.dynamic_fz_n, e_flat.effective_radius_m,
                    e_ramp.effective_height_m, e_ramp.effective_slope_tan, e_ramp.effective_curvature, e_ramp.dynamic_fz_n, e_ramp.effective_radius_m,
                    e_crest.effective_height_m, e_crest.effective_slope_tan, e_crest.effective_curvature, e_crest.dynamic_fz_n, e_crest.effective_radius_m);

        check("Tandem cam flat road: zero effective slope", std::abs(e_flat.effective_slope_tan) < 1e-9);
        check("Tandem cam step-up: positive effective ramp slope & raised effective height",
              e_ramp.effective_slope_tan > 0.15 && e_ramp.effective_height_m > e_flat.effective_height_m + 0.015);
        check("Tandem cam dynamic Fz = Cz*rho + Kz*rho_dot increases with compression rate",
              e_ramp.dynamic_fz_n > e_flat.dynamic_fz_n + 2000.0);
        check("Tandem cam nonlinear loaded radius R_e < R_0 under load",
              e_flat.effective_radius_m < tp.radius && e_ramp.effective_radius_m < e_flat.effective_radius_m);
        check("Tandem cam cleat crest: finite nonzero curvature", std::abs(e_crest.effective_curvature) > 0.1);
    }

    // 2. High-speed standing-wave rolling-resistance spike & under-inflation onset shift.
    {
        TireParams v_rated = tp;
        v_rated.speed_rating_mps = 70.0;  // 252 km/h rating
        const double crr_cruise = rolling_resistance_coeff(v_rated, 30.0, 0.0);
        const double crr_below = rolling_resistance_coeff(v_rated, 55.0, 0.0);
        const double crr_over = rolling_resistance_coeff(v_rated, 80.0, 0.0);
        const double crr_over_lowp = rolling_resistance_coeff(v_rated, 80.0, -0.25);
        std::printf("         Standing-Wave Rolling Resistance (speed_rating=70 m/s): Crr@30=%.4f, @55=%.4f, @80=%.4f, @80(lowP)=%.4f\n",
                    crr_cruise, crr_below, crr_over, crr_over_lowp);
        check("Standing wave: C_rr spikes significantly above speed rating", crr_over > crr_below * 1.5);
        check("Standing wave: under-inflated tyre spikes harder/earlier", crr_over_lowp > crr_over * 1.15);
    }

    // 3. Optional MF 6.2 ply-steer & conicity offsets (0 by default, predictable when set).
    {
        TireParams p_sym = tp;
        TireParams p_ply = tp;
        p_ply.ply_steer_alpha_rad = 0.004;
        p_ply.conicity_fy_ratio = 0.015;
        TireOperating op;
        op.enable_mf62_hybrid = false;
        op.enable_contact_patch_grid = false;
        const TireForces f0 = magic_formula(p_sym, 0.0, 0.0, 4000.0, 1.0, 0.0, op);
        const TireForces f1 = magic_formula(p_ply, 0.0, 0.0, 4000.0, 1.0, 0.0, op);
        check("Default ply-steer/conicity gives exact zero lateral force at alpha=0", std::abs(f0.fy) < 1e-9);
        check("Configured ply-steer + conicity produces realistic on-center Fy offset", f1.fy > 100.0 && f1.fy < 900.0);
    }

    // 4. Low-speed slip regularization & semi-implicit wheel spin: rock-solid hold on 15% uphill slope.
    {
        const double slope_rad = std::atan(0.15);
        const Vec3 slope_n{-std::sin(slope_rad), 0.0, std::cos(slope_rad)};
        auto slope_g = std::make_shared<PlaneGround>(slope_n, 0);
        Simulation s(vela, slope_g);
        s.dt = kDt400;
        s.reset({}, 0.0, 0.0, 1);
        s.body.state.orientation = Quat::from_axis_angle({0.0, 1.0, 0.0}, -slope_rad);
        DriverInput hold{};
        hold.gear = 1;
        hold.clutch = 1.0;
        hold.brake = 0.8;
        for (int i = 0; i < 400; ++i) s.step(hold);  // 1.0 s settle onto 15% slope
        const Vec3 p0 = s.body.state.position;
        double max_w_abs = 0.0;
        for (int i = 0; i < 2000; ++i) {  // 5.0 s hold at 400 Hz
            s.step(hold);
            for (int w = 0; w < 4; ++w) max_w_abs = std::max(max_w_abs, std::abs(s.last.wheels[w].angular_velocity));
        }
        const double drift_m = length(s.body.state.position - p0);
        std::printf("         Low-Speed 15%% Hill Hold (5.0 s @ 400 Hz): drift=%.5f m, max|omega|=%.4f rad/s\n", drift_m, max_w_abs);
        check_range("15% slope hill-hold drift over 5.0 s [< 0.02 m]", drift_m, 0.0, 0.02, "m");
        check_range("15% slope wheel spin chatter [< 0.05 rad/s]", max_w_abs, 0.0, 0.05, "rad/s");
    }

    // 5. V4 3-Rib I/M/O Inflation Pressure Crown (over-inflated) vs Cup (under-inflated) thermal test.
    {
        auto run_rib_heat = [&](double cold_kpa) {
            TireParams p = tp;
            p.p_nominal_kpa = 220.0;
            p.p_cold_kpa = cold_kpa;
            TireCondition tc;
            tc.temperature_c = tc.surface_c = tc.inner_c = tc.middle_c = tc.outer_c = tc.flash_c = 50.0;
            tc.inner_air_c = 36.5;
            tc.last_carcass_c_ = tc.temperature_c;
            tc.last_inner_air_c_ = tc.inner_air_c;
            tc.pressure_kpa = tc.ideal_gas_pressure_kpa(&p);
            for (int i = 0; i < 600; ++i) {
                tc.update_zones(6500.0, 4000.0, 35.0, 0.0, 0.0, -1.0, 106.0, i * 0.2, 0.05, &p);
            }
            return tc;
        };
        const TireCondition over_p = run_rib_heat(255.0);   // over-inflated (+25% hot)
        const TireCondition under_p = run_rib_heat(135.0);  // under-inflated (-28% hot)
        const double over_sh = 0.5 * (over_p.inner_c + over_p.outer_c);
        const double under_sh = 0.5 * (under_p.inner_c + under_p.outer_c);
        std::printf("         3-Rib I/M/O Pressure Profile:\n"
                    "           Over-inflated  (%.0f kPa): In=%.1f C, Mid=%.1f C, Out=%.1f C\n"
                    "           Under-inflated (%.0f kPa): In=%.1f C, Mid=%.1f C, Out=%.1f C\n",
                    over_p.pressure_kpa, over_p.inner_c, over_p.middle_c, over_p.outer_c,
                    under_p.pressure_kpa, under_p.inner_c, under_p.middle_c, under_p.outer_c);
        check("V4 3-Rib over-inflation: Middle rib hotter than shoulders", over_p.middle_c > over_sh + 1.5);
        check("V4 3-Rib under-inflation: Inner+Outer shoulders hotter than Middle rib", under_sh > under_p.middle_c + 1.0);
    }
}

// =========================================================================
// CTest 2: Persson RoadSaW Micro-Film, Asphalt Void Classes & Split-Mu Braking
// =========================================================================
RS_VAL_TEST(validation_p2_wet_roadsaw_and_split_mu) {
    // 1. RoadSaW 10..200 um Persson micro-film decay across AC-13, SMA-13, and porous OGFC-13 asphalt.
    const std::array<double, 6> films_um = {0.0, 10.0, 25.0, 50.0, 100.0, 200.0};
    nlohmann::json roadsaw_j = nlohmann::json::array();
    std::printf("         Persson RoadSaW Wet Micro-Film Grip (v = 15 m/s):\n"
                "           Film(um) | AC-13(Dense) | SMA-13(Stone) | OGFC-13(Porous)\n");
    for (double h_um : films_um) {
        const double mu_ac = persson_wet_microfilm_mu(h_um, AsphaltVoidClass::AC13_Dense, 15.0);
        const double mu_sma = persson_wet_microfilm_mu(h_um, AsphaltVoidClass::SMA13_StoneMastic, 15.0);
        const double mu_ogfc = persson_wet_microfilm_mu(h_um, AsphaltVoidClass::OGFC13_Porous, 15.0);
        std::printf("           %8.0f | %12.3f | %13.3f | %15.3f\n", h_um, mu_ac, mu_sma, mu_ogfc);
        if (h_um >= 10.0) {
            check("Persson void ordering at " + std::to_string(static_cast<int>(h_um)) + " um (OGFC > SMA > AC)",
                  mu_ogfc > mu_sma && mu_sma > mu_ac);
        }
        roadsaw_j.push_back({{"film_um", h_um}, {"ac13", mu_ac}, {"sma13", mu_sma}, {"ogfc13", mu_ogfc}});
    }
    const double ac_200 = persson_wet_microfilm_mu(200.0, AsphaltVoidClass::AC13_Dense, 15.0);
    check_range("Persson AC-13 200 um low-speed wet hysteresis drop [0.70..0.82]", ac_200, 0.70, 0.82, "-");

    // 2. Hydroplaning onset speed ordering across asphalt void classes (2.0 mm water, 220 kPa, new 7.5 mm tread).
    const auto hp_ac = compute_hydroplaning(35.0, 220.0, 0.0, 2.0, 7.5, 0.28, AsphaltVoidClass::AC13_Dense);
    const auto hp_sma = compute_hydroplaning(35.0, 220.0, 0.0, 2.0, 7.5, 0.28, AsphaltVoidClass::SMA13_StoneMastic);
    const auto hp_ogfc = compute_hydroplaning(35.0, 220.0, 0.0, 2.0, 7.5, 0.28, AsphaltVoidClass::OGFC13_Porous);
    check("Porous OGFC-13 raises hydroplaning onset speed over SMA-13 and AC-13",
          hp_ogfc.onset_speed_mps > hp_sma.onset_speed_mps && hp_sma.onset_speed_mps > hp_ac.onset_speed_mps);

    // 3. Full-car 100 km/h wet ABS braking: AC-13 Dense vs OGFC-13 Porous (1.5 mm standing rain).
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    auto run_wet_stop = [&](AsphaltVoidClass cls) {
        auto g = std::make_shared<SurfaceTestGround>(0, 1.5, static_cast<int>(cls), 0.0);
        Simulation s(vela, g);
        s.dt = kDt400;
        s.vehicle.assists().abs = true;
        s.reset({}, 0.0, 100.0 / 3.6, 1);
        const double x0 = s.body.state.position.x;
        bool locked_gt15 = false;
        while (s.time < 12.0) {
            DriverInput in{};
            in.gear = 1;
            in.clutch = 1.0;
            in.brake = std::min(1.0, s.time / 0.12);
            s.step(in);
            const double v = length(s.body.state.velocity);
            if (v > 15.0 / 3.6) {
                for (int w = 0; w < 4; ++w) {
                    if (s.last.wheels[w].angular_velocity * vela.tire(w).radius / v < 0.15) locked_gt15 = true;
                }
            }
            if (v < 0.3) break;
        }
        return std::pair<double, bool>{s.body.state.position.x - x0, locked_gt15};
    };

    const auto [d_ac, lock_ac] = run_wet_stop(AsphaltVoidClass::AC13_Dense);
    const auto [d_ogfc, lock_ogfc] = run_wet_stop(AsphaltVoidClass::OGFC13_Porous);
    std::printf("         Wet 100->0 km/h ABS Braking (1.5 mm water): AC-13=%.2f m | OGFC-13 Porous=%.2f m\n", d_ac, d_ogfc);
    check("Porous OGFC-13 stops shorter than dense AC-13 in 1.5 mm rain", d_ogfc < d_ac - 2.5);
    check("Wet ABS braking has zero wheel lockup > 15 km/h on AC-13 & OGFC-13", !lock_ac && !lock_ogfc);

    // 4. Split-mu 100 -> 0 km/h ABS + ESC braking (left wheels dry asphalt, right wheels wet low-grip surface).
    {
        CarConfig c_split = vela;
        const int dry_idx = c_split.surface_index("asphalt");
        c_split.surface_grip.push_back({"wet_split_low", 0.42});
        const int low_idx = static_cast<int>(c_split.surface_grip.size()) - 1;

        auto g_split = std::make_shared<SplitMuGround>(dry_idx, low_idx, 1.5);
        Simulation s(c_split, g_split);
        s.dt = kDt400;
        s.vehicle.assists().abs = true;
        s.vehicle.assists().esc = true;
        s.reset({}, 0.0, 100.0 / 3.6, 1);
        const double x0 = s.body.state.position.x;
        double max_yaw_deg = 0.0;
        bool locked_gt15 = false;
        // FMVSS 135 Split-Mu 100->0 km/h with realistic driver lane-keeping countersteer (max 0.35 steer) + ABS + ESC.
        double max_lat_m = 0.0;
        while (s.time < 12.0) {
            const Vec3 fwd = s.body.state.orientation.rotate({1.0, 0.0, 0.0});
            const double yaw_rad = det::atan2(fwd.y, fwd.x);
            const double yaw_rate = s.body.state.angular_velocity.z;
            DriverInput in{};
            in.gear = 1;
            in.clutch = 1.0;
            in.brake = std::min(1.0, s.time / 0.12);
            in.steer = clamp(-2.2 * yaw_rad - 0.55 * yaw_rate - 0.25 * s.body.state.position.y, -0.35, 0.35);
            s.step(in);
            max_yaw_deg = std::max(max_yaw_deg, std::abs(yaw_rad * kDeg));
            max_lat_m = std::max(max_lat_m, std::abs(s.body.state.position.y));
            const double v = length(s.body.state.velocity);
            if (v > 15.0 / 3.6) {
                for (int w = 0; w < 4; ++w) {
                    if (s.last.wheels[w].angular_velocity * c_split.tire(w).radius / v < 0.15) locked_gt15 = true;
                }
            }
            if (v < 0.3) break;
        }
        const double stop_m = s.body.state.position.x - x0;
        std::printf("         FMVSS 135 Split-Mu 100->0 km/h (Dry 1.0 | Wet 0.42, ABS+ESC): dist=%.2f m, maxYaw=%.2f deg, maxLat=%.2f m, lockup=%s\n",
                    stop_m, max_yaw_deg, max_lat_m, locked_gt15 ? "YES" : "NO");
        check_range("Split-mu ABS+ESC stopping distance [40..85 m]", stop_m, 40.0, 85.0, "m");
        check_range("Split-mu ABS+ESC yaw deviation stays controlled [< 12 deg]", max_yaw_deg, 0.0, 12.0, "deg");
        check_range("Split-mu ABS+ESC stays within 3.5 m FMVSS lane [|y| < 1.2 m]", max_lat_m, 0.0, 1.2, "m");
        check("Split-mu ABS+ESC zero wheel lockup > 15 km/h", !locked_gt15);
    }

    nlohmann::json rep = {
        {"schema", "open-grid-val-p2-wet/1"},
        {"roadsaw_microfilm", roadsaw_j},
        {"wet_stop_1_5mm_ac13_m", d_ac},
        {"wet_stop_1_5mm_ogfc13_m", d_ogfc}
    };
    check("wrote p2_wet_roadsaw.json", write_json_file(out_path("p2_wet_roadsaw.json"), rep));
}

// =========================================================================
// CTest 3: Bekker-Wong Terramechanics (Gravel, Grass, Mud, Snow & Multi-Pass Rutting)
// =========================================================================
RS_VAL_TEST(validation_p2_terramechanics) {
    using namespace rs::terra;

    // 1. Unit physics checks across all 5 deformable soil types (Fz = 4000 N, b = 0.245 m, l = 0.19 m).
    const auto s_grav = evaluate_bekker_wong(soil_params_for(SoilType::Gravel), 4000.0, 0.245, 0.19, 0.15, 0.10, 0.0);
    const auto s_grass = evaluate_bekker_wong(soil_params_for(SoilType::DryGrass), 4000.0, 0.245, 0.19, 0.15, 0.10, 0.0);
    const auto s_mud = evaluate_bekker_wong(soil_params_for(SoilType::WetMud), 4000.0, 0.245, 0.19, 0.15, 0.10, 0.0);
    const auto s_psnow = evaluate_bekker_wong(soil_params_for(SoilType::PackedSnow), 4000.0, 0.245, 0.19, 0.15, 0.10, 0.0);
    const auto s_dsnow = evaluate_bekker_wong(soil_params_for(SoilType::DeepSnow), 4000.0, 0.245, 0.19, 0.15, 0.10, 0.0);

    // Slip-sinkage & multi-pass rut compaction checks on WetMud & DeepSnow
    const auto s_mud_spin = evaluate_bekker_wong(soil_params_for(SoilType::WetMud), 4000.0, 0.245, 0.19, 0.65, 0.65, 0.0);
    const auto s_snow_rut3 = evaluate_bekker_wong(soil_params_for(SoilType::DeepSnow), 4000.0, 0.245, 0.19, 0.15, 0.10, 3.0);

    std::printf("         Bekker-Wong Soil Unit Matrix (Fz=4000 N, b=0.245 m, l=0.19 m):\n"
                "           Gravel     : z=%5.1f mm | Rc=%5.0f N | Rb=%5.0f N | Fmax=%4.0f N\n"
                "           DryGrass   : z=%5.1f mm | Rc=%5.0f N | Rb=%5.0f N | Fmax=%4.0f N\n"
                "           PackedSnow : z=%5.1f mm | Rc=%5.0f N | Rb=%5.0f N | Fmax=%4.0f N\n"
                "           DeepSnow   : z=%5.1f mm | Rc=%5.0f N | Rb=%5.0f N | Fmax=%4.0f N (pass3: z=%4.1f mm, drag=%4.0f N)\n"
                "           WetMud     : z=%5.1f mm | Rc=%5.0f N | Rb=%5.0f N | Fmax=%4.0f N (spin65%%: z=%4.1f mm)\n",
                s_grav.sinkage_m * 1000.0, s_grav.compaction_drag_n, s_grav.bulldozing_drag_n, s_grav.shear_traction_cap_n,
                s_grass.sinkage_m * 1000.0, s_grass.compaction_drag_n, s_grass.bulldozing_drag_n, s_grass.shear_traction_cap_n,
                s_psnow.sinkage_m * 1000.0, s_psnow.compaction_drag_n, s_psnow.bulldozing_drag_n, s_psnow.shear_traction_cap_n,
                s_dsnow.sinkage_m * 1000.0, s_dsnow.compaction_drag_n, s_dsnow.bulldozing_drag_n, s_dsnow.shear_traction_cap_n,
                s_snow_rut3.sinkage_m * 1000.0, s_snow_rut3.total_drag_n,
                s_mud.sinkage_m * 1000.0, s_mud.compaction_drag_n, s_mud.bulldozing_drag_n, s_mud.shear_traction_cap_n,
                s_mud_spin.sinkage_m * 1000.0);

    check("Bekker-Wong: DeepSnow & WetMud sink deeper than firm Gravel",
          s_dsnow.sinkage_m > s_grav.sinkage_m * 2.0 && s_mud.sinkage_m > s_grav.sinkage_m * 2.0);
    check("Bekker-Wong: slip-sinkage deepens wheel rut under heavy wheelspin in mud",
          s_mud_spin.sinkage_m > s_mud.sinkage_m * 1.35);
    check("Bekker-Wong: multi-pass rut compaction reduces sinkage & drag on pass 3",
          s_snow_rut3.sinkage_m < s_dsnow.sinkage_m * 0.70 && s_snow_rut3.total_drag_n < s_dsnow.total_drag_n * 0.70);
    check("Janosi-Hanamoto: firm Gravel provides higher shear traction cap than WetMud",
          s_grav.shear_traction_cap_n > s_mud.shear_traction_cap_n * 1.40);

    // 2. Full-car 400 Hz off-road coastdown (60 -> 20 km/h) on Asphalt vs Gravel vs Wet Mud + zero-allocation check.
    CarConfig hayate = load_car_config(data_path("cars/hayate.json"));
    const int idx_asphalt = hayate.surface_index("asphalt");
    hayate.surface_grip.push_back({"gravel_test", 0.72});
    hayate.surface_grip.back().first = "gravel";
    const int idx_gravel = static_cast<int>(hayate.surface_grip.size()) - 1;
    hayate.surface_grip.push_back({"mud", 0.45});
    const int idx_mud = static_cast<int>(hayate.surface_grip.size()) - 1;

    auto run_offroad_coast = [&](int surf_idx, double& out_sink_mm, double& out_drag_n, std::uint64_t& out_allocs) {
        auto g = std::make_shared<SurfaceTestGround>(surf_idx, 0.0, 0, 0.0);
        Simulation s(hayate, g);
        s.dt = kDt400;
        s.reset({}, 0.0, 60.0 / 3.6, 1);
        DriverInput in{};
        in.gear = 1;
        in.clutch = 1.0;
        s.step(in);  // warmup
        reset_alloc_count();
        set_alloc_tracking(true);
        double sink_acc = 0.0, drag_acc = 0.0;
        int n = 0;
        while (s.time < 25.0 && length(s.body.state.velocity) > 20.0 / 3.6) {
            s.step(in);
            sink_acc += s.last.wheels[0].soil_sinkage_m * 1000.0;
            drag_acc += s.last.wheels[0].soil_drag_n;
            ++n;
        }
        set_alloc_tracking(false);
        out_allocs = alloc_count();
        out_sink_mm = n > 0 ? sink_acc / n : 0.0;
        out_drag_n = n > 0 ? drag_acc / n : 0.0;
        return s.time;
    };

    double sink_a = 0, drag_a = 0, sink_g = 0, drag_g = 0, sink_m = 0, drag_m = 0;
    std::uint64_t alloc_a = 0, alloc_g = 0, alloc_m = 0;
    const double t_asph = run_offroad_coast(idx_asphalt, sink_a, drag_a, alloc_a);
    const double t_grav = run_offroad_coast(idx_gravel, sink_g, drag_g, alloc_g);
    const double t_mud = run_offroad_coast(idx_mud, sink_m, drag_m, alloc_m);

    std::printf("         Full-Car Off-Road 60->20 km/h Coastdown (Hayate AWD @ 400 Hz):\n"
                "           Asphalt: t=%.2f s | sink=%.1f mm | drag=%.0f N/wheel | allocs=%llu\n"
                "           Gravel : t=%.2f s | sink=%.1f mm | drag=%.0f N/wheel | allocs=%llu\n"
                "           WetMud : t=%.2f s | sink=%.1f mm | drag=%.0f N/wheel | allocs=%llu\n",
                t_asph, sink_a, drag_a, static_cast<unsigned long long>(alloc_a),
                t_grav, sink_g, drag_g, static_cast<unsigned long long>(alloc_g),
                t_mud, sink_m, drag_m, static_cast<unsigned long long>(alloc_m));

    check("Bekker-Wong full-car: zero sinkage/soil drag on rigid Asphalt", sink_a == 0.0 && drag_a == 0.0);
    check("Bekker-Wong full-car: Gravel & WetMud decelerate car faster than Asphalt (mud fastest)",
          t_mud < t_grav && t_grav < t_asph);
    check("Bekker-Wong full-car: ZERO heap allocations in off-road hot loop",
          alloc_a == 0 && alloc_g == 0 && alloc_m == 0);

    nlohmann::json rep = {
        {"schema", "open-grid-val-p2-terramechanics/1"},
        {"coast_60_20_s", {{"asphalt", t_asph}, {"gravel", t_grav}, {"wet_mud", t_mud}}},
        {"mean_sinkage_mm", {{"gravel", sink_g}, {"wet_mud", sink_m}}},
        {"mean_drag_n_per_wheel", {{"gravel", drag_g}, {"wet_mud", drag_m}}}
    };
    check("wrote p2_terramechanics.json", write_json_file(out_path("p2_terramechanics.json"), rep));
}
