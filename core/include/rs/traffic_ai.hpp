// Apache-2.0 — OpenGrid C++20 Reactive Civilian Traffic AI (IDM + MOBIL) & Barrier-Safe Spectator Crowd Engine.
//
// Pure C++20, engine-agnostic: compiles identically into rs_core, UE 5.8 (RsCoreUnity.cpp), and WASM.
//   1. CityTrafficEngine: multi-lane highway/street civilian NPCs with IDM car-following, MOBIL safe
//      lane changes, turn signals, brake lights, intersection traffic-light stops, emergency police
//      siren shoulder-yielding, and reactive swerving + high-beam flashing + horn when a player splits
//      lanes at high speed.
//   2. SpectatorCrowdEngine: trackside grandstands, start/finish arches, drift zones & Daikoku-style
//      car-meet crowds positioned strictly behind guardrails (zero loose street pedestrians). Drives
//      UE 5.8 MetaSounds crowd cheering, Niagara camera flashes, and vertex-animated excitement waves.
#pragma once

#include <cstdint>
#include <string>
#include <vector>
#include "rs/ai.hpp"
#include "rs/math.hpp"
#include "rs/route.hpp"

namespace rs {

enum class TrafficVehicleClass : int {
    Compact = 0,
    Sedan = 1,
    SportsCoupe = 2,
    Suv = 3,
    Taxi = 4,
    DeliveryVan = 5,
    CityBus = 6
};

enum class TrafficReaction : int {
    Cruising = 0,
    ChangingLane = 1,
    YieldingToPlayer = 2,
    PanicBraking = 3,
    YieldingToPolice = 4,
    StoppedAtRedLight = 5,
    YieldingIntersectionTTC = 6
};

struct TrafficCarState {
    int id = 0;
    TrafficVehicleClass vehicle_class = TrafficVehicleClass::Sedan;
    double s = 0.0;                  // arc-length along route (m)
    double lateral_m = 0.0;          // current lateral offset (+ = left of centerline, m)
    double target_lateral_m = 0.0;   // desired lane lateral offset (m)
    int lane_index = 0;              // 0..lane_count-1
    int direction = 1;               // +1 forward along route, -1 oncoming
    double speed_mps = 15.0;
    double desired_speed_mps = 18.0;
    double accel_mps2 = 0.0;
    double length_m = 4.5;
    double width_m = 1.9;
    Vec3 position{};
    double heading_rad = 0.0;
    Vec3 velocity{};
    // Dynamic visual / audio cues for UE 5.8 vehicle materials & MetaSounds
    bool brake_lights = false;
    bool blinker_left = false;
    bool blinker_right = false;
    bool hazard_lights = false;
    bool highbeam_flash = false;
    bool horn_active = false;
    double reaction_timer_s = 0.0;
    double lane_change_cooldown_s = 0.0;
    double stalled_s = 0.0;          // tracks deadlock duration (non-red-light) for shoulder-clear recovery
    TrafficReaction reaction = TrafficReaction::Cruising;
};

struct TrafficConfig {
    int vehicle_count = 32;
    int lanes_per_direction = 2;     // e.g. 2 lanes each way (4-lane avenue / Wangan highway)
    bool bidirectional = true;
    bool left_hand_drive = false;    // true for Tokyo / London / Melbourne
    double speed_limit_mps = 22.22;  // 80 km/h default
    double lane_width_m = 3.4;
    double traffic_light_cycle_s = 40.0;
    bool enable_traffic_lights = true;
    std::uint32_t seed = 42u;
};

struct TrafficWorldStimulus {
    Vec3 player_pos{};
    Vec3 player_vel{};
    bool player_active = false;
    bool police_siren_active = false;
    Vec3 police_pos{};
    double time_s = 0.0;
    /// Optional dynamic obstacles (AI racers, police cruisers, crashed wrecks) so civilian traffic yields/bypasses them.
    std::vector<OtherCar> dynamic_obstacles{};
};

class CityTrafficEngine {
public:
    CityTrafficEngine() = default;
    CityTrafficEngine(Route route, TrafficConfig cfg = {});

    void configure(Route route, TrafficConfig cfg = {});
    void reset();
    void step(double dt, const TrafficWorldStimulus& stim);

    /// Export civilian cars as rs::OtherCar list so rs::AIDriver & CrewChief perceive them directly.
    std::vector<OtherCar> as_other_cars() const;

    const std::vector<TrafficCarState>& cars() const noexcept { return cars_; }
    const std::vector<double>& intersections() const noexcept { return intersection_s_; }
    const TrafficConfig& config() const noexcept { return cfg_; }
    bool is_signal_red(double route_s, double time_s) const;

    int active_reactions_count() const;
    int active_horns_count() const;
    int active_lane_changes_count() const;

private:
    double lane_center_lateral(int lane_index, int direction, const RouteSample& sample) const;
    void update_pose(TrafficCarState& c) const;

    Route route_;
    TrafficConfig cfg_{};
    std::vector<TrafficCarState> cars_;
    std::vector<double> intersection_s_;
    double sim_time_s_ = 0.0;
};

// ============================================================================
// Barrier-Safe Reactive Spectator & Car-Meet Crowd Zones (Zero Street Walkers)
// ============================================================================

enum class CrowdZoneKind : int {
    StartFinishGrandstand = 0,
    HairpinGrandstand = 1,
    DriftSpectatorZone = 2,
    CarMeetParking = 3
};

struct CrowdZoneSpec {
    std::string id;
    CrowdZoneKind kind = CrowdZoneKind::StartFinishGrandstand;
    Vec3 center{};
    double radius_m = 45.0;
    double guardrail_clearance_m = 4.5;  // strictly outside drivable road edge
    int headcount = 180;
};

struct CrowdCarStimulus {
    Vec3 position{};
    double speed_mps = 0.0;
    double rpm = 1000.0;
    double max_rpm = 8000.0;
    double sideslip_deg = 0.0;
    bool close_overtake = false;
    bool lap_finish = false;
};

struct CrowdZoneState {
    std::string id;
    CrowdZoneKind kind = CrowdZoneKind::StartFinishGrandstand;
    Vec3 center{};
    int headcount = 0;
    double excitement_01 = 0.15;         // 0..1 overall energy
    double cheer_gain_01 = 0.05;         // MetaSounds crowd roar volume
    double camera_flash_rate_hz = 0.2;   // Niagara / emissive smartphone flash rate
    double wave_intensity_01 = 0.1;      // Vertex-Animated crowd arm-wave amplitude
    bool flag_wave_active = false;
};

class SpectatorCrowdEngine {
public:
    void clear();
    void add_zone(CrowdZoneSpec spec);
    void step(double dt, const std::vector<CrowdCarStimulus>& cars);

    const std::vector<CrowdZoneState>& states() const noexcept { return states_; }
    const CrowdZoneState* find_state(const std::string& id) const;

private:
    std::vector<CrowdZoneSpec> specs_;
    std::vector<CrowdZoneState> states_;
};

}  // namespace rs
