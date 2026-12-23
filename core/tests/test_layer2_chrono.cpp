// Layer 2 (docs/validation.md): the Open Grid core against Project Chrono on the SAME vehicle files.
//
// tools/physics/chrono_to_cars.mjs converts Chrono's Audi, HMMWV and Nissan Patrol vehicle files into cars
// (data/reference/chrono-vehicles/cars/). tools/physics/chrono_layer2/iso4138_circle.py runs the ISO 4138 constant-radius
// circle on those same files in PyChrono 10 and stores the result in data/reference/chrono-layer2/iso4138_circle.json
// (committed, so CI needs no Chrono). This test runs the identical procedure (iso4138.hpp: R = 100 m, 0.25 m/s^2 ramp, fit over
// 0.25-0.55 g) on the converted cars in the core and compares. Both sides read Chrono's own Pac02 .tir, so the tyre data is
// shared; what differs is the chassis, suspension, load transfer and tyre dynamics.
//
// What this is NOT: Chrono is not a measured car (its maintainers validate one vehicle, FED-Alpha). Agreement would mean
// "two independent implementations agree"; it would not mean "the car is right".
//
// What this found (the bands below are a guard that the gaps do not GROW, not a claim of agreement):
//   * Body roll gradient: the core is 41-60 % below Chrono on all three cars. Static theory (spring rate, track, CG height,
//     tyre vertical stiffness in series) gives 2.7 deg/g for the Audi and Chrono gives 2.63; the core gives 1.56. Vehicle::step
//     applies the spring rate to the ground-contact compression and uses the tyre's vertical stiffness only to modulate the load
//     afterwards, so the roll (and heave, pitch) stiffness is the springs alone. Running the Audi with the series wheel rate
//     (92 kN/m instead of 137 kN/m) moves the core to 2.36 deg/g. Tighten the roll band once that is fixed.
//   * Limit lateral acceleration on R = 100 m: the core is 9-23 % below Chrono. Not explained yet.
//   * Understeer gradient K_us: within about 1 deg/g everywhere; the HMMWV understeers most in both.
#include <cmath>
#include <cstdio>
#include <fstream>
#include <stdexcept>
#include <string>
#include <vector>
#include "harness.hpp"
#include "iso4138.hpp"
#include "nlohmann/json.hpp"

using namespace rs;
using namespace iso_test;

RS_TEST(layer2_chrono_iso4138) {
    std::ifstream f(test::data_path("reference/chrono-layer2/iso4138_circle.json"));
    if (!f) throw std::runtime_error("missing data file reference/chrono-layer2/iso4138_circle.json");
    const nlohmann::json ref = nlohmann::json::parse(f);

    const std::vector<std::string> ids = {"chrono_audi", "chrono_hmmwv", "chrono_patrol"};
    std::vector<Iso4138Result> core;
    std::vector<double> k_ch, roll_ch, ay_ch;

    std::printf("         ISO 4138 constant radius circle, R = 100 m, same vehicle files: core vs Project Chrono 10 (%s)\n",
                ref.at("chrono").at("package").get<std::string>().c_str());
    std::printf("         car            | K_us deg/g core / Chrono | roll deg/g core / Chrono (ratio) | beta@0.5g core / Chrono | a_y,max g core / Chrono (ratio)\n");
    for (const auto& id : ids) {
        const CarConfig cfg = load_car_config(test::data_path("reference/chrono-vehicles/cars/" + id + ".json"));
        const auto& c = ref.at("cars").at(id);
        // the converted car must be the car Chrono ran: same wheelbase to the millimetre
        test::check_range((id + ": wheelbase vs Chrono's spindle spacing").c_str(), cfg.wheelbase - c.at("wheelbase_m").get<double>(), -0.001, 0.001, "m");
        const Iso4138Result r = run_iso4138(cfg);
        core.push_back(r);
        k_ch.push_back(c.at("k_us_steer").get<double>());
        roll_ch.push_back(c.at("roll_grad").get<double>());
        ay_ch.push_back(c.at("ay_max_g").get<double>());
        std::printf("         %-14s | %6.2f / %6.2f          | %6.2f / %6.2f (%.2f)             | %6.2f / %6.2f         | %5.3f / %5.3f (%.2f)\n", id.c_str(), r.k_us_steer,
                    k_ch.back(), r.roll_grad, roll_ch.back(), r.roll_grad / roll_ch.back(), r.beta_05g, c.at("beta_05g").get<double>(), r.ay_max_g, ay_ch.back(),
                    r.ay_max_g / ay_ch.back());
    }

    for (std::size_t i = 0; i < ids.size(); ++i) {
        test::check_range((ids[i] + ": K_us, core minus Chrono [guard, today's worst 1.06]").c_str(), core[i].k_us_steer - k_ch[i], -1.5, 1.5, "deg/g");
        test::check_range((ids[i] + ": body roll gradient, core / Chrono [guard, today 0.40-0.59: known gap]").c_str(), core[i].roll_grad / roll_ch[i], 0.30, 1.30, "x");
        test::check_range((ids[i] + ": limit lateral acceleration, core / Chrono [guard, today 0.77-0.91]").c_str(), core[i].ay_max_g / ay_ch[i], 0.70, 1.15, "x");
        test::check((ids[i] + ": understeers in both simulators").c_str(), core[i].k_us_steer > 0.0 && k_ch[i] > 0.0);
    }
    // and they rank the three cars the same way for limit grip
    test::check("the HMMWV is the most understeering car in both simulators",
                core[1].k_us_steer > core[0].k_us_steer && core[1].k_us_steer > core[2].k_us_steer && k_ch[1] > k_ch[0] && k_ch[1] > k_ch[2]);
    test::check("limit a_y order Chrono Patrol > Audi > HMMWV is the core's order too",
                core[2].ay_max_g > core[0].ay_max_g && core[0].ay_max_g > core[1].ay_max_g);
}

RS_TEST(layer2_chrono_iso4138_player_physics) {
    // Runs the exact ISO 4138 constant-radius circle against Project Chrono 10 with the full player physics
    // stack switched ON (matching core/wasm/bridge.cpp and UE 5.8 OpenGridVehicleComponent::ApplyFeatureFlags).
    std::ifstream f(test::data_path("reference/chrono-layer2/iso4138_circle.json"));
    if (!f) throw std::runtime_error("missing data file reference/chrono-layer2/iso4138_circle.json");
    const nlohmann::json ref = nlohmann::json::parse(f);

    const std::vector<std::string> ids = {"chrono_audi", "chrono_hmmwv", "chrono_patrol"};
    std::vector<Iso4138Result> core;
    std::vector<double> k_ch, roll_ch, ay_ch;

    std::printf("         ISO 4138 constant radius circle (PLAYER PHYSICS ON), R = 100 m vs Project Chrono 10 (%s)\n",
                ref.at("chrono").at("package").get<std::string>().c_str());
    std::printf("         car            | K_us deg/g core / Chrono | roll deg/g core / Chrono (ratio) | beta@0.5g core / Chrono | a_y,max g core / Chrono (ratio)\n");
    for (const auto& id : ids) {
        const CarConfig cfg = load_car_config(test::data_path("reference/chrono-vehicles/cars/" + id + ".json"));
        const auto& c = ref.at("cars").at(id);
        const Iso4138Result r = run_iso4138(cfg, /*player_physics=*/true);
        core.push_back(r);
        k_ch.push_back(c.at("k_us_steer").get<double>());
        roll_ch.push_back(c.at("roll_grad").get<double>());
        ay_ch.push_back(c.at("ay_max_g").get<double>());
        std::printf("         %-14s | %6.2f / %6.2f          | %6.2f / %6.2f (%.2f)             | %6.2f / %6.2f         | %5.3f / %5.3f (%.2f)\n",
                    id.c_str(), r.k_us_steer, k_ch.back(), r.roll_grad, roll_ch.back(), r.roll_grad / roll_ch.back(),
                    r.beta_05g, c.at("beta_05g").get<double>(), r.ay_max_g, ay_ch.back(), r.ay_max_g / ay_ch.back());
    }

    // With series tyre compliance ON in the player stack, Audi body roll closes from 60% -> ~92% of Chrono,
    // and Patrol closes from 49% -> ~73% of Chrono.
    test::check_range("chrono_audi (player ON): body roll ratio vs Chrono 10 [>= 0.80x]",
                      core[0].roll_grad / roll_ch[0], 0.80, 1.15, "x");
    test::check_range("chrono_patrol (player ON): body roll ratio vs Chrono 10 [>= 0.65x]",
                      core[2].roll_grad / roll_ch[2], 0.65, 1.15, "x");
    test::check_range("chrono_hmmwv (player ON): body roll ratio vs Chrono 10 [>= 0.42x]",
                      core[1].roll_grad / roll_ch[1], 0.42, 1.15, "x");
    for (std::size_t i = 0; i < ids.size(); ++i) {
        test::check_range((ids[i] + " (player ON): K_us core minus Chrono").c_str(),
                          core[i].k_us_steer - k_ch[i], -1.6, 1.6, "deg/g");
        test::check_range((ids[i] + " (player ON): limit lateral acceleration core / Chrono").c_str(),
                          core[i].ay_max_g / ay_ch[i], 0.70, 1.15, "x");
        test::check((ids[i] + " (player ON): understeers in both simulators").c_str(),
                    core[i].k_us_steer > 0.0 && k_ch[i] > 0.0);
    }
    test::check("player ON: HMMWV is the most understeering car in both simulators",
                core[1].k_us_steer > core[0].k_us_steer && core[1].k_us_steer > core[2].k_us_steer);
    test::check("player ON: limit a_y order Patrol > Audi > HMMWV matches Chrono",
                core[2].ay_max_g > core[0].ay_max_g && core[0].ay_max_g > core[1].ay_max_g);
}
