// Engine-agnostic C++17 Tactical Police AI for rs_core (OpenGrid).
// Shared between Unreal Engine 5 (APoliceVehicle / UActorComponent) and Web WASM.
//
// Core OpenGrid Rule:
//   Police pursuits are NEVER active in Free Roam (!is_race_event -> false).
//   They engage only in Race Events where Cop Mode is enabled or in a mandatory patrol district.
//
// Convention: ISO 8855 right-handed SI (+X forward, +Y left, +Z up, meters, m/s, radians).
#pragma once
#include <array>
#include <cmath>
#include <cstdint>
#include <vector>
#include "rs/math.hpp"
#include "rs/route.hpp"
#include "rs/ue5_bridge.hpp"
#include "rs/vehicle.hpp"

namespace rs {

enum class CopRole : int {
    Pit = 0,
    Flank = 1,
    Roadblock = 2,
    BoxIn = 3,
    ShortcutScout = 4
};

enum class PursuitPhase : int {
    Inactive = 0,
    Dispatching = 1,   // 20 s realistic response delay after speed camera flash
    Pursuing = 2,      // Active visual pursuit from behind
    Searching = 3,     // Visual lost — units driving to last-known-position (LKP)
    Evading = 4,       // Cooldown after breaking sight / distance
    Busted = 5,
    Escaped = 6
};

struct SpeedCameraTrap {
    int id = 0;
    double route_s = 0.0;
    double limit_ms = 27.78;  // ~100 km/h default
    Vec3 position{};
    double cooldown_s = 0.0;
};

struct CopTargetState {
    Vec3 position{};
    Vec3 velocity{};
    double heading_rad = 0.0;
    double speed_ms = 0.0;
    double route_s = 0.0;
    double lateral_m = 0.0;
};

struct CopUnit {
    CopRole role = CopRole::Pit;
    bool active = false;
    Vec3 position{};
    Quat orientation{};
    Vec3 velocity{};
    double route_s = 0.0;
    double lateral_m = 0.0;
    double speed_ms = 0.0;
    int preferred_side = 1;           // +1 left, -1 right
    double pit_cooldown_s = 0.0;
    double corner_grip_factor = 1.0;  // drops in high-curvature corners so nimble street cars can out-corner cruisers
    Vec3 aim_point_world{};
    DriverInput driver_input{};
    bool pit_contact_triggered = false;
    Vec3 pit_impulse_body{};
    bool has_visual = true;           // true only when within visual range + line of sight
    bool crashed = false;             // true when heavy cruiser overcooked a tight high-speed corner
    double crash_timer_s = 0.0;       // remaining disabled/recovery duration after crashing
    // PR-P25: Real police brake-rotor & tyre thermal fade during extended high-speed pursuits
    double brake_temp_c = 120.0;
    double tyre_temp_c = 68.0;
    double thermal_fade_factor = 1.0; // 0.78..1.0 honest grip/braking degradation when cooked
};

struct RoadblockBarricade {
    bool active = false;
    double route_s = 0.0;
    double gap_center_lat_m = 0.0;
    double gap_width_m = 3.2;
    bool off_line_guess = false;      // true when cops guessed a roadblock off the ideal racing line
    double guessed_offset_lat_m = 0.0;
    std::array<Vec3, 2> cruiser_positions{};
    std::array<Quat, 2> cruiser_orientations{};
};

// PR-P27: Predictive City-Grid Shortcut Intercept & 4-Unit Rolling Box-In Formation Plan
struct PoliceInterceptPlan {
    bool valid = false;
    double intercept_route_s = 0.0;
    Vec3 intercept_pos_world{};
    rs::ue5::UeVec3 intercept_pos_ue5{};
    double route_distance_m = 0.0;
    double chord_shortcut_m = 0.0;
    double estimated_eta_s = 0.0;
    double shortcut_savings_m = 0.0;  // > 0 when cutting across city grid beats following the route spline
    std::array<Vec3, 4> box_in_slots_world{}; // [0]=Rear-PIT, [1]=Left-Flank, [2]=Right-BoxIn, [3]=Front-Rolling-Block
};

class TacticalCopSystem {
public:
    static constexpr double kDefaultDispatchDelayS = 20.0;
    static constexpr double kMinCameraSpacingM = 2400.0;
    static constexpr double kVisualRangeM = 215.0;
    static constexpr std::size_t kMaxUnits = 4;

    explicit TacticalCopSystem() = default;

    // Core OpenGrid Rule: NEVER allowed in Free Roam (!is_race_event).
    bool is_allowed_in_mode(bool is_race_event, bool cop_mode_enabled, bool mandatory_patrol_district) const;

    // Place 1..max_cameras rare roadside speed cameras spaced >= 2400 m along the route.
    void place_rare_speed_cameras(const Route& route, double default_limit_ms = 27.78, int max_cameras = 3);

    // Trigger a realistic 20 s dispatch response from a speed camera flash (cops arrive from behind later).
    void trigger_speed_camera_dispatch(const Route& route, double camera_route_s, const Vec3& camera_pos, int heat_level = 1);

    // Tick speed camera cooldowns and trigger a 20 s dispatch if the target speeds past a camera.
    bool check_speed_cameras(const Route& route, const CopTargetState& target, double over_margin_ms = 5.0, double dt = 0.0);

    void spawn_pursuit(const Route& route, const CopTargetState& target, int heat_level);
    void spawn_pursuit_behind(const Route& route, const CopTargetState& target, int heat_level);
    void break_off();

    // Heavy interceptor cornering penalty: 1.0 on straights, drops smoothly to 0.62 in fast tight turns.
    static double compute_corner_grip_factor(double abs_curvature_inv_m, double speed_ms);

    // Rear-quarter bumper contact point: 1.65 m behind target CG and 0.95 m * side laterally.
    static Vec3 compute_pit_aim_point(const CopTargetState& target, int side);

    // Parallel box-in point: 0.55 m ahead of target CG and 2.15 m * side laterally.
    static Vec3 compute_flank_aim_point(const CopTargetState& target, int side);

    // Pure-pursuit steering & speed controller outputting DriverInput for full rs::Vehicle cruisers.
    static DriverInput compute_pursuit_input(const ChassisState& cruiser_chassis,
                                             const Vec3& aim_point_world,
                                             double desired_speed_ms,
                                             double corner_grip_factor);

    // Predict suspect position `horizon_s` ahead along curved streets & compute city-grid chord shortcut + 4-car box-in slots.
    static PoliceInterceptPlan compute_grid_intercept(const Route& route,
                                                      const CopTargetState& target,
                                                      const Vec3& scout_pos_world,
                                                      double horizon_s = 12.0);

    void update(const Route& route,
                const CopTargetState& target,
                int heat_level,
                bool is_race_event,
                bool cop_mode_enabled,
                bool mandatory_patrol_district,
                double dt);

    // Realistic pursuit step: honours 20 s speedcam dispatch delay, behind-only arrival, visual-lock + LKP
    // searching (cops do not know the race route beyond sight), guessed/off-line roadblocks, and corner crashes.
    void update_realistic(const Route& route,
                          const CopTargetState& target,
                          int heat_level,
                          bool is_race_event,
                          bool cop_mode_enabled,
                          bool mandatory_patrol_district,
                          bool has_line_of_sight,
                          double dt);

    bool active() const { return active_; }
    PursuitPhase pursuit_phase() const { return phase_; }
    int heat_level() const { return heat_level_; }
    double dispatch_remaining_s() const { return dispatch_remaining_s_; }
    const std::vector<SpeedCameraTrap>& cameras() const { return cameras_; }
    const std::array<CopUnit, kMaxUnits>& units() const { return units_; }
    int active_unit_count() const;
    const RoadblockBarricade& roadblock() const { return roadblock_; }
    double bust_progress() const { return bust_progress_; }
    bool busted() const { return busted_; }
    bool escaped() const { return escaped_; }
    double closest_distance_m() const { return closest_distance_m_; }
    Vec3 last_known_pos() const { return last_known_pos_; }

    rs::ue5::UeVec3 unit_pos_ue5(int idx) const;
    rs::ue5::UeQuat unit_quat_ue5(int idx) const;
    rs::ue5::UeVec3 camera_pos_ue5(int idx) const;
    rs::ue5::UeVec3 roadblock_pos_ue5(int idx) const;
    rs::ue5::UeVec3 last_known_pos_ue5() const;

private:
    bool active_ = false;
    PursuitPhase phase_ = PursuitPhase::Inactive;
    int heat_level_ = 1;
    std::vector<SpeedCameraTrap> cameras_{};
    double dispatch_remaining_s_ = 0.0;
    double dispatch_origin_s_ = 0.0;
    Vec3 dispatch_origin_pos_{};
    Vec3 last_known_pos_{};
    double last_known_s_ = 0.0;
    double last_known_heading_ = 0.0;
    double los_lost_timer_s_ = 0.0;
    double evade_timer_s_ = 0.0;
    uint32_t guess_seed_ = 1337u;
    std::array<CopUnit, kMaxUnits> units_{};
    RoadblockBarricade roadblock_{};
    double bust_progress_ = 0.0;
    bool busted_ = false;
    bool escaped_ = false;
    double escape_timer_s_ = 0.0;
    double closest_distance_m_ = 0.0;
};

}  // namespace rs
