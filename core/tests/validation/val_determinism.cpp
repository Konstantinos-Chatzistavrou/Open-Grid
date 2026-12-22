// Apache-2.0 — PR-P0 Determinism, Math Precision & Zero-Allocation Hot-Loop Proof.
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <string>
#include <vector>
#include "rs/det_math.hpp"
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

struct DeterminismRunResult {
    std::uint64_t hash = 0;
    double elapsed_ms = 0.0;
    double mean_us_per_step_8cars = 0.0;
    std::uint64_t hot_loop_allocs = 0;
};

DeterminismRunResult run_8car_400hz_scenario(bool game_models, bool enforce_no_alloc) {
    static constexpr std::array<const char*, 8> kCarIds = {
        "vela_gt", "kestrel_gt", "mistra_200t", "tornado_gt3",
        "aether_borealis", "falcorn_9r_rs", "valenza_sp3", "hayate"
    };

    auto ground = std::make_shared<PlaneGround>(Vec3{0.0, 0.0, 1.0}, 0);
    std::vector<std::unique_ptr<Simulation>> sims;
    sims.reserve(kCarIds.size());
    for (std::size_t i = 0; i < kCarIds.size(); ++i) {
        const CarConfig cfg = load_car_config(data_path(std::string("cars/") + kCarIds[i] + ".json"));
        auto s = std::make_unique<Simulation>(cfg, ground);
        s->dt = 1.0 / 400.0;
        if (game_models) {
            enable_game_models(s->vehicle);
            s->use_contact_patch = true;
        }
        s->reset(Vec3{0.0, static_cast<double>(i) * 4.0, 0.0}, 0.0, 22.0, 3);
        sims.push_back(std::move(s));
    }

    // Warm up 1 tick before timing / no-alloc check so any one-time lazy init is outside the hot loop.
    DriverInput warm{};
    warm.gear = 3;
    warm.throttle = 0.4;
    for (auto& s : sims) s->step(warm);

    constexpr int kSteps = 400;  // 1.0 s at 400 Hz -> 3,200 vehicle ticks
    DeterminismRunResult res;
    std::uint64_t h = kFnvOffsetBasis;

    const auto t0 = std::chrono::steady_clock::now();
    {
        if (enforce_no_alloc) {
            reset_alloc_count();
            set_alloc_tracking(true);
        }

        for (int step = 0; step < kSteps; ++step) {
            const double t = static_cast<double>(step) * (1.0 / 400.0);
            for (std::size_t i = 0; i < sims.size(); ++i) {
                DriverInput in{};
                in.gear = (t < 0.45) ? 3 : 4;
                in.auto_clutch = true;
                if (t < 0.50) {
                    in.throttle = 0.85;
                    in.steer = 0.18 * det::sin(2.0 * kPi * 0.8 * t + static_cast<double>(i) * 0.3);
                } else if (t < 0.80) {
                    in.throttle = 0.0;
                    in.brake = 0.65;
                    in.steer = -0.22 * det::sin(2.0 * kPi * 1.1 * t);
                } else {
                    in.throttle = 0.60;
                    in.steer = 0.10;
                }
                sims[i]->step(in);
            }
        }

        if (enforce_no_alloc) {
            set_alloc_tracking(false);
            res.hot_loop_allocs = alloc_count();
        }
    }
    const auto t1 = std::chrono::steady_clock::now();

    for (const auto& s : sims) hash_sim_state(h, *s);
    res.hash = h;
    res.elapsed_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
    res.mean_us_per_step_8cars = (res.elapsed_ms * 1000.0) / static_cast<double>(kSteps);
    return res;
}

}  // namespace

RS_VAL_TEST(validation_determinism) {
    // 1. Deterministic transcendental accuracy vs std:: across full physics domains.
    double max_err_sin = 0.0, max_err_cos = 0.0, max_err_tan = 0.0;
    double max_err_atan = 0.0, max_err_atan2 = 0.0, max_err_asin = 0.0;
    double max_err_exp = 0.0, max_err_tanh = 0.0;

    for (int i = -4000; i <= 4000; ++i) {
        const double x = static_cast<double>(i) * 0.0137;  // spans ~[-54.8, +54.8]
        max_err_sin = std::max(max_err_sin, std::abs(det::sin(x) - std::sin(x)));
        max_err_cos = std::max(max_err_cos, std::abs(det::cos(x) - std::cos(x)));
        if (std::abs(std::cos(x)) > 0.1) {
            max_err_tan = std::max(max_err_tan, std::abs(det::tan(x) - std::tan(x)));
        }
        max_err_atan = std::max(max_err_atan, std::abs(det::atan(x) - std::atan(x)));
        max_err_tanh = std::max(max_err_tanh, std::abs(det::tanh(x) - std::tanh(x)));
    }
    // Large angle wrap check (multi-hour wheel rotation)
    for (double x : {1000.5, -12345.678, 1.0e6, -5.0e6, 2.5e7}) {
        max_err_sin = std::max(max_err_sin, std::abs(det::sin(x) - std::sin(x)));
        max_err_cos = std::max(max_err_cos, std::abs(det::cos(x) - std::cos(x)));
    }
    // atan2 quadrants
    for (int iy = -20; iy <= 20; ++iy) {
        for (int ix = -20; ix <= 20; ++ix) {
            const double y = static_cast<double>(iy) * 0.37;
            const double x = static_cast<double>(ix) * 0.41;
            max_err_atan2 = std::max(max_err_atan2, std::abs(det::atan2(y, x) - std::atan2(y, x)));
        }
    }
    // asin on [-1, 1]
    for (int i = -1000; i <= 1000; ++i) {
        const double x = static_cast<double>(i) / 1000.0;
        max_err_asin = std::max(max_err_asin, std::abs(det::asin(x) - std::asin(x)));
    }
    // exp on [-40, +20] (relative error)
    for (int i = -4000; i <= 2000; ++i) {
        const double x = static_cast<double>(i) * 0.01;
        const double ref = std::exp(x);
        const double rel = std::abs(det::exp(x) - ref) / std::max(ref, 1e-300);
        max_err_exp = std::max(max_err_exp, rel);
    }

    check_range("det::sin max abs error vs std::sin", max_err_sin, 0.0, 1e-12, "abs");
    check_range("det::cos max abs error vs std::cos", max_err_cos, 0.0, 1e-12, "abs");
    check_range("det::tan max abs error vs std::tan", max_err_tan, 0.0, 1e-11, "abs");
    check_range("det::atan max abs error vs std::atan", max_err_atan, 0.0, 1e-12, "abs");
    check_range("det::atan2 max abs error vs std::atan2", max_err_atan2, 0.0, 1e-12, "abs");
    check_range("det::asin max abs error vs std::asin", max_err_asin, 0.0, 1e-12, "abs");
    check_range("det::exp max rel error vs std::exp", max_err_exp, 0.0, 1e-12, "rel");
    check_range("det::tanh max abs error vs std::tanh", max_err_tanh, 0.0, 1e-12, "abs");

    // 2. Bit-exact repeatability across independent 8-car 400 Hz runs (core default & full game models).
    const auto def_a = run_8car_400hz_scenario(false, false);
    const auto def_b = run_8car_400hz_scenario(false, false);
    const auto gm_a = run_8car_400hz_scenario(true, false);
    const auto gm_b = run_8car_400hz_scenario(true, false);

    std::printf("         [8-car 400 Hz x 1.0 s] default hash=0x%016llx (%.1f us/tick) | game_models hash=0x%016llx (%.1f us/tick)\n",
                static_cast<unsigned long long>(def_a.hash), def_a.mean_us_per_step_8cars,
                static_cast<unsigned long long>(gm_a.hash), gm_a.mean_us_per_step_8cars);

    check("8-car 400 Hz default run is bit-exact repeatable", def_a.hash == def_b.hash && def_a.hash != 0);
    check("8-car 400 Hz full game-models run is bit-exact repeatable", gm_a.hash == gm_b.hash && gm_a.hash != 0);

    nlohmann::json report = {
        {"schema", "open-grid-validation-determinism/1"},
        {"dt_s", 1.0 / 400.0},
        {"det_math_max_err", {
            {"sin", max_err_sin}, {"cos", max_err_cos}, {"tan", max_err_tan},
            {"atan", max_err_atan}, {"atan2", max_err_atan2}, {"asin", max_err_asin},
            {"exp_rel", max_err_exp}, {"tanh", max_err_tanh}
        }},
        {"default_8car_hash_hex", [&] {
            char b[32]; std::snprintf(b, sizeof(b), "0x%016llx", static_cast<unsigned long long>(def_a.hash)); return std::string(b);
        }()},
        {"game_models_8car_hash_hex", [&] {
            char b[32]; std::snprintf(b, sizeof(b), "0x%016llx", static_cast<unsigned long long>(gm_a.hash)); return std::string(b);
        }()},
        {"default_8car_us_per_tick_native", def_a.mean_us_per_step_8cars},
        {"game_models_8car_us_per_tick_native", gm_a.mean_us_per_step_8cars}
    };
    const std::string jpath = out_path("determinism_summary.json");
    check("wrote determinism_summary.json", write_json_file(jpath, report));
}

RS_VAL_TEST(validation_zero_alloc) {
    const auto def_r = run_8car_400hz_scenario(false, true);
    const auto gm_r = run_8car_400hz_scenario(true, true);

    std::printf("         [Zero-Alloc 8-car 400 Hz x 400 ticks = 3,200 vehicle ticks]\n"
                "           default:     allocs=%llu, mean=%.1f us/tick (8 cars), %.2f us/car/tick\n"
                "           game_models: allocs=%llu, mean=%.1f us/tick (8 cars), %.2f us/car/tick\n",
                static_cast<unsigned long long>(def_r.hot_loop_allocs),
                def_r.mean_us_per_step_8cars, def_r.mean_us_per_step_8cars / 8.0,
                static_cast<unsigned long long>(gm_r.hot_loop_allocs),
                gm_r.mean_us_per_step_8cars, gm_r.mean_us_per_step_8cars / 8.0);

    check("ZERO heap allocations in 8-car 400 Hz hot loop (default)", def_r.hot_loop_allocs == 0);
    check("ZERO heap allocations in 8-car 400 Hz hot loop (full game models)", gm_r.hot_loop_allocs == 0);

    nlohmann::json report = {
        {"schema", "open-grid-validation-zero-alloc/1"},
        {"vehicles", 8},
        {"ticks", 400},
        {"hz", 400},
        {"default_hot_loop_allocs", def_r.hot_loop_allocs},
        {"game_models_hot_loop_allocs", gm_r.hot_loop_allocs},
        {"default_us_per_tick_8cars", def_r.mean_us_per_step_8cars},
        {"game_models_us_per_tick_8cars", gm_r.mean_us_per_step_8cars}
    };
    check("wrote zero_alloc_summary.json", write_json_file(out_path("zero_alloc_summary.json"), report));
}
