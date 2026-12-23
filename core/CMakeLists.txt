# rs_core: engine-independent vehicle physics + game logic. C++20 (matches UE 5.8), no dependencies except the
# vendored single-header nlohmann/json (third_party/, MIT).
cmake_minimum_required(VERSION 3.16)
project(rs_core LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

add_library(rs_core STATIC
  src/config.cpp
  src/kinematics.cpp
  src/tire.cpp
  src/terramechanics.cpp
  src/mf62.cpp
  src/drivetrain.cpp
  src/vehicle.cpp
  src/sim.cpp
  src/controls.cpp
  src/damage.cpp
  src/contact.cpp
  src/islands.cpp
  src/route.cpp
  src/frenet_planner.cpp
  src/ai_strategy.cpp
  src/ai_pack_intelligence.cpp
  src/ai.cpp
  src/neural_driver.cpp
  src/racing_line.cpp
  src/incandescence.cpp
  src/dyno.cpp
  src/cluster.cpp
  src/race.cpp
  src/setup.cpp
  src/mmm.cpp
  src/track_3d.cpp
  src/pit_strategy.cpp
  src/netcode_rollback.cpp
  src/campaign.cpp
  src/upgrade_shop.cpp
  src/crew_chief.cpp
  src/replay.cpp
  src/traffic_ai.cpp
  src/telemetry.cpp
  src/cops.cpp
  src/authority.cpp
  src/gameplay.cpp
  src/pinnacle.cpp
  src/esports.cpp
  src/race_control.cpp
  src/weather.cpp)
find_package(Threads REQUIRED)
target_include_directories(rs_core PUBLIC include PRIVATE third_party)
target_link_libraries(rs_core PUBLIC Threads::Threads)
set_target_properties(rs_core PROPERTIES POSITION_INDEPENDENT_CODE ON)   # needed to link into the GDExtension
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(rs_core PRIVATE -Wall -Wextra -Wpedantic -Wshadow -ffp-contract=off)
endif()
if(MSVC)
  target_compile_options(rs_core PRIVATE /W3 /EHsc /utf-8 /fp:precise)
endif()
if(WIN32)
  target_link_libraries(rs_core PUBLIC ws2_32)   # UDP telemetry sockets (src/telemetry.cpp)
endif()

# OpenGrid real-time physical combustion engine audio library:
# Vendors AngeTheGreat's headless MIT engine-sim + simple-2d-constraint-solver + csv-io
# (core/third_party/engine_sim/) and adds our dual-mic exhaust/intake waveguide, Forza-grade
# exhaust stages, anti-lag detonations, turbo surge flutter, supercharger whine, and 4-rotor Wankel.
find_package(Threads REQUIRED)
file(GLOB ES_SOURCES CONFIGURE_DEPENDS
  third_party/engine_sim/src/*.cpp
  third_party/engine_sim/scs/src/*.cpp
  third_party/engine_sim/csv_io/src/*.cpp)
add_library(opengrid_engine_sim STATIC ${ES_SOURCES})
target_include_directories(opengrid_engine_sim PUBLIC
  third_party/engine_sim/include
  third_party/engine_sim/scs/include
  third_party/engine_sim/csv_io/include)
target_link_libraries(opengrid_engine_sim PUBLIC Threads::Threads)
set_target_properties(opengrid_engine_sim PROPERTIES POSITION_INDEPENDENT_CODE ON)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(opengrid_engine_sim PRIVATE -w)   # third-party MIT library
  target_compile_definitions(opengrid_engine_sim PUBLIC __forceinline=inline)
elseif(MSVC)
  target_compile_options(opengrid_engine_sim PRIVATE /W0 /EHsc /utf-8 /D_CRT_SECURE_NO_WARNINGS /DNOMINMAX)
endif()

add_library(opengrid_engine_audio STATIC src/engine_audio.cpp)
target_include_directories(opengrid_engine_audio PUBLIC include)
target_link_libraries(opengrid_engine_audio PRIVATE opengrid_engine_sim)
set_target_properties(opengrid_engine_audio PROPERTIES POSITION_INDEPENDENT_CODE ON)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU")
  target_compile_options(opengrid_engine_audio PRIVATE -Wall -Wextra -Wpedantic -Wno-changes-meaning)
elseif(CMAKE_CXX_COMPILER_ID MATCHES "Clang")
  target_compile_options(opengrid_engine_audio PRIVATE -Wall -Wextra -Wpedantic)
elseif(MSVC)
  target_compile_options(opengrid_engine_audio PRIVATE /W3 /EHsc /utf-8 /DNOMINMAX)
endif()

add_executable(opengrid_engine_dyno tools/opengrid_engine_dyno.cpp)
target_link_libraries(opengrid_engine_dyno PRIVATE opengrid_engine_audio)

add_executable(opengrid_audio_bench tools/opengrid_audio_bench.cpp)
target_link_libraries(opengrid_audio_bench PRIVATE rs_core opengrid_engine_audio)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(opengrid_audio_bench PRIVATE -Wall -Wextra -Wpedantic -Wshadow)
elseif(MSVC)
  target_compile_options(opengrid_audio_bench PRIVATE /W3 /EHsc /utf-8 /DNOMINMAX)
endif()

add_executable(mf_dump tools/mf_dump.cpp)
target_include_directories(mf_dump PRIVATE third_party)
target_link_libraries(mf_dump PRIVATE rs_core)

# Magic Formula coefficient fitting (tools/tirfit.cpp): a library for the tests and the command-line tool rs_tirfit. Not part of rs_core: no host (web, Unreal) needs it.
add_library(rs_tirfit STATIC tools/tirfit.cpp)
target_include_directories(rs_tirfit PUBLIC include)
target_link_libraries(rs_tirfit PUBLIC rs_core)
# Physics sanity check of a car file (tools/carcheck.cpp): reuses the test harness's measurements, so it compiles against tests/.
add_executable(rs_carcheck tools/carcheck.cpp)
target_include_directories(rs_carcheck PRIVATE tests third_party)
target_compile_definitions(rs_carcheck PRIVATE RS_DATA_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../data")
target_link_libraries(rs_carcheck PRIVATE rs_core)
if(MSVC)
  target_compile_options(rs_carcheck PRIVATE /W3 /EHsc /utf-8)
endif()
# Reference adapter of the conformance suite (conformance/): implements its tyre and vehicle file interfaces for this core.
add_executable(rs_conformance tools/conformance.cpp)
target_include_directories(rs_conformance PRIVATE tests third_party)
target_compile_definitions(rs_conformance PRIVATE RS_DATA_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../data")
target_link_libraries(rs_conformance PRIVATE rs_core)
if(MSVC)
  target_compile_options(rs_conformance PRIVATE /W3 /EHsc /utf-8)
endif()
add_executable(rs_tirfit_cli tools/tirfit_main.cpp)
set_target_properties(rs_tirfit_cli PROPERTIES OUTPUT_NAME rs_tirfit)
target_link_libraries(rs_tirfit_cli PRIVATE rs_tirfit)
if(MSVC)
  target_compile_options(rs_tirfit PRIVATE /W3 /EHsc /utf-8)
  target_compile_options(rs_tirfit_cli PRIVATE /W3 /EHsc /utf-8)
endif()

# Per-tick CPU cost benchmark (not a test: timings depend on the machine).
add_executable(rs_bench bench/bench_race.cpp)
target_link_libraries(rs_bench PRIVATE rs_core)

add_executable(rs_bench_runtime bench/bench_runtime.cpp)
target_link_libraries(rs_bench_runtime PRIVATE rs_core)

add_executable(rs_bench_lobby70 bench/bench_lobby70.cpp)
target_link_libraries(rs_bench_lobby70 PRIVATE rs_core)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(rs_bench_lobby70 PRIVATE -Wall -Wextra -Wpedantic -Wshadow)
elseif(MSVC)
  target_compile_options(rs_bench_lobby70 PRIVATE /W3 /EHsc /utf-8)
endif()

add_executable(motec_showcase tools/motec_showcase.cpp)
target_link_libraries(motec_showcase PRIVATE rs_core)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(motec_showcase PRIVATE -Wall -Wextra -Wpedantic -Wshadow)
elseif(MSVC)
  target_compile_options(motec_showcase PRIVATE /W3 /EHsc /utf-8)
endif()

add_executable(opengrid_replay_verifier tools/opengrid_replay_verifier.cpp)
target_include_directories(opengrid_replay_verifier PRIVATE third_party)
target_link_libraries(opengrid_replay_verifier PRIVATE rs_core)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(opengrid_replay_verifier PRIVATE -Wall -Wextra -Wpedantic -Wshadow)
elseif(MSVC)
  target_compile_options(opengrid_replay_verifier PRIVATE /W3 /EHsc /utf-8)
endif()

add_library(opengrid_capi SHARED tools/c_api.cpp)
target_include_directories(opengrid_capi PUBLIC include)
target_link_libraries(opengrid_capi PRIVATE rs_core)
set_target_properties(opengrid_capi PROPERTIES POSITION_INDEPENDENT_CODE ON)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(opengrid_capi PRIVATE -Wall -Wextra -Wpedantic -Wshadow -ffp-contract=off)
elseif(MSVC)
  target_compile_options(opengrid_capi PRIVATE /W3 /EHsc /utf-8 /fp:precise)
endif()

add_executable(opengrid_train_ai tools/opengrid_train_ai.cpp)
target_include_directories(opengrid_train_ai PRIVATE third_party)
target_link_libraries(opengrid_train_ai PRIVATE rs_core Threads::Threads)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(opengrid_train_ai PRIVATE -Wall -Wextra -Wpedantic -Wshadow)
elseif(MSVC)
  target_compile_options(opengrid_train_ai PRIVATE /W3 /EHsc /utf-8)
endif()

add_executable(opengrid_train_apex_ai tools/opengrid_train_apex_ai.cpp)
target_include_directories(opengrid_train_apex_ai PRIVATE third_party)
target_link_libraries(opengrid_train_apex_ai PRIVATE rs_core Threads::Threads)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(opengrid_train_apex_ai PRIVATE -Wall -Wextra -Wpedantic -Wshadow)
elseif(MSVC)
  target_compile_options(opengrid_train_apex_ai PRIVATE /W3 /EHsc /utf-8)
endif()

option(RS_BUILD_TESTS "Build headless physics tests" ON)
if(RS_BUILD_TESTS)
  enable_testing()
  find_package(Threads REQUIRED)
  file(GLOB RS_TEST_SOURCES CONFIGURE_DEPENDS tests/*.cpp)
  add_executable(rs_tests ${RS_TEST_SOURCES})
  target_link_libraries(rs_tests PRIVATE rs_core rs_tirfit opengrid_engine_audio Threads::Threads)
  target_include_directories(rs_tests PRIVATE third_party)
  target_compile_definitions(rs_tests PRIVATE RS_DATA_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../data")
  # One CTest entry per test case so failures are reported individually.
  foreach(t tire tire_symmetry tire_patch config kinematics static weight_transfer braking cornering acceleration timestep layouts auto_clutch abs tc esc controls auto_gearbox damage destruction_realism_materials_fluids_scratches ultra_aero_slipstream endurance_pro_physics route ai_lap ai_traffic race race_uturn setup reference reference_fwd characters ue5_bridge telemetry cops authority ue5_upgrade gameplay pinnacle esports race_control service ground_strip ground_strip_drive spsc_ring triple_buffer fixed_step runtime_determinism runtime_threaded ue5_async_bridge clutch_bite_point clutch_thermal_wear clutch_lockup_no_chatter gearbox_missed_shift gearbox_clutched_shift auto_clutch_quality anti_pitch brake_fade h_shifter self_aligning steering_filter_assist braking_assist pedal_reverse wreck_drivable_fire_brakes tyre_thermal brake_cold_pads steering_feel diff_split_mu aero understeer_gradient trail_braking handbrake_slide snap_oversteer curb_strike wet_braking adac_braking racing_line incandescence burnout dyno cluster cluster_gauges engine_audio vehicle_audio tire_library mf62_tir_library mf62_equations mf62_modes_and_edges mf62_local_fixtures mf62_vs_mfeval mf62_golden mf62_coefficient_sweep mf62_ab_game_tyre mf62_car_ab mf62_lap_ab mf62_car_flag mf62_bridge_signs tirfit_roundtrip tirfit_other_tyres tirfit_missing_data tirfit_csv_and_writer mf62_cost epa_coastdown iso4138_steady_circle iso7401_step_steer iso7975_braking_in_turn layer2_chrono_iso4138 layer2_chrono_iso4138_player_physics reference_data_fmvss_braking reference_data_top_speed_balance reference_data_measured_engine_curve reference_data_nhtsa_tilt_table reference_data_chrono_engine_maps reference_data_epa_final_drives reference_data_aero_forces reference_data_aero_reference_bands reference_data_inertia_rigid_body reference_data_inertia_yaw_response reference_data_chrono_engine_maps_all reference_data_chrono_vehicles reference_data_nhtsa_modern_cars reference_data_clutch_margin reference_data_pitch_inertia_sensitivity ur_pedal_reverse_explicit_gear ur_pedal_reverse_hshifter ur_runtime_road_water ur_runtime_impact_tick ur_tire_zone_camber_symmetry ur_kinematics_hinge_direction ur_contact_resolver_ground_data ur_street_micro_heading ur_street_drainage_symmetry ur_reset_clears_carryover ur_telemetry_velocity_frame ur_telemetry_power_torque ur_motec_time_base ur_engine_voice_data ur_engine_audio_step_count ur_audio_non_finite ur_dyno_rpm_alignment ur_telemetry_gear_byte gearbox_missed_shift_recovers transmission_by_car dynamic_weather neural_driver)
    add_test(NAME ${t} COMMAND rs_tests ${t})
  endforeach()
  # Shard the two multi-car track suites across parallel CTest processes (100% identical coverage, zero flag changes).
  foreach(s 0 1 2 3)
    add_test(NAME reference_data_real_tracks_s${s} COMMAND rs_tests reference_data_real_tracks)
    set_tests_properties(reference_data_real_tracks_s${s} PROPERTIES ENVIRONMENT "RS_SHARD=${s}/4" COST 100)
  endforeach()
  foreach(s 0 1)
    add_test(NAME reference_data_real_tracks_ai_s${s} COMMAND rs_tests reference_data_real_tracks_ai)
    set_tests_properties(reference_data_real_tracks_ai_s${s} PROPERTIES ENVIRONMENT "RS_SHARD=${s}/2" COST 95)
  endforeach()
  set_tests_properties(reference_data_nhtsa_tilt_table PROPERTIES COST 90)

  # Standalone headless physics validation suite (PR-P0+: determinism, zero-alloc, Layer 1 EPA & NHTSA, CSV/JSON/MoTeC).
  file(GLOB RS_VAL_SOURCES CONFIGURE_DEPENDS tests/validation/*.cpp)
  add_executable(rs_validation ${RS_VAL_SOURCES})
  target_link_libraries(rs_validation PRIVATE rs_core opengrid_capi opengrid_engine_audio)
  target_include_directories(rs_validation PRIVATE third_party tests/validation)
  target_compile_definitions(rs_validation PRIVATE
    RS_DATA_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../data"
    RS_VAL_DEFAULT_OUT_DIR="${CMAKE_CURRENT_BINARY_DIR}/validation_out")
  if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
    target_compile_options(rs_validation PRIVATE -Wall -Wextra -Wpedantic -Wshadow -ffp-contract=off)
  elseif(MSVC)
    target_compile_options(rs_validation PRIVATE /W3 /EHsc /utf-8 /fp:precise)
  endif()
  foreach(vt validation_determinism validation_zero_alloc validation_layer1_epa_coastdown validation_layer1_nhtsa_inertia validation_iso4138_circle_and_bump validation_iso7401_transient_freq validation_iso7975_and_9816 validation_iso13674_on_center validation_iso3888_and_fmvss validation_iso8608_ride validation_oracle_opentire validation_oracle_chrono validation_p2_enveloping_and_spin validation_p2_wet_roadsaw_and_split_mu validation_p2_terramechanics validation_p3_steering_ffb_on_center validation_p3_active_controls validation_p3_micro_surface validation_p4_susp_damper_flex validation_p4_slosh_ixz_contacts validation_p5_aero4d_and_track_evo validation_p5_powertrain_diffs_ev validation_p5_brakes_3node_knockback validation_p6_setup_equilibrium validation_p6_telemetry_delta_grid validation_p6_golden_car_and_recovery validation_p7_islands_and_scaling validation_p7_wasm_parity_hash validation_p8_rigid_ring_6dof validation_p8_rim_5node_thermal validation_p8_brake_4node_skin validation_p8_gt3_calibration_dd_signoff validation_p9_traqmate_portland_gg validation_p9_comma2k19_highway_replay validation_p9_tumftm_mf52_oracle validation_p9_nhtsa_fishhook_jturn validation_p10_unified_modal_belt validation_p10_milliken_moment_method validation_p10_fleet_25_mmm_audit validation_p10_setup_sensitivity_mmm validation_p11_c_api_rl_and_motec validation_p12_3d_track_elevation_banking validation_p12_neural_ai_and_exploit_audit validation_p12_pit_strategy_and_25car_presets validation_p12_full_car_audio_pipeline validation_p12_lobby50_netcode_rollback validation_p13_3d_cities_and_circuits validation_p13_story_campaign_and_save validation_p13_physics_upgrade_shop validation_p13_crew_chief_and_districts validation_p14_replay_ghost_and_motec validation_p15_reactive_traffic_pack_ai_crowds validation_p16_epa_fuel_and_stint_wear validation_p16_layer2_chrono_transients_and_r2 validation_p17_all_cars_epa_fuel_and_sources validation_layer2_chrono_transients_waveform validation_p18_mx5_nd_benchmark validation_p19_virtual_flat_trac_25cars validation_p19_marty_high_sideslip_drift validation_p19_iso8608_rough_road_grip_loss validation_p20_drivaerml_loughborough_aero validation_p20_nrel_argonne_dyno_powertrains validation_p20_stanford_vemo_highspeed_delta validation_p21_zenodo17232645_iso8608_suspension validation_p21_commonroad_dixon_kc_audit validation_p21_amz_correvit_optical_sideslip validation_p22_ue5_cockpit_immersion validation_p23_cross_platform_parity validation_p24_anti_pileup_pro_ai validation_p25_pro_ai_v2_chaos validation_p26_apex_steward_strategy validation_p27_apex_ai_suite)
    add_test(NAME ${vt} COMMAND rs_validation ${vt})
  endforeach()
  find_program(RS_PYTHON3 NAMES python3 python)
  find_program(RS_NODE_FOR_AUDIT node)
  if(RS_PYTHON3 AND RS_NODE_FOR_AUDIT)
    add_test(NAME validation_p17_verify_all_sources
             COMMAND ${RS_PYTHON3} ${CMAKE_CURRENT_SOURCE_DIR}/../tools/validation/verify_all_sources.py)
  endif()
  # tyre file in, checked car out (tools/new_car.mjs + rs_carcheck, with deliberately broken cars): needs Node
  find_program(RS_NODE node)
  if(RS_NODE)
    add_test(NAME car_pipeline COMMAND ${RS_NODE} ${CMAKE_CURRENT_SOURCE_DIR}/../tools/test_car_pipeline.mjs $<TARGET_FILE:rs_carcheck>)
    # the conformance suite (conformance/): the reference adapter through its own judges, plus deliberately broken inputs that must be rejected
    add_test(NAME conformance_selftest COMMAND ${RS_NODE} ${CMAKE_CURRENT_SOURCE_DIR}/../conformance/run.mjs selftest --adapter $<TARGET_FILE:rs_conformance>)
    # the tyre registry (registry/): every entry is valid, and the checker refuses each kind of bad entry
    add_test(NAME registry_check COMMAND ${RS_NODE} ${CMAKE_CURRENT_SOURCE_DIR}/../tools/registry/build.mjs --check --adapter $<TARGET_FILE:rs_conformance>)
    add_test(NAME registry_test COMMAND ${RS_NODE} ${CMAKE_CURRENT_SOURCE_DIR}/../tools/registry/test_registry.mjs $<TARGET_FILE:rs_conformance>)
    # PR-P7: Native <-> WASM bit-exact parity proof & < 0.5 ms 8-car WASM performance lock
    add_test(NAME validation_p7_wasm_parity_and_perf COMMAND ${RS_NODE} ${CMAKE_CURRENT_SOURCE_DIR}/../tools/validation/verify_wasm_parity.mjs $<TARGET_FILE:rs_validation>)
    set_tests_properties(validation_p7_wasm_parity_and_perf PROPERTIES RUN_SERIAL TRUE)
  endif()
endif()
