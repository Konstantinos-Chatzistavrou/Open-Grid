// Unreal Engine 5 C++ Plugin Coordinate & Unit Bridge for rs_core (OpenGrid).
// Header-only, zero Unreal Engine header dependencies — include directly inside a UE5 UActorComponent
// or Chaos physics callback and construct FVector / FQuat from the plain doubles returned here.
//
// Coordinate & Unit Mapping:
//   rs_core (ISO 8855): Right-Handed, +X forward, +Y left,  +Z up, meters (m), N, N*m, rad/s
//   Unreal Engine 5:    Left-Handed,  +X forward, +Y right, +Z up, centimeters (cm), kg*cm/s^2, kg*cm^2/s^2, rad/s
//
// Reflection matrix M = diag(1, -1, 1) (det = -1):
//   - Polar vectors (pos, vel, force):         ( x, -y,  z) * scale
//   - Axial vectors (omega, torque):           (-x,  y, -z) * scale
//   - Orientation quaternion (w, x, y, z):     ( w, -x,  y, -z)  (exact M * R_rs * M conjugation)
#pragma once
#include "rs/det_math.hpp"
#include "rs/ffb_stream.hpp"
#include "rs/math.hpp"
#include "rs/street_surface.hpp"
#include "rs/vehicle.hpp"
#include "rs/vehicle_runtime.hpp"
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <vector>

namespace rs::ue5 {

constexpr double kMetersToCm = 100.0;
constexpr double kCmToMeters = 0.01;
constexpr double kTorqueToUe = 10000.0;  // N*m -> kg*cm^2/s^2 (100^2)

struct UeVec3 {
    double x = 0, y = 0, z = 0;
};

struct UeQuat {
    double x = 0, y = 0, z = 0, w = 1;  // UE5 FQuat constructor order (X, Y, Z, W)
};

// ---- rs_core (m, RH +Y left) -> UE5 (cm, LH +Y right) ------------------------------------------------
inline UeVec3 pos_to_ue(const Vec3& p_m) {
    return {p_m.x * kMetersToCm, -p_m.y * kMetersToCm, p_m.z * kMetersToCm};
}

inline UeVec3 vel_to_ue(const Vec3& v_ms) {
    return {v_ms.x * kMetersToCm, -v_ms.y * kMetersToCm, v_ms.z * kMetersToCm};
}

inline UeVec3 dir_to_ue(const Vec3& d) {
    return {d.x, -d.y, d.z};
}

inline UeVec3 force_to_ue(const Vec3& f_n) {
    return {f_n.x * kMetersToCm, -f_n.y * kMetersToCm, f_n.z * kMetersToCm};
}

inline UeVec3 omega_to_ue(const Vec3& w_rads) {
    return {-w_rads.x, w_rads.y, -w_rads.z};
}

inline UeVec3 torque_to_ue(const Vec3& t_nm) {
    return {-t_nm.x * kTorqueToUe, t_nm.y * kTorqueToUe, -t_nm.z * kTorqueToUe};
}

inline UeQuat quat_to_ue(const Quat& q) {
    return {-q.x, q.y, -q.z, q.w};
}

// ---- UE5 (cm, LH +Y right) -> rs_core (m, RH +Y left) ------------------------------------------------
inline Vec3 pos_from_ue(const UeVec3& p_cm) {
    return {p_cm.x * kCmToMeters, -p_cm.y * kCmToMeters, p_cm.z * kCmToMeters};
}

inline Vec3 vel_from_ue(const UeVec3& v_cms) {
    return {v_cms.x * kCmToMeters, -v_cms.y * kCmToMeters, v_cms.z * kCmToMeters};
}

inline Vec3 dir_from_ue(const UeVec3& d) {
    return {d.x, -d.y, d.z};
}

inline Vec3 omega_from_ue(const UeVec3& w_rads) {
    return {-w_rads.x, w_rads.y, -w_rads.z};
}

inline Quat quat_from_ue(const UeQuat& q) {
    return {q.w, -q.x, q.y, -q.z};
}

// ---- Cached ground planes (async physics stepping) --------------------------------------------------------------
// The engine traces each suspension ray once per rendered frame and keeps the hit as a plane (point + normal). The
// physics thread, stepping several times per frame, intersects its fresh rays with those planes, so suspension
// compression follows the body between frames without physics-thread scene queries. All in core space (m).
//   no hit when: nothing was cached, the ray runs parallel to / away from the plane, the plane lies above the mount by
//   more than `above_tolerance`, or beyond the ray's length (wheel in the air).
inline WheelContact intersect_ground_plane(const WheelRay& ray, bool cached_hit, const Vec3& plane_point,
                                           const Vec3& plane_normal, int surface, double above_tolerance = 0.05,
                                           double water_depth_mm = 0.0, double surface_mu_mult = 1.0,
                                           double track_temp_c = -999.0) {
    WheelContact c;
    if (!cached_hit) return c;
    const double denom = dot(ray.direction, plane_normal);
    if (denom > -1e-4) return c;
    double t = dot(plane_point - ray.origin, plane_normal) / denom;
    if (t < -above_tolerance || t > ray.length) return c;
    if (t < 0.0) t = 0.0;
    c.hit = true;
    c.distance = t;
    c.point = ray.origin + ray.direction * t;
    c.normal = plane_normal;
    c.surface = surface;
    c.water_depth_mm = water_depth_mm;
    c.surface_mu_mult = surface_mu_mult;
    c.track_temp_c = track_temp_c;
    return c;
}

// ---- Swept ground strip (kerbs between rendered frames) ---------------------------------------------------------
// A per-frame plane per ray only knows the ground where the ray was when the frame started; at 200 km/h and 30 fps a
// wheel travels 1.85 m before the next trace, so a 20 cm kerb is missed or smeared. Instead, once per frame the engine
// traces a strip of samples under each wheel: `lanes` lines across the tread, `count` samples `spacing` apart along
// the direction of travel, covering where the wheel will be until the next frame. The physics thread then asks the
// strip for the ground under each ray at every step: kerb edges resolve at `spacing` (5 cm) whatever the frame rate.
struct GroundSample {
    bool hit = false;
    Vec3 point;            // core space (m)
    Vec3 normal{0, 0, 1};
    int surface = 0;
    double water_depth_mm = 0.0;    // per-wheel standing water from UOpenGridWeatherSubsystem (mm)
    double surface_mu_mult = 1.0;   // per-wheel dry-rubber / wet-line inversion / wet-kerb grip multiplier
    double track_temp_c = -999.0;   // per-wheel persistent shaded/sunlit asphalt temperature (C; <= -100 = global)
};

struct GroundStrip {
    Vec3 origin;           // world (m): first sample of the middle lane (or the midpoint between the middle two)
    Vec3 along{1, 0, 0};   // unit, direction of travel
    Vec3 across{0, 1, 0};  // unit, across the tread
    double spacing = 0.05;       // m between samples along
    double lane_spacing = 0.12;  // m between lanes
    int count = 0;               // samples per lane
    int lanes = 0;
    std::vector<GroundSample> samples;   // lanes x count, lane-major: samples[lane * count + i]

    void resize(int n_lanes, int n_count) {
        lanes = n_lanes;
        count = n_count;
        samples.assign(static_cast<std::size_t>(n_lanes) * static_cast<std::size_t>(n_count), GroundSample{});
    }
    /** World position of sample (lane, i): where the engine should trace (straight down its suspension axis). */
    Vec3 position(int lane, int i) const {
        const double lane_offset = (lane - 0.5 * (lanes - 1)) * lane_spacing;
        return origin + along * (i * spacing) + across * lane_offset;
    }
    GroundSample& at(int lane, int i) { return samples[static_cast<std::size_t>(lane) * count + i]; }
    const GroundSample& at(int lane, int i) const { return samples[static_cast<std::size_t>(lane) * count + i]; }

    /**
     * Ground under a suspension ray. Returns false when the ray's footprint is outside the strip (the caller then
     * falls back to its per-ray plane). Otherwise fills `out`: the two samples bracketing the ray along the nearest
     * lane are each treated as a small plane, and the higher hit wins, so a tyre climbs a kerb as soon as its
     * footprint reaches the edge (as a real tyre envelops it) instead of dropping into the gap between samples.
     */
    bool lookup(const WheelRay& ray, WheelContact& out) const {
        out = WheelContact{};
        if (count < 1 || lanes < 1) return false;
        const Vec3 d = ray.origin - origin;
        const double s = dot(d, along) / spacing;
        const double l = dot(d, across) / lane_spacing + 0.5 * (lanes - 1);
        if (s < -0.5 || s > count - 0.5 || l < -0.5 || l > lanes - 0.5) return false;
        const int lane = std::min(lanes - 1, std::max(0, static_cast<int>(std::lround(l))));
        const int i0 = std::min(count - 1, std::max(0, static_cast<int>(std::floor(s))));
        const int i1 = std::min(count - 1, i0 + 1);
        for (int i : {i0, i1}) {
            const GroundSample& g = at(lane, i);
            const WheelContact c = intersect_ground_plane(ray, g.hit, g.point, g.normal, g.surface, 0.05,
                                                          g.water_depth_mm, g.surface_mu_mult, g.track_temp_c);
            if (c.hit && (!out.hit || c.distance < out.distance)) out = c;
        }
        return true;   // inside the strip: no hit means the wheel is in the air there
    }

    /**
     * Sample the swept GroundStrip onto a 4x4 ContactPatchProfile under a wheel so kerbs and surface transitions
     * feed directly into the multi-point contact patch tyre solver.
     */
    bool fill_patch_profile(const WheelRay& center_ray, const Vec3& wheel_fwd, const Vec3& wheel_left,
                            double half_len_a, double half_width_b, const Vec3& ref_point, const Vec3& ref_normal,
                            const CarConfig* cfg, ContactPatchProfile& out) const {
        if (count < 1 || lanes < 1) return false;
        static constexpr double kXi[kPatchRows] = {-0.75, -0.25, 0.25, 0.75};
        static constexpr double kEta[kPatchCols] = {-0.75, -0.25, 0.25, 0.75};
        bool any_inside = false, any_nonflat = false;
        double min_dz = 1e9, max_dz = -1e9;
        const double ref_mu = cfg ? cfg->grip_for_surface(0) : 1.0;
        for (int i = 0; i < kPatchRows; ++i) {
            for (int j = 0; j < kPatchCols; ++j) {
                const int idx = i * kPatchCols + j;
                WheelRay sub = center_ray;
                sub.origin = center_ray.origin + wheel_fwd * (kXi[i] * half_len_a) + wheel_left * (kEta[j] * half_width_b);
                WheelContact hit;
                if (!lookup(sub, hit)) continue;
                any_inside = true;
                if (hit.hit) {
                    const double dz = std::clamp(dot(hit.point - ref_point, ref_normal), -0.08, 0.08);
                    out.road_dz_m[idx] = dz;
                    out.contact_mask[idx] = true;
                    const double cell_mu = (cfg && ref_mu > 1e-6) ? (cfg->grip_for_surface(hit.surface) / ref_mu) : 1.0;
                    out.mu_cell[idx] = cell_mu;
                    min_dz = std::min(min_dz, dz);
                    max_dz = std::max(max_dz, dz);
                    if (std::abs(cell_mu - 1.0) > 1e-3) any_nonflat = true;
                } else {
                    out.road_dz_m[idx] = 0.0;
                    out.contact_mask[idx] = false;
                    any_nonflat = true;
                }
            }
        }
        if (any_inside && (any_nonflat || (max_dz - min_dz) > 1e-3)) {
            out.has_height_map = true;
            return true;
        }
        return false;
    }
};

// Standard quaternion vector rotation matching UE5 FQuat::RotateVector(V) = q * V * q^-1.
inline UeVec3 ue_rotate(const UeQuat& q, const UeVec3& v) {
    Vec3 u{q.x, q.y, q.z};
    Vec3 vv{v.x, v.y, v.z};
    Vec3 t = cross(u, vv) * 2.0;
    Vec3 r = vv + t * q.w + cross(u, t);
    return {r.x, r.y, r.z};
}

// ---- Lock-free async physics bridge (game thread <-> Chaos / physics thread) ------------------------------------
// Replaces mutexes between UOpenGridVehicleComponent::TickComponent (game thread) and AsyncPhysicsTickComponent
// (physics thread) with lock-free SPSC rings (commands, impacts, step records via rt::VehicleRuntime) and wait-free
// triple buffers (rays physics -> game, traced ground planes + strips game -> physics). Zero UE dependencies so it
// can be tested directly in core/tests/.
constexpr int kMaxRaysPerWheel = 16;

struct RayFrame {
    int rays_per_wheel = 3;
    bool valid = false;
    std::array<std::array<WheelRay, kMaxRaysPerWheel>, 4> rays{};
};

struct GroundFrame {
    int rays_per_wheel = 3;
    bool has_strips = false;
    bool use_strip = true;
    std::array<std::array<GroundSample, kMaxRaysPerWheel>, 4> planes{};
    std::array<GroundStrip, 4> strips{};
};

class AsyncVehicleBridge {
public:
    AsyncVehicleBridge(Vehicle& vehicle, Controls& controls)
        : vehicle_(&vehicle), runtime_(vehicle, controls) {}
    AsyncVehicleBridge(const AsyncVehicleBridge&) = delete;
    AsyncVehicleBridge& operator=(const AsyncVehicleBridge&) = delete;

    // ---- setup (before physics thread runs, or single-threaded) -------------------------------------------------
    /** Build and publish the initial wheel rays so the first game-thread trace has valid ray origins. */
    void seed_rays(const ChassisState& chassis, int rays_per_wheel) {
        RayFrame& rf = rays_tb_.write_buffer();
        build_rays_into(chassis, rays_per_wheel, rf);
        rays_tb_.publish();
    }

    // ---- game / render thread -----------------------------------------------------------------------------------
    bool submit_command(const rt::VehicleCommand& cmd) { return runtime_.submit(cmd); }
    bool submit_impact(const rt::ImpactCommand& imp) { return runtime_.submit_impact(imp); }

    /** Fetch the newest rays produced by the physics thread; returns true if rays_read() updated. */
    bool fetch_rays() { return rays_tb_.fetch(); }
    const RayFrame& current_rays() const { return rays_tb_.read_buffer(); }

    /** Fill ground planes/strips in place (vectors keep capacity across cycles), then call publish_ground(). */
    GroundFrame& ground_write_buffer() { return ground_tb_.write_buffer(); }
    void publish_ground() { ground_tb_.publish(); }

    template <typename F>
    std::size_t drain_records(F&& f) {
        return runtime_.drain([&](const rt::StepRecord& r) {
            record_history_step(r);
            f(r);
        });
    }
    bool latest_record(rt::StepRecord& out) {
        bool got = false;
        runtime_.drain([&](const rt::StepRecord& r) {
            record_history_step(r);
            out = r;
            got = true;
        });
        return got;
    }

    /**
     * Return an interpolated StepRecord (including all 4 WheelOutput poses and spin[4]) between the previous
     * and latest drained physics step at render blend factor `alpha` in [0, 1] (zero 1-step wheel lag).
     */
    rt::StepRecord interpolate_record(double alpha) const {
        if (!has_latest_) return rt::StepRecord{};
        return rt::blend(prev_record_, latest_record_, alpha);
    }

    bool sample_interpolated(double alpha, rt::StepRecord& out) const {
        if (!has_latest_) return false;
        out = rt::blend(prev_record_, latest_record_, alpha);
        return true;
    }

    /** Sample the render-side StepRecord snapshot ring at fractional tick time `tick_time`. */
    bool sample_at_tick(double tick_time, rt::StepRecord& out, double* alpha_out = nullptr) const {
        return history_.sample(tick_time, out, alpha_out);
    }

    // ---- physics thread (fixed rate, lock-free, wait-free) ------------------------------------------------------
    const VehicleOutput& step(const ChassisState& chassis, double dt) {
        ground_tb_.fetch();
        const GroundFrame& g = ground_tb_.read_buffer();
        const int per_wheel = (g.rays_per_wheel == 16 || g.rays_per_wheel == 3 || g.rays_per_wheel == 1)
                                  ? g.rays_per_wheel
                                  : 3;

        RayFrame& rf = rays_tb_.write_buffer();
        build_rays_into(chassis, per_wheel, rf);
        std::array<WheelContact, 4> contacts = resolve_contacts(rf, g, per_wheel);
        rays_tb_.publish();

        const rt::VehicleSettings& st = runtime_.current_command().settings;
        const int asphalt_idx = vehicle_->config().surface_index("asphalt");
        const Vec3 body_fwd = chassis.orientation.rotate({1, 0, 0});
        const Vec3 body_left = chassis.orientation.rotate({0, 1, 0});
        double rubber_sum = 0.0, marbles_sum = 0.0;
        int asphalt_hits = 0;

        if (st.street_surface_enabled) {
            weather_dt_accum_ += dt;
            if (++weather_tick_counter_ >= 20) {
                street_evo_.step_weather(st.rain_mm_per_hr, vehicle_->atmosphere().ambient_air_c, weather_dt_accum_);
                weather_dt_accum_ = 0.0;
                weather_tick_counter_ = 0;
            }
            for (int w = 0; w < 4; ++w) {
                if (!contacts[w].hit || contacts[w].surface != asphalt_idx) continue;
                const StreetSurfaceSample ss = street_evo_.sample_world(contacts[w].point.x, contacts[w].point.y);
                contacts[w].surface_mu_mult = ss.effective_mu_mult;
                contacts[w].marble_density = ss.marbles_0_to_1;
                contacts[w].water_depth_mm = std::max(contacts[w].water_depth_mm, ss.water_mm);
                if (contacts[w].track_temp_c <= -100.0) {
                    contacts[w].track_temp_c = ss.track_temp_c;
                }
                rubber_sum += ss.rubber_0_to_1;
                marbles_sum += ss.marbles_0_to_1;
                ++asphalt_hits;
            }
        }
        if (st.street_micro_roughness_enabled) {
            const int rc = std::max(0, std::min(4, st.street_road_class));
            street_micro_.config().road_class = static_cast<IsoRoadClass>(rc);
            street_micro_.config().base_water_mm = std::max(0.0, vehicle_->road_water_mm);
            for (int w = 0; w < 4; ++w) {
                if (!contacts[w].hit || contacts[w].surface != asphalt_idx) continue;
                const double half_w = 0.5 * vehicle_->config().tire(w).section_width_m;
                street_micro_.apply_micro_hazards(contacts[w].point, body_fwd, body_left, 0.085, half_w,
                                                  std::max(contacts[w].water_depth_mm, vehicle_->road_water_mm),
                                                  contacts[w].patch_profile);
            }
        }

        const VehicleOutput& out = runtime_.step(chassis, contacts, dt);

        // Push lock-free 400 Hz Direct-Drive FFB sample directly on the physics thread (zero 60 fps quantization!)
        ffb_sim_time_s_ += dt;
        rt::FfbShaperConfig ffb_cfg;
        ffb_cfg.gain = ffb_gain_.load(std::memory_order_relaxed);
        ffb_cfg.max_wheel_torque_nm = ffb_max_nm_.load(std::memory_order_relaxed);
        ffb_cfg.soft_clip_start = ffb_soft_clip_.load(std::memory_order_relaxed);
        ffb_cfg.min_force_norm = ffb_min_force_.load(std::memory_order_relaxed);
        const rt::FfbSample ffb = rt::shape_ffb_sample(out, runtime_.next_tick(), ffb_sim_time_s_, ffb_cfg);
        if (rt::FfbSample* slot = ffb_ring_.prepare()) {
            *slot = ffb;
            ffb_ring_.commit();
        }
        latest_ffb_norm_.store(ffb.normalized, std::memory_order_relaxed);
        latest_ffb_clip_.store(ffb.clipping, std::memory_order_relaxed);

        if (st.street_surface_enabled) {
            const double v_car = length(chassis.velocity);
            for (int w = 0; w < 4; ++w) {
                if (!contacts[w].hit || contacts[w].surface != asphalt_idx || !out.wheels[w].contact) continue;
                const double slip_p = std::abs(out.wheels[w].fx * out.wheels[w].slip_ratio * std::max(v_car, 1.0))
                                    + std::abs(out.wheels[w].fy * rs::det::sin(out.wheels[w].slip_angle) * std::max(v_car, 1.0));
                street_evo_.deposit_wheel_world(contacts[w].point.x, contacts[w].point.y,
                                                slip_p, v_car, out.wheels[w].load, dt);
            }
            if (asphalt_hits > 0) {
                last_street_rubber_.store(rubber_sum / asphalt_hits, std::memory_order_relaxed);
                last_street_marbles_.store(marbles_sum / asphalt_hits, std::memory_order_relaxed);
            }
        }
        return out;
    }

    double street_rubber_at_car() const { return last_street_rubber_.load(std::memory_order_relaxed); }
    double street_marbles_at_car() const { return last_street_marbles_.load(std::memory_order_relaxed); }
    StreetSurfaceEvolution& street_surface() { return street_evo_; }
    const StreetSurfaceEvolution& street_surface() const { return street_evo_; }

    /** Configure 400 Hz Direct-Drive FFB shaper lock-free from game/UI thread. */
    void set_ffb_config(const rt::FfbShaperConfig& c) {
        ffb_gain_.store(c.gain, std::memory_order_relaxed);
        ffb_max_nm_.store(c.max_wheel_torque_nm, std::memory_order_relaxed);
        ffb_soft_clip_.store(c.soft_clip_start, std::memory_order_relaxed);
        ffb_min_force_.store(c.min_force_norm, std::memory_order_relaxed);
    }
    /** Drain queued 400 Hz FFB samples lock-free on a dedicated DirectInput / HID / UE5 FFB consumer thread. */
    template <class Fn>
    std::size_t drain_ffb_samples(Fn&& fn) {
        std::size_t n = 0;
        while (const rt::FfbSample* s = ffb_ring_.front()) {
            fn(*s);
            ffb_ring_.pop();
            ++n;
        }
        return n;
    }
    float latest_ffb_normalized() const { return latest_ffb_norm_.load(std::memory_order_relaxed); }
    bool latest_ffb_clipping() const { return latest_ffb_clip_.load(std::memory_order_relaxed); }

    const rt::RuntimeStats& stats() const { return runtime_.stats; }
    rt::VehicleRuntime<>& runtime() { return runtime_; }
    const rt::VehicleRuntime<>& runtime() const { return runtime_; }

private:
    void build_rays_into(const ChassisState& chassis, int per_wheel, RayFrame& out) {
        out.rays_per_wheel = per_wheel;
        if (per_wheel == 16) {
            footprint_rays_ = vehicle_->wheel_footprint_16_rays(chassis);
            for (int w = 0; w < 4; ++w)
                for (int j = 0; j < 16; ++j) out.rays[w][j] = footprint_rays_[w].rays[j];
        } else if (per_wheel == 3) {
            patch_rays_ = vehicle_->wheel_contact_patch_rays(chassis);
            for (int w = 0; w < 4; ++w)
                for (int j = 0; j < 3; ++j) out.rays[w][j] = patch_rays_[w].rays[j];
        } else {
            const std::array<WheelRay, 4> r = vehicle_->wheel_rays(chassis);
            for (int w = 0; w < 4; ++w) out.rays[w][0] = r[w];
        }
        out.valid = true;
    }

    std::array<WheelContact, 4> resolve_contacts(const RayFrame& rf, const GroundFrame& g, int per_wheel) const {
        std::array<WheelContact, 4> contacts{};
        for (int w = 0; w < 4; ++w) {
            const double radius = vehicle_->config().tire(w).radius;
            auto hit = [&](int j) {
                if (g.has_strips && g.use_strip) {
                    WheelContact from_strip;
                    if (g.strips[w].lookup(rf.rays[w][j], from_strip)) return from_strip;
                }
                const GroundSample& s = g.planes[w][j];
                return intersect_ground_plane(rf.rays[w][j], s.hit, s.point, s.normal, s.surface, 0.05,
                                              s.water_depth_mm, s.surface_mu_mult, s.track_temp_c);
            };
            if (per_wheel == 16) {
                std::array<WheelContact, 16> sub{};
                for (int j = 0; j < 16; ++j) sub[j] = hit(j);
                contacts[w] = Vehicle::resolve_footprint_16(footprint_rays_[w], sub, radius);
            } else if (per_wheel == 3) {
                const std::array<WheelContact, 3> sub = {hit(0), hit(1), hit(2)};
                contacts[w] = Vehicle::resolve_contact_patch(patch_rays_[w], sub, radius);
            } else {
                contacts[w] = hit(0);
            }
        }
        return contacts;
    }

    Vehicle* vehicle_;
    rt::VehicleRuntime<> runtime_;
    TripleBuffer<RayFrame> rays_tb_;
    TripleBuffer<GroundFrame> ground_tb_;
    // game-thread interpolation state (updated by drain_records / latest_record)
    void record_history_step(const rt::StepRecord& r) {
        prev_record_ = has_latest_ ? latest_record_ : r;
        latest_record_ = r;
        has_latest_ = true;
        history_.push(r);
    }
    bool has_latest_ = false;
    rt::StepRecord prev_record_{};
    rt::StepRecord latest_record_{};
    SnapshotHistory<rt::StepRecord, 16> history_{};
    // physics-thread only scratch (kept as members so resolve_contacts avoids recomputing rays)
    std::array<WheelContactPatchRays, 4> patch_rays_{};
    std::array<WheelFootprint16Rays, 4> footprint_rays_{};
    StreetSurfaceEvolution street_evo_{4000.0, 200, 6.75, 0.02};
    StreetMicroGround street_micro_{};
    int weather_tick_counter_ = 0;
    double weather_dt_accum_ = 0.0;
    std::atomic<double> last_street_rubber_{0.0};
    std::atomic<double> last_street_marbles_{0.0};
    // Lock-free 400 Hz Direct-Drive FFB stream (physics thread -> native HID/DirectInput/UE5 FFB thread)
    SpscRing<rt::FfbSample, 256> ffb_ring_;
    double ffb_sim_time_s_ = 0.0;
    std::atomic<double> ffb_gain_{1.0};
    std::atomic<double> ffb_max_nm_{15.0};
    std::atomic<double> ffb_soft_clip_{0.80};
    std::atomic<double> ffb_min_force_{0.0};
    std::atomic<float> latest_ffb_norm_{0.0f};
    std::atomic<bool> latest_ffb_clip_{false};
};

// ---- UE 5.8 Wheel State, Telemetry, Wheel Interpolation & Crash Morph-Target Helpers ----------------------------

struct UeWheelState {
    bool in_contact = false;
    UeVec3 world_center_cm{};
    UeVec3 contact_point_world_cm{};
    float steer_angle_rad = 0.0f;
    float steer_angle_deg = 0.0f;
    float camber_angle_deg = 0.0f;
    float spin_angle_rad = 0.0f;
    float angular_velocity_rads = 0.0f;
    float normal_load_n = 0.0f;
    float suspension_compression_cm = 0.0f;
    float slip_ratio = 0.0f;
    float slip_angle_deg = 0.0f;
    float surface_temp_c = 80.0f;
    float carcass_temp_c = 80.0f;
    float pressure_kpa = 220.0f;
    float brake_disc_temp_c = 45.0f;
    // Kinematic suspension & 3-node tyre fields exposed on FOpenGridWheelState:
    float toe_angle_deg = 0.0f;
    float caster_angle_deg = 0.0f;
    float kpi_angle_deg = 0.0f;
    float scrub_radius_cm = 0.0f;
    float motion_ratio = 1.0f;
    float inner_air_temp_c = 53.0f;
    float flash_temp_c = 80.0f;
    float flat_spot_depth_mm = 0.0f;
    float cavity_ring_gain = 0.0f;
    float sidewall_rollover = 0.0f;
    float sidewall_damage = 0.0f;
    float rim_strike_force_n = 0.0f;
    float carcass_hysteresis_w = 0.0f;
    float adhesion_ratio = 1.0f;
    float pneumatic_trail_cm = 0.0f;
    // PR-P2..P5 per-wheel thermal ribs, terramechanics, MR dampers & 3-node brake telemetry:
    float inner_temp_c = 80.0f;
    float middle_temp_c = 80.0f;
    float outer_temp_c = 80.0f;
    float soil_sinkage_cm = 0.0f;
    float soil_drag_n = 0.0f;
    float mr_damper_scale = 1.0f;
    float damper_oil_temp_c = 45.0f;
    float brake_pad_temp_c = 120.0f;
    float pad_knockback_mm = 0.0f;
    // F1/DiL tier pack: 4-node brake skin/glaze, 5th tire rim thermal node & MF-Swift 6-DOF rigid-ring belt
    float brake_skin_temp_c = 45.0f;
    float brake_glaze_factor = 0.0f;
    float rim_temp_c = 35.0f;
    float belt_torsion_deg = 0.0f;
    float belt_lateral_cm = 0.0f;
    float belt_yaw_deg = 0.0f;
    float belt_vertical_cm = 0.0f;
};

struct UeCrushMorphWeights {
    float crush_front = 0.0f;
    float crush_rear = 0.0f;
    float crush_left = 0.0f;
    float crush_right = 0.0f;
    float crush_top = 0.0f;
    float crush_hood = 0.0f;
};

/**
 * Compute the render interpolation factor alpha in [0, 1] of `render_chassis` between `prev_chassis` and `curr_chassis`.
 */
inline double compute_render_alpha(const ChassisState& prev_chassis, const ChassisState& curr_chassis,
                                   const ChassisState& render_chassis) {
    const Vec3 d = curr_chassis.position - prev_chassis.position;
    const double d2 = dot(d, d);
    if (d2 > 1e-8) {
        return clamp(dot(render_chassis.position - prev_chassis.position, d) / d2, 0.0, 1.0);
    }
    return 1.0;
}

/**
 * Interpolate a wheel's pose in body-local space between `prev` and `curr` StepRecords and transform to world space
 * using `render_chassis` (the game-thread interpolated rigid-body pose) so wheels never lag the chassis by one step.
 */
inline void interpolate_wheel_pose(const rt::StepRecord& prev, const rt::StepRecord& curr,
                                   const ChassisState& render_chassis, double alpha, int wheel_index,
                                   Vec3& out_world_center_m, double& out_steer_rad, double& out_spin_rad,
                                   double& out_toe_rad, double& out_camber_rad) {
    const int w = std::max(0, std::min(3, wheel_index));
    const double t = clamp(alpha, 0.0, 1.0);
    const Vec3 local_prev = prev.chassis.orientation.inv_rotate(prev.out.wheels[w].centre_world - prev.chassis.position);
    const Vec3 local_curr = curr.chassis.orientation.inv_rotate(curr.out.wheels[w].centre_world - curr.chassis.position);
    const Vec3 local_blend = lerp(local_prev, local_curr, t);
    out_world_center_m = render_chassis.position + render_chassis.orientation.rotate(local_blend);
    out_steer_rad = lerp(prev.out.wheels[w].steer_angle, curr.out.wheels[w].steer_angle, t);
    out_toe_rad = lerp(prev.out.wheels[w].toe_angle, curr.out.wheels[w].toe_angle, t);
    out_camber_rad = lerp(prev.out.wheels[w].camber, curr.out.wheels[w].camber, t);
    out_spin_rad = lerp_angle(prev.spin[w], curr.spin[w], t);
}

/**
 * Populate a UeWheelState (backing FOpenGridWheelState) from a WheelOutput and interpolated pose values.
 */
inline UeWheelState make_ue_wheel_state(const WheelOutput& w, double tire_radius_m,
                                        const Vec3& interp_world_center_m, double interp_steer_rad,
                                        double interp_spin_rad, double interp_toe_rad, double interp_camber_rad) {
    constexpr double kRadToDeg = 180.0 / kPi;
    UeWheelState st{};
    st.in_contact = w.contact;
    st.world_center_cm = pos_to_ue(interp_world_center_m);
    st.contact_point_world_cm = pos_to_ue(w.contact_point);
    st.steer_angle_rad = static_cast<float>(interp_steer_rad);
    st.steer_angle_deg = static_cast<float>(interp_steer_rad * kRadToDeg);
    st.camber_angle_deg = static_cast<float>(interp_camber_rad * kRadToDeg);
    st.spin_angle_rad = static_cast<float>(interp_spin_rad);
    st.angular_velocity_rads = static_cast<float>(w.angular_velocity);
    st.normal_load_n = static_cast<float>(w.load);
    st.suspension_compression_cm = static_cast<float>(w.compression * kMetersToCm);
    st.slip_ratio = static_cast<float>(w.slip_ratio);
    st.slip_angle_deg = static_cast<float>(w.slip_angle * kRadToDeg);
    st.surface_temp_c = static_cast<float>(w.condition.surface_c);
    st.carcass_temp_c = static_cast<float>(w.condition.temperature_c);
    st.pressure_kpa = static_cast<float>(w.condition.pressure_kpa > 0.0
                                             ? w.condition.pressure_kpa
                                             : w.condition.ideal_gas_pressure_kpa());
    st.brake_disc_temp_c = static_cast<float>(w.brake_temp_c);
    st.toe_angle_deg = static_cast<float>(interp_toe_rad * kRadToDeg);
    st.caster_angle_deg = static_cast<float>(w.caster_angle * kRadToDeg);
    st.kpi_angle_deg = static_cast<float>(w.kpi_angle * kRadToDeg);
    st.scrub_radius_cm = static_cast<float>(w.scrub_radius_m * kMetersToCm);
    st.motion_ratio = static_cast<float>(w.motion_ratio);
    st.inner_air_temp_c = static_cast<float>(w.condition.inner_air_c);
    st.flash_temp_c = static_cast<float>(w.condition.flash_c);
    st.flat_spot_depth_mm = static_cast<float>(w.condition.flat_spot_depth_mm);
    const TireAcousticSource ac = w.condition.compute_acoustics(
        w.angular_velocity, tire_radius_m, std::abs(w.unsprung_vel_mps));
    st.cavity_ring_gain = static_cast<float>(ac.cavity_ring_gain);
    st.sidewall_rollover = static_cast<float>(w.sidewall_rollover);
    st.sidewall_damage = static_cast<float>(w.sidewall_damage);
    st.rim_strike_force_n = static_cast<float>(w.rim_strike_force_n);
    st.carcass_hysteresis_w = static_cast<float>(w.carcass_hysteresis_w);
    st.adhesion_ratio = static_cast<float>(w.adhesion_ratio);
    st.pneumatic_trail_cm = static_cast<float>(w.pneumatic_trail_m * kMetersToCm);
    st.inner_temp_c = static_cast<float>(w.condition.inner_c);
    st.middle_temp_c = static_cast<float>(w.condition.middle_c);
    st.outer_temp_c = static_cast<float>(w.condition.outer_c);
    st.soil_sinkage_cm = static_cast<float>(w.soil_sinkage_m * kMetersToCm);
    st.soil_drag_n = static_cast<float>(w.soil_drag_n);
    st.mr_damper_scale = static_cast<float>(w.mr_damper_scale);
    st.damper_oil_temp_c = static_cast<float>(w.damper_oil_temp_c);
    st.brake_pad_temp_c = static_cast<float>(w.brake_pad_temp_c);
    st.pad_knockback_mm = static_cast<float>(w.pad_knockback_mm);
    st.brake_skin_temp_c = static_cast<float>(w.brake_skin_temp_c);
    st.brake_glaze_factor = static_cast<float>(w.brake_glaze_factor);
    st.rim_temp_c = static_cast<float>(w.rim_temp_c);
    st.belt_torsion_deg = static_cast<float>(w.belt_torsion_rad * kRadToDeg);
    st.belt_lateral_cm = static_cast<float>(w.belt_lateral_m * kMetersToCm);
    st.belt_yaw_deg = static_cast<float>(w.belt_yaw_rad * kRadToDeg);
    st.belt_vertical_cm = static_cast<float>(w.belt_vertical_m * kMetersToCm);
    return st;
}

/**
 * Compute straight-cut / helical transmission gear tooth mesh whine frequency (Hz) from wheel/engine speed and engaged gear ratio.
 */
inline float compute_gear_whine_hz(const VehicleOutput& out, const CarConfig& cfg) {
    if (out.gear == 1 || out.gear < 0 || out.gear >= static_cast<int>(cfg.drivetrain.gear_ratios.size())) {
        return 0.0f;
    }
    const double ratio = std::abs(cfg.drivetrain.gear_ratios[out.gear]);
    if (ratio <= 1e-3) return 0.0f;
    double mean_wheel_omega = 0.0;
    for (int w = 0; w < 4; ++w) mean_wheel_omega += std::abs(out.wheels[w].angular_velocity);
    mean_wheel_omega *= 0.25;
    const double wheel_rps = mean_wheel_omega / (2.0 * kPi);
    const double final_drive = std::max(0.5, cfg.drivetrain.final_drive);
    const double engine_out_rps = (std::max(0.0, out.engine_rpm) / 60.0) / ratio;
    const double driveshaft_rps = std::max(wheel_rps * final_drive, engine_out_rps);
    double driven_teeth = 22.0 + 2.5 * clamp(static_cast<double>(out.gear), 0.0, 7.0);
    if (out.gear < static_cast<int>(cfg.drivetrain.gear_teeth.size()) &&
        cfg.drivetrain.gear_teeth[out.gear][0] > 0) {
        driven_teeth = static_cast<double>(cfg.drivetrain.gear_teeth[out.gear][0]);
    }
    return static_cast<float>(driveshaft_rps * driven_teeth);
}

/**
 * Compute the 6 normalized directional crash morph-target weights (crush_front, crush_rear, crush_left,
 * crush_right, crush_top, crush_hood in 0..1) from zone damage and 8-node perimeter crush weights.
 */
inline UeCrushMorphWeights compute_crush_morph_weights(const std::array<double, 4>& zone,
                                                       const std::array<double, 8>& node_norm,
                                                       bool hood_unlatched = false,
                                                       double top_impact_factor = 0.0) {
    UeCrushMorphWeights m{};
    const double front_nodes = std::max(node_norm[NodeFrontCenter],
                                        0.5 * (node_norm[NodeFLCorner] + node_norm[NodeFRCorner]));
    const double rear_nodes = std::max(node_norm[NodeRearCenter],
                                       0.5 * (node_norm[NodeRLCorner] + node_norm[NodeRRCorner]));
    m.crush_front = static_cast<float>(clamp(std::max(zone[ZoneFront], front_nodes), 0.0, 1.0));
    m.crush_rear = static_cast<float>(clamp(std::max(zone[ZoneRear], rear_nodes), 0.0, 1.0));
    m.crush_left = static_cast<float>(clamp(std::max(zone[ZoneLeft], node_norm[NodeLeftFlank]), 0.0, 1.0));
    m.crush_right = static_cast<float>(clamp(std::max(zone[ZoneRight], node_norm[NodeRightFlank]), 0.0, 1.0));
    const double side_cabin = 0.35 * (static_cast<double>(m.crush_left) + static_cast<double>(m.crush_right));
    m.crush_top = static_cast<float>(clamp(std::max(top_impact_factor, side_cabin), 0.0, 1.0));
    const double hood_raw = std::max(node_norm[NodeFrontCenter] * 1.15,
                                     hood_unlatched ? std::max(0.5, zone[ZoneFront]) : zone[ZoneFront] * 0.85);
    m.crush_hood = static_cast<float>(clamp(hood_raw, 0.0, 1.0));
    return m;
}

inline UeCrushMorphWeights compute_crush_morph_weights(const DamageReport& dmg) {
    const double top_impact = (dmg.last_impact_point.z > 0.35 && dmg.impacts > 0)
                                  ? clamp(dmg.total_energy_kj / 250.0, 0.0, 1.0)
                                  : 0.0;
    return compute_crush_morph_weights(dmg.zone, dmg.node_norm, dmg.hood_unlatched, top_impact);
}

// ---- PR-P22: 400 Hz Physics-Driven UE 5.8 Cockpit Immersion (Micro-Shake, Windshield Rain & Wiper, Dash) ------
struct UeCockpitImmersionState {
    UeVec3 shake_offset_cm{};           // 3-axis damped cockpit/helmet camera offset in UE cm (~0.4-1.0 cm on rough rally road)
    float  shake_pitch_deg = 0.0f;      // high-frequency dash/head pitch jolt (deg)
    float  shake_roll_deg = 0.0f;       // high-frequency dash/head roll jolt (deg)
    float  rain_intensity_norm = 0.0f;  // 0..1 normalized rainfall rate driving OpenGridWindshieldRain.ush
    float  windshield_rain_flow = 0.0f; // accumulated airflow integral (smears raindrops outward as v^2 increases)
    float  wiper_phase = 0.0f;          // 0..1 continuous wiper sweep phase (0 = parked)
    float  wiper_period_s = 1.6f;       // current wiper sweep cycle period in seconds (faster in heavy rain)
    bool   wipers_active = false;       // auto-enabled when rain_mm_per_hr > 0.2 or standing spray > 0.1 mm
    float  road_wetness_rut_mask = 0.0f;// 0..1 live wheel-rut puddle wetness driving OpenGridWetRoadPuddles.ush
    float  rain_glass_audio_gain = 0.0f;// 0..1 MetaSound gain for sfx_rain_windshield_loop.wav
    float  wiper_wet_audio_gain = 0.0f; // 0..1 MetaSound gain for sfx_wiper_sweep_wet.wav
    float  wiper_squeak_audio_gain = 0.0f; // 0..1 MetaSound gain for sfx_wiper_squeak_damp.wav (peaks on damp glass)
    int    dash_gear = 1;               // 0=R, 1=N, 2..=forward gear (minimal motorsport cockpit dash)
    float  dash_speed_kph = 0.0f;       // km/h
    float  dash_water_temp_c = 88.0f;   // coolant temperature proxy (C)
    float  dash_shift_light = 0.0f;     // 0..1 progressive LED shift bar (0 below 75% redline, 1 at 97% redline)
};

class CockpitImmersionIntegrator {
public:
    void reset() {
        vel_m_ = {0, 0, 0};
        pos_m_ = {0, 0, 0};
        prev_unsprung_z_ = 0.0;
        rain_flow_ = 0.0;
        wiper_phase_ = 0.0;
        have_prev_ = false;
    }

    UeCockpitImmersionState step(const VehicleOutput& out, const CarConfig& cfg,
                                 double dt, double rain_mm_per_hr, double max_water_depth_mm = 0.0) {
        UeCockpitImmersionState s{};
        if (dt <= 0.0 || dt > 0.1) dt = 1.0 / 60.0;

        // 1. Physically driven cockpit micro-shake (2nd-order damped spring-mass @ ~6.5 Hz, zeta=0.38):
        //    excited by mean wheel unsprung vertical velocity changes, left/right kerb asymmetry, & rim strikes.
        double mean_uz = 0.0;
        double lr_diff = 0.0;
        double fb_diff = 0.0;
        double rim_impulse = 0.0;
        for (int w = 0; w < 4; ++w) {
            const double uz = out.wheels[w].unsprung_vel_mps;
            mean_uz += 0.25 * uz;
            rim_impulse = std::max(rim_impulse, out.wheels[w].rim_strike_force_n / 18000.0);
        }
        lr_diff = 0.5 * ((out.wheels[FL].unsprung_vel_mps + out.wheels[RL].unsprung_vel_mps)
                       - (out.wheels[FR].unsprung_vel_mps + out.wheels[RR].unsprung_vel_mps));
        fb_diff = 0.5 * ((out.wheels[FL].unsprung_vel_mps + out.wheels[FR].unsprung_vel_mps)
                       - (out.wheels[RL].unsprung_vel_mps + out.wheels[RR].unsprung_vel_mps));

        const double duz_dt = have_prev_ ? clamp((mean_uz - prev_unsprung_z_) / dt, -80.0, 80.0) : 0.0;
        prev_unsprung_z_ = mean_uz;
        have_prev_ = true;

        // Excite 3-axis cockpit head/dash spring-damper (natural frequency ~6.5 Hz, matching real rally dash shake)
        constexpr double kWn = 2.0 * kPi * 6.5;
        constexpr double kZeta = 0.38;
        const Vec3 drive{
            clamp(-0.14 * fb_diff, -16.0, 16.0),
            clamp( 0.18 * lr_diff, -16.0, 16.0),
            clamp(-0.85 * duz_dt - 14.0 * mean_uz - 16.0 * clamp(rim_impulse, 0.0, 1.5), -60.0, 60.0),
        };
        const Vec3 acc = drive - pos_m_ * (kWn * kWn) - vel_m_ * (2.0 * kZeta * kWn);
        vel_m_ = vel_m_ + acc * dt;
        pos_m_ = pos_m_ + vel_m_ * dt;
        // Soft physical clamp so violent crashes never clip the camera outside the cockpit
        pos_m_.x = clamp(pos_m_.x, -0.025, 0.025);
        pos_m_.y = clamp(pos_m_.y, -0.025, 0.025);
        pos_m_.z = clamp(pos_m_.z, -0.030, 0.030);

        s.shake_offset_cm = pos_to_ue(pos_m_);
        s.shake_pitch_deg = static_cast<float>(clamp(fb_diff * 0.45 + pos_m_.z * 28.0, -3.5, 3.5));
        s.shake_roll_deg  = static_cast<float>(clamp(lr_diff * 0.55 + pos_m_.y * 24.0, -3.5, 3.5));

        // 2. Windshield rain airflow integral, wiper phase & MetaSound audio gains
        const double rain_norm = clamp(rain_mm_per_hr / 12.0, 0.0, 1.0);
        const double wet_norm  = clamp(std::max(rain_norm, max_water_depth_mm / 2.5), 0.0, 1.0);
        const double speed_norm = clamp(out.speed / 38.9, 0.0, 1.5);  // 1.0 @ 140 km/h
        rain_flow_ += dt * (0.18 + 1.85 * speed_norm * speed_norm) * (0.25 + 0.75 * wet_norm);
        if (rain_flow_ > 1e5) rain_flow_ -= 1e5;

        const bool want_wipers = (rain_mm_per_hr > 0.25) || (max_water_depth_mm > 0.15 && out.speed > 5.0);
        const double period_s = clamp(1.85 - 1.05 * rain_norm, 0.72, 1.85);
        double wiper_vel = 0.0;
        if (want_wipers) {
            wiper_phase_ += dt / period_s;
            if (wiper_phase_ >= 1.0) wiper_phase_ -= std::floor(wiper_phase_);
            wiper_vel = std::abs(std::sin(2.0 * kPi * wiper_phase_));
        } else if (wiper_phase_ > 0.002) {
            // Smoothly return blade to park position when rain stops
            wiper_phase_ = std::max(0.0, wiper_phase_ - dt / 0.85);
            wiper_vel = 0.5;
        } else {
            wiper_phase_ = 0.0;
        }

        s.rain_intensity_norm = static_cast<float>(rain_norm);
        s.windshield_rain_flow = static_cast<float>(rain_flow_);
        s.wiper_phase = static_cast<float>(wiper_phase_);
        s.wiper_period_s = static_cast<float>(period_s);
        s.wipers_active = want_wipers || (wiper_phase_ > 0.002);
        s.road_wetness_rut_mask = static_cast<float>(wet_norm);
        s.rain_glass_audio_gain = static_cast<float>(clamp(rain_norm * (0.55 + 0.45 * clamp(speed_norm, 0.0, 1.0)), 0.0, 1.0));
        s.wiper_wet_audio_gain = static_cast<float>(s.wipers_active ? wiper_vel * (0.35 + 0.65 * rain_norm) : 0.0);
        // Damp rubber squeak peaks when glass is lightly damp (rain_norm ~ 0.05..0.30) near sweep reversals
        const double damp_band = (rain_norm > 0.02 && rain_norm < 0.35) ? (1.0 - rain_norm / 0.35) : 0.0;
        s.wiper_squeak_audio_gain = static_cast<float>(s.wipers_active ? wiper_vel * damp_band * 0.85 : 0.0);

        // 3. Minimal motorsport dash telemetry (gear, km/h, coolant temp, shift LED bar)
        s.dash_gear = out.gear;
        s.dash_speed_kph = static_cast<float>(out.speed * 3.6);
        s.dash_water_temp_c = static_cast<float>(clamp(78.0 + 0.16 * std::max(0.0, out.oil_temp_c - 60.0), 75.0, 118.0));
        const double redline = std::max(4000.0, cfg.engine.redline_rpm);
        s.dash_shift_light = static_cast<float>(clamp((out.engine_rpm / redline - 0.75) / 0.22, 0.0, 1.0));
        return s;
    }

private:
    Vec3 vel_m_{};
    Vec3 pos_m_{};
    double prev_unsprung_z_ = 0.0;
    double rain_flow_ = 0.0;
    double wiper_phase_ = 0.0;
    bool have_prev_ = false;
};

}  // namespace rs::ue5
