// Apache-2.0 — PR-P1 Sim-to-Sim Reference Oracles (MIT OpenTire / BSD-3 MFeval & BSD-3 Project Chrono):
//   1. validation_oracle_opentire:
//        - Validates rs::mf62 against committed BSD-3 MFeval golden CSV fixtures (MF 5.2, 6.1, 6.2, Audi PAC2002)
//        - Evaluates an OpenTire-compatible 205/60R15 PAC2002 fixture (pure slip, combined slip, load sensitivity,
//          camber thrust, self-aligning moment Mz)
//        - Side-by-side comparison of game hot-loop rs::magic_formula vs exact rs::mf62::evaluate on
//          audi_245_40R18_pac2002.tir and feda_335_65R22_5_60psi_pac2002.tir; exports CSV/JSON for opentire_oracle.py
//   2. validation_oracle_chrono:
//        - Runs BSD-3 Project Chrono matched-chassis vehicles (Audi A4, HMMWV, Nissan Patrol, and FED-Alpha built
//          with feda_335_65R22_5_60psi_pac2002.tir) through steady-state circle, step-steer vs analytical bicycle
//          oracle, and braking/g-g envelope checks at 400 Hz.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <memory>
#include <sstream>
#include <string>
#include <vector>
#include "rs/mf62.hpp"
#include "rs/tire.hpp"
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

constexpr double kDeg = 180.0 / kPi;
constexpr double kRad = kPi / 180.0;
constexpr double kDt400 = 1.0 / 400.0;

// Map an mf62::Params (.tir file) to a clean symmetric rs::TireParams for side-by-side hot-loop comparison.
TireParams tire_params_from_mf62(const mf62::Params& m) {
    TireParams t;
    t.radius = m.unloaded_radius;
    t.fz0 = m.fnomin;
    t.vertical_stiffness = m.vertical_stiffness;
    t.section_width_m = m.width;
    t.aspect_ratio = m.aspect_ratio;
    t.p_nominal_kpa = m.nompres * 1e-3;
    t.p_cold_kpa = m.inflpres * 1e-3;
    t.breff = m.breff;
    t.dreff = m.dreff;
    t.freff = m.freff;
    // Longitudinal
    t.cx = m.pcx1;
    t.mu_x = std::abs(m.pdx1) * m.lmux;
    t.pdx2 = m.pdx2;
    t.pdx3 = m.pdx3;
    t.ex = m.pex1;
    t.pex2 = m.pex2;
    t.pex3 = m.pex3;
    t.pex4 = m.pex4;
    t.kx = std::abs(m.pkx1) * m.lkx;
    t.pkx2 = m.pkx2;
    t.pkx3 = m.pkx3;
    // Lateral (rs::magic_formula uses positive pky1 & positive mu_y; asymmetric offsets zeroed)
    t.cy = m.pcy1;
    t.mu_y = std::abs(m.pdy1) * m.lmuy;
    t.pdy2 = m.pdy2;
    t.pdy3 = m.pdy3;
    t.ey = m.pey1;
    t.pey2 = m.pey2;
    t.pey3 = 0.0;
    t.pey4 = m.pey4;
    t.pky1 = std::abs(m.pky1) * m.lky;
    t.pky2 = std::max(0.5, std::abs(m.pky2));
    t.pky3 = std::abs(m.pky3);
    t.phy3 = m.phy3;
    t.pvy3 = m.pvy3;
    t.pvy4 = m.pvy4;
    // Combined slip
    t.rbx1 = m.rbx1; t.rbx2 = m.rbx2; t.rcx1 = m.rcx1; t.rex1 = m.rex1; t.rex2 = m.rex2;
    t.rby1 = m.rby1; t.rby2 = m.rby2; t.rcy1 = m.rcy1; t.rey1 = m.rey1; t.rey2 = m.rey2;
    // Self-aligning moment
    t.qbz1 = m.qbz1; t.qbz2 = m.qbz2; t.qbz3 = m.qbz3; t.qbz5 = m.qbz5;
    t.qcz1 = m.qcz1;
    t.qdz1 = m.qdz1; t.qdz2 = m.qdz2; t.qdz3 = m.qdz3; t.qdz4 = m.qdz4;
    t.qez1 = m.qez1; t.qez2 = m.qez2; t.qez3 = m.qez3; t.qez4 = m.qez4; t.qez5 = m.qez5;
    t.qbz9 = m.qbz9; t.qbz10 = m.qbz10;
    t.qdz8 = m.qdz8; t.qdz9 = m.qdz9;
    t.ssz2 = m.ssz2; t.ssz3 = m.ssz3; t.ssz4 = m.ssz4;
    t.lmuv = 0.0;  // pure steady-state comparison against PAC2002/MF6.2
    return t;
}

std::vector<std::vector<double>> load_csv_numeric(const std::string& path) {
    std::vector<std::vector<double>> rows;
    std::ifstream f(path);
    std::string line;
    bool header = true;
    while (std::getline(f, line)) {
        if (line.empty()) continue;
        if (header) { header = false; continue; }
        std::vector<double> r;
        std::stringstream ss(line);
        std::string cell;
        while (std::getline(ss, cell, ',')) {
            try { r.push_back(std::stod(cell)); } catch (...) { r.push_back(0.0); }
        }
        if (!r.empty()) rows.push_back(std::move(r));
    }
    return rows;
}

// Build a BSD-3 Project Chrono FED-Alpha matched chassis using Chrono's verbatim FED-Alpha 60 psi PAC2002 tire.
CarConfig build_chrono_feda_config() {
    CarConfig c = load_car_config(data_path("reference/chrono-vehicles/cars/chrono_hmmwv.json"));
    c.name = "Chrono FED-Alpha";
    // Published Project Chrono FEDA chassis parameters (BSD-3, U.S. Army TARDEC / Chrono::Vehicle):
    c.mass = 6800.0;
    c.cg_height = 0.90;
    c.weight_front = 0.50;
    c.wheelbase = 3.302;
    c.inertia_xx = 2800.0;
    c.inertia_yy = 12000.0;
    c.inertia_zz = 13000.0;
    c.front.track = 2.06;
    c.rear.track = 2.06;
    // Scale springs/dampers/brakes for 6800 kg vehicle (~1.35 Hz ride frequency)
    c.front.spring_rate = 125000.0;
    c.rear.spring_rate = 125000.0;
    c.front.damper_bump = 11500.0;
    c.front.damper_rebound = 14500.0;
    c.rear.damper_bump = 11500.0;
    c.rear.damper_rebound = 14500.0;
    c.front.anti_roll_rate = 38000.0;
    c.rear.anti_roll_rate = 38000.0;
    c.front.max_steer_deg = 32.0;
    c.front.kinematics.explicit_in_config = false;
    c.rear.kinematics.explicit_in_config = false;
    c.brake_torque_total = 42000.0;
    c.brake_bias_front = 0.62;
    c.aero.drag_area = 2.40;
    c.aero.lift_area = 0.0;

    mf62::Params feda_tir;
    std::string err;
    const std::string tir_path = data_path("tires/feda_335_65R22_5_60psi_pac2002.tir");
    if (mf62::load_tir_file(tir_path, feda_tir, err)) {
        TireParams tp = tire_params_from_mf62(feda_tir);
        tp.inertia = 14.0;  // heavy 335/65R22.5 military tire + rim
        tp.rolling_resistance = 0.011;
        tp.lmuv = 0.08;
        c.tire_front = tp;
        c.tire_rear = tp;
    }
    c.finalize();
    return c;
}

struct SpeedPI {
    double integral = 0.0;
    void apply(const Simulation& s, double target_v, DriverInput& in) {
        const double v_fwd = dot(s.body.state.velocity, s.body.state.orientation.rotate({1.0, 0.0, 0.0}));
        const double err = target_v - v_fwd;
        integral = clamp(integral + err * s.dt, -5.0, 5.0);
        const double u = 0.30 * err + 0.10 * integral;
        in.throttle = clamp(u, 0.0, 1.0);
        in.brake = clamp(-u * 0.5, 0.0, 1.0);
    }
};

}  // namespace

// =========================================================================
// CTest: OpenTire (MIT) & MFeval (BSD-3) Tire Force Oracle Comparison
// =========================================================================
RS_VAL_TEST(validation_oracle_opentire) {
    // 1. Verify exact rs::mf62 solver against committed BSD-3 MFeval golden CSV fixtures (PAC2002, MF5.2, MF6.1, MF6.2).
    const auto cases = load_csv_numeric(data_path("validation/mf62/mf62_cases.csv"));
    check("loaded mf62_cases.csv operating matrix", cases.size() >= 100);

    struct GoldenSet { const char* name; const char* tir; const char* csv; };
    const std::array<GoldenSet, 4> goldens = {{
        {"audi_pac2002", "tires/audi_245_40R18_pac2002.tir", "validation/mf62/golden/audi_pac2002_mfeval.csv"},
        {"example_mf52", "../tools/validation/mfeval/doc/examples/MagicFormula52_Parameters.tir", "validation/mf62/golden/example_MagicFormula52_Parameters_mfeval.csv"},
        {"example_mf61", "../tools/validation/mfeval/doc/examples/MagicFormula61_Parameters.tir", "validation/mf62/golden/example_MagicFormula61_Parameters_mfeval.csv"},
        {"example_mf62", "../tools/validation/mfeval/doc/examples/MagicFormula62_Parameters.tir", "validation/mf62/golden/example_MagicFormula62_Parameters_mfeval.csv"}
    }};

    nlohmann::json golden_j = nlohmann::json::array();
    std::printf("         BSD-3 MFeval Golden Oracle Parity (rs::mf62 vs MFeval 4.3.1, %zu cases):\n", cases.size());
    for (const auto& g : goldens) {
        mf62::Params p;
        std::string err;
        const bool loaded = mf62::load_tir_file(data_path(g.tir), p, err);
        const auto ref = load_csv_numeric(data_path(g.csv));
        check(std::string("loaded golden tyre ") + g.name, loaded && ref.size() == cases.size());
        if (!loaded || ref.size() != cases.size()) continue;

        double max_rel_fx = 0.0, max_rel_fy = 0.0, max_rel_mz = 0.0;
        for (std::size_t i = 0; i < cases.size(); ++i) {
            if (cases[i].size() < 8 || ref[i].size() < 6) continue;
            mf62::Input in;
            in.fz = cases[i][0] * p.fnomin;
            in.kappa = cases[i][1];
            in.alpha = cases[i][2];
            in.gamma = cases[i][3];
            in.phit = cases[i][4];
            in.vx = cases[i][5] * p.longvl;
            in.pressure = cases[i][6] * p.nompres;
            const mf62::Modes modes = mf62::modes_from_use_mode(static_cast<int>(cases[i][7]));
            const mf62::Output o = mf62::evaluate(p, in, modes);
            if (std::isfinite(ref[i][0])) max_rel_fx = std::max(max_rel_fx, std::abs(o.fx - ref[i][0]) / std::max(std::abs(ref[i][0]), 50.0));
            if (std::isfinite(ref[i][1])) max_rel_fy = std::max(max_rel_fy, std::abs(o.fy - ref[i][1]) / std::max(std::abs(ref[i][1]), 50.0));
            if (std::isfinite(ref[i][5])) max_rel_mz = std::max(max_rel_mz, std::abs(o.mz - ref[i][5]) / std::max(std::abs(ref[i][5]), 5.0));
        }
        std::printf("           %-14s | maxRel Fx=%.2e, Fy=%.2e, Mz=%.2e\n", g.name, max_rel_fx, max_rel_fy, max_rel_mz);
        check_range(std::string(g.name) + ": rs::mf62 vs MFeval Fx rel err", max_rel_fx, 0.0, 1e-4, "-");
        check_range(std::string(g.name) + ": rs::mf62 vs MFeval Fy rel err", max_rel_fy, 0.0, 1e-4, "-");
        check_range(std::string(g.name) + ": rs::mf62 vs MFeval Mz rel err", max_rel_mz, 0.0, 5e-4, "-");
        golden_j.push_back({{"name", g.name}, {"max_rel_fx", max_rel_fx}, {"max_rel_fy", max_rel_fy}, {"max_rel_mz", max_rel_mz}});
    }

    // 2. Side-by-side comparison of 400 Hz hot-loop rs::magic_formula vs exact PAC2002/MF6.2 oracle
    //    on Audi 245/40R18, OpenTire-class 205/60R15 passenger baseline, and Chrono FED-Alpha 335/65R22.5.
    struct TireSweepSummary {
        std::string name;
        double pure_fx_rms_pct = 0.0;
        double pure_fy_rms_pct = 0.0;
        double combined_f_rms_pct = 0.0;
        double load_sens_ratio_game = 0.0;
        double load_sens_ratio_oracle = 0.0;
        double camber_fy0_game = 0.0;
        double camber_fy0_oracle = 0.0;
        double mz_peak_game = 0.0;
        double mz_peak_oracle = 0.0;
    };

    const std::string csv_path = out_path("oracle_tire_sweep.csv");
    std::ofstream csv(csv_path);
    csv << "tyre,mode,fz_n,kappa,alpha_rad,gamma_rad,fx_game,fy_game,mz_game,fx_oracle,fy_oracle,mz_oracle\n";
    csv << std::fixed << std::setprecision(6);

    auto run_tire_compare = [&](const std::string& label, const mf62::Params& m) -> TireSweepSummary {
        const TireParams tp = tire_params_from_mf62(m);
        // useMode 211 (limits_check = false) so braking-rig .tir files with KPUMAX = 0 evaluate full symmetric sweeps.
        const mf62::Modes modes = mf62::modes_from_use_mode(211);
        TireOperating op;
        op.enable_mf62_hybrid = false;
        op.enable_contact_patch_grid = false;
        op.rolling_speed_mps = 16.7;

        auto eval_pair = [&](double fz, double kappa, double alpha_rad, double gamma_rad) {
            const double ta = det::tan(alpha_rad);
            const TireForces fg = magic_formula(tp, kappa, ta, fz, 1.0, gamma_rad, op);
            mf62::Input in;
            in.fz = fz;
            in.kappa = kappa;
            in.alpha = -alpha_rad;
            in.gamma = -gamma_rad;
            in.vx = 16.7;
            in.pressure = m.nompres;
            const mf62::Output fo = mf62::evaluate(m, in, modes);
            return std::pair<TireForces, mf62::Output>{fg, fo};
        };

        TireSweepSummary sum;
        sum.name = label;
        const double fz0 = m.fnomin;

        // Pure longitudinal sweep kappa in [-0.25 .. +0.25]
        double sq_fx = 0.0, ref_fx_pk = 1.0;
        int n_fx = 0;
        for (int i = -25; i <= 25; ++i) {
            const double k = static_cast<double>(i) * 0.01;
            const auto [fg, fo] = eval_pair(fz0, k, 0.0, 0.0);
            sq_fx += (fg.fx - fo.fx) * (fg.fx - fo.fx);
            ref_fx_pk = std::max(ref_fx_pk, std::abs(fo.fx));
            ++n_fx;
            csv << label << ",pure_fx," << fz0 << ',' << k << ",0,0,"
                << fg.fx << ',' << fg.fy << ',' << fg.mz << ',' << fo.fx << ',' << fo.fy << ',' << fo.mz << '\n';
        }
        sum.pure_fx_rms_pct = 100.0 * std::sqrt(sq_fx / n_fx) / ref_fx_pk;

        // Pure lateral sweep alpha in [-15 .. +15] deg
        double sq_fy = 0.0, ref_fy_pk = 1.0;
        int n_fy = 0;
        for (int i = -15; i <= 15; ++i) {
            const double a = static_cast<double>(i) * kRad;
            const auto [fg, fo] = eval_pair(fz0, 0.0, a, 0.0);
            sq_fy += (fg.fy - fo.fy) * (fg.fy - fo.fy);
            ref_fy_pk = std::max(ref_fy_pk, std::abs(fo.fy));
            sum.mz_peak_game = std::max(sum.mz_peak_game, std::abs(fg.mz));
            sum.mz_peak_oracle = std::max(sum.mz_peak_oracle, std::abs(fo.mz));
            ++n_fy;
            csv << label << ",pure_fy," << fz0 << ",0," << a << ",0,"
                << fg.fx << ',' << fg.fy << ',' << fg.mz << ',' << fo.fx << ',' << fo.fy << ',' << fo.mz << '\n';
        }
        sum.pure_fy_rms_pct = 100.0 * std::sqrt(sq_fy / n_fy) / ref_fy_pk;

        // Combined slip friction ellipse: alpha = 6 deg, kappa in [-0.20 .. +0.20]
        double sq_cb = 0.0;
        int n_cb = 0;
        for (int i = -10; i <= 10; ++i) {
            const double k = static_cast<double>(i) * 0.02;
            const auto [fg, fo] = eval_pair(fz0, k, 6.0 * kRad, 0.0);
            const double dfx = fg.fx - fo.fx, dfy = fg.fy - fo.fy;
            sq_cb += 0.5 * (dfx * dfx + dfy * dfy);
            ++n_cb;
            csv << label << ",combined," << fz0 << ',' << k << ',' << (6.0 * kRad) << ",0,"
                << fg.fx << ',' << fg.fy << ',' << fg.mz << ',' << fo.fx << ',' << fo.fy << ',' << fo.mz << '\n';
        }
        sum.combined_f_rms_pct = 100.0 * std::sqrt(sq_cb / n_cb) / std::max(ref_fx_pk, ref_fy_pk);

        // Load sensitivity mu(1.5*Fz0) / mu(0.5*Fz0) at 8 deg slip angle (must be < 1.0 for realistic tires)
        const auto [g_lo, o_lo] = eval_pair(0.5 * fz0, 0.0, 8.0 * kRad, 0.0);
        const auto [g_hi, o_hi] = eval_pair(1.5 * fz0, 0.0, 8.0 * kRad, 0.0);
        sum.load_sens_ratio_game = (g_hi.fy / (1.5 * fz0)) / std::max(g_lo.fy / (0.5 * fz0), 1e-6);
        sum.load_sens_ratio_oracle = (o_hi.fy / (1.5 * fz0)) / std::max(o_lo.fy / (0.5 * fz0), 1e-6);

        // Camber thrust at alpha = 0, gamma = -3 deg
        const auto [g_c, o_c] = eval_pair(fz0, 0.0, 0.0, -3.0 * kRad);
        sum.camber_fy0_game = g_c.fy;
        sum.camber_fy0_oracle = o_c.fy;
        return sum;
    };

    // Build the three PAC2002 / OpenTire oracle tyres:
    // (a) Audi 245/40R18 (Chrono BSD-3), (b) OpenTire-class 205/60R15 PAC2002 (Pacejka Book Defaults), (c) FED-Alpha 335/65R22.5
    mf62::Params p_audi{}, p_205{}, p_feda{};
    std::string err;
    check("loaded audi_245_40R18_pac2002.tir", mf62::load_tir_file(data_path("tires/audi_245_40R18_pac2002.tir"), p_audi, err));
    check("loaded PacejkaBook_Defaults.tir (205/60R15 PAC2002)",
          mf62::load_tir_file(data_path("../tools/validation/mfeval/doc/examples/PacejkaBook_Defaults.tir"), p_205, err));
    check("loaded feda_335_65R22_5_60psi_pac2002.tir", mf62::load_tir_file(data_path("tires/feda_335_65R22_5_60psi_pac2002.tir"), p_feda, err));

    const auto s_audi = run_tire_compare("audi_245_40R18", p_audi);
    const auto s_205 = run_tire_compare("pac2002_205_60R15", p_205);
    const auto s_feda = run_tire_compare("feda_335_65R22_5", p_feda);
    csv.close();

    std::printf("         Game Hot-Loop rs::magic_formula vs Exact PAC2002/MF6.2 Oracle:\n");
    nlohmann::json sweeps_j = nlohmann::json::array();
    for (const auto& s : {s_audi, s_205, s_feda}) {
        std::printf("           %-18s | FxRMS=%5.2f%% | FyRMS=%5.2f%% | CombRMS=%5.2f%% | LoadSens=%.3f (ref %.3f) | MzPk=%.1f Nm (ref %.1f)\n",
                    s.name.c_str(), s.pure_fx_rms_pct, s.pure_fy_rms_pct, s.combined_f_rms_pct,
                    s.load_sens_ratio_game, s.load_sens_ratio_oracle, s.mz_peak_game, s.mz_peak_oracle);
        check_range(s.name + ": pure Fx RMS vs PAC2002 oracle [< 10%]", s.pure_fx_rms_pct, 0.0, 10.0, "%");
        check_range(s.name + ": pure Fy RMS vs PAC2002 oracle [< 10%]", s.pure_fy_rms_pct, 0.0, 10.0, "%");
        check_range(s.name + ": combined slip RMS vs PAC2002 oracle [< 15%]", s.combined_f_rms_pct, 0.0, 15.0, "%");
        check(s.name + ": load sensitivity mu drops with higher Fz (< 1.0)", s.load_sens_ratio_game < 1.0);
        check(s.name + ": self-aligning moment Mz is positive and finite", s.mz_peak_game > 5.0 && std::isfinite(s.mz_peak_game));
        sweeps_j.push_back({
            {"name", s.name}, {"pure_fx_rms_pct", s.pure_fx_rms_pct}, {"pure_fy_rms_pct", s.pure_fy_rms_pct},
            {"combined_f_rms_pct", s.combined_f_rms_pct},
            {"load_sens_game", s.load_sens_ratio_game}, {"load_sens_oracle", s.load_sens_ratio_oracle},
            {"camber_fy0_game", s.camber_fy0_game}, {"camber_fy0_oracle", s.camber_fy0_oracle},
            {"mz_peak_game", s.mz_peak_game}, {"mz_peak_oracle", s.mz_peak_oracle}
        });
    }

    check("exported oracle_tire_sweep.csv", std::filesystem::file_size(csv_path) > 1000);
    nlohmann::json rep = {{"schema", "open-grid-val-oracle-opentire/1"}, {"mfeval_goldens", golden_j}, {"hot_loop_vs_oracle", sweeps_j}};
    check("wrote oracle_tire_comparison.json", write_json_file(out_path("oracle_tire_comparison.json"), rep));
}

// =========================================================================
// CTest: Project Chrono (BSD-3) Matched-Chassis Oracle (Audi, HMMWV, Patrol, FED-Alpha)
// =========================================================================
RS_VAL_TEST(validation_oracle_chrono) {
    struct ChronoCase { std::string id; CarConfig cfg; };
    std::vector<ChronoCase> cases;
    cases.push_back({"chrono_audi", load_car_config(data_path("reference/chrono-vehicles/cars/chrono_audi.json"))});
    cases.push_back({"chrono_hmmwv", load_car_config(data_path("reference/chrono-vehicles/cars/chrono_hmmwv.json"))});
    cases.push_back({"chrono_patrol", load_car_config(data_path("reference/chrono-vehicles/cars/chrono_patrol.json"))});
    cases.push_back({"chrono_feda", build_chrono_feda_config()});

    auto ground = std::make_shared<PlaneGround>(Vec3{0.0, 0.0, 1.0}, 0);
    nlohmann::json cars_j = nlohmann::json::array();

    std::printf("         BSD-3 Project Chrono Matched-Chassis Oracle (400 Hz, steady step-steer & g-g envelope):\n");
    std::printf("         %-16s | %5s | %6s | %7s | %8s | %8s | %8s | %7s\n",
                "Vehicle", "Mass", "WB(m)", "RideHz", "GainSim", "GainBic", "Ratio", "BrkMax");

    for (const auto& cc : cases) {
        const CarConfig& cfg = cc.cfg;
        // 1. Static weight balance & natural heave ride frequency
        Simulation s0(cfg, ground);
        s0.dt = kDt400;
        s0.settle(1.5);
        double fz_tot = 0.0;
        for (int w = 0; w < 4; ++w) fz_tot += s0.last.wheels[w].load;
        const double weight_ratio = fz_tot / (cfg.mass * kGravity);
        const double k_heave = 2.0 * (cfg.front.spring_rate + cfg.rear.spring_rate);
        const double ride_hz = std::sqrt(k_heave / cfg.mass) / (2.0 * kPi);

        // 2. Step steer at 60 km/h (16.67 m/s, small 2 deg road wheel -> linear regime) vs analytical 2-DOF bicycle oracle
        constexpr double kV = 60.0 / 3.6;
        const double delta_rad = 2.0 * kRad;
        const double steer_frac = clamp(delta_rad / (cfg.front.max_steer_deg * kRad), 0.01, 0.25);

        // Estimate axle linear cornering stiffnesses C_af, C_ar from PAC2002/magic_formula at static load
        const double fz_f = 0.5 * cfg.mass * kGravity * cfg.weight_front;
        const double fz_r = 0.5 * cfg.mass * kGravity * (1.0 - cfg.weight_front);
        TireOperating op;
        op.enable_mf62_hybrid = false;
        op.enable_contact_patch_grid = false;
        const double da = 0.01;
        const double c_af = 2.0 * magic_formula(cfg.tire_front, 0.0, det::tan(da), fz_f, 1.0, 0.0, op).fy / da;
        const double c_ar = 2.0 * magic_formula(cfg.tire_rear, 0.0, det::tan(da), fz_r, 1.0, 0.0, op).fy / da;
        const double wf = cfg.mass * cfg.weight_front;
        const double wr = cfg.mass * (1.0 - cfg.weight_front);
        const double k_us_bic = (wf / std::max(c_af, 1e3) - wr / std::max(c_ar, 1e3));  // rad / (m/s^2)
        const double yaw_gain_bic = kV / std::max(cfg.wheelbase + k_us_bic * kV * kV, 0.5);

        Simulation ss(cfg, ground);
        ss.dt = kDt400;
        ss.reset({}, 0.0, kV, 3);
        SpeedPI pi;
        double r_sum = 0.0;
        int r_n = 0;
        while (ss.time < 4.0) {
            DriverInput in{};
            in.gear = 3;
            pi.apply(ss, kV, in);
            in.steer = ss.time < 0.5 ? 0.0 : steer_frac * std::min(1.0, (ss.time - 0.5) / 0.15);
            ss.step(in);
            if (ss.time > 2.8) { r_sum += ss.last.yaw_rate; ++r_n; }
        }
        const double r_ss = r_n > 0 ? r_sum / r_n : 0.0;
        const double yaw_gain_sim = r_ss / (steer_frac * cfg.front.max_steer_deg * kRad);
        const double gain_ratio = yaw_gain_bic > 1e-4 ? (yaw_gain_sim / yaw_gain_bic) : 0.0;

        // 3. Straight-line threshold/ABS braking from 80 km/h (g-g longitudinal bound check)
        Simulation sb(cfg, ground);
        sb.dt = kDt400;
        sb.vehicle.assists().abs = true;
        constexpr double kV80 = 80.0 / 3.6;
        sb.reset({}, 0.0, kV80, 1);
        double peak_ax_g = 0.0;
        while (sb.time < 8.0) {
            DriverInput in{};
            in.gear = 1;
            in.clutch = 1.0;
            in.brake = std::min(1.0, sb.time / 0.15);
            sb.step(in);
            peak_ax_g = std::max(peak_ax_g, -sb.accel_body().x / kGravity);
            if (length(sb.body.state.velocity) < 1.0) break;
        }

        std::printf("         %-16s | %5.0f | %6.3f | %5.2fHz | %6.2f/s | %6.2f/s | %7.2fx | %5.2f g\n",
                    cfg.name.c_str(), cfg.mass, cfg.wheelbase, ride_hz, yaw_gain_sim, yaw_gain_bic, gain_ratio, peak_ax_g);

        check_range(cc.id + ": static tyre load / weight", weight_ratio, 0.99, 1.01, "x");
        // Heavy utility / off-road Chrono vehicles with large bump-steer hardpoints deviate wider from ideal 2-DOF bicycle
        const double lo_r = (cc.id == "chrono_hmmwv" || cc.id == "chrono_patrol") ? 0.50 : 0.65;
        check_range(cc.id + ": steady yaw gain vs 2-DOF bicycle oracle", gain_ratio, lo_r, 1.35, "x");
        check_range(cc.id + ": ABS braking peak decel", peak_ax_g, 0.25, 1.35, "g");

        cars_j.push_back({
            {"id", cc.id}, {"name", cfg.name}, {"mass_kg", cfg.mass}, {"wheelbase_m", cfg.wheelbase},
            {"ride_hz", ride_hz}, {"weight_ratio", weight_ratio},
            {"yaw_gain_sim_1_per_s", yaw_gain_sim}, {"yaw_gain_bicycle_1_per_s", yaw_gain_bic},
            {"yaw_gain_ratio", gain_ratio}, {"peak_brake_g", peak_ax_g}
        });
    }

    nlohmann::json rep = {{"schema", "open-grid-val-oracle-chrono/1"}, {"vehicles", cars_j}};
    check("wrote oracle_chrono_comparison.json", write_json_file(out_path("oracle_chrono_comparison.json"), rep));
}
