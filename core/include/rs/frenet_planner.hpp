// Apache-2.0 — Zero-Allocation C2-Continuous Predictive Frenet-Quintic Trajectory Planner (Open-Grid core).
// Shared identically across native C++20, Unreal Engine 5.8 (RsCoreUnity.cpp), and WebAssembly.
//
// Evaluates candidate smooth quintic lateral polynomials d(t) over a 2.4 s predictive horizon against
// constant-velocity forward projections of nearby rivals, civilian traffic, police cruisers, and wrecks.
// Selects the minimum-cost collision-free trajectory balancing:
//   - Hard road-edge bounds (clamped inside [min_lat, max_lat])
//   - Spatiotemporal obstacle clearance across 6 time samples (0.0 .. 2.4 s)
//   - Lateral jerk & acceleration smoothness (C2 continuity)
//   - Off-line racing-line / wet-line preference & anti-oscillation side hysteresis
#pragma once

#include <array>
#include <cstddef>

namespace rs {

inline constexpr std::size_t kFrenetMaxObstacles = 32;
inline constexpr std::size_t kFrenetMaxCandidates = 9;

struct FrenetObstacle {
    double ds = 0.0;        // signed longitudinal arc-length ahead of ego (m)
    double lat = 0.0;       // lateral offset from route centreline (+ = left, m)
    double v = 0.0;         // longitudinal speed along route (m/s)
    double clear_lat = 2.4; // required centre-to-centre lateral clearance (m)
    double clear_s = 5.6;   // required centre-to-centre longitudinal clearance (m)
    bool is_block = false;  // true for stationary wrecks / roadblocks / stalled cars
};

struct FrenetPlanInput {
    double d0 = 0.0;             // current lateral offset (+ = left, m)
    double d_dot0 = 0.0;         // current lateral velocity (m/s)
    double d_ddot0 = 0.0;        // current lateral acceleration (m/s^2)
    double ego_v = 20.0;         // ego longitudinal speed (m/s)
    double desired_lat = 0.0;    // target racing-line / lane lateral offset (m)
    double min_lat = -5.0;       // right drivable bound (m)
    double max_lat = 5.0;        // left drivable bound (m)
    double prev_side = 0.0;      // previous pass commitment (-1 right, 0 none, +1 left)
    double boldness = 0.55;      // 0..1 aggression (affects tight-gap acceptance)
    double wet_grip = 1.0;       // 0.3..1.0 surface grip (penalizes abrupt lateral jerk in wet)
    std::array<FrenetObstacle, kFrenetMaxObstacles> obstacles{};
    std::size_t obstacle_count = 0;
};

struct FrenetPlanResult {
    double target_lat = 0.0;       // smoothed next lateral target (m)
    double final_lat = 0.0;        // terminal horizon lateral target (m)
    double next_dot = 0.0;         // updated lateral velocity (m/s)
    double next_ddot = 0.0;        // updated lateral acceleration (m/s^2)
    double blocked_speed_cap = 1e9;// speed cap if all corridors are blocked (m/s)
    double min_clearance_m = 1e9;  // closest predicted obstacle clearance along chosen path (m)
    double chosen_side = 0.0;      // -1 right, 0 centred, +1 left
    bool evasion_active = false;   // true when deviating > 0.6 m from desired_lat to clear obstacle
    bool all_blocked = false;      // true when no collision-free corridor exists
};

class FrenetPlanner {
public:
    static constexpr double kHorizonS = 2.4;
    static constexpr int kTimeSteps = 6;

    /// Zero-allocation deterministic quintic trajectory evaluation (< 15 us per call).
    static FrenetPlanResult plan(const FrenetPlanInput& in, double dt) noexcept;
};

}  // namespace rs
