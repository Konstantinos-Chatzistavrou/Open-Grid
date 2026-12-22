// Apache-2.0 — OpenGrid Deterministic Multi-Car Replay, .ogreplay Ghost & Photo Mode Engine.
#include "rs/replay.hpp"

#include <algorithm>
#include <cmath>
#include <fstream>
#include <sstream>
#include <stdexcept>
#include "nlohmann/json.hpp"

namespace rs {
namespace {

constexpr double kReplayDegToRad = rs::kPi / 180.0;

inline double lerp_val(double a, double b, double t) noexcept {
    return a + (b - a) * t;
}

inline Vec3 lerp_vec3(const Vec3& a, const Vec3& b, double t) noexcept {
    return {lerp_val(a.x, b.x, t), lerp_val(a.y, b.y, t), lerp_val(a.z, b.z, t)};
}

inline Quat slerp_quat(const Quat& qa, const Quat& qb_in, double t) noexcept {
    Quat qb = qb_in;
    double dot = qa.w * qb.w + qa.x * qb.x + qa.y * qb.y + qa.z * qb.z;
    if (dot < 0.0) {
        dot = -dot;
        qb = {-qb.w, -qb.x, -qb.y, -qb.z};
    }
    if (dot > 0.9995) {
        Quat out{
            lerp_val(qa.w, qb.w, t),
            lerp_val(qa.x, qb.x, t),
            lerp_val(qa.y, qb.y, t),
            lerp_val(qa.z, qb.z, t),
        };
        return out.normalized();
    }
    const double theta0 = std::acos(std::clamp(dot, -1.0, 1.0));
    const double sin_theta0 = std::sin(theta0);
    const double theta = theta0 * t;
    const double s0 = std::sin(theta0 - theta) / sin_theta0;
    const double s1 = std::sin(theta) / sin_theta0;
    Quat out{
        qa.w * s0 + qb.w * s1,
        qa.x * s0 + qb.x * s1,
        qa.y * s0 + qb.y * s1,
        qa.z * s0 + qb.z * s1,
    };
    return out.normalized();
}

}  // namespace

void ReplaySession::reset(std::string track_id, std::string weather, double sample_rate_hz) {
    header_ = ReplayHeader{};
    header_.track_id = std::move(track_id);
    header_.weather_preset = std::move(weather);
    header_.sample_rate_hz = std::clamp(sample_rate_hz, 5.0, 240.0);
    tracks_.clear();
    start_time_s_ = 0.0;
    end_time_s_ = 0.0;
    has_frames_ = false;
}

int ReplaySession::register_car(const std::string& car_id, const std::string& driver_name) {
    const int idx = static_cast<int>(tracks_.size());
    ReplayCarMetadata meta;
    meta.car_index = idx;
    meta.car_id = car_id.empty() ? "vela_gt" : car_id;
    meta.driver_name = driver_name.empty() ? ("Driver " + std::to_string(idx + 1)) : driver_name;
    header_.cars.push_back(std::move(meta));
    tracks_.emplace_back();
    return idx;
}

bool ReplaySession::record_frame(const ReplayCarFrame& frame) {
    if (frame.car_index < 0) return false;
    while (static_cast<int>(tracks_.size()) <= frame.car_index) {
        register_car("vela_gt", "Car " + std::to_string(tracks_.size() + 1));
    }

    auto& track = tracks_[static_cast<std::size_t>(frame.car_index)];
    const double min_dt = 1.0 / std::max(5.0, header_.sample_rate_hz);
    if (!track.empty()) {
        const double dt = frame.time_s - track.back().time_s;
        if (dt < min_dt * 0.92) {
            return false;
        }
        if (has_frames_ && (frame.time_s - start_time_s_) > kMaxDurationS) {
            return false;
        }
    }

    ReplayCarFrame copy = frame;
    copy.ori = copy.ori.normalized();
    if (!track.empty() && copy.lap > track.back().lap && track.back().lap_time_s > 0.1) {
        auto& meta = header_.cars[static_cast<std::size_t>(frame.car_index)];
        if (meta.best_lap_s <= 0.0 || track.back().lap_time_s < meta.best_lap_s) {
            meta.best_lap_s = track.back().lap_time_s;
        }
    }

    track.push_back(copy);
    if (!has_frames_) {
        start_time_s_ = copy.time_s;
        end_time_s_ = copy.time_s;
        has_frames_ = true;
    } else {
        start_time_s_ = std::min(start_time_s_, copy.time_s);
        end_time_s_ = std::max(end_time_s_, copy.time_s);
    }
    header_.duration_s = duration_s();
    return true;
}

ReplayCarFrame ReplaySession::make_frame(int car_index,
                                         double time_s,
                                         const ChassisState& chassis,
                                         const VehicleOutput& out,
                                         const DriverInput& input,
                                         int lap,
                                         double lap_time_s) {
    ReplayCarFrame f;
    f.time_s = time_s;
    f.car_index = car_index;
    f.pos = chassis.position;
    f.vel = chassis.velocity;
    f.ori = chassis.orientation.normalized();
    f.speed_mps = out.speed;
    f.steer = input.steer;
    f.throttle = input.throttle;
    f.brake = input.brake;
    f.rpm = out.engine_rpm;
    f.gear = out.gear;
    f.lap = lap;
    f.lap_time_s = lap_time_s;
    for (int i = 0; i < 4; ++i) {
        f.wheel_spin_rad[i] = out.wheels[i].angular_velocity * time_s;
        f.wheel_steer_rad[i] = out.wheels[i].steer_angle;
        f.susp_compression_m[i] = out.wheels[i].compression;
        f.tyre_temp_c[i] = out.wheels[i].condition.temperature_c;
        f.brake_temp_c[i] = out.wheels[i].brake_temp_c;
    }
    return f;
}

bool ReplaySession::sample_car_at(int car_index, double time_s, ReplayCarFrame& out_frame) const {
    if (car_index < 0 || static_cast<std::size_t>(car_index) >= tracks_.size()) return false;
    const auto& track = tracks_[static_cast<std::size_t>(car_index)];
    if (track.empty()) return false;

    if (time_s <= track.front().time_s) {
        out_frame = track.front();
        return true;
    }
    if (time_s >= track.back().time_s) {
        out_frame = track.back();
        return true;
    }

    auto it = std::lower_bound(
        track.begin(), track.end(), time_s,
        [](const ReplayCarFrame& f, double t) { return f.time_s < t; });
    if (it == track.begin()) {
        out_frame = *it;
        return true;
    }
    const ReplayCarFrame& b = *it;
    const ReplayCarFrame& a = *(it - 1);
    const double span = std::max(1e-9, b.time_s - a.time_s);
    const double alpha = std::clamp((time_s - a.time_s) / span, 0.0, 1.0);

    out_frame = a;
    out_frame.time_s = time_s;
    out_frame.pos = lerp_vec3(a.pos, b.pos, alpha);
    out_frame.vel = lerp_vec3(a.vel, b.vel, alpha);
    out_frame.ori = slerp_quat(a.ori, b.ori, alpha);
    out_frame.speed_mps = lerp_val(a.speed_mps, b.speed_mps, alpha);
    out_frame.steer = lerp_val(a.steer, b.steer, alpha);
    out_frame.throttle = lerp_val(a.throttle, b.throttle, alpha);
    out_frame.brake = lerp_val(a.brake, b.brake, alpha);
    out_frame.rpm = lerp_val(a.rpm, b.rpm, alpha);
    out_frame.gear = alpha < 0.5 ? a.gear : b.gear;
    out_frame.lap = alpha < 0.5 ? a.lap : b.lap;
    out_frame.lap_time_s = lerp_val(a.lap_time_s, b.lap_time_s, alpha);
    for (int i = 0; i < 4; ++i) {
        out_frame.wheel_spin_rad[i] = lerp_val(a.wheel_spin_rad[i], b.wheel_spin_rad[i], alpha);
        out_frame.wheel_steer_rad[i] = lerp_val(a.wheel_steer_rad[i], b.wheel_steer_rad[i], alpha);
        out_frame.susp_compression_m[i] = lerp_val(a.susp_compression_m[i], b.susp_compression_m[i], alpha);
        out_frame.tyre_temp_c[i] = lerp_val(a.tyre_temp_c[i], b.tyre_temp_c[i], alpha);
        out_frame.brake_temp_c[i] = lerp_val(a.brake_temp_c[i], b.brake_temp_c[i], alpha);
    }
    return true;
}

ReplaySession ReplaySession::extract_ghost_lap(int car_index, int target_lap) const {
    ReplaySession ghost;
    ghost.reset(header_.track_id, header_.weather_preset, header_.sample_rate_hz);
    if (car_index < 0 || static_cast<std::size_t>(car_index) >= tracks_.size()) return ghost;
    const auto& src = tracks_[static_cast<std::size_t>(car_index)];
    if (src.empty()) return ghost;

    const auto& meta = header_.cars[static_cast<std::size_t>(car_index)];
    ghost.register_car(meta.car_id, meta.driver_name + " (Ghost)");

    int chosen_lap = target_lap;
    if (chosen_lap <= 0) {
        // Pick fastest completed lap if multiple laps exist, else lap 1.
        double best_dur = 1e18;
        int best_lap = src.front().lap;
        std::size_t lap_start = 0;
        for (std::size_t i = 1; i < src.size(); ++i) {
            if (src[i].lap != src[lap_start].lap) {
                const double dur = src[i - 1].time_s - src[lap_start].time_s;
                if (dur > 0.1 && dur < best_dur) {
                    best_dur = dur;
                    best_lap = src[lap_start].lap;
                }
                lap_start = i;
            }
        }
        chosen_lap = best_lap;
    }

    bool started = false;
    double t0 = 0.0;
    for (const auto& f : src) {
        if (f.lap != chosen_lap) continue;
        if (!started) {
            t0 = f.time_s;
            started = true;
        }
        ReplayCarFrame g = f;
        g.car_index = 0;
        g.time_s = f.time_s - t0;
        g.lap = 1;
        g.lap_time_s = g.time_s;
        ghost.record_frame(g);
    }
    if (!ghost.has_frames_) {
        const double base_t = src.front().time_s;
        for (const auto& f : src) {
            ReplayCarFrame g = f;
            g.car_index = 0;
            g.time_s = f.time_s - base_t;
            g.lap = 1;
            ghost.record_frame(g);
        }
    }
    return ghost;
}

bool ReplaySession::export_motec_ld(int car_index, const std::string& base_path) const {
    if (car_index < 0 || static_cast<std::size_t>(car_index) >= tracks_.size()) return false;
    const auto& track = tracks_[static_cast<std::size_t>(car_index)];
    if (track.size() < 2) return false;

    const auto& car_meta = header_.cars[static_cast<std::size_t>(car_index)];
    TelemetryMeta meta;
    meta.driver = car_meta.driver_name;
    meta.vehicle = car_meta.car_id;
    meta.venue = header_.track_id;
    meta.event = "OpenGrid Replay Export";
    meta.sample_rate_hz = std::clamp(header_.sample_rate_hz, 10.0, 120.0);

    MotecLogger logger(meta);
    double dist_m = 0.0;
    int prev_lap = track.front().lap;

    for (std::size_t i = 0; i < track.size(); ++i) {
        const auto& f = track[i];
        if (i > 0) {
            const double dx = f.pos.x - track[i - 1].pos.x;
            const double dy = f.pos.y - track[i - 1].pos.y;
            const double dz = f.pos.z - track[i - 1].pos.z;
            dist_m += std::sqrt(dx * dx + dy * dy + dz * dz);
        }
        if (f.lap > prev_lap) {
            logger.mark_lap(f.time_s);
            prev_lap = f.lap;
        }

        TelemetrySample s;
        s.time_s = f.time_s;
        s.lap_number = f.lap;
        s.current_lap_s = f.lap_time_s;
        s.distance_m = dist_m;
        s.position_world = f.pos;
        s.velocity_world = f.vel;
        s.speed_ms = f.speed_mps;
        s.throttle = f.throttle;
        s.brake = f.brake;
        s.steer = f.steer;
        s.engine_rpm = f.rpm;
        s.gear = f.gear;
        for (int w = 0; w < 4; ++w) {
            s.susp_travel_m[w] = f.susp_compression_m[w];
            s.tire_temp_c[w] = f.tyre_temp_c[w];
            s.brake_temp_c[w] = f.brake_temp_c[w];
        }
        logger.record(s);
    }

    return logger.write_files(base_path);
}

std::string ReplaySession::to_json() const {
    using nlohmann::json;
    json j;
    j["schema"] = header_.schema;
    j["track_id"] = header_.track_id;
    j["weather_preset"] = header_.weather_preset;
    j["sample_rate_hz"] = header_.sample_rate_hz;
    j["duration_s"] = duration_s();

    json cars = json::array();
    for (const auto& c : header_.cars) {
        cars.push_back({
            {"car_index", c.car_index},
            {"car_id", c.car_id},
            {"driver_name", c.driver_name},
            {"best_lap_s", c.best_lap_s},
        });
    }
    j["cars"] = std::move(cars);

    json tracks = json::array();
    for (const auto& tr : tracks_) {
        json arr = json::array();
        for (const auto& f : tr) {
            arr.push_back({
                {"t", f.time_s},
                {"p", {f.pos.x, f.pos.y, f.pos.z}},
                {"v", {f.vel.x, f.vel.y, f.vel.z}},
                {"q", {f.ori.w, f.ori.x, f.ori.y, f.ori.z}},
                {"spd", f.speed_mps},
                {"in", {f.steer, f.throttle, f.brake}},
                {"eng", {f.rpm, f.gear, f.lap, f.lap_time_s}},
                {"ws", f.wheel_spin_rad},
                {"wst", f.wheel_steer_rad},
                {"sc", f.susp_compression_m},
                {"tt", f.tyre_temp_c},
                {"bt", f.brake_temp_c},
            });
        }
        tracks.push_back(std::move(arr));
    }
    j["tracks"] = std::move(tracks);
    return j.dump();
}

ReplaySession ReplaySession::from_json(const std::string& json_text) {
    using nlohmann::json;
    const json j = json::parse(json_text);
    ReplaySession out;
    out.reset(
        j.value("track_id", std::string("spa")),
        j.value("weather_preset", std::string("Clear")),
        j.value("sample_rate_hz", 60.0));

    if (j.contains("cars") && j["cars"].is_array()) {
        for (const auto& c : j["cars"]) {
            const int idx = out.register_car(
                c.value("car_id", std::string("vela_gt")),
                c.value("driver_name", std::string("Driver")));
            out.header_.cars[static_cast<std::size_t>(idx)].best_lap_s = c.value("best_lap_s", 0.0);
        }
    }

    if (j.contains("tracks") && j["tracks"].is_array()) {
        int ci = 0;
        for (const auto& arr : j["tracks"]) {
            if (!arr.is_array()) {
                ++ci;
                continue;
            }
            for (const auto& jf : arr) {
                ReplayCarFrame f;
                f.car_index = ci;
                f.time_s = jf.value("t", 0.0);
                if (jf.contains("p") && jf["p"].size() == 3) {
                    f.pos = {jf["p"][0], jf["p"][1], jf["p"][2]};
                }
                if (jf.contains("v") && jf["v"].size() == 3) {
                    f.vel = {jf["v"][0], jf["v"][1], jf["v"][2]};
                }
                if (jf.contains("q") && jf["q"].size() == 4) {
                    f.ori = Quat{jf["q"][0], jf["q"][1], jf["q"][2], jf["q"][3]}.normalized();
                }
                f.speed_mps = jf.value("spd", 0.0);
                if (jf.contains("in") && jf["in"].size() == 3) {
                    f.steer = jf["in"][0];
                    f.throttle = jf["in"][1];
                    f.brake = jf["in"][2];
                }
                if (jf.contains("eng") && jf["eng"].size() == 4) {
                    f.rpm = jf["eng"][0];
                    f.gear = jf["eng"][1];
                    f.lap = jf["eng"][2];
                    f.lap_time_s = jf["eng"][3];
                }
                auto read_arr4 = [&](const char* key, std::array<double, 4>& dst) {
                    if (jf.contains(key) && jf[key].size() == 4) {
                        for (int k = 0; k < 4; ++k) dst[k] = jf[key][k];
                    }
                };
                read_arr4("ws", f.wheel_spin_rad);
                read_arr4("wst", f.wheel_steer_rad);
                read_arr4("sc", f.susp_compression_m);
                read_arr4("tt", f.tyre_temp_c);
                read_arr4("bt", f.brake_temp_c);
                out.record_frame(f);
            }
            ++ci;
        }
    }
    return out;
}

bool ReplaySession::save_file(const std::string& path) const {
    std::ofstream ofs(path, std::ios::binary);
    if (!ofs) return false;
    const std::string data = to_json();
    ofs.write(data.data(), static_cast<std::streamsize>(data.size()));
    return ofs.good();
}

ReplaySession ReplaySession::load_file(const std::string& path) {
    std::ifstream ifs(path, std::ios::binary);
    if (!ifs) throw std::runtime_error("ReplaySession::load_file: cannot open " + path);
    std::ostringstream ss;
    ss << ifs.rdbuf();
    return from_json(ss.str());
}

std::size_t ReplaySession::frame_count(int car_index) const {
    if (car_index < 0 || static_cast<std::size_t>(car_index) >= tracks_.size()) return 0;
    return tracks_[static_cast<std::size_t>(car_index)].size();
}

std::size_t ReplaySession::total_frame_count() const {
    std::size_t sum = 0;
    for (const auto& t : tracks_) sum += t.size();
    return sum;
}

PhotoCameraPose ReplaySession::compute_photo_camera(const ReplayCarFrame& target_car,
                                                    const PhotoModeSettings& settings) {
    double base_yaw = 0.0;
    if (settings.track_car_yaw) {
        const Vec3 fwd = target_car.ori.rotate({1.0, 0.0, 0.0});
        base_yaw = std::atan2(fwd.y, fwd.x);
    }

    const double yaw = base_yaw + settings.orbit_yaw_deg * kReplayDegToRad;
    const double pitch = std::clamp(settings.orbit_pitch_deg, -15.0, 82.0) * kReplayDegToRad;
    const double dist = std::clamp(settings.distance_m, 1.8, 35.0);

    const Vec3 look_at{
        target_car.pos.x,
        target_car.pos.y,
        target_car.pos.z + std::clamp(settings.height_offset_m, 0.1, 4.0),
    };

    const double horiz = dist * std::cos(pitch);
    const double dz = dist * std::sin(pitch);
    const Vec3 radial{std::cos(yaw) * horiz, std::sin(yaw) * horiz, dz};
    const Vec3 right_xy{-std::sin(yaw), std::cos(yaw), 0.0};

    PhotoCameraPose pose;
    pose.look_at = look_at;
    pose.position = {
        look_at.x + radial.x + right_xy.x * settings.lateral_offset_m,
        look_at.y + radial.y + right_xy.y * settings.lateral_offset_m,
        look_at.z + radial.z,
    };

    const Vec3 to_target{
        look_at.x - pose.position.x,
        look_at.y - pose.position.y,
        look_at.z - pose.position.z,
    };
    const double len = std::sqrt(to_target.x * to_target.x + to_target.y * to_target.y + to_target.z * to_target.z);
    pose.forward = len > 1e-6 ? Vec3{to_target.x / len, to_target.y / len, to_target.z / len} : Vec3{1.0, 0.0, 0.0};
    pose.up = {0.0, 0.0, 1.0};
    pose.fov_deg = std::clamp(settings.fov_deg, 15.0, 100.0);
    pose.roll_deg = std::clamp(settings.roll_deg, -45.0, 45.0);
    pose.aperture_fstop = std::clamp(settings.aperture_fstop, 1.2, 22.0);
    pose.shutter_speed_s = std::clamp(settings.shutter_speed_s, 1.0 / 4000.0, 0.25);
    pose.focus_distance_m = settings.focus_distance_m > 0.2 ? settings.focus_distance_m : len;
    return pose;
}

}  // namespace rs
