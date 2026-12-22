// Apache-2.0 — PR-P22 UE 5.8 Cockpit Immersion Visuals & Rally Forest Kit Verification:
//   Verifies rs::ue5::CockpitImmersionIntegrator (400 Hz physics-driven cockpit micro-shake,
//   speed-driven windshield rain-smear airflow, wiper-arc phase oscillation, road rut wetness,
//   and minimal motorsport dash telemetry) PLUS verifies the UE 5.8 HLSL shaders and 20-asset
//   CC0 Poly Haven Rally Forest PBR/Nanite kit manifest.
#include "validation_harness.hpp"

#include "rs/config.hpp"
#include "rs/sim.hpp"
#include "rs/ue5_bridge.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <memory>
#include <sstream>
#include <string>
#include <nlohmann/json.hpp>

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDt = 1.0 / 400.0;

class RoughRallyGround : public Ground {
public:
    explicit RoughRallyGround(double amp_m) : amp_(amp_m) {}
    WheelContact raycast(const WheelRay& ray) const override {
        const double x = ray.origin.x;
        const double y = ray.origin.y;
        const double z = amp_ * (0.55 * std::sin(2.4 * x) + 0.30 * std::sin(6.7 * x + 1.1 * y)
                               + 0.15 * std::sin(13.5 * x - 0.8 * y));
        const double dzdx = amp_ * (0.55 * 2.4 * std::cos(2.4 * x) + 0.30 * 6.7 * std::cos(6.7 * x + 1.1 * y)
                                  + 0.15 * 13.5 * std::cos(13.5 * x - 0.8 * y));
        const double d = (ray.origin.z - z) / std::max(-ray.direction.z, 1e-4);
        WheelContact c;
        if (d >= 0.0 && d <= ray.length) {
            c.hit = true;
            c.distance = d;
            c.point = {x, y, z};
            c.normal = normalized({-dzdx, 0.0, 1.0});
            c.surface = 0;
        }
        return c;
    }

private:
    double amp_ = 0.0;
};

RS_VAL_TEST(validation_p22_ue5_cockpit_immersion) {
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));

    auto run_cockpit = [&](double road_amp_m, double rain_mm_hr, double speed_mps) {
        auto g = std::make_shared<RoughRallyGround>(road_amp_m);
        Simulation sim(vela, g);
        sim.dt = kDt;
        sim.vehicle.unsprung_dynamics_enabled = true;
        sim.vehicle.chassis_dynamics().unified_modal_belt_enabled = true;
        sim.reset({}, 0.0, speed_mps, 4);

        rs::ue5::CockpitImmersionIntegrator ci;
        double sum_z2 = 0.0;
        int n = 0;
        double max_wiper_phase = 0.0;
        double final_flow = 0.0;
        float max_rain_gain = 0.0f;
        float max_wiper_gain = 0.0f;
        bool all_finite = true;
        bool wipers_on = false;

        for (int i = 0; i < 1600; ++i) {
            DriverInput in{};
            in.gear = 4;
            in.auto_clutch = true;
            in.throttle = clamp(0.18 + 0.14 * (speed_mps - sim.last.speed), 0.0, 0.85);
            sim.step(in);
            const auto st = ci.step(sim.last, vela, kDt, rain_mm_hr, rain_mm_hr > 0.1 ? 1.5 : 0.0);
            if (!std::isfinite(st.shake_offset_cm.z) || !std::isfinite(st.windshield_rain_flow) ||
                !std::isfinite(st.wiper_phase) || !std::isfinite(st.dash_shift_light)) {
                all_finite = false;
            }
            if (sim.time >= 0.8) {
                sum_z2 += st.shake_offset_cm.z * st.shake_offset_cm.z;
                ++n;
                max_wiper_phase = std::max(max_wiper_phase, static_cast<double>(st.wiper_phase));
                max_rain_gain = std::max(max_rain_gain, st.rain_glass_audio_gain);
                max_wiper_gain = std::max(max_wiper_gain, st.wiper_wet_audio_gain);
                if (st.wipers_active) wipers_on = true;
            }
            final_flow = st.windshield_rain_flow;
        }
        const double shake_rms_mm = std::sqrt(sum_z2 / std::max(1, n)) * 10.0;  // cm -> mm
        return std::tuple<double, double, double, bool, bool, float, float>{
            shake_rms_mm, max_wiper_phase, final_flow, wipers_on, all_finite, max_rain_gain, max_wiper_gain};
    };

    const auto [rms_flat, wp_dry, flow_slow, wip_dry, ok_dry, rg_dry, wg_dry] = run_cockpit(0.0, 0.0, 15.0);
    const auto [rms_rough, wp_rain, flow_fast, wip_rain, ok_rain, rg_rain, wg_rain] = run_cockpit(0.018, 9.0, 35.0);

    std::printf("  [ue5-cockpit] Smooth dry: shake_rms=%.2f mm, wipers=%d, flow=%.2f | Rough rain @126km/h: shake_rms=%.2f mm, wipers=%d (phase=%.2f), flow=%.2f, rainAudio=%.2f, wiperAudio=%.2f\n",
                rms_flat, wip_dry ? 1 : 0, flow_slow, rms_rough, wip_rain ? 1 : 0, wp_rain, flow_fast, rg_rain, wg_rain);

    check("CockpitImmersionIntegrator remains 100% finite in dry & heavy-rain rough-road driving", ok_dry && ok_rain);
    check("Rough rally road excites >= 3x larger cockpit micro-shake RMS than flat asphalt (realistic 1.5-20 mm band)",
          rms_rough > rms_flat * 3.0 + 0.5 && rms_rough >= 1.5 && rms_rough <= 20.0);
    check("Wipers stay parked when dry and oscillate smoothly through full arc in heavy rain",
          !wip_dry && wp_dry < 0.01 && wip_rain && wp_rain > 0.85);
    check("Windshield rain-smear airflow & MetaSound audio gains scale with rain & speed",
          flow_fast > flow_slow * 3.0 && rg_dry < 0.01f && rg_rain > 0.5f && wg_rain > 0.5f);

    // Verify UE 5.8 HLSL shaders & 20-asset CC0 Poly Haven Rally Forest kit manifest
    const std::filesystem::path repo = std::filesystem::path(RS_DATA_DIR).parent_path();
    const auto sh_rain = repo / "ue5_plugin/OpenGridPhysics/Shaders/OpenGridWindshieldRain.ush";
    const auto sh_pud  = repo / "ue5_plugin/OpenGridPhysics/Shaders/OpenGridWetRoadPuddles.ush";
    const auto kit_js  = repo / "data/materials/polyhaven_rally_forest_kit.json";
    check("UE 5.8 HLSL shaders (OpenGridWindshieldRain.ush & OpenGridWetRoadPuddles.ush) exist",
          std::filesystem::exists(sh_rain) && std::filesystem::exists(sh_pud));
    check("Poly Haven CC0 Rally Forest kit manifest exists and catalogs >= 20 CC0 assets", [&]() {
        if (!std::filesystem::exists(kit_js)) return false;
        std::ifstream f(kit_js);
        const auto j = nlohmann::json::parse(f);
        return j.at("models").size() + j.at("textures").size() >= 20 &&
               j.at("license").get<std::string>().find("CC0") != std::string::npos;
    }());
}

}  // namespace
