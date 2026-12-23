// Apache-2.0 — PR-P23 Unified UE 5.8 <-> WebGPU Cross-Platform Parity Suite:
//   Police rules and coordinate conversion shared by every host, and the cockpit motion export of core/wasm/bridge.cpp.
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

    // 2. The WebAssembly bridge exports the cockpit motion model
    const std::string wasm_bridge = slurp(repo / "core/wasm/bridge.cpp");
    check("core/wasm/bridge.cpp exports rs_cockpit_immersion using rs::ue5::CockpitImmersionIntegrator",
          wasm_bridge.find("rs_cockpit_immersion") != std::string::npos &&
          wasm_bridge.find("CockpitImmersionIntegrator") != std::string::npos);
}

}  // namespace
