// Apache-2.0 — OpenGrid Physics-Driven Race Engineer & Spotter implementation.

#include "rs/crew_chief.hpp"

#include <algorithm>
#include <cmath>

namespace rs {

CrewChiefEngine::CrewChiefEngine() { reset(); }

void CrewChiefEngine::reset() {
    last_fired_s_.fill(-1e9);
    was_alongside_ = false;
    last_heat_reported_ = 0;
}

bool CrewChiefEngine::can_fire(CalloutKind kind, double now_s, double cooldown_s) const {
    const std::size_t idx = static_cast<std::size_t>(kind);
    if (idx >= kKindCount) return false;
    return (now_s - last_fired_s_[idx]) >= cooldown_s;
}

CrewCallout CrewChiefEngine::emit(CalloutKind kind, int priority, const char* key, const char* text, double now_s) {
    const std::size_t idx = static_cast<std::size_t>(kind);
    if (idx < kKindCount) last_fired_s_[idx] = now_s;
    return CrewCallout{kind, priority, key, text, now_s};
}

CrewCallout CrewChiefEngine::evaluate(const CrewChiefInput& in) {
    const double t = in.sim_time_s;
    const VehicleOutput& vo = in.vehicle;

    // 1. Highest priority: Real-Time Proximity Spotter (Car Left / Car Right / Three Wide / Clear)
    if (in.nearby_cars && std::abs(vo.speed) > 8.0) {
        bool left_close = false;
        bool right_close = false;
        const Vec3 my_pos = in.chassis.position;
        for (const auto& oc : *in.nearby_cars) {
            const Vec3 rel_world = oc.position - my_pos;
            const Vec3 rel_body = in.chassis.orientation.inv_rotate(rel_world);
            // Alongside check: longitudinal overlap within +-4.6 m, lateral clearance 1.2..4.4 m
            if (std::abs(rel_body.x) < 4.6 && std::abs(rel_body.y) > 1.2 && std::abs(rel_body.y) < 4.4) {
                if (rel_body.y > 0.0) left_close = true;
                else right_close = true;
            }
        }
        if (left_close && right_close) {
            was_alongside_ = true;
            if (can_fire(CalloutKind::ThreeWide, t, 3.0)) {
                return emit(CalloutKind::ThreeWide, 10, "three_wide", "Three wide! Hold the middle line!", t);
            }
        } else if (left_close) {
            was_alongside_ = true;
            if (can_fire(CalloutKind::CarLeft, t, 3.0)) {
                return emit(CalloutKind::CarLeft, 9, "car_left", "Car left, hold your line.", t);
            }
        } else if (right_close) {
            was_alongside_ = true;
            if (can_fire(CalloutKind::CarRight, t, 3.0)) {
                return emit(CalloutKind::CarRight, 9, "car_right", "Car right, give them room.", t);
            }
        } else if (was_alongside_) {
            was_alongside_ = false;
            if (can_fire(CalloutKind::ClearAllAround, t, 2.5)) {
                return emit(CalloutKind::ClearAllAround, 8, "clear_all_around", "Clear all around, push now.", t);
            }
        }
    }

    // 2. Urgent Safety: Brake fluid boiling or Local Yellow
    if (vo.brake_vapor_lock_sponge > 0.15 && can_fire(CalloutKind::BrakeFluidBoil, t, 20.0)) {
        return emit(CalloutKind::BrakeFluidBoil, 8, "brake_fluid_boil",
                    "Brake fluid boiling — pump the pedal and lift early!", t);
    }
    if (in.sector_yellow && can_fire(CalloutKind::YellowFlagSector, t, 12.0)) {
        return emit(CalloutKind::YellowFlagSector, 8, "yellow_flag_sector",
                    "Yellow flag ahead — no overtaking, watch for debris.", t);
    }

    // 3. Weather / Standing-Water Pit Callouts
    if (in.road_water_mm >= 1.2 && can_fire(CalloutKind::RainBoxWets, t, 35.0)) {
        return emit(CalloutKind::RainBoxWets, 7, "rain_box_wets",
                    "Heavy standing water — box this lap for Full Wets!", t);
    }
    if (in.road_water_mm >= 0.30 && in.road_water_mm < 1.2 && can_fire(CalloutKind::RainBoxInters, t, 35.0)) {
        return emit(CalloutKind::RainBoxInters, 6, "rain_box_inters",
                    "Track is getting slick — box for Intermediates when ready.", t);
    }

    // 4. Stint Fuel & Pit Window
    if (in.stint) {
        if (in.stint->laps_remaining_on_fuel <= 1.4 && can_fire(CalloutKind::FuelCritical, t, 25.0)) {
            return emit(CalloutKind::FuelCritical, 8, "fuel_critical",
                        "Fuel critical — less than a lap left, box this lap!", t);
        }
        if (in.stint->pit_now_urgent && can_fire(CalloutKind::PitWindowOpen, t, 30.0)) {
            return emit(CalloutKind::PitWindowOpen, 6, "pit_window_open",
                        "Pit window is open — confirm stop on the MFD.", t);
        }
    }

    // 5. Tyre Thermal / Graining Engineering Advice
    double max_tread_c = 0.0;
    double max_grain = 0.0;
    for (int w = 0; w < 4; ++w) {
        max_tread_c = std::max(max_tread_c, vo.wheels[static_cast<std::size_t>(w)].condition.surface_c);
        max_grain = std::max(max_grain, vo.wheels[static_cast<std::size_t>(w)].condition.graining);
    }
    if (max_tread_c > 118.0 && can_fire(CalloutKind::TyreOverheat, t, 25.0)) {
        return emit(CalloutKind::TyreOverheat, 5, "tyre_overheat",
                    "Tyre surface temps spiking over 118 C — stop scrubbing on entry.", t);
    }
    if (max_grain > 0.30 && can_fire(CalloutKind::TyreColdGraining, t, 30.0)) {
        return emit(CalloutKind::TyreColdGraining, 5, "tyre_cold_graining",
                    "Cold front graining detected — build carcass heat gently.", t);
    }

    // 6. Underground Street Heat & Boss Pressure
    if (in.police_heat_level > last_heat_reported_ && in.police_heat_level >= 2 &&
        can_fire(CalloutKind::PoliceHeatEscalation, t, 15.0)) {
        last_heat_reported_ = in.police_heat_level;
        return emit(CalloutKind::PoliceHeatEscalation, 7, "police_heat_escalation",
                    "Scanner hot — interceptors and roadblocks deploying ahead!", t);
    }
    if (in.boss_within_25m && can_fire(CalloutKind::BossClosingIn, t, 18.0)) {
        return emit(CalloutKind::BossClosingIn, 6, "boss_closing_in",
                    "Rival boss is right in your mirrors — defend the inside!", t);
    }

    return {};
}

}  // namespace rs
