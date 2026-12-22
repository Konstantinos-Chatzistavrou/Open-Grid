// Apache-2.0 — OpenGrid 3D Track Surface Engine implementation.

#include "rs/track_3d.hpp"

#include <algorithm>
#include <cmath>
#include <fstream>
#include <limits>
#include <sstream>
#include <stdexcept>
#include <nlohmann/json.hpp>

namespace rs {

namespace {

double track3d_wrap_angle(double d) {
    while (d > kPi) d -= 2.0 * kPi;
    while (d < -kPi) d += 2.0 * kPi;
    return d;
}

// Deterministic multi-wavelength ISO 8608 Class A/B asphalt micro-bump height (m).
double iso8608_bump_m(double s, double lateral, double rms_m) {
    if (rms_m <= 1e-6) return 0.0;
    // Spatial frequencies from 0.04 to 0.75 cycles/m (wavelengths 1.3 m .. 25 m)
    const double h =
        0.52 * std::sin(0.28 * s + 0.35 * lateral) +
        0.27 * std::sin(0.95 * s - 0.60 * lateral + 1.1) +
        0.14 * std::sin(2.40 * s + 1.15 * lateral + 2.3) +
        0.07 * std::sin(4.70 * s - 1.80 * lateral + 0.7);
    return rms_m * h;
}

}  // namespace

Track3D Track3D::load(const std::string& json_path) {
    std::ifstream f(json_path);
    if (!f) throw std::runtime_error("Track3D::load: cannot open " + json_path);
    std::ostringstream ss;
    ss << f.rdbuf();
    return parse(ss.str());
}

Track3D Track3D::parse(const std::string& json_text) {
    const auto j = nlohmann::json::parse(json_text);
    const std::string schema = j.value("schema", "");
    if (schema != "track3d/1") {
        throw std::runtime_error("Track3D::parse: expected schema \"track3d/1\", got \"" + schema + "\"");
    }
    const std::string name = j.value("name", "Track3D");
    const bool closed = j.value("closed", true);
    const auto& arr = j.at("samples");
    if (!arr.is_array() || arr.size() < 4) {
        throw std::runtime_error("Track3D::parse: samples array must have >= 4 entries");
    }

    std::vector<Track3DSample> samples;
    samples.reserve(arr.size());
    for (const auto& item : arr) {
        Track3DSample s;
        s.s = item.value("s", 0.0);
        s.x = item.at("x").get<double>();
        s.y = item.at("y").get<double>();
        s.z = item.value("z", 0.0);
        s.bank_rad = item.value("bank_rad", 0.0);
        s.crown_m = item.value("crown_m", 0.02);
        s.width_left = item.value("wl", 6.0);
        s.width_right = item.value("wr", 6.0);
        s.kerb_left_h_m = item.value("kl", 0.0);
        s.kerb_right_h_m = item.value("kr", 0.0);
        s.kerb_width_m = item.value("kw", 1.4);
        s.iso_roughness_m = item.value("iso", 0.002);
        s.asphalt_class = item.value("ac", 0);
        samples.push_back(s);
    }
    return from_samples(std::move(samples), closed, name);
}

Track3D Track3D::from_samples(std::vector<Track3DSample> samples, bool closed, std::string name) {
    if (samples.size() < 4) {
        throw std::runtime_error("Track3D::from_samples: need >= 4 samples");
    }
    Track3D t;
    t.name_ = std::move(name);
    t.closed_ = closed;
    t.samples_ = std::move(samples);

    const std::size_t n = t.samples_.size();
    double accum = 0.0;
    t.min_z_ = std::numeric_limits<double>::infinity();
    t.max_z_ = -std::numeric_limits<double>::infinity();
    t.max_bank_deg_ = 0.0;
    t.max_grade_deg_ = 0.0;

    for (std::size_t i = 0; i < n; ++i) {
        if (i > 0) {
            const double dx = t.samples_[i].x - t.samples_[i - 1].x;
            const double dy = t.samples_[i].y - t.samples_[i - 1].y;
            accum += std::hypot(dx, dy);
        }
        t.samples_[i].s = accum;
        t.min_z_ = std::min(t.min_z_, t.samples_[i].z);
        t.max_z_ = std::max(t.max_z_, t.samples_[i].z);
        t.max_bank_deg_ = std::max(t.max_bank_deg_, std::abs(t.samples_[i].bank_rad) * 180.0 / kPi);
    }
    if (closed) {
        const double dx = t.samples_[0].x - t.samples_[n - 1].x;
        const double dy = t.samples_[0].y - t.samples_[n - 1].y;
        t.length_ = accum + std::hypot(dx, dy);
    } else {
        t.length_ = accum;
    }

    for (std::size_t i = 0; i < n; ++i) {
        const std::size_t next = (i + 1 < n) ? (i + 1) : (closed ? 0 : i);
        const std::size_t prev = (i > 0) ? (i - 1) : (closed ? (n - 1) : 0);
        const double dx = t.samples_[next].x - t.samples_[prev].x;
        const double dy = t.samples_[next].y - t.samples_[prev].y;
        const double dz = t.samples_[next].z - t.samples_[prev].z;
        const double ds = std::hypot(dx, dy);
        t.samples_[i].heading = std::atan2(dy, dx);
        t.samples_[i].grade_rad = (ds > 1e-6) ? std::atan2(dz, ds) : 0.0;
        t.max_grade_deg_ = std::max(t.max_grade_deg_, std::abs(t.samples_[i].grade_rad) * 180.0 / kPi);
    }
    return t;
}

Track3D::Projection Track3D::project(const Vec3& p, int hint) const {
    const int n = static_cast<int>(samples_.size());
    if (n < 2) return {};

    auto eval_seg = [&](int i, double& best_d2, Projection& best) {
        const auto& a = samples_[static_cast<std::size_t>(i)];
        const int j = (i + 1 < n) ? (i + 1) : (closed_ ? 0 : i);
        const auto& b = samples_[static_cast<std::size_t>(j)];
        const double vx = b.x - a.x;
        const double vy = b.y - a.y;
        const double len2 = vx * vx + vy * vy;
        double u = 0.0;
        if (len2 > 1e-12) {
            u = clamp(((p.x - a.x) * vx + (p.y - a.y) * vy) / len2, 0.0, 1.0);
        }
        const double qx = a.x + u * vx;
        const double qy = a.y + u * vy;
        const double dx = p.x - qx;
        const double dy = p.y - qy;
        const double d2 = dx * dx + dy * dy;
        if (d2 < best_d2) {
            best_d2 = d2;
            const double seg_len = std::sqrt(len2);
            const double lx = seg_len > 1e-9 ? (-vy / seg_len) : -std::sin(a.heading);
            const double ly = seg_len > 1e-9 ? (vx / seg_len) : std::cos(a.heading);
            best.s = a.s + u * seg_len;
            best.lateral = dx * lx + dy * ly;
            best.index = i;
        }
    };

    double best_d2 = std::numeric_limits<double>::infinity();
    Projection best{};
    const int seg_count = closed_ ? n : (n - 1);

    if (hint >= 0 && hint < seg_count) {
        const int window = std::min(28, seg_count / 2);
        for (int off = -window; off <= window; ++off) {
            int idx = hint + off;
            if (closed_) {
                idx = ((idx % seg_count) + seg_count) % seg_count;
            } else if (idx < 0 || idx >= seg_count) {
                continue;
            }
            eval_seg(idx, best_d2, best);
        }
        if (best_d2 < 35.0 * 35.0) {
            return best;
        }
    }

    for (int i = 0; i < seg_count; ++i) {
        eval_seg(i, best_d2, best);
    }
    return best;
}

Track3DSample Track3D::sample_at(double s) const {
    const std::size_t n = samples_.size();
    if (n == 0) return {};
    if (length_ <= 1e-6) return samples_[0];

    if (closed_) {
        s = std::fmod(s, length_);
        if (s < 0.0) s += length_;
    } else {
        s = clamp(s, 0.0, length_);
    }

    auto it = std::upper_bound(
        samples_.begin(), samples_.end(), s,
        [](double val, const Track3DSample& samp) { return val < samp.s; });
    std::size_t i = (it == samples_.begin()) ? 0 : static_cast<std::size_t>(it - samples_.begin() - 1);
    std::size_t j = (i + 1 < n) ? (i + 1) : (closed_ ? 0 : i);

    const auto& a = samples_[i];
    const auto& b = samples_[j];
    const double seg_len = (j == 0 && closed_) ? (length_ - a.s) : (b.s - a.s);
    const double u = seg_len > 1e-9 ? clamp((s - a.s) / seg_len, 0.0, 1.0) : 0.0;

    Track3DSample out;
    out.s = s;
    out.x = a.x + u * (b.x - a.x);
    out.y = a.y + u * (b.y - a.y);
    out.z = a.z + u * (b.z - a.z);
    out.heading = track3d_wrap_angle(a.heading + u * track3d_wrap_angle(b.heading - a.heading));
    out.grade_rad = a.grade_rad + u * (b.grade_rad - a.grade_rad);
    out.bank_rad = a.bank_rad + u * (b.bank_rad - a.bank_rad);
    out.crown_m = a.crown_m + u * (b.crown_m - a.crown_m);
    out.width_left = a.width_left + u * (b.width_left - a.width_left);
    out.width_right = a.width_right + u * (b.width_right - a.width_right);
    out.kerb_left_h_m = a.kerb_left_h_m + u * (b.kerb_left_h_m - a.kerb_left_h_m);
    out.kerb_right_h_m = a.kerb_right_h_m + u * (b.kerb_right_h_m - a.kerb_right_h_m);
    out.kerb_width_m = a.kerb_width_m + u * (b.kerb_width_m - a.kerb_width_m);
    out.iso_roughness_m = a.iso_roughness_m + u * (b.iso_roughness_m - a.iso_roughness_m);
    out.asphalt_class = (u < 0.5) ? a.asphalt_class : b.asphalt_class;
    return out;
}

Route Track3D::to_route() const {
    const std::size_t n = samples_.size();
    std::vector<RouteSample> rsamps(n);
    for (std::size_t i = 0; i < n; ++i) {
        rsamps[i].p = {samples_[i].x, samples_[i].y, samples_[i].z};
        rsamps[i].heading = samples_[i].heading;
        rsamps[i].width_left = samples_[i].width_left;
        rsamps[i].width_right = samples_[i].width_right;
    }
    for (std::size_t i = 0; i < n; ++i) {
        const std::size_t prev = (i + n - 2) % n;
        const std::size_t next = (i + 2) % n;
        const double ds = std::hypot(rsamps[next].p.x - rsamps[prev].p.x, rsamps[next].p.y - rsamps[prev].p.y);
        rsamps[i].curvature = ds > 1e-6 ? track3d_wrap_angle(rsamps[next].heading - rsamps[prev].heading) / ds : 0.0;
    }
    return Route::from_samples(std::move(rsamps), closed_);
}

Track3DGround::Track3DGround(std::shared_ptr<const Track3D> track) : track_(std::move(track)) {}

double Track3DGround::surface_height_at(double x, double y,
                                        double& out_mu,
                                        int& out_asphalt_class,
                                        bool& out_is_kerb,
                                        int* hint_io) const {
    const int hint = hint_io ? *hint_io : -1;
    const Track3D::Projection proj = track_->project({x, y, 0.0}, hint);
    if (hint_io) *hint_io = proj.index;

    const Track3DSample samp = track_->sample_at(proj.s);
    const double lat = proj.lateral;  // + = left, - = right
    const double half_w = std::max(1.5, 0.5 * (samp.width_left + samp.width_right));

    // 1. Centerline elevation + banking + parabolic road drainage crown
    const double clamped_lat = clamp(lat, -half_w - 6.0, half_w + 6.0);
    const double norm_lat = clamp(lat / half_w, -1.2, 1.2);
    double z = samp.z + clamped_lat * std::tan(samp.bank_rad) - samp.crown_m * (norm_lat * norm_lat);

    out_mu = 1.0;
    out_asphalt_class = samp.asphalt_class;
    out_is_kerb = false;

    // 2. Left & Right painted apex/exit kerbs (trapezoidal ramp + corrugated rumble)
    const double kw = std::max(0.5, samp.kerb_width_m);
    if (samp.kerb_left_h_m > 1e-4 && lat >= samp.width_left - 0.15 && lat <= samp.width_left + kw) {
        const double edge_in = clamp((lat - (samp.width_left - 0.15)) / 0.25, 0.0, 1.0);
        const double edge_out = clamp((samp.width_left + kw - lat) / 0.22, 0.0, 1.0);
        const double ramp = std::min(edge_in, edge_out);
        const double ripple = 0.78 + 0.22 * std::sin(2.0 * kPi * proj.s / 1.6);
        z += samp.kerb_left_h_m * ramp * ripple;
        out_mu = 0.90;
        out_is_kerb = true;
    } else if (samp.kerb_right_h_m > 1e-4 && -lat >= samp.width_right - 0.15 && -lat <= samp.width_right + kw) {
        const double rlat = -lat;
        const double edge_in = clamp((rlat - (samp.width_right - 0.15)) / 0.25, 0.0, 1.0);
        const double edge_out = clamp((samp.width_right + kw - rlat) / 0.22, 0.0, 1.0);
        const double ramp = std::min(edge_in, edge_out);
        const double ripple = 0.78 + 0.22 * std::sin(2.0 * kPi * proj.s / 1.6);
        z += samp.kerb_right_h_m * ramp * ripple;
        out_mu = 0.90;
        out_is_kerb = true;
    } else if (lat > samp.width_left + kw || -lat > samp.width_right + kw) {
        // Off-track runoff / grass verge
        out_mu = 0.65;
    }

    // 3. Deterministic ISO 8608 asphalt micro-roughness bumps
    z += iso8608_bump_m(proj.s, lat, samp.iso_roughness_m);
    return z;
}

WheelContact Track3DGround::raycast(const WheelRay& ray) const {
    WheelContact hit;
    if (ray.direction.z >= -1e-6) return hit;

    int hint = -1;
    double mu = 1.0;
    int asphalt_cls = 0;
    bool is_kerb = false;

    // Initial XY estimate at current ray origin, then 2 fixed-point height refinements for steep grades (Eau Rouge!)
    double hx = ray.origin.x;
    double hy = ray.origin.y;
    double hz = surface_height_at(hx, hy, mu, asphalt_cls, is_kerb, &hint);
    double t = (hz - ray.origin.z) / ray.direction.z;
    for (int iter = 0; iter < 2; ++iter) {
        if (t < 0.0) return hit;
        hx = ray.origin.x + ray.direction.x * t;
        hy = ray.origin.y + ray.direction.y * t;
        hz = surface_height_at(hx, hy, mu, asphalt_cls, is_kerb, &hint);
        t = (hz - ray.origin.z) / ray.direction.z;
    }
    if (t < 0.0 || t > ray.length) return hit;

    // Finite-difference 3D surface normal (captures grade, banking, crown, and kerb ramp)
    const double eps = 0.08;
    double d_mu = 1.0;
    int d_ac = 0;
    bool d_k = false;
    const double hxp = surface_height_at(hx + eps, hy, d_mu, d_ac, d_k, &hint);
    const double hxm = surface_height_at(hx - eps, hy, d_mu, d_ac, d_k, &hint);
    const double hyp = surface_height_at(hx, hy + eps, d_mu, d_ac, d_k, &hint);
    const double hym = surface_height_at(hx, hy - eps, d_mu, d_ac, d_k, &hint);
    const double dzdx = (hxp - hxm) / (2.0 * eps);
    const double dzdy = (hyp - hym) / (2.0 * eps);

    hit.hit = true;
    hit.distance = t;
    hit.point = {hx, hy, hz};
    hit.normal = normalized(Vec3{-dzdx, -dzdy, 1.0});
    hit.surface = 0;
    hit.surface_mu_mult = mu;
    hit.asphalt_void_class = asphalt_cls;

    if (is_kerb) {
        hit.patch_profile.has_height_map = true;
        const Vec3 fwd = normalized(Vec3{ray.forward.x, ray.forward.y, 0.0});
        const Vec3 left{-fwd.y, fwd.x, 0.0};
        for (int r = 0; r < kPatchRows; ++r) {
            const double lx = (-0.75 + 0.5 * r) * 0.10;
            for (int c = 0; c < kPatchCols; ++c) {
                const double ly = (-0.75 + 0.5 * c) * 0.11;
                const double px = hx + fwd.x * lx + left.x * ly;
                const double py = hy + fwd.y * lx + left.y * ly;
                double cmu = 1.0;
                int cac = 0;
                bool ck = false;
                const double pz = surface_height_at(px, py, cmu, cac, ck, &hint);
                const std::size_t idx = static_cast<std::size_t>(r * kPatchCols + c);
                hit.patch_profile.road_dz_m[idx] = pz - hz;
                hit.patch_profile.mu_cell[idx] = cmu;
                hit.patch_profile.contact_mask[idx] = true;
            }
        }
    }
    return hit;
}

}  // namespace rs
