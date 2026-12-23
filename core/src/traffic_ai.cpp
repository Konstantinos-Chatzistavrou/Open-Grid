// Apache-2.0 — OpenGrid C++20 Reactive Civilian Traffic AI (IDM + MOBIL) & Barrier-Safe Spectator Crowds.
#include "rs/traffic_ai.hpp"

#include <algorithm>
#include <cmath>

namespace rs {
namespace {

inline double traffic_rand01(std::uint32_t& state) noexcept {
    state = state * 1664525u + 1013904223u;
    return static_cast<double>((state >> 8) & 0x00FFFFFFu) / static_cast<double>(0x01000000u);
}

inline void class_dimensions(TrafficVehicleClass cls, double& len, double& wid, double& speed_mult) noexcept {
    switch (cls) {
        case TrafficVehicleClass::Compact:     len = 4.0; wid = 1.78; speed_mult = 0.96; break;
        case TrafficVehicleClass::Sedan:       len = 4.6; wid = 1.85; speed_mult = 1.00; break;
        case TrafficVehicleClass::SportsCoupe: len = 4.4; wid = 1.90; speed_mult = 1.18; break;
        case TrafficVehicleClass::Suv:         len = 4.9; wid = 1.98; speed_mult = 0.94; break;
        case TrafficVehicleClass::Taxi:        len = 4.7; wid = 1.86; speed_mult = 1.06; break;
        case TrafficVehicleClass::DeliveryVan: len = 5.6; wid = 2.08; speed_mult = 0.86; break;
        case TrafficVehicleClass::CityBus:     len = 10.5; wid = 2.48; speed_mult = 0.78; break;
    }
}

}  // namespace

CityTrafficEngine::CityTrafficEngine(Route route, TrafficConfig cfg) {
    configure(std::move(route), cfg);
}

void CityTrafficEngine::configure(Route route, TrafficConfig cfg) {
    route_ = std::move(route);
    cfg_ = cfg;
    cfg_.vehicle_count = std::clamp(cfg_.vehicle_count, 0, 128);
    cfg_.lanes_per_direction = std::clamp(cfg_.lanes_per_direction, 1, 4);
    cfg_.lane_width_m = std::clamp(cfg_.lane_width_m, 2.7, 4.5);
    reset();
}

double CityTrafficEngine::lane_center_lateral(int lane_index, int direction, const RouteSample& sample) const {
    const int clamped_lane = std::clamp(lane_index, 0, cfg_.lanes_per_direction - 1);
    const double hand_sign = cfg_.left_hand_drive ? 1.0 : -1.0;
    double lat = 0.0;
    if (cfg_.bidirectional) {
        // Right-hand drive: +1 dir sits on right (-Y), -1 oncoming sits on left (+Y).
        const double side = (direction > 0 ? hand_sign : -hand_sign);
        lat = side * (0.5 + static_cast<double>(clamped_lane)) * cfg_.lane_width_m;
    } else {
        const double center_idx = 0.5 * static_cast<double>(cfg_.lanes_per_direction - 1);
        lat = (center_idx - static_cast<double>(clamped_lane)) * cfg_.lane_width_m;
    }
    const double max_l = std::max(0.6, sample.width_left - 1.25);
    const double max_r = std::max(0.6, sample.width_right - 1.25);
    return clamp(lat, -max_r, max_l);
}

void CityTrafficEngine::update_pose(TrafficCarState& c) const {
    if (route_.samples().empty()) return;
    const RouteSample rs = route_.at(c.s);
    const Vec3 tan = route_.tangent(c.s);
    const Vec3 lft = route_.left(c.s);
    c.position = rs.p + lft * c.lateral_m;
    c.position.z += 0.55;
    const double dir_sign = c.direction >= 0 ? 1.0 : -1.0;
    const double base_heading = std::atan2(tan.y * dir_sign, tan.x * dir_sign);
    const double lat_err = clamp(c.target_lateral_m - c.lateral_m, -3.5, 3.5);
    const double lane_yaw = std::abs(lat_err) > 0.05 ? clamp(lat_err * 0.07 * dir_sign, -0.22, 0.22) : 0.0;
    c.heading_rad = base_heading + lane_yaw;
    c.velocity = {
        std::cos(c.heading_rad) * c.speed_mps,
        std::sin(c.heading_rad) * c.speed_mps,
        0.0
    };
}

void CityTrafficEngine::reset() {
    cars_.clear();
    intersection_s_.clear();
    sim_time_s_ = 0.0;

    const double len = route_.length();
    if (route_.samples().empty() || len < 20.0) return;

    if (cfg_.enable_traffic_lights && len >= 240.0) {
        const double spacing = std::max(220.0, len / std::min(8.0, std::floor(len / 240.0)));
        for (double s = spacing * 0.5; s < len - 60.0; s += spacing) {
            intersection_s_.push_back(s);
        }
    }

    std::uint32_t rng = cfg_.seed == 0u ? 42u : cfg_.seed;
    const int n = cfg_.vehicle_count;
    cars_.reserve(static_cast<std::size_t>(n));

    for (int i = 0; i < n; ++i) {
        TrafficCarState c;
        c.id = i;
        const double r_cls = traffic_rand01(rng);
        if (r_cls < 0.20) c.vehicle_class = TrafficVehicleClass::Compact;
        else if (r_cls < 0.48) c.vehicle_class = TrafficVehicleClass::Sedan;
        else if (r_cls < 0.62) c.vehicle_class = TrafficVehicleClass::SportsCoupe;
        else if (r_cls < 0.78) c.vehicle_class = TrafficVehicleClass::Suv;
        else if (r_cls < 0.89) c.vehicle_class = TrafficVehicleClass::Taxi;
        else if (r_cls < 0.96) c.vehicle_class = TrafficVehicleClass::DeliveryVan;
        else c.vehicle_class = TrafficVehicleClass::CityBus;

        double mult = 1.0;
        class_dimensions(c.vehicle_class, c.length_m, c.width_m, mult);

        c.direction = (cfg_.bidirectional && (i % 2 == 1)) ? -1 : 1;
        c.lane_index = (i / (cfg_.bidirectional ? 2 : 1)) % cfg_.lanes_per_direction;
        const double slot_s = (static_cast<double>(i) + 0.35 + 0.3 * traffic_rand01(rng)) * (len / std::max(1, n));
        c.s = route_.wrap(slot_s);
        const RouteSample sample = route_.at(c.s);
        c.lateral_m = lane_center_lateral(c.lane_index, c.direction, sample);
        c.target_lateral_m = c.lateral_m;
        const double jitter = 0.90 + 0.20 * traffic_rand01(rng);
        c.desired_speed_mps = std::clamp(cfg_.speed_limit_mps * mult * jitter, 8.0, 42.0);
        c.speed_mps = c.desired_speed_mps * 0.85;
        update_pose(c);
        cars_.push_back(c);
    }
}

bool CityTrafficEngine::is_signal_red(double route_s, double time_s) const {
    if (!cfg_.enable_traffic_lights || intersection_s_.empty()) return false;
    const double cycle = std::max(12.0, cfg_.traffic_light_cycle_s);
    for (std::size_t idx = 0; idx < intersection_s_.size(); ++idx) {
        const double ds = route_.delta(route_s, intersection_s_[idx]);
        if (ds >= 2.0 && ds <= 24.0) {
            const double phase = std::fmod(time_s + static_cast<double>(idx) * 11.0, cycle);
            return phase >= cycle * 0.58;   // 42% red duty cycle
        }
    }
    return false;
}

void CityTrafficEngine::step(double dt, const TrafficWorldStimulus& stim) {
    if (cars_.empty() || route_.samples().empty() || dt <= 0.0) return;
    dt = std::min(dt, 0.05);
    sim_time_s_ = stim.time_s > 0.0 ? stim.time_s : (sim_time_s_ + dt);

    Route::Projection player_proj{};
    double player_route_v = 0.0;
    if (stim.player_active) {
        player_proj = route_.project(stim.player_pos);
        player_route_v = dot(stim.player_vel, route_.tangent(player_proj.s));
    }

    const std::size_t n = cars_.size();
    for (std::size_t i = 0; i < n; ++i) {
        TrafficCarState& c = cars_[i];
        c.lane_change_cooldown_s = std::max(0.0, c.lane_change_cooldown_s - dt);
        c.reaction_timer_s = std::max(0.0, c.reaction_timer_s - dt);
        c.highbeam_flash = false;
        c.horn_active = false;
        c.hazard_lights = false;
        c.reaction = TrafficReaction::Cruising;

        const RouteSample sample = route_.at(c.s);
        // Curvature-aware corner speed limit
        const double curve_v = std::sqrt(4.8 / std::max(std::abs(sample.curvature), 1e-4));
        double v_des = std::min(c.desired_speed_mps, curve_v);

        // 1. Find nearest lead vehicle in the same direction & lane (IDM car-following)
        double best_gap = 1e9;
        double lead_v = v_des;
        for (std::size_t j = 0; j < n; ++j) {
            if (i == j || cars_[j].direction != c.direction) continue;
            if (std::abs(cars_[j].lateral_m - c.lateral_m) > 0.55 * (c.width_m + cars_[j].width_m)) continue;
            const double ds_signed = route_.delta(c.s, cars_[j].s) * static_cast<double>(c.direction);
            if (ds_signed <= 0.5 || ds_signed > 95.0) continue;
            const double gap = ds_signed - 0.5 * (c.length_m + cars_[j].length_m);
            if (gap < best_gap) {
                best_gap = gap;
                lead_v = cars_[j].speed_mps;
            }
        }

        // 2. Include player car in forward corridor AND check high-speed close-pass reactions
        bool player_threat_behind = false;
        bool player_cut_in_front = false;
        if (stim.player_active) {
            const double ds_p = route_.delta(c.s, player_proj.s) * static_cast<double>(c.direction);
            const double dlat_p = player_proj.lateral - c.lateral_m;
            const double p_dir_v = player_route_v * static_cast<double>(c.direction);

            if (ds_p > 0.5 && ds_p < 75.0 && std::abs(dlat_p) < 0.55 * (c.width_m + 1.95)) {
                const double p_gap = ds_p - 0.5 * (c.length_m + 4.5);
                if (p_gap < best_gap) {
                    best_gap = p_gap;
                    lead_v = std::max(0.0, p_dir_v);
                }
                if (p_gap < 11.0 && (c.speed_mps - p_dir_v > 6.0 || std::abs(p_dir_v) > c.speed_mps + 12.0)) {
                    player_cut_in_front = true;
                }
            }

            // Player flying up behind in same lane or splitting right beside this NPC
            if (ds_p < -1.0 && ds_p > -46.0 && p_dir_v > c.speed_mps + 10.0 && std::abs(dlat_p) < 2.3) {
                player_threat_behind = true;
            }
            if (std::abs(ds_p) <= 9.0 && std::abs(dlat_p) < 2.65 && std::abs(p_dir_v - c.speed_mps) > 14.0) {
                c.horn_active = true;
                c.highbeam_flash = true;
                c.reaction_timer_s = std::max(c.reaction_timer_s, 0.9);
            }
        }

        // 2b. Perceive non-player dynamic obstacles (AI racers, police cruisers, crashed wrecks) in forward corridor
        //     + early upstream lane evacuation up to 105 m before a stopped wreck!
        bool wreck_blocking_lane = false;
        for (const OtherCar& obs : stim.dynamic_obstacles) {
            const Route::Projection op = route_.project(obs.position);
            const double ds_o = route_.delta(c.s, op.s) * static_cast<double>(c.direction);
            if (ds_o <= 0.5 || ds_o > 110.0) continue;
            const double dlat_o = op.lateral - c.lateral_m;
            if (std::abs(dlat_o) < 0.55 * (c.width_m + std::max(1.8, obs.width))) {
                const double o_gap = ds_o - 0.5 * (c.length_m + std::max(4.0, obs.length));
                const double o_dir_v = dot(obs.velocity, route_.tangent(op.s)) * static_cast<double>(c.direction);
                if (ds_o <= 80.0 && o_gap < best_gap) {
                    best_gap = o_gap;
                    lead_v = std::max(0.0, o_dir_v);
                }
                if (o_gap < 105.0 && o_dir_v < 3.0) {
                    wreck_blocking_lane = true;
                }
            }
        }

        // 3. Police siren shoulder yield
        bool police_yield = false;
        if (stim.police_siren_active) {
            const double dist_cop = length(stim.police_pos - c.position);
            if (dist_cop < 75.0) {
                police_yield = true;
                c.reaction = TrafficReaction::YieldingToPolice;
                v_des = std::min(v_des, 6.5);
                c.lane_index = cfg_.lanes_per_direction - 1;
                c.target_lateral_m = lane_center_lateral(c.lane_index, c.direction, sample);
                c.hazard_lights = true;
            }
        }

        // 4. MOBIL-style safe lane change (vehicle-class aware: heavy buses/vans stay in outer lane unless avoiding a wreck)
        const bool heavy_class = (c.vehicle_class == TrafficVehicleClass::CityBus ||
                                  c.vehicle_class == TrafficVehicleClass::DeliveryVan);
        const bool agile_class = (c.vehicle_class == TrafficVehicleClass::SportsCoupe ||
                                  c.vehicle_class == TrafficVehicleClass::Taxi);
        if (!police_yield && cfg_.lanes_per_direction > 1 && c.lane_change_cooldown_s <= 0.0) {
            const bool blocked_by_slow = (!heavy_class && best_gap < 28.0 && lead_v < v_des - 2.2) || wreck_blocking_lane;
            const bool heavy_return_outer = heavy_class && !wreck_blocking_lane && c.lane_index != (cfg_.lanes_per_direction - 1);
            if (blocked_by_slow || player_threat_behind || heavy_return_outer) {
                const int pref_lane = (player_threat_behind || heavy_return_outer)
                    ? (cfg_.lanes_per_direction - 1)
                    : (c.lane_index > 0 ? c.lane_index - 1 : c.lane_index + 1);
                if (pref_lane != c.lane_index) {
                    const double cand_lat = lane_center_lateral(pref_lane, c.direction, sample);
                    bool safe = true;
                    for (std::size_t j = 0; j < n; ++j) {
                        if (i == j || cars_[j].direction != c.direction) continue;
                        if (std::abs(cars_[j].lateral_m - cand_lat) > 0.65 * (c.width_m + cars_[j].width_m)) continue;
                        const double ds = route_.delta(c.s, cars_[j].s) * static_cast<double>(c.direction);
                        const double half_l = 0.5 * (c.length_m + cars_[j].length_m);
                        if (ds > -(14.0 + half_l) && ds < (18.0 + half_l)) { safe = false; break; }
                    }
                    if (safe && stim.player_active) {
                        const double ds_p = route_.delta(c.s, player_proj.s) * static_cast<double>(c.direction);
                        if (std::abs(player_proj.lateral - cand_lat) < 2.4 && ds_p > -24.0 && ds_p < 18.0) {
                            safe = false;
                        }
                    }
                    if (safe) {
                        for (const OtherCar& obs : stim.dynamic_obstacles) {
                            const Route::Projection op = route_.project(obs.position);
                            const double ds_o = route_.delta(c.s, op.s) * static_cast<double>(c.direction);
                            if (std::abs(op.lateral - cand_lat) < 2.3 && ds_o > -14.0 && ds_o < 20.0) {
                                safe = false;
                                break;
                            }
                        }
                    }
                    if (safe) {
                        c.lane_index = pref_lane;
                        c.target_lateral_m = cand_lat;
                        c.lane_change_cooldown_s = wreck_blocking_lane ? 1.8 : (agile_class ? 2.2 : 3.4);
                        c.reaction = player_threat_behind ? TrafficReaction::YieldingToPlayer : TrafficReaction::ChangingLane;
                    }
                }
            }
        }

        // 5. Intersection red-light stop + high-speed racer/cop TTC yield (prevents pulling out into a 250 km/h pack)
        const bool red_stop = (c.direction > 0) && is_signal_red(c.s, sim_time_s_);
        bool ttc_yield = false;
        if (!red_stop && !intersection_s_.empty()) {
            for (double is : intersection_s_) {
                const double dist_int = route_.delta(c.s, is) * static_cast<double>(c.direction);
                if (dist_int <= 0.5 || dist_int > 18.0) continue;
                const Vec3 int_pos = route_.at(is).p;
                auto check_fast_approach = [&](const Vec3& pos, const Vec3& vel) {
                    const double spd = length(vel);
                    if (spd < 16.0) return false;
                    const Vec3 to_int = int_pos - pos;
                    const double dist = length(to_int);
                    if (dist < 1.0 || dist > 95.0) return false;
                    const double approach_v = dot(vel, to_int) / dist;
                    return approach_v > 14.0 && (dist / approach_v) < 2.8;
                };
                if (stim.player_active && check_fast_approach(stim.player_pos, stim.player_vel)) {
                    ttc_yield = true;
                }
                if (!ttc_yield) {
                    for (const OtherCar& obs : stim.dynamic_obstacles) {
                        if (check_fast_approach(obs.position, obs.velocity)) {
                            ttc_yield = true;
                            break;
                        }
                    }
                }
                if (ttc_yield) break;
            }
        }
        if (red_stop) {
            v_des = 0.0;
            c.reaction = TrafficReaction::StoppedAtRedLight;
        } else if (ttc_yield) {
            v_des = 0.0;
            c.reaction = TrafficReaction::YieldingIntersectionTTC;
        }

        // 6. Vehicle-Class Calibrated Intelligent Driver Model (IDM) longitudinal acceleration
        const double a_max = heavy_class ? 1.85 : (agile_class ? 2.85 : 2.4);
        const double b_comf = heavy_class ? 2.85 : (agile_class ? 3.5 : 3.2);
        const double s0 = heavy_class ? 4.2 : 3.2;
        const double T_headway = heavy_class ? 1.65 : 1.15;
        const double free_term = v_des > 0.2 ? std::pow(c.speed_mps / v_des, 4.0) : 1.0;
        double idm_accel = v_des > 0.2 ? a_max * (1.0 - free_term) : -4.8;

        if (best_gap < 90.0) {
            const double dv = c.speed_mps - lead_v;
            const double s_star = s0 + std::max(0.0, c.speed_mps * T_headway +
                (c.speed_mps * dv) / (2.0 * std::sqrt(a_max * b_comf)));
            const double safe_gap = std::max(best_gap, 0.35);
            const double interact = (s_star / safe_gap) * (s_star / safe_gap);
            idm_accel = a_max * (1.0 - free_term - interact);
        }

        if (player_cut_in_front || best_gap < 2.5) {
            idm_accel = std::min(idm_accel, -7.8);
            c.reaction = TrafficReaction::PanicBraking;
            c.horn_active = true;
            c.highbeam_flash = true;
            c.reaction_timer_s = std::max(c.reaction_timer_s, 1.1);
        } else if (c.reaction_timer_s > 0.0) {
            c.highbeam_flash = true;
        }

        c.accel_mps2 = clamp(idm_accel, -8.5, 3.2);
        c.speed_mps = std::max(0.0, c.speed_mps + c.accel_mps2 * dt);
        // Physical bumper non-overlap guard so dense queues or sudden merges never interpenetrate
        if (best_gap < 1.8) {
            c.speed_mps = std::min(c.speed_mps, std::max(0.0, lead_v));
            if (best_gap < 0.85) c.speed_mps = 0.0;
        }
        c.brake_lights = (c.accel_mps2 < -1.1) || (c.speed_mps < 0.3 && (red_stop || ttc_yield));

        // Deadlock recovery: if stuck (not at a red light or TTC yield) for > 4 s behind a jam, safely switch lane & hazards on
        if (!red_stop && !ttc_yield && c.speed_mps < 0.45) {
            c.stalled_s += dt;
            if (c.stalled_s > 4.0) {
                c.hazard_lights = true;
                if (cfg_.lanes_per_direction > 1) {
                    const int alt_lane = (c.lane_index + 1) % cfg_.lanes_per_direction;
                    const double alt_lat = lane_center_lateral(alt_lane, c.direction, sample);
                    bool alt_clear = true;
                    for (std::size_t j = 0; j < n; ++j) {
                        if (i == j || cars_[j].direction != c.direction) continue;
                        if (std::abs(cars_[j].lateral_m - alt_lat) > 0.65 * (c.width_m + cars_[j].width_m)) continue;
                        const double ds = route_.delta(c.s, cars_[j].s) * static_cast<double>(c.direction);
                        const double half_l = 0.5 * (c.length_m + cars_[j].length_m);
                        if (ds > -(8.0 + half_l) && ds < (10.0 + half_l)) { alt_clear = false; break; }
                    }
                    if (alt_clear) c.lane_index = alt_lane;
                }
            }
        } else {
            c.stalled_s = 0.0;
        }

        // Smooth lateral lane tracking + turn signals
        const double lat_goal = lane_center_lateral(c.lane_index, c.direction, sample);
        c.target_lateral_m = lat_goal;
        const double lat_diff = c.target_lateral_m - c.lateral_m;
        const double max_lat_step = (c.reaction == TrafficReaction::YieldingToPlayer ? 2.6 : 1.7) * dt;
        c.lateral_m += clamp(lat_diff, -max_lat_step, max_lat_step);
        const double dir_sign = c.direction >= 0 ? 1.0 : -1.0;
        c.blinker_left = (lat_diff * dir_sign) > 0.25;
        c.blinker_right = (lat_diff * dir_sign) < -0.25;
        if (std::abs(lat_diff) > 0.25 && c.reaction == TrafficReaction::Cruising) {
            c.reaction = TrafficReaction::ChangingLane;
        }

        c.s = route_.wrap(c.s + c.speed_mps * dir_sign * dt);
        update_pose(c);
    }
}

std::vector<OtherCar> CityTrafficEngine::as_other_cars() const {
    std::vector<OtherCar> out;
    out.reserve(cars_.size());
    for (const auto& c : cars_) {
        out.push_back({c.position, c.velocity, c.length_m, c.width_m});
    }
    return out;
}

int CityTrafficEngine::active_reactions_count() const {
    int count = 0;
    for (const auto& c : cars_) {
        if (c.reaction != TrafficReaction::Cruising) ++count;
    }
    return count;
}

int CityTrafficEngine::active_horns_count() const {
    int count = 0;
    for (const auto& c : cars_) {
        if (c.horn_active) ++count;
    }
    return count;
}

int CityTrafficEngine::active_lane_changes_count() const {
    int count = 0;
    for (const auto& c : cars_) {
        if (c.blinker_left || c.blinker_right) ++count;
    }
    return count;
}

// ============================================================================
// SpectatorCrowdEngine
// ============================================================================

void SpectatorCrowdEngine::clear() {
    specs_.clear();
    states_.clear();
}

void SpectatorCrowdEngine::add_zone(CrowdZoneSpec spec) {
    spec.guardrail_clearance_m = std::max(3.5, spec.guardrail_clearance_m);
    CrowdZoneState st;
    st.id = spec.id;
    st.kind = spec.kind;
    st.center = spec.center;
    st.headcount = std::max(0, spec.headcount);
    specs_.push_back(std::move(spec));
    states_.push_back(std::move(st));
}

void SpectatorCrowdEngine::step(double dt, const std::vector<CrowdCarStimulus>& cars) {
    if (dt <= 0.0) return;
    dt = std::min(dt, 0.1);
    for (std::size_t i = 0; i < specs_.size(); ++i) {
        const auto& sp = specs_[i];
        auto& st = states_[i];
        double target_excite = 0.14;
        bool flag = false;

        for (const auto& car : cars) {
            const double d = length(car.position - sp.center);
            if (d > sp.radius_m) continue;
            const double prox = clamp(1.0 - d / std::max(1.0, sp.radius_m), 0.0, 1.0);
            const double rpm_norm = clamp(car.rpm / std::max(3000.0, car.max_rpm), 0.0, 1.0);
            const double speed_norm = clamp(car.speed_mps / 65.0, 0.0, 1.0);
            const double drift_norm = clamp((std::abs(car.sideslip_deg) - 6.0) / 28.0, 0.0, 1.0);

            double boost = 0.25 * speed_norm + 0.35 * rpm_norm + 0.55 * drift_norm;
            if (car.close_overtake) boost += 0.45;
            if (car.lap_finish) {
                boost += 0.65;
                flag = true;
            }
            if (sp.kind == CrowdZoneKind::DriftSpectatorZone) boost += 0.30 * drift_norm;
            if (sp.kind == CrowdZoneKind::CarMeetParking) boost += 0.35 * rpm_norm;
            target_excite = std::max(target_excite, clamp(0.14 + prox * boost, 0.14, 1.0));
        }

        const double rate = target_excite > st.excitement_01 ? 3.5 : 0.75;
        st.excitement_01 = clamp(st.excitement_01 + (target_excite - st.excitement_01) * std::min(1.0, rate * dt), 0.0, 1.0);
        st.cheer_gain_01 = clamp((st.excitement_01 - 0.18) / 0.82, 0.0, 1.0);
        st.camera_flash_rate_hz = 0.15 + st.excitement_01 * st.excitement_01 * 7.5;
        st.wave_intensity_01 = clamp(0.12 + 0.88 * st.excitement_01, 0.0, 1.0);
        st.flag_wave_active = flag || (st.kind == CrowdZoneKind::StartFinishGrandstand && st.excitement_01 > 0.78);
    }
}

const CrowdZoneState* SpectatorCrowdEngine::find_state(const std::string& id) const {
    for (const auto& s : states_) {
        if (s.id == id) return &s;
    }
    return nullptr;
}

}  // namespace rs
