// Apache-2.0 — PR-P12 Full-Car Audio Pipeline Validation (kept in its own lean TU for low ASan compile RAM).
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <memory>
#include "rs/config.hpp"
#include "rs/sim.hpp"
#include "rs/vehicle_audio.hpp"
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

RS_VAL_TEST(validation_p12_full_car_audio_pipeline) {
    const CarConfig cfg = load_car_config(data_path("cars/tornado_gt3.json"));
    auto ground = std::make_shared<PlaneGround>();
    Simulation sim(cfg, ground);
    sim.dt = 1.0 / 400.0;
    sim.vehicle.chassis_dynamics().unified_modal_belt_enabled = true;
    sim.reset({}, 0.0, 22.0, 3);

    VehicleAudioConfig acfg{};
    acfg.engine.voice = EngineVoice::Flat6Na;
    acfg.engine.sampleRate = 48000;
    acfg.engine.exhaustStage = ExhaustStage::RaceTitanium;
    acfg.enableEngineSynth = false;
    VehicleAudioEngine audio;
    check("VehicleAudioEngine initializes cleanly", audio.initialize(acfg));

    std::array<float, 120> bufL{};
    std::array<float, 120> bufR{};
    double peak = 0.0;
    double sum_sq = 0.0;
    int bad = 0;

    for (int k = 0; k < 200; ++k) {
        DriverInput in{};
        in.steer = 0.45;
        in.throttle = (k < 120) ? 0.90 : 0.0;
        in.brake = (k >= 120) ? 0.85 : 0.0;
        in.gear = 3;
        in.auto_clutch = true;
        sim.step(in);

        VehicleAudioTelemetry tel = VehicleAudioTelemetry::from_vehicle_output(sim.last, cfg);
        tel.wheels[0].kerb_load_ratio = (k > 60 && k < 100) ? 0.65f : 0.0f;
        audio.setTelemetry(tel);
        audio.renderStereo(bufL.data(), bufR.data(), 120);
        for (int s = 0; s < 120; ++s) {
            if (!std::isfinite(bufL[s]) || !std::isfinite(bufR[s])) ++bad;
            peak = std::max(peak, static_cast<double>(std::max(std::abs(bufL[s]), std::abs(bufR[s]))));
            sum_sq += 0.5 * (bufL[s] * bufL[s] + bufR[s] * bufR[s]);
        }
    }
    const double rms = std::sqrt(sum_sq / (200.0 * 120.0));
    std::printf("  [audio]   tyre/kerb/brake/aero bus RMS=%.4f, peak=%.4f, non_finite=%d\n", rms, peak, bad);
    check("VehicleAudioEngine emits finite, non-silent, limiter-safe stereo output",
          bad == 0 && rms > 0.002 && peak <= 1.0);
}

}  // namespace
