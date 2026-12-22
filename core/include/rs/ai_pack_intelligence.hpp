// Apache-2.0 — OpenGrid Apex Pack Intelligence (Zero-Shot Online Corner Learner, Teammate Orders &
// Slipstream Trains, Standing-Start T1 Funnel Launch, FIA Flag Compliance & Physical Damage Adaptation).
// Pure C++20, zero runtime heap allocations in hot paths, shared identically by UE 5.8, WASM & native.
#pragma once

#include <array>
#include <cstdint>
#include "rs/math.hpp"
#include "rs/race_control.hpp"

namespace rs {

// ---- 1. Zero-Shot Online Corner-by-Corner Braking & Apex Learner (64 Track Sectors) ----------------
// Adapts per-corner pace lap-by-lap on ANY unseen track, mod circuit, tyre wear state, or rain condition.

inline constexpr int kCornerLearnerSectors = 64;

struct SectorLearningState {
    double speed_mult = 1.0;        // learned corner speed multiplier (0.76 .. 1.12)
    double brake_shift_m = 0.0;     // learned braking point shift (-10 m earlier .. +6 m deeper)
    double abs_lockup_s = 0.0;      // accumulated ABS/lockup time in current lap visit
    double max_sideslip_rad = 0.0;  // peak |beta| in current lap visit
    double max_road_usage = 0.0;    // peak |lateral| / half_width in current lap visit
    int laps_observed = 0;
};

class CornerLearningMemory {
public:
    void reset(double initial_speed_mult = 0.94) noexcept;

    /// Call every tick with live physics telemetry; automatically updates sector memory on sector transitions.
    void observe(double route_s, double route_length, double lateral_m, double half_width_m,
                 double sideslip_rad, bool abs_or_lockup, double dt) noexcept;

    /// Query learned speed multiplier & brake-point shift at arc-length s (linearly interpolated across sectors).
    double speed_multiplier_at(double route_s, double route_length) const noexcept;
    double brake_shift_m_at(double route_s, double route_length) const noexcept;

    int completed_sector_updates() const noexcept { return total_updates_; }
    double mean_speed_multiplier() const noexcept;
    const SectorLearningState& sector(int idx) const noexcept {
        return sectors_[static_cast<std::size_t>(idx & (kCornerLearnerSectors - 1))];
    }

private:
    void finalize_sector(int idx) noexcept;

    std::array<SectorLearningState, kCornerLearnerSectors> sectors_{};
    int last_sector_ = -1;
    int total_updates_ = 0;
};

// ---- 2. Teammate Orders & Slipstream Train Coordinator ---------------------------------------------

enum class TeamOrder : int {
    None = 0,
    LetTeammatePass = 1,   // Faster teammate right behind (< 1.2 s) -> pull off-line & lift slightly on straight
    HoldUpAttacker = 2,    // #2 teammate defends cleanly to protect #1 leader from rival attacker
    TandemDraft = 3        // Two teammates lock into a high-speed slipstream train to break away
};

struct TeamCarSnapshot {
    int car_id = 0;
    int team_id = -1;       // < 0 = independent privateer
    double route_s = 0.0;
    double speed_mps = 0.0;
    double lap_pace_mps = 30.0; // nominal clean-air pace
    int lap_number = 1;
};

struct TeamOrderDirective {
    TeamOrder order = TeamOrder::None;
    int target_car_id = -1;
    double pace_scale = 1.0;        // 0.88..1.03
    double yield_lat_offset_m = 0.0;// signed lateral yield offset when letting teammate pass
    bool defend_aggressively = false;
};

class TeamOrderCoordinator {
public:
    static TeamOrderDirective evaluate(const TeamCarSnapshot& ego,
                                       const TeamCarSnapshot* peers,
                                       int peer_count,
                                       double route_length) noexcept;
};

// ---- 3. Human Standing-Start Launch & Lap-1 Turn-1 Funnel Intelligence -----------------------------

struct StandingStartState {
    double reaction_delay_s = 0.22;  // per-driver human lights-out delay (0.14..0.32 s)
    double elapsed_since_green_s = 0.0;
    bool launched = false;
};

struct StandingStartOutput {
    bool active = false;             // true during reaction + first 2.5 s launch phase
    double throttle_cap = 1.0;       // slip-controlled launch throttle (0..1)
    double t1_funnel_speed_scale = 1.0; // 0.86..1.0 extra Lap-1 T1 caution in dense packs
    double t1_extra_headway_s = 0.0; // extra following margin into Lap-1 T1
};

class StandingStartController {
public:
    static StandingStartState make_for_driver(std::uint32_t driver_seed, double skill_01) noexcept;

    static StandingStartOutput update(StandingStartState& st,
                                      bool green_lights,
                                      int current_lap,
                                      double dist_from_start_m,
                                      double speed_mps,
                                      double max_driven_slip_ratio,
                                      int nearby_pack_cars,
                                      double dt) noexcept;
};

// ---- 4. FIA Flag Compliance (Blue / Yellow / FCY / SC) & Physical Damage Adaptation ----------------

struct FlagAndDamageInput {
    RaceFlag active_flag = RaceFlag::Green;
    double fcy_speed_limit_mps = 80.0 / 3.6;
    double leader_lateral_m = 0.0;        // for Blue Flag: which side the lapping leader is on
    double suspension_damage_01 = 0.0;    // 0..1
    double aero_damage_01 = 0.0;          // 0..1
    double tyre_puncture_severity = 0.0;  // 0..1
    double engine_damage_01 = 0.0;        // 0..1
};

struct FlagAndDamageDirective {
    bool no_overtake = false;
    bool blue_flag_yielding = false;
    bool box_for_repairs = false;
    double speed_cap_mps = 1e9;
    double corner_grip_scale = 1.0;       // 0.55..1.0 honest slowdown when suspension/aero/tyres are damaged
    double throttle_scale = 1.0;          // 0.78..1.0 smooth blue-flag straightaway lift
    double yield_lat_target_m = 0.0;      // off-line yield side during Blue Flag
};

class RaceFlagAndDamageAdapter {
public:
    static FlagAndDamageDirective evaluate(const FlagAndDamageInput& in,
                                           double road_width_left,
                                           double road_width_right) noexcept;
};

}  // namespace rs
