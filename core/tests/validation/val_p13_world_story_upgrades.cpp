// Apache-2.0 — PR-P13 Validation Suite:
//   1. validation_p13_3d_cities_and_circuits   (27 full 3D tracks: 5 GP + 3 elevation monsters + 19 world cities)
//   2. validation_p13_story_campaign_and_save  (5-Act / 25-Chapter / 12-Boss campaign + pink-slip unlock + JSON save)
//   3. validation_p13_physics_upgrade_shop     (real CarConfig torque/mass/aero/brake mutation + PI jump + 400Hz drive)
//   4. validation_p13_crew_chief_and_districts (real-time spotter left/right/3-wide/rain/fuel/heat + 19-city profiles)

#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <memory>
#include <string>
#include <vector>
#include <nlohmann/json.hpp>

#include "rs/campaign.hpp"
#include "rs/config.hpp"
#include "rs/crew_chief.hpp"
#include "rs/pit_strategy.hpp"
#include "rs/sim.hpp"
#include "rs/track_3d.hpp"
#include "rs/upgrade_shop.hpp"
#include "validation_harness.hpp"

namespace {

using namespace rs;
using namespace rs::val;

RS_VAL_TEST(validation_p13_3d_cities_and_circuits) {
    namespace fs = std::filesystem;
    const fs::path dir = fs::path(RS_DATA_DIR) / "tracks_3d";
    int loaded = 0;
    int with_relief = 0;
    for (const auto& entry : fs::directory_iterator(dir)) {
        if (!entry.is_regular_file()) continue;
        const std::string name = entry.path().filename().string();
        if (name.size() <= 13 || name.substr(name.size() - 13) != ".track3d.json") continue;
        const Track3D t = Track3D::load(entry.path().string());
        if (t.length() > 800.0 && t.samples().size() >= 100) {
            ++loaded;
            if ((t.max_z() - t.min_z()) > 2.0) ++with_relief;
        }
    }
    const Track3D bathurst = Track3D::load(data_path("tracks_3d/mount_panorama.track3d.json"));
    const Track3D corkscrew = Track3D::load(data_path("tracks_3d/laguna_corkscrew.track3d.json"));
    const Track3D hakone = Track3D::load(data_path("tracks_3d/hakone_touge.track3d.json"));
    const Track3D sf = Track3D::load(data_path("tracks_3d/city_sanfrancisco.track3d.json"));

    std::printf("  [world3d] loaded=%d tracks (%d with >2m elevation relief) | Bathurst=%.1fm, Corkscrew=%.1fm, Hakone=%.1fm, SF=%.1fm\n",
                loaded, with_relief,
                bathurst.max_z() - bathurst.min_z(),
                corkscrew.max_z() - corkscrew.min_z(),
                hakone.max_z() - hakone.min_z(),
                sf.max_z() - sf.min_z());

    check("all 27 3D tracks load cleanly (5 GP + 3 elevation + 19 cities)", loaded >= 27);
    check_range("Mount Panorama vertical relief", bathurst.max_z() - bathurst.min_z(), 150.0, 200.0, "m");
    check_range("Laguna Corkscrew vertical relief", corkscrew.max_z() - corkscrew.min_z(), 45.0, 75.0, "m");
    check_range("Hakone Touge vertical relief", hakone.max_z() - hakone.min_z(), 120.0, 175.0, "m");
    check("San Francisco city 3D preserves real DEM hill relief (> 15 m)", (sf.max_z() - sf.min_z()) > 15.0);
    check("UE 5.8 tracks_catalog_dt.csv exported", fs::exists(fs::path(RS_DATA_DIR) / "ue5" / "tracks_catalog_dt.csv"));
}

RS_VAL_TEST(validation_p13_story_campaign_and_save) {
    const CampaignDefinition def = CampaignDefinition::load(data_path("story/campaign_main.json"));
    check("story campaign has 25 chapters", def.chapters.size() == 25);
    check("story campaign has 12 rival bosses", def.bosses.size() == 12);
    check("story campaign has >= 5 sponsors", def.sponsors.size() >= 5);

    CampaignEngine eng(def);
    check("select Act 1 sponsor", eng.select_sponsor("sp_kuro_tuning"));
    check("Chapter 1 unlocked at start", eng.is_chapter_unlocked("ch01_shuto_spark"));
    check("Chapter 3 locked before Chapter 2", !eng.is_chapter_unlocked("ch03_boss_kuro"));

    // Play through Act 1 (chapters 1..5 -> defeat Kuro & Vex -> unlock Act 2 + 2 pink-slip cars!)
    const char* act1_ids[5] = {
        "ch01_shuto_spark", "ch02_wangan_run", "ch03_boss_kuro", "ch04_nyc_heat", "ch05_boss_vex"
    };
    ChapterOutcome last{};
    for (const char* cid : act1_ids) {
        check(std::string("chapter unlocked: ") + cid, eng.is_chapter_unlocked(cid));
        last = eng.record_event_result(cid, 1, 0, true);
        check(std::string("chapter completed: ") + cid, last.completed);
    }

    check("Act 1 finale unlocked Act 2", last.act_unlocked && eng.state().current_act == 2);
    check("Boss Kuro & Vex defeated", eng.is_boss_defeated("boss_kuro") && eng.is_boss_defeated("boss_vex"));
    check("Pink-slip reward cars added to garage", eng.state().owned_cars.size() >= 3);
    check("Sponsor clean-win bonuses accrued", last.sponsor_bonus_cr > 0);
    check_range("Campaign completion after Act 1", eng.completion_percent(), 19.5, 20.5, "%");

    // Deterministic JSON save/load round-trip for UE 5.8 USaveGame
    const std::string saved = eng.state().to_json();
    const CampaignSaveState loaded = CampaignSaveState::from_json(saved);
    check("CampaignSaveState JSON round-trip exact",
          loaded.current_act == eng.state().current_act &&
          loaded.credits == eng.state().credits &&
          loaded.reputation == eng.state().reputation &&
          loaded.defeated_bosses.size() == eng.state().defeated_bosses.size());
}

RS_VAL_TEST(validation_p13_physics_upgrade_shop) {
    const CarConfig stock = load_car_config(data_path("cars/vela_gt.json"));
    const UpgradePiReport pi_stock = compute_upgrade_pi(stock);

    UpgradeBuild build{};
    build.ecu_stage = 3;
    build.induction = ForcedInductionKit::RaceTwinTurbo;
    build.weight_reduction_stage = 3;
    build.suspension_stage = 3;
    build.aero_stage = 3;
    build.brakes = BrakeKit::CarbonCeramic;
    build.transmission = TransmissionSwap::DualClutchDct;
    build.tyres = TyreUpgrade::RacingSlick;

    const CarConfig tuned = apply_upgrade_build(stock, build);
    const UpgradePiReport pi_tuned = compute_upgrade_pi(tuned, &build);

    std::printf("  [shop]    Vela GT stock: PI=%d (%s) %.0f hp / %.0f kg / DF@250=%.0f kg\n",
                pi_stock.pi, pi_stock.car_class.c_str(), pi_stock.peak_hp, pi_stock.mass_kg, pi_stock.downforce_at_250kmh_kg);
    std::printf("  [shop]    Vela GT Race:  PI=%d (%s) %.0f hp / %.0f kg / DF@250=%.0f kg / cost=%d Cr\n",
                pi_tuned.pi, pi_tuned.car_class.c_str(), pi_tuned.peak_hp, pi_tuned.mass_kg,
                pi_tuned.downforce_at_250kmh_kg, pi_tuned.total_upgrade_cost_cr);

    check("Upgrade build increases real peak HP > +65%", pi_tuned.peak_hp > pi_stock.peak_hp * 1.65);
    check("Weight reduction Stage 3 cuts real mass by ~13%", pi_tuned.mass_kg < stock.mass * 0.88);
    check("Aero Stage 3 boosts 250 km/h downforce > +400 kg", pi_tuned.downforce_at_250kmh_kg > pi_stock.downforce_at_250kmh_kg + 400.0);
    check("Carbon-Ceramic brake kit switches real rotor material", tuned.brake_thermal.disc_type == BrakeDiscType::CarbonCeramic);
    check("Performance Index jumps significantly (> +150 PI)", pi_tuned.pi > pi_stock.pi + 150);

    // Prove the heavily upgraded car drives cleanly at 400 Hz with zero NaNs (2.0 s pull in 4th gear)
    auto ground = std::make_shared<PlaneGround>();
    Simulation sim(tuned, ground);
    sim.dt = 1.0 / 400.0;
    sim.reset({}, 0.0, 22.0, 4);
    DriverInput in{};
    in.throttle = 1.0;
    in.gear = 4;
    in.auto_clutch = true;
    for (int k = 0; k < 800; ++k) sim.step(in);
    std::printf("  [shop]    2.0s 4th-gear pull: 22.0 -> %.1f m/s (%.0f km/h)\n",
                sim.last.speed, sim.last.speed * 3.6);
    check("Upgraded Race Vela GT accelerates cleanly at 400 Hz", std::isfinite(sim.last.speed) && sim.last.speed > 42.0);
}

RS_VAL_TEST(validation_p13_crew_chief_and_districts) {
    CrewChiefEngine cc;

    // 1. Spotter: Three Wide -> Clear All Around
    CrewChiefInput ci{};
    ci.sim_time_s = 10.0;
    ci.chassis.position = {0.0, 0.0, 0.45};
    ci.chassis.orientation = Quat{1.0, 0.0, 0.0, 0.0};
    ci.vehicle.speed = 45.0;
    std::vector<OtherCar> pack{
        OtherCar{{0.5,  2.4, 0.45}, {45.0, 0.0, 0.0}},  // left side (+Y)
        OtherCar{{-0.5, -2.4, 0.45}, {45.0, 0.0, 0.0}}, // right side (-Y)
    };
    ci.nearby_cars = &pack;
    const CrewCallout c_3w = cc.evaluate(ci);
    check("Spotter fires ThreeWide when cars flank both sides", c_3w.kind == CalloutKind::ThreeWide);

    pack.clear();
    ci.sim_time_s = 11.5;
    const CrewCallout c_clr = cc.evaluate(ci);
    check("Spotter fires ClearAllAround once traffic clears", c_clr.kind == CalloutKind::ClearAllAround);

    // 2. Heavy rain -> Box for Full Wets (and cooldown blocks spam)
    ci.sim_time_s = 15.0;
    ci.road_water_mm = 1.6;
    const CrewCallout c_wet = cc.evaluate(ci);
    check("Race engineer calls Box for Full Wets at 1.6 mm water", c_wet.kind == CalloutKind::RainBoxWets);
    ci.sim_time_s = 16.0;
    const CrewCallout c_spam = cc.evaluate(ci);
    check("Cooldown suppresses immediate duplicate rain callout", c_spam.kind == CalloutKind::None);

    // 3. Fuel critical
    StintStrategyAdvice stint{};
    stint.laps_remaining_on_fuel = 1.1;
    stint.pit_now_urgent = true;
    ci.stint = &stint;
    ci.sim_time_s = 20.0;
    const CrewCallout c_fuel = cc.evaluate(ci);
    check("Race engineer fires FuelCritical with 1.1 laps remaining", c_fuel.kind == CalloutKind::FuelCritical);

    // 4. Verify all 19 world city districts & UE5 DataTables exist and parse cleanly
    std::ifstream f(data_path("world/city_districts.json"));
    check("city_districts.json exists", f.good());
    const auto j = nlohmann::json::parse(f);
    check("city_districts.json defines all 19 world cities", j["cities"].is_array() && j["cities"].size() == 19);
    check("UE5 DataTable campaign_chapters_dt.csv exists",
          std::filesystem::exists(data_path("ue5/campaign_chapters_dt.csv")));
    check("UE5 DataTable rival_bosses_dt.csv exists",
          std::filesystem::exists(data_path("ue5/rival_bosses_dt.csv")));
    check("UE5 DataTable upgrades_shop_dt.csv exists",
          std::filesystem::exists(data_path("ue5/upgrades_shop_dt.csv")));
}

}  // namespace
