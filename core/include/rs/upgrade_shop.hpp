// Apache-2.0 — OpenGrid Physics-Backed Upgrade Shop & Performance Index Calculator.
// Every aftermarket part mutates real CarConfig physics (torque curve, redline, boost, mass,
// inertia tensor, spring/ARB/damper rates, brake rotor material/torque, aero Cl*A/Cd*A, gearbox, tyres).
// Pure C++20, engine-agnostic: transfers 1:1 into UE 5.8 Garage UI & Steam Economy.
#pragma once

#include <string>
#include "rs/config.hpp"

namespace rs {

enum class ForcedInductionKit : int {
    Stock = 0,
    StreetTurbo = 1,
    SportTwinScroll = 2,
    RaceTwinTurbo = 3,
    TwinScrewSupercharger = 4
};

enum class TransmissionSwap : int {
    Stock = 0,
    SequentialDogBox = 1,
    DualClutchDct = 2
};

enum class BrakeKit : int {
    Stock = 0,
    SportSlottedIron = 1,
    CarbonCeramic = 2,
    MotorsportCarbonCarbon = 3
};

enum class TyreUpgrade : int {
    Stock = 0,
    StreetPerformance = 1,
    SemiSlick = 2,
    RacingSlick = 3
};

struct UpgradeBuild {
    int ecu_stage = 0;                                      // 0..3 (torque & redline calibration)
    ForcedInductionKit induction = ForcedInductionKit::Stock;
    int weight_reduction_stage = 0;                         // 0..3 (-4% / -8.5% / -13% mass + inertia)
    int suspension_stage = 0;                               // 0..3 (street / sport / coilover / race)
    int aero_stage = 0;                                     // 0..3 (splitter + GT rear wing Cl*A & Cd*A)
    BrakeKit brakes = BrakeKit::Stock;
    TransmissionSwap transmission = TransmissionSwap::Stock;
    TyreUpgrade tyres = TyreUpgrade::Stock;
};

struct UpgradePiReport {
    int pi = 400;                  // 100..999 Forza/GT-style physics performance index
    std::string car_class = "B";   // D / C / B / A / S1 / S2 / X
    double peak_hp = 0.0;
    double peak_torque_nm = 0.0;
    double mass_kg = 0.0;
    double power_to_weight_hp_per_ton = 0.0;
    double est_0_to_100_s = 0.0;
    double downforce_at_250kmh_kg = 0.0;
    int total_upgrade_cost_cr = 0;
};

// Apply physical aftermarket upgrades directly to a CarConfig (zero fake stat bars).
CarConfig apply_upgrade_build(const CarConfig& base, const UpgradeBuild& build);

// Compute physics-derived Performance Index (D..X), dyno HP/Nm, mass, aero kg @ 250 km/h, and total shop cost.
UpgradePiReport compute_upgrade_pi(const CarConfig& cfg, const UpgradeBuild* build = nullptr);

// Total shop price in Credits for an UpgradeBuild.
int compute_upgrade_cost_cr(const UpgradeBuild& build);

}  // namespace rs
