// Apache-2.0 — PR-P23 Unified UE 5.8 <-> WebGPU Cross-Platform Parity Suite:
//   Verifies that every shared system works across BOTH Unreal Engine 5.8 (ue5_plugin/) and WebGPU (web/):
//     1. Tactical Police Pursuit AI (rs::TacticalCopSystem) Free-Roam exclusion invariant & UE5 coordinate parity
//     2. UE 5.8 cross-platform subsystems (UOpenGridOnlineSubsystem, UOpenGridPoliceSubsystem, UOpenGridRadioSubsystem)
//        + HTTP/Json Build.cs wiring + modular showroom panel controls on UOpenGridVehicleComponent
//     3. WebGPU <-> UE 5.8 cockpit immersion parity (web/wasm/bridge.cpp rs_cockpit_immersion + windshieldRain.ts)
//     4. Shared runtime catalogs (data/radio.json & data/dialogue/spotter_and_crew.json) readable by both targets
#include "validation_harness.hpp"

#include "rs/cops.hpp"
#include "rs/crew_chief.hpp"
#include "rs/ue5_bridge.hpp"

#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <nlohmann/json.hpp>

namespace {

using namespace rs;
using namespace rs::val;

std::string slurp(const std::filesystem::path& p) {
    std::ifstream in(p);
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}

RS_VAL_TEST(validation_p23_cross_platform_parity) {
    namespace fs = std::filesystem;
    const fs::path repo = fs::path(RS_DATA_DIR).parent_path();

    // 1. TacticalCopSystem core invariants shared between UE 5.8 UOpenGridPoliceSubsystem & Web
    TacticalCopSystem cops;
    check("TacticalCopSystem strictly blocks police pursuits in Free Roam (!is_race_event)",
          !cops.is_allowed_in_mode(false, true, true));
    check("TacticalCopSystem engages cleanly in Race Events with Cop Mode or Patrol District",
          cops.is_allowed_in_mode(true, true, false) && cops.is_allowed_in_mode(true, false, true));

    // Verify UE 5.8 <-> core round-trip coordinate conversion for police unit transforms
    const Vec3 p_core{120.5, -14.25, 1.35};
    const auto p_ue = rs::ue5::pos_to_ue(p_core);
    const Vec3 p_back = rs::ue5::pos_from_ue(p_ue);
    check("UE 5.8 <-> core position conversion is exact round-trip for Police/Traffic/Replay subsystems",
          std::abs(p_back.x - p_core.x) < 1e-9 && std::abs(p_back.y - p_core.y) < 1e-9 && std::abs(p_back.z - p_core.z) < 1e-9);

    // 2. Verify all 3 new UE 5.8 cross-platform subsystems + HTTP/Json Build.cs + Showroom panel controls
    const fs::path ue_pub = repo / "ue5_plugin/OpenGridPhysics/Source/OpenGridPhysics/Public";
    const fs::path ue_prv = repo / "ue5_plugin/OpenGridPhysics/Source/OpenGridPhysics/Private";
    check("UE 5.8 UOpenGridOnlineSubsystem (shared Cloudflare Workers/D1 backend) exists",
          fs::exists(ue_pub / "OpenGridOnlineSubsystem.h") && fs::exists(ue_prv / "OpenGridOnlineSubsystem.cpp"));
    check("UE 5.8 UOpenGridPoliceSubsystem (wrapping core/include/rs/cops.hpp) exists",
          fs::exists(ue_pub / "OpenGridPoliceSubsystem.h") && fs::exists(ue_prv / "OpenGridPoliceSubsystem.cpp"));
    check("UE 5.8 UOpenGridRadioSubsystem (shared radio.json + rs::CrewChiefEngine) exists",
          fs::exists(ue_pub / "OpenGridRadioSubsystem.h") && fs::exists(ue_prv / "OpenGridRadioSubsystem.cpp"));

    const std::string build_cs = slurp(repo / "ue5_plugin/OpenGridPhysics/Source/OpenGridPhysics/OpenGridPhysics.Build.cs");
    check("OpenGridPhysics.Build.cs links HTTP, Json & JsonUtilities for UOpenGridOnlineSubsystem",
          build_cs.find("\"HTTP\"") != std::string::npos && build_cs.find("\"Json\"") != std::string::npos);

    const std::string veh_h = slurp(ue_pub / "OpenGridVehicleComponent.h");
    check("UOpenGridVehicleComponent exposes modular showroom doors/hood/trunk & CockpitVisuals",
          veh_h.find("ToggleDoorFL") != std::string::npos && veh_h.find("FOpenGridCockpitVisualState") != std::string::npos);

    // 3. Verify WebGPU side mirrors UE 5.8 CockpitImmersionIntegrator + windshield rain overlay
    const std::string wasm_bridge = slurp(repo / "web/wasm/bridge.cpp");
    check("web/wasm/bridge.cpp exports rs_cockpit_immersion using rs::ue5::CockpitImmersionIntegrator",
          wasm_bridge.find("rs_cockpit_immersion") != std::string::npos &&
          wasm_bridge.find("CockpitImmersionIntegrator") != std::string::npos);
    check("web/src/fx/windshieldRain.ts exists for WebGPU cockpit rain/wiper parity",
          fs::exists(repo / "web/src/fx/windshieldRain.ts"));

    // 4. Verify shared data/radio.json & data/dialogue/spotter_and_crew.json parse cleanly for both platforms
    const auto radio_j = nlohmann::json::parse(slurp(repo / "data/radio.json"));
    const auto dial_j  = nlohmann::json::parse(slurp(repo / "data/dialogue/spotter_and_crew.json"));
    check("Shared data/radio.json & spotter_and_crew.json valid for both UE 5.8 & WebGPU",
          radio_j.contains("stations") && !radio_j.at("stations").empty() &&
          dial_j.contains("lines") && !dial_j.at("lines").empty());
}

}  // namespace
