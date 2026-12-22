#include "rs/cops.hpp"
#include <algorithm>
#include <cmath>
#include <cstddef>

namespace rs {

namespace {

constexpr double kMinCornerGripFactor = 0.62;
constexpr double kPitRearOffsetM = 1.65;
constexpr double kPitLateralOffsetM = 0.95;
constexpr double kFlankAheadOffsetM = 0.55;
constexpr double kFlankLateralOffsetM = 2.15;
constexpr double kRoadblockAheadM = 420.0;
constexpr double kRoadblockGapWidthM = 3.2;
constexpr double kRoadblockTriggerSpeedMs = 20.0;
constexpr double kBustDistanceM = 5.5;
constexpr double kBustSpeedMs = 3.5;
constexpr double kBustDurationS = 3.5;
constexpr double kEscapeDistanceM = 180.0;
constexpr double kEscapeHoldS = 12.0;
constexpr double kPitCooldownS = 4.5;
constexpr double kCruiserWheelbaseM = 2.85;
constexpr double kMaxSteerRad = 32.0 * kPi / 180.0;
constexpr double kCameraTriggerWindowM = 18.0;
constexpr double kCameraCooldownS = 55.0;
constexpr double kLosLostToEvadeS = 5.0;
constexpr double kEvadeHoldS = 14.0;
constexpr double kCrashDisableS = 10.0;
constexpr double kBehindSpawnLeadM = 48.0;
constexpr double kBehindSpawnTrailM = 72.0;

uint32_t next_lcg(uint32_t& state) {
    state = state * 1664525u + 1013904223u;
    return state;
}

double next_unit(uint32_t& state) {
    return static_cast<double>(next_lcg(state) >> 8) / static_cast<double>(1u << 24);
}

CopTargetState resolve_target_on_route(const Route& route, const CopTargetState& target) {
    CopTargetState eff = target;
    const RouteSample smp0 = route.at(target.route_s);
    const Vec3 left0 = route.left(target.route_s);
    const Vec3 route_pos = smp0.p + left0 * target.lateral_m;
    const double pos_len = length(target.position);
    const double diff_from_route = length(target.position - route_pos);

    if (pos_len < 1e-6 && std::fabs(target.route_s) > 1e-6) {
        eff.position = route_pos;
    } else if (std::fabs(target.route_s) < 1e-6 && diff_from_route > 1.0) {
        const Route::Projection proj = route.project(target.position);
        eff.route_s = proj.s;
        eff.lateral_m = proj.lateral;
    }
    return eff;
}

int select_pursuit_gear(double speed_ms) {
    const double v = std::max(0.0, speed_ms);
    if (v < 11.0) return 2;
    if (v < 21.0) return 3;
    if (v < 32.0) return 4;
    if (v < 44.0) return 5;
    return 6;
}

void stage_roadblock(const Route& route, double route_s, RoadblockBarricade& rb,
                     bool off_line_guess = false, double guessed_lat_m = 0.0) {
    rb.active = true;
    rb.route_s = route.wrap(route_s);
    rb.off_line_guess = off_line_guess;
    rb.guessed_offset_lat_m = guessed_lat_m;
    rb.gap_center_lat_m = guessed_lat_m;
    rb.gap_width_m = kRoadblockGapWidthM;

    const RouteSample sample = route.at(rb.route_s);
    const Vec3 left_vec = route.left(rb.route_s);
    const Vec3 tan_vec = route.tangent(rb.route_s);
    const double cruiser_lat_offset = 0.5 * rb.gap_width_m + 1.85;

    rb.cruiser_positions[0] = sample.p + left_vec * (rb.gap_center_lat_m + cruiser_lat_offset) - tan_vec * 0.35;
    rb.cruiser_positions[1] = sample.p + left_vec * (rb.gap_center_lat_m - cruiser_lat_offset) + tan_vec * 0.35;
    rb.cruiser_orientations[0] = Quat::from_axis_angle({0.0, 0.0, 1.0}, sample.heading - 0.38 * kPi);
    rb.cruiser_orientations[1] = Quat::from_axis_angle({0.0, 0.0, 1.0}, sample.heading + 0.38 * kPi);
}

}  // namespace

bool TacticalCopSystem::is_allowed_in_mode(bool is_race_event,
                                           bool cop_mode_enabled,
                                           bool mandatory_patrol_district) const {
    if (!is_race_event) {
        return false;
    }
    return cop_mode_enabled || mandatory_patrol_district;
}

double TacticalCopSystem::compute_corner_grip_factor(double abs_curvature_inv_m, double speed_ms) {
    const double k = std::fabs(abs_curvature_inv_m);
    const double v = std::fabs(speed_ms);
    if (k <= 0.004 || v <= 8.0) {
        return 1.0;
    }
    const double curv_t = clamp((k - 0.004) / 0.024, 0.0, 1.0);
    const double speed_t = clamp((v - 8.0) / 22.0, 0.0, 1.0);
    const double combined = curv_t * speed_t;
    const double smooth = combined * combined * (3.0 - 2.0 * combined);
    return clamp(1.0 - (1.0 - kMinCornerGripFactor) * smooth, kMinCornerGripFactor, 1.0);
}

Vec3 TacticalCopSystem::compute_pit_aim_point(const CopTargetState& target, int side) {
    const int s = (side >= 0) ? 1 : -1;
    const Vec3 fwd{std::cos(target.heading_rad), std::sin(target.heading_rad), 0.0};
    const Vec3 left{-std::sin(target.heading_rad), std::cos(target.heading_rad), 0.0};
    return target.position - fwd * kPitRearOffsetM + left * (kPitLateralOffsetM * static_cast<double>(s));
}

Vec3 TacticalCopSystem::compute_flank_aim_point(const CopTargetState& target, int side) {
    const int s = (side >= 0) ? 1 : -1;
    const Vec3 fwd{std::cos(target.heading_rad), std::sin(target.heading_rad), 0.0};
    const Vec3 left{-std::sin(target.heading_rad), std::cos(target.heading_rad), 0.0};
    return target.position + fwd * kFlankAheadOffsetM + left * (kFlankLateralOffsetM * static_cast<double>(s));
}

DriverInput TacticalCopSystem::compute_pursuit_input(const ChassisState& cruiser_chassis,
                                                     const Vec3& aim_point_world,
                                                     double desired_speed_ms,
                                                     double corner_grip_factor) {
    const double grip = clamp(corner_grip_factor, 0.5, 1.0);
    const Vec3 local_target = cruiser_chassis.orientation.inv_rotate(aim_point_world - cruiser_chassis.position);
    const double ld = std::max(3.5, std::hypot(local_target.x, local_target.y));
    const double eta = std::atan2(local_target.y, local_target.x);
    const double delta = std::atan(2.0 * kCruiserWheelbaseM * std::sin(eta) / ld);

    const Vec3 fwd = cruiser_chassis.orientation.rotate({1.0, 0.0, 0.0});
    const double current_speed = dot(cruiser_chassis.velocity, fwd);
    const double effective_target_speed = desired_speed_ms * (0.65 + 0.35 * grip);
    const double speed_err = effective_target_speed - current_speed;

    DriverInput in{};
    in.steer = clamp((delta / kMaxSteerRad) * grip, -1.0, 1.0);
    in.throttle = clamp(speed_err * 0.22, 0.0, 1.0) * grip;
    in.brake = clamp(-speed_err * 0.18, 0.0, 1.0);
    in.clutch = 0.0;
    in.handbrake = 0.0;
    in.gear = select_pursuit_gear(std::max(current_speed, effective_target_speed));
    in.auto_clutch = true;
    return in;
}

void TacticalCopSystem::spawn_pursuit(const Route& route, const CopTargetState& target, int heat_level) {
    const CopTargetState eff = resolve_target_on_route(route, target);
    active_ = true;
    phase_ = PursuitPhase::Pursuing;
    dispatch_remaining_s_ = 0.0;
    los_lost_timer_s_ = 0.0;
    evade_timer_s_ = 0.0;
    last_known_pos_ = eff.position;
    last_known_s_ = eff.route_s;
    last_known_heading_ = eff.heading_rad;
    heat_level_ = std::max(1, std::min(5, heat_level));
    bust_progress_ = 0.0;
    busted_ = false;
    escaped_ = false;
    escape_timer_s_ = 0.0;
    roadblock_ = RoadblockBarricade{};

    const int pit_side = (eff.lateral_m >= 0.0) ? -1 : 1;

    // Unit 0: PIT Specialist (stages close on rear quarter)
    CopUnit& u0 = units_[0];
    u0 = CopUnit{};
    u0.role = CopRole::Pit;
    u0.active = true;
    u0.preferred_side = pit_side;
    u0.route_s = route.wrap(eff.route_s - 3.2);
    u0.lateral_m = eff.lateral_m + 1.15 * static_cast<double>(u0.preferred_side);
    u0.speed_ms = std::max(12.0, eff.speed_ms + 2.0);
    const RouteSample smp0 = route.at(u0.route_s);
    u0.corner_grip_factor = compute_corner_grip_factor(std::fabs(smp0.curvature), u0.speed_ms);
    u0.position = smp0.p + route.left(u0.route_s) * u0.lateral_m;
    u0.orientation = Quat::from_axis_angle({0.0, 0.0, 1.0}, smp0.heading);
    u0.velocity = route.tangent(u0.route_s) * u0.speed_ms;
    u0.aim_point_world = compute_pit_aim_point(eff, u0.preferred_side);
    u0.driver_input = compute_pursuit_input(
        ChassisState{u0.position, u0.orientation, u0.velocity, Vec3{}},
        u0.aim_point_world,
        u0.speed_ms + 4.0,
        u0.corner_grip_factor);

    // Unit 1: Flanker (boxes in opposite side at Heat >= 2)
    CopUnit& u1 = units_[1];
    u1 = CopUnit{};
    u1.role = CopRole::Flank;
    u1.active = (heat_level_ >= 2);
    u1.preferred_side = -pit_side;
    u1.route_s = route.wrap(eff.route_s - 6.5);
    u1.lateral_m = eff.lateral_m + kFlankLateralOffsetM * static_cast<double>(u1.preferred_side);
    u1.speed_ms = std::max(12.0, eff.speed_ms + 2.5);
    const RouteSample smp1 = route.at(u1.route_s);
    u1.corner_grip_factor = compute_corner_grip_factor(std::fabs(smp1.curvature), u1.speed_ms);
    u1.position = smp1.p + route.left(u1.route_s) * u1.lateral_m;
    u1.orientation = Quat::from_axis_angle({0.0, 0.0, 1.0}, smp1.heading);
    u1.velocity = route.tangent(u1.route_s) * u1.speed_ms;
    u1.aim_point_world = compute_flank_aim_point(eff, u1.preferred_side);
    u1.driver_input = compute_pursuit_input(
        ChassisState{u1.position, u1.orientation, u1.velocity, Vec3{}},
        u1.aim_point_world,
        u1.speed_ms + 4.0,
        u1.corner_grip_factor);

    // Unit 2: Box-In Pin Wing (Heat >= 3 — closes front-quarter escape lane)
    CopUnit& u2 = units_[2];
    u2 = CopUnit{};
    u2.role = CopRole::BoxIn;
    u2.active = (heat_level_ >= 3);
    u2.preferred_side = pit_side;
    u2.route_s = route.wrap(eff.route_s - 12.5);
    u2.lateral_m = clamp(eff.lateral_m + 2.35 * static_cast<double>(u2.preferred_side), -3.8, 3.8);
    u2.speed_ms = std::max(14.0, eff.speed_ms + 2.5);
    const RouteSample smp2 = route.at(u2.route_s);
    u2.corner_grip_factor = compute_corner_grip_factor(std::fabs(smp2.curvature), u2.speed_ms);
    u2.position = smp2.p + route.left(u2.route_s) * u2.lateral_m;
    u2.orientation = Quat::from_axis_angle({0.0, 0.0, 1.0}, smp2.heading);
    u2.velocity = route.tangent(u2.route_s) * u2.speed_ms;
    u2.aim_point_world = compute_flank_aim_point(eff, u2.preferred_side);

    // Unit 3: Shortcut Scout / Rolling Roadblock Leader (Heat >= 4 — intercepts front nose)
    CopUnit& u3 = units_[3];
    u3 = CopUnit{};
    u3.role = CopRole::ShortcutScout;
    u3.active = (heat_level_ >= 4);
    u3.preferred_side = -pit_side;
    u3.route_s = route.wrap(eff.route_s - 19.0);
    u3.lateral_m = clamp(eff.lateral_m + 2.5 * static_cast<double>(u3.preferred_side), -3.8, 3.8);
    u3.speed_ms = std::max(16.0, eff.speed_ms + 3.0);
    const RouteSample smp3 = route.at(u3.route_s);
    u3.corner_grip_factor = compute_corner_grip_factor(std::fabs(smp3.curvature), u3.speed_ms);
    u3.position = smp3.p + route.left(u3.route_s) * u3.lateral_m;
    u3.orientation = Quat::from_axis_angle({0.0, 0.0, 1.0}, smp3.heading);
    u3.velocity = route.tangent(u3.route_s) * u3.speed_ms;
    u3.aim_point_world = eff.position + route.tangent(eff.route_s) * 6.5;

    closest_distance_m_ = 1e9;
    for (const CopUnit& u : units_) {
        if (u.active) closest_distance_m_ = std::min(closest_distance_m_, length(u.position - eff.position));
    }
}

void TacticalCopSystem::break_off() {
    active_ = false;
    if (!busted_ && !escaped_) {
        phase_ = PursuitPhase::Inactive;
    }
    dispatch_remaining_s_ = 0.0;
    for (CopUnit& u : units_) {
        u.active = false;
        u.pit_contact_triggered = false;
        u.pit_impulse_body = Vec3{};
        u.driver_input = DriverInput{};
    }
    roadblock_.active = false;
}

void TacticalCopSystem::place_rare_speed_cameras(const Route& route, double default_limit_ms, int max_cameras) {
    cameras_.clear();
    const double total_len = route.length();
    if (total_len <= 100.0 || max_cameras <= 0) return;

    const int capped_max = std::max(1, std::min(3, max_cameras));
    const int count = std::max(1, std::min(capped_max, static_cast<int>(std::floor(total_len / kMinCameraSpacingM))));
    const double step = total_len / static_cast<double>(count);

    for (int i = 0; i < count; ++i) {
        const double cam_s = route.wrap((static_cast<double>(i) + 0.42) * step);
        const RouteSample smp = route.at(cam_s);
        SpeedCameraTrap trap{};
        trap.id = i + 1;
        trap.route_s = cam_s;
        trap.limit_ms = std::max(11.0, default_limit_ms);
        trap.position = smp.p + route.left(cam_s) * (smp.width_left + 1.5);
        trap.cooldown_s = 0.0;
        cameras_.push_back(trap);
    }
}

void TacticalCopSystem::trigger_speed_camera_dispatch(const Route& route, double camera_route_s,
                                                      const Vec3& camera_pos, int heat_level) {
    if (active_ || phase_ == PursuitPhase::Dispatching) return;
    phase_ = PursuitPhase::Dispatching;
    dispatch_remaining_s_ = kDefaultDispatchDelayS;
    dispatch_origin_s_ = route.wrap(camera_route_s);
    dispatch_origin_pos_ = camera_pos;
    last_known_s_ = dispatch_origin_s_;
    last_known_pos_ = camera_pos;
    heat_level_ = std::max(1, std::min(5, heat_level));
    busted_ = false;
    escaped_ = false;
    bust_progress_ = 0.0;
    escape_timer_s_ = 0.0;
    los_lost_timer_s_ = 0.0;
    evade_timer_s_ = 0.0;
}

bool TacticalCopSystem::check_speed_cameras(const Route& route, const CopTargetState& target,
                                            double over_margin_ms, double dt) {
    const CopTargetState eff = resolve_target_on_route(route, target);
    bool triggered = false;
    for (SpeedCameraTrap& cam : cameras_) {
        cam.cooldown_s = std::max(0.0, cam.cooldown_s - std::max(0.0, dt));
        if (cam.cooldown_s > 0.0) continue;
        const double ds = std::fabs(route.delta(cam.route_s, eff.route_s));
        if (ds <= kCameraTriggerWindowM && eff.speed_ms > cam.limit_ms + over_margin_ms) {
            cam.cooldown_s = kCameraCooldownS;
            triggered = true;
            const int heat = (eff.speed_ms > cam.limit_ms + 20.0) ? 2 : 1;
            trigger_speed_camera_dispatch(route, cam.route_s, cam.position, heat);
        }
    }
    return triggered;
}

void TacticalCopSystem::spawn_pursuit_behind(const Route& route, const CopTargetState& target, int heat_level) {
    const CopTargetState eff = resolve_target_on_route(route, target);
    active_ = true;
    phase_ = PursuitPhase::Pursuing;
    dispatch_remaining_s_ = 0.0;
    heat_level_ = std::max(1, std::min(5, heat_level));
    bust_progress_ = 0.0;
    busted_ = false;
    escaped_ = false;
    escape_timer_s_ = 0.0;
    los_lost_timer_s_ = 0.0;
    evade_timer_s_ = 0.0;
    last_known_pos_ = eff.position;
    last_known_s_ = eff.route_s;
    last_known_heading_ = eff.heading_rad;
    roadblock_ = RoadblockBarricade{};

    const int pit_side = (eff.lateral_m >= 0.0) ? -1 : 1;
    const double offsets[kMaxUnits] = { -kBehindSpawnLeadM, -kBehindSpawnTrailM, -kBehindSpawnTrailM - 16.0, -kBehindSpawnTrailM - 32.0 };
    const CopRole roles[kMaxUnits] = { CopRole::Pit, CopRole::Flank, CopRole::BoxIn, CopRole::ShortcutScout };
    const int min_heat[kMaxUnits] = { 1, 2, 3, 4 };

    closest_distance_m_ = 1e9;
    for (std::size_t i = 0; i < kMaxUnits; ++i) {
        CopUnit& u = units_[i];
        u = CopUnit{};
        u.role = roles[i];
        u.active = (heat_level_ >= min_heat[i]);
        u.preferred_side = (i % 2 == 0) ? pit_side : -pit_side;
        u.route_s = route.wrap(eff.route_s + offsets[i]);
        u.lateral_m = clamp(eff.lateral_m + (1.1 + 0.35 * static_cast<double>(i)) * static_cast<double>(u.preferred_side), -3.5, 3.5);
        u.speed_ms = std::max(18.0, eff.speed_ms * 1.05);
        const RouteSample smp = route.at(u.route_s);
        u.corner_grip_factor = compute_corner_grip_factor(std::fabs(smp.curvature), u.speed_ms);
        u.position = smp.p + route.left(u.route_s) * u.lateral_m;
        u.orientation = Quat::from_axis_angle({0.0, 0.0, 1.0}, smp.heading);
        u.velocity = route.tangent(u.route_s) * u.speed_ms;
        u.has_visual = (length(u.position - eff.position) <= kVisualRangeM);
        u.aim_point_world = (i == 0) ? compute_pit_aim_point(eff, u.preferred_side)
                                     : compute_flank_aim_point(eff, u.preferred_side);
        u.driver_input = compute_pursuit_input(
            ChassisState{u.position, u.orientation, u.velocity, Vec3{}},
            u.aim_point_world,
            u.speed_ms + 3.0,
            u.corner_grip_factor);
        if (u.active) closest_distance_m_ = std::min(closest_distance_m_, length(u.position - eff.position));
    }
}

void TacticalCopSystem::update_realistic(const Route& route,
                                         const CopTargetState& target,
                                         int heat_level,
                                         bool is_race_event,
                                         bool cop_mode_enabled,
                                         bool mandatory_patrol_district,
                                         bool has_line_of_sight,
                                         double dt) {
    if (!is_allowed_in_mode(is_race_event, cop_mode_enabled, mandatory_patrol_district)) {
        break_off();
        return;
    }

    const CopTargetState eff = resolve_target_on_route(route, target);
    const double step_dt = std::max(0.0, dt);

    // Phase 1: Waiting on realistic 20 s dispatch response from speedcam location
    if (phase_ == PursuitPhase::Dispatching && !active_) {
        dispatch_remaining_s_ = std::max(0.0, dispatch_remaining_s_ - step_dt);
        if (dispatch_remaining_s_ <= 0.0) {
            spawn_pursuit_behind(route, eff, std::max(heat_level_, heat_level));
        }
        return;
    }

    if (!active_) {
        return;
    }

    heat_level_ = std::max(1, std::min(5, heat_level));
    const double top_speed_ms = 55.0 + static_cast<double>(heat_level_ - 1) * 3.5;

    bool any_visual = false;
    int operational_units = 0;
    double min_dist = 1e9;

    for (std::size_t idx = 0; idx < units_.size(); ++idx) {
        CopUnit& u = units_[idx];
        if (!u.active) continue;

        if (u.crashed) {
            u.crash_timer_s = std::max(0.0, u.crash_timer_s - step_dt);
            u.speed_ms *= std::max(0.0, 1.0 - step_dt * 3.5);
            // Pull disabled cruiser toward outer shoulder so it never seals off the racing line
            const RouteSample cs = route.at(u.route_s);
            const double shoulder_lat = (u.lateral_m >= 0.0) ? (cs.width_left - 0.85) : -(cs.width_right - 0.85);
            u.lateral_m += (shoulder_lat - u.lateral_m) * std::min(1.0, step_dt * 1.6);
            u.position = cs.p + route.left(u.route_s) * u.lateral_m;
            u.driver_input = DriverInput{};
            if (u.crash_timer_s <= 0.0) {
                u.active = false;
            }
            continue;
        }
        operational_units++;

        const double pre_dist = length(u.position - eff.position);
        u.has_visual = has_line_of_sight && (pre_dist <= kVisualRangeM);
        if (u.has_visual) any_visual = true;

        const RouteSample pre_sample = route.at(u.route_s);
        // Look ahead 14..44 m for upcoming tight corners so interceptors brake BEFORE hairpins instead of crashing blindly
        double lookahead_curv = std::fabs(pre_sample.curvature);
        for (double look_m : {14.0, 28.0, 44.0}) {
            lookahead_curv = std::max(lookahead_curv, std::fabs(route.at(u.route_s + look_m).curvature));
        }
        u.corner_grip_factor = compute_corner_grip_factor(std::fabs(pre_sample.curvature), std::max(u.speed_ms, eff.speed_ms));

        // Heavy interceptor corner overcook mistake: tight corner + high entry speed can spin/crash the cruiser
        if (std::fabs(pre_sample.curvature) > 0.018 && u.speed_ms > 28.0 && u.corner_grip_factor <= 0.72) {
            u.crashed = true;
            u.crash_timer_s = kCrashDisableS;
            u.speed_ms *= 0.25;
            u.lateral_m += (-sign(pre_sample.curvature)) * 3.4;
            u.driver_input = DriverInput{};
            operational_units--;
            continue;
        }

        // If visual is locked, chase live target; if visual is lost, drive only toward last-known-position (LKP).
        CopTargetState nav_target = eff;
        if (u.has_visual) {
            last_known_pos_ = eff.position;
            last_known_s_ = eff.route_s;
            last_known_heading_ = eff.heading_rad;
        } else {
            nav_target.position = last_known_pos_;
            nav_target.route_s = last_known_s_;
            nav_target.heading_rad = last_known_heading_;
            nav_target.speed_ms = std::min(eff.speed_ms, 26.0);
        }

        u.aim_point_world = (u.role == CopRole::Pit)
                                ? compute_pit_aim_point(nav_target, u.preferred_side)
                                : compute_flank_aim_point(nav_target, u.preferred_side);

        const double want_s_offset = (u.role == CopRole::Pit) ? -kPitRearOffsetM : kFlankAheadOffsetM;
        const double target_slot_s = route.wrap(nav_target.route_s + want_s_offset);
        const double ds = route.delta(u.route_s, target_slot_s);
        const double corner_cap = (lookahead_curv > 0.005)
                                      ? std::sqrt((1.05 * kGravity * u.corner_grip_factor) / lookahead_curv)
                                      : top_speed_ms;
        const double raw_speed = clamp(nav_target.speed_ms + ds * 1.15, 0.0, top_speed_ms * u.corner_grip_factor);
        const double desired_speed = std::min(raw_speed, corner_cap);

        const double accel_rate = (desired_speed >= u.speed_ms) ? (4.4 * u.corner_grip_factor) : 7.5;
        u.speed_ms += (desired_speed - u.speed_ms) * std::min(1.0, step_dt * accel_rate);
        u.route_s = route.wrap(u.route_s + u.speed_ms * step_dt);

        // Keep squad interceptors safely inside road bounds and separated laterally from fellow cruisers
        const RouteSample cur_sample = route.at(u.route_s);
        double want_lat = clamp(nav_target.lateral_m + ((u.role == CopRole::Pit) ? kPitLateralOffsetM : kFlankLateralOffsetM) *
                                    static_cast<double>(u.preferred_side),
                                -(cur_sample.width_right - 1.15), cur_sample.width_left - 1.15);
        for (std::size_t j = 0; j < units_.size(); ++j) {
            if (j == idx || !units_[j].active || units_[j].crashed) continue;
            const double d_s_cop = std::fabs(route.delta(u.route_s, units_[j].route_s));
            const double d_l_cop = want_lat - units_[j].lateral_m;
            if (d_s_cop < 6.5 && std::fabs(d_l_cop) < 2.6) {
                const double push = (d_l_cop >= 0.0 ? 1.0 : -1.0) * (2.6 - std::fabs(d_l_cop));
                want_lat = clamp(want_lat + push, -(cur_sample.width_right - 1.15), cur_sample.width_left - 1.15);
            }
        }
        u.lateral_m += (want_lat - u.lateral_m) * std::min(1.0, step_dt * 3.4);
        const Vec3 left_vec = route.left(u.route_s);
        const Vec3 tan_vec = route.tangent(u.route_s);
        u.position = cur_sample.p + left_vec * u.lateral_m;
        u.orientation = Quat::from_axis_angle({0.0, 0.0, 1.0}, cur_sample.heading);
        u.velocity = tan_vec * u.speed_ms;
        u.driver_input = compute_pursuit_input(
            ChassisState{u.position, u.orientation, u.velocity, Vec3{}},
            u.aim_point_world,
            desired_speed,
            u.corner_grip_factor);

        min_dist = std::min(min_dist, length(u.position - eff.position));
    }

    closest_distance_m_ = min_dist;

    // If all pursuing interceptors crashed/disabled, the driver immediately escapes!
    if (operational_units <= 0) {
        escaped_ = true;
        phase_ = PursuitPhase::Escaped;
        break_off();
        return;
    }

    // Guessed roadblock: cops guess an intercept ahead with a non-zero lateral/distance uncertainty
    // (not necessarily aligned to the racing line — cops do not know the race route).
    if (any_visual && heat_level_ >= 2 && eff.speed_ms > kRoadblockTriggerSpeedMs) {
        if (!roadblock_.active || route.delta(roadblock_.route_s, eff.route_s) > 45.0) {
            const double ahead_guess = 260.0 + next_unit(guess_seed_) * 240.0;
            const double lat_guess = (next_unit(guess_seed_) < 0.5 ? -1.0 : 1.0) * (2.5 + next_unit(guess_seed_) * 5.0);
            stage_roadblock(route, eff.route_s + ahead_guess, roadblock_, true, lat_guess);
        }
    }

    // Visual-lock -> Searching -> Evading -> Escaped state machine
    if (any_visual) {
        phase_ = PursuitPhase::Pursuing;
        los_lost_timer_s_ = 0.0;
        evade_timer_s_ = 0.0;
    } else {
        los_lost_timer_s_ += step_dt;
        if (los_lost_timer_s_ < kLosLostToEvadeS) {
            phase_ = PursuitPhase::Searching;
        } else {
            phase_ = PursuitPhase::Evading;
            evade_timer_s_ += step_dt;
            if (evade_timer_s_ >= kEvadeHoldS) {
                escaped_ = true;
                phase_ = PursuitPhase::Escaped;
                break_off();
                return;
            }
        }
    }

    // Bust progress when visually pinned slow
    if (any_visual && closest_distance_m_ < kBustDistanceM && eff.speed_ms < kBustSpeedMs) {
        bust_progress_ = clamp(bust_progress_ + step_dt / kBustDurationS, 0.0, 1.0);
        if (bust_progress_ >= 1.0 - 1e-9) {
            bust_progress_ = 1.0;
            busted_ = true;
            phase_ = PursuitPhase::Busted;
        }
    } else if (!busted_) {
        bust_progress_ = clamp(bust_progress_ - step_dt / kBustDurationS, 0.0, 1.0);
    }
}

void TacticalCopSystem::update(const Route& route,
                               const CopTargetState& target,
                               int heat_level,
                               bool is_race_event,
                               bool cop_mode_enabled,
                               bool mandatory_patrol_district,
                               double dt) {
    if (!is_allowed_in_mode(is_race_event, cop_mode_enabled, mandatory_patrol_district)) {
        break_off();
        return;
    }

    if (!active_ && !busted_ && !escaped_) {
        spawn_pursuit(route, target, heat_level);
    }
    if (!active_) {
        return;
    }

    const CopTargetState eff = resolve_target_on_route(route, target);
    heat_level_ = std::max(1, std::min(5, heat_level));
    const CopRole heat_roles[kMaxUnits] = { CopRole::Pit, CopRole::Flank, CopRole::BoxIn, CopRole::ShortcutScout };
    const double heat_spawn_s[kMaxUnits] = { -3.2, -6.0, -12.0, -18.5 };
    for (std::size_t i = 1; i < kMaxUnits; ++i) {
        const int need_heat = static_cast<int>(i) + 1;
        if (heat_level_ >= need_heat && !units_[i].active) {
            units_[i] = CopUnit{};
            units_[i].active = true;
            units_[i].role = heat_roles[i];
            units_[i].preferred_side = (i % 2 == 1) ? -units_[0].preferred_side : units_[0].preferred_side;
            units_[i].route_s = route.wrap(eff.route_s + heat_spawn_s[i]);
            units_[i].lateral_m = clamp(eff.lateral_m + (2.15 + 0.3 * static_cast<double>(i)) * static_cast<double>(units_[i].preferred_side), -3.8, 3.8);
            units_[i].speed_ms = std::max(14.0, eff.speed_ms);
        }
    }

    const double top_speed_ms = 55.0 + static_cast<double>(heat_level_ - 1) * 3.5;
    double min_dist = 1e9;

    for (std::size_t idx = 0; idx < units_.size(); ++idx) {
        CopUnit& u = units_[idx];
        if (!u.active) {
            continue;
        }

        u.pit_contact_triggered = false;
        u.pit_impulse_body = Vec3{};
        u.pit_cooldown_s = std::max(0.0, u.pit_cooldown_s - dt);

        if (u.role == CopRole::Pit) {
            if (eff.lateral_m > 0.25) {
                u.preferred_side = -1;
            } else if (eff.lateral_m < -0.25) {
                u.preferred_side = 1;
            }
            u.aim_point_world = compute_pit_aim_point(eff, u.preferred_side);
        } else if (u.role == CopRole::Flank) {
            u.preferred_side = -units_[0].preferred_side;
            u.aim_point_world = compute_flank_aim_point(eff, u.preferred_side);
        } else if (u.role == CopRole::BoxIn) {
            u.preferred_side = units_[0].preferred_side;
            u.aim_point_world = compute_flank_aim_point(eff, u.preferred_side) + route.tangent(eff.route_s) * 2.2;
        } else {
            // ShortcutScout / Rolling Roadblock: runs ahead of suspect to box nose when target slows or holds rolling screen
            u.preferred_side = -units_[0].preferred_side;
            u.aim_point_world = eff.position + route.tangent(eff.route_s) * 7.0;
        }

        const RouteSample pre_sample = route.at(u.route_s);
        // Honest brake-rotor & tyre thermal fade on heavy pursuit cruisers during extended chases
        const double lat_g = (u.speed_ms * u.speed_ms * std::fabs(pre_sample.curvature)) / kGravity;
        const double tyre_heat_rate = std::max(0.0, lat_g - 0.55) * 18.0;
        const double tyre_cool_rate = (u.tyre_temp_c - 65.0) * (0.04 + 0.002 * u.speed_ms);
        u.tyre_temp_c = clamp(u.tyre_temp_c + (tyre_heat_rate - tyre_cool_rate) * dt, 45.0, 145.0);
        const double brake_cool_rate = (u.brake_temp_c - 95.0) * (0.025 + 0.004 * u.speed_ms);
        u.brake_temp_c = clamp(u.brake_temp_c - brake_cool_rate * dt, 70.0, 920.0);
        const double brake_fade = (u.brake_temp_c > 620.0) ? clamp(1.0 - (u.brake_temp_c - 620.0) / 1400.0, 0.80, 1.0) : 1.0;
        const double tyre_fade = (u.tyre_temp_c > 115.0) ? clamp(1.0 - (u.tyre_temp_c - 115.0) / 160.0, 0.82, 1.0) : 1.0;
        u.thermal_fade_factor = clamp(brake_fade * tyre_fade, 0.78, 1.0);
        u.corner_grip_factor = compute_corner_grip_factor(std::fabs(pre_sample.curvature), std::max(u.speed_ms, eff.speed_ms)) *
                               u.thermal_fade_factor;

        const double pre_dist = length(u.position - eff.position);
        double desired_speed = eff.speed_ms;

        if (pre_dist > kEscapeDistanceM) {
            // Target is beyond visual contact range (> 180 m): hold current search pace without rubber-banding.
            desired_speed = eff.speed_ms * u.corner_grip_factor;
            u.speed_ms = desired_speed;
        } else if (eff.speed_ms < kBustSpeedMs && pre_dist < 40.0) {
            // Target is slow/pinned: box in tightly around the target vehicle.
            const double pin_s_offset = (u.role == CopRole::Pit) ? -kPitRearOffsetM : kFlankAheadOffsetM;
            const double pin_lat_offset = ((u.role == CopRole::Pit) ? kPitLateralOffsetM : kFlankLateralOffsetM) *
                                          static_cast<double>(u.preferred_side);
            u.route_s = route.wrap(eff.route_s + pin_s_offset);
            u.lateral_m = eff.lateral_m + pin_lat_offset;
            u.speed_ms = eff.speed_ms;
            desired_speed = eff.speed_ms;
        } else {
            double want_s_offset = kFlankAheadOffsetM;
            if (u.role == CopRole::Pit) {
                want_s_offset = (u.pit_cooldown_s <= 0.0) ? -kPitRearOffsetM : -4.2;
            } else if (u.role == CopRole::BoxIn) {
                want_s_offset = (eff.speed_ms < 22.0) ? 2.4 : -7.5;
            } else if (u.role == CopRole::ShortcutScout) {
                want_s_offset = (eff.speed_ms < 26.0) ? 6.8 : 9.5;
            }
            const double target_slot_s = route.wrap(eff.route_s + want_s_offset);
            const double ds = route.delta(u.route_s, target_slot_s);
            double look_curv = std::fabs(pre_sample.curvature);
            for (double look_m : {14.0, 28.0, 44.0}) {
                look_curv = std::max(look_curv, std::fabs(route.at(u.route_s + look_m).curvature));
            }
            const double corner_cap = (look_curv > 0.005)
                                          ? std::sqrt((1.05 * kGravity * u.corner_grip_factor) / look_curv)
                                          : top_speed_ms;
            const double raw_want_speed = clamp(eff.speed_ms + ds * 1.45, 0.0, top_speed_ms * u.corner_grip_factor);
            desired_speed = std::min(raw_want_speed, corner_cap);

            const double prev_speed = u.speed_ms;
            const double accel_rate = (desired_speed >= u.speed_ms) ? (4.8 * u.corner_grip_factor) : (7.8 * u.thermal_fade_factor);
            u.speed_ms += (desired_speed - u.speed_ms) * std::min(1.0, dt * accel_rate);
            const double decel = std::max(0.0, (prev_speed - u.speed_ms) / std::max(dt, 1e-4));
            if (decel > 1.5) {
                // Kinetic energy converted into rotor heat during hard braking
                u.brake_temp_c = clamp(u.brake_temp_c + decel * u.speed_ms * 0.42 * dt, 70.0, 920.0);
            }
            u.route_s = route.wrap(u.route_s + u.speed_ms * dt);

            double base_lat = kFlankLateralOffsetM * static_cast<double>(u.preferred_side);
            if (u.role == CopRole::Pit) {
                base_lat = kPitLateralOffsetM * static_cast<double>(u.preferred_side);
            } else if (u.role == CopRole::BoxIn) {
                base_lat = 2.45 * static_cast<double>(u.preferred_side);
            } else if (u.role == CopRole::ShortcutScout) {
                base_lat = (eff.speed_ms < 22.0) ? 0.0 : (2.75 * static_cast<double>(u.preferred_side));
            }
            const double understeer_push = (1.0 - u.corner_grip_factor) * (-sign(pre_sample.curvature)) * 1.8;
            double want_lat = clamp(eff.lateral_m + base_lat + understeer_push,
                                    -(pre_sample.width_right - 1.15),
                                    pre_sample.width_left - 1.15);
            for (std::size_t j = 0; j < units_.size(); ++j) {
                if (j == idx || !units_[j].active || units_[j].crashed) continue;
                const double d_s_cop = std::fabs(route.delta(u.route_s, units_[j].route_s));
                const double d_l_cop = want_lat - units_[j].lateral_m;
                if (d_s_cop < 6.5 && std::fabs(d_l_cop) < 2.6) {
                    const double push = (d_l_cop >= 0.0 ? 1.0 : -1.0) * (2.6 - std::fabs(d_l_cop));
                    want_lat = clamp(want_lat + push, -(pre_sample.width_right - 1.15), pre_sample.width_left - 1.15);
                }
            }
            u.lateral_m += (want_lat - u.lateral_m) * std::min(1.0, dt * 3.8 * u.corner_grip_factor);
        }

        const RouteSample cur_sample = route.at(u.route_s);
        const Vec3 left_vec = route.left(u.route_s);
        const Vec3 tan_vec = route.tangent(u.route_s);
        u.position = cur_sample.p + left_vec * u.lateral_m;
        u.orientation = Quat::from_axis_angle({0.0, 0.0, 1.0}, cur_sample.heading);
        u.velocity = tan_vec * u.speed_ms;

        const ChassisState cruiser_chassis{u.position, u.orientation, u.velocity, Vec3{}};
        u.driver_input = compute_pursuit_input(cruiser_chassis, u.aim_point_world, desired_speed, u.corner_grip_factor);

        const double dist_to_target = length(u.position - eff.position);
        min_dist = std::min(min_dist, dist_to_target);

        const double dist_to_aim = length(u.position - u.aim_point_world);
        if (u.role == CopRole::Pit && u.pit_cooldown_s <= 0.0 && eff.speed_ms > 10.0 && dist_to_aim < 2.2) {
            u.pit_contact_triggered = true;
            u.pit_cooldown_s = kPitCooldownS;
            const double push_sign = -static_cast<double>(u.preferred_side);
            const double impulse_ns = 2200.0 + 350.0 * static_cast<double>(heat_level_);
            u.pit_impulse_body = Vec3{-250.0, push_sign * impulse_ns, 0.0};
        }
    }

    closest_distance_m_ = min_dist;

    // Roadblock staging: 420 m ahead along route with 3.2 m center gap when heat >= 2 and speed > 20 m/s
    if (heat_level_ >= 2 && eff.speed_ms > kRoadblockTriggerSpeedMs) {
        if (!roadblock_.active) {
            stage_roadblock(route, eff.route_s + kRoadblockAheadM, roadblock_);
        } else if (route.delta(roadblock_.route_s, eff.route_s) > 35.0) {
            stage_roadblock(route, eff.route_s + kRoadblockAheadM, roadblock_);
        }
    }

    // Bust progress: 0..1 over 3.5 s when closest cruiser < 5.5 m and target.speed_ms < 3.5; decays otherwise
    if (closest_distance_m_ < kBustDistanceM && eff.speed_ms < kBustSpeedMs) {
        bust_progress_ = clamp(bust_progress_ + dt / kBustDurationS, 0.0, 1.0);
        if (bust_progress_ >= 1.0 - 1e-9) {
            bust_progress_ = 1.0;
            busted_ = true;
        }
    } else if (!busted_) {
        bust_progress_ = clamp(bust_progress_ - dt / kBustDurationS, 0.0, 1.0);
    }

    // Escape timer: true after 12.0 s at > 180 m
    if (closest_distance_m_ > kEscapeDistanceM) {
        escape_timer_s_ += dt;
        if (escape_timer_s_ >= kEscapeHoldS) {
            escaped_ = true;
            break_off();
        }
    } else {
        escape_timer_s_ = std::max(0.0, escape_timer_s_ - dt);
    }
}

int TacticalCopSystem::active_unit_count() const {
    int n = 0;
    for (const CopUnit& u : units_) {
        if (u.active && !u.crashed) ++n;
    }
    return n;
}

PoliceInterceptPlan TacticalCopSystem::compute_grid_intercept(const Route& route,
                                                              const CopTargetState& target,
                                                              const Vec3& scout_pos_world,
                                                              double horizon_s) {
    PoliceInterceptPlan plan{};
    if (route.samples().empty()) return plan;
    const double h_s = clamp(horizon_s, 2.0, 25.0);
    const CopTargetState eff = resolve_target_on_route(route, target);

    // March suspect forward along route accounting for cornering speed limits
    double s = eff.route_s;
    double v = std::max(12.0, eff.speed_ms);
    double route_dist = 0.0;
    constexpr int kSteps = 12;
    const double dt = h_s / static_cast<double>(kSteps);
    for (int i = 0; i < kSteps; ++i) {
        const RouteSample smp = route.at(s);
        const double curv = std::fabs(smp.curvature);
        const double v_corner = (curv > 0.004) ? std::sqrt(1.15 * kGravity / curv) : 65.0;
        const double v_step = std::min(v, v_corner);
        route_dist += v_step * dt;
        s = route.wrap(s + v_step * dt);
    }

    const RouteSample end_smp = route.at(s);
    const Vec3 tan_end = route.tangent(s);
    const Vec3 lft_end = route.left(s);

    plan.valid = true;
    plan.intercept_route_s = s;
    plan.intercept_pos_world = end_smp.p;
    plan.intercept_pos_ue5 = rs::ue5::pos_to_ue(end_smp.p);
    plan.route_distance_m = route_dist;
    plan.chord_shortcut_m = length(end_smp.p - scout_pos_world);
    plan.shortcut_savings_m = std::max(0.0, plan.route_distance_m - plan.chord_shortcut_m);
    plan.estimated_eta_s = plan.chord_shortcut_m / std::max(15.0, std::min(56.0, v * 1.10));

    // 4-Unit Coordinated Rolling Box-In Slots around the predicted intercept point (strictly >= 2.6 m lateral sep)
    const double lat_lim_l = std::max(1.5, end_smp.width_left - 1.2);
    const double lat_lim_r = std::max(1.5, end_smp.width_right - 1.2);
    const double left_slot = std::min(2.65, lat_lim_l);
    const double right_slot = std::min(2.65, lat_lim_r);
    plan.box_in_slots_world[0] = end_smp.p - tan_end * 5.6;                         // Unit 0: Rear-PIT anchor
    plan.box_in_slots_world[1] = end_smp.p + lft_end * left_slot + tan_end * 0.6;   // Unit 1: Left Flank
    plan.box_in_slots_world[2] = end_smp.p - lft_end * right_slot + tan_end * 0.6;  // Unit 2: Right Box-In
    plan.box_in_slots_world[3] = end_smp.p + tan_end * 6.4;                         // Unit 3: Front Rolling Roadblock
    return plan;
}

rs::ue5::UeVec3 TacticalCopSystem::unit_pos_ue5(int idx) const {
    const std::size_t i = static_cast<std::size_t>(clamp(static_cast<double>(idx), 0.0, static_cast<double>(kMaxUnits - 1)));
    return rs::ue5::pos_to_ue(units_[i].position);
}

rs::ue5::UeQuat TacticalCopSystem::unit_quat_ue5(int idx) const {
    const std::size_t i = static_cast<std::size_t>(clamp(static_cast<double>(idx), 0.0, static_cast<double>(kMaxUnits - 1)));
    return rs::ue5::quat_to_ue(units_[i].orientation);
}

rs::ue5::UeVec3 TacticalCopSystem::camera_pos_ue5(int idx) const {
    if (idx < 0 || static_cast<std::size_t>(idx) >= cameras_.size()) return rs::ue5::UeVec3{};
    return rs::ue5::pos_to_ue(cameras_[static_cast<std::size_t>(idx)].position);
}

rs::ue5::UeVec3 TacticalCopSystem::roadblock_pos_ue5(int idx) const {
    const std::size_t i = (idx <= 0) ? 0u : 1u;
    return rs::ue5::pos_to_ue(roadblock_.cruiser_positions[i]);
}

rs::ue5::UeVec3 TacticalCopSystem::last_known_pos_ue5() const {
    return rs::ue5::pos_to_ue(last_known_pos_);
}

}  // namespace rs
