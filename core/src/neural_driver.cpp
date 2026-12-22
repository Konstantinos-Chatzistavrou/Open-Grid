// Apache-2.0 — Open Grid Neural Driver implementation (pure C++20, zero runtime allocations in infer).
#include "rs/neural_driver.hpp"
#include <algorithm>
#include <cmath>
#include <fstream>
#include <iomanip>
#include <sstream>
#include "nlohmann/json.hpp"

namespace rs {
namespace detail_neural {

inline double round5(double x) noexcept {
    if (!std::isfinite(x)) return 0.0;
    return std::round(x * 100000.0) / 100000.0;
}

template <std::size_t N>
bool read_array_exact(const nlohmann::json& j, const char* key, std::array<double, N>& dst) {
    if (!j.contains(key) || !j[key].is_array()) return false;
    const auto& arr = j[key];
    if (arr.size() != N) return false;
    for (std::size_t idx = 0; idx < N; ++idx) {
        if (!arr[idx].is_number()) return false;
        const double val = arr[idx].get<double>();
        if (!std::isfinite(val)) return false;
        dst[idx] = val;
    }
    return true;
}

template <std::size_t N>
void write_array_compact(std::ostringstream& oss, const char* key, const std::array<double, N>& src, bool trailing_comma) {
    oss << '"' << key << "\":[";
    for (std::size_t idx = 0; idx < N; ++idx) {
        if (idx > 0) oss << ',';
        const double v = round5(src[idx]);
        if (v == 0.0) {
            oss << '0';
        } else {
            oss << v;
        }
    }
    oss << (trailing_comma ? "]," : "]");
}

}  // namespace detail_neural

std::array<double, kNeuralParamCount> NeuralWeights::to_flat() const noexcept {
    std::array<double, kNeuralParamCount> flat{};
    std::size_t off = 0;
    std::copy(w1.begin(), w1.end(), flat.begin() + static_cast<std::ptrdiff_t>(off)); off += w1.size();
    std::copy(b1.begin(), b1.end(), flat.begin() + static_cast<std::ptrdiff_t>(off)); off += b1.size();
    std::copy(w2.begin(), w2.end(), flat.begin() + static_cast<std::ptrdiff_t>(off)); off += w2.size();
    std::copy(b2.begin(), b2.end(), flat.begin() + static_cast<std::ptrdiff_t>(off)); off += b2.size();
    std::copy(w3.begin(), w3.end(), flat.begin() + static_cast<std::ptrdiff_t>(off)); off += w3.size();
    std::copy(b3.begin(), b3.end(), flat.begin() + static_cast<std::ptrdiff_t>(off));
    return flat;
}

void NeuralWeights::from_flat(const std::array<double, kNeuralParamCount>& flat) noexcept {
    std::size_t off = 0;
    std::copy_n(flat.begin() + static_cast<std::ptrdiff_t>(off), w1.size(), w1.begin()); off += w1.size();
    std::copy_n(flat.begin() + static_cast<std::ptrdiff_t>(off), b1.size(), b1.begin()); off += b1.size();
    std::copy_n(flat.begin() + static_cast<std::ptrdiff_t>(off), w2.size(), w2.begin()); off += w2.size();
    std::copy_n(flat.begin() + static_cast<std::ptrdiff_t>(off), b2.size(), b2.begin()); off += b2.size();
    std::copy_n(flat.begin() + static_cast<std::ptrdiff_t>(off), w3.size(), w3.begin()); off += w3.size();
    std::copy_n(flat.begin() + static_cast<std::ptrdiff_t>(off), b3.size(), b3.begin());
}

bool NeuralPolicy::load_file(const std::string& path) {
    std::ifstream ifs(path);
    if (!ifs) return false;
    std::ostringstream oss;
    oss << ifs.rdbuf();
    return parse_json(oss.str());
}

bool NeuralPolicy::parse_json(const std::string& json_text) {
    try {
        const nlohmann::json j = nlohmann::json::parse(json_text);
        if (!j.is_object()) return false;
        if (j.contains("arch") && j["arch"].is_array() && j["arch"].size() == 4) {
            if (j["arch"][0].get<int>() != kNeuralObsDim ||
                j["arch"][1].get<int>() != kNeuralHidden1 ||
                j["arch"][2].get<int>() != kNeuralHidden2 ||
                j["arch"][3].get<int>() != kNeuralActDim) {
                return false;
            }
        }
        NeuralWeights parsed{};
        if (!detail_neural::read_array_exact(j, "w1", parsed.w1)) return false;
        if (!detail_neural::read_array_exact(j, "b1", parsed.b1)) return false;
        if (!detail_neural::read_array_exact(j, "w2", parsed.w2)) return false;
        if (!detail_neural::read_array_exact(j, "b2", parsed.b2)) return false;
        if (!detail_neural::read_array_exact(j, "w3", parsed.w3)) return false;
        if (!detail_neural::read_array_exact(j, "b3", parsed.b3)) return false;
        if (j.contains("training") && j["training"].is_object()) {
            const auto& tr = j["training"];
            parsed.meta.bc_epochs = tr.value("bc_epochs", 0);
            parsed.meta.bc_samples = tr.value("bc_samples", 0);
            parsed.meta.bc_mse = tr.value("bc_mse", 0.0);
            parsed.meta.rl_generations = tr.value("rl_generations", 0);
            parsed.meta.rl_pop_size = tr.value("rl_pop_size", 0);
            parsed.meta.baseline_fitness = tr.value("baseline_fitness", 0.0);
            parsed.meta.bc_fitness = tr.value("bc_fitness", 0.0);
            parsed.meta.rl_fitness = tr.value("rl_fitness", 0.0);
        }
        weights_ = parsed;
        loaded_ = true;
        return true;
    } catch (...) {
        return false;
    }
}

std::string NeuralPolicy::to_json() const {
    std::ostringstream oss;
    oss << std::setprecision(6);
    oss << '{';
    oss << "\"schema\":\"open-grid-neural-driver/1\",";
    oss << "\"name\":\"Open Grid Neural Driver\",";
    oss << "\"license\":\"Apache-2.0\",";
    oss << "\"arch\":[" << kNeuralObsDim << ',' << kNeuralHidden1 << ',' << kNeuralHidden2 << ',' << kNeuralActDim << "],";
    oss << "\"activations\":[\"tanh\",\"tanh\",\"tanh_sig_sig\"],";
    oss << "\"training\":{"
        << "\"bc_epochs\":" << weights_.meta.bc_epochs << ','
        << "\"bc_samples\":" << weights_.meta.bc_samples << ','
        << "\"bc_mse\":" << detail_neural::round5(weights_.meta.bc_mse) << ','
        << "\"rl_generations\":" << weights_.meta.rl_generations << ','
        << "\"rl_pop_size\":" << weights_.meta.rl_pop_size << ','
        << "\"baseline_fitness\":" << detail_neural::round5(weights_.meta.baseline_fitness) << ','
        << "\"bc_fitness\":" << detail_neural::round5(weights_.meta.bc_fitness) << ','
        << "\"rl_fitness\":" << detail_neural::round5(weights_.meta.rl_fitness)
        << "},";
    detail_neural::write_array_compact(oss, "w1", weights_.w1, true);
    detail_neural::write_array_compact(oss, "b1", weights_.b1, true);
    detail_neural::write_array_compact(oss, "w2", weights_.w2, true);
    detail_neural::write_array_compact(oss, "b2", weights_.b2, true);
    detail_neural::write_array_compact(oss, "w3", weights_.w3, true);
    detail_neural::write_array_compact(oss, "b3", weights_.b3, false);
    oss << "}\n";
    return oss.str();
}

bool NeuralPolicy::save_file(const std::string& path) const {
    std::ofstream ofs(path);
    if (!ofs) return false;
    ofs << to_json();
    return ofs.good();
}

void NeuralPolicy::infer(const NeuralObs& obs, NeuralAction& out) const noexcept {
    std::array<double, kNeuralHidden1> h1{};
    std::array<double, kNeuralHidden2> h2{};

    for (int i = 0; i < kNeuralHidden1; ++i) {
        double acc = weights_.b1[static_cast<std::size_t>(i)];
        const std::size_t row = static_cast<std::size_t>(i * kNeuralObsDim);
        for (int j = 0; j < kNeuralObsDim; ++j) {
            acc += weights_.w1[row + static_cast<std::size_t>(j)] * obs[static_cast<std::size_t>(j)];
        }
        h1[static_cast<std::size_t>(i)] = std::tanh(acc);
    }

    for (int i = 0; i < kNeuralHidden2; ++i) {
        double acc = weights_.b2[static_cast<std::size_t>(i)];
        const std::size_t row = static_cast<std::size_t>(i * kNeuralHidden1);
        for (int j = 0; j < kNeuralHidden1; ++j) {
            acc += weights_.w2[row + static_cast<std::size_t>(j)] * h1[static_cast<std::size_t>(j)];
        }
        h2[static_cast<std::size_t>(i)] = std::tanh(acc);
    }

    double z3[kNeuralActDim]{};
    for (int i = 0; i < kNeuralActDim; ++i) {
        double acc = weights_.b3[static_cast<std::size_t>(i)];
        const std::size_t row = static_cast<std::size_t>(i * kNeuralHidden2);
        for (int j = 0; j < kNeuralHidden2; ++j) {
            acc += weights_.w3[row + static_cast<std::size_t>(j)] * h2[static_cast<std::size_t>(j)];
        }
        z3[i] = acc;
    }

    out.steer = std::tanh(z3[0]);
    out.throttle = 0.5 + 0.5 * std::tanh(z3[1]);
    out.brake = 0.5 + 0.5 * std::tanh(z3[2]);
}

NeuralAction NeuralPolicy::infer(const NeuralObs& obs) const noexcept {
    NeuralAction act{};
    infer(obs, act);
    return act;
}

NeuralObs NeuralPolicy::mirror_obs(const NeuralObs& obs) noexcept {
    NeuralObs m = obs;
    m[1] = -obs[1];   // lat_err_norm
    m[2] = -obs[2];   // heading_err
    m[3] = -obs[3];   // yaw_rate_norm
    m[4] = -obs[4];   // slip_angle_norm
    m[5] = -obs[5];   // curv_15m
    m[6] = -obs[6];   // curv_35m
    m[7] = -obs[7];   // curv_65m
    m[8] = -obs[8];   // curv_110m
    m[9] = obs[10];   // room_left <-> room_right
    m[10] = obs[9];
    m[13] = -obs[13]; // obs_lat_norm
    return m;
}

NeuralAction NeuralPolicy::mirror_action(const NeuralAction& act) noexcept {
    return {-act.steer, act.throttle, act.brake};
}

std::vector<double> NeuralDriver::build_speed_profile(const CarConfig& cfg, const Route& route,
                                                      const RacingLine& line, double skill) {
    double p_max = 0.0;
    for (const auto& pt : cfg.engine.torque_curve) {
        p_max = std::max(p_max, pt[1] * pt[0] * 2.0 * kPi / 60.0);
    }
    p_max *= cfg.drivetrain.efficiency;
    const double mu = std::min(cfg.tire_front.mu_y, cfg.tire_rear.mu_y);
    const double a_lat = skill * 0.82 * mu * kGravity;
    const double a_brake = skill * 0.85 * cfg.tire_front.mu_x * kGravity;
    const auto& samples = route.samples();
    const int n = static_cast<int>(samples.size());
    std::vector<double> vprof(static_cast<std::size_t>(n), 0.0);

    for (int i = 0; i < n; ++i) {
        const double width_factor = clamp((samples[static_cast<std::size_t>(i)].width_left +
                                           samples[static_cast<std::size_t>(i)].width_right - 2.0) / 6.0, 0.7, 1.0);
        const double curv = !line.empty() ? line.curvature(samples[static_cast<std::size_t>(i)].s)
                                          : samples[static_cast<std::size_t>(i)].curvature;
        vprof[static_cast<std::size_t>(i)] =
            std::min(75.0, std::sqrt(a_lat * width_factor / std::max(std::abs(curv), 1e-4)));
    }

    auto ellipse = [&](int idx, double vel) {
        const double curv = !line.empty() ? line.curvature(samples[static_cast<std::size_t>(idx)].s)
                                          : samples[static_cast<std::size_t>(idx)].curvature;
        const double used = std::min(1.0, vel * vel * std::abs(curv) / std::max(a_lat, 1e-3));
        return std::sqrt(std::max(0.0, 1.0 - used * used));
    };

    for (int pass = 0; pass < 2; ++pass) {
        for (int k = n - 1; k >= 0; --k) {
            const int j = (k + 1) % n;
            if (!route.closed() && j == 0) continue;
            const double ds = (j == 0 ? route.length() : samples[static_cast<std::size_t>(j)].s) -
                              samples[static_cast<std::size_t>(k)].s;
            const double vj = vprof[static_cast<std::size_t>(j)];
            vprof[static_cast<std::size_t>(k)] =
                std::min(vprof[static_cast<std::size_t>(k)],
                         std::sqrt(vj * vj + 2.0 * a_brake * ellipse(j, vj) * std::max(ds, 0.0)));
        }
        for (int k = 0; k < n; ++k) {
            const int prev = (k - 1 + n) % n;
            if (!route.closed() && k == 0) continue;
            const double ds = (k == 0 ? route.length() : samples[static_cast<std::size_t>(k)].s) -
                              samples[static_cast<std::size_t>(prev)].s;
            const double vi = vprof[static_cast<std::size_t>(prev)];
            const double accel = std::min(0.8 * kGravity, p_max / (cfg.mass * std::max(vi, 5.0))) * ellipse(prev, vi);
            vprof[static_cast<std::size_t>(k)] =
                std::min(vprof[static_cast<std::size_t>(k)],
                         std::sqrt(vi * vi + 2.0 * accel * std::max(ds, 0.0)));
        }
    }
    return vprof;
}

double NeuralDriver::sample_speed_profile(const Route& route, const std::vector<double>& vprof, double s) {
    const auto& samples = route.samples();
    if (samples.empty() || vprof.empty()) return 0.0;
    int lo = 0;
    int hi = static_cast<int>(samples.size()) - 1;
    const double wrapped = route.wrap(s);
    while (hi - lo > 1) {
        const int mid = (lo + hi) / 2;
        if (samples[static_cast<std::size_t>(mid)].s <= wrapped) lo = mid;
        else hi = mid;
    }
    return vprof[static_cast<std::size_t>(lo)];
}

NeuralObs NeuralDriver::extract_observation(const Route& route, const RacingLine& line,
                                            const std::vector<double>& vprof,
                                            const ChassisState& chassis, const VehicleOutput& last,
                                            const std::vector<OtherCar>& others,
                                            int& hint_io, Route::Projection* out_proj,
                                            double* out_v_ref) {
    NeuralObs obs{};
    const Vec3 fwd = chassis.orientation.rotate({1.0, 0.0, 0.0});
    const double v = dot(chassis.velocity, fwd);
    const Route::Projection pr = route.project(chassis.position, hint_io);
    hint_io = pr.index;
    if (out_proj != nullptr) *out_proj = pr;

    const RouteSample here = route.at(pr.s);
    const double opt_lat = !line.empty() ? line.lateral(pr.s) : 0.0;

    // Heading error relative to the optimal racing line tangent at pr.s
    auto line_pt = [&](double sq) {
        const double l_lat = !line.empty() ? line.lateral(sq) : 0.0;
        return route.at(sq).p + route.left(sq) * l_lat;
    };
    const Vec3 tangent_vec = line_pt(pr.s + 3.0) - line_pt(pr.s - 3.0);
    const double psi_path = std::atan2(tangent_vec.y, tangent_vec.x);
    double heading_err = std::atan2(fwd.y, fwd.x) - psi_path;
    while (heading_err > kPi) heading_err -= 2.0 * kPi;
    while (heading_err < -kPi) heading_err += 2.0 * kPi;

    auto signed_curv = [&](double sq) {
        return !line.empty() ? line.curvature(sq) : route.at(sq).curvature;
    };

    const double v_ref = std::min(sample_speed_profile(route, vprof, pr.s),
                                  sample_speed_profile(route, vprof, pr.s + std::max(v, 0.0) * 0.5));
    if (out_v_ref != nullptr) *out_v_ref = v_ref;

    // Nearest obstacle ahead within 60 m along the route
    double obs_ds = 60.0;
    double obs_rel_lat = 0.0;
    bool found_obs = false;
    for (const OtherCar& other : others) {
        if (length(other.position - chassis.position) > 75.0) continue;
        const Route::Projection op = route.project(other.position, hint_io);
        const double ds = route.delta(pr.s, op.s);
        if (ds <= 0.5 || ds >= 60.0) continue;
        const RouteSample at_o = route.at(op.s);
        if (std::abs(op.lateral) > std::max(at_o.width_left, at_o.width_right) + 2.0) continue;
        if (ds < obs_ds) {
            obs_ds = ds;
            obs_rel_lat = op.lateral - pr.lateral;
            found_obs = true;
        }
    }

    const double room_left = std::max(0.0, here.width_left - pr.lateral);
    const double room_right = std::max(0.0, here.width_right + pr.lateral);

    obs[0] = clamp(v / 80.0, -1.0, 1.0);
    obs[1] = clamp((pr.lateral - opt_lat) / 5.0, -2.0, 2.0);
    obs[2] = std::sin(heading_err);
    obs[3] = clamp(last.yaw_rate / 2.0, -2.0, 2.0);
    obs[4] = clamp(last.sideslip / 0.5, -2.0, 2.0);
    obs[5] = clamp(signed_curv(pr.s + 15.0) * 40.0, -1.0, 1.0);
    obs[6] = clamp(signed_curv(pr.s + 35.0) * 40.0, -1.0, 1.0);
    obs[7] = clamp(signed_curv(pr.s + 65.0) * 40.0, -1.0, 1.0);
    obs[8] = clamp(signed_curv(pr.s + 110.0) * 40.0, -1.0, 1.0);
    obs[9] = clamp(room_left / 8.0, 0.0, 1.0);
    obs[10] = clamp(room_right / 8.0, 0.0, 1.0);
    obs[11] = clamp((v - v_ref) / 25.0, -1.0, 1.0);
    obs[12] = found_obs ? clamp(obs_ds / 60.0, 0.0, 1.0) : 1.0;
    obs[13] = found_obs ? clamp(obs_rel_lat / 5.0, -1.0, 1.0) : 0.0;
    return obs;
}

NeuralDriver::NeuralDriver(const CarConfig& cfg, const Route& route, const NeuralPolicy& policy, double skill)
    : cfg_(cfg), route_(route), policy_(policy), line_(route) {
    vprof_ = build_speed_profile(cfg_, route_, line_, skill);
}

double NeuralDriver::speed_profile(double s) const {
    return sample_speed_profile(route_, vprof_, s);
}

AIOutput NeuralDriver::update(const ChassisState& chassis, const VehicleOutput& last,
                              const std::vector<OtherCar>& others, double dt) {
    (void)dt;
    Route::Projection pr{};
    double v_ref = 0.0;
    last_obs = extract_observation(route_, line_, vprof_, chassis, last, others, hint_, &pr, &v_ref);
    route_s = pr.s;
    last_lateral = pr.lateral;
    target_speed = v_ref;

    policy_.infer(last_obs, last_action);

    AIOutput out{};
    out.raw.device = InputDevice::Wheel;
    out.raw.steer = clamp(last_action.steer, -1.0, 1.0);
    out.raw.throttle = clamp(last_action.throttle, 0.0, 1.0);
    out.raw.brake = clamp(last_action.brake, 0.0, 1.0);
    return out;
}

// =================================================================================================
// Open-Grid Apex Neural Driver v2 (26 -> 48 -> 32 -> 3)
// =================================================================================================

std::array<double, kApexParamCount> ApexWeights::to_flat() const noexcept {
    std::array<double, kApexParamCount> flat{};
    std::size_t off = 0;
    std::copy(w1.begin(), w1.end(), flat.begin() + static_cast<std::ptrdiff_t>(off)); off += w1.size();
    std::copy(b1.begin(), b1.end(), flat.begin() + static_cast<std::ptrdiff_t>(off)); off += b1.size();
    std::copy(w2.begin(), w2.end(), flat.begin() + static_cast<std::ptrdiff_t>(off)); off += w2.size();
    std::copy(b2.begin(), b2.end(), flat.begin() + static_cast<std::ptrdiff_t>(off)); off += b2.size();
    std::copy(w3.begin(), w3.end(), flat.begin() + static_cast<std::ptrdiff_t>(off)); off += w3.size();
    std::copy(b3.begin(), b3.end(), flat.begin() + static_cast<std::ptrdiff_t>(off));
    return flat;
}

void ApexWeights::from_flat(const std::array<double, kApexParamCount>& flat) noexcept {
    std::size_t off = 0;
    std::copy_n(flat.begin() + static_cast<std::ptrdiff_t>(off), w1.size(), w1.begin()); off += w1.size();
    std::copy_n(flat.begin() + static_cast<std::ptrdiff_t>(off), b1.size(), b1.begin()); off += b1.size();
    std::copy_n(flat.begin() + static_cast<std::ptrdiff_t>(off), w2.size(), w2.begin()); off += w2.size();
    std::copy_n(flat.begin() + static_cast<std::ptrdiff_t>(off), b2.size(), b2.begin()); off += b2.size();
    std::copy_n(flat.begin() + static_cast<std::ptrdiff_t>(off), w3.size(), w3.begin()); off += w3.size();
    std::copy_n(flat.begin() + static_cast<std::ptrdiff_t>(off), b3.size(), b3.begin());
}

NeuralApexPolicy NeuralApexPolicy::from_base_policy(const NeuralPolicy& base) noexcept {
    ApexWeights w{};
    const auto& bw = base.weights();
    for (int i = 0; i < kApexHidden1; ++i) {
        for (int j = 0; j < kNeuralObsDim; ++j) {
            w.w1[static_cast<std::size_t>(i * kApexObsDim + j)] =
                bw.w1[static_cast<std::size_t>(i * kNeuralObsDim + j)];
        }
    }
    w.b1 = bw.b1;
    w.w2 = bw.w2;
    w.b2 = bw.b2;
    w.w3 = bw.w3;
    w.b3 = bw.b3;
    w.meta = bw.meta;
    return NeuralApexPolicy(w);
}

bool NeuralApexPolicy::load_file(const std::string& path) {
    std::ifstream ifs(path);
    if (!ifs) return false;
    std::ostringstream oss;
    oss << ifs.rdbuf();
    return parse_json(oss.str());
}

bool NeuralApexPolicy::parse_json(const std::string& json_text) {
    try {
        const nlohmann::json j = nlohmann::json::parse(json_text);
        if (!j.is_object()) return false;
        if (j.contains("arch") && j["arch"].is_array() && j["arch"].size() == 4) {
            const int in_dim = j["arch"][0].get<int>();
            if (in_dim == kNeuralObsDim) {
                NeuralPolicy base;
                if (!base.parse_json(json_text)) return false;
                *this = from_base_policy(base);
                return true;
            }
            if (in_dim != kApexObsDim ||
                j["arch"][1].get<int>() != kApexHidden1 ||
                j["arch"][2].get<int>() != kApexHidden2 ||
                j["arch"][3].get<int>() != kApexActDim) {
                return false;
            }
        }
        ApexWeights parsed{};
        if (!detail_neural::read_array_exact(j, "w1", parsed.w1)) return false;
        if (!detail_neural::read_array_exact(j, "b1", parsed.b1)) return false;
        if (!detail_neural::read_array_exact(j, "w2", parsed.w2)) return false;
        if (!detail_neural::read_array_exact(j, "b2", parsed.b2)) return false;
        if (!detail_neural::read_array_exact(j, "w3", parsed.w3)) return false;
        if (!detail_neural::read_array_exact(j, "b3", parsed.b3)) return false;
        if (j.contains("training") && j["training"].is_object()) {
            const auto& tr = j["training"];
            parsed.meta.bc_epochs = tr.value("bc_epochs", 0);
            parsed.meta.bc_samples = tr.value("bc_samples", 0);
            parsed.meta.bc_mse = tr.value("bc_mse", 0.0);
            parsed.meta.rl_generations = tr.value("rl_generations", 0);
            parsed.meta.rl_pop_size = tr.value("rl_pop_size", 0);
            parsed.meta.baseline_fitness = tr.value("baseline_fitness", 0.0);
            parsed.meta.bc_fitness = tr.value("bc_fitness", 0.0);
            parsed.meta.rl_fitness = tr.value("rl_fitness", 0.0);
        }
        weights_ = parsed;
        loaded_ = true;
        return true;
    } catch (...) {
        return false;
    }
}

std::string NeuralApexPolicy::to_json() const {
    std::ostringstream oss;
    oss << std::setprecision(6);
    oss << '{';
    oss << "\"schema\":\"open-grid-apex-ai/2\",";
    oss << "\"name\":\"Open Grid Apex Neural Driver v2\",";
    oss << "\"license\":\"Apache-2.0\",";
    oss << "\"arch\":[" << kApexObsDim << ',' << kApexHidden1 << ',' << kApexHidden2 << ',' << kApexActDim << "],";
    oss << "\"activations\":[\"tanh\",\"tanh\",\"tanh_sig_sig\"],";
    oss << "\"training\":{"
        << "\"bc_epochs\":" << weights_.meta.bc_epochs << ','
        << "\"bc_samples\":" << weights_.meta.bc_samples << ','
        << "\"bc_mse\":" << detail_neural::round5(weights_.meta.bc_mse) << ','
        << "\"rl_generations\":" << weights_.meta.rl_generations << ','
        << "\"rl_pop_size\":" << weights_.meta.rl_pop_size << ','
        << "\"baseline_fitness\":" << detail_neural::round5(weights_.meta.baseline_fitness) << ','
        << "\"bc_fitness\":" << detail_neural::round5(weights_.meta.bc_fitness) << ','
        << "\"rl_fitness\":" << detail_neural::round5(weights_.meta.rl_fitness)
        << "},";
    detail_neural::write_array_compact(oss, "w1", weights_.w1, true);
    detail_neural::write_array_compact(oss, "b1", weights_.b1, true);
    detail_neural::write_array_compact(oss, "w2", weights_.w2, true);
    detail_neural::write_array_compact(oss, "b2", weights_.b2, true);
    detail_neural::write_array_compact(oss, "w3", weights_.w3, true);
    detail_neural::write_array_compact(oss, "b3", weights_.b3, false);
    oss << "}\n";
    return oss.str();
}

bool NeuralApexPolicy::save_file(const std::string& path) const {
    std::ofstream ofs(path);
    if (!ofs) return false;
    ofs << to_json();
    return ofs.good();
}

void NeuralApexPolicy::infer(const ApexObs& obs, NeuralAction& out) const noexcept {
    std::array<double, kApexHidden1> h1{};
    std::array<double, kApexHidden2> h2{};

    for (int i = 0; i < kApexHidden1; ++i) {
        double acc = weights_.b1[static_cast<std::size_t>(i)];
        const std::size_t row = static_cast<std::size_t>(i * kApexObsDim);
        for (int j = 0; j < kApexObsDim; ++j) {
            acc += weights_.w1[row + static_cast<std::size_t>(j)] * obs[static_cast<std::size_t>(j)];
        }
        h1[static_cast<std::size_t>(i)] = std::tanh(acc);
    }

    for (int i = 0; i < kApexHidden2; ++i) {
        double acc = weights_.b2[static_cast<std::size_t>(i)];
        const std::size_t row = static_cast<std::size_t>(i * kApexHidden1);
        for (int j = 0; j < kApexHidden1; ++j) {
            acc += weights_.w2[row + static_cast<std::size_t>(j)] * h1[static_cast<std::size_t>(j)];
        }
        h2[static_cast<std::size_t>(i)] = std::tanh(acc);
    }

    double z3[kApexActDim]{};
    for (int i = 0; i < kApexActDim; ++i) {
        double acc = weights_.b3[static_cast<std::size_t>(i)];
        const std::size_t row = static_cast<std::size_t>(i * kApexHidden2);
        for (int j = 0; j < kApexHidden2; ++j) {
            acc += weights_.w3[row + static_cast<std::size_t>(j)] * h2[static_cast<std::size_t>(j)];
        }
        z3[i] = acc;
    }

    out.steer = std::tanh(z3[0]);
    out.throttle = 0.5 + 0.5 * std::tanh(z3[1]);
    out.brake = 0.5 + 0.5 * std::tanh(z3[2]);
}

NeuralAction NeuralApexPolicy::infer(const ApexObs& obs) const noexcept {
    NeuralAction act{};
    infer(obs, act);
    return act;
}

ApexObs NeuralApexPolicy::mirror_obs(const ApexObs& obs) noexcept {
    ApexObs m = obs;
    // Base 14 signed / L-R symmetric features
    m[1] = -obs[1];
    m[2] = -obs[2];
    m[3] = -obs[3];
    m[4] = -obs[4];
    m[5] = -obs[5];
    m[6] = -obs[6];
    m[7] = -obs[7];
    m[8] = -obs[8];
    m[9] = obs[10];
    m[10] = obs[9];
    m[13] = -obs[13];
    // 6-sector radar L <-> R swap
    m[14] = obs[15];  // front_left <-> front_right
    m[15] = obs[14];
    m[16] = obs[17];  // side_left <-> side_right
    m[17] = obs[16];
    m[18] = obs[19];  // rear_left <-> rear_right
    m[19] = obs[18];
    m[20] = obs[21];  // front_left_closing <-> front_right_closing
    m[21] = obs[20];
    // [22] front grip, [23] rear grip, [24] wetness invariant
    m[25] = -obs[25]; // off_line_offset_norm
    return m;
}

NeuralAction NeuralApexPolicy::mirror_action(const NeuralAction& act) noexcept {
    return {-act.steer, act.throttle, act.brake};
}

ApexObs NeuralApexDriver::extract_observation(const CarConfig& cfg, const Route& route, const RacingLine& line,
                                                const std::vector<double>& vprof,
                                                const ChassisState& chassis, const VehicleOutput& last,
                                                const std::vector<OtherCar>& others,
                                                double road_wetness_mm,
                                                int& hint_io, Route::Projection* out_proj,
                                                double* out_v_ref) {
    Route::Projection pr{};
    double v_ref = 0.0;
    const NeuralObs base = NeuralDriver::extract_observation(route, line, vprof, chassis, last, others, hint_io, &pr, &v_ref);
    if (out_proj != nullptr) *out_proj = pr;
    if (out_v_ref != nullptr) *out_v_ref = v_ref;

    ApexObs obs{};
    for (int i = 0; i < kNeuralObsDim; ++i) obs[static_cast<std::size_t>(i)] = base[static_cast<std::size_t>(i)];

    const Vec3 fwd = chassis.orientation.rotate({1.0, 0.0, 0.0});
    const double ego_v = dot(chassis.velocity, fwd);

    // 6-sector 360-degree proximity radar
    double fl_d = 50.0, fr_d = 50.0;
    double sl_d = 12.0, sr_d = 12.0;
    double rl_d = 35.0, rr_d = 35.0;
    double fl_close = 0.0, fr_close = 0.0;

    for (const OtherCar& o : others) {
        if (length(o.position - chassis.position) > 65.0) continue;
        const Route::Projection op = route.project(o.position, hint_io);
        const double ds = route.delta(pr.s, op.s);
        const double dlat = op.lateral - pr.lateral;
        const double ov = dot(o.velocity, route.tangent(op.s));
        const double closing = std::max(0.0, ego_v - ov);

        if (ds >= 4.0 && ds < 50.0) {
            if (dlat >= -0.8 && ds < fl_d) {
                fl_d = ds;
                fl_close = closing;
            }
            if (dlat <= 0.8 && ds < fr_d) {
                fr_d = ds;
                fr_close = closing;
            }
        } else if (ds > -6.0 && ds < 6.0) {
            if (dlat > 0.0 && dlat < sl_d) sl_d = dlat;
            if (dlat < 0.0 && -dlat < sr_d) sr_d = -dlat;
        } else if (ds <= -4.0 && ds > -35.0) {
            if (dlat >= -0.8 && -ds < rl_d) rl_d = -ds;
            if (dlat <= 0.8 && -ds < rr_d) rr_d = -ds;
        }
    }

    const double fg = 0.5 * (last.wheels[0].condition.grip_factor(&cfg.tire(0)) +
                             last.wheels[1].condition.grip_factor(&cfg.tire(1)));
    const double rg = 0.5 * (last.wheels[2].condition.grip_factor(&cfg.tire(2)) +
                             last.wheels[3].condition.grip_factor(&cfg.tire(3)));
    const double opt_lat = !line.empty() ? line.lateral(pr.s) : 0.0;

    obs[14] = clamp(fl_d / 50.0, 0.0, 1.0);
    obs[15] = clamp(fr_d / 50.0, 0.0, 1.0);
    obs[16] = clamp(sl_d / 12.0, 0.0, 1.0);
    obs[17] = clamp(sr_d / 12.0, 0.0, 1.0);
    obs[18] = clamp(rl_d / 35.0, 0.0, 1.0);
    obs[19] = clamp(rr_d / 35.0, 0.0, 1.0);
    obs[20] = clamp(fl_close / 30.0, 0.0, 1.0);
    obs[21] = clamp(fr_close / 30.0, 0.0, 1.0);
    obs[22] = clamp(fg, 0.0, 1.2);
    obs[23] = clamp(rg, 0.0, 1.2);
    obs[24] = clamp(road_wetness_mm / 3.0, 0.0, 1.0);
    obs[25] = clamp((pr.lateral - opt_lat) / 5.0, -1.5, 1.5);
    return obs;
}

double NeuralApexDriver::train_behavior_cloning(NeuralApexPolicy& policy, const std::vector<ApexBCSample>& samples,
                                                 int epochs, double lr) {
    if (samples.empty() || epochs <= 0) return 0.0;
    const bool needs_init = !policy.is_loaded();
    ApexWeights& w = policy.mutable_weights();
    double w3_norm = 0.0;
    for (double v : w.w3) w3_norm += std::abs(v);
    if (needs_init || w3_norm < 1e-9) {
        // Deterministic Xavier/Glorot initialization so fresh policies break symmetry immediately
        auto xavier = [](std::size_t idx, int fan_in, int fan_out) {
            const double scale = std::sqrt(6.0 / static_cast<double>(fan_in + fan_out));
            const double u = std::sin(static_cast<double>(idx + 1) * 12.9898) * 43758.5453;
            const double frac = u - std::floor(u);
            return (2.0 * frac - 1.0) * scale * 0.5;
        };
        for (std::size_t i = 0; i < w.w1.size(); ++i) w.w1[i] = xavier(i, kApexObsDim, kApexHidden1);
        for (std::size_t i = 0; i < w.w2.size(); ++i) w.w2[i] = xavier(i + 2000, kApexHidden1, kApexHidden2);
        for (std::size_t i = 0; i < w.w3.size(); ++i) w.w3[i] = xavier(i + 5000, kApexHidden2, kApexActDim);
    }
    double mse = 0.0;

    auto step_one = [&](const ApexObs& x, const NeuralAction& y_true) {
        std::array<double, kApexHidden1> h1{};
        std::array<double, kApexHidden2> h2{};
        for (int i = 0; i < kApexHidden1; ++i) {
            double acc = w.b1[static_cast<std::size_t>(i)];
            const std::size_t row = static_cast<std::size_t>(i * kApexObsDim);
            for (int j = 0; j < kApexObsDim; ++j) acc += w.w1[row + static_cast<std::size_t>(j)] * x[static_cast<std::size_t>(j)];
            h1[static_cast<std::size_t>(i)] = std::tanh(acc);
        }
        for (int i = 0; i < kApexHidden2; ++i) {
            double acc = w.b2[static_cast<std::size_t>(i)];
            const std::size_t row = static_cast<std::size_t>(i * kApexHidden1);
            for (int j = 0; j < kApexHidden1; ++j) acc += w.w2[row + static_cast<std::size_t>(j)] * h1[static_cast<std::size_t>(j)];
            h2[static_cast<std::size_t>(i)] = std::tanh(acc);
        }
        double z3[kApexActDim]{};
        for (int i = 0; i < kApexActDim; ++i) {
            double acc = w.b3[static_cast<std::size_t>(i)];
            const std::size_t row = static_cast<std::size_t>(i * kApexHidden2);
            for (int j = 0; j < kApexHidden2; ++j) acc += w.w3[row + static_cast<std::size_t>(j)] * h2[static_cast<std::size_t>(j)];
            z3[i] = acc;
        }
        const double t0 = std::tanh(z3[0]);
        const double t1 = std::tanh(z3[1]);
        const double t2 = std::tanh(z3[2]);
        const double pred[3] = {t0, 0.5 + 0.5 * t1, 0.5 + 0.5 * t2};
        const double tgt[3] = {y_true.steer, y_true.throttle, y_true.brake};
        const double e0 = pred[0] - tgt[0];
        const double e1 = pred[1] - tgt[1];
        const double e2 = pred[2] - tgt[2];
        mse += (e0 * e0 + e1 * e1 + e2 * e2) / 3.0;

        const double dz3[3] = {
            e0 * (1.0 - t0 * t0),
            e1 * 0.5 * (1.0 - t1 * t1),
            e2 * 0.5 * (1.0 - t2 * t2),
        };

        std::array<double, kApexHidden2> dh2{};
        for (int i = 0; i < kApexActDim; ++i) {
            const std::size_t row = static_cast<std::size_t>(i * kApexHidden2);
            w.b3[static_cast<std::size_t>(i)] -= lr * dz3[i];
            for (int j = 0; j < kApexHidden2; ++j) {
                dh2[static_cast<std::size_t>(j)] += w.w3[row + static_cast<std::size_t>(j)] * dz3[i];
                w.w3[row + static_cast<std::size_t>(j)] -= lr * dz3[i] * h2[static_cast<std::size_t>(j)];
            }
        }
        std::array<double, kApexHidden1> dh1{};
        for (int i = 0; i < kApexHidden2; ++i) {
            const double dz2 = dh2[static_cast<std::size_t>(i)] * (1.0 - h2[static_cast<std::size_t>(i)] * h2[static_cast<std::size_t>(i)]);
            const std::size_t row = static_cast<std::size_t>(i * kApexHidden1);
            w.b2[static_cast<std::size_t>(i)] -= lr * dz2;
            for (int j = 0; j < kApexHidden1; ++j) {
                dh1[static_cast<std::size_t>(j)] += w.w2[row + static_cast<std::size_t>(j)] * dz2;
                w.w2[row + static_cast<std::size_t>(j)] -= lr * dz2 * h1[static_cast<std::size_t>(j)];
            }
        }
        for (int i = 0; i < kApexHidden1; ++i) {
            const double dz1 = dh1[static_cast<std::size_t>(i)] * (1.0 - h1[static_cast<std::size_t>(i)] * h1[static_cast<std::size_t>(i)]);
            const std::size_t row = static_cast<std::size_t>(i * kApexObsDim);
            w.b1[static_cast<std::size_t>(i)] -= lr * dz1;
            for (int j = 0; j < kApexObsDim; ++j) {
                w.w1[row + static_cast<std::size_t>(j)] -= lr * dz1 * x[static_cast<std::size_t>(j)];
            }
        }
    };

    for (int ep = 0; ep < epochs; ++ep) {
        mse = 0.0;
        for (const ApexBCSample& s : samples) {
            step_one(s.obs, s.target);
            step_one(NeuralApexPolicy::mirror_obs(s.obs), NeuralApexPolicy::mirror_action(s.target));
        }
        mse /= static_cast<double>(samples.size() * 2);
    }
    w.meta.bc_epochs = epochs;
    w.meta.bc_samples = static_cast<int>(samples.size() * 2);
    w.meta.bc_mse = mse;
    return mse;
}

NeuralApexDriver::NeuralApexDriver(const CarConfig& cfg, const Route& route, const NeuralApexPolicy& policy, double skill)
    : cfg_(cfg), route_(route), policy_(policy), line_(route) {
    vprof_ = NeuralDriver::build_speed_profile(cfg_, route_, line_, skill);
}

double NeuralApexDriver::speed_profile(double s) const {
    return NeuralDriver::sample_speed_profile(route_, vprof_, s);
}

AIOutput NeuralApexDriver::update(const ChassisState& chassis, const VehicleOutput& last,
                                   const std::vector<OtherCar>& others, double dt, double road_wetness_mm) {
    (void)dt;
    Route::Projection pr{};
    double v_ref = 0.0;
    last_obs = extract_observation(cfg_, route_, line_, vprof_, chassis, last, others, road_wetness_mm, hint_, &pr, &v_ref);
    route_s = pr.s;
    last_lateral = pr.lateral;
    target_speed = v_ref;

    policy_.infer(last_obs, last_action);

    AIOutput out{};
    out.raw.device = InputDevice::Wheel;
    out.raw.steer = clamp(last_action.steer, -1.0, 1.0);
    out.raw.throttle = clamp(last_action.throttle, 0.0, 1.0);
    out.raw.brake = clamp(last_action.brake, 0.0, 1.0);
    return out;
}

// =================================================================================================
// Hybrid CBF-Shielded Apex Neural Driver Driver
// =================================================================================================

HybridApexDriver::HybridApexDriver(const CarConfig& cfg, const Route& route,
                                     const NeuralApexPolicy& policy, double skill)
    : cfg_(cfg), route_(route), driver_(cfg, route, policy, skill) {}

AIOutput HybridApexDriver::update(const ChassisState& chassis, const VehicleOutput& last,
                                   const std::vector<OtherCar>& others, double dt,
                                   double road_wetness_mm,
                                   const FlagAndDamageDirective* flag_dir) {
    AIOutput out = driver_.update(chassis, last, others, dt, road_wetness_mm);
    shield_intervention_01 = 0.0;
    collision_shield_active = false;
    boundary_shield_active = false;
    spin_shield_active = false;

    const Vec3 fwd = chassis.orientation.rotate({1.0, 0.0, 0.0});
    const double ego_v = std::max(0.0, dot(chassis.velocity, fwd));
    const double lat = driver_.last_lateral;
    const RouteSample here = route_.at(driver_.route_s);
    const double lat_v = dot(chassis.velocity, route_.left(driver_.route_s));
    const double lock = std::max(0.25, cfg_.front.max_steer_deg * kPi / 180.0);

    // Barrier 1: Track-Boundary CBF (smooth restoring steer when approaching/crossing road edge outward)
    const double left_margin = here.width_left - 1.15;
    const double right_margin = here.width_right - 1.15;
    if ((lat > left_margin && lat_v > -0.3) || (lat < -right_margin && lat_v < 0.3)) {
        const double exc = (lat > left_margin) ? (lat - left_margin) : (-right_margin - lat);
        const double blend = clamp(0.35 + 0.45 * exc, 0.35, 1.0);
        const double push_steer = (lat > left_margin) ? -0.55 : 0.55;
        out.raw.steer = clamp(out.raw.steer * (1.0 - blend) + push_steer * blend, -1.0, 1.0);
        out.raw.throttle *= (1.0 - 0.55 * blend);
        shield_intervention_01 = std::max(shield_intervention_01, blend);
        boundary_shield_active = true;
    }

    // Barrier 2: Imminent Collision CBF (TTC < 0.90 s in our lane -> dodge into open side + brake)
    double worst_ttc = 1e9;
    double threat_dlat = 0.0;
    for (const OtherCar& o : others) {
        if (length(o.position - chassis.position) > 36.0) continue;
        const Route::Projection op = route_.project(o.position);
        const double ds = route_.delta(driver_.route_s, op.s);
        if (ds <= 1.0 || ds > 28.0) continue;
        const double dlat = op.lateral - lat;
        if (std::abs(dlat) > 0.5 * (1.9 + o.width) + 0.45) continue;
        const double ov = dot(o.velocity, route_.tangent(op.s));
        const double closing = ego_v - ov;
        if (closing > 1.5) {
            const double gap = std::max(0.2, ds - 0.5 * (4.5 + o.length));
            const double ttc = gap / closing;
            if (ttc < worst_ttc) {
                worst_ttc = ttc;
                threat_dlat = dlat;
            }
        }
    }
    if (worst_ttc < 0.95) {
        const double urgency = clamp((0.95 - worst_ttc) / 0.70, 0.25, 1.0);
        // Dodge away from threat toward whichever side has more road room
        const double room_l = here.width_left - lat;
        const double room_r = here.width_right + lat;
        double dodge_dir = (std::abs(threat_dlat) > 0.25) ? (threat_dlat > 0.0 ? -1.0 : 1.0)
                                                          : (room_l >= room_r ? 1.0 : -1.0);
        if ((dodge_dir > 0.0 && room_l < 1.8) || (dodge_dir < 0.0 && room_r < 1.8)) dodge_dir = -dodge_dir;
        out.raw.steer = clamp(out.raw.steer * (1.0 - urgency) + dodge_dir * 0.55 * urgency, -1.0, 1.0);
        out.raw.throttle *= (1.0 - urgency);
        out.raw.brake = std::max(out.raw.brake, clamp(0.45 + 0.55 * urgency, 0.0, 1.0));
        shield_intervention_01 = std::max(shield_intervention_01, urgency);
        collision_shield_active = true;
    }

    // Barrier 3: Snap-Spin Recovery CBF (|sideslip| > 11.5 deg -> smooth physical countersteer + throttle lift)
    if (std::abs(last.sideslip) > 0.20 && ego_v > 8.0) {
        const double spin_u = clamp((std::abs(last.sideslip) - 0.20) / 0.16, 0.25, 1.0);
        const double counter_steer = clamp((1.25 * last.sideslip) / lock, -1.0, 1.0);
        out.raw.steer = clamp(out.raw.steer * (1.0 - spin_u) + counter_steer * spin_u, -1.0, 1.0);
        out.raw.throttle *= (1.0 - 0.8 * spin_u);
        shield_intervention_01 = std::max(shield_intervention_01, spin_u);
        spin_shield_active = true;
    }

    // Barrier 4: FIA Flag / FCY Speed Cap & Blue-Flag Yield
    if (flag_dir != nullptr) {
        if (ego_v > flag_dir->speed_cap_mps) {
            const double over = clamp((ego_v - flag_dir->speed_cap_mps) / 6.0, 0.2, 1.0);
            out.raw.throttle = 0.0;
            out.raw.brake = std::max(out.raw.brake, over);
            shield_intervention_01 = std::max(shield_intervention_01, over);
        }
        if (flag_dir->blue_flag_yielding) {
            out.raw.throttle *= flag_dir->throttle_scale;
            const double lat_err = clamp(flag_dir->yield_lat_target_m - lat, -3.0, 3.0);
            out.raw.steer = clamp(out.raw.steer * 0.5 + clamp(lat_err * 0.15, -0.4, 0.4), -1.0, 1.0);
            shield_intervention_01 = std::max(shield_intervention_01, 0.35);
        }
    }

    if (shield_intervention_01 > 0.05) ++shield_activations;
    return out;
}

}  // namespace rs
