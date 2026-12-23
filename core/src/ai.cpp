#include "rs/ai.hpp"
#include "rs/pinnacle.hpp"
#include "rs/weather.hpp"
#include <cmath>

namespace rs {

AIParams AIParams::for_rival_boss(double boss_skill, double boss_aggression, int act) {
    AIParams p;
    const double act_boost = clamp((static_cast<double>(act) - 1.0) * 0.015, 0.0, 0.06);
    p.skill = clamp(boss_skill + act_boost, 0.80, 0.995);
    p.aggression = clamp(boss_aggression, 0.25, 0.96);
    p.reaction_time = clamp(0.30 - 0.14 * (p.skill - 0.80) / 0.20, 0.14, 0.30);
    p.headway = clamp(0.56 - 0.22 * p.aggression, 0.32, 0.56);
    p.racing_line = true;
    p.proactive_racecraft = true;
    p.enable_frenet_planner = true;
    p.enable_switchback = true;
    p.mistake_susceptibility = clamp(0.30 - 0.22 * (p.skill - 0.80) / 0.20, 0.06, 0.30);
    p.braking_aggression = clamp((p.aggression - 0.5) * 0.20, -0.10, 0.12);
    return p;
}

AIParams AIParams::for_archetype(DriverArchetype archetype, double base_skill) {
    AIParams p;
    p.skill = clamp(base_skill, 0.78, 0.995);
    p.reaction_time = 0.20;
    p.headway = 0.45;
    p.aggression = 0.55;
    p.racing_line = true;
    p.proactive_racecraft = true;
    p.enable_frenet_planner = true;
    p.enable_switchback = true;
    p.mistake_susceptibility = 0.20;
    switch (archetype) {
        case DriverArchetype::LateBraker:
            p.braking_aggression = 0.12;
            p.aggression = 0.82;
            p.headway = 0.35;
            p.tyre_preservation = 0.0;
            break;
        case DriverArchetype::TyreWhisperer:
            p.braking_aggression = -0.06;
            p.tyre_preservation = 0.85;
            p.aggression = 0.42;
            p.mistake_susceptibility = 0.08;
            break;
        case DriverArchetype::WetSpecialist:
            p.wet_confidence = 0.14;
            p.tyre_preservation = 0.40;
            p.mistake_susceptibility = 0.10;
            break;
        case DriverArchetype::AggressiveBlocker:
            p.aggression = 0.90;
            p.braking_aggression = 0.07;
            p.headway = 0.32;
            p.mistake_susceptibility = 0.28;
            break;
        case DriverArchetype::PressureProne:
            p.mistake_susceptibility = 0.85;
            p.braking_aggression = -0.04;
            p.aggression = 0.48;
            break;
        case DriverArchetype::Balanced:
        default:
            break;
    }
    return p;
}

AIDriver::AIDriver(const CarConfig& cfg, const Route& route, AIParams p) : cfg_(cfg), route_(route), p_(p) {
    // Peak engine power from the torque curve: P = max(T w), w = rpm * 2 pi / 60.
    double p_max = 0;
    for (const auto& pt : cfg.engine.torque_curve) p_max = std::max(p_max, pt[1] * pt[0] * 2 * kPi / 60.0);
    p_max *= cfg.drivetrain.efficiency;
    const double mu = std::min(cfg.tire_front.mu_y, cfg.tire_rear.mu_y);
    const double tyre_trim = 1.0 - 0.07 * clamp(p_.tyre_preservation, 0.0, 1.0);
    const double brake_mod = 1.0 + clamp(p_.braking_aggression, -0.15, 0.15);
    const double a_lat = p_.skill * 0.82 * tyre_trim * mu * kGravity;   // street margin: kerbs and walls, not run-off
    const double a_brake = p_.skill * 0.85 * brake_mod * cfg.tire_front.mu_x * kGravity;
    const auto& rs = route.samples();
    const int n = (int)rs.size();
    if (p_.racing_line) line_ = RacingLine(route);
    vprof_.resize(n);
    // cornering limit:  v^2 |k| <= a_lat
    // Narrow streets are taken more carefully (walls a metre away): grip used scales with width,
    // from 70 % in a 4.6 m alley to 100 % on roads 8 m wide or more.
    for (int i = 0; i < n; ++i) {
        double width_factor = clamp((rs[i].width_left + rs[i].width_right - 2.0) / 6.0, 0.7, 1.0);
        const double k = p_.racing_line ? line_.curvature(rs[i].s) : rs[i].curvature;
        vprof_[i] = std::min(75.0, std::sqrt(a_lat * width_factor / std::max(std::abs(k), 1e-4)));
    }
    // Friction ellipse: the lateral acceleration a corner takes (v^2 |k|) is not available for braking or accelerating. Without it
    // the profile asks for full braking and full power on top of a corner taken at the grip limit, and the car spins
    // (tests/test_reference_data.cpp: on the five real circuits the same car left the track on 9 laps of 10 until this was added).
    auto ellipse = [&](int idx, double v) {
        const double k = p_.racing_line ? line_.curvature(rs[idx].s) : rs[idx].curvature;
        const double used = std::min(1.0, v * v * std::abs(k) / std::max(a_lat, 1e-3));
        return std::sqrt(std::max(0.0, 1.0 - used * used));
    };
    for (int pass = 0; pass < 2; ++pass) {
        // braking: v_i^2 <= v_{i+1}^2 + 2 a ds   (backward)
        for (int k = n - 1; k >= 0; --k) {
            int j = (k + 1) % n;
            if (!route.closed() && j == 0) continue;
            double ds = (j == 0 ? route.length() : rs[j].s) - rs[k].s;
            vprof_[k] = std::min(vprof_[k], std::sqrt(vprof_[j] * vprof_[j] + 2 * a_brake * ellipse(j, vprof_[j]) * ds));
        }
        // acceleration, power limited: a = min(0.8 g, P / (m v))   (forward)
        for (int k = 0; k < n; ++k) {
            int i = (k - 1 + n) % n;
            if (!route.closed() && k == 0) continue;
            double ds = (k == 0 ? route.length() : rs[k].s) - rs[i].s;
            double a = std::min(0.8 * kGravity, p_max / (cfg.mass * std::max(vprof_[i], 5.0))) * ellipse(i, vprof_[i]);
            vprof_[k] = std::min(vprof_[k], std::sqrt(vprof_[i] * vprof_[i] + 2 * a * ds));
        }
    }
}

double AIDriver::speed_profile(double s) const {
    const auto& rs = route_.samples();
    int lo = 0, hi = (int)rs.size() - 1;
    double w = route_.wrap(s);
    while (hi - lo > 1) {
        int mid = (lo + hi) / 2;
        (rs[mid].s <= w ? lo : hi) = mid;
    }
    return vprof_[lo];
}

void AIDriver::set_strategy_directives(double pace_multiplier,
                                       double lift_and_coast_01,
                                       const NemesisCounterPlan* nemesis) noexcept {
    strategy_pace_mult_ = clamp(pace_multiplier, 0.85, 1.06);
    lift_and_coast_01_ = clamp(lift_and_coast_01, 0.0, 0.25);
    if (nemesis != nullptr) {
        nemesis_ = *nemesis;
    } else {
        nemesis_ = NemesisCounterPlan{};
    }
}

void AIDriver::set_flag_and_team_directives(const FlagAndDamageDirective& flag_dir,
                                            const TeamOrderDirective* team_dir) noexcept {
    flag_dir_ = flag_dir;
    if (team_dir != nullptr) {
        team_dir_ = *team_dir;
    } else {
        team_dir_ = TeamOrderDirective{};
    }
}

void AIDriver::enable_corner_learning(bool enable, double initial_mult) noexcept {
    corner_learning_enabled_ = enable;
    if (enable) corner_memory_.reset(initial_mult);
}

AIOutput AIDriver::update(const ChassisState& s, const VehicleOutput& last, const std::vector<OtherCar>& others, double dt,
                          const WeatherSystem* weather) {
    AIOutput out;
    out.raw.device = InputDevice::Wheel;
    time_ += dt;
    const Vec3 fwd = s.orientation.rotate({1, 0, 0});
    const double v = dot(s.velocity, fwd);
    Route::Projection pr = route_.project(s.position, hint_);
    hint_ = pr.index;
    route_s = pr.s;

    // ---- perception of the nearest car ahead (recorded now, used delayed by the reaction time)
    // Judged in ROUTE space: "ahead" means further along the route, not in front of our bonnet,
    // so it works through 90-degree junctions. A car counts if it overlaps our lane, or if the
    // road between us narrows so two cars can't pass side by side (lanes merge: rear car yields).
    Seen now{time_, 1e9, 0, 0};
    for (const OtherCar& o : others) {
        if (length(o.position - s.position) > 100) continue;
        Route::Projection op = route_.project(o.position, hint_);
        double ahead = route_.delta(pr.s, op.s);
        if (ahead < 0.5 || ahead > 90) continue;
        // Only things actually ON the road near that route point (not a parked car one street over
        // that happens to project onto a nearby route sample), and consistent with real distance.
        RouteSample at_o = route_.at(op.s);
        if (std::abs(op.lateral) > std::max(at_o.width_left, at_o.width_right) + 2.0) continue;
        if (length(o.position - s.position) > ahead + 12.0) continue;
        bool same_lane = std::abs(op.lateral - pr.lateral) < 0.5 * (1.9 + o.width) + 0.4;
        double narrowest = 1e9;
        for (double ds = 0; ds <= ahead + 10.0; ds += 5.0) {
            RouteSample r = route_.at(pr.s + ds);
            narrowest = std::min(narrowest, r.width_left + r.width_right);
        }
        bool merging = narrowest < 2.0 * 1.9 + 1.5;     // no room for two cars side by side
        if (!same_lane && !merging) continue;
        double gap = ahead - 0.5 * (4.5 + o.length);
        if (gap < now.gap) {
            double vo = dot(o.velocity, route_.tangent(op.s));
            double vme = dot(s.velocity, route_.tangent(pr.s));
            now = {time_, gap, vme - vo, vo};
        }
    }
    seen_.push_back(now);
    while (seen_.size() > 2 && seen_[1].time <= time_ - p_.reaction_time) seen_.pop_front();
    const Seen& p = seen_.front();          // what the driver has "noticed" so far
    gap_ahead = p.gap;

    // ---- wet-line seeking & compound-aware wet speed/braking adaptation (when Dynamic Weather is supplied)
    driving_wet_line = false;
    weather_speed_scale = 1.0;
    double desired_wet_offset = 0.0;
    if (weather != nullptr) {
        const TireParams& tp = cfg_.tire_front;
        const double v_eval = std::max(std::abs(v), 22.0);
        const double s_ahead = pr.s + clamp(16.0 + 0.85 * std::max(v, 0.0), 16.0, 58.0);
        const RouteSample rs_ahead = route_.at(s_ahead);
        const Vec3 left_ahead = route_.left(s_ahead);
        const double ideal_lat = p_.racing_line ? line_.lateral(s_ahead) : p_.lane_offset;

        auto eval_corridor_grip = [&](double cand_lat, double& out_water_mm) {
            const Vec3 pt = rs_ahead.p + left_ahead * cand_lat;
            const WeatherWheelSample ws = weather->sample_wheel(pt.x, pt.y);
            out_water_mm = ws.water_depth_mm;
            const double w_mu = wet_grip_factor(v_eval, tp.p_nominal_kpa, 0.0, ws.water_depth_mm,
                                                tp.tread_depth_new_mm, tp.tread_void_ratio, tp.wet_chemical_grip);
            const double kerb_pen = ws.on_painted_kerb ? 0.55 : 1.0;
            return ws.surface_mu_mult * w_mu * kerb_pen;
        };

        double ideal_water_mm = 0.0;
        const double ideal_grip = eval_corridor_grip(ideal_lat, ideal_water_mm);
        double best_grip = ideal_grip;
        double best_lat = ideal_lat;

        // When track is wet or flooded, probe off-line wet corridors (+-2.2 m, +-3.5 m) staying safely off painted kerbs
        if (ideal_water_mm > 0.08) {
            const double min_lat = -(rs_ahead.width_right - 1.55);
            const double max_lat = (rs_ahead.width_left - 1.55);
            const double probes[4] = {2.2, -2.2, 3.5, -3.5};
            for (double dp : probes) {
                const double cand_lat = clamp(ideal_lat + dp, min_lat, max_lat);
                if (std::abs(cand_lat - ideal_lat) < 0.8) continue;
                double w_mm = 0.0;
                const double g = eval_corridor_grip(cand_lat, w_mm);
                if (g > best_grip + 0.04) {
                    best_grip = g;
                    best_lat = cand_lat;
                }
            }
            if (std::abs(best_lat - ideal_lat) > 0.8) {
                desired_wet_offset = best_lat - ideal_lat;
                driving_wet_line = true;
            }
        }
        // Smooth lateral shift onto/off the wet line (~1.8 m/s) so AI never snaps the wheel abruptly
        const double max_shift = 2.2 * std::max(dt, 0.001);
        wet_line_offset_m += clamp(desired_wet_offset - wet_line_offset_m, -max_shift, max_shift);

        // Adapt cornering & braking speed to the actual grip available on this car's mounted tyre compound!
        const WeatherWheelSample ws_here = weather->sample_wheel(s.position.x, s.position.y);
        const double here_mu = ws_here.surface_mu_mult
                             * wet_grip_factor(v_eval, tp.p_nominal_kpa, 0.0, ws_here.water_depth_mm,
                                               tp.tread_depth_new_mm, tp.tread_void_ratio, tp.wet_chemical_grip);
        const double eff_grip = clamp(std::min(best_grip, here_mu), 0.16, 1.05);
        const double wet_mod = 1.0 + clamp(p_.wet_confidence, -0.15, 0.15) * (1.0 - eff_grip);
        weather_speed_scale = clamp(std::sqrt(eff_grip) * wet_mod, 0.40, 1.0);
    } else {
        wet_line_offset_m = 0.0;
    }

    // ---- target speed: route profile (with optional online corner-by-corner brake-marker & apex learner!)
    const double brake_look_s = (weather_speed_scale < 0.95) ? (0.5 + 0.9 * (1.0 - weather_speed_scale)) : 0.5;
    double learned_mult = 1.0;
    double learned_brake_shift = 0.0;
    if (corner_learning_enabled_) {
        const RouteSample hs = route_.at(pr.s);
        const bool wheel_lockup = (last.wheels[0].slip_ratio < -0.15 || last.wheels[1].slip_ratio < -0.15 ||
                                   last.wheels[2].slip_ratio < -0.15 || last.wheels[3].slip_ratio < -0.15);
        corner_memory_.observe(pr.s, route_.length(), pr.lateral, 0.5 * (hs.width_left + hs.width_right),
                               last.sideslip, wheel_lockup, dt);
        learned_mult = corner_memory_.speed_multiplier_at(pr.s, route_.length());
        learned_brake_shift = corner_memory_.brake_shift_m_at(pr.s + 18.0, route_.length());
    }
    const double look_dist = std::max(2.0, std::max(v, 0.0) * brake_look_s - learned_brake_shift);
    double target = std::min(speed_profile(pr.s), speed_profile(pr.s + look_dist)) * learned_mult;
    if (p_.racing_line) {
        // Real drivers feel worn, cold, or overheated tyres and modulate cornering pace accordingly
        // (equals 1.00 when tyres are fresh and inside their compound thermal window).
        double tyre_gf = 0.0;
        for (int w = 0; w < 4; ++w) tyre_gf += last.wheels[w].condition.grip_factor(&cfg_.tire(w));
        const double tyre_pace = clamp(std::sqrt(clamp(0.25 * tyre_gf, 0.50, 1.0)), 0.72, 1.0);
        target *= grip_scale * tyre_pace;
    }
    target *= weather_speed_scale;
    braking_for_traffic = false;
    // Deceleration of the car ahead, estimated from how its PERCEIVED speed changes (low-passed).
    if (p.gap < 1e8 && prev_seen_t_ >= 0 && p.time > prev_seen_t_) {
        double a_meas = (prev_seen_v_ - p.v_other) / (p.time - prev_seen_t_);
        a_other_ += (a_meas - a_other_) * std::min(1.0, (p.time - prev_seen_t_) / 0.15);
    } else if (p.gap >= 1e8) {
        a_other_ = 0;
    }
    prev_seen_t_ = p.gap < 1e8 ? p.time : -1;
    prev_seen_v_ = p.v_other;
    if (p.gap < 1e8) {
        // Car following: hold gap = 4 m + headway * v_other.
        double desired = 4.0 + p_.headway * std::max(p.v_other, 0.0);
        double v_follow = std::max(0.0, p.v_other + 0.8 * (p.gap - desired));
        target = std::min(target, v_follow);
        // Stopping-distance check: room = gap + v_o^2 / (2 a_o) - margin; needed a = v^2 / (2 room).
        double vo = std::max(p.v_other, 0.0);
        double lead_stop = a_other_ > 0.5 ? vo * vo / (2.0 * a_other_) : 1e3;
        double room = std::max(p.gap + lead_stop - 2.0, 0.3);
        double vme = std::max(v, 0.0);
        double a_req = std::max(vme * vme / (2.0 * room),
                                p.closing > 0 ? p.closing * p.closing / (2.0 * std::max(p.gap - 1.5, 0.3)) : 0.0);
        double panic = 2.0 + 4.0 * p_.aggression;           // aggressive drivers brake later
        if (a_req > panic || p.gap < 2.0) {
            braking_for_traffic = true;
            target = 0;
        }
        // Swerve if there is road to the side and braking alone won't do, OR proactively bypass a stopped/crawling wreck!
        const bool stopped_wreck_ahead = (p.v_other < 4.0 && p.gap < 45.0);
        if (a_req > 6.0 || stopped_wreck_ahead) {
            RouteSample rs = route_.at(pr.s);
            double room_l = rs.width_left - (pr.lateral) - 1.3;
            double room_r = rs.width_right + (pr.lateral) - 1.3;
            // Respect cars already alongside before picking a bypass direction
            for (const OtherCar& o : others) {
                if (length(o.position - s.position) > 12.0) continue;
                const Route::Projection op = route_.project(o.position, hint_);
                const double ods = route_.delta(pr.s, op.s);
                if (ods < -5.5 || ods > 6.5) continue;
                const double dlat = op.lateral - pr.lateral;
                if (dlat > 0.3 && dlat < 3.6) room_l = 0.0;
                if (dlat < -0.3 && dlat > -3.6) room_r = 0.0;
            }
            double dir = room_l >= room_r ? 1.0 : -1.0;
            if (std::max(room_l, room_r) > 1.2) {
                const double swerve_rate = stopped_wreck_ahead ? 4.8 : 3.2;
                avoid_ = clamp(avoid_ + dir * swerve_rate * dt, -4.5, 4.5);
                // If we have clear lateral room to pass a stopped wreck from far enough back, keep rolling smoothly around it!
                if (stopped_wreck_ahead && p.gap > 8.0 && std::abs(avoid_) > 1.6) {
                    target = std::max(target, std::min(16.0, speed_profile(pr.s) * 0.55));
                    braking_for_traffic = false;
                }
            }
        }
    }
    if (!braking_for_traffic && !(p.gap < 28.0 && p.v_other < 4.0)) {
        avoid_ -= sign(avoid_) * std::min(std::abs(avoid_), 0.6 * dt);
    }

    // ---- 360-degree multi-car pack spatial awareness (left & right door-to-door corridor bounds)
    car_left = false;
    car_right = false;
    three_wide = false;
    pack_speed_scale = 1.0;
    RouteSample here_bounds = route_.at(pr.s);
    double safe_left_bound = here_bounds.width_left - 1.2;
    double safe_right_bound = -(here_bounds.width_right - 1.2);
    for (const OtherCar& o : others) {
        if (length(o.position - s.position) > 14.0) continue;
        const Route::Projection op = route_.project(o.position, hint_);
        const double ds = route_.delta(pr.s, op.s);
        if (ds < -6.5 || ds > 7.5) continue;
        const double dlat = op.lateral - pr.lateral;
        const double sep = 0.5 * (1.9 + o.width) + 0.45;
        if (dlat >= 0.0 && dlat < sep + 2.6) {
            car_left = true;
            safe_left_bound = std::min(safe_left_bound, op.lateral - sep);
        } else if (dlat < 0.0 && -dlat < sep + 2.6) {
            car_right = true;
            safe_right_bound = std::max(safe_right_bound, op.lateral + sep);
        }
    }
    three_wide = car_left && car_right;
    if (three_wide && std::abs(here_bounds.curvature) > 0.005) {
        pack_speed_scale = 0.90;
    } else if ((car_left || car_right) && std::abs(here_bounds.curvature) > 0.006) {
        pack_speed_scale = 0.94;
    }

    // ---- AAA proactive AI racecraft: slipstream tuck, slingshot pass, switchback cutback, defensive inside blocking, pressure lockup
    tucking_slipstream = false;
    slingshot_passing = false;
    executing_switchback = false;
    defending_inside = false;
    frenet_evasion_active = false;
    off_line_grip_scale = 1.0;
    under_pressure_lockup = false;
    double base_lat = p_.lane_offset;
    bool racecraft_lat = false;          // racecraft picked an absolute lateral position (overrides the racing line)
    if (p_.proactive_racecraft) {
        double lead_gap = 1e9, lead_lat = 0.0, lead_speed = 0.0;
        double chase_gap = 1e9, chase_lat = 0.0;
        double alongside_lat = 0.0;
        bool has_alongside = false;
        for (const OtherCar& o : others) {
            if (length(o.position - s.position) > 100.0) continue;
            Route::Projection op = route_.project(o.position, hint_);
            double ahead_dist = route_.delta(pr.s, op.s);
            RouteSample at_o = route_.at(op.s);
            if (std::abs(op.lateral) > std::max(at_o.width_left, at_o.width_right) + 2.0) continue;
            if (length(o.position - s.position) > std::abs(ahead_dist) + 12.0) continue;
            if (ahead_dist > 0.5 && ahead_dist <= 40.0) {
                if (ahead_dist < lead_gap) {
                    lead_gap = ahead_dist;
                    lead_lat = op.lateral;
                    lead_speed = dot(o.velocity, route_.tangent(op.s));
                }
            } else if (ahead_dist >= -22.0 && ahead_dist < -0.5) {
                double c_gap = -ahead_dist;
                if (c_gap < chase_gap) {
                    chase_gap = c_gap;
                    chase_lat = op.lateral;
                }
            }
            if (ahead_dist >= -5.5 && ahead_dist <= 0.5 && std::abs(pr.lateral) > 1.0) {
                has_alongside = true;
                alongside_lat = op.lateral;
            }
        }
        (void)chase_lat;

        RouteSample corner_sample = route_.at(pr.s + 35.0);
        RouteSample here_sample = route_.at(pr.s);
        double corner_k = corner_sample.curvature;
        if (std::abs(corner_k) <= 0.008) {
            RouteSample mid_sample = route_.at(pr.s + 20.0);
            if (std::abs(mid_sample.curvature) > std::abs(corner_k)) corner_k = mid_sample.curvature;
        }
        const double route_v = std::min(speed_profile(pr.s), speed_profile(pr.s + std::max(v, 0.0) * 0.5));

        // a committed pass ends once the car is behind us or has pulled 30 m away
        if (committed_pass_ && (lead_gap > 30.0 || lead_gap >= 1e8)) committed_pass_ = false;
        // 1. Slipstream Tuck: straight ahead and 16 < lead_gap <= 38 m behind a moving rival (never draft a stopped wreck!)
        if (!committed_pass_ && lead_speed >= 8.0 && std::abs(corner_sample.curvature) < 0.004 &&
            lead_gap > 16.0 && lead_gap <= 38.0) {
            tucking_slipstream = true;
            base_lat = lead_lat;
            racecraft_lat = true;
            avoid_ = 0.0;
            target = std::max(target, std::min(route_v, lead_speed + 4.0));
        }

        // 2. Slingshot Pass (or proactive stationary-wreck bypass up to 45 m ahead):
        //    requires a side with room for a whole car (2.6 m beside the lead car's centre + 1.2 m to the road edge).
        const double room_l = car_left ? 0.0 : (here_sample.width_left - lead_lat);
        const double room_r = car_right ? 0.0 : (here_sample.width_right + lead_lat);
        const double need = 2.6 + 1.2;
        const bool wreck_bypass = (lead_speed < 4.5 && lead_gap <= 45.0);
        if (!flag_dir_.no_overtake && (lead_gap <= 16.0 || wreck_bypass || committed_pass_) && std::max(room_l, room_r) >= need) {
            slingshot_passing = true;
            tucking_slipstream = false;
            double pass_dir = room_l >= room_r ? 1.0 : -1.0;
            if (committed_pass_ && (pass_dir_ > 0 ? room_l : room_r) >= need) {
                pass_dir = pass_dir_;                            // keep the side we committed to
            } else if (std::abs(corner_k) > 0.004 && (corner_k > 0.0 ? room_l : room_r) >= need) {
                pass_dir = sign(corner_k);                       // the inside of the next corner if it has room
            } else if (room_l >= need && room_r >= need && std::abs(pr.lateral - lead_lat) > 0.1) {
                pass_dir = (pr.lateral >= lead_lat) ? 1.0 : -1.0; // both open: the side we are already on
            }
            committed_pass_ = true;
            pass_dir_ = pass_dir;
            const double pass_offset = wreck_bypass ? std::min(3.1, std::max(room_l, room_r) - 1.2) : 2.6;
            base_lat = lead_lat + pass_dir * pass_offset;   // clear lateral corridor beside rival or dead wreck
            racecraft_lat = true;
            avoid_ = 0.0;
            // Only outrun the car-following limit once clear laterally, or keep rolling while steering out early for a wreck.
            const bool clear_beside = std::abs(pr.lateral - lead_lat) > 2.1;
            if (clear_beside) {
                target = std::max(target, std::min(route_v, std::max(lead_speed, v) + 4.5));
                braking_for_traffic = false;
            } else if (wreck_bypass && lead_gap > 8.0) {
                target = std::max(target, std::min(route_v, std::max(14.0, v * 0.80)));
                braking_for_traffic = false;
            } else if (lead_gap > 9.0 && !braking_for_traffic) {
                target = std::max(target, std::min(route_v, v));   // pulling out from well back: hold speed
            }
        } else if (committed_pass_) {
            committed_pass_ = false;                             // no room any more: fall in behind
        }

        // 2b. Switchback ("Over-Under / Cutback"): when a rival defends the inside approaching a corner,
        //     swing wide on entry and brake slightly earlier to rotate cleanly and cut underneath on exit.
        if (p_.enable_switchback && !wreck_bypass && lead_gap > 2.5 && lead_gap < 22.0 &&
            std::abs(corner_k) > 0.005) {
            const double inside_sign = sign(corner_k);
            const bool defender_on_inside = (lead_lat * inside_sign) > 0.55;
            const double outside_room = (inside_sign > 0.0) ? here_sample.width_right : here_sample.width_left;
            const bool outside_clear = (inside_sign > 0.0) ? !car_right : !car_left;
            if (defender_on_inside && outside_clear && outside_room > 2.6) {
                executing_switchback = true;
                slingshot_passing = false;
                tucking_slipstream = false;
                base_lat = -inside_sign * std::min(2.6, outside_room - 1.25);
                racecraft_lat = true;
                avoid_ = 0.0;
                // Brake slightly earlier to square off the corner apex for stronger exit drive
                target = std::min(target, route_v * 0.93);
            }
        }

        // 3. Defensive Inside-Line Blocking: clear ahead, attacker behind, corner approaching, and inside clear
        //    (Nemesis profiler expands defensive window earlier against serial inside divebombers!)
        const double defend_side = sign(corner_k);
        const bool inside_clear = (defend_side > 0.0 ? !car_left : !car_right);
        const double defend_chase_m = 18.0 + (nemesis_.active ? nemesis_.early_defend_bonus_m : 0.0);
        if (lead_gap > 20.0 && chase_gap < defend_chase_m && std::abs(corner_k) > 0.008 && inside_clear) {
            defending_inside = true;
            tucking_slipstream = false;
            base_lat = sign(corner_k) * 1.65;
            racecraft_lat = true;
            avoid_ = 0.0;
        }

        // Hold passing lane while clearing a car alongside (widened if Nemesis profiled aggressive door-banging)
        if (!tucking_slipstream && !slingshot_passing && !defending_inside && has_alongside) {
            const double side_buf = 2.35 + (nemesis_.active ? nemesis_.side_clearance_bonus_m : 0.0);
            base_lat = alongside_lat + (pr.lateral >= alongside_lat ? 1.0 : -1.0) * side_buf;
            racecraft_lat = true;
        }

        // 4. Human-Like Tailgating Pressure & Late-Braking Lockup
        if (chase_gap < 10.0) {
            pressure_level = clamp(pressure_level + dt * 0.28 * (0.5 + p_.mistake_susceptibility), 0.0, 1.0);
        } else {
            pressure_level = clamp(pressure_level - dt * 0.15, 0.0, 1.0);
        }
        if (pressure_level > 0.65 &&
            (target < v - 2.5 || (std::abs(corner_k) > 0.008 && speed_profile(pr.s + 35.0) < v - 2.5 && target < v - 0.5))) {
            under_pressure_lockup = true;
        }
    }
    // Off-line grip budgeting: when 2-wide/3-wide pins the car off the rubbered racing line in a corner,
    // trim speed smoothly for dirty marbles / lower grip so the car doesn't wash wide into the adjacent door.
    if (p_.racing_line && (car_left || car_right) && std::abs(here_bounds.curvature) > 0.005) {
        const double off_line_m = std::abs(pr.lateral - line_.lateral(pr.s));
        if (off_line_m > 1.5) {
            off_line_grip_scale = clamp(1.0 - 0.04 * (off_line_m - 1.5), 0.86, 1.0);
        }
    }
    const double nemesis_wet = (nemesis_.active && weather_speed_scale < 0.92) ? (1.0 + nemesis_.wet_push_bonus) : 1.0;
    const double team_pace = (team_dir_.order != TeamOrder::None) ? team_dir_.pace_scale : 1.0;
    target *= pack_speed_scale * off_line_grip_scale * strategy_pace_mult_ * nemesis_wet * flag_dir_.corner_grip_scale * team_pace;
    if (flag_dir_.speed_cap_mps < target) target = flag_dir_.speed_cap_mps;

    // Blue Flag or LetTeammatePass clean off-line yield
    if (flag_dir_.blue_flag_yielding) {
        base_lat = flag_dir_.yield_lat_target_m;
        racecraft_lat = true;
        avoid_ = 0.0;
    } else if (team_dir_.order == TeamOrder::LetTeammatePass) {
        base_lat = clamp(team_dir_.yield_lat_offset_m, -(here_bounds.width_right - 1.4), here_bounds.width_left - 1.4);
        racecraft_lat = true;
        avoid_ = 0.0;
    }

    // ---- Predictive C2 Frenet-Quintic Trajectory Lattice Planner (shared with UE 5.8 & WASM)
    double ld = clamp(3.5 + 0.4 * std::max(v, 0.0), 5.0, 30.0);   // short at low speed: less corner cutting
    RouteSample ahead = route_.at(pr.s + ld);
    if (p_.racing_line && !racecraft_lat) base_lat = line_.lateral(pr.s + ld) + wet_line_offset_m;
    else if (!racecraft_lat) base_lat += wet_line_offset_m;

    if (p_.enable_frenet_planner && !others.empty()) {
        FrenetPlanInput fin{};
        const double phys_d_dot = clamp(dot(s.velocity, route_.left(pr.s)), -6.0, 6.0);
        fin.d0 = pr.lateral;
        fin.d_dot0 = phys_d_dot;
        fin.d_ddot0 = 0.0;
        fin.ego_v = std::max(v, 0.0);
        const double corner_margin = 1.5 + 1.1 * clamp(std::abs(here_bounds.curvature) * 60.0, 0.0, 1.0);
        const double safe_min = -(std::min(here_bounds.width_right, ahead.width_right) - corner_margin);
        const double safe_max = std::min(here_bounds.width_left, ahead.width_left) - corner_margin;
        fin.desired_lat = clamp(base_lat + avoid_, safe_min, safe_max);
        fin.min_lat = safe_min;
        fin.max_lat = safe_max;
        fin.prev_side = frenet_side_;
        fin.boldness = p_.aggression;
        fin.wet_grip = weather_speed_scale;

        for (const OtherCar& o : others) {
            if (fin.obstacle_count >= kFrenetMaxObstacles) break;
            if (length(o.position - s.position) > 85.0) continue;
            const Route::Projection op = route_.project(o.position, hint_);
            const double ds = route_.delta(pr.s, op.s);
            if (ds < -8.0 || ds > 75.0) continue;
            const RouteSample at_o = route_.at(op.s);
            if (std::abs(op.lateral) > std::max(at_o.width_left, at_o.width_right) + 2.0) continue;
            FrenetObstacle& ob = fin.obstacles[fin.obstacle_count++];
            ob.ds = ds;
            ob.lat = op.lateral;
            ob.v = dot(o.velocity, route_.tangent(op.s));
            ob.clear_lat = 0.5 * (1.9 + o.width) + 0.50;
            ob.clear_s = 0.5 * (4.5 + o.length) + 1.2;
            ob.is_block = (std::abs(ob.v) < 2.0);
        }

        if (fin.obstacle_count > 0) {
            const FrenetPlanResult fres = FrenetPlanner::plan(fin, dt);
            frenet_d_dot_ = phys_d_dot;
            frenet_d_ddot_ = fres.next_ddot;
            frenet_side_ = fres.chosen_side;
            frenet_evasion_active = fres.evasion_active;
            if (fres.evasion_active && !fres.all_blocked) {
                const double max_lat_jump = 0.9 + 1.1 * weather_speed_scale;
                const double bounded_step = pr.lateral + clamp(fres.target_lat - pr.lateral, -max_lat_jump, max_lat_jump);
                base_lat = clamp(bounded_step, safe_min, safe_max);
                avoid_ = 0.0;
                racecraft_lat = true;
                // Reserve friction-circle grip for mid-corner evasive lane changes (especially in wet weather)
                if (std::abs(here_bounds.curvature) > 0.005) {
                    target = std::min(target, speed_profile(pr.s) * weather_speed_scale * 0.84);
                }
            }
            if (fres.all_blocked && fres.blocked_speed_cap < target) {
                target = std::min(target, fres.blocked_speed_cap);
            } else if (!fres.all_blocked && fres.evasion_active && fres.min_clearance_m > 0.35 &&
                       p.gap > 7.0 && p.v_other < 4.5) {
                const double wet_safe_cap = speed_profile(pr.s) * weather_speed_scale * 0.85;
                target = std::max(target, std::min(wet_safe_cap, std::max(12.0, v * 0.82)));
                braking_for_traffic = false;
            }
        }
    }
    target_speed = target;
    // Leave a car's width to anyone alongside (overlapping along the road): never steer into them. Applies to every
    // AI, racing or not: the car being passed holds its side of the road inside the open 360-degree corridor.
    const double base_lat_before_neighbours = base_lat;
    if (car_left || car_right) {
        const double lo = std::min(safe_right_bound, safe_left_bound);
        const double hi = std::max(safe_right_bound, safe_left_bound);
        if (safe_right_bound <= safe_left_bound) {
            base_lat = clamp(base_lat + avoid_, lo, hi) - avoid_;
        } else {
            // Squeezed 3-wide: split the exact midpoint between left and right neighbours
            base_lat = 0.5 * (safe_left_bound + safe_right_bound) - avoid_;
        }
    }
    // the racing line itself is what is being followed (nobody moved it): the feed-forward law below may drive it
    const bool line_free = p_.racing_line && !racecraft_lat && avoid_ == 0.0 && std::abs(wet_line_offset_m) < 0.15
                        && std::abs(base_lat - base_lat_before_neighbours) < 1e-9;
    double lat = clamp(base_lat + avoid_, -(ahead.width_right - 1.2), ahead.width_left - 1.2);
    active_lateral_target = lat;
    Vec3 tp = ahead.p + route_.left(pr.s + ld) * lat;
    Vec3 local = s.orientation.inv_rotate(tp - s.position);
    double eta = std::atan2(local.y, local.x);
    double delta = std::atan(2.0 * cfg_.wheelbase * std::sin(eta) / ld);
    double lock = cfg_.front.max_steer_deg * kPi / 180.0;
    // a slide (sideslip beyond 3 deg, full at 8 deg): steer into it and come off the pedals, as a driver does
    const double beta = last.sideslip;
    const double slide = p_.racing_line ? std::min(1.0, std::max(0.0, (std::abs(beta) - 0.05) / 0.10)) : 0.0;
    double e_line = 0.0;
    if (line_free) {
        // Stanley-style: the line's own curvature as feed-forward, heading and cross-track error as feedback. Pure pursuit lags and
        // cuts corners at 200+ km/h; on the five real circuits this is what keeps the car on the line.
        const double vf = std::max(v, 0.0);
        auto line_pt = [&](double sq) { return route_.at(sq).p + route_.left(sq) * line_.lateral(sq); };
        const Vec3 t_ahead = line_pt(pr.s + 3.0) - line_pt(pr.s - 3.0);
        const double psi_path = std::atan2(t_ahead.y, t_ahead.x);
        double psi_e = std::atan2(fwd.y, fwd.x) - psi_path;
        while (psi_e > kPi) psi_e -= 2 * kPi;
        while (psi_e < -kPi) psi_e += 2 * kPi;
        e_line = pr.lateral - line_.lateral(pr.s);
        delta = std::atan(cfg_.wheelbase * line_.curvature(pr.s + 0.15 * vf)) - (1.0 - slide) * psi_e
              - std::atan(1.5 * e_line / (vf + 5.0)) + 1.2 * beta * slide;
    } else {
        // Keep full pure-pursuit lateral authority during overtakes/evasions; only blend curvature feed-forward
        // during wet Frenet evasions in corners, and always apply active countersteer in a slide.
        if (frenet_evasion_active && weather_speed_scale < 0.92 && std::abs(here_bounds.curvature) > 0.005) {
            const double ff_curv = std::atan(cfg_.wheelbase * route_.at(pr.s + 0.12 * std::max(v, 0.0)).curvature);
            delta = 0.72 * delta + 0.28 * ff_curv;
        }
        if (slide > 0.0) {
            delta = delta * (1.0 - 0.65 * slide) + 1.2 * beta * slide;
        }
    }
    out.raw.steer = clamp(delta / lock, -1.0, 1.0);

    // ---- pedals: desired acceleration proportional to the speed error
    double a_des = clamp(1.5 * (target - v), -10.0, 8.0);
    if (under_pressure_lockup || (braking_for_traffic && target <= 0.0)) {
        out.raw.brake = 1.0;
        out.raw.throttle = 0.0;
    } else if (a_des >= 0) {
        out.raw.throttle = clamp(a_des / 4.0 + (v > 5 ? 0.1 : 0.3), 0.0, 1.0);
    } else {
        out.raw.brake = clamp(-a_des / 9.0, 0.0, 1.0);
    }
    out.raw.throttle *= (1.0 - slide) * flag_dir_.throttle_scale;
    // Fuel-saving lift-and-coast before upcoming braking zones when strategy calls for FuelSaveLiftAndCoast
    if (lift_and_coast_01_ > 0.01 && out.raw.throttle > 0.25 && v > 20.0) {
        const double v_far = speed_profile(pr.s + v * (1.2 + 2.5 * lift_and_coast_01_));
        if (v_far < v - 3.5) {
            out.raw.throttle *= clamp(1.0 - 2.2 * lift_and_coast_01_, 0.35, 1.0);
        }
    }
    if (p_.racing_line) {
        // grip estimate: a slide or a car 2.5 m off its line costs 5 % of the corner speeds (at most once a second, floor 70 %);
        // it comes back at 0.4 % per second while the car behaves. Only judged while nobody moved the line on purpose.
        grip_cd_ -= dt;
        const bool trouble = std::abs(beta) > 0.12 || (line_free && std::abs(e_line) > 2.5);
        if (trouble && grip_cd_ <= 0.0) { grip_scale = std::max(0.70, grip_scale - 0.05); grip_cd_ = 1.0; }
        else if (!trouble) grip_scale = std::min(1.0, grip_scale + 0.004 * dt);
    }

    // ---- recovery: stuck against a wall / wreck / traffic pileup -> reverse cleanly toward road center
    if (recovering) {
        reverse_t_ -= dt;
        out.raw.throttle = 0.58;
        out.raw.brake = 0;
        // Turn tail toward the edge so nose swings back toward open road center (avoids wall pinballing)
        out.raw.steer = std::abs(pr.lateral) > 0.6 ? clamp(sign(pr.lateral) * 0.78, -1.0, 1.0) : -out.raw.steer;
        if (reverse_t_ <= 0) {
            recovering = false;
            // Bias bypass lane toward the open side of the track on resume
            avoid_ = clamp((pr.lateral >= 0.0 ? -2.4 : 2.4), -3.5, 3.5);
            out.gear_request = 2;
        }
        return out;
    }
    // Count stalled time BOTH when pinned against walls AND when deadlocked nose-to-tail behind a wreck
    const bool pinned_wall = (std::abs(v) < 0.7 && out.raw.throttle > 0.3 && !braking_for_traffic);
    const bool deadlocked_behind_wreck = (std::abs(v) < 0.6 && braking_for_traffic && p.gap < 10.0 && p.v_other < 1.0);
    if (pinned_wall || deadlocked_behind_wreck) stuck_t_ += dt;
    else stuck_t_ = 0;
    if (stuck_t_ > (deadlocked_behind_wreck ? 2.2 : 1.8)) {
        recovering = true;
        reverse_t_ = deadlocked_behind_wreck ? 1.15 : 1.5;
        stuck_t_ = 0;
        out.gear_request = 0;
    }
    return out;
}

}  // namespace rs
