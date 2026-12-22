#!/usr/bin/env bash
# Compiles ../core (C++20, no engine deps) + bridge.cpp to WebAssembly -> src/physics/rs_core.{js,wasm}
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
core="$here/../../core"
out="$here/../src/physics"
source "$HOME/emsdk/emsdk_env.sh" >/dev/null 2>&1

# The physics core's sources (CMake target rs_core); engine_audio.cpp is the separate engine-sim audio library.
srcs=()
for f in "$core"/src/*.cpp; do [ "$(basename "$f")" = engine_audio.cpp ] || srcs+=("$f"); done

em++ -std=c++20 -O3 -flto -ffp-contract=off -fexceptions \
  -I"$core/include" -I"$core/third_party" \
  "${srcs[@]}" "$here/bridge.cpp" \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createRsCore -sENVIRONMENT=web,node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=33554432 \
  -sEXPORTED_FUNCTIONS=_rs_create,_rs_last_error,_rs_buffer,_rs_info,_rs_reset_motion,_rs_set_atmosphere,_rs_set_road_water,_rs_set_street_surface,_rs_weather_configure,_rs_weather_configure_region,_rs_weather_configure_live,_rs_weather_step,_rs_incandescence,_rs_dyno_begin,_rs_dyno_end,_rs_dyno_reset_meter,_rs_dyno_step,_rs_dyno_curve,_rs_cluster_sweep,_rs_set_turbo_stage,_rs_set_structural_spec,_rs_aero_traffic_buffer,_rs_set_aero_traffic,_rs_rays,_rs_rays_patch,_rs_step,_rs_step_patch,_rs_contact,_rs_damage,_rs_repair,_rs_race_create,_rs_race_buffer,_rs_race_add,_rs_race_update,_rs_parity_run,_rs_campaign_load,_rs_campaign_state_json,_rs_campaign_load_save,_rs_campaign_select_sponsor,_rs_campaign_record_result,_rs_upgrade_eval_json,_rs_apply_upgrade_to_car,_rs_apply_setup_preset,_rs_apply_pit_service,_rs_crew_chief_eval,_malloc,_free \
  -sEXPORTED_RUNTIME_METHODS=HEAPF64,stringToNewUTF8,UTF8ToString \
  -o "$out/rs_core.js"
echo "built $out/rs_core.js + rs_core.wasm"
