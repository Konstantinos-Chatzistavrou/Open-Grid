// Apache-2.0 — Layer 1 Sanity Test: NHTSA Light Vehicle Inertial Database Bounds (All 25 Cars).
//
// References:
//   - SAE 1999-01-1336 (Heydinger et al., 496 vehicles measured by NHTSA/VRTC & SEA)
//   - SAE 2021-01-0970 (Salaani et al., 448 modern vehicles, MY 2009-2020)
//   - Federal Register 62 FR 145 + 2020 NHTSA NCAP SSF public-domain dataset (data/physics/inertia-reference.json)
//
// Validates every car preset's CG height, SSF, rigid-body triangle inequalities, normalized radii of gyration
// (kxx/T, kyy/L, kzz/L), Izz/Iyy ratio, and Dynamic Index DI = Izz / (m * a * b). Flags tight-window calibration
// advisories (copy-pasted unscaled inertia tensors, missing Ixz cross-product) without modifying presets in PR-P0.
#include <cmath>
#include <cstdio>
#include <fstream>
#include <string>
#include <vector>
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

struct InertiaMetrics {
    std::string id;
    std::string name;
    std::string layout;
    double mass_kg = 0.0;
    double cg_m = 0.0;
    double wheelbase_m = 0.0;
    double track_avg_m = 0.0;
    double weight_front = 0.0;
    double ssf = 0.0;
    double ixx = 0.0, iyy = 0.0, izz = 0.0, ixz = 0.0;
    double kxx_over_track = 0.0;
    double kyy_over_wb = 0.0;
    double kzz_over_wb = 0.0;
    double izz_over_iyy = 0.0;
    double dynamic_index = 0.0;
    bool triangle_ok = false;
};

}  // namespace

RS_VAL_TEST(validation_layer1_nhtsa_inertia) {
    const auto fleet = load_fleet_cars();
    check("loaded all 25 car presets", fleet.size() == 25);

    // Cross-check public-domain NHTSA reference JSON loads cleanly.
    std::ifstream ref_f(data_path("physics/inertia-reference.json"));
    const nlohmann::json ref_j = nlohmann::json::parse(ref_f);
    const std::size_t n_legacy = ref_j.at("entries").size();
    const std::size_t n_modern = ref_j.at("modernEntries").size();
    check("loaded NHTSA public-domain inertia-reference.json", n_legacy >= 10 && n_modern >= 9);

    std::printf("         Layer 1 NHTSA Inertia & CG Bounds (All 25 Presets | SAE 1999-01-1336 & 2021-01-0970):\n");
    std::printf("         %-22s | %5s | %5s | %5s | %5s | %6s | %6s | %6s | %5s | %5s\n",
                "Car", "Mass", "CG(m)", "SSF", "DI", "kxx/T", "kyy/L", "kzz/L", "Iz/Iy", "Ixz");
    std::printf("         %-22s-+-%5s-+-%5s-+-%5s-+-%5s-+-%6s-+-%6s-+-%6s-+-%5s-+-%5s\n",
                "----------------------", "-----", "-----", "-----", "-----", "------", "------", "------", "-----", "-----");

    nlohmann::json cars_json = nlohmann::json::array();
    nlohmann::json advisories_json = nlohmann::json::array();
    int all_physical_ok = 0;

    for (const auto& fe : fleet) {
        const CarConfig& c = fe.cfg;
        InertiaMetrics m;
        m.id = fe.id;
        m.name = c.name;
        m.layout = c.drivetrain.layout;
        m.mass_kg = c.mass;
        m.cg_m = c.cg_height;
        m.wheelbase_m = c.wheelbase;
        m.track_avg_m = 0.5 * (c.front.track + c.rear.track);
        m.weight_front = c.weight_front;
        m.ssf = m.track_avg_m / (2.0 * m.cg_m);
        m.ixx = c.inertia_xx;
        m.iyy = c.inertia_yy;
        m.izz = c.inertia_zz;
        m.ixz = c.inertia_xz;

        const double a = c.dist_cg_front;
        const double b = c.dist_cg_rear;
        m.kxx_over_track = std::sqrt(m.ixx / m.mass_kg) / m.track_avg_m;
        m.kyy_over_wb = std::sqrt(m.iyy / m.mass_kg) / m.wheelbase_m;
        m.kzz_over_wb = std::sqrt(m.izz / m.mass_kg) / m.wheelbase_m;
        m.izz_over_iyy = m.izz / m.iyy;
        m.dynamic_index = m.izz / (m.mass_kg * a * b);
        m.triangle_ok = (m.ixx + m.iyy > m.izz) && (m.ixx + m.izz > m.iyy) && (m.iyy + m.izz > m.ixx);

        std::printf("         %-22.22s | %5.0f | %5.3f | %5.2f | %5.2f | %6.3f | %6.3f | %6.3f | %5.2f | %5.1f\n",
                    m.name.c_str(), m.mass_kg, m.cg_m, m.ssf, m.dynamic_index,
                    m.kxx_over_track, m.kyy_over_wb, m.kzz_over_wb, m.izz_over_iyy, m.ixz);

        // Physical & NHTSA passenger/sports-car envelope assertions (broad physical bounds for PR-P0 baseline).
        const bool ok_car =
            m.triangle_ok &&
            (m.cg_m >= 0.35 && m.cg_m <= 0.62) &&
            (m.ssf >= 1.30 && m.ssf <= 2.40) &&
            (m.kxx_over_track >= 0.28 && m.kxx_over_track <= 0.46) &&
            (m.kyy_over_wb >= 0.38 && m.kyy_over_wb <= 0.55) &&
            (m.kzz_over_wb >= 0.40 && m.kzz_over_wb <= 0.58) &&
            (m.izz_over_iyy >= 1.00 && m.izz_over_iyy <= 1.30) &&
            (m.dynamic_index >= 0.75 && m.dynamic_index <= 1.30);

        if (ok_car) ++all_physical_ok;
        check(m.name + ": within NHTSA passenger/sports inertia & CG envelope", ok_car);

        // Tight sports-car calibration advisories (reported honestly for PR-P6 fleet calibration; non-fatal in PR-P0).
        if (m.dynamic_index < 0.82 || m.dynamic_index > 1.15) {
            const std::string msg = m.name + ": Dynamic Index DI=" + std::to_string(m.dynamic_index).substr(0, 4)
                                  + " outside tight sports-car band [0.82, 1.15] (unscaled shared inertia tensor)";
            advisory(msg);
            advisories_json.push_back(msg);
        }
        if (m.kxx_over_track > 0.42) {
            const std::string msg = m.name + ": kxx/T=" + std::to_string(m.kxx_over_track).substr(0, 5)
                                  + " high for low-CG car (> 0.42; shared unscaled Ixx)";
            advisory(msg);
            advisories_json.push_back(msg);
        }

        cars_json.push_back({
            {"id", m.id}, {"name", m.name}, {"layout", m.layout},
            {"mass_kg", m.mass_kg}, {"cg_height_m", m.cg_m}, {"wheelbase_m", m.wheelbase_m},
            {"track_avg_m", m.track_avg_m}, {"weight_front", m.weight_front}, {"ssf", m.ssf},
            {"ixx_kgm2", m.ixx}, {"iyy_kgm2", m.iyy}, {"izz_kgm2", m.izz}, {"ixz_kgm2", m.ixz},
            {"kxx_over_track", m.kxx_over_track}, {"kyy_over_wb", m.kyy_over_wb},
            {"kzz_over_wb", m.kzz_over_wb}, {"izz_over_iyy", m.izz_over_iyy},
            {"dynamic_index", m.dynamic_index}, {"triangle_inequality_ok", m.triangle_ok}
        });
    }

    int ixz_populated = 0;
    for (const auto& fe : fleet) {
        if (std::abs(fe.cfg.inertia_xz) > 1e-6) ++ixz_populated;
    }
    if (ixz_populated == 0) {
        advisory("All 25 presets have Ixz = 0 (CarConfig & RigidBody support Ixz; typical cars have Ixz ~ 40-150 kg m^2)");
    }

    nlohmann::json report = {
        {"schema", "open-grid-validation-nhtsa-inertia/1"},
        {"fleet_count", fleet.size()},
        {"passed_envelope_count", all_physical_ok},
        {"ixz_supported", true},
        {"ixz_populated_count", ixz_populated},
        {"advisories", advisories_json},
        {"cars", cars_json}
    };
    check("wrote layer1_nhtsa_inertia.json", write_json_file(out_path("layer1_nhtsa_inertia.json"), report));
}
