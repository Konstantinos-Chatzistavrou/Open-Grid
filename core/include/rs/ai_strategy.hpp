// Apache-2.0 — OpenGrid Live Race-Strategy AI (Undercut, Overcut, Rain Crossover, Lift-and-Coast)
// & Adaptive Player-Habit Profiler / Rival Nemesis Counter-Tactics.
// Pure C++20, zero heap allocations, 100% shared across UE 5.8, WASM, and native.
#pragma once

#include <cstdint>
#include "rs/ai.hpp"
#include "rs/pit_strategy.hpp"
#include "rs/weather.hpp"

namespace rs {

enum class AIStrategyCall : int {
    StayOutStandard = 0,
    PitUndercut = 1,
    PushOvercut = 2,
    PitWeatherCrossover = 3,
    FuelSaveLiftAndCoast = 4,
    PitMandatory = 5
};

struct AIRaceStrategyInput {
    int current_lap = 1;
    int total_laps = 10;
    double current_fuel_l = 30.0;
    double avg_fuel_per_lap_l = 3.2;
    double max_tyre_wear_01 = 0.0;
    double wear_per_lap_01 = 0.06;
    TyreCompoundKind current_compound = TyreCompoundKind::Medium;
    double road_water_mm = 0.0;
    double gap_to_car_ahead_s = 10.0;
    double gap_to_car_behind_s = 10.0;
    bool rival_behind_just_pitted = false;
    bool rival_ahead_on_older_tyres = false;
    bool has_weather_advice = false;
    WeatherStrategyAdvice weather_advice{};
};

struct AIRaceStrategyOutput {
    AIStrategyCall call = AIStrategyCall::StayOutStandard;
    TyreCompoundKind target_compound = TyreCompoundKind::Medium;
    double pace_multiplier = 1.0;        // 0.92..1.04 honest pace target shift
    double lift_and_coast_01 = 0.0;      // 0..0.22 early throttle lift before braking zones
    bool box_this_lap = false;
};

class AIRaceStrategyController {
public:
    AIRaceStrategyOutput evaluate(const AIRaceStrategyInput& in, const PitStrategyEngine& pit = {}) const noexcept;
};

// ---- Adaptive Player-Habit Profiler & Rival Nemesis Counter-Tactics --------------------------------

class PlayerHabitProfiler {
public:
    void reset() noexcept;

    /// Record one observed corner/battle interaction with the human player.
    void observe_interaction(bool player_divebombed_inside,
                             bool player_braked_deep_wide,
                             double side_contact_kj,
                             bool wet_track,
                             double player_wet_pace_ratio = 1.0) noexcept;

    NemesisCounterPlan build_counter_plan() const noexcept;

    int observations() const noexcept { return observations_; }
    double divebomb_rate() const noexcept { return divebomb_rate_; }
    double overshoot_rate() const noexcept { return overshoot_rate_; }
    double door_bang_rate() const noexcept { return door_bang_rate_; }
    double wet_pace_ratio() const noexcept { return wet_pace_ratio_; }

private:
    int observations_ = 0;
    double divebomb_rate_ = 0.0;
    double overshoot_rate_ = 0.0;
    double door_bang_rate_ = 0.0;
    double wet_pace_ratio_ = 1.0;
};

}  // namespace rs
