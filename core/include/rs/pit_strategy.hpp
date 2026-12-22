// Apache-2.0 — OpenGrid Validated Setup Presets (Safe / Aggressive / Wet), 5-Compound Tyre Strategy,
// Pit-Stop Service Sequencing, Pit-Lane / FCY Speed Limiter, and Race-Weekend Session Loop.
// 100% pure C++20, engine-agnostic: transfers directly into UE 5.8 GameMode & PitBox actors.
#pragma once

#include <string>
#include "rs/config.hpp"
#include "rs/race_control.hpp"
#include "rs/setup.hpp"
#include "rs/vehicle.hpp"

namespace rs {

enum class SetupPresetKind : int {
    Safe = 0,
    Aggressive = 1,
    Wet = 2
};

enum class TyreCompoundKind : int {
    Soft = 0,
    Medium = 1,
    Hard = 2,
    Intermediate = 3,
    FullWet = 4
};

enum class SessionPhase : int {
    FormationLap = 0,
    RollingStart = 1,
    GreenFlag = 2,
    FullCourseYellow = 3,
    SafetyCar = 4,
    Checkered = 5
};

struct TyreCompoundSpec {
    TyreCompoundKind kind = TyreCompoundKind::Medium;
    const char* name = "Medium";
    double peak_mu_scale = 1.0;        // multiplier vs baseline tyre mu
    double wear_rate_scale = 1.0;      // multiplier vs baseline wear_per_mj
    double optimal_temp_c = 88.0;
    double temp_window_c = 24.0;
    double tread_depth_mm = 2.0;       // slicks ~2.0 mm, inters ~5.0 mm, full wets ~7.8 mm
    double void_ratio = 0.05;          // slicks ~0.05, inters ~0.22, full wets ~0.36
    double wet_grip_bonus = 0.0;       // extra wet-film retention for Inter/FullWet silica compounds
};

struct PitStopPlan {
    TyreCompoundKind next_compound = TyreCompoundKind::Medium;
    double target_fuel_liters = 55.0;
    bool change_tyres = true;
    bool change_brake_pads = false;
    double repair_damage_01 = 0.0;              // 0..1 fraction of structural damage to repair
    bool simultaneous_fuel_and_tyres = false;   // false = FIA GT3/WEC sequential; true = IMSA/open simultaneous
};

struct StintStrategyAdvice {
    double fuel_per_lap_l = 0.0;
    double laps_remaining_on_fuel = 0.0;
    double laps_remaining_on_tyres = 0.0;
    int recommended_pit_lap = 0;
    TyreCompoundKind recommended_compound = TyreCompoundKind::Medium;
    double estimated_pit_duration_s = 0.0;
    bool pit_now_urgent = false;
};

// Generate a physics-valid, real-unit EngineeringSetup preset (Safe / Aggressive / Wet) for any car in data/cars/*.json.
EngineeringSetup make_setup_preset(const CarConfig& base, SetupPresetKind kind);

// Return motorsport specifications for Soft / Medium / Hard / Intermediate / FullWet compounds.
TyreCompoundSpec tyre_compound_spec(TyreCompoundKind kind);

// Apply a race tyre compound to a CarConfig (updates front/rear grip, wear rate, thermal window & wet evacuation).
CarConfig apply_tyre_compound(const CarConfig& base, TyreCompoundKind kind);

class PitStrategyEngine {
public:
    double pit_speed_limit_mps = 80.0 / 3.6;    // 80 km/h FIA GT3 pit lane limit
    double fcy_speed_limit_mps = 80.0 / 3.6;    // 80 km/h Full-Course Yellow limit
    double safety_car_limit_mps = 120.0 / 3.6;  // 120 km/h Safety Car / Formation Lap pace cap
    double refuel_rate_lps = 2.2;               // 2.2 L/s pressurized race rig
    double tyre_swap_time_s = 12.5;             // 4-wheel air-gun GT3 tyre change (s)
    double brake_pad_swap_time_s = 38.0;        // endurance quick-change caliper pad swap (s)
    double full_damage_repair_s = 55.0;         // full aero/suspension repair duration (s)

    // Closed-loop pit-lane / FCY throttle limiter (smoothly holds speed <= speed_limit_mps).
    double limit_throttle_to_speed(double requested_throttle,
                                   double current_speed_mps,
                                   double speed_limit_mps) const;

    // Realistic pit-box stop duration including sequential/simultaneous fuel+tyres, pads, repair, and penalties.
    double compute_stop_duration_s(const PitStopPlan& plan,
                                   double current_fuel_l,
                                   PenaltyType active_penalty = PenaltyType::None) const;

    // Apply physical pit-box service to a live rs::Vehicle (fresh tyres/wear/temp, fuel top-up, damage repair).
    void apply_pit_service(Vehicle& vehicle, const PitStopPlan& plan) const;

    // Evaluate live stint fuel, tyre wear, rain depth, and recommend optimal pit window & compound.
    StintStrategyAdvice evaluate_stint(double current_fuel_l,
                                       double avg_fuel_per_lap_l,
                                       double max_tyre_wear_01,
                                       double wear_per_lap_01,
                                       int current_lap,
                                       int total_laps,
                                       double road_water_mm) const;

    // Advance Race-Weekend Session Phase (Formation -> Rolling Start -> Green -> FCY / Safety Car -> Checkered).
    SessionPhase update_session_phase(SessionPhase current,
                                      double sim_time_s,
                                      double fcy_end_time_s,
                                      bool incident_active,
                                      bool safety_car_deployed,
                                      bool race_finished,
                                      double& out_speed_cap_mps) const;
};

}  // namespace rs
