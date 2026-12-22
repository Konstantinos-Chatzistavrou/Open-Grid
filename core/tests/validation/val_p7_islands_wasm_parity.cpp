// Apache-2.0 — PR-P7 Validation Suite:
//   1. V5 Multi-Car Physics Islands Broad-Phase Partitioning (disjoint vs overlapping clusters,
//      zero hot-loop heap allocations, bit-exact 1-thread vs 4-thread determinism, 8-car & 24-car scaling).
//   2. Canonical Native <-> WASM Parity Hash Producer (prints machine-readable FNV-1a 64-bit hash & state
//      consumed by tools/validation/verify_wasm_parity.mjs to prove bit-exact Native <-> WASM parity).
#include <array>
#include <chrono>
#include <cinttypes>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <iomanip>
#include <memory>
#include <nlohmann/json.hpp>
#include <vector>
#include "rs/config.hpp"
#include "rs/det_math.hpp"
#include "rs/islands.hpp"
#include "rs/sim.hpp"
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

// ============================================================================
// Test 1: Physics Islands Partitioning, Zero-Alloc, Parallel Determinism & 24-Car Scaling
// ============================================================================
RS_VAL_TEST(validation_p7_islands_and_scaling) {
    // 1A. Broad-phase AABB island partitioning: verify isolated cars form singleton islands
    // while overlapping packs merge deterministically into shared islands.
    {
        std::array<VehicleAabb, 6> boxes{};
        // Pack A: cars 0, 1, 2 overlapping in a close 3-wide pack
        boxes[0] = {{0.0, 0.0, 0.0}, {5.0, 2.5, 1.5}};
        boxes[1] = {{4.2, 1.5, 0.0}, {9.2, 4.0, 1.5}};
        boxes[2] = {{8.5, 2.0, 0.0}, {13.5, 4.5, 1.5}};
        // Isolated car 3
        boxes[3] = {{40.0, 0.0, 0.0}, {45.0, 2.5, 1.5}};
        // Pack B: cars 4, 5 bump-drafting nose-to-tail
        boxes[4] = {{80.0, 0.0, 0.0}, {85.0, 2.5, 1.5}};
        boxes[5] = {{84.5, 0.2, 0.0}, {89.5, 2.7, 1.5}};

        PhysicsIslandPartitioner part;
        PhysicsIslandPartition out{};
        {
            ScopedNoAllocGuard no_alloc;
            part.partition(boxes.data(), 6, out);
            check("PhysicsIslandPartitioner::partition zero heap allocations", no_alloc.count() == 0);
        }
        check("6 cars with 3-pack + 1 solo + 2-pack partition into 3 islands", out.island_count == 3);
        check("Island 0 contains 3-pack {0,1,2} in deterministic ascending order",
              out.islands[0].count == 3 &&
              out.members[out.islands[0].start + 0] == 0 &&
              out.members[out.islands[0].start + 1] == 1 &&
              out.members[out.islands[0].start + 2] == 2);
        check("Island 1 contains solo car {3}",
              out.islands[1].count == 1 && out.members[out.islands[1].start] == 3);
        check("Island 2 contains 2-pack {4,5}",
              out.islands[2].count == 2 &&
              out.members[out.islands[2].start + 0] == 4 &&
              out.members[out.islands[2].start + 1] == 5);
    }

    // 1B. Bit-exact determinism: single-thread vs 4-worker parallel multi-island stepping on 8-car grid
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    const ParityRunSummary s_1t = run_canonical_parity_scenario(vela, 8, 400, 1, 6.0);
    const ParityRunSummary s_4t = run_canonical_parity_scenario(vela, 8, 400, 4, 6.0);
    std::printf("         8-Car 400Hz Islands Determinism: 1T=0x%016" PRIx64 " vs 4T=0x%016" PRIx64 " (islands=%d)\n",
                s_1t.fnv1a_hash, s_4t.fnv1a_hash, s_1t.last_island_count);
    check("8-car separated grid forms 8 independent islands", s_1t.last_island_count == 8);
    check("Bit-exact FNV-1a hash parity: 1-thread vs 4-worker Physics Islands", s_1t.fnv1a_hash == s_4t.fnv1a_hash);

    // 1C. Hot-loop zero-allocation guard & native timing benchmark for 8-car and 24-car grids at 400 Hz
    auto bench_grid = [&](int n_cars, double& out_ms_per_tick, std::uint64_t& out_allocs) {
        auto ground = std::make_shared<PlaneGround>(Vec3{0.0, 0.0, 1.0}, 0);
        std::vector<std::unique_ptr<Simulation>> owned;
        owned.reserve(n_cars);
        std::array<Simulation*, kMaxIslandVehicles> ptrs{};
        std::array<DriverInput, kMaxIslandVehicles> inputs{};
        for (int i = 0; i < n_cars; ++i) {
            auto s = std::make_unique<Simulation>(vela, ground);
            s->dt = 1.0 / 400.0;
            s->reset(Vec3{static_cast<double>(i / 4) * 9.0, static_cast<double>(i % 4) * 6.0, 0.0}, 0.0, 22.0, 3);
            ptrs[i] = s.get();
            owned.push_back(std::move(s));
            inputs[i].gear = 3;
            inputs[i].throttle = 0.70;
            inputs[i].steer = 0.10 * rs::det::sin(static_cast<double>(i));
        }
        PhysicsIslandPartitioner partitioner;
        PhysicsIslandPartition part{};
        // Warmup 1 tick
        step_physics_islands(ptrs.data(), inputs.data(), n_cars, partitioner, part, 1);

        constexpr int kTicks = 200;
        const auto t0 = std::chrono::steady_clock::now();
        {
            ScopedNoAllocGuard no_alloc;
            for (int t = 0; t < kTicks; ++t) {
                step_physics_islands(ptrs.data(), inputs.data(), n_cars, partitioner, part, 1);
            }
            out_allocs = no_alloc.count();
        }
        const auto t1 = std::chrono::steady_clock::now();
        const double total_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
        out_ms_per_tick = total_ms / static_cast<double>(kTicks);
    };

    double ms_8 = 0.0, ms_24 = 0.0;
    std::uint64_t alloc_8 = 1, alloc_24 = 1;
    bench_grid(8, ms_8, alloc_8);
    bench_grid(24, ms_24, alloc_24);
    std::printf("         Native 400Hz Physics Islands Benchmark: 8-car=%.4f ms/tick (%llu allocs), 24-car=%.4f ms/tick (%llu allocs)\n",
                ms_8, static_cast<unsigned long long>(alloc_8),
                ms_24, static_cast<unsigned long long>(alloc_24));
    check("8-car Physics Islands hot loop has ZERO heap allocations", alloc_8 == 0);
    check("24-car Physics Islands hot loop has ZERO heap allocations", alloc_24 == 0);
    // Keep strict 2.5 ms / 8.0 ms limits in Release/Windows builds (~0.04 ms / ~0.12 ms typical),
    // and scale only under AddressSanitizer instrumentation (5-10x overhead under parallel CTest).
#if defined(__SANITIZE_ADDRESS__)
    constexpr double kMaxMs8 = 15.0;
    constexpr double kMaxMs24 = 45.0;
#elif defined(__has_feature)
#  if __has_feature(address_sanitizer)
    constexpr double kMaxMs8 = 15.0;
    constexpr double kMaxMs24 = 45.0;
#  else
    constexpr double kMaxMs8 = 2.5;
    constexpr double kMaxMs24 = 8.0;
#  endif
#else
    constexpr double kMaxMs8 = 2.5;
    constexpr double kMaxMs24 = 8.0;
#endif
    check_range("8-car native 400Hz tick stays well under frame budget", ms_8, 0.0001, kMaxMs8, "ms");
    check_range("24-car native 400Hz tick scales linearly", ms_24, 0.0001, kMaxMs24, "ms");

    nlohmann::json j = {
        {"schema", "open-grid-pr-p7-islands/1"},
        {"hash_8car_1t", s_1t.fnv1a_hash},
        {"hash_8car_4t", s_4t.fnv1a_hash},
        {"bit_exact_parallel", s_1t.fnv1a_hash == s_4t.fnv1a_hash},
        {"native_8car_ms_per_tick", ms_8},
        {"native_24car_ms_per_tick", ms_24},
        {"hot_loop_allocs_8car", alloc_8},
        {"hot_loop_allocs_24car", alloc_24}
    };
    check("wrote pr_p7_islands_benchmark.json", write_json_file(out_path("pr_p7_islands_benchmark.json"), j));
}

// ============================================================================
// Test 2: Canonical Native Parity Hash (Consumed by tools/validation/verify_wasm_parity.mjs)
// ============================================================================
RS_VAL_TEST(validation_p7_wasm_parity_hash) {
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    const ParityRunSummary s = run_canonical_parity_scenario(vela, 8, 400, 1, 6.0);
    std::printf("PARITY_HASH=0x%016" PRIx64 " POS=%.17g,%.17g,%.17g SPEED=%.17g YAW=%.17g WFL=%.17g WRL=%.17g ISLANDS=%d\n",
                s.fnv1a_hash, s.car0_pos.x, s.car0_pos.y, s.car0_pos.z,
                s.car0_speed, s.car0_yaw_rate, s.car0_omega_fl, s.car0_omega_rl, s.last_island_count);
    check("Canonical parity scenario produced finite non-zero hash & motion",
          s.fnv1a_hash != 0 && std::isfinite(s.car0_speed) && s.car0_speed > 10.0 && s.car0_pos.x > 10.0);
}

}  // namespace
