// Apache-2.0 — Implementation of OpenGrid Flat C99 ABI (core/include/rs/c_api.h).

#define OPENGRID_CAPI_EXPORTS 1
#include "rs/c_api.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstring>
#include <fstream>
#include <memory>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#include "rs/config.hpp"
#include "rs/controls.hpp"
#include "rs/math.hpp"
#include "rs/route.hpp"
#include "rs/sim.hpp"
#include "rs/telemetry.hpp"
#include "rs/track_3d.hpp"
#include "rs/vehicle.hpp"

namespace {

constexpr double kGravity = 9.80665;
thread_local std::string g_last_error;

void set_error(const std::string& msg) {
    g_last_error = msg;
}

bool ends_with_icase(const std::string& s, const std::string& suffix) {
    if (s.size() < suffix.size()) return false;
    const std::size_t off = s.size() - suffix.size();
    for (std::size_t i = 0; i < suffix.size(); ++i) {
        if (std::tolower(static_cast<unsigned char>(s[off + i])) !=
            std::tolower(static_cast<unsigned char>(suffix[i]))) {
            return false;
        }
    }
    return true;
}

double wrap_angle(double d) {
    while (d > rs::kPi) d -= 2.0 * rs::kPi;
    while (d < -rs::kPi) d += 2.0 * rs::kPi;
    return d;
}

rs::Route load_tum_csv_route(const std::string& path) {
    std::ifstream f(path);
    if (!f) throw std::runtime_error("cannot open CSV track: " + path);

    std::vector<std::array<double, 4>> pts;
    std::string line;
    while (std::getline(f, line)) {
        const std::size_t first = line.find_first_not_of(" \t\r\n");
        if (first == std::string::npos || line[first] == '#') continue;
        for (char& ch : line) {
            if (ch == ',') ch = ' ';
        }
        std::istringstream iss(line);
        std::array<double, 4> row{};
        if (iss >> row[0] >> row[1] >> row[2] >> row[3]) {
            pts.push_back(row);
        }
    }
    if (pts.size() < 4) {
        throw std::runtime_error("CSV track has fewer than 4 samples: " + path);
    }

    const int n = static_cast<int>(pts.size());
    std::vector<rs::RouteSample> samples(static_cast<std::size_t>(n));
    std::vector<double> headings(static_cast<std::size_t>(n), 0.0);
    for (int i = 0; i < n; ++i) {
        const auto& a = pts[static_cast<std::size_t>(i)];
        const auto& b = pts[static_cast<std::size_t>((i + 1) % n)];
        headings[static_cast<std::size_t>(i)] = std::atan2(b[1] - a[1], b[0] - a[0]);
        samples[static_cast<std::size_t>(i)].p = {a[0], a[1], 0.0};
        samples[static_cast<std::size_t>(i)].width_right = a[2];
        samples[static_cast<std::size_t>(i)].width_left = a[3];
        samples[static_cast<std::size_t>(i)].heading = headings[static_cast<std::size_t>(i)];
    }
    for (int i = 0; i < n; ++i) {
        const int prev = (i + n - 2) % n;
        const int next = (i + 2) % n;
        const double ds = rs::length(
            samples[static_cast<std::size_t>(next)].p - samples[static_cast<std::size_t>(prev)].p);
        samples[static_cast<std::size_t>(i)].curvature =
            ds > 1e-6 ? wrap_angle(headings[static_cast<std::size_t>(next)] - headings[static_cast<std::size_t>(prev)]) / ds : 0.0;
    }
    return rs::Route::from_samples(std::move(samples), true);
}

// Skidpad / Cone / Kerb / Puddle ground for zero-GPU 2D controller driving & kerb feel verification.
// Geometry (matched identically by tools/drive2d/skidpad_harness.py):
//   - Straight rumble kerb strip: x in [35, 75], y in [2.6, 4.4], 5.0 cm trapezoidal + 1.8 m corrugation
//   - Skidpad apex kerb arc: circle centered at (0, 36), radius in [22.2, 24.0], x >= 0, 4.5 cm raised
//   - Standing-water puddle zone: x in [-55, -20], y in [-12, 12], 3.5 mm water depth
class SkidpadGround final : public rs::Ground {
public:
    static double height_at(double x, double y, double& out_mu, double& out_water_mm, bool& out_kerb) {
        out_mu = 1.0;
        out_water_mm = 0.0;
        out_kerb = false;

        // 1. Straight painted rumble kerb strip
        if (x >= 35.0 && x <= 75.0 && y >= 2.6 && y <= 4.4) {
            const double edge_y = std::min((y - 2.6) / 0.25, (4.4 - y) / 0.25);
            const double edge_x = std::min((x - 35.0) / 0.40, (75.0 - x) / 0.40);
            const double ramp = rs::clamp(std::min(edge_y, edge_x), 0.0, 1.0);
            const double ripple = 0.78 + 0.22 * std::sin(2.0 * rs::kPi * x / 1.8);
            out_mu = 0.90;
            out_kerb = true;
            return 0.050 * ramp * ripple;
        }

        // 2. Skidpad circle inner apex kerb (center (0, 36), r in [22.2, 24.0], x >= 0)
        const double dx = x;
        const double dy = y - 36.0;
        const double r = std::hypot(dx, dy);
        if (x >= 0.0 && r >= 22.2 && r <= 24.0) {
            const double edge_r = std::min((r - 22.2) / 0.22, (24.0 - r) / 0.22);
            const double edge_x = rs::clamp(x / 0.40, 0.0, 1.0);
            const double ramp = rs::clamp(std::min(edge_r, edge_x), 0.0, 1.0);
            const double theta = std::atan2(dy, dx);
            const double ripple = 0.80 + 0.20 * std::sin(theta * 48.0);
            out_mu = 0.91;
            out_kerb = true;
            return 0.045 * ramp * ripple;
        }

        // 3. Standing-water puddle zone
        if (x >= -55.0 && x <= -20.0 && y >= -12.0 && y <= 12.0) {
            const double ex = std::min((x + 55.0) / 2.5, (-20.0 - x) / 2.5);
            const double ey = std::min((y + 12.0) / 2.5, (12.0 - y) / 2.5);
            const double ramp = rs::clamp(std::min(ex, ey), 0.0, 1.0);
            out_water_mm = 3.5 * ramp;
            out_mu = 1.0 - 0.16 * ramp;
        }
        return 0.0;
    }

    rs::WheelContact raycast(const rs::WheelRay& ray) const override {
        rs::WheelContact hit;
        if (ray.direction.z >= -1e-6) return hit;

        // First-order intersection with z = 0 plane, then refine with local height h(x, y)
        double t = -ray.origin.z / ray.direction.z;
        if (t < 0.0) return hit;
        double hx = ray.origin.x + ray.direction.x * t;
        double hy = ray.origin.y + ray.direction.y * t;

        double mu = 1.0;
        double water = 0.0;
        bool is_kerb = false;
        double hz = height_at(hx, hy, mu, water, is_kerb);

        // One fixed-point refinement for exact raised kerb contact distance
        t = (hz - ray.origin.z) / ray.direction.z;
        if (t < 0.0 || t > ray.length) return hit;
        hx = ray.origin.x + ray.direction.x * t;
        hy = ray.origin.y + ray.direction.y * t;
        hz = height_at(hx, hy, mu, water, is_kerb);

        // Finite-difference surface normal for smooth kerb climb pitch/roll
        double dummy_mu = 1.0, dummy_w = 0.0;
        bool dummy_k = false;
        const double eps = 0.06;
        const double hxp = height_at(hx + eps, hy, dummy_mu, dummy_w, dummy_k);
        const double hxm = height_at(hx - eps, hy, dummy_mu, dummy_w, dummy_k);
        const double hyp = height_at(hx, hy + eps, dummy_mu, dummy_w, dummy_k);
        const double hym = height_at(hx, hy - eps, dummy_mu, dummy_w, dummy_k);
        const double dzdx = (hxp - hxm) / (2.0 * eps);
        const double dzdy = (hyp - hym) / (2.0 * eps);

        hit.hit = true;
        hit.distance = t;
        hit.point = {hx, hy, hz};
        hit.normal = rs::normalized(rs::Vec3{-dzdx, -dzdy, 1.0});
        hit.surface = 0;
        hit.water_depth_mm = water;
        hit.surface_mu_mult = mu;

        if (is_kerb) {
            // Populate 4x4 contact patch height profile so the brush patch resolves partial kerb loading
            hit.patch_profile.has_height_map = true;
            const rs::Vec3 fwd = rs::normalized(rs::Vec3{ray.forward.x, ray.forward.y, 0.0});
            const rs::Vec3 left{-fwd.y, fwd.x, 0.0};
            for (int r = 0; r < rs::kPatchRows; ++r) {
                const double lx = (-0.75 + 0.5 * r) * 0.10;
                for (int c = 0; c < rs::kPatchCols; ++c) {
                    const double ly = (-0.75 + 0.5 * c) * 0.11;
                    const double px = hx + fwd.x * lx + left.x * ly;
                    const double py = hy + fwd.y * lx + left.y * ly;
                    double cmu = 1.0, cw = 0.0;
                    bool ck = false;
                    const double pz = height_at(px, py, cmu, cw, ck);
                    const std::size_t idx = static_cast<std::size_t>(r * rs::kPatchCols + c);
                    hit.patch_profile.road_dz_m[idx] = pz - hz;
                    hit.patch_profile.mu_cell[idx] = cmu;
                    hit.patch_profile.contact_mask[idx] = true;
                }
            }
        }
        return hit;
    }
};

void enable_full_stack(rs::Simulation& sim) {
    sim.dt = 1.0 / 400.0;
    sim.use_contact_patch = true;

    rs::Vehicle& v = sim.vehicle;
    v.unsprung_dynamics_enabled = true;
    v.tire_zones_enabled = true;
    v.tire_patch_grid_enabled = true;
    v.terramechanics_enabled = true;
    v.damage_enabled = true;

    v.aero_wake().yaw_aero_enabled = true;

    auto& cd = v.chassis_dynamics();
    cd.chassis_flex_enabled = true;
    cd.active_yaw_control_enabled = true;
    cd.active_aero_enabled = true;
    cd.brake_fluid_boil_enabled = true;
    cd.bushing_compliance_enabled = true;
    cd.progressive_bump_stops_enabled = true;
    cd.kingpin_3d_ffb_enabled = true;
    cd.elastic_column_enabled = true;
    cd.damper_thermal_fade_enabled = true;
    cd.fuel_slosh_enabled = true;
    cd.crank_roll_reaction_enabled = true;
    cd.brake_3node_enabled = true;
    cd.series_tire_compliance_enabled = true;
    cd.unified_modal_belt_enabled = true;
    cd.rim_thermal_node_enabled = true;
    cd.brake_4node_skin_enabled = true;

    auto& eng = v.engine_systems();
    eng.torsional_compliance_enabled = true;
    eng.dog_box_flat_shift_cut = true;
    eng.wear_enabled = false;
    eng.fuel_consumption_enabled = true;

    auto& atm = v.atmosphere();
    atm.enabled = true;
    atm.altitude_m = 100.0;
    atm.ambient_air_c = 22.0;
    atm.track_surface_c = 30.0;
    atm.humidity_0_to_1 = 0.45;

    auto& as = v.assists();
    as.abs = true;
    as.tc = true;
    as.esc = false;
}

void quat_to_euler_zyx(const rs::Quat& q, double& roll, double& pitch, double& yaw) {
    const double sinr = 2.0 * (q.w * q.x + q.y * q.z);
    const double cosr = 1.0 - 2.0 * (q.x * q.x + q.y * q.y);
    roll = std::atan2(sinr, cosr);

    const double sinp = rs::clamp(2.0 * (q.w * q.y - q.z * q.x), -1.0, 1.0);
    pitch = std::asin(sinp);

    const double siny = 2.0 * (q.w * q.z + q.x * q.y);
    const double cosy = 1.0 - 2.0 * (q.y * q.y + q.z * q.z);
    yaw = std::atan2(siny, cosy);
}

}  // namespace

struct OgSimHandle {
    rs::CarConfig cfg;
    std::shared_ptr<const rs::Ground> ground;
    std::unique_ptr<rs::Simulation> sim;
    std::unique_ptr<rs::Controls> controls;
    bool has_route = false;
    rs::Route route;
    int route_hint = -1;
    double last_s = 0.0;
    rs::Vec3 last_pos{};

    // Lap & exploit-detector accumulators
    int lap_count = 0;
    double lap_start_time = 0.0;
    double last_lap_s = 0.0;
    double best_lap_s = 0.0;
    double distance_m = 0.0;
    double abs_abuse_s = 0.0;
    double off_track_s = 0.0;
    double peak_total_g = 0.0;
    int kerb_hit_count = 0;
    bool prev_on_kerb = false;
    bool nan_detected = false;

    // Last driver input (for MoTeC sample generation)
    rs::DriverInput last_driver_input{};

    // MoTeC logger (opt-in so stepping stays 100% zero-alloc when disabled)
    bool motec_recording = false;
    rs::MotecLogger motec;
};

namespace {

void fill_observation(const OgSimHandle& h, OgTelemetryObs& out) {
    std::memset(&out, 0, sizeof(out));
    const rs::Simulation& sim = *h.sim;
    const rs::ChassisState& cs = sim.body.state;
    const rs::VehicleOutput& vo = sim.last;

    out.time_s = sim.time;
    out.pos_x = cs.position.x;
    out.pos_y = cs.position.y;
    out.pos_z = cs.position.z;
    quat_to_euler_zyx(cs.orientation, out.roll_rad, out.pitch_rad, out.yaw_rad);

    const rs::Vec3 vb = sim.velocity_body();
    out.speed_mps = vo.speed;
    out.vx_body_mps = vb.x;
    out.vy_body_mps = vb.y;
    out.yaw_rate_rads = vo.yaw_rate;
    out.sideslip_rad = vo.sideslip;
    out.ax_mps2 = vo.accel.x;
    out.ay_mps2 = vo.accel.y;
    out.az_mps2 = vo.accel.z;

    out.engine_rpm = vo.engine_rpm;
    out.engine_max_rpm = h.cfg.engine.redline_rpm;
    out.throttle_applied = vo.throttle_applied;
    out.brake_applied = vo.brake_applied;
    out.steer_rack_torque_nm = vo.steer_torque;
    out.steering_column_torque_nm = vo.steering_column_torque_nm;
    out.front_adhesion_ratio = vo.front_adhesion_ratio;
    out.front_ride_height_m = vo.front_ride_height_m;
    out.rear_ride_height_m = vo.rear_ride_height_m;
    out.aero_df_front_n = vo.aero_downforce_front_n;
    out.aero_df_rear_n = vo.aero_downforce_rear_n;

    if (h.has_route && h.route.length() > 1e-3) {
        const rs::Route::Projection proj = h.route.project(cs.position, h.route_hint);
        const rs::RouteSample rsamp = h.route.at(proj.s);
        out.track_s_m = proj.s;
        out.track_length_m = h.route.length();
        out.track_e_y_m = proj.lateral;
        out.track_e_psi_rad = wrap_angle(out.yaw_rad - rsamp.heading);
        out.track_half_width_m = 0.5 * (rsamp.width_left + rsamp.width_right);
        static constexpr double kLookaheadM[4] = {15.0, 35.0, 70.0, 120.0};
        for (int i = 0; i < 4; ++i) {
            out.curv_lookahead[i] = h.route.at(h.route.wrap(proj.s + kLookaheadM[i])).curvature;
        }
    } else {
        out.track_half_width_m = 200.0;
    }

    out.lap_time_s = sim.time - h.lap_start_time;
    out.last_lap_s = h.last_lap_s;
    out.best_lap_s = h.best_lap_s;
    out.distance_m = h.distance_m;
    out.abs_abuse_s = h.abs_abuse_s;
    out.off_track_s = h.off_track_s;
    out.peak_total_g = h.peak_total_g;

    const bool any_abs = vo.assists.abs_active[0] || vo.assists.abs_active[1] ||
                         vo.assists.abs_active[2] || vo.assists.abs_active[3];
    out.gear = vo.gear;
    out.lap_count = h.lap_count;
    out.abs_active = any_abs ? 1 : 0;
    out.tc_active = (vo.assists.tc_cut > 0.01) ? 1 : 0;
    out.kerb_hit_count = h.kerb_hit_count;
    out.nan_detected = h.nan_detected ? 1 : 0;

    for (int w = 0; w < 4; ++w) {
        const rs::WheelOutput& wo = vo.wheels[static_cast<std::size_t>(w)];
        OgWheelObs& dst = out.wheels[w];
        dst.contact = wo.contact ? 1 : 0;
        dst.load_n = wo.load;
        dst.slip_ratio = wo.slip_ratio;
        dst.slip_angle_rad = wo.slip_angle;
        dst.camber_rad = wo.camber;
        dst.fx_n = wo.fx;
        dst.fy_n = wo.fy;
        dst.mz_nm = wo.mz;
        dst.pneumatic_trail_m = wo.pneumatic_trail_m;
        dst.adhesion_ratio = wo.adhesion_ratio;
        dst.temp_inner_c = wo.condition.inner_c;
        dst.temp_middle_c = wo.condition.middle_c;
        dst.temp_outer_c = wo.condition.outer_c;
        dst.temp_carcass_c = wo.condition.temperature_c;
        dst.rim_temp_c = wo.rim_temp_c;
        dst.pressure_kpa = wo.condition.pressure_kpa;
        dst.wear = wo.condition.wear;
        dst.kerb_load_ratio = wo.kerb_load_ratio;
        dst.brake_disc_c = wo.brake_temp_c;
        dst.brake_skin_c = wo.brake_skin_temp_c;
        dst.brake_glaze = wo.brake_glaze_factor;
        dst.belt_torsion_rad = wo.belt_torsion_rad;
        dst.belt_lateral_m = wo.belt_lateral_m;
        dst.belt_vertical_m = wo.belt_vertical_m;
        dst.world_x = wo.centre_world.x;
        dst.world_y = wo.centre_world.y;
        dst.world_z = wo.centre_world.z;
        dst.susp_compression_m = wo.compression;
        dst.susp_vel_mps = wo.susp_vel_mps;
    }
}

void reset_accumulators(OgSimHandle& h) {
    h.lap_count = 0;
    h.lap_start_time = h.sim->time;
    h.last_lap_s = 0.0;
    h.best_lap_s = 0.0;
    h.distance_m = 0.0;
    h.abs_abuse_s = 0.0;
    h.off_track_s = 0.0;
    h.peak_total_g = 0.0;
    h.kerb_hit_count = 0;
    h.prev_on_kerb = false;
    h.nan_detected = false;
    h.last_pos = h.sim->body.state.position;
    if (h.has_route && h.route.length() > 1e-3) {
        const auto p = h.route.project(h.last_pos, -1);
        h.route_hint = p.index;
        h.last_s = p.s;
    } else {
        h.route_hint = -1;
        h.last_s = 0.0;
    }
}

}  // namespace

extern "C" {

OG_API uint32_t og_capi_abi_version(void) {
    return OG_CAPI_ABI_VERSION;
}

OG_API OgSimHandle* og_sim_create(const char* car_json_path,
                                  const char* track_path_or_null,
                                  int32_t skidpad_mode) {
    g_last_error.clear();
    if (!car_json_path || car_json_path[0] == '\0') {
        set_error("car_json_path must not be null or empty");
        return nullptr;
    }
    try {
        auto h = std::make_unique<OgSimHandle>();
        h->cfg = rs::load_car_config(car_json_path);
        if (skidpad_mode != 0) {
            h->ground = std::make_shared<SkidpadGround>();
        } else {
            h->ground = std::make_shared<rs::PlaneGround>();
        }
        if (track_path_or_null && track_path_or_null[0] != '\0') {
            const std::string tpath(track_path_or_null);
            if (ends_with_icase(tpath, ".track3d.json")) {
                auto t3d = std::make_shared<rs::Track3D>(rs::Track3D::load(tpath));
                h->ground = std::make_shared<rs::Track3DGround>(t3d);
                h->route = t3d->to_route();
            } else if (ends_with_icase(tpath, ".csv")) {
                h->route = load_tum_csv_route(tpath);
            } else {
                h->route = rs::Route::load(tpath);
            }
            h->has_route = true;
        }
        h->sim = std::make_unique<rs::Simulation>(h->cfg, h->ground);
        enable_full_stack(*h->sim);
        h->controls = std::make_unique<rs::Controls>(h->cfg);
        h->controls->settings.auto_gearbox = true;
        h->controls->settings.auto_clutch = true;

        h->sim->reset({0.0, 0.0, 0.0}, 0.0, 0.0, 2);
        h->sim->settle(0.35);
        h->sim->time = 0.0;
        reset_accumulators(*h);
        return h.release();
    } catch (const std::exception& e) {
        set_error(e.what());
        return nullptr;
    } catch (...) {
        set_error("unknown error in og_sim_create");
        return nullptr;
    }
}

OG_API void og_sim_destroy(OgSimHandle* h) {
    delete h;
}

OG_API int32_t og_sim_reset(OgSimHandle* h,
                            double x,
                            double y,
                            double yaw_rad,
                            double speed_mps,
                            int32_t gear) {
    if (!h || !h->sim) {
        set_error("null handle in og_sim_reset");
        return -1;
    }
    h->sim->vehicle.damage_model().repair();
    h->sim->vehicle.service();
    const int use_gear = (gear >= 0) ? static_cast<int>(gear) : (speed_mps > 0.5 ? 2 : 2);
    h->sim->reset({x, y, 0.0}, yaw_rad, speed_mps, use_gear);
    if (speed_mps < 0.25) {
        h->sim->settle(0.25);
    }
    h->sim->time = 0.0;
    h->controls->set_gear(use_gear);
    reset_accumulators(*h);
    return 0;
}

OG_API int32_t og_sim_reset_on_track(OgSimHandle* h,
                                     double s_m,
                                     double speed_mps,
                                     int32_t gear) {
    if (!h || !h->sim) {
        set_error("null handle in og_sim_reset_on_track");
        return -1;
    }
    if (!h->has_route || h->route.length() <= 1e-3) {
        return og_sim_reset(h, 0.0, 0.0, 0.0, speed_mps, gear);
    }
    const double sw = h->route.wrap(s_m);
    const rs::RouteSample samp = h->route.at(sw);
    const int32_t rc = og_sim_reset(h, samp.p.x, samp.p.y, samp.heading, speed_mps, gear);
    if (rc == 0) {
        if (std::abs(samp.p.z) > 1e-4) {
            h->sim->body.state.position.z = samp.p.z + h->cfg.cg_height;
        }
        const auto p = h->route.project(samp.p, -1);
        h->route_hint = p.index;
        h->last_s = p.s;
    }
    return rc;
}

OG_API int32_t og_sim_step(OgSimHandle* h,
                           const OgStepInput* in,
                           int32_t substeps,
                           OgTelemetryObs* out) {
    if (!h || !h->sim || !in) {
        set_error("null argument in og_sim_step");
        return -1;
    }
    const int n = std::max(1, static_cast<int>(substeps));
    rs::Simulation& sim = *h->sim;

    for (int i = 0; i < n; ++i) {
        rs::DriverInput din;
        if (in->use_controls != 0) {
            h->controls->settings.auto_gearbox = (in->auto_gearbox != 0);
            h->controls->settings.auto_clutch = (in->auto_clutch != 0);
            rs::RawInput raw;
            raw.steer = rs::clamp(in->steer, -1.0, 1.0);
            raw.throttle = rs::clamp(in->throttle, 0.0, 1.0);
            raw.brake = rs::clamp(in->brake, 0.0, 1.0);
            raw.clutch = rs::clamp(in->clutch, 0.0, 1.0);
            raw.handbrake = rs::clamp(in->handbrake, 0.0, 1.0);
            raw.shift_up = (i == 0 && in->shift_up != 0);
            raw.shift_down = (i == 0 && in->shift_down != 0);
            if (in->input_device == 1) raw.device = rs::InputDevice::Gamepad;
            else if (in->input_device == 2) raw.device = rs::InputDevice::Wheel;
            else raw.device = rs::InputDevice::Keyboard;
            din = h->controls->update(raw, sim.last, sim.dt);
        } else {
            din.steer = rs::clamp(in->steer, -1.0, 1.0);
            din.throttle = rs::clamp(in->throttle, 0.0, 1.0);
            din.brake = rs::clamp(in->brake, 0.0, 1.0);
            din.clutch = rs::clamp(in->clutch, 0.0, 1.0);
            din.handbrake = rs::clamp(in->handbrake, 0.0, 1.0);
            din.auto_clutch = (in->auto_clutch != 0);
            if (in->auto_gearbox != 0) {
                h->controls->settings.auto_gearbox = true;
                h->controls->settings.auto_clutch = (in->auto_clutch != 0);
                rs::RawInput raw;
                raw.steer = din.steer;
                raw.throttle = din.throttle;
                raw.brake = din.brake;
                raw.device = rs::InputDevice::Wheel;
                const rs::DriverInput auto_din = h->controls->update(raw, sim.last, sim.dt);
                din.gear = auto_din.gear;
            } else if (in->gear >= 0) {
                din.gear = static_cast<int>(in->gear);
            } else {
                din.gear = sim.last.gear;
            }
        }

        h->last_driver_input = din;
        sim.step(din);

        const rs::Vec3 pos = sim.body.state.position;
        const double step_dist = rs::length(pos - h->last_pos);
        if (std::isfinite(step_dist)) {
            h->distance_m += step_dist;
        }
        h->last_pos = pos;

        // Exploit & anomaly tracking
        const rs::VehicleOutput& vo = sim.last;
        if (!std::isfinite(pos.x) || !std::isfinite(pos.y) || !std::isfinite(pos.z) ||
            !std::isfinite(vo.speed) || !std::isfinite(vo.accel.x) || !std::isfinite(vo.accel.y)) {
            h->nan_detected = true;
        }
        const double total_g = std::hypot(vo.accel.x, vo.accel.y) / kGravity;
        if (std::isfinite(total_g) && total_g > h->peak_total_g) {
            h->peak_total_g = total_g;
        }
        const bool any_abs = vo.assists.abs_active[0] || vo.assists.abs_active[1] ||
                             vo.assists.abs_active[2] || vo.assists.abs_active[3];
        if (any_abs && vo.brake_applied > 0.95) {
            h->abs_abuse_s += sim.dt;
        }
        bool any_kerb = false;
        for (int w = 0; w < 4; ++w) {
            if (vo.wheels[static_cast<std::size_t>(w)].kerb_load_ratio > 0.15) {
                any_kerb = true;
            }
        }
        if (any_kerb && !h->prev_on_kerb) {
            h->kerb_hit_count += 1;
        }
        h->prev_on_kerb = any_kerb;

        if (h->has_route && h->route.length() > 1e-3) {
            auto proj = h->route.project_near(pos, h->route_hint, h->last_s, std::max(step_dist, 0.2));
            if (proj.index < 0) {
                proj = h->route.project(pos, -1);
            }
            const double len = h->route.length();
            if (h->last_s > 0.85 * len && proj.s < 0.15 * len) {
                const double lt = sim.time - h->lap_start_time;
                h->lap_count += 1;
                h->last_lap_s = lt;
                if (h->best_lap_s <= 0.0 || lt < h->best_lap_s) {
                    h->best_lap_s = lt;
                }
                h->lap_start_time = sim.time;
                if (h->motec_recording) {
                    h->motec.mark_lap(sim.time);
                }
            }
            h->route_hint = proj.index;
            h->last_s = proj.s;
            const rs::RouteSample rsamp = h->route.at(proj.s);
            const double half_w = 0.5 * (rsamp.width_left + rsamp.width_right);
            if (std::abs(proj.lateral) > half_w) {
                h->off_track_s += sim.dt;
            }
        }

        if (h->motec_recording) {
            const rs::TelemetrySample ts = rs::make_telemetry_sample(
                sim.last, sim.body.state, h->last_driver_input, h->cfg,
                sim.time, h->lap_count, sim.time - h->lap_start_time,
                h->last_lap_s, h->best_lap_s, h->distance_m);
            h->motec.record(ts);
        }
    }

    if (out) {
        fill_observation(*h, *out);
    }
    return 0;
}

OG_API int32_t og_sim_observe(const OgSimHandle* h, OgTelemetryObs* out) {
    if (!h || !h->sim || !out) {
        set_error("null argument in og_sim_observe");
        return -1;
    }
    fill_observation(*h, *out);
    return 0;
}

OG_API void og_sim_set_road_water(OgSimHandle* h, double water_mm) {
    if (!h || !h->sim) return;
    h->sim->vehicle.road_water_mm = std::max(0.0, water_mm);
}

OG_API void og_sim_set_assists(OgSimHandle* h, int32_t abs_on, int32_t tc_on, int32_t esc_on) {
    if (!h || !h->sim) return;
    auto& as = h->sim->vehicle.assists();
    as.abs = (abs_on != 0);
    as.tc = (tc_on != 0);
    as.esc = (esc_on != 0);
}

OG_API int32_t og_sim_motec_start(OgSimHandle* h,
                                  double sample_rate_hz,
                                  const char* driver,
                                  const char* venue) {
    if (!h || !h->sim) {
        set_error("null handle in og_sim_motec_start");
        return -1;
    }
    rs::TelemetryMeta meta;
    meta.driver = (driver && driver[0]) ? driver : "OpenGrid Driver";
    meta.vehicle = h->cfg.name.empty() ? "OpenGrid Car" : h->cfg.name;
    meta.venue = (venue && venue[0]) ? venue : (h->has_route ? "Circuit" : "OpenGrid 2D Skidpad");
    meta.event = "C-API Telemetry Session";
    meta.sample_rate_hz = rs::clamp(sample_rate_hz, 10.0, 400.0);
    h->motec.reset(meta);
    h->motec_recording = true;
    return 0;
}

OG_API int32_t og_sim_motec_write(OgSimHandle* h, const char* base_path) {
    if (!h || !base_path || base_path[0] == '\0') {
        set_error("invalid argument in og_sim_motec_write");
        return -1;
    }
    if (!h->motec.write_files(base_path)) {
        set_error(std::string("failed to write MoTeC files at: ") + base_path);
        return -2;
    }
    return 0;
}

OG_API int32_t og_sim_motec_sample_count(const OgSimHandle* h) {
    if (!h) return 0;
    return static_cast<int32_t>(h->motec.sample_count());
}

OG_API int32_t og_sim_get_track_points(const OgSimHandle* h,
                                       double* out_xy_w_flat,
                                       int32_t max_points) {
    if (!h || !h->has_route || !out_xy_w_flat || max_points <= 0) return 0;
    const auto& samples = h->route.samples();
    const int n = std::min(static_cast<int>(samples.size()), static_cast<int>(max_points));
    for (int i = 0; i < n; ++i) {
        const auto& s = samples[static_cast<std::size_t>(i)];
        out_xy_w_flat[i * 4 + 0] = s.p.x;
        out_xy_w_flat[i * 4 + 1] = s.p.y;
        out_xy_w_flat[i * 4 + 2] = s.width_left;
        out_xy_w_flat[i * 4 + 3] = s.width_right;
    }
    return n;
}

OG_API const char* og_sim_last_error(void) {
    return g_last_error.c_str();
}

}  // extern "C"
