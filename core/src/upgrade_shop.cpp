// Apache-2.0 — OpenGrid Physics-Backed Upgrade Shop implementation.

#include "rs/upgrade_shop.hpp"
#include "rs/setup.hpp"

#include <algorithm>
#include <cmath>

namespace rs {

int compute_upgrade_cost_cr(const UpgradeBuild& b) {
    static constexpr int kEcuCost[4] = {0, 2800, 7200, 15500};
    static constexpr int kFiCost[5] = {0, 8500, 16500, 29000, 19500};
    static constexpr int kWtCost[4] = {0, 3200, 8400, 18000};
    static constexpr int kSuspCost[4] = {0, 2600, 6800, 14000};
    static constexpr int kAeroCost[4] = {0, 2400, 6200, 14500};
    static constexpr int kBrakeCost[4] = {0, 2800, 11500, 22000};
    static constexpr int kTransCost[3] = {0, 12500, 16000};
    static constexpr int kTyreCost[4] = {0, 1800, 4800, 9600};

    int total = 0;
    total += kEcuCost[std::clamp(b.ecu_stage, 0, 3)];
    total += kFiCost[std::clamp(static_cast<int>(b.induction), 0, 4)];
    total += kWtCost[std::clamp(b.weight_reduction_stage, 0, 3)];
    total += kSuspCost[std::clamp(b.suspension_stage, 0, 3)];
    total += kAeroCost[std::clamp(b.aero_stage, 0, 3)];
    total += kBrakeCost[std::clamp(static_cast<int>(b.brakes), 0, 3)];
    total += kTransCost[std::clamp(static_cast<int>(b.transmission), 0, 2)];
    total += kTyreCost[std::clamp(static_cast<int>(b.tyres), 0, 3)];
    return total;
}

CarConfig apply_upgrade_build(const CarConfig& base, const UpgradeBuild& b) {
    CarConfig c = base;

    // 1. ECU + Forced Induction: real torque-curve scaling + redline extension
    static constexpr double kEcuMul[4] = {1.0, 1.07, 1.15, 1.24};
    static constexpr double kEcuRedlineAdd[4] = {0.0, 250.0, 500.0, 800.0};
    static constexpr double kFiMul[5] = {1.0, 1.18, 1.32, 1.48, 1.28};

    const int ecu = std::clamp(b.ecu_stage, 0, 3);
    const int fi = std::clamp(static_cast<int>(b.induction), 0, 4);
    const double torque_mul = kEcuMul[ecu] * kFiMul[fi];
    const double redline_scale = (c.engine.redline_rpm + kEcuRedlineAdd[ecu]) / std::max(1000.0, c.engine.redline_rpm);

    for (auto& pt : c.engine.torque_curve) {
        pt[0] *= redline_scale;
        // Supercharger boosts low-end flat; Race Twin-Turbo peaks stronger above mid-RPM
        double rpm_shape = 1.0;
        if (b.induction == ForcedInductionKit::TwinScrewSupercharger) {
            rpm_shape = 1.04 - 0.05 * (pt[0] / std::max(1000.0, c.engine.redline_rpm * redline_scale));
        } else if (b.induction == ForcedInductionKit::RaceTwinTurbo) {
            const double frac = clamp(pt[0] / std::max(1000.0, c.engine.redline_rpm * redline_scale), 0.0, 1.0);
            rpm_shape = 0.88 + 0.18 * frac;
        }
        pt[1] *= torque_mul * rpm_shape;
    }
    c.engine.redline_rpm += kEcuRedlineAdd[ecu];
    c.drivetrain.clutch_max_torque *= std::max(1.0, torque_mul * 1.12);

    // 2. Weight Reduction: reduces real sprung mass & scales rigid-body inertia proportionally
    static constexpr double kMassScale[4] = {1.0, 0.96, 0.915, 0.87};
    const int wt = std::clamp(b.weight_reduction_stage, 0, 3);
    const double m_scale = kMassScale[wt];
    c.mass *= m_scale;
    c.inertia_xx *= m_scale * 0.98;
    c.inertia_yy *= m_scale * 0.96;
    c.inertia_zz *= m_scale * 0.96;
    c.cg_height = std::max(0.32, c.cg_height - 0.008 * wt);

    // 3. Suspension Upgrade: stiffer springs, ARBs, dampers & subtle ride-height drop
    static constexpr double kSpringMul[4] = {1.0, 1.12, 1.28, 1.48};
    static constexpr double kArbMul[4] = {1.0, 1.14, 1.32, 1.52};
    static constexpr double kDamperMul[4] = {1.0, 1.10, 1.24, 1.40};
    const int susp = std::clamp(b.suspension_stage, 0, 3);
    if (susp > 0) {
        for (AxleParams* ax : {&c.front, &c.rear}) {
            ax->spring_rate *= kSpringMul[susp];
            ax->anti_roll_rate *= kArbMul[susp];
            ax->damper_bump *= kDamperMul[susp];
            ax->damper_rebound *= kDamperMul[susp];
        }
        c.aero.static_ride_height_front_m = std::max(0.055, c.aero.static_ride_height_front_m - 0.006 * susp);
        c.aero.static_ride_height_rear_m = std::max(0.065, c.aero.static_ride_height_rear_m - 0.005 * susp);
    }

    // 4. Aero Kit: real Cl*A downforce gain with physical induced-drag Cd*A trade-off
    static constexpr double kClAdd[4] = {0.0, 0.35, 0.95, 1.75};
    static constexpr double kCdAdd[4] = {0.0, 0.04, 0.12, 0.24};
    const int aero = std::clamp(b.aero_stage, 0, 3);
    if (aero > 0) {
        c.aero.lift_area += kClAdd[aero];
        c.aero.drag_area += kCdAdd[aero];
    }

    // 5. Brake Kit: real rotor material & clamping torque upgrade
    if (b.brakes == BrakeKit::SportSlottedIron) {
        c.brake_torque_total *= 1.12;
        c.brake_thermal.disc_type = BrakeDiscType::CastIron;
    } else if (b.brakes == BrakeKit::CarbonCeramic) {
        c.brake_torque_total *= 1.24;
        c.brake_thermal.disc_type = BrakeDiscType::CarbonCeramic;
    } else if (b.brakes == BrakeKit::MotorsportCarbonCarbon) {
        c.brake_torque_total *= 1.36;
        c.brake_thermal.disc_type = BrakeDiscType::CarbonCarbon;
    }

    // 6. Transmission Swap
    if (b.transmission == TransmissionSwap::SequentialDogBox) {
        c.drivetrain.transmission = "dog_box";
        c.drivetrain.efficiency = std::min(0.96, c.drivetrain.efficiency + 0.015);
    } else if (b.transmission == TransmissionSwap::DualClutchDct) {
        c.drivetrain.transmission = "dct";
        c.drivetrain.efficiency = std::min(0.955, c.drivetrain.efficiency + 0.010);
    }

    // 7. Tyre Compound Upgrade
    if (b.tyres == TyreUpgrade::StreetPerformance) {
        c.tire_front.mu_x = std::max(c.tire_front.mu_x, 1.26);
        c.tire_front.mu_y = std::max(c.tire_front.mu_y, 1.26);
        c.tire_rear.mu_x = std::max(c.tire_rear.mu_x, 1.30);
        c.tire_rear.mu_y = std::max(c.tire_rear.mu_y, 1.30);
    } else if (b.tyres == TyreUpgrade::SemiSlick) {
        apply_compound(c.tire_front, "semi_slick");
        apply_compound(c.tire_rear, "semi_slick");
        c.tire_front.mu_x = std::max(c.tire_front.mu_x, 1.48);
        c.tire_front.mu_y = std::max(c.tire_front.mu_y, 1.48);
        c.tire_rear.mu_x = std::max(c.tire_rear.mu_x, 1.52);
        c.tire_rear.mu_y = std::max(c.tire_rear.mu_y, 1.52);
    } else if (b.tyres == TyreUpgrade::RacingSlick) {
        apply_compound(c.tire_front, "slick");
        apply_compound(c.tire_rear, "slick");
        c.tire_front.mu_x = std::max(c.tire_front.mu_x, 1.82);
        c.tire_front.mu_y = std::max(c.tire_front.mu_y, 1.82);
        c.tire_rear.mu_x = std::max(c.tire_rear.mu_x, 1.88);
        c.tire_rear.mu_y = std::max(c.tire_rear.mu_y, 1.88);
    }

    c.finalize();
    return c;
}

UpgradePiReport compute_upgrade_pi(const CarConfig& cfg, const UpgradeBuild* build) {
    UpgradePiReport out{};
    const CarStats st = car_stats(cfg);
    out.peak_hp = st.peak_power_kw * 1.341022;
    out.peak_torque_nm = st.peak_torque_nm;
    out.mass_kg = cfg.mass;
    out.power_to_weight_hp_per_ton = out.peak_hp / std::max(0.4, cfg.mass / 1000.0);

    // Downforce at 250 km/h (69.44 m/s) in kgf
    const double q250 = 0.5 * 1.225 * 69.444 * 69.444;
    out.downforce_at_250kmh_kg = std::max(0.0, q250 * cfg.aero.lift_area / 9.80665);

    // Estimated 0-100 km/h from power-to-weight, traction grip, and layout
    const double launch_grip = (cfg.drivetrain.layout == "awd") ? 1.18 :
                               (cfg.drivetrain.layout == "rwd") ? 1.00 : 0.84;
    const double a_eff = std::min(9.80665 * st.grip * launch_grip,
                                  (st.peak_power_kw * 1000.0 * 0.78) / std::max(400.0, cfg.mass * 18.0));
    out.est_0_to_100_s = clamp(27.78 / std::max(2.2, a_eff) + 0.35, 1.85, 14.0);

    // Physics-derived Performance Index (100..999) combining power/weight, mechanical grip, aero, and braking
    const double raw_pi =
        160.0 +
        0.72 * out.power_to_weight_hp_per_ton +
        145.0 * (st.grip - 0.90) +
        58.0 * std::max(0.0, cfg.aero.lift_area) +
        22.0 * (cfg.brake_torque_total / std::max(400.0, cfg.mass) - 4.0);
    out.pi = static_cast<int>(std::round(clamp(raw_pi, 100.0, 999.0)));

    if (out.pi >= 920) out.car_class = "X";
    else if (out.pi >= 840) out.car_class = "S2";
    else if (out.pi >= 740) out.car_class = "S1";
    else if (out.pi >= 630) out.car_class = "A";
    else if (out.pi >= 520) out.car_class = "B";
    else if (out.pi >= 400) out.car_class = "C";
    else out.car_class = "D";

    if (build) out.total_upgrade_cost_cr = compute_upgrade_cost_cr(*build);
    return out;
}

}  // namespace rs
