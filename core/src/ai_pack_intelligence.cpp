// Apache-2.0 — OpenGrid Apex Pack Intelligence implementation (pure C++20, zero heap allocations).
#include "rs/ai_pack_intelligence.hpp"

#include <algorithm>
#include <cmath>

namespace rs {

// ---- 1. CornerLearningMemory -----------------------------------------------------------------------

void CornerLearningMemory::reset(double initial_speed_mult) noexcept {
    const double init = clamp(initial_speed_mult, 0.80, 1.05);
    for (auto& s : sectors_) {
        s = SectorLearningState{};
        s.speed_mult = init;
    }
    last_sector_ = -1;
    total_updates_ = 0;
}

void CornerLearningMemory::observe(double route_s, double route_length, double lateral_m, double half_width_m,
                                   double sideslip_rad, bool abs_or_lockup, double dt) noexcept {
    if (route_length <= 1.0 || dt <= 0.0) return;
    double wrapped = std::fmod(route_s, route_length);
    if (wrapped < 0.0) wrapped += route_length;
    const int sec = static_cast<int>((wrapped / route_length) * kCornerLearnerSectors) & (kCornerLearnerSectors - 1);

    if (last_sector_ >= 0 && sec != last_sector_) {
        finalize_sector(last_sector_);
    }
    last_sector_ = sec;

    SectorLearningState& cur = sectors_[static_cast<std::size_t>(sec)];
    if (abs_or_lockup) cur.abs_lockup_s += dt;
    cur.max_sideslip_rad = std::max(cur.max_sideslip_rad, std::abs(sideslip_rad));
    const double hw = std::max(2.0, half_width_m);
    cur.max_road_usage = std::max(cur.max_road_usage, std::abs(lateral_m) / hw);
}

void CornerLearningMemory::finalize_sector(int idx) noexcept {
    SectorLearningState& s = sectors_[static_cast<std::size_t>(idx & (kCornerLearnerSectors - 1))];
    ++s.laps_observed;
    ++total_updates_;

    const bool ran_wide = (s.max_road_usage > 0.92);
    const bool over_slipped = (s.max_sideslip_rad > 0.155) || (s.abs_lockup_s > 0.18);
    const bool super_clean = (s.max_road_usage < 0.72) && (s.max_sideslip_rad < 0.085) && (s.abs_lockup_s < 0.03);

    if (ran_wide || over_slipped) {
        const double drop = ran_wide ? 0.045 : 0.032;
        s.speed_mult = clamp(s.speed_mult - drop, 0.78, 1.04);
        s.brake_shift_m = clamp(s.brake_shift_m - (ran_wide ? 3.5 : 2.2), -8.0, 2.5);
    } else if (super_clean) {
        s.speed_mult = clamp(s.speed_mult + 0.025, 0.78, 1.04);
        s.brake_shift_m = clamp(s.brake_shift_m + 1.0, -8.0, 2.5);
    }

    // Reset per-visit accumulators for the next lap
    s.abs_lockup_s = 0.0;
    s.max_sideslip_rad = 0.0;
    s.max_road_usage = 0.0;
}

double CornerLearningMemory::speed_multiplier_at(double route_s, double route_length) const noexcept {
    if (route_length <= 1.0) return 1.0;
    double wrapped = std::fmod(route_s, route_length);
    if (wrapped < 0.0) wrapped += route_length;
    const double f = (wrapped / route_length) * kCornerLearnerSectors;
    const int i0 = static_cast<int>(std::floor(f)) & (kCornerLearnerSectors - 1);
    const int i1 = (i0 + 1) & (kCornerLearnerSectors - 1);
    const double frac = f - std::floor(f);
    return sectors_[static_cast<std::size_t>(i0)].speed_mult * (1.0 - frac) +
           sectors_[static_cast<std::size_t>(i1)].speed_mult * frac;
}

double CornerLearningMemory::brake_shift_m_at(double route_s, double route_length) const noexcept {
    if (route_length <= 1.0) return 0.0;
    double wrapped = std::fmod(route_s, route_length);
    if (wrapped < 0.0) wrapped += route_length;
    const int idx = static_cast<int>((wrapped / route_length) * kCornerLearnerSectors) & (kCornerLearnerSectors - 1);
    return sectors_[static_cast<std::size_t>(idx)].brake_shift_m;
}

double CornerLearningMemory::mean_speed_multiplier() const noexcept {
    double sum = 0.0;
    for (const auto& s : sectors_) sum += s.speed_mult;
    return sum / static_cast<double>(kCornerLearnerSectors);
}

// ---- 2. TeamOrderCoordinator -----------------------------------------------------------------------

namespace {
double signed_wrap_delta(double from_s, double to_s, double len) noexcept {
    if (len <= 1.0) return to_s - from_s;
    double d = std::fmod(to_s - from_s, len);
    if (d > 0.5 * len) d -= len;
    if (d < -0.5 * len) d += len;
    return d;
}
}  // namespace

TeamOrderDirective TeamOrderCoordinator::evaluate(const TeamCarSnapshot& ego,
                                                  const TeamCarSnapshot* peers,
                                                  int peer_count,
                                                  double route_length) noexcept {
    TeamOrderDirective out{};
    if (ego.team_id < 0 || peers == nullptr || peer_count <= 0) return out;

    const double ego_v = std::max(10.0, ego.speed_mps);
    bool has_teammate_ahead = false;
    double tm_ahead_gap_m = 1e9;
    int tm_ahead_id = -1;

    bool has_faster_tm_behind = false;
    int tm_behind_id = -1;

    bool has_rival_close_behind = false;
    int rival_behind_id = -1;

    for (int i = 0; i < peer_count; ++i) {
        const TeamCarSnapshot& p = peers[i];
        if (p.car_id == ego.car_id) continue;
        const double ds = signed_wrap_delta(ego.route_s, p.route_s, route_length);
        const double gap_s = std::abs(ds) / ego_v;

        if (p.team_id == ego.team_id) {
            if (ds > 2.0 && ds < 45.0 && ds < tm_ahead_gap_m) {
                has_teammate_ahead = true;
                tm_ahead_gap_m = ds;
                tm_ahead_id = p.car_id;
            }
            if (ds < -2.0 && gap_s < 1.2 && (p.lap_pace_mps > ego.lap_pace_mps + 0.6 || p.speed_mps > ego.speed_mps + 2.5)) {
                has_faster_tm_behind = true;
                tm_behind_id = p.car_id;
            }
        } else {
            if (ds < -2.0 && gap_s < 1.4) {
                has_rival_close_behind = true;
                rival_behind_id = p.car_id;
            }
        }
    }

    // Priority 1: Faster teammate right behind -> yield cleanly off-line!
    if (has_faster_tm_behind) {
        out.order = TeamOrder::LetTeammatePass;
        out.target_car_id = tm_behind_id;
        out.pace_scale = 0.90;
        out.yield_lat_offset_m = 2.4;
        return out;
    }

    // Priority 2: Teammate ahead + rival attacking right behind -> Rear-Gunner HoldUpAttacker!
    if (has_teammate_ahead && has_rival_close_behind && tm_ahead_gap_m < 42.0) {
        out.order = TeamOrder::HoldUpAttacker;
        out.target_car_id = rival_behind_id;
        out.pace_scale = 0.99;
        out.defend_aggressively = true;
        return out;
    }

    // Priority 3: Teammate 6..38 m ahead at high speed -> Lock into Tandem Slipstream Train!
    if (has_teammate_ahead && tm_ahead_gap_m >= 6.0 && tm_ahead_gap_m <= 38.0 && ego.speed_mps > 26.0) {
        out.order = TeamOrder::TandemDraft;
        out.target_car_id = tm_ahead_id;
        out.pace_scale = 1.025;
        return out;
    }

    return out;
}

// ---- 3. StandingStartController --------------------------------------------------------------------

StandingStartState StandingStartController::make_for_driver(std::uint32_t driver_seed, double skill_01) noexcept {
    StandingStartState st{};
    const std::uint32_t h = (driver_seed * 2654435761u) ^ (driver_seed >> 13);
    const double jitter = static_cast<double>(h & 0xFFFFu) / 65535.0;  // 0..1
    const double base_react = clamp(0.28 - 0.12 * clamp(skill_01, 0.0, 1.0), 0.14, 0.28);
    st.reaction_delay_s = clamp(base_react + (jitter - 0.5) * 0.08, 0.14, 0.32);
    st.elapsed_since_green_s = 0.0;
    st.launched = false;
    return st;
}

StandingStartOutput StandingStartController::update(StandingStartState& st,
                                                    bool green_lights,
                                                    int current_lap,
                                                    double dist_from_start_m,
                                                    double speed_mps,
                                                    double max_driven_slip_ratio,
                                                    int nearby_pack_cars,
                                                    double dt) noexcept {
    StandingStartOutput out{};
    if (!green_lights) {
        out.active = true;
        out.throttle_cap = 0.0;
        return out;
    }

    st.elapsed_since_green_s += std::max(0.0, dt);
    if (st.elapsed_since_green_s < st.reaction_delay_s) {
        // Human lights-out reaction delay (never robotic frame-0 launch)
        out.active = true;
        out.throttle_cap = 0.0;
        return out;
    }

    st.launched = true;
    // Closed-loop anti-wheelspin launch phase (first 2.4 s or < 22 m/s)
    if (st.elapsed_since_green_s < st.reaction_delay_s + 2.4 && speed_mps < 22.0) {
        out.active = true;
        const double slip_excess = std::max(0.0, std::abs(max_driven_slip_ratio) - 0.11);
        out.throttle_cap = clamp(0.88 - 2.6 * slip_excess, 0.35, 0.96);
    }

    // Lap-1 Turn-1 funnel awareness: smooth extra caution & spacing in dense packs during first 450 m
    if (current_lap <= 1 && dist_from_start_m >= 0.0 && dist_from_start_m < 450.0 && nearby_pack_cars >= 2) {
        const double density = clamp(static_cast<double>(nearby_pack_cars - 1) / 5.0, 0.2, 1.0);
        out.t1_funnel_speed_scale = clamp(1.0 - 0.12 * density, 0.86, 1.0);
        out.t1_extra_headway_s = 0.28 * density;
    }

    return out;
}

// ---- 4. RaceFlagAndDamageAdapter -------------------------------------------------------------------

FlagAndDamageDirective RaceFlagAndDamageAdapter::evaluate(const FlagAndDamageInput& in,
                                                          double road_width_left,
                                                          double road_width_right) noexcept {
    FlagAndDamageDirective out{};

    // Physical damage adaptation: scale cornering pace honestly for bent suspension / lost aero / puncture
    const double dmg = clamp(
        0.45 * in.suspension_damage_01 + 0.35 * in.aero_damage_01 +
        0.65 * in.tyre_puncture_severity + 0.20 * in.engine_damage_01,
        0.0, 1.0);
    out.corner_grip_scale = clamp(1.0 - 0.42 * dmg, 0.55, 1.0);
    if (dmg >= 0.62 || in.tyre_puncture_severity >= 0.55 || in.active_flag == RaceFlag::Meatball) {
        out.box_for_repairs = true;
    }

    switch (in.active_flag) {
        case RaceFlag::LocalYellow:
            out.no_overtake = true;
            out.speed_cap_mps = std::min(out.speed_cap_mps, 38.0);
            break;
        case RaceFlag::FullCourseYellow:
            out.no_overtake = true;
            out.speed_cap_mps = std::min(out.speed_cap_mps, std::max(10.0, in.fcy_speed_limit_mps));
            break;
        case RaceFlag::Blue: {
            out.blue_flag_yielding = true;
            out.no_overtake = true;
            out.throttle_scale = 0.82;
            // Move cleanly to the opposite side from the lapping leader
            const bool yield_left = (in.leader_lateral_m <= 0.0);
            out.yield_lat_target_m = yield_left
                ? std::max(0.0, road_width_left - 1.55)
                : -std::max(0.0, road_width_right - 1.55);
            break;
        }
        default:
            break;
    }

    return out;
}

}  // namespace rs
