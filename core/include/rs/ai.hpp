// AI street racer. Produces the same RawInput a human would (as a "wheel" device), so it drives
// the exact same physics, assists and gearbox as the player.
//
// Behaviour:
//  - Path: pure pursuit on the route centreline + a lateral lane offset.
//  - Speed: curvature speed profile v = sqrt(a_lat / |k|), with braking (backward pass) and
//    power-limited acceleration (forward pass), all scaled by skill.
//  - Traffic: reacts to the nearest car ahead in its corridor, but sees it with a REACTION DELAY
//    (a queue of past perceptions). Keeps a time headway and compares stopping distances: the
//    room it has is  gap + v_lead^2 / (2 a_lead), the deceleration it needs is  v^2 / (2 room).
//    Above its panic threshold it brakes fully, and swerves if there is road to the side.
//    On narrow streets there is often no room: that is how pile-ups happen.
//  - Recovery: if stuck against something, reverses briefly and tries again.
//  - Races (racing_line): the line is followed with curvature feed-forward plus heading and cross-track feedback (a Stanley-
//    style law), a slide is steered into with the throttle lifted, and the corner speeds are scaled by a grip estimate that
//    drops when the car slides or runs wide and recovers slowly: a car whose limit is below its tyres' nominal grip (understeer,
//    load sensitivity) finds its own pace instead of leaving the track. Streets keep pure pursuit.
#pragma once
#include <deque>
#include <vector>
#include "rs/config.hpp"
#include "rs/ai_pack_intelligence.hpp"
#include "rs/controls.hpp"
#include "rs/frenet_planner.hpp"
#include "rs/route.hpp"
#include "rs/racing_line.hpp"
#include "rs/vehicle.hpp"

namespace rs {

class WeatherSystem;

struct OtherCar {
    Vec3 position;        // world, CG
    Vec3 velocity;        // world
    double length = 4.5, width = 1.9;
};

enum class DriverArchetype : int {
    Balanced = 0,
    LateBraker = 1,
    TyreWhisperer = 2,
    WetSpecialist = 3,
    AggressiveBlocker = 4,
    PressureProne = 5
};

struct AIParams {
    double skill = 0.95;           // fraction of the car's grip/braking the AI dares to use
    double reaction_time = 0.4;    // s, delay before it perceives what the car ahead does
    double headway = 0.6;          // s, following distance it tries to keep at speed
    double lane_offset = 0.0;      // m, preferred lateral position (+ = left of centreline)
    double aggression = 0.5;       // 0..1: how late it brakes for traffic, how hard it swerves
    bool racing_line = false;      // races: follow the minimum-curvature line (rs/racing_line.hpp) and take its speeds
    bool proactive_racecraft = false;       // enables slipstream tuck, slingshot pass, switchback, defensive blocking & pressure
    double mistake_susceptibility = 0.25;   // 0..1: how easily tailgating pressure causes a late-braking overshoot
    // PR-P25: Driver DNA & Predictive Frenet Lattice Planner
    double braking_aggression = 0.0;        // -0.15..+0.15: early cautious vs late threshold braker
    double tyre_preservation = 0.0;         // 0..1: trims peak slip budget to save tyres on long stints
    double wet_confidence = 0.0;            // -0.15..+0.15: wet-weather pace confidence modifier
    bool enable_frenet_planner = false;     // predictive C2 quintic trajectory lattice around moving traffic/rivals/wrecks
    bool enable_switchback = true;          // over-under cutback maneuver when rival defends inside into a corner

    /// Build calibrated zero-rubber-band AIParams for one of OpenGrid's 12 Story Campaign Rival Bosses.
    static AIParams for_rival_boss(double boss_skill, double boss_aggression, int act);
    /// Build distinct zero-rubber-band driver personality archetype (all with predictive Frenet planning enabled).
    static AIParams for_archetype(DriverArchetype archetype, double base_skill = 0.95);
};

struct AIOutput {
    RawInput raw;
    int gear_request = -1;         // >= 0: put the gearbox in this gear (reverse recovery)
};

struct NemesisCounterPlan {
    double early_defend_bonus_m = 0.0;    // 0..14 m: cover inside line earlier against serial divebombers
    double switchback_preference = 0.0;   // 0..1: favour over-under cutback vs late-braking overshooters
    double side_clearance_bonus_m = 0.0;  // 0..0.45 m: extra lateral buffer against door-bangers
    double wet_push_bonus = 0.0;          // 0..0.05: exploit wet pace edge if player struggles in rain
    bool active = false;
};

class AIDriver {
public:
    AIDriver(const CarConfig& cfg, const Route& route, AIParams p);
    AIOutput update(const ChassisState& s, const VehicleOutput& last, const std::vector<OtherCar>& others, double dt,
                    const WeatherSystem* weather = nullptr);

    /// Apply live race-strategy pace/fuel-saving directives and optional adaptive Rival Nemesis counter-plan.
    void set_strategy_directives(double pace_multiplier,
                                 double lift_and_coast_01,
                                 const NemesisCounterPlan* nemesis = nullptr) noexcept;

    /// Apply FIA flags (Blue / LocalYellow / FCY / Meatball), Team Orders, and physical damage adaptation.
    void set_flag_and_team_directives(const FlagAndDamageDirective& flag_dir,
                                      const TeamOrderDirective* team_dir = nullptr) noexcept;

    /// Enable zero-shot online corner-by-corner brake-marker & apex-speed learning across laps.
    void enable_corner_learning(bool enable, double initial_mult = 0.94) noexcept;
    const CornerLearningMemory& corner_memory() const noexcept { return corner_memory_; }

    // telemetry
    double route_s = 0, target_speed = 0, gap_ahead = 1e9;
    bool braking_for_traffic = false, recovering = false;
    bool tucking_slipstream = false;
    bool slingshot_passing = false;
    bool executing_switchback = false;
    bool defending_inside = false;
    bool frenet_evasion_active = false;
    double off_line_grip_scale = 1.0;
    double pressure_level = 0.0;
    bool under_pressure_lockup = false;
    bool driving_wet_line = false;         // true when AI shifts off slippery wet rubber onto higher-grip wet line
    double weather_speed_scale = 1.0;      // wet-weather & tyre-compound speed / braking adaptation factor (0.35..1.0)
    double wet_line_offset_m = 0.0;        // smoothed lateral wet-line / puddle-avoidance offset (+ = left, m)
    double active_lateral_target = 0.0;
    // 360-degree multi-car pack spatial awareness (prevents chopping across noses in 2-wide / 3-wide corners)
    bool car_left = false;
    bool car_right = false;
    bool three_wide = false;
    double pack_speed_scale = 1.0;
    double grip_scale = 1.0;       // racing_line only: 0.70..1, the share of its corner speeds the driver dares, adapted to what the car does
    double speed_profile(double s) const;
    const RacingLine& racing_line() const { return line_; }

private:
    struct Seen { double time, gap, closing, v_other; };
    const CarConfig& cfg_;
    const Route& route_;
    AIParams p_;
    std::vector<double> vprof_;
    RacingLine line_;                    // empty unless AIParams::racing_line
    bool committed_pass_ = false;        // a pass once started is carried through (no flip-flop at the 16 m trigger)
    double pass_dir_ = 0;                // side of that pass, + = left
    int hint_ = -1;
    double time_ = 0, stuck_t_ = 0, reverse_t_ = 0, avoid_ = 0, grip_cd_ = 0;
    double a_other_ = 0;                 // estimated deceleration of the car ahead (perceived)
    double prev_seen_t_ = -1, prev_seen_v_ = 0;
    double frenet_d_dot_ = 0.0;
    double frenet_d_ddot_ = 0.0;
    double frenet_side_ = 0.0;
    double strategy_pace_mult_ = 1.0;
    double lift_and_coast_01_ = 0.0;
    NemesisCounterPlan nemesis_{};
    FlagAndDamageDirective flag_dir_{};
    TeamOrderDirective team_dir_{};
    bool corner_learning_enabled_ = false;
    CornerLearningMemory corner_memory_{};
    std::deque<Seen> seen_;
};

}  // namespace rs
