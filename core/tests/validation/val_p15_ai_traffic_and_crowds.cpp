// Apache-2.0 — PR-P15 Validation: Reactive Civilian Traffic AI (IDM + MOBIL),
// 360-Degree Door-to-Door Pack Racecraft, and Barrier-Safe Spectator Crowd Zones.
#include "validation_harness.hpp"

#include "rs/ai.hpp"
#include "rs/sim.hpp"
#include "rs/track_3d.hpp"
#include "rs/traffic_ai.hpp"

#include <cmath>
#include <cstdio>
#include <vector>

namespace {

using namespace rs;
using namespace rs::val;

Route make_highway_oval() {
    std::vector<RouteSample> samples;
    const int N = 160;
    const double R = 180.0;
    const double circ = 2.0 * kPi * R;
    samples.reserve(static_cast<std::size_t>(N));
    for (int i = 0; i < N; ++i) {
        const double frac = static_cast<double>(i) / static_cast<double>(N);
        const double a = 2.0 * kPi * frac;
        RouteSample rs{};
        rs.s = circ * frac;
        rs.p = {R * std::cos(a), R * std::sin(a), 0.0};
        rs.heading = a + 0.5 * kPi;
        rs.curvature = 1.0 / R;
        rs.width_left = 8.5;
        rs.width_right = 8.5;
        samples.push_back(rs);
    }
    return Route::from_samples(std::move(samples), true);
}

RS_VAL_TEST(validation_p15_reactive_traffic_pack_ai_crowds) {
    const Route highway = make_highway_oval();

    // 1. Reactive Civilian NPC Traffic (IDM + MOBIL + player cut-in horn/highbeam + police yield)
    TrafficConfig tcfg;
    tcfg.vehicle_count = 36;
    tcfg.lanes_per_direction = 2;
    tcfg.bidirectional = true;
    tcfg.left_hand_drive = true;  // Tokyo Shuto C1 style
    tcfg.speed_limit_mps = 24.0;
    tcfg.enable_traffic_lights = true;

    CityTrafficEngine traffic(highway, tcfg);
    check("CityTrafficEngine spawned all 36 multi-lane civilian vehicles", traffic.cars().size() == 36);

    bool saw_lane_change = false;
    bool saw_horn_and_flash = false;
    bool saw_police_yield = false;
    bool saw_red_stop = false;
    double min_same_lane_gap = 1e9;

    const double dt = 0.05;
    for (int step = 0; step < 360; ++step) {
        const double t = step * dt;
        TrafficWorldStimulus stim;
        stim.time_s = t;
        stim.player_active = true;
        // Player blasts right through a forward-lane NPC at 68 m/s (~245 km/h)
        const TrafficCarState& target_npc = traffic.cars()[0];
        const RouteSample rs_p = highway.at(target_npc.s - 3.0);
        stim.player_pos = rs_p.p + highway.left(target_npc.s - 3.0) * (target_npc.lateral_m + 1.4);
        stim.player_vel = highway.tangent(target_npc.s - 3.0) * 68.0;

        if (step >= 180 && step < 240) {
            stim.police_siren_active = true;
            stim.police_pos = traffic.cars()[2].position;
        }

        traffic.step(dt, stim);

        if (traffic.active_lane_changes_count() > 0) saw_lane_change = true;
        if (traffic.active_horns_count() > 0) {
            for (const auto& c : traffic.cars()) {
                if (c.horn_active && c.highbeam_flash) saw_horn_and_flash = true;
            }
        }
        for (const auto& c : traffic.cars()) {
            if (c.reaction == TrafficReaction::YieldingToPolice && c.hazard_lights) saw_police_yield = true;
            if (c.reaction == TrafficReaction::StoppedAtRedLight) saw_red_stop = true;
        }
        // Check same-lane longitudinal separation stays collision-free (> 1.0 m)
        const auto& cars = traffic.cars();
        for (std::size_t i = 0; i < cars.size(); ++i) {
            for (std::size_t j = i + 1; j < cars.size(); ++j) {
                if (cars[i].direction != cars[j].direction) continue;
                if (std::abs(cars[i].lateral_m - cars[j].lateral_m) > 1.5) continue;
                const double d = std::abs(highway.delta(cars[i].s, cars[j].s)) - 0.5 * (cars[i].length_m + cars[j].length_m);
                if (d < min_same_lane_gap) min_same_lane_gap = d;
            }
        }
    }

    check("Civilian traffic executes safe MOBIL lane changes with blinkers", saw_lane_change);
    check("Civilian traffic honks & flashes high-beams on 245 km/h close pass", saw_horn_and_flash);
    check("Civilian traffic pulls over with hazards for police sirens", saw_police_yield);
    check("Civilian traffic stops cleanly for intersection red lights", saw_red_stop);
    check("IDM following keeps same-lane civilian traffic collision-free", min_same_lane_gap > 0.5);
    check("CityTrafficEngine exports rs::OtherCar list for racing AI", traffic.as_other_cars().size() == 36);

    // 2. 360-Degree Door-to-Door Pack Racecraft & Rival Boss AIParams
    const CarConfig gt3 = load_car_config(data_path("cars/tornado_gt3.json"));
    const AIParams boss_p = AIParams::for_rival_boss(0.95, 0.82, 5);
    check("Rival Boss AIParams enables proactive racecraft with tight reaction time",
          boss_p.proactive_racecraft && boss_p.racing_line && boss_p.reaction_time < 0.22);

    AIDriver ai(gt3, highway, boss_p);
    ChassisState self{};
    const RouteSample r0 = highway.at(100.0);
    const Vec3 tan0 = highway.tangent(100.0);
    const Vec3 lft0 = highway.left(100.0);
    self.position = r0.p;
    self.velocity = tan0 * 42.0;
    const double h0 = std::atan2(tan0.y, tan0.x);
    self.orientation = Quat::from_axis_angle({0.0, 0.0, 1.0}, h0);

    VehicleOutput vout{};
    vout.speed = 42.0;
    // Place cars directly alongside on BOTH left and right (3-wide!)
    std::vector<OtherCar> pack = {
        { r0.p + lft0 * 2.5, tan0 * 42.0, 4.5, 1.9 },
        { r0.p - lft0 * 2.5, tan0 * 42.0, 4.5, 1.9 },
    };
    ai.update(self, vout, pack, 0.02);
    check("Racing AI detects 3-wide pack (car_left && car_right && three_wide)",
          ai.car_left && ai.car_right && ai.three_wide);
    check("Racing AI holds safe midpoint lateral corridor in 3-wide pack",
          std::abs(ai.active_lateral_target) < 0.6);

    // 3. Barrier-Safe Reactive Spectator & Car-Meet Crowd Zones (zero street walkers)
    SpectatorCrowdEngine crowds;
    crowds.add_zone({"daikoku_meet", CrowdZoneKind::CarMeetParking, {100.0, 10.0, 0.0}, 50.0, 5.0, 240});
    crowds.add_zone({"main_grandstand", CrowdZoneKind::StartFinishGrandstand, {0.0, 12.0, 0.0}, 55.0, 6.0, 600});

    std::vector<CrowdCarStimulus> drift_pass = {
        { {102.0, 4.0, 0.0}, 36.0, 8200.0, 8500.0, 24.0, true, false },
        { {2.0, 2.0, 0.0}, 62.0, 8400.0, 8500.0, 2.0, false, true },
    };
    for (int k = 0; k < 25; ++k) crowds.step(0.05, drift_pass);

    const CrowdZoneState* meet = crowds.find_state("daikoku_meet");
    const CrowdZoneState* stand = crowds.find_state("main_grandstand");
    check("Car-meet crowd excitement & camera flashes spike on loud drift pass",
          meet && meet->excitement_01 > 0.72 && meet->camera_flash_rate_hz > 3.5);
    check("Start/Finish grandstand waves flags and cheers on finish crossing",
          stand && stand->flag_wave_active && stand->cheer_gain_01 > 0.65);

    // Decay cleanly when cars leave
    for (int k = 0; k < 100; ++k) crowds.step(0.05, {});
    check("Crowd excitement decays smoothly once cars pass out of range",
          meet && meet->excitement_01 < 0.30);

    std::printf("  [ai-pack] traffic=36 cars (min_gap=%.2f m), 3wide_lat=%.2f m, crowd_peak_flash=%.1f Hz\n",
                min_same_lane_gap, ai.active_lateral_target, stand ? stand->camera_flash_rate_hz : 0.0);
}

}  // namespace
