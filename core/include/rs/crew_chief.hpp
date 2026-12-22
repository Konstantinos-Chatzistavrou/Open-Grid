// Apache-2.0 — OpenGrid Physics-Driven Race Engineer, Spotter & Underground Crew Chief Engine.
// Pure C++20, zero heap allocations in tick(), compiles cleanly into UE 5.8 (RsCoreUnity.cpp).
// Converts live 400 Hz physics telemetry, traffic proximity, weather, pit strategy & police heat
// into prioritized, cooldown-throttled radio/voice callout events for UE 5.8 MetaSounds & HUD.
#pragma once

#include <array>
#include <cstdint>
#include <string>
#include <vector>
#include "rs/ai.hpp"
#include "rs/math.hpp"
#include "rs/pit_strategy.hpp"
#include "rs/race_control.hpp"
#include "rs/vehicle.hpp"

namespace rs {

enum class CalloutKind : int {
    None = 0,
    CarLeft = 1,
    CarRight = 2,
    ThreeWide = 3,
    ClearAllAround = 4,
    TyreOverheat = 5,
    TyreColdGraining = 6,
    BrakeFluidBoil = 7,
    RainBoxInters = 8,
    RainBoxWets = 9,
    FuelCritical = 10,
    PitWindowOpen = 11,
    YellowFlagSector = 12,
    PoliceHeatEscalation = 13,
    BossClosingIn = 14
};

struct CrewCallout {
    CalloutKind kind = CalloutKind::None;
    int priority = 0;          // 1 (info) .. 10 (urgent safety/spotter)
    const char* key = "";      // lookup key into data/dialogue/spotter_and_crew.json & UE5 MetaSounds
    const char* text = "";     // crisp default race-engineer / spotter text
    double sim_time_s = 0.0;
};

struct CrewChiefInput {
    double sim_time_s = 0.0;
    ChassisState chassis{};
    VehicleOutput vehicle{};
    double road_water_mm = 0.0;
    bool sector_yellow = false;
    int police_heat_level = 0;
    bool boss_within_25m = false;
    const StintStrategyAdvice* stint = nullptr;
    const std::vector<OtherCar>* nearby_cars = nullptr;
};

class CrewChiefEngine {
public:
    CrewChiefEngine();

    void reset();
    // Evaluate live telemetry & nearby traffic; returns highest-priority triggered callout (or CalloutKind::None).
    CrewCallout evaluate(const CrewChiefInput& in);

private:
    static constexpr std::size_t kKindCount = 15;
    std::array<double, kKindCount> last_fired_s_{};
    bool was_alongside_ = false;
    int last_heat_reported_ = 0;

    bool can_fire(CalloutKind kind, double now_s, double cooldown_s) const;
    CrewCallout emit(CalloutKind kind, int priority, const char* key, const char* text, double now_s);
};

}  // namespace rs
