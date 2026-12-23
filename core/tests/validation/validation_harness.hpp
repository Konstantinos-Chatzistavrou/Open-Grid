// Apache-2.0 — Headless C++20 Physics Validation Harness (PR-P0+).
//
// Provides:
//   - Individual CTest registration (RS_VAL_TEST) with pass/fail range checks and advisory audit flags
//   - Runtime zero-allocation hot-loop guard (ScopedNoAllocGuard backed by global operator new counter)
//   - High-rate TelemetryRecorder exporting CSV, structured JSON, and MoTeC i2 Pro (.ld + .ldx) logs
//   - Canonical IEEE-754 FNV-1a state hashing for cross-platform bit-exact determinism verification
//   - Deterministic 25-car fleet loader
#pragma once
#include <algorithm>
#include <array>
#include <atomic>
#include <bit>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <limits>
#include <functional>
#include <iomanip>
#include <map>
#include <memory>
#include <sstream>
#include <string>
#include <vector>
#include <nlohmann/json.hpp>
#include "rs/config.hpp"
#include "rs/math.hpp"
#include "rs/sim.hpp"
#include "rs/telemetry.hpp"

namespace rs::val {

// ---- Runtime allocation tracking (implemented in main.cpp) ---------------------------------------------------------
void set_alloc_tracking(bool enabled);
std::uint64_t alloc_count();
void reset_alloc_count();

class ScopedNoAllocGuard {
public:
    ScopedNoAllocGuard() {
        reset_alloc_count();
        set_alloc_tracking(true);
    }
    ~ScopedNoAllocGuard() {
        set_alloc_tracking(false);
    }
    ScopedNoAllocGuard(const ScopedNoAllocGuard&) = delete;
    ScopedNoAllocGuard& operator=(const ScopedNoAllocGuard&) = delete;

    std::uint64_t count() const { return alloc_count(); }
};

// ---- Test registry & assertions ------------------------------------------------------------------------------------
struct Registry {
    static std::map<std::string, std::function<void()>>& all() {
        static std::map<std::string, std::function<void()>> m;
        return m;
    }
};

struct Reg {
    Reg(const char* name, std::function<void()> fn) { Registry::all()[name] = std::move(fn); }
};

#define RS_VAL_TEST(name) \
    static void val_test_##name(); \
    static rs::val::Reg val_reg_##name(#name, val_test_##name); \
    static void val_test_##name()

inline int& failures() { static int f = 0; return f; }
inline int& advisories() { static int a = 0; return a; }
inline std::string& output_dir() {
    static std::string dir = RS_VAL_DEFAULT_OUT_DIR;
    return dir;
}

inline void ensure_output_dir() {
    if (!output_dir().empty()) {
        std::error_code ec;
        std::filesystem::create_directories(output_dir(), ec);
    }
}

inline std::string out_path(const std::string& filename) {
    ensure_output_dir();
    return (std::filesystem::path(output_dir()) / filename).string();
}

inline std::string data_path(const std::string& rel) {
    return (std::filesystem::path(RS_DATA_DIR) / rel).string();
}

inline void check(const std::string& what, bool ok) {
    std::printf("  [%s] %s\n", ok ? "PASS" : "FAIL", what.c_str());
    if (!ok) ++failures();
}

inline void check_range(const std::string& what, double value, double lo, double hi, const char* unit) {
    const bool ok = std::isfinite(value) && value >= lo && value <= hi;
    std::printf("  [%s] %-52s %10.4f %-6s (expected %.4f .. %.4f)\n",
                ok ? "PASS" : "FAIL", what.c_str(), value, unit, lo, hi);
    if (!ok) ++failures();
}

inline void advisory(const std::string& what) {
    std::printf("  [WARN] %s\n", what.c_str());
    ++advisories();
}

// Wall-clock limits only mean something in optimised builds. An unoptimised GCC/Clang build (the nightly -O0
// sanitizer job) still runs the benchmark and reports the number, but does not fail on the upper limit.
#if defined(__GNUC__) && !defined(__OPTIMIZE__)
inline constexpr bool kEnforceTimingLimits = false;
#else
inline constexpr bool kEnforceTimingLimits = true;
#endif

inline void check_timing(const std::string& what, double value, double lo, double hi, const char* unit) {
    if (!kEnforceTimingLimits && value > hi)
        advisory(what + ": over its limit of " + std::to_string(hi) + " " + unit + " (not enforced at -O0)");
    check_range(what, value, lo, kEnforceTimingLimits ? hi : std::numeric_limits<double>::infinity(), unit);
}

// ---- Fleet loader & game-model parity switch -----------------------------------------------------------------------
struct FleetEntry {
    std::string id;
    std::string path;
    CarConfig cfg;
};

inline std::vector<FleetEntry> load_fleet_cars() {
    namespace fs = std::filesystem;
    std::vector<fs::path> paths;
    const fs::path cars_dir = fs::path(RS_DATA_DIR) / "cars";
    for (const auto& entry : fs::directory_iterator(cars_dir)) {
        if (!entry.is_regular_file()) continue;
        const std::string name = entry.path().filename().string();
        if (name.size() <= 5 || name.substr(name.size() - 5) != ".json") continue;
        if (name == "catalog.json") continue;
        if (name.size() > 12 && name.substr(name.size() - 12) == ".visual.json") continue;
        paths.push_back(entry.path());
    }
    std::sort(paths.begin(), paths.end());

    std::vector<FleetEntry> out;
    out.reserve(paths.size());
    for (const auto& p : paths) {
        FleetEntry fe;
        fe.id = p.stem().string();
        fe.path = p.string();
        fe.cfg = load_car_config(fe.path);
        out.push_back(std::move(fe));
    }
    return out;
}

inline void enable_game_models(Vehicle& v) {
    v.unsprung_dynamics_enabled = true;
    v.tire_zones_enabled = true;
    v.aero_wake().yaw_aero_enabled = true;
    v.chassis_dynamics().chassis_flex_enabled = true;
    v.chassis_dynamics().active_yaw_control_enabled = true;
    v.chassis_dynamics().active_aero_enabled = true;
    v.chassis_dynamics().brake_fluid_boil_enabled = true;
    v.chassis_dynamics().bushing_compliance_enabled = true;
    v.chassis_dynamics().progressive_bump_stops_enabled = true;
    v.engine_systems().torsional_compliance_enabled = true;
    v.engine_systems().dog_box_flat_shift_cut = true;
}

// ---- Canonical IEEE-754 FNV-1a 64-bit hasher -----------------------------------------------------------------------
inline constexpr std::uint64_t kFnvOffsetBasis = 14695981039346656037ULL;
inline constexpr std::uint64_t kFnvPrime = 1099511628211ULL;

inline void hash_u64(std::uint64_t& h, std::uint64_t v) {
    for (int i = 0; i < 8; ++i) {
        h ^= (v >> (i * 8)) & 0xFFULL;
        h *= kFnvPrime;
    }
}

inline void hash_double(std::uint64_t& h, double v) {
    if (v == 0.0) v = 0.0;  // canonicalize -0.0 -> +0.0
    hash_u64(h, std::bit_cast<std::uint64_t>(v));
}

inline void hash_vec3(std::uint64_t& h, const Vec3& v) {
    hash_double(h, v.x);
    hash_double(h, v.y);
    hash_double(h, v.z);
}

inline void hash_sim_state(std::uint64_t& h, const Simulation& s) {
    hash_vec3(h, s.body.state.position);
    hash_double(h, s.body.state.orientation.w);
    hash_double(h, s.body.state.orientation.x);
    hash_double(h, s.body.state.orientation.y);
    hash_double(h, s.body.state.orientation.z);
    hash_vec3(h, s.body.state.velocity);
    hash_vec3(h, s.body.state.angular_velocity);
    hash_double(h, s.last.engine_rpm);
    hash_double(h, s.last.steer_torque);
    hash_double(h, s.last.aero_drag_n);
    for (int w = 0; w < 4; ++w) {
        hash_double(h, s.last.wheels[w].load);
        hash_double(h, s.last.wheels[w].fx);
        hash_double(h, s.last.wheels[w].fy);
        hash_double(h, s.last.wheels[w].mz);
        hash_double(h, s.last.wheels[w].angular_velocity);
    }
}

// ---- Structured JSON writer ----------------------------------------------------------------------------------------
inline bool write_json_file(const std::string& path, const nlohmann::json& j) {
    std::ofstream f(path);
    if (!f) return false;
    f << std::setw(2) << j << "\n";
    return f.good();
}

// ---- CSV + MoTeC (.ld / .ldx) Telemetry Recorder -------------------------------------------------------------------
class TelemetryRecorder {
public:
    explicit TelemetryRecorder(TelemetryMeta meta = {}) : meta_(std::move(meta)), motec_(meta_) {}

    void record(const Simulation& sim, const DriverInput& in, double distance_m = 0.0) {
        const TelemetrySample s = make_telemetry_sample(
            sim.last, sim.body.state, in, sim.vehicle.config(), sim.time, 0, sim.time, 0.0, 0.0, distance_m);
        samples_.push_back(s);
        motec_.record(s);
    }

    void mark_lap(double t_s) { motec_.mark_lap(t_s); }
    std::size_t size() const { return samples_.size(); }

    bool write_csv(const std::string& path) const {
        std::ofstream f(path);
        if (!f) return false;
        f << "time_s,speed_kmh,ax_mps2,ay_mps2,yaw_rate_rads,sideslip_rad,roll_rad,pitch_rad,"
          << "steer,throttle,brake,rpm,gear,"
          << "fz_fl,fz_fr,fz_rl,fz_rr,"
          << "kappa_fl,kappa_fr,kappa_rl,kappa_rr,"
          << "alpha_fl,alpha_fr,alpha_rl,alpha_rr,"
          << "t_fl_c,t_fr_c,t_rl_c,t_rr_c,"
          << "aero_drag_n,aero_df_front_n,aero_df_rear_n,steer_rack_nm,steer_col_nm\n";
        f << std::fixed << std::setprecision(6);
        for (const auto& s : samples_) {
            f << s.time_s << ',' << (s.speed_ms * 3.6) << ','
              << s.accel_body_mps2.x << ',' << s.accel_body_mps2.y << ','
              << s.angular_vel_body.z << ',' << s.sideslip_rad << ','
              << s.roll_rad << ',' << s.pitch_rad << ','
              << s.steer << ',' << s.throttle << ',' << s.brake << ','
              << s.engine_rpm << ',' << s.gear << ','
              << s.wheel_load_n[0] << ',' << s.wheel_load_n[1] << ',' << s.wheel_load_n[2] << ',' << s.wheel_load_n[3] << ','
              << s.tire_slip_ratio[0] << ',' << s.tire_slip_ratio[1] << ',' << s.tire_slip_ratio[2] << ',' << s.tire_slip_ratio[3] << ','
              << s.tire_slip_angle[0] << ',' << s.tire_slip_angle[1] << ',' << s.tire_slip_angle[2] << ',' << s.tire_slip_angle[3] << ','
              << s.tire_temp_c[0] << ',' << s.tire_temp_c[1] << ',' << s.tire_temp_c[2] << ',' << s.tire_temp_c[3] << ','
              << s.aero_drag_n << ',' << s.aero_df_front_n << ',' << s.aero_df_rear_n << ','
              << s.steer_rack_torque_nm << ',' << s.steer_col_torque_nm << '\n';
        }
        return f.good();
    }

    bool write_motec(const std::string& base_path) const {
        return motec_.write_files(base_path);
    }

private:
    TelemetryMeta meta_;
    MotecLogger motec_;
    std::vector<TelemetrySample> samples_;
};

}  // namespace rs::val
