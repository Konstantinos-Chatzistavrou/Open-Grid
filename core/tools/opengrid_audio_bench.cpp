// Apache-2.0 — OpenGrid Full-Car Physical CPU Audio Audition Bench (400 Hz Physics -> 48 kHz Stereo WAV).
//
// Drives any car from data/cars/<car>.json through a 6-second real-time 400 Hz physics showcase:
//   0.0 - 2.2 s : Hard launch & WOT acceleration through gears (exhaust + intake + shift cuts + gear whine)
//   2.2 - 3.6 s : Aggressive cornering past front adhesion threshold (pre-squeal scrub -> stick-slip tyre squeal)
//   3.6 - 4.6 s : 5 cm painted kerb strike (sawtooth kerb rumble + ~225 Hz tyre cavity boom + rim thud)
//   4.6 - 6.0 s : Lift-off & threshold braking (overrun burbles + turbo BOV flutter + brake squeal + ABS thrum)
//
// Renders a 48 kHz 16-bit Stereo WAV directly through rs::VehicleAudioEngine + AngeTheGreat's physical
// combustion engine_sim (100% CPU, zero GPU — identical DSP pipeline that transfers to UE 5.8).
//
// Usage:
//   opengrid_audio_bench [--car data/cars/tornado_gt3.json] [--out /tmp/tornado_gt3_drive.wav]
//                        [--perspective cockpit|chase|rear|hood] [--stage stock|sport|race] [--seconds 6.0]

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <memory>
#include <string>
#include <vector>

#include "rs/config.hpp"
#include "rs/controls.hpp"
#include "rs/sim.hpp"
#include "rs/vehicle_audio.hpp"

namespace {

rs::EngineVoice guess_voice(const rs::CarConfig& cfg) {
    const std::string& v = cfg.engine.voice;
    if (v == "flat6_na") return rs::EngineVoice::Flat6Na;
    if (v == "v10_screamer" || v == "v10_na") return rs::EngineVoice::V10Screamer;
    if (v == "v12_na") return rs::EngineVoice::V12Na;
    if (v == "v8_flatplane") return rs::EngineVoice::V8Flatplane;
    if (v == "v8_supercharged") return rs::EngineVoice::V8Supercharged;
    if (v == "v8_twinturbo") return rs::EngineVoice::V8TwinTurbo;
    if (v == "i6_forged" || v == "i6_turbo") return rs::EngineVoice::I6Forged;
    if (v == "v6_twinturbo") return rs::EngineVoice::V6TwinTurbo;
    if (v == "rotary4") return rs::EngineVoice::Rotary4;
    if (v == "i4_turbo") return rs::EngineVoice::I4Turbo;
    if (v == "i5_turbo") return rs::EngineVoice::I5Turbo;
    if (cfg.engine.cylinders == 6) return rs::EngineVoice::Flat6Na;
    if (cfg.engine.cylinders == 10) return rs::EngineVoice::V10Screamer;
    if (cfg.engine.cylinders == 12) return rs::EngineVoice::V12Na;
    if (cfg.engine.cylinders <= 4) return rs::EngineVoice::I4Turbo;
    return rs::EngineVoice::V8Crossplane;
}

class BenchKerbGround final : public rs::Ground {
public:
    rs::WheelContact raycast(const rs::WheelRay& ray) const override {
        rs::WheelContact hit;
        if (ray.direction.z >= -1e-6) return hit;
        double t = -ray.origin.z / ray.direction.z;
        if (t < 0.0 || t > ray.length) return hit;
        const double hx = ray.origin.x + ray.direction.x * t;
        const double hy = ray.origin.y + ray.direction.y * t;
        double hz = 0.0;
        const bool on_kerb = (hx >= 65.0 && hx <= 105.0);
        if (on_kerb) {
            hz = 0.045 * (0.75 + 0.25 * std::sin(2.0 * rs::kPi * hx / 1.5));
            t = (hz - ray.origin.z) / ray.direction.z;
            if (t < 0.0 || t > ray.length) return hit;
        }
        hit.hit = true;
        hit.distance = t;
        hit.point = {hx, hy, hz};
        hit.normal = {0.0, 0.0, 1.0};
        hit.surface = 0;
        hit.surface_mu_mult = on_kerb ? 0.90 : 1.0;
        if (on_kerb) {
            hit.patch_profile.has_height_map = true;
            for (std::size_t i = 0; i < rs::kPatchPoints; ++i) {
                hit.patch_profile.road_dz_m[i] = (i % 2 == 0) ? 0.015 : -0.005;
                hit.patch_profile.mu_cell[i] = 0.90;
                hit.patch_profile.contact_mask[i] = true;
            }
        }
        return hit;
    }
};

bool write_wav_stereo16(const std::string& path, const std::vector<float>& L, const std::vector<float>& R, int sr) {
    std::ofstream f(path, std::ios::binary);
    if (!f) return false;
    const uint32_t n = static_cast<uint32_t>(L.size());
    const uint32_t data_bytes = n * 2u * sizeof(int16_t);
    const uint32_t riff_size = 36u + data_bytes;
    const uint16_t fmt = 1, ch = 2, block_align = 4, bps = 16;
    const uint32_t fmt_sz = 16, srate = static_cast<uint32_t>(sr), byte_rate = srate * 4u;

    f.write("RIFF", 4);
    f.write(reinterpret_cast<const char*>(&riff_size), 4);
    f.write("WAVEfmt ", 8);
    f.write(reinterpret_cast<const char*>(&fmt_sz), 4);
    f.write(reinterpret_cast<const char*>(&fmt), 2);
    f.write(reinterpret_cast<const char*>(&ch), 2);
    f.write(reinterpret_cast<const char*>(&srate), 4);
    f.write(reinterpret_cast<const char*>(&byte_rate), 4);
    f.write(reinterpret_cast<const char*>(&block_align), 2);
    f.write(reinterpret_cast<const char*>(&bps), 2);
    f.write("data", 4);
    f.write(reinterpret_cast<const char*>(&data_bytes), 4);

    std::vector<int16_t> pcm(static_cast<std::size_t>(n) * 2u);
    for (uint32_t i = 0; i < n; ++i) {
        const float vl = std::clamp(L[i], -0.999f, 0.999f);
        const float vr = std::clamp(R[i], -0.999f, 0.999f);
        pcm[i * 2 + 0] = static_cast<int16_t>(std::lrint(vl * 32767.0f));
        pcm[i * 2 + 1] = static_cast<int16_t>(std::lrint(vr * 32767.0f));
    }
    f.write(reinterpret_cast<const char*>(pcm.data()), static_cast<std::streamsize>(data_bytes));
    return static_cast<bool>(f);
}

}  // namespace

int main(int argc, char** argv) {
    std::string car_path = "data/cars/tornado_gt3.json";
    std::string out_wav = "/tmp/opengrid_audio_bench.wav";
    rs::CameraPerspective persp = rs::CameraPerspective::InteriorCockpit;
    rs::ExhaustStage stage = rs::ExhaustStage::RaceTitanium;
    double seconds = 6.0;

    for (int i = 1; i < argc; ++i) {
        const std::string a = argv[i];
        if (a == "--car" && i + 1 < argc) car_path = argv[++i];
        else if (a == "--out" && i + 1 < argc) out_wav = argv[++i];
        else if (a == "--seconds" && i + 1 < argc) seconds = std::clamp(std::stod(argv[++i]), 1.0, 20.0);
        else if (a == "--perspective" && i + 1 < argc) {
            const std::string p = argv[++i];
            if (p == "rear") persp = rs::CameraPerspective::ExteriorRear;
            else if (p == "chase") persp = rs::CameraPerspective::ExteriorChase;
            else if (p == "hood") persp = rs::CameraPerspective::HoodBumper;
            else persp = rs::CameraPerspective::InteriorCockpit;
        } else if (a == "--stage" && i + 1 < argc) {
            const std::string s = argv[++i];
            if (s == "stock") stage = rs::ExhaustStage::Stock;
            else if (s == "sport") stage = rs::ExhaustStage::Sport;
            else stage = rs::ExhaustStage::RaceTitanium;
        }
    }

    try {
        const rs::CarConfig cfg = rs::load_car_config(car_path);
        auto ground = std::make_shared<BenchKerbGround>();
        rs::Simulation sim(cfg, ground);
        sim.dt = 1.0 / 400.0;
        sim.use_contact_patch = true;
        sim.vehicle.unsprung_dynamics_enabled = true;
        sim.vehicle.tire_zones_enabled = true;
        sim.vehicle.tire_patch_grid_enabled = true;
        sim.vehicle.chassis_dynamics().unified_modal_belt_enabled = true;
        sim.vehicle.chassis_dynamics().brake_4node_skin_enabled = true;
        sim.vehicle.engine_systems().dog_box_flat_shift_cut = true;
        sim.vehicle.assists().abs = true;
        sim.reset({0.0, 0.0, 0.0}, 0.0, 12.0, 2);

        rs::Controls ctrls(cfg);
        ctrls.settings.auto_gearbox = true;
        ctrls.settings.auto_clutch = true;

        constexpr int kSampleRate = 48000;
        constexpr int kFramesPerTick = kSampleRate / 400;  // 120 samples per 400 Hz physics tick

        rs::VehicleAudioConfig acfg{};
        acfg.engine.voice = guess_voice(cfg);
        acfg.engine.sampleRate = kSampleRate;
        acfg.engine.simFrequency = 5000;
        acfg.engine.fluidSubsteps = 4;
        acfg.engine.exhaustStage = stage;
        acfg.enableEngineSynth = true;

        rs::VehicleAudioEngine audio;
        if (!audio.initialize(acfg)) {
            std::cerr << "ERROR: VehicleAudioEngine::initialize failed\n";
            return 2;
        }
        audio.warmup(0.25f, static_cast<float>(cfg.engine.idle_rpm), 0.1f);

        const int total_ticks = static_cast<int>(std::round(seconds * 400.0));
        std::vector<float> outL(static_cast<std::size_t>(total_ticks * kFramesPerTick), 0.0f);
        std::vector<float> outR(static_cast<std::size_t>(total_ticks * kFramesPerTick), 0.0f);

        double peak_abs = 0.0;
        double sum_sq = 0.0;
        int non_finite = 0;

        for (int k = 0; k < total_ticks; ++k) {
            const double t = static_cast<double>(k) / 400.0;
            rs::RawInput raw{};
            raw.device = rs::InputDevice::Wheel;
            if (t < 2.2) {
                raw.throttle = 1.0;
                raw.steer = 0.0;
            } else if (t < 3.6) {
                raw.throttle = 0.85;
                raw.steer = 0.42 * std::sin((t - 2.2) * 2.6);  // provoke front tyre scrub + squeal
            } else if (t < 4.6) {
                raw.throttle = 0.65;
                raw.steer = 0.0;                                // strike 5 cm kerb strip
            } else {
                raw.throttle = 0.0;
                raw.brake = 0.95;                               // overrun + turbo flutter + ABS braking
                raw.steer = 0.0;
            }

            const rs::DriverInput din = ctrls.update(raw, sim.last, sim.dt);
            sim.step(din);

            rs::VehicleAudioTelemetry tel = rs::VehicleAudioTelemetry::from_vehicle_output(sim.last, cfg);
            tel.perspective = persp;
            tel.exhaust_stage = stage;
            audio.setTelemetry(tel);

            float* pL = outL.data() + static_cast<std::size_t>(k * kFramesPerTick);
            float* pR = outR.data() + static_cast<std::size_t>(k * kFramesPerTick);
            audio.renderStereo(pL, pR, kFramesPerTick);

            for (int s = 0; s < kFramesPerTick; ++s) {
                if (!std::isfinite(pL[s]) || !std::isfinite(pR[s])) {
                    ++non_finite;
                } else {
                    peak_abs = std::max(peak_abs, static_cast<double>(std::max(std::abs(pL[s]), std::abs(pR[s]))));
                    sum_sq += 0.5 * (static_cast<double>(pL[s]) * pL[s] + static_cast<double>(pR[s]) * pR[s]);
                }
            }
        }

        const double rms = std::sqrt(sum_sq / static_cast<double>(outL.size()));
        const double rms_dbfs = rms > 1e-9 ? 20.0 * std::log10(rms) : -120.0;
        const double peak_dbfs = peak_abs > 1e-9 ? 20.0 * std::log10(peak_abs) : -120.0;

        if (!write_wav_stereo16(out_wav, outL, outR, kSampleRate)) {
            std::cerr << "ERROR: cannot write WAV file " << out_wav << "\n";
            return 3;
        }

        std::printf("OpenGrid Full-Car Audio Bench: car=%s -> %s (%.1fs @ 48kHz stereo)\n",
                    cfg.name.c_str(), out_wav.c_str(), seconds);
        std::printf("  RMS=%.1f dBFS  TruePeak=%.2f dBFS (%.3f)  non_finite=%d  end_speed=%.1f km/h\n",
                    rms_dbfs, peak_dbfs, peak_abs, non_finite, sim.last.speed * 3.6);
        return (non_finite == 0 && peak_abs <= 1.0 && rms > 0.005) ? 0 : 4;
    } catch (const std::exception& e) {
        std::cerr << "ERROR: " << e.what() << "\n";
        return 1;
    }
}
