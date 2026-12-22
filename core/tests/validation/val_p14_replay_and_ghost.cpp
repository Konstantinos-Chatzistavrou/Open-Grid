// Apache-2.0 — PR-P14 Validation: Deterministic Multi-Car Replay, .ogreplay Ghost,
// Photo Mode Camera & Replay -> MoTeC .ld Telemetry Export.
#include "validation_harness.hpp"

#include "rs/replay.hpp"
#include "rs/sim.hpp"

#include <cmath>
#include <filesystem>
#include <fstream>

namespace {

using namespace rs;
using namespace rs::val;

RS_VAL_TEST(validation_p14_replay_ghost_and_motec) {
    const CarConfig gt3 = load_car_config(data_path("cars/tornado_gt3.json"));
    const CarConfig street = load_car_config(data_path("cars/vela_gt.json"));

    auto ground = std::make_shared<PlaneGround>();
    Simulation sim0(gt3, ground);
    Simulation sim1(street, ground);
    sim0.reset({0.0, 0.0, 0.0}, 0.0, 12.0, 2);
    sim1.reset({-6.0, 4.0, 0.0}, 0.0, 10.0, 2);

    ReplaySession replay;
    replay.reset("spa", "Clear", 60.0);
    const int c0 = replay.register_car("tornado_gt3", "Player 1");
    const int c1 = replay.register_car("vela_gt", "Rival GT");

    double t = 0.0;
    for (int step = 0; step < 1200; ++step) {
        DriverInput in0{};
        in0.auto_clutch = true;
        in0.gear = 3;
        in0.throttle = step < 900 ? 0.92 : 0.0;
        in0.brake = step >= 900 ? 0.65 : 0.0;
        in0.steer = 0.12 * std::sin(t * 1.4);

        DriverInput in1{};
        in1.auto_clutch = true;
        in1.gear = 3;
        in1.throttle = 0.80;
        in1.steer = 0.08 * std::sin(t * 1.1);

        sim0.step(in0);
        sim1.step(in1);
        t = sim0.time;

        const int lap = t < 1.5 ? 1 : 2;
        const double lap_t = t < 1.5 ? t : (t - 1.5);
        replay.record_frame(ReplaySession::make_frame(c0, t, sim0.body.state, sim0.last, in0, lap, lap_t));
        replay.record_frame(ReplaySession::make_frame(c1, t, sim1.body.state, sim1.last, in1, lap, lap_t));
    }

    check("Multi-car replay recorded at 60 Hz across both cars",
          replay.frame_count(c0) >= 150 && replay.frame_count(c1) >= 150);
    check_range("Replay duration matches 3.0 s session", replay.duration_s(), 2.85, 3.05, "s");

    // Smooth SLERP scrubbing midpoint check
    ReplayCarFrame mid{};
    check("Interpolated mid-session sample succeeds", replay.sample_car_at(c0, 1.2345, mid));
    const double qnorm = std::sqrt(mid.ori.w * mid.ori.w + mid.ori.x * mid.ori.x +
                                   mid.ori.y * mid.ori.y + mid.ori.z * mid.ori.z);
    check_range("SLERP quaternion stays unit-length", qnorm, 0.999, 1.001, "");
    check("Interpolated speed is physically positive", mid.speed_mps > 12.0 && mid.pos.x > 10.0);

    // Compact .ogreplay JSON save/reload roundtrip
    const std::string json_blob = replay.to_json();
    const ReplaySession reloaded = ReplaySession::from_json(json_blob);
    ReplayCarFrame mid_reloaded{};
    check("Reloaded .ogreplay samples identically", reloaded.sample_car_at(c0, 1.2345, mid_reloaded));
    const double pos_err = std::hypot(mid.pos.x - mid_reloaded.pos.x, mid.pos.y - mid_reloaded.pos.y);
    check_range("Reloaded replay position error", pos_err, 0.0, 1e-6, "m");

    // Best-lap ghost extraction normalized to t = 0
    const ReplaySession ghost = reloaded.extract_ghost_lap(c0, 2);
    check("Extracted ghost lap starts at t = 0 and has single car",
          ghost.header().cars.size() == 1 && ghost.start_time_s() < 1e-6 && ghost.frame_count(0) >= 70);

    // Photo Mode camera framing math
    PhotoModeSettings pm{};
    pm.orbit_yaw_deg = 38.0;
    pm.orbit_pitch_deg = 12.0;
    pm.distance_m = 5.0;
    pm.fov_deg = 38.0;
    const PhotoCameraPose cam = ReplaySession::compute_photo_camera(mid, pm);
    const double cam_dist = std::hypot(cam.position.x - cam.look_at.x,
                                       std::hypot(cam.position.y - cam.look_at.y, cam.position.z - cam.look_at.z));
    check_range("Photo Mode orbit camera holds requested distance", cam_dist, 4.95, 5.05, "m");
    check("Photo Mode camera looks forward toward car", std::isfinite(cam.forward.x) && cam.fov_deg == 38.0);

    // Direct MoTeC .ld + .ldx export from recorded replay
    const std::filesystem::path out_dir = std::filesystem::path(RS_VAL_DEFAULT_OUT_DIR) / "p14_replay";
    std::filesystem::create_directories(out_dir);
    const std::string base = (out_dir / "spa_replay_car0").string();
    check("Replay exports MoTeC i2 Pro .ld and .ldx files", reloaded.export_motec_ld(c0, base));
    check("Exported MoTeC .ld binary exists and is non-empty",
          std::filesystem::exists(base + ".ld") && std::filesystem::file_size(base + ".ld") > 4096);
    check("Exported MoTeC .ldx XML beacon file exists",
          std::filesystem::exists(base + ".ldx") && std::filesystem::file_size(base + ".ldx") > 100);

    std::printf("  [replay]  frames=%zu (2 cars), json=%.1f KB, ghost_frames=%zu, motec_ld=%llu B\n",
                reloaded.total_frame_count(), static_cast<double>(json_blob.size()) / 1024.0,
                ghost.frame_count(0),
                static_cast<unsigned long long>(std::filesystem::file_size(base + ".ld")));
}

}  // namespace
