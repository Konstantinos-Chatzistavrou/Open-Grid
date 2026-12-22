// Player-facing setup logic, shared by every engine front end:
//   - garage tuning (brake bias, gearing, suspension, anti-roll balance, differential)
//   - the car spec sheet shown in the garage (computed from the physics config, never typed in)
//   - rival roster (data/rivals.json) and difficulty scaling of the AI
//   - race events: what a menu choice (mode, laps, rivals, grid slot) means for the grid
// None of this runs per frame: it is called when a race is set up.
#pragma once
#include <array>
#include <string>
#include <vector>
#include "rs/ai.hpp"
#include "rs/config.hpp"

namespace rs {

// ------------------------------------------------------------------ garage tuning
// Each field is an index into its step table below. The default is stock.
struct Tune {
    int brake_bias = 2;   // kBrakeBiasSteps: added to the car's front brake bias
    int gearing = 1;      // kGearingSteps: final-drive multiplier (short / stock / long)
    int suspension = 1;   // kSuspensionSteps: springs + dampers multiplier (soft / stock / stiff)
    int arb = 1;          // 0 stiffer front (understeer), 1 stock, 2 stiffer rear (oversteer)
    int diff = 1;         // 0 loose, 1 stock, 2 locked (LSD preload / ramps)
};
inline constexpr std::array<double, 5> kBrakeBiasSteps = {-0.04, -0.02, 0.0, 0.02, 0.04};
inline constexpr std::array<double, 3> kGearingSteps = {1.1, 1.0, 0.9};
inline constexpr std::array<double, 3> kSuspensionSteps = {0.85, 1.0, 1.15};

// Returns the car JSON (schema car/1) with the tune applied, so it can be saved and loaded like any
// other car file. Out-of-range indices are clamped. Throws on invalid JSON.
std::string apply_tune(const std::string& car_json, const Tune& tune);

// ------------------------------------------------------------------ 1:1 Real-Unit Engineering Setup Garage (V5)
// Exposes underlying physics parameters in real motorsport units (N/mm, clicks, deg, mm, kPa/PSI, %, L)
// plus a damped static equilibrium solver computing corner weights, cross-weight %, and settled ride heights.
struct EngineeringSetup {
    std::array<double, 2> spring_rate_n_per_mm{65.0, 62.0};              // [front, rear] spring rate (N/mm)
    std::array<double, 2> arb_rate_n_per_mm{30.0, 22.0};                 // [front, rear] anti-roll bar rate (N/mm)
    std::array<int, 2> damper_bump_clicks{10, 10};                       // [front, rear] 0..20 clicks (10 = baseline, +-4%/click)
    std::array<int, 2> damper_rebound_clicks{10, 10};                    // [front, rear] 0..20 clicks (10 = baseline, +-4%/click)
    std::array<double, 2> camber_deg{-1.5, -1.2};                        // [front, rear] static camber (deg, negative = top in)
    std::array<double, 2> toe_mm{-0.5, 1.5};                             // [front, rear] total axle toe (+ = toe-in, mm)
    std::array<double, 4> cold_pressure_kpa{220.0, 220.0, 220.0, 220.0}; // FL, FR, RL, RR cold tyre pressure (kPa)
    std::array<double, 4> ride_height_trim_mm{0.0, 0.0, 0.0, 0.0};       // FL, FR, RL, RR spring perch trim (mm; + raises corner)
    double brake_bias_pct = 62.0;                                        // % front brake bias (45..80%)
    std::string rear_diff_type = "lsd";                                  // "open", "lsd", "torsen", "viscous", "locked"
    double diff_preload_nm = 60.0;                                       // N m differential preload
    double diff_power_ramp = 0.35;                                       // 0..1 Salisbury power ramp
    double diff_coast_ramp = 0.20;                                       // 0..1 Salisbury coast ramp
    double diff_tbr = 3.0;                                               // 1.5..5.0 Torsen ATB torque bias ratio
    double diff_viscous_nms = 25.0;                                      // N m s/rad Viscous LSD shear coefficient
    double wing_angle_deg = 4.0;                                         // 0..18 deg rear wing angle
    double final_drive = 3.70;                                           // final drive ratio
    double fuel_liters = 55.0;                                           // L fuel load (5..tank capacity)

    static constexpr double kpa_to_psi(double kpa) { return kpa * 0.1450377377; }
    static constexpr double psi_to_kpa(double psi) { return psi / 0.1450377377; }
};

struct StaticEquilibriumResult {
    std::array<double, 4> corner_weight_kg{};       // FL, FR, RL, RR settled static wheel load (kg)
    std::array<double, 4> ride_height_mm{};         // FL, FR, RL, RR settled underbody clearance (mm)
    std::array<double, 4> static_compression_mm{};  // FL, FR, RL, RR spring compression (mm)
    std::array<double, 4> static_camber_deg{};      // FL, FR, RL, RR settled wheel camber (deg)
    double total_mass_kg = 0.0;
    double front_weight_pct = 50.0;                 // (FL + FR) / total * 100
    double left_weight_pct = 50.0;                  // (FL + RL) / total * 100
    double cross_weight_pct = 50.0;                 // (FR + RL) / total * 100 (wedge %)
    double front_ride_height_mm = 0.0;              // mean front settled clearance (mm)
    double rear_ride_height_mm = 0.0;               // mean rear settled clearance (mm)
    double rake_mm = 0.0;                           // rear - front settled ride height (mm)
    double residual_force_n = 0.0;                  // |sum(Fz) - m*g| at convergence (N)
    bool converged = false;
};

EngineeringSetup engineering_setup_from_config(const CarConfig& cfg);
CarConfig apply_engineering_setup(const CarConfig& base, const EngineeringSetup& setup);
StaticEquilibriumResult solve_static_equilibrium(const CarConfig& cfg, const EngineeringSetup* setup = nullptr);

// ------------------------------------------------------------------ spec sheet
struct CarStats {
    std::string name, layout;
    double peak_power_kw = 0, peak_power_rpm = 0, peak_torque_nm = 0, mass_kg = 0;
    double power_to_weight = 0;   // W/kg
    double grip = 0;              // mean lateral peak mu of front and rear tyres
    double downforce_area = 0;    // Cl*A, m^2
    double brake_bias_front = 0;
};
CarStats car_stats(const CarConfig& cfg);

// ------------------------------------------------------------------ rivals
struct Rival {
    std::string name;
    AIParams params;
};
// data/rivals.json (schema rivals/1). Throws std::runtime_error with a readable message.
std::vector<Rival> load_rivals(const std::string& path);
std::vector<Rival> parse_rivals(const std::string& json_text);

// 0 easy (brakes earlier, reacts slower, less pushy), 1 normal (as authored), 2 hard.
enum Difficulty { kEasy = 0, kNormal = 1, kHard = 2 };
AIParams apply_difficulty(AIParams p, int difficulty);

// ------------------------------------------------------------------ race events
enum EventMode { kStreetRace = 0, kTimeAttack = 1, kPackRace = 2 };
inline constexpr int kMaxCars = 8;
struct EventSetup {
    int cars = 1;           // grid size including the player
    int player_index = 0;   // 0 = pole
    int laps = 1;
};
// grid_slot: requested start position (0 = front); clamped to the grid.
EventSetup make_event(int mode, int laps, int rivals, int grid_slot);

}  // namespace rs
