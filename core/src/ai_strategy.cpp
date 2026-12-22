// Apache-2.0 — OpenGrid Live Race-Strategy AI & Adaptive Player-Habit Nemesis Profiler.
#include "rs/ai_strategy.hpp"

#include <algorithm>
#include <cmath>
#include "rs/math.hpp"

namespace rs {
namespace {

TyreCompoundKind map_weather_compound(RecommendedTyreCompound rec, TyreCompoundKind fallback_dry) noexcept {
    switch (rec) {
        case RecommendedTyreCompound::Intermediate: return TyreCompoundKind::Intermediate;
        case RecommendedTyreCompound::FullWet:      return TyreCompoundKind::FullWet;
        case RecommendedTyreCompound::Slick:
        default:                                    return fallback_dry;
    }
}

bool is_wet_compound(TyreCompoundKind k) noexcept {
    return k == TyreCompoundKind::Intermediate || k == TyreCompoundKind::FullWet;
}

}  // namespace

AIRaceStrategyOutput AIRaceStrategyController::evaluate(const AIRaceStrategyInput& in,
                                                        const PitStrategyEngine& pit) const noexcept {
    AIRaceStrategyOutput out{};
    out.target_compound = in.current_compound;

    const int laps_left = std::max(0, in.total_laps - in.current_lap);
    const StintStrategyAdvice stint = pit.evaluate_stint(
        in.current_fuel_l, in.avg_fuel_per_lap_l,
        in.max_tyre_wear_01, in.wear_per_lap_01,
        in.current_lap, in.total_laps, in.road_water_mm);

    // 1. Rain / Drying Track Exact-Lap Crossover Pit Call (beats typical sim 1-lap-late weather AI)
    if (in.has_weather_advice && laps_left >= 1) {
        const TyreCompoundKind ideal_wx = map_weather_compound(in.weather_advice.current_best, TyreCompoundKind::Medium);
        const bool wrong_regime =
            (is_wet_compound(ideal_wx) && !is_wet_compound(in.current_compound)) ||
            (!is_wet_compound(ideal_wx) && is_wet_compound(in.current_compound)) ||
            (ideal_wx != in.current_compound && in.weather_advice.box_now);
        const bool crossover_imminent = in.weather_advice.box_now ||
                                        (in.weather_advice.crossover_eta_s >= 0.0 && in.weather_advice.crossover_eta_s <= 20.0);
        if (wrong_regime && crossover_imminent) {
            out.call = AIStrategyCall::PitWeatherCrossover;
            out.target_compound = ideal_wx;
            out.box_this_lap = true;
            out.pace_multiplier = 1.0;
            return out;
        }
    }

    // 2. Mandatory Fuel / Tyre Safety Pit Call
    if (stint.pit_now_urgent && laps_left >= 1) {
        out.call = AIStrategyCall::PitMandatory;
        out.target_compound = stint.recommended_compound;
        out.box_this_lap = true;
        return out;
    }

    // 3. Proactive Undercut Call: stuck < 2.5 s behind rival on >= 50% worn tyres with >= 2 laps left -> pit early!
    if (laps_left >= 2 && in.gap_to_car_ahead_s > 0.0 && in.gap_to_car_ahead_s < 2.5 &&
        in.max_tyre_wear_01 >= 0.50 && in.max_tyre_wear_01 < 0.85) {
        out.call = AIStrategyCall::PitUndercut;
        out.target_compound = (laps_left <= 4 && in.road_water_mm < 0.4) ? TyreCompoundKind::Soft : stint.recommended_compound;
        out.box_this_lap = true;
        out.pace_multiplier = 1.03;  // Push hard on the in-lap!
        return out;
    }

    // 4. Push-Hard Overcut: rival behind just pitted while we have healthy tyres (< 46% wear) & clean air
    if (laps_left >= 2 && in.rival_behind_just_pitted && in.max_tyre_wear_01 < 0.46 &&
        in.gap_to_car_ahead_s > 2.2) {
        out.call = AIStrategyCall::PushOvercut;
        out.target_compound = in.current_compound;
        out.box_this_lap = false;
        out.pace_multiplier = 1.035;
        return out;
    }

    // 5. Fuel-Save Lift-and-Coast: if marginal on fuel to reach the checkered flag without an extra splash-and-dash
    if (in.avg_fuel_per_lap_l > 0.05 && laps_left >= 1) {
        const double fuel_margin_laps = stint.laps_remaining_on_fuel - static_cast<double>(laps_left);
        if (fuel_margin_laps < 0.35 && fuel_margin_laps > -0.95) {
            const double deficit = clamp(0.35 - fuel_margin_laps, 0.0, 1.3);
            out.call = AIStrategyCall::FuelSaveLiftAndCoast;
            out.lift_and_coast_01 = clamp(0.06 + 0.12 * deficit, 0.06, 0.22);
            out.pace_multiplier = clamp(1.0 - 0.04 * deficit, 0.93, 0.99);
            out.box_this_lap = false;
            return out;
        }
    }

    return out;
}

void PlayerHabitProfiler::reset() noexcept {
    observations_ = 0;
    divebomb_rate_ = 0.0;
    overshoot_rate_ = 0.0;
    door_bang_rate_ = 0.0;
    wet_pace_ratio_ = 1.0;
}

void PlayerHabitProfiler::observe_interaction(bool player_divebombed_inside,
                                              bool player_braked_deep_wide,
                                              double side_contact_kj,
                                              bool wet_track,
                                              double player_wet_pace_ratio) noexcept {
    ++observations_;
    const double alpha = (observations_ <= 4) ? (1.0 / static_cast<double>(observations_)) : 0.25;
    divebomb_rate_ += alpha * ((player_divebombed_inside ? 1.0 : 0.0) - divebomb_rate_);
    overshoot_rate_ += alpha * ((player_braked_deep_wide ? 1.0 : 0.0) - overshoot_rate_);
    const double bang = clamp(side_contact_kj / 25.0, 0.0, 1.0);
    door_bang_rate_ += alpha * (bang - door_bang_rate_);
    if (wet_track) {
        wet_pace_ratio_ += alpha * (clamp(player_wet_pace_ratio, 0.70, 1.15) - wet_pace_ratio_);
    }
}

NemesisCounterPlan PlayerHabitProfiler::build_counter_plan() const noexcept {
    NemesisCounterPlan plan{};
    if (observations_ < 2) return plan;
    plan.active = true;
    plan.early_defend_bonus_m = clamp(divebomb_rate_ * 14.0, 0.0, 14.0);
    plan.switchback_preference = clamp(overshoot_rate_ * 1.15, 0.0, 1.0);
    plan.side_clearance_bonus_m = clamp(door_bang_rate_ * 0.45, 0.0, 0.45);
    if (wet_pace_ratio_ < 0.94) {
        plan.wet_push_bonus = clamp((0.94 - wet_pace_ratio_) * 0.35, 0.0, 0.05);
    }
    return plan;
}

}  // namespace rs
