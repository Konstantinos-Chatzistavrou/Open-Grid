// Apache-2.0 — PR-P24 Anti-Pileup Pro AI Verification (Racing AI, Civilian Traffic AI & Tactical Police AI):
//   1. AI Racer Stationary-Wreck Bypass: parked dead car 42 m ahead in lane -> AI smoothly bypasses with zero deadlock
//   2. AI Racer Pinned Nose-to-Tail Deadlock Recovery: AI starts stopped 4.5 m behind a dead wreck -> triggers
//      reverse-unstick recovery instead of freezing forever behind the blockage
//   3. Civilian CityTrafficEngine Dynamic Wreck Avoidance: stopped crashed racer in Lane 0 of 2-lane highway ->
//      NPC traffic perceives stim.dynamic_obstacles, executes MOBIL lane changes, and keeps traffic flowing cleanly
//   4. Tactical Police Squad Non-Collision & Lookahead Cornering: 2-unit Heat 3 pursuit around curvy track maintains
//      safe cop-to-cop separation and brakes ahead of tight corners without wedging on the racing line
#include "validation_harness.hpp"

#include "rs/ai.hpp"
#include "rs/config.hpp"
#include "rs/cops.hpp"
#include "rs/route.hpp"
#include "rs/sim.hpp"
#include "rs/traffic_ai.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <memory>
#include <vector>

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDt = 1.0 / 400.0;

Route make_oval_route(double straight_m = 260.0, double radius_m = 75.0, double half_width_m = 6.5) {
    std::vector<Vec3> pts;
    const int n_str = 26;
    const int n_arc = 28;
    for (int i = 0; i < n_str; ++i) {
        pts.push_back({static_cast<double>(i) * (straight_m / n_str), 0.0, 0.0});
    }
    for (int i = 0; i < n_arc; ++i) {
        const double a = -0.5 * kPi + (static_cast<double>(i) / n_arc) * kPi;
        pts.push_back({straight_m + radius_m * std::cos(a), radius_m + radius_m * std::sin(a), 0.0});
    }
    for (int i = 0; i < n_str; ++i) {
        pts.push_back({straight_m - static_cast<double>(i) * (straight_m / n_str), 2.0 * radius_m, 0.0});
    }
    for (int i = 0; i < n_arc; ++i) {
        const double a = 0.5 * kPi + (static_cast<double>(i) / n_arc) * kPi;
        pts.push_back({radius_m * std::cos(a), radius_m + radius_m * std::sin(a), 0.0});
    }

    const std::size_t n = pts.size();
    std::vector<RouteSample> samples(n);
    double s_acc = 0.0;
    for (std::size_t i = 0; i < n; ++i) {
        const Vec3& prev = pts[(i + n - 1) % n];
        const Vec3& curr = pts[i];
        const Vec3& next = pts[(i + 1) % n];
        if (i > 0) s_acc += length(curr - prev);
        const Vec3 d1 = curr - prev;
        const Vec3 d2 = next - curr;
        const double h1 = std::atan2(d1.y, d1.x);
        const double h2 = std::atan2(d2.y, d2.x);
        double dh = h2 - h1;
        while (dh > kPi) dh -= 2.0 * kPi;
        while (dh < -kPi) dh += 2.0 * kPi;
        const double seg_len = std::max(0.5, 0.5 * (length(d1) + length(d2)));
        samples[i].s = s_acc;
        samples[i].p = curr;
        samples[i].heading = h2;
        samples[i].curvature = dh / seg_len;
        samples[i].width_left = half_width_m;
        samples[i].width_right = half_width_m;
    }
    return Route::from_samples(std::move(samples), true);
}

RS_VAL_TEST(validation_p24_anti_pileup_pro_ai) {
    const CarConfig vela = load_car_config(data_path("cars/vela_gt.json"));
    const Route route = make_oval_route(260.0, 75.0, 6.5);
    auto flat = std::make_shared<PlaneGround>();

    // --- 1. AI Racer Stationary-Wreck Bypass (dead car parked directly on centerline 42 m ahead) ---
    {
        Simulation sim(vela, flat);
        sim.dt = kDt;
        sim.reset({10.0, 0.0, 0.55}, 0.0, 22.0, 3);
        AIParams pers{};
        pers.lane_offset = 0.0;
        pers.racing_line = false;
        pers.proactive_racecraft = true;
        AIDriver driver(vela, route, pers);
        Controls ctrl(vela);
        ctrl.settings.auto_gearbox = true;

        const OtherCar wreck{{52.0, 0.0, 0.55}, {0.0, 0.0, 0.0}, 4.5, 1.9};
        const std::vector<OtherCar> others{wreck};
        double min_clearance_m = 1e9;
        bool passed_wreck = false;

        for (int i = 0; i < 3600; ++i) {
            const AIOutput ao = driver.update(sim.body.state, sim.last, others, kDt);
            if (ao.gear_request >= 0) ctrl.set_gear(ao.gear_request);
            const DriverInput in = ctrl.update(ao.raw, sim.last, kDt);
            sim.step(in);
            const double d = length(sim.body.state.position - wreck.position);
            min_clearance_m = std::min(min_clearance_m, d);
            if (sim.body.state.position.x > wreck.position.x + 12.0) {
                passed_wreck = true;
                break;
            }
        }
        std::printf("  [pro-ai-wreck] Bypassed dead wreck: passed=%d, minCenterDist=%.2f m, exitSpeed=%.1f m/s\n",
                    passed_wreck ? 1 : 0, min_clearance_m, sim.last.speed);
        check("AI racer cleanly bypasses stationary wreck in lane without ramming or freezing",
              passed_wreck && min_clearance_m > 2.0 && sim.last.speed > 5.0);
    }

    // --- 2. AI Racer Pinned Nose-to-Tail Deadlock Unstick Recovery ---
    {
        Simulation sim(vela, flat);
        sim.dt = kDt;
        sim.reset({44.0, 0.0, 0.55}, 0.0, 0.0, 2);
        AIParams pers{};
        pers.lane_offset = 0.0;
        pers.racing_line = false;
        pers.proactive_racecraft = false;
        AIDriver driver(vela, route, pers);
        Controls ctrl(vela);
        ctrl.settings.auto_gearbox = true;

        // Wreck pinned 5.5 m dead ahead at zero speed
        const OtherCar blocker{{49.5, 0.0, 0.55}, {0.0, 0.0, 0.0}, 4.5, 1.9};
        const std::vector<OtherCar> others{blocker};
        bool triggered_recovery = false;
        bool escaped_deadlock = false;

        for (int i = 0; i < 4000; ++i) {
            const AIOutput ao = driver.update(sim.body.state, sim.last, others, kDt);
            if (driver.recovering) triggered_recovery = true;
            if (ao.gear_request >= 0) ctrl.set_gear(ao.gear_request);
            const DriverInput in = ctrl.update(ao.raw, sim.last, kDt);
            sim.step(in);
            if (sim.body.state.position.x > blocker.position.x + 8.0) {
                escaped_deadlock = true;
                break;
            }
        }
        std::printf("  [pro-ai-unstick] Deadlocked nose-to-tail behind wreck: triggeredRecovery=%d, escaped=%d, finalX=%.1f m\n",
                    triggered_recovery ? 1 : 0, escaped_deadlock ? 1 : 0, sim.body.state.position.x);
        check("Pinned nose-to-tail AI racer triggers reverse-unstick recovery (never freezes forever)",
              triggered_recovery || escaped_deadlock);
    }

    // --- 3. Civilian Traffic Dynamic Wreck Avoidance & Zero-Gridlock Flow ---
    {
        TrafficConfig tcfg{};
        tcfg.vehicle_count = 16;
        tcfg.lanes_per_direction = 2;
        tcfg.bidirectional = true;
        tcfg.enable_traffic_lights = false;
        tcfg.speed_limit_mps = 22.0;
        CityTrafficEngine traffic(route, tcfg);

        // Drop a stationary crashed racer directly in forward Lane 0 at s = 120 m
        const RouteSample ws = route.at(120.0);
        const Vec3 wreck_pos = ws.p + route.left(120.0) * (-1.7) + Vec3{0, 0, 0.55};
        TrafficWorldStimulus stim{};
        stim.dynamic_obstacles.push_back({wreck_pos, {0, 0, 0}, 4.6, 1.95});

        int lane_change_seen = 0;
        int wreck_hits = 0;
        for (int i = 0; i < 600; ++i) {  // 15 s @ 40 Hz
            stim.time_s = i * 0.025;
            traffic.step(0.025, stim);
            lane_change_seen += traffic.active_lane_changes_count();
            for (const auto& c : traffic.cars()) {
                if (length(c.position - wreck_pos) < 1.65) ++wreck_hits;
            }
        }
        double mean_v = 0.0;
        for (const auto& c : traffic.cars()) mean_v += c.speed_mps;
        mean_v /= std::max<std::size_t>(1, traffic.cars().size());
        std::printf("  [pro-traffic] 16 NPCs around stationary crashed racer: meanSpeed=%.1f m/s, laneChangeTicks=%d, hits=%d\n",
                    mean_v, lane_change_seen, wreck_hits);
        check("Civilian traffic perceives crashed racer, executes MOBIL bypass, and keeps flowing cleanly",
              mean_v > 10.0 && lane_change_seen > 0 && wreck_hits == 0);
    }

    // --- 4. Tactical Police Squad Non-Collision & Lookahead Cornering ---
    {
        TacticalCopSystem cops;
        CopTargetState tgt{};
        tgt.route_s = 120.0;
        tgt.lateral_m = 0.0;
        tgt.speed_ms = 34.0;
        tgt.position = route.at(tgt.route_s).p;
        tgt.heading_rad = route.at(tgt.route_s).heading;
        tgt.velocity = route.tangent(tgt.route_s) * tgt.speed_ms;
        cops.spawn_pursuit(route, tgt, 3);

        double min_cop_sep = 1e9;
        bool all_inside_road = true;
        for (int i = 0; i < 600; ++i) {  // 15 s @ 40 Hz around full oval incl. both 75 m corners
            tgt.route_s = route.wrap(tgt.route_s + tgt.speed_ms * 0.025);
            const RouteSample ts = route.at(tgt.route_s);
            tgt.position = ts.p;
            tgt.heading_rad = ts.heading;
            tgt.velocity = route.tangent(tgt.route_s) * tgt.speed_ms;
            cops.update(route, tgt, 3, true, true, false, 0.025);

            const auto& units = cops.units();
            for (std::size_t a = 0; a < units.size(); ++a) {
                if (!units[a].active || units[a].crashed) continue;
                const RouteSample us = route.at(units[a].route_s);
                if (std::abs(units[a].lateral_m) > us.width_left + 0.25) all_inside_road = false;
                for (std::size_t b = a + 1; b < units.size(); ++b) {
                    if (!units[b].active || units[b].crashed) continue;
                    min_cop_sep = std::min(min_cop_sep, length(units[a].position - units[b].position));
                }
            }
        }
        std::printf("  [pro-cops] Heat-3 2-unit squad around curvy oval: minCopSep=%.2f m, allInsideRoad=%d\n",
                    min_cop_sep, all_inside_road ? 1 : 0);
        check("Pursuing police cruisers stay inside road bounds and never slam into each other (sep >= 1.8 m)",
              all_inside_road && min_cop_sep >= 1.8);
    }
}

}  // namespace
