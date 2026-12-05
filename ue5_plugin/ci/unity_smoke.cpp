// Apache-2.0 — links against the plugin's single-unit files the way Unreal does and drives the engine sound the way the game
// module does (ue5/Source/OpenGrid/OpenGridEngineSynthComponent.cpp: initialize, warmup, setControl, renderStereo). CI builds
// the two units into a shared library with hidden symbols and this program outside it, as a modular (editor) build of the
// plugin + game module would: a missing source, a symbol the game needs but the plugin does not export, or a broken synth fails
// here instead of at the first Unreal link. See .github/workflows/ci.yml.
#include "rs/engine_audio.h"
#include "rs/ue5_bridge.hpp"   // header-only helpers the game module calls (compute_crush_morph_weights)

#include <cmath>
#include <cstdio>
#include <vector>

int main() {
    rs::EngineAudioSynth synth;
    rs::EngineAudioConfig cfg;
    cfg.voice = rs::EngineAudioSynth::parseVoice("v8_crossplane");
    if (!synth.initialize(cfg)) { std::puts("engine sound: initialize failed"); return 1; }
    synth.warmup(0.25f, 950.0f, 0.08f);
    rs::EngineAudioControl ctl;
    ctl.rpm = 4500.0f;
    ctl.throttle = 0.8f;
    ctl.load = 0.7f;
    synth.setControl(ctl);
    std::vector<float> left(4800), right(4800);
    double energy = 0.0;
    for (int block = 0; block < 10; ++block) {   // 1 s at 48 kHz
        synth.renderStereo(left.data(), right.data(), 480);
        for (int i = 0; i < 480; ++i) {
            if (!std::isfinite(left[i]) || !std::isfinite(right[i])) { std::puts("engine sound: non-finite sample"); return 1; }
            energy += double(left[i]) * left[i] + double(right[i]) * right[i];
        }
    }
    const double rms = std::sqrt(energy / (2.0 * 4800.0));
    std::printf("engine sound: %s, %d Hz, rms %.4f, %llu solver steps\n", rs::EngineAudioSynth::voiceName(synth.voice()),
                synth.sampleRate(), rms, synth.solverStepsRun());
    if (rms < 1e-4) { std::puts("engine sound: silent"); return 1; }

    std::array<double, 4> zone{0.5, 0.0, 0.2, 0.0};
    std::array<double, 8> nodes{};
    nodes[1] = 0.6;
    const rs::ue5::UeCrushMorphWeights w = rs::ue5::compute_crush_morph_weights(zone, nodes);
    std::printf("crush morph front %.3f\n", w.crush_front);
    return 0;
}
