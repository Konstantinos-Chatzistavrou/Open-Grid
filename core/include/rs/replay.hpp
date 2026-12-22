// Apache-2.0 — OpenGrid Deterministic Multi-Car Replay, .ogreplay Ghost & Photo Mode Engine.
//
// Pure C++20, engine-agnostic: compiles cleanly into rs_core, UE 5.8 (RsCoreUnity.cpp), and WASM.
// Supports multi-car session recording, smooth SLERP time scrubbing (slow-mo / reverse / jump),
// compact .ogreplay JSON serialization, single-car ghost lap extraction, direct 112-channel
// MoTeC i2 Pro (.ld + .ldx) export from any recorded car, and CineCamera Photo Mode framing.
#pragma once

#include <array>
#include <cstdint>
#include <string>
#include <vector>
#include "rs/math.hpp"
#include "rs/telemetry.hpp"
#include "rs/vehicle.hpp"

namespace rs {

struct ReplayCarFrame {
    double time_s = 0.0;
    int car_index = 0;
    Vec3 pos{};
    Vec3 vel{};
    Quat ori{};
    double speed_mps = 0.0;
    double steer = 0.0;
    double throttle = 0.0;
    double brake = 0.0;
    double rpm = 0.0;
    int gear = 1;
    int lap = 1;
    double lap_time_s = 0.0;
    std::array<double, 4> wheel_spin_rad{};
    std::array<double, 4> wheel_steer_rad{};
    std::array<double, 4> susp_compression_m{};
    std::array<double, 4> tyre_temp_c{75.0, 75.0, 75.0, 75.0};
    std::array<double, 4> brake_temp_c{220.0, 220.0, 220.0, 220.0};
};

struct ReplayCarMetadata {
    int car_index = 0;
    std::string car_id = "vela_gt";
    std::string driver_name = "Driver";
    double best_lap_s = 0.0;
};

struct ReplayHeader {
    std::string schema = "opengrid.replay.v1";
    std::string track_id = "spa";
    std::string weather_preset = "Clear";
    double sample_rate_hz = 60.0;
    double duration_s = 0.0;
    std::vector<ReplayCarMetadata> cars;
};

struct PhotoModeSettings {
    double orbit_yaw_deg = 32.0;
    double orbit_pitch_deg = 10.0;
    double distance_m = 4.6;
    double height_offset_m = 0.85;
    double lateral_offset_m = 0.0;
    double fov_deg = 42.0;
    double roll_deg = 0.0;
    double aperture_fstop = 2.8;
    double shutter_speed_s = 1.0 / 125.0;
    double focus_distance_m = 4.6;
    bool track_car_yaw = true;
};

struct PhotoCameraPose {
    Vec3 position{};
    Vec3 look_at{};
    Vec3 forward{};
    Vec3 up{};
    double fov_deg = 42.0;
    double roll_deg = 0.0;
    double aperture_fstop = 2.8;
    double shutter_speed_s = 1.0 / 125.0;
    double focus_distance_m = 4.6;
};

class ReplaySession {
public:
    static constexpr double kMaxDurationS = 1800.0;   // 30-minute ring cap

    void reset(std::string track_id = "spa", std::string weather = "Clear", double sample_rate_hz = 60.0);
    int register_car(const std::string& car_id, const std::string& driver_name);

    /// Append a car snapshot (auto-throttles to target sample_rate_hz while preserving monotonic order).
    bool record_frame(const ReplayCarFrame& frame);

    /// Convenience helper building a ReplayCarFrame directly from live rs::Vehicle output & chassis.
    static ReplayCarFrame make_frame(int car_index,
                                     double time_s,
                                     const ChassisState& chassis,
                                     const VehicleOutput& out,
                                     const DriverInput& input,
                                     int lap = 1,
                                     double lap_time_s = 0.0);

    /// Smoothly interpolate a car's pose and telemetry at arbitrary timestamp (linear + quaternion SLERP).
    bool sample_car_at(int car_index, double time_s, ReplayCarFrame& out_frame) const;

    /// Extract a single-car best-lap (or full-run) ghost ReplaySession normalized to t = 0.0 s.
    ReplaySession extract_ghost_lap(int car_index, int target_lap = 0) const;

    /// Export any recorded car track directly to MoTeC i2 Pro (.ld binary + .ldx XML beacons).
    bool export_motec_ld(int car_index, const std::string& base_path) const;

    /// Serialize / deserialize compact .ogreplay JSON format (disk / Steam Cloud / leaderboard ghosts).
    std::string to_json() const;
    static ReplaySession from_json(const std::string& json_text);
    bool save_file(const std::string& path) const;
    static ReplaySession load_file(const std::string& path);

    const ReplayHeader& header() const noexcept { return header_; }
    double start_time_s() const noexcept { return start_time_s_; }
    double end_time_s() const noexcept { return end_time_s_; }
    double duration_s() const noexcept { return end_time_s_ > start_time_s_ ? (end_time_s_ - start_time_s_) : 0.0; }
    std::size_t frame_count(int car_index) const;
    std::size_t total_frame_count() const;

    /// Compute Photo Mode camera pose orbiting or tracking a sampled car frame (core meters, Z-up).
    static PhotoCameraPose compute_photo_camera(const ReplayCarFrame& target_car,
                                                const PhotoModeSettings& settings);

private:
    ReplayHeader header_;
    std::vector<std::vector<ReplayCarFrame>> tracks_;
    double start_time_s_ = 0.0;
    double end_time_s_ = 0.0;
    bool has_frames_ = false;
};

}  // namespace rs
