// Unit tests for the engine-agnostic Tactical Police AI module (rs::TacticalCopSystem).
#include <cmath>
#include <vector>
#include "harness.hpp"
#include "rs/cops.hpp"

#ifndef TEST
#define TEST(name) RS_TEST(name)
#endif
#ifndef CHECK
#define CHECK(cond) test::check(#cond, (cond))
#endif
#ifndef CHECK_NEAR
#define CHECK_NEAR(a, b, tol) test::check(#a " ~= " #b, std::fabs((a) - (b)) <= (tol))
#endif

namespace {

rs::Route make_test_route() {
    std::vector<rs::RouteSample> samples;
    samples.reserve(60);
    for (int i = 0; i < 60; ++i) {
        rs::RouteSample s{};
        s.s = static_cast<double>(i) * 20.0;
        s.p = rs::Vec3{s.s, 0.0, 0.0};
        s.heading = 0.0;
        s.curvature = 0.0;
        s.width_left = 6.0;
        s.width_right = 6.0;
        samples.push_back(s);
    }
    return rs::Route::from_samples(std::move(samples), true);
}

}  // namespace

TEST(cops) {
    using namespace rs;

    const Route route = make_test_route();
    TacticalCopSystem cops;

    // 1. Free Roam rule: cops are NEVER allowed when !is_race_event, and update() with is_race_event = false
    //    immediately deactivates an active pursuit.
    CHECK(!cops.is_allowed_in_mode(false, true, true));
    CHECK(!cops.is_allowed_in_mode(false, true, false));
    CHECK(!cops.is_allowed_in_mode(false, false, true));

    CopTargetState target{};
    target.route_s = 100.0;
    target.position = route.at(target.route_s).p;
    target.heading_rad = 0.0;
    target.speed_ms = 28.0;
    target.velocity = Vec3{28.0, 0.0, 0.0};

    cops.spawn_pursuit(route, target, 2);
    CHECK(cops.active());
    cops.update(route, target, 2, false, true, true, 0.05);
    CHECK(!cops.active());

    // 2. Mandatory patrol district: allowed in a race event even when optional cop_mode_enabled is false.
    CHECK(cops.is_allowed_in_mode(true, false, true));
    CHECK(cops.is_allowed_in_mode(true, true, false));
    CHECK(!cops.is_allowed_in_mode(true, false, false));

    // 3. PIT aim point is behind (-1.65 m local X) and to the rear quarter (+-0.95 m local Y) of the target,
    //    while Flank aim point is ahead (+0.55 m local X) and wide (+-2.15 m local Y).
    const Vec3 pit_left = TacticalCopSystem::compute_pit_aim_point(target, 1) - target.position;
    const Vec3 pit_right = TacticalCopSystem::compute_pit_aim_point(target, -1) - target.position;
    CHECK_NEAR(pit_left.x, -1.65, 1e-6);
    CHECK_NEAR(pit_left.y, 0.95, 1e-6);
    CHECK_NEAR(pit_right.x, -1.65, 1e-6);
    CHECK_NEAR(pit_right.y, -0.95, 1e-6);

    const Vec3 flank_left = TacticalCopSystem::compute_flank_aim_point(target, 1) - target.position;
    const Vec3 flank_right = TacticalCopSystem::compute_flank_aim_point(target, -1) - target.position;
    CHECK_NEAR(flank_left.x, 0.55, 1e-6);
    CHECK_NEAR(flank_left.y, 2.15, 1e-6);
    CHECK_NEAR(flank_right.x, 0.55, 1e-6);
    CHECK_NEAR(flank_right.y, -2.15, 1e-6);

    // 4. Cornering grip penalty: heavy police cruisers lose grip in tight turns vs straights.
    const double grip_tight_corner = TacticalCopSystem::compute_corner_grip_factor(0.035, 35.0);
    const double grip_straight = TacticalCopSystem::compute_corner_grip_factor(0.001, 35.0);
    CHECK(grip_tight_corner < grip_straight);
    CHECK_NEAR(grip_straight, 1.0, 1e-6);
    CHECK_NEAR(grip_tight_corner, 0.62, 1e-6);

    // 5. Roadblock spawns ~420 m ahead with a 3.2 m center gap when heat >= 2 and speed > 20 m/s,
    //    and bust progress reaches 1.0 when pinned slow for 3.6 s.
    cops.spawn_pursuit(route, target, 2);
    cops.update(route, target, 2, true, true, false, 0.1);
    CHECK(cops.roadblock().active);
    CHECK_NEAR(cops.roadblock().route_s, target.route_s + 420.0, 1e-3);
    CHECK_NEAR(cops.roadblock().gap_width_m, 3.2, 1e-6);

    // Verify UE5 coordinate bridge helpers for Unit 0
    const rs::ue5::UeVec3 ue_pos0 = cops.unit_pos_ue5(0);
    CHECK_NEAR(ue_pos0.x, cops.units()[0].position.x * 100.0, 1e-6);
    CHECK_NEAR(ue_pos0.y, -cops.units()[0].position.y * 100.0, 1e-6);

    // Pin target at low speed (< 3.5 m/s) for 3.6 s -> bust_progress reaches 1.0 and busted() is true.
    target.speed_ms = 1.0;
    target.velocity = Vec3{1.0, 0.0, 0.0};
    for (int step = 0; step < 36; ++step) {
        cops.update(route, target, 2, true, true, false, 0.1);
    }
    CHECK_NEAR(cops.bust_progress(), 1.0, 1e-6);
    CHECK(cops.busted());

    // 6. Realistic speedcams (rare 1..3), 20 s dispatch delay, behind-only arrival, LKP search & escape.
    std::vector<rs::RouteSample> long_samples;
    long_samples.reserve(300);
    for (int i = 0; i < 300; ++i) {
        rs::RouteSample s{};
        s.s = static_cast<double>(i) * 20.0;  // 6000 m route -> 2 rare cameras
        s.p = rs::Vec3{s.s, 0.0, 0.0};
        s.heading = 0.0;
        s.curvature = 0.0;
        s.width_left = 6.0;
        s.width_right = 6.0;
        long_samples.push_back(s);
    }
    const Route long_route = rs::Route::from_samples(std::move(long_samples), false);

    TacticalCopSystem rcops;
    rcops.place_rare_speed_cameras(long_route, 27.78, 3);
    CHECK(rcops.cameras().size() >= 1 && rcops.cameras().size() <= 3);
    CHECK(rcops.cameras().size() == 2);

    CopTargetState speeder{};
    speeder.route_s = rcops.cameras()[0].route_s;
    speeder.position = long_route.at(speeder.route_s).p;
    speeder.speed_ms = 52.0;  // way above 27.78 m/s + 5 m/s margin
    speeder.velocity = Vec3{52.0, 0.0, 0.0};

    CHECK(rcops.check_speed_cameras(long_route, speeder, 5.0, 0.1));
    CHECK(rcops.pursuit_phase() == PursuitPhase::Dispatching);
    CHECK(!rcops.active());
    CHECK_NEAR(rcops.dispatch_remaining_s(), 20.0, 1e-6);

    // After 10 s still dispatching (never spawns instantly!)
    for (int i = 0; i < 100; ++i) {
        rcops.update_realistic(long_route, speeder, 2, true, true, false, true, 0.1);
    }
    CHECK(rcops.pursuit_phase() == PursuitPhase::Dispatching);
    CHECK(!rcops.active());

    // After full 20 s -> arrives strictly BEHIND target
    for (int i = 0; i < 105; ++i) {
        rcops.update_realistic(long_route, speeder, 2, true, true, false, true, 0.1);
    }
    CHECK(rcops.active());
    CHECK(rcops.pursuit_phase() == PursuitPhase::Pursuing);
    CHECK(long_route.delta(rcops.units()[0].route_s, speeder.route_s) > 0.0);

    // Guessed roadblock is off-line (cops guess instead of knowing the racing line)
    rcops.update_realistic(long_route, speeder, 2, true, true, false, true, 0.1);
    CHECK(rcops.roadblock().active);
    CHECK(rcops.roadblock().off_line_guess);
    CHECK(std::fabs(rcops.roadblock().guessed_offset_lat_m) >= 2.4);

    // Break line of sight -> Searching -> Evading -> Escaped
    for (int i = 0; i < 30; ++i) {
        rcops.update_realistic(long_route, speeder, 2, true, true, false, false, 0.1);
    }
    CHECK(rcops.pursuit_phase() == PursuitPhase::Searching);
    for (int i = 0; i < 180; ++i) {
        rcops.update_realistic(long_route, speeder, 2, true, true, false, false, 0.1);
    }
    CHECK(rcops.escaped());
    CHECK(rcops.pursuit_phase() == PursuitPhase::Escaped);

    // 7. Heavy cruiser corner overcook crash mistake on a tight high-speed bend -> player escapes!
    std::vector<rs::RouteSample> tight_samples;
    tight_samples.reserve(60);
    for (int i = 0; i < 60; ++i) {
        rs::RouteSample s{};
        s.s = static_cast<double>(i) * 20.0;
        s.p = rs::Vec3{s.s, 0.0, 0.0};
        s.heading = 0.0;
        s.curvature = 0.030;  // tight high-curvature corner
        s.width_left = 6.0;
        s.width_right = 6.0;
        tight_samples.push_back(s);
    }
    const Route tight_route = rs::Route::from_samples(std::move(tight_samples), true);
    TacticalCopSystem crash_cops;
    CopTargetState fast{};
    fast.route_s = 200.0;
    fast.position = tight_route.at(fast.route_s).p;
    fast.speed_ms = 40.0;
    fast.velocity = Vec3{40.0, 0.0, 0.0};
    crash_cops.spawn_pursuit_behind(tight_route, fast, 1);
    crash_cops.update_realistic(tight_route, fast, 1, true, true, false, true, 0.1);
    CHECK(crash_cops.escaped());
}
