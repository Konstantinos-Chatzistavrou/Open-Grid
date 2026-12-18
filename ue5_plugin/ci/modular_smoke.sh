#!/usr/bin/env bash
# Apache-2.0 — builds the Unreal plugin's two single-unit files (RsCoreUnity.cpp, RsAudioUnity.cpp) the way a modular (editor)
# build does: one shared library with hidden symbols, exporting only what RS_AUDIO_API marks, and the game module's use of it
# (unity_smoke.cpp) linked from outside. Then runs it. Usage, from the repo root: bash ue5_plugin/ci/modular_smoke.sh [g++|clang++]
set -euo pipefail
CXX="${1:-g++}"
OUT="$(mktemp -d)"
ES=core/third_party/engine_sim
P=ue5_plugin/OpenGridPhysics/Source/OpenGridPhysics/Private
INC=(-Iue5_plugin/ci -Icore -Icore/include -Icore/third_party -I$ES/include -I$ES/scs/include -I$ES/csv_io/include)
FLAGS=(-std=c++20 -O1 -fPIC -fvisibility=hidden -fvisibility-inlines-hidden)
[[ "$CXX" == g++* ]] && FLAGS+=(-Wno-subobject-linkage)   # GCC-only noise from including a .cpp with a pimpl Impl
[[ "$CXX" == clang++* ]] && FLAGS+=(-Wno-inconsistent-missing-override)   # engine-sim style; THIRD_PARTY_INCLUDES_START hides it in Unreal
EXPORT='-DRS_AUDIO_API=__attribute__((visibility("default")))'

"$CXX" "${FLAGS[@]}" "$EXPORT" "${INC[@]}" -c "$P/RsCoreUnity.cpp" -o "$OUT/core.o"
"$CXX" "${FLAGS[@]}" "$EXPORT" "${INC[@]}" -c "$P/RsAudioUnity.cpp" -o "$OUT/audio.o"
"$CXX" -shared -o "$OUT/libOpenGridPhysics.so" "$OUT/core.o" "$OUT/audio.o" -pthread
"$CXX" -std=c++20 -O1 "${INC[@]}" ue5_plugin/ci/unity_smoke.cpp -L"$OUT" -l:libOpenGridPhysics.so -Wl,-rpath,"$OUT" -pthread \
  -o "$OUT/unity_smoke"
echo "$CXX: $(nm -DC --defined-only "$OUT/libOpenGridPhysics.so" | grep -c 'rs::EngineAudioSynth::') EngineAudioSynth symbols exported"
"$OUT/unity_smoke"
rm -rf "$OUT"
