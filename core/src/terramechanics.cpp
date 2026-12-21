// Apache-2.0 — Clean-room Bekker-Wong Terramechanics implementation.
#include "rs/terramechanics.hpp"
#include <algorithm>
#include <cmath>

namespace rs::terra {

SoilParams soil_params_for(SoilType type) {
    constexpr double kDegToRad = kPi / 180.0;
    SoilParams s;
    switch (type) {
        case SoilType::Gravel:
            s.kc = 45000.0;
            s.kphi = 3500000.0;
            s.n = 0.85;
            s.cohesion_pa = 1500.0;
            s.friction_rad = 34.0 * kDegToRad;
            s.shear_mod_m = 0.022;
            s.bulk_density = 1750.0;
            s.slip_sinkage_k = 0.35;
            s.rut_hardening = 0.28;
            return s;
        case SoilType::DryGrass:
            s.kc = 55000.0;
            s.kphi = 1740000.0;
            s.n = 0.80;
            s.cohesion_pa = 4500.0;
            s.friction_rad = 28.0 * kDegToRad;
            s.shear_mod_m = 0.028;
            s.bulk_density = 1500.0;
            s.slip_sinkage_k = 0.40;
            s.rut_hardening = 0.22;
            return s;
        case SoilType::WetMud:
            s.kc = 12000.0;
            s.kphi = 515000.0;
            s.n = 0.65;
            s.cohesion_pa = 3800.0;
            s.friction_rad = 13.0 * kDegToRad;
            s.shear_mod_m = 0.045;
            s.bulk_density = 1650.0;
            s.slip_sinkage_k = 0.85;
            s.rut_hardening = 0.20;
            return s;
        case SoilType::PackedSnow:
            s.kc = 28000.0;
            s.kphi = 4530000.0;
            s.n = 1.20;
            s.cohesion_pa = 1030.0;
            s.friction_rad = 19.7 * kDegToRad;
            s.shear_mod_m = 0.032;
            s.bulk_density = 420.0;
            s.slip_sinkage_k = 0.55;
            s.rut_hardening = 0.40;
            return s;
        case SoilType::DeepSnow:
            s.kc = 18000.0;
            s.kphi = 1495000.0;
            s.n = 1.15;
            s.cohesion_pa = 600.0;
            s.friction_rad = 16.0 * kDegToRad;
            s.shear_mod_m = 0.050;
            s.bulk_density = 240.0;
            s.slip_sinkage_k = 0.90;
            s.rut_hardening = 0.50;
            return s;
        case SoilType::None:
        default:
            return s;
    }
}

SoilType classify_surface_soil(const std::string& surface_name, double water_depth_mm) {
    if (surface_name == "gravel") return (water_depth_mm > 0.8) ? SoilType::WetMud : SoilType::Gravel;
    if (surface_name == "dirt") return (water_depth_mm > 0.6) ? SoilType::WetMud : SoilType::Gravel;
    if (surface_name == "grass") return (water_depth_mm > 0.8) ? SoilType::WetMud : SoilType::DryGrass;
    if (surface_name == "mud") return SoilType::WetMud;
    if (surface_name == "snow") return SoilType::PackedSnow;
    if (surface_name == "deep_snow") return SoilType::DeepSnow;
    return SoilType::None;
}

WheelSoilOutput evaluate_bekker_wong(const SoilParams& soil, double fz_n, double width_m, double patch_length_m,
                                     double abs_slip, double abs_kappa, double pass_count) {
    WheelSoilOutput out;
    if (fz_n <= 10.0 || soil.kphi <= 1.0) return out;
    out.active = true;

    const double b = clamp(width_m, 0.12, 0.50);
    const double l = clamp(patch_length_m, 0.10, 0.45);
    const double n = clamp(soil.n, 0.30, 2.00);
    const double passes = clamp(pass_count, 0.0, 6.0);

    // 1. Multi-pass rut compaction hardening: repeated wheel passes compact the soil bed.
    const double k_eq_virgin = soil.kc / b + soil.kphi;
    const double k_eq = k_eq_virgin * (1.0 + soil.rut_hardening * passes);

    // 2. Bekker pressure-sinkage z_0 = (p / k_eq)^(1/n) + slip-sinkage z = z_0 * (1 + c_slip * |kappa|).
    const double area = b * l;
    const double pressure = fz_n / area;
    const double z_static = std::pow(std::max(pressure / std::max(k_eq, 100.0), 1e-12), 1.0 / n);
    const double slip_grow = 1.0 + soil.slip_sinkage_k * clamp(abs_kappa, 0.0, 1.0);
    // Multi-pass rut reduces incremental virgin sinkage (subsequent passes roll on already-compacted bed).
    const double z_total = clamp(z_static * slip_grow, 0.0, 0.22);
    out.sinkage_m = z_total;

    // 3. Bekker compaction resistance R_c = b * k_eq * z^(n+1) / (n + 1).
    const double rc = (b * k_eq / (n + 1.0)) * std::pow(z_total, n + 1.0);
    out.compaction_drag_n = clamp(rc, 0.0, 0.65 * fz_n);

    // 4. Passive earth-pressure bulldozing resistance R_b = b * (0.5 * rho * g * z^2 * K_p + 2 * c * z * sqrt(K_p)).
    const double tan_half = rs::det::tan(0.25 * kPi + 0.5 * clamp(soil.friction_rad, 0.0, 0.85));
    const double kp = tan_half * tan_half;
    const double rb = b * (0.5 * soil.bulk_density * kGravity * z_total * z_total * kp
                           + 2.0 * soil.cohesion_pa * z_total * std::sqrt(kp));
    // Bulldozing diminishes on already-compacted multi-pass ruts.
    const double rut_bull_scale = 1.0 / (1.0 + 0.65 * passes);
    out.bulldozing_drag_n = clamp(rb * rut_bull_scale, 0.0, 0.55 * fz_n);
    out.total_drag_n = clamp(out.compaction_drag_n + out.bulldozing_drag_n, 0.0, 0.85 * fz_n);

    // 5. Janosi-Hanamoto soil shear traction limit.
    const double tan_phi = rs::det::tan(clamp(soil.friction_rad, 0.0, 0.85));
    const double f_mohr = area * soil.cohesion_pa + fz_n * tan_phi;
    const double ks = std::max(soil.shear_mod_m, 0.005);
    const double s_eff = std::max(abs_slip, 1e-4);
    const double x = (s_eff * l) / ks;
    const double jh_factor = (x > 1e-3) ? (1.0 - (1.0 - rs::det::exp(-x)) / x) : (0.5 * x);
    // Even at steady-state peak slip (s ~ 0.25), expose peak Janosi-Hanamoto traction cap.
    const double x_peak = (0.30 * l) / ks;
    const double jh_peak = 1.0 - (1.0 - rs::det::exp(-x_peak)) / x_peak;
    out.shear_traction_cap_n = f_mohr * std::max(jh_factor, 0.35 * jh_peak);
    out.grip_scale = clamp((f_mohr * jh_peak) / std::max(fz_n, 1.0), 0.18, 0.95);
    return out;
}

}  // namespace rs::terra
