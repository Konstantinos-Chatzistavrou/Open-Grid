// Apache-2.0 — compiles the engine sound into the OpenGridPhysics module: rs::EngineAudioSynth (core/src/engine_audio.cpp) and the
// vendored engine-sim it runs on (core/third_party/engine_sim, MIT, AngeTheGreat). Before this unit existed the plugin linked them as
// CMake static libraries, which meant a manual CMake build before the first Unreal build; now there is nothing to build first.
//
// The same sources as the CMake targets opengrid_engine_sim + opengrid_engine_audio (core/CMakeLists.txt), as one unit next to
// RsCoreUnity.cpp. CI compiles this file as one C++20 unit with GCC and MSVC and checks the list against the CMake globs
// (.github/workflows/ci.yml): a source added to engine-sim without a line here fails CI, not the first Unreal link.
// The include paths (core/, engine_sim/include, scs/include, csv_io/include) come from OpenGridPhysics.Build.cs.

#include "CoreMinimal.h"   // defines THIRD_PARTY_INCLUDES_START / _END even when the shared PCH is not used

THIRD_PARTY_INCLUDES_START
// engine-sim is written for MSVC: CMake defines __forceinline=inline for GCC / Clang. Scope that to this unit.
#if !defined(_MSC_VER) && !defined(__forceinline)
#define OPENGRID_DEFINED_FORCEINLINE 1
#define __forceinline inline
#endif
// GCC (only CI's check uses it; Unreal builds with Clang / MSVC) rejects engine-sim's member names that reuse a type name
// ("changes meaning"), which Clang and MSVC accept: CMake passes -w for the same reason.
#if defined(__GNUC__) && !defined(__clang__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wchanges-meaning"
#endif

// engine-sim (the engine model)
#include "third_party/engine_sim/src/audio_buffer.cpp"
#include "third_party/engine_sim/src/camshaft.cpp"
#include "third_party/engine_sim/src/combustion_chamber.cpp"
#include "third_party/engine_sim/src/connecting_rod.cpp"
#include "third_party/engine_sim/src/convolution_filter.cpp"
#include "third_party/engine_sim/src/crankshaft.cpp"
#include "third_party/engine_sim/src/cylinder_bank.cpp"
#include "third_party/engine_sim/src/cylinder_head.cpp"
#include "third_party/engine_sim/src/delay_filter.cpp"
#include "third_party/engine_sim/src/derivative_filter.cpp"
#include "third_party/engine_sim/src/direct_throttle_linkage.cpp"
#include "third_party/engine_sim/src/dynamometer.cpp"
#include "third_party/engine_sim/src/engine.cpp"
#include "third_party/engine_sim/src/exhaust_system.cpp"
#include "third_party/engine_sim/src/feedback_comb_filter.cpp"
#include "third_party/engine_sim/src/filter.cpp"
#include "third_party/engine_sim/src/fuel.cpp"
#include "third_party/engine_sim/src/function.cpp"
#include "third_party/engine_sim/src/gas_system.cpp"
#include "third_party/engine_sim/src/gaussian_filter.cpp"
#include "third_party/engine_sim/src/governor.cpp"
#include "third_party/engine_sim/src/ignition_module.cpp"
#include "third_party/engine_sim/src/impulse_response.cpp"
#include "third_party/engine_sim/src/intake.cpp"
#include "third_party/engine_sim/src/jitter_filter.cpp"
#include "third_party/engine_sim/src/leveling_filter.cpp"
#include "third_party/engine_sim/src/low_pass_filter.cpp"
#include "third_party/engine_sim/src/part.cpp"
#include "third_party/engine_sim/src/piston.cpp"
#include "third_party/engine_sim/src/piston_engine_simulator.cpp"
#include "third_party/engine_sim/src/simulator.cpp"
#include "third_party/engine_sim/src/standard_valvetrain.cpp"
#include "third_party/engine_sim/src/starter_motor.cpp"
#include "third_party/engine_sim/src/synthesizer.cpp"
#include "third_party/engine_sim/src/throttle.cpp"
#include "third_party/engine_sim/src/transmission.cpp"
#include "third_party/engine_sim/src/utilities.cpp"
#include "third_party/engine_sim/src/valvetrain.cpp"
#include "third_party/engine_sim/src/vehicle.cpp"
#include "third_party/engine_sim/src/vehicle_drag_constraint.cpp"
#include "third_party/engine_sim/src/vtec_valvetrain.cpp"
// simple-2d-constraint-solver
#include "third_party/engine_sim/scs/src/clutch_constraint.cpp"
#include "third_party/engine_sim/scs/src/conjugate_gradient_sle_solver.cpp"
#include "third_party/engine_sim/scs/src/constant_rotation_constraint.cpp"
#include "third_party/engine_sim/scs/src/constant_speed_motor.cpp"
#include "third_party/engine_sim/scs/src/constraint.cpp"
#include "third_party/engine_sim/scs/src/euler_ode_solver.cpp"
#include "third_party/engine_sim/scs/src/fixed_position_constraint.cpp"
#include "third_party/engine_sim/scs/src/force_generator.cpp"
#include "third_party/engine_sim/scs/src/gauss_seidel_sle_solver.cpp"
#include "third_party/engine_sim/scs/src/gaussian_elimination_sle_solver.cpp"
#include "third_party/engine_sim/scs/src/generic_rigid_body_system.cpp"
#include "third_party/engine_sim/scs/src/gravity_force_generator.cpp"
#include "third_party/engine_sim/scs/src/line_constraint.cpp"
#include "third_party/engine_sim/scs/src/link_constraint.cpp"
#include "third_party/engine_sim/scs/src/matrix.cpp"
#include "third_party/engine_sim/scs/src/nsv_ode_solver.cpp"
#include "third_party/engine_sim/scs/src/ode_solver.cpp"
#include "third_party/engine_sim/scs/src/optimized_nsv_rigid_body_system.cpp"
#include "third_party/engine_sim/scs/src/rigid_body.cpp"
#include "third_party/engine_sim/scs/src/rigid_body_system.cpp"
#include "third_party/engine_sim/scs/src/rk4_ode_solver.cpp"
#include "third_party/engine_sim/scs/src/rolling_constraint.cpp"
#include "third_party/engine_sim/scs/src/rotation_friction_constraint.cpp"
#include "third_party/engine_sim/scs/src/sle_solver.cpp"
#include "third_party/engine_sim/scs/src/sparse_matrix.cpp"
#include "third_party/engine_sim/scs/src/spring.cpp"
#include "third_party/engine_sim/scs/src/static_force_generator.cpp"
#include "third_party/engine_sim/scs/src/system_state.cpp"
#include "third_party/engine_sim/scs/src/utilities.cpp"
// csv-io
#include "third_party/engine_sim/csv_io/src/csv_data.cpp"
#include "third_party/engine_sim/csv_io/src/information.cpp"

// Open-Grid's engine sound on top of it
#include "src/engine_audio.cpp"

#if defined(__GNUC__) && !defined(__clang__)
#pragma GCC diagnostic pop
#endif
#if defined(OPENGRID_DEFINED_FORCEINLINE)
#undef __forceinline
#undef OPENGRID_DEFINED_FORCEINLINE
#endif
THIRD_PARTY_INCLUDES_END
