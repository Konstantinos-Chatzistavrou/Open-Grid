// Apache-2.0 — Clean-room Bekker-Wong Terramechanics for deformable off-road surfaces (gravel, grass, mud, snow).
//
// Equations follow M. G. Bekker, "Off-the-Road Locomotion" (1960) and J. Y. Wong, "Theory of Ground Vehicles"
// (4th ed., Wiley, 2008, Ch. 2):
//   - Pressure-sinkage:  p(z) = (k_c / b + k_phi) * z^n  =>  z_0 = (F_z / (b * l * (k_c/b + k_phi)))^(1/n)
//   - Slip-sinkage:      z = z_0 * (1 + c_slip * |kappa|)
//   - Multi-pass rut:    effective stiffness rises with repeated passes over compacted track
//   - Compaction drag:   R_c = (b * (k_c/b + k_phi) / (n + 1)) * z^(n + 1)
//   - Bulldozing drag:   R_b = b * (0.5 * rho * g * z^2 * K_p + 2 * c * z * sqrt(K_p)), K_p = tan^2(pi/4 + phi/2)
//   - Janosi-Hanamoto:   F_shear_max = (A_c * c + F_z * tan(phi)) * (1 - (K_s / (s * l)) * (1 - exp(-s * l / K_s)))
//
// Zero dynamic heap allocations; uses deterministic rs::det transcendentals.
#pragma once
#include <string>
#include "rs/math.hpp"

namespace rs::terra {

enum class SoilType : int {
    None = 0,        // Rigid surface (asphalt, concrete, kerb, ice): Bekker-Wong inactive
    Gravel = 1,      // Compacted gravel / rally stage dirt
    DryGrass = 2,    // Firm turf / dry grass verge
    WetMud = 3,      // Soft saturated clay / mud
    PackedSnow = 4,  // Compacted winter snow road
    DeepSnow = 5     // Soft fresh snowdrift
};

struct SoilParams {
    double kc = 0.0;             // N / m^(n+1), cohesive modulus of deformation
    double kphi = 0.0;           // N / m^(n+2), frictional modulus of deformation
    double n = 1.0;              // dimensionless sinkage exponent
    double cohesion_pa = 0.0;    // Pa, soil cohesion c
    double friction_rad = 0.0;   // rad, internal friction angle phi
    double shear_mod_m = 0.025;  // m, Janosi-Hanamoto shear deformation modulus K_s
    double bulk_density = 1400.0;// kg/m^3, soil bulk density rho (for bulldozing passive earth pressure)
    double slip_sinkage_k = 0.45;// dimensionless slip-sinkage growth factor (1 + k * |kappa|)
    double rut_hardening = 0.35; // fractional stiffness increase per compacted pass (multi-pass rut compaction)
};

struct WheelSoilOutput {
    bool active = false;
    double sinkage_m = 0.0;          // m, total vertical wheel sinkage z (static + slip-sinkage)
    double compaction_drag_n = 0.0;  // N, Bekker compaction rolling resistance R_c
    double bulldozing_drag_n = 0.0;  // N, passive earth-pressure bulldozing drag R_b
    double total_drag_n = 0.0;       // N, R_c + R_b opposing longitudinal rolling velocity
    double shear_traction_cap_n = 0.0;// N, Janosi-Hanamoto maximum soil shear force
    double grip_scale = 1.0;         // effective traction multiplier relative to rigid Fz
};

/** Built-in Bekker-Wong soil presets (Wong, Theory of Ground Vehicles, Table 2.3). */
SoilParams soil_params_for(SoilType type);

/** Classify a CarConfig surface name ("gravel", "grass", "dirt", "mud", "snow") + local water film into a SoilType. */
SoilType classify_surface_soil(const std::string& surface_name, double water_depth_mm = 0.0);

/**
 * Evaluate Bekker-Wong sinkage, compaction/bulldozing resistance, and Janosi-Hanamoto shear traction limit.
 *   fz_n: normal wheel load (N)
 *   width_m: tire section width b (m)
 *   patch_length_m: contact patch length l (m)
 *   abs_slip: combined slip magnitude s = sqrt(kappa^2 + tan_alpha^2) (0..1+)
 *   abs_kappa: longitudinal slip ratio magnitude |kappa| (drives slip-sinkage)
 *   pass_count: number of prior wheel passes compacting this rut (0 = virgin soil, 1..5 = rutted)
 */
WheelSoilOutput evaluate_bekker_wong(const SoilParams& soil, double fz_n, double width_m, double patch_length_m,
                                     double abs_slip, double abs_kappa, double pass_count = 0.0);

}  // namespace rs::terra
