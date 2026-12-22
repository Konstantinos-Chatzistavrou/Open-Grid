// Apache-2.0 — Milliken Moment Method (MMM) Diagram Engine (Milliken & Milliken RCVD Ch. 6).
// Headless quasi-static constrained (beta, delta) sweep using the full 400 Hz Open-Grid Vehicle core
// (3D kinematics, elastokinematics, 4D aero, unified modal belt, 4x4 brush + MF6.2 + WLF thermals).
#pragma once
#include <string>
#include <vector>
#include "rs/config.hpp"

namespace rs {

struct MmmConfig {
    double speed_mps = 30.0;              // constant path speed V (m/s)
    std::vector<double> beta_deg{         // body sideslip angles (deg; +beta -> +Ay left in Milliken convention)
        -10.0, -7.0, -5.0, -3.0, -1.5, 0.0, 1.5, 3.0, 5.0, 7.0, 10.0
    };
    std::vector<double> delta_deg{        // road-wheel steer angles (deg; +delta -> steer left)
        -10.0, -6.0, -3.0, -1.0, 0.0, 1.0, 3.0, 6.0, 10.0
    };
    bool enable_full_f1_dil_stack = true; // run with full F1/DiL stack (unified modal belt, 4D aero, 3D kingpin FFB)
    double settle_s = 0.28;               // heave/roll/pitch settle window per grid point (s)
};

struct MmmSample {
    double beta_deg = 0.0;        // Milliken body slip angle (deg)
    double delta_deg = 0.0;       // front road-wheel steer angle (deg)
    double ay_g = 0.0;            // lateral acceleration (g)
    double yaw_moment_nm = 0.0;   // yaw moment N_z about CG (N m; + = turn left)
    double cn_norm = 0.0;         // dimensionless Milliken yaw moment coefficient C_N = N_z / (W * L)
    double roll_deg = 0.0;        // steady body roll angle (deg)
    double steer_torque_nm = 0.0; // physical steering column torque (N m)
    double front_trail_mm = 0.0;  // average front tire pneumatic trail (mm)
};

struct MmmSummary {
    double speed_mps = 30.0;
    double ay_max_g = 0.0;                 // peak achievable lateral acceleration across the diagram (g)
    double ay_trim_max_g = 0.0;            // peak trimmed (C_N = 0) lateral acceleration (g)
    double stability_index_center = 0.0;   // -d(C_N)/d(beta_deg) at (0, 0) (> 0 = directionally stable)
    double control_index_center = 0.0;     // +d(C_N)/d(delta_deg) at (0, 0) (> 0 = positive steer authority)
    double stability_index_limit = 0.0;    // -d(C_N)/d(beta_deg) near trim limit (proves zero snap-oversteer cliff)
    double trim_delta_at_half_g_deg = 0.0; // equilibrium steer angle along C_N=0 at 0.5*ay_max (deg)
    double trim_beta_at_peak_deg = 0.0;    // equilibrium body slip angle along C_N=0 near peak grip (deg)
    double trim_cn_symmetry_err = 0.0;     // |C_N(0,0)| symmetry residual
    std::vector<MmmSample> samples;
};

/** Evaluate a single quasi-static Milliken Moment Method point (beta_deg, delta_deg) at constant speed. */
MmmSample evaluate_mmm_point(const CarConfig& cfg, double speed_mps, double beta_deg, double delta_deg,
                             bool enable_full_f1_dil_stack = true, double settle_s = 0.28);

/** Run a full Milliken Moment Method (beta x delta) sweep and extract RCVD Ch. 6 stability/control KPIs. */
MmmSummary run_milliken_moment_method(const CarConfig& cfg, const MmmConfig& mmm_cfg = {});

/** Export an MMM diagram to CSV (beta_deg,delta_deg,ay_g,yaw_moment_nm,cn_norm,roll_deg,steer_torque_nm,front_trail_mm). */
bool write_mmm_csv(const std::string& path, const MmmSummary& summary);

}  // namespace rs
