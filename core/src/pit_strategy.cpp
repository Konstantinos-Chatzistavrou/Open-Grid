// Apache-2.0 — OpenGrid Setup Presets, 5-Compound Tyre Strategy & Pit-Stop Engine implementation.

#include "rs/pit_strategy.hpp"

#include <algorithm>
#include <cmath>

namespace rs {

EngineeringSetup make_setup_preset(const CarConfig& base, SetupPresetKind kind) {
    EngineeringSetup s = engineering_setup_from_config(base);

    if (kind == SetupPresetKind::Safe) {
        // Understeer-biased, planted rear aero balance, stable trail-braking
        s.spring_rate_n_per_mm[0] *= 1.06;
        s.arb_rate_n_per_mm[0] *= 1.18;
        s.arb_rate_n_per_mm[1] *= 0.82;
        s.brake_bias_pct = clamp(s.brake_bias_pct + 1.8, 48.0, 78.0);
        s.wing_angle_deg = clamp(s.wing_angle_deg + 3.5, 0.0, 18.0);
        s.toe_mm[1] = clamp(s.toe_mm[1] + 0.8, -2.0, 5.0);
        s.ride_height_trim_mm[2] -= 2.0;  // lower rear rake -> rearward aero balance & stability
        s.ride_height_trim_mm[3] -= 2.0;
        s.diff_coast_ramp = clamp(s.diff_coast_ramp + 0.08, 0.05, 0.90);
        s.damper_bump_clicks[0] = std::min(20, s.damper_bump_clicks[0] + 1);
        s.damper_rebound_clicks[1] = std::max(0, s.damper_rebound_clicks[1] - 1);
        s.cold_pressure_kpa[0] = clamp(s.cold_pressure_kpa[0] + 4.0, 145.0, 290.0);
        s.cold_pressure_kpa[1] = clamp(s.cold_pressure_kpa[1] + 4.0, 145.0, 290.0);
    } else if (kind == SetupPresetKind::Aggressive) {
        // Sharper front turn-in rotation, forward aero rake, looser rear ARB/diff coast
        s.arb_rate_n_per_mm[0] *= 0.88;
        s.arb_rate_n_per_mm[1] *= 1.22;
        s.brake_bias_pct = clamp(s.brake_bias_pct - 1.5, 48.0, 78.0);
        s.wing_angle_deg = clamp(s.wing_angle_deg - 1.8, 0.0, 18.0);
        s.camber_deg[0] = clamp(s.camber_deg[0] - 0.45, -5.0, 0.0);
        s.toe_mm[0] = clamp(s.toe_mm[0] - 0.5, -3.5, 2.5);
        s.ride_height_trim_mm[0] -= 2.0;
        s.ride_height_trim_mm[1] -= 2.0;
        s.ride_height_trim_mm[2] += 2.5;  // forward rake -> forward aero shift for crisp turn-in
        s.ride_height_trim_mm[3] += 2.5;
        s.diff_power_ramp = clamp(s.diff_power_ramp + 0.06, 0.05, 0.95);
        s.diff_coast_ramp = clamp(s.diff_coast_ramp - 0.08, 0.05, 0.90);
        s.cold_pressure_kpa[0] = clamp(s.cold_pressure_kpa[0] - 4.0, 145.0, 290.0);
        s.cold_pressure_kpa[1] = clamp(s.cold_pressure_kpa[1] - 4.0, 145.0, 290.0);
        s.cold_pressure_kpa[2] = clamp(s.cold_pressure_kpa[2] + 4.0, 145.0, 290.0);
        s.cold_pressure_kpa[3] = clamp(s.cold_pressure_kpa[3] + 4.0, 145.0, 290.0);
    } else {
        // Wet: softer mechanical platform for low-grip compliance, raised ride height against puddles,
        // higher cold pressure to keep tread evacuation channels open, more rear downforce & forward brake bias
        s.spring_rate_n_per_mm[0] *= 0.85;
        s.spring_rate_n_per_mm[1] *= 0.85;
        s.arb_rate_n_per_mm[0] *= 0.78;
        s.arb_rate_n_per_mm[1] *= 0.70;
        s.damper_bump_clicks[0] = std::max(0, s.damper_bump_clicks[0] - 3);
        s.damper_bump_clicks[1] = std::max(0, s.damper_bump_clicks[1] - 3);
        s.damper_rebound_clicks[0] = std::max(0, s.damper_rebound_clicks[0] - 2);
        s.damper_rebound_clicks[1] = std::max(0, s.damper_rebound_clicks[1] - 2);
        s.ride_height_trim_mm[0] += 6.0;
        s.ride_height_trim_mm[1] += 6.0;
        s.ride_height_trim_mm[2] += 6.0;
        s.ride_height_trim_mm[3] += 6.0;
        s.wing_angle_deg = clamp(s.wing_angle_deg + 3.5, 0.0, 18.0);
        s.brake_bias_pct = clamp(s.brake_bias_pct + 2.2, 48.0, 78.0);
        for (double& p : s.cold_pressure_kpa) p = clamp(p + 12.0, 155.0, 300.0);
    }

    return s;
}

TyreCompoundSpec tyre_compound_spec(TyreCompoundKind kind) {
    switch (kind) {
        case TyreCompoundKind::Soft:
            return {kind, "Soft", 1.055, 1.55, 86.0, 22.0, 2.0, 0.04, 0.0};
        case TyreCompoundKind::Hard:
            return {kind, "Hard", 0.955, 0.62, 95.0, 28.0, 2.2, 0.05, 0.0};
        case TyreCompoundKind::Intermediate:
            return {kind, "Intermediate", 0.910, 1.10, 72.0, 26.0, 5.2, 0.22, 0.16};
        case TyreCompoundKind::FullWet:
            return {kind, "FullWet", 0.855, 1.25, 58.0, 28.0, 7.8, 0.36, 0.30};
        case TyreCompoundKind::Medium:
        default:
            return {TyreCompoundKind::Medium, "Medium", 1.000, 1.00, 90.0, 25.0, 2.1, 0.05, 0.0};
    }
}

CarConfig apply_tyre_compound(const CarConfig& base, TyreCompoundKind kind) {
    CarConfig cfg = base;
    const TyreCompoundSpec sp = tyre_compound_spec(kind);
    auto patch_tire = [&](TireParams& t) {
        t.mu_x *= sp.peak_mu_scale;
        t.mu_y *= sp.peak_mu_scale;
        t.wear_per_mj *= sp.wear_rate_scale;
        t.temp_optimal_c = sp.optimal_temp_c;
        t.temp_window_c = sp.temp_window_c;
        t.tread_depth_new_mm = sp.tread_depth_mm;
        t.tread_void_ratio = sp.void_ratio;
        t.wet_chemical_grip = clamp(t.wet_chemical_grip + sp.wet_grip_bonus, 0.50, 1.35);
    };
    patch_tire(cfg.tire_front);
    patch_tire(cfg.tire_rear);
    cfg.finalize();
    return cfg;
}

double PitStrategyEngine::limit_throttle_to_speed(double requested_throttle,
                                                  double current_speed_mps,
                                                  double speed_limit_mps) const {
    const double req = clamp(requested_throttle, 0.0, 1.0);
    if (speed_limit_mps <= 0.1) return 0.0;
    const double err = speed_limit_mps - current_speed_mps;
    if (err <= -0.15) return 0.0;              // hard fuel-cut above limit
    if (err >= 2.0) return req;                // well below limit
    const double cap = clamp(err / 2.0, 0.0, 1.0);
    return std::min(req, cap);
}

double PitStrategyEngine::compute_stop_duration_s(const PitStopPlan& plan,
                                                  double current_fuel_l,
                                                  PenaltyType active_penalty) const {
    const double fuel_add = std::max(0.0, plan.target_fuel_liters - std::max(0.0, current_fuel_l));
    const double fuel_t = fuel_add / std::max(refuel_rate_lps, 0.2);
    const double tyre_t = plan.change_tyres ? tyre_swap_time_s : 0.0;
    const double base_service = plan.simultaneous_fuel_and_tyres
                                    ? std::max(fuel_t, tyre_t)
                                    : (fuel_t + tyre_t);
    const double pad_t = plan.change_brake_pads ? brake_pad_swap_time_s : 0.0;
    const double repair_t = clamp(plan.repair_damage_01, 0.0, 1.0) * full_damage_repair_s;
    double pen_t = 0.0;
    if (active_penalty == PenaltyType::StopAndGo10s) pen_t = 10.0;
    return base_service + pad_t + repair_t + pen_t;
}

void PitStrategyEngine::apply_pit_service(Vehicle& vehicle, const PitStopPlan& plan) const {
    if (plan.repair_damage_01 > 0.01) {
        vehicle.damage_model().repair();
    }
    if (plan.change_tyres) {
        // Fresh tyres out of blankets (~68 C slicks, ~42 C wets) with 0.0 wear
        const double blanket_c = (plan.next_compound == TyreCompoundKind::FullWet) ? 42.0 :
                                 (plan.next_compound == TyreCompoundKind::Intermediate) ? 54.0 : 68.0;
        vehicle.set_tyres(blanket_c, 0.0);
    }
    if (plan.change_brake_pads) {
        vehicle.set_brake_temperature(110.0);
        vehicle.set_brake_fluid_temperature(55.0);
    }
    const double cap_l = vehicle.engine_systems().fuel_capacity_liters;
    if (plan.target_fuel_liters > vehicle.engine_systems().fuel_liters) {
        vehicle.engine_systems().fuel_liters = clamp(plan.target_fuel_liters, 0.0, cap_l);
    }
}

StintStrategyAdvice PitStrategyEngine::evaluate_stint(double current_fuel_l,
                                                      double avg_fuel_per_lap_l,
                                                      double max_tyre_wear_01,
                                                      double wear_per_lap_01,
                                                      int current_lap,
                                                      int total_laps,
                                                      double road_water_mm) const {
    StintStrategyAdvice adv{};
    adv.fuel_per_lap_l = std::max(0.1, avg_fuel_per_lap_l);
    adv.laps_remaining_on_fuel = std::max(0.0, current_fuel_l) / adv.fuel_per_lap_l;
    const double wear_budget = std::max(0.0, 0.85 - clamp(max_tyre_wear_01, 0.0, 1.0));
    adv.laps_remaining_on_tyres = wear_per_lap_01 > 1e-4 ? (wear_budget / wear_per_lap_01) : 99.0;

    if (road_water_mm >= 1.2) {
        adv.recommended_compound = TyreCompoundKind::FullWet;
    } else if (road_water_mm >= 0.25) {
        adv.recommended_compound = TyreCompoundKind::Intermediate;
    } else {
        const int rem_laps = std::max(1, total_laps - current_lap);
        if (rem_laps <= 8) adv.recommended_compound = TyreCompoundKind::Soft;
        else if (rem_laps <= 20) adv.recommended_compound = TyreCompoundKind::Medium;
        else adv.recommended_compound = TyreCompoundKind::Hard;
    }

    const double limiting_laps = std::min(adv.laps_remaining_on_fuel, adv.laps_remaining_on_tyres);
    const int safe_window = std::max(0, static_cast<int>(std::floor(limiting_laps - 0.6)));
    adv.recommended_pit_lap = std::min(total_laps, current_lap + safe_window);
    adv.pit_now_urgent = ((limiting_laps <= 1.5) || (road_water_mm >= 1.2 && limiting_laps <= 2.5)) &&
                         (current_lap < total_laps);

    PitStopPlan plan{};
    plan.next_compound = adv.recommended_compound;
    plan.change_tyres = true;
    const int laps_after_pit = std::max(1, total_laps - adv.recommended_pit_lap);
    plan.target_fuel_liters = std::min(120.0, (laps_after_pit + 1.0) * adv.fuel_per_lap_l);
    adv.estimated_pit_duration_s = compute_stop_duration_s(plan, current_fuel_l);
    return adv;
}

SessionPhase PitStrategyEngine::update_session_phase(SessionPhase current,
                                                     double sim_time_s,
                                                     double fcy_end_time_s,
                                                     bool incident_active,
                                                     bool safety_car_deployed,
                                                     bool race_finished,
                                                     double& out_speed_cap_mps) const {
    if (race_finished) {
        out_speed_cap_mps = 1e6;
        return SessionPhase::Checkered;
    }
    if (current == SessionPhase::FormationLap) {
        out_speed_cap_mps = safety_car_limit_mps;
        return SessionPhase::FormationLap;
    }
    if (current == SessionPhase::RollingStart) {
        out_speed_cap_mps = fcy_speed_limit_mps;
        return SessionPhase::RollingStart;
    }
    if (safety_car_deployed) {
        out_speed_cap_mps = safety_car_limit_mps;
        return SessionPhase::SafetyCar;
    }
    if (incident_active || sim_time_s < fcy_end_time_s) {
        out_speed_cap_mps = fcy_speed_limit_mps;
        return SessionPhase::FullCourseYellow;
    }
    out_speed_cap_mps = 1e6;
    return SessionPhase::GreenFlag;
}

}  // namespace rs
