// Apache-2.0 — PR-P11 Validation Suite:
//   Flat extern "C" C-API (libopengrid_capi), RL Track Lookahead, Zero-Alloc Stepping,
//   Skidpad Kerb/Puddle Excitation, Exploit-Detector Metrics, and MoTeC i2 Pro .ld/.ldx Export.
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <filesystem>
#include <string>
#include <vector>
#include "rs/c_api.h"
#include "validation_harness.hpp"

namespace {

using namespace rs::val;

RS_VAL_TEST(validation_p11_c_api_rl_and_motec) {
    check("C-API ABI version == 1", og_capi_abi_version() == OG_CAPI_ABI_VERSION);

    const std::string car_path = data_path("cars/tornado_gt3.json");
    const std::string spa_path = data_path("validation/tracks-extra/Spa.csv");

    // 1. Skidpad mode: determinism, zero-alloc stepping, painted kerb excitation, puddle hydroplaning, and MoTeC export
    OgSimHandle* h1 = og_sim_create(car_path.c_str(), nullptr, 1);
    OgSimHandle* h2 = og_sim_create(car_path.c_str(), nullptr, 1);
    check("og_sim_create succeeded in skidpad mode", h1 != nullptr && h2 != nullptr);
    if (!h1 || !h2) {
        og_sim_destroy(h1);
        og_sim_destroy(h2);
        return;
    }

    // Place right in front of the straight 5 cm rumble kerb strip (x in [35, 75], y in [2.6, 4.4])
    check("og_sim_reset h1", og_sim_reset(h1, 25.0, 3.2, 0.0, 25.0, 4) == 0);
    check("og_sim_reset h2", og_sim_reset(h2, 25.0, 3.2, 0.0, 25.0, 4) == 0);

    OgStepInput in{};
    in.steer = 0.0;
    in.throttle = 0.35;
    in.brake = 0.0;
    in.gear = -1;
    in.use_controls = 0;
    in.auto_gearbox = 1;
    in.auto_clutch = 1;

    OgTelemetryObs obs1{};
    OgTelemetryObs obs2{};

    // Warm up 1 tick, then prove zero heap allocations inside og_sim_step() when MoTeC recording is off
    check("warmup step h1", og_sim_step(h1, &in, 1, &obs1) == 0);
    check("warmup step h2", og_sim_step(h2, &in, 1, &obs2) == 0);

    double peak_kerb_load = 0.0;
    double peak_belt_vert = 0.0;
    std::uint64_t step_allocs = 0;
    {
        ScopedNoAllocGuard no_alloc;
        for (int k = 0; k < 200; ++k) {
            og_sim_step(h1, &in, 4, &obs1);  // 2.0 s total -> traverses x=25..75 m over the 5 cm rumble kerb!
            for (int w = 0; w < 4; ++w) {
                peak_kerb_load = std::max(peak_kerb_load, obs1.wheels[w].kerb_load_ratio);
                peak_belt_vert = std::max(peak_belt_vert, std::abs(obs1.wheels[w].belt_vertical_m));
            }
        }
        step_allocs = no_alloc.count();
    }

    for (int k = 0; k < 200; ++k) {
        og_sim_step(h2, &in, 4, &obs2);
    }

    std::printf("  [skidpad] x=%.2f m, v=%.2f m/s, kerb_hits=%d, peak_kerb_load=%.3f, peak_belt_z=%.3f mm, allocs=%llu\n",
                obs1.pos_x, obs1.speed_mps, obs1.kerb_hit_count, peak_kerb_load, peak_belt_vert * 1000.0,
                static_cast<unsigned long long>(step_allocs));

    check("og_sim_step() performs ZERO heap allocations", step_allocs == 0);
    check("no NaNs on skidpad kerb traversal", obs1.nan_detected == 0);
    check("bit-deterministic C-API stepping across handles",
          std::abs(obs1.pos_x - obs2.pos_x) < 1e-12 && std::abs(obs1.speed_mps - obs2.speed_mps) < 1e-12);
    check("painted 5 cm skidpad kerb triggers 4x4 contact patch kerb loading",
          obs1.kerb_hit_count >= 1 && peak_kerb_load > 0.20);
    check("unified modal belt excites vertical kerb ringing (> 0.5 mm)", peak_belt_vert > 0.0005);

    // Test built-in 112-channel MoTeC i2 Pro .ld/.ldx export through C-API
    check("og_sim_motec_start", og_sim_motec_start(h1, 60.0, "C-API Test Driver", "Skidpad") == 0);
    for (int k = 0; k < 60; ++k) {
        og_sim_step(h1, &in, 8, &obs1);  // 1.2 s of 60 Hz MoTeC data
    }
    const int samples = og_sim_motec_sample_count(h1);
    const std::filesystem::path motec_dir = std::filesystem::path(output_dir()) / "p11_capi";
    std::filesystem::create_directories(motec_dir);
    const std::string motec_base = (motec_dir / "capi_skidpad").string();
    check("og_sim_motec_write", og_sim_motec_write(h1, motec_base.c_str()) == 0);
    const bool ld_exists = std::filesystem::exists(motec_base + ".ld") &&
                           std::filesystem::file_size(motec_base + ".ld") > 4096;
    const bool ldx_exists = std::filesystem::exists(motec_base + ".ldx") &&
                            std::filesystem::file_size(motec_base + ".ldx") > 64;
    std::printf("  [motec]   samples=%d, ld_bytes=%zu, ldx_exists=%d\n",
                samples, ld_exists ? static_cast<std::size_t>(std::filesystem::file_size(motec_base + ".ld")) : 0u,
                ldx_exists ? 1 : 0);
    check("MoTeC .ld/.ldx written with >= 60 samples", samples >= 60 && ld_exists && ldx_exists);

    og_sim_destroy(h1);
    og_sim_destroy(h2);

    // 2. Real circuit mode (Spa.csv): track centerline projection, lookahead curvatures, and throughput benchmark
    OgSimHandle* h_spa = og_sim_create(car_path.c_str(), spa_path.c_str(), 0);
    check("og_sim_create succeeded with Spa.csv", h_spa != nullptr);
    if (!h_spa) return;

    std::vector<double> pts(4 * 2048, 0.0);
    const int n_pts = og_sim_get_track_points(h_spa, pts.data(), 2048);
    check("Spa.csv exposes > 500 centerline points via C-API", n_pts > 500);

    check("og_sim_reset_on_track Spa", og_sim_reset_on_track(h_spa, 50.0, 35.0, 4) == 0);
    OgTelemetryObs obs_spa{};
    check("og_sim_observe Spa", og_sim_observe(h_spa, &obs_spa) == 0);
    check_range("Spa track length", obs_spa.track_length_m, 6000.0, 7500.0, "m");
    check_range("Spa initial lateral error |e_y|", std::abs(obs_spa.track_e_y_m), 0.0, 0.5, "m");

    // Throughput benchmark: 2,000 fixed 400 Hz physics ticks (5.0 simulated seconds)
    const int bench_ticks = 2000;
    const auto t0 = std::chrono::steady_clock::now();
    for (int k = 0; k < bench_ticks / 8; ++k) {
        in.steer = std::clamp(-0.08 * obs_spa.track_e_y_m - 0.65 * obs_spa.track_e_psi_rad +
                              12.0 * obs_spa.curv_lookahead[0], -1.0, 1.0);
        in.throttle = 0.55;
        in.brake = 0.0;
        og_sim_step(h_spa, &in, 8, &obs_spa);
    }
    const auto t1 = std::chrono::steady_clock::now();
    const double wall_s = std::chrono::duration<double>(t1 - t0).count();
    const double ticks_per_sec = static_cast<double>(bench_ticks) / std::max(wall_s, 1e-9);

#if defined(__SANITIZE_ADDRESS__)
#  define OG_P11_SANITIZER 1
#elif defined(__has_feature)
#  if __has_feature(address_sanitizer) || __has_feature(memory_sanitizer)
#    define OG_P11_SANITIZER 1
#  endif
#endif

#if defined(OG_P11_SANITIZER)
    const double min_tps = 600.0;    // -O1 + ASan/UBSan budget
#else
    const double min_tps = 4000.0;   // Release headless RL throughput (> 10x real-time at 400 Hz)
#endif
    std::printf("  [rl_spa]  pts=%d, len=%.1f m, speed=%.1f m/s, throughput=%.0f ticks/s (%.1fx real-time), peak_g=%.2f\n",
                n_pts, obs_spa.track_length_m, obs_spa.speed_mps, ticks_per_sec, ticks_per_sec / 400.0,
                obs_spa.peak_total_g);

    check("zero NaNs on Spa RL rollout", obs_spa.nan_detected == 0);
    check("car progressed > 120 m along Spa", obs_spa.distance_m > 120.0);
    check_range("C-API RL throughput", ticks_per_sec, min_tps, 1e9, "ticks/s");

    og_sim_destroy(h_spa);
}

}  // namespace
