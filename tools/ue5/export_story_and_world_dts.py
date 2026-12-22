#!/usr/bin/env python3
"""
Apache-2.0 — OpenGrid Story Mode, Upgrade Catalog, Livery Presets, Spotter Scripts & 19-City World Exporter.

Generates canonical, 100% UE 5.8-transferable JSON content + UE 5.8 DataTable CSVs:
  - data/story/campaign_main.json         (5 Acts, 25 Chapters, 12 Rival Bosses, 5 Sponsors)
  - data/upgrades/parts_shop.json         (Full physics-backed aftermarket tuning catalog)
  - data/upgrades/livery_presets.json     (30 curated Substrate paint/livery/wheel presets)
  - data/dialogue/spotter_and_crew.json   (Multi-variant physics-triggered radio script bank)
  - data/world/city_districts.json        (All 19 world cities: districts, rush/3AM traffic, speed traps, drift zones)
  - data/ue5/{campaign_chapters_dt,rival_bosses_dt,dialogue_lines_dt,upgrades_shop_dt,livery_presets_dt,city_districts_dt}.csv

Usage:
  python3 tools/ue5/export_story_and_world_dts.py
"""

from __future__ import annotations

import csv
import json
from pathlib import Path
from typing import Dict, List

REPO_ROOT = Path(__file__).resolve().parents[2]
UE5_DIR = REPO_ROOT / "data" / "ue5"


def write_json(rel: str, obj: Dict) -> Path:
    p = REPO_ROOT / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(obj, indent=2), encoding="utf-8")
    return p


def write_csv(name: str, fieldnames: List[str], rows: List[Dict]) -> Path:
    UE5_DIR.mkdir(parents=True, exist_ok=True)
    p = UE5_DIR / name
    with p.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=fieldnames)
        w.writeheader()
        w.writerows(rows)
    return p


def build_campaign() -> Dict:
    bosses = [
        {"id": "boss_kuro", "name": "Kuro Takahashi", "crew": "Wangan Ghosts", "act": 1, "car_id": "kaze_kurogane", "livery_id": "midnight_purple_pearl", "skill": 0.90, "aggression": 0.65,
         "intro_line": "Everyone talks fast at Daikoku. Let's see if your chassis survives the C1 rain.", "mid_race_line": "Not bad — you're actually carrying speed through the overpass!", "defeat_line": "Respect. Take the keys and tell Tokyo who owns the inner loop.",
         "unlock_reward_car": "kaze_kurogane_re", "reward_credits": 18000, "reward_rep": 600},
        {"id": "boss_vex", "name": "Vex Morales", "crew": "Midtown Syndicate", "act": 1, "car_id": "hayate", "livery_id": "nyc_satin_bronze", "skill": 0.92, "aggression": 0.80,
         "intro_line": "Manhattan eats traction control for breakfast. Keep up or stay on the curb.", "mid_race_line": "Watch the wet grate at 5th Ave — it bites!", "defeat_line": "Alright rookie, you earned a seat at the Midtown table.",
         "unlock_reward_car": "hayate", "reward_credits": 22000, "reward_rep": 700},
        {"id": "boss_sora", "name": "Sora Lindqvist", "crew": "Bay Crest Runners", "act": 2, "car_id": "kaze_ryujin", "livery_id": "bay_teal_flake", "skill": 0.93, "aggression": 0.72,
         "intro_line": "San Francisco hills unload your front axle at the crest. Brake late and you're airborne.", "mid_race_line": "Hold that slip angle over the crest!", "defeat_line": "Cleanest line I've seen up Nob Hill all year.",
         "unlock_reward_car": "kaze_ryujin", "reward_credits": 28000, "reward_rep": 850},
        {"id": "boss_nikos", "name": "Nikos Stavros", "crew": "Aegean Touge", "act": 2, "car_id": "valenza_integrale", "livery_id": "aegean_rally_white", "skill": 0.94, "aggression": 0.78,
         "intro_line": "No runoff on the Crete ridge — just limestone, camber, and nerve.", "mid_race_line": "My AWD eats the hairpin exits — show me your throttle control!", "defeat_line": "You drove the mountain like you grew up here. The Integrale is yours.",
         "unlock_reward_car": "valenza_integrale", "reward_credits": 32000, "reward_rep": 950},
        {"id": "boss_ren", "name": "Renji Sato", "crew": "Hakone Midnight", "act": 2, "car_id": "kaze_senkou_tr", "livery_id": "hakone_crimson_carbon", "skill": 0.95, "aggression": 0.74,
         "intro_line": "Downhill Hakone at 1:30 AM — if your brake fluid boils, you're done.", "mid_race_line": "Trail-brake deeper! You're leaving two tenths in the switchbacks!", "defeat_line": "Zero fade, zero fear. You belong on the pro grid.",
         "unlock_reward_car": "kaze_senkou_tr", "reward_credits": 36000, "reward_rep": 1100},
        {"id": "boss_dante", "name": "Dante Moretti", "crew": "Scuderia Strada", "act": 3, "car_id": "valenza_fiamma", "livery_id": "modena_rosso_corsa", "skill": 0.95, "aggression": 0.82,
         "intro_line": "Street racing was warm-up. Monza tests your aero balance at 310 km/h.", "mid_race_line": "Feel that dirty air in Parabolica? Stay off my diffuser!", "defeat_line": "Bravo — your slipstream timing was surgical.",
         "unlock_reward_car": "valenza_fiamma", "reward_credits": 45000, "reward_rep": 1300},
        {"id": "boss_claire", "name": "Claire Beaumont", "crew": "Bastille Apex", "act": 3, "car_id": "harrier_gt", "livery_id": "french_racing_cobalt", "skill": 0.95, "aggression": 0.68,
         "intro_line": "Paris cobbles in the rain separate drivers from passengers.", "mid_race_line": "Use the un-rubbered outside line where the water pools!", "defeat_line": "Masterclass in wet grip. See you in the GT3 qualifiers.",
         "unlock_reward_car": "harrier_gt", "reward_credits": 48000, "reward_rep": 1400},
        {"id": "boss_jacko", "name": "Jack 'Jacko' Mercer", "crew": "Southern Cross Racing", "act": 3, "car_id": "falcorn_hellhound", "livery_id": "bathurst_matte_amber", "skill": 0.96, "aggression": 0.86,
         "intro_line": "Mount Panorama climbs 174 meters and drops straight between concrete walls. Don't blink.", "mid_race_line": "Across the top of the mountain — commit or lift!", "defeat_line": "Mate, you conquered the Dipper flat out. Respect!",
         "unlock_reward_car": "falcorn_hellhound", "reward_credits": 55000, "reward_rep": 1600},
        {"id": "boss_freya", "name": "Freya Lindholm", "crew": "Nordic Works", "act": 4, "car_id": "strix_gt7", "livery_id": "nordic_glacier_silver", "skill": 0.97, "aggression": 0.72,
         "intro_line": "Silverstone Maggotts and Becketts is pure downforce physics. Trust the aero.", "mid_race_line": "Your tyre temps are climbing — manage the front-left!", "defeat_line": "Immaculate pace and tyre management. You're ready for Spa.",
         "unlock_reward_car": "strix_gt7", "reward_credits": 65000, "reward_rep": 1850},
        {"id": "boss_mateo", "name": "Mateo Alvarez", "crew": "Solis Motorsport", "act": 4, "car_id": "valenza_sp3", "livery_id": "barcelona_gold_carbon", "skill": 0.97, "aggression": 0.78,
         "intro_line": "Monterey Corkscrew drops three stories blind. Hit the kerb wrong and you're in the gravel.", "mid_race_line": "Clean rotation through the drop — let's push!", "defeat_line": "Unbelievable braking precision. The finale awaits.",
         "unlock_reward_car": "valenza_sp3", "reward_credits": 72000, "reward_rep": 2000},
        {"id": "boss_kenji", "name": "Kenji Kuroda", "crew": "Suzuka Factory Team", "act": 5, "car_id": "basilisk_v12", "livery_id": "suzuka_championship_white", "skill": 0.98, "aggression": 0.75,
         "intro_line": "Suzuka's Esses and 130R reward rhythm above everything. No mistakes.", "mid_race_line": "One mistake at Spoon and I'm past you!", "defeat_line": "Flawless rhythm. Only Elena stands between you and the world title.",
         "unlock_reward_car": "basilisk_v12", "reward_credits": 90000, "reward_rep": 2500},
        {"id": "boss_elena", "name": "Elena Vance", "crew": "Apex Global GT3", "act": 5, "car_id": "tornado_gt3", "livery_id": "opengrid_works_carbon", "skill": 0.99, "aggression": 0.80,
         "intro_line": "Spa-Francorchamps. Eau Rouge in changing weather. Show the world what an open-grid driver can do.", "mid_race_line": "Rain's hitting Pouhon — pit strategy decides this championship!", "defeat_line": "You earned the crown on pure physics and skill. Welcome to the top of OpenGrid.",
         "unlock_reward_car": "tornado_gt3", "reward_credits": 150000, "reward_rep": 4000},
    ]

    chapters = [
        # ACT 1: Neon Underground (Tokyo & NYC)
        {"id": "ch01_shuto_spark", "act": 1, "order": 1, "title": "Midnight Shuto Spark", "city_or_track": "Tokyo", "track3d_id": "city_tokyo", "discipline": "StreetSprint", "laps": 2, "weather": "NightWet", "time_of_day": "23:15", "required_chapter_id": "", "min_rep": 0, "boss_id": "", "pink_slip": False, "reward_credits": 6500, "reward_rep": 250, "briefing": "Prove yourself on the wet Tokyo loop in your starter car.", "debrief_win": "Word spreads fast at Daikoku — Kuro is watching."},
        {"id": "ch02_wangan_run", "act": 1, "order": 2, "title": "Wangan Express 280", "city_or_track": "Tokyo", "track3d_id": "city_tokyo", "discipline": "MidnightHighway", "laps": 2, "weather": "NightRain", "time_of_day": "00:30", "required_chapter_id": "ch01_shuto_spark", "min_rep": 150, "boss_id": "", "pink_slip": False, "reward_credits": 8000, "reward_rep": 300, "briefing": "High-speed midnight express run in light rain — watch standing puddles.", "debrief_win": "Clean highway run. You unlocked Kuro's challenge."},
        {"id": "ch03_boss_kuro", "act": 1, "order": 3, "title": "Boss Duel: Kuro's C1 Crown", "city_or_track": "Tokyo", "track3d_id": "city_tokyo", "discipline": "PinkSlipBoss", "laps": 3, "weather": "NightWet", "time_of_day": "01:15", "required_chapter_id": "ch02_wangan_run", "min_rep": 400, "boss_id": "boss_kuro", "pink_slip": True, "reward_credits": 12000, "reward_rep": 450, "briefing": "1v1 pink-slip duel against Kuro Takahashi for the Kaze Kurogane RE.", "debrief_win": "Kuro handed over the keys. Next stop: New York Midtown."},
        {"id": "ch04_nyc_heat", "act": 1, "order": 4, "title": "Midtown Heat Breakout", "city_or_track": "New York", "track3d_id": "city_nyc", "discipline": "PoliceEscape", "laps": 2, "weather": "NightWet", "time_of_day": "22:45", "required_chapter_id": "ch03_boss_kuro", "min_rep": 900, "boss_id": "", "pink_slip": False, "reward_credits": 11000, "reward_rep": 400, "briefing": "Outrun Heat Level 3 interceptors across Manhattan's wet avenues.", "debrief_win": "Escaped clean. Vex Morales wants a word on 5th Ave."},
        {"id": "ch05_boss_vex", "act": 1, "order": 5, "title": "Act 1 Finale: Midtown Syndicate", "city_or_track": "New York", "track3d_id": "city_nyc", "discipline": "PinkSlipBoss", "laps": 3, "weather": "NightNeon", "time_of_day": "23:45", "required_chapter_id": "ch04_nyc_heat", "min_rep": 1200, "boss_id": "boss_vex", "pink_slip": True, "reward_credits": 15000, "reward_rep": 550, "briefing": "Defeat Vex Morales across Midtown to unlock Act 2: Hills & Touge.", "debrief_win": "Act 1 complete! International underground invites unlocked."},

        # ACT 2: Hills, Drift & Mountain Touge (San Francisco, Crete, Hakone)
        {"id": "ch06_sf_crests", "act": 2, "order": 1, "title": "Bay Crest Gravity Drop", "city_or_track": "San Francisco", "track3d_id": "city_sanfrancisco", "discipline": "StreetSprint", "laps": 2, "weather": "GoldenHour", "time_of_day": "18:15", "required_chapter_id": "ch05_boss_vex", "min_rep": 1800, "boss_id": "", "pink_slip": False, "reward_credits": 14000, "reward_rep": 450, "briefing": "Master 3D hill crests and front-axle unloading through San Francisco.", "debrief_win": "Your suspension survived Nob Hill. Sora calls you out."},
        {"id": "ch07_boss_sora", "act": 2, "order": 2, "title": "Boss Duel: Bay Drift Queen", "city_or_track": "San Francisco", "track3d_id": "city_sanfrancisco", "discipline": "DriftDuel", "laps": 3, "weather": "Sunset", "time_of_day": "19:00", "required_chapter_id": "ch06_sf_crests", "min_rep": 2200, "boss_id": "boss_sora", "pink_slip": False, "reward_credits": 18000, "reward_rep": 600, "briefing": "Out-pace Sora Lindqvist across San Francisco's steep sweepers.", "debrief_win": "Sora bows out. Aegean mountain pass invite received."},
        {"id": "ch08_crete_ridge", "act": 2, "order": 3, "title": "Crete Limestone Switchbacks", "city_or_track": "Crete", "track3d_id": "city_crete", "discipline": "MountainTouge", "laps": 2, "weather": "Clear", "time_of_day": "16:30", "required_chapter_id": "ch07_boss_sora", "min_rep": 2800, "boss_id": "", "pink_slip": False, "reward_credits": 16000, "reward_rep": 500, "briefing": "Tight Mediterranean elevation switchbacks — manage brake temperatures.", "debrief_win": "Clean mountain pace. Nikos waits at the summit."},
        {"id": "ch09_boss_nikos", "act": 2, "order": 4, "title": "Boss Duel: Aegean Rally King", "city_or_track": "Crete", "track3d_id": "city_crete", "discipline": "PinkSlipBoss", "laps": 3, "weather": "GoldenHour", "time_of_day": "17:45", "required_chapter_id": "ch08_crete_ridge", "min_rep": 3300, "boss_id": "boss_nikos", "pink_slip": True, "reward_credits": 20000, "reward_rep": 650, "briefing": "Beat Nikos Stavros on Crete's ridge to claim his AWD Integrale.", "debrief_win": "AWD legend secured. One final mountain test: Hakone at midnight."},
        {"id": "ch10_boss_ren", "act": 2, "order": 5, "title": "Act 2 Finale: Hakone Midnight Pass", "city_or_track": "Hakone Touge", "track3d_id": "hakone_touge", "discipline": "MountainTouge", "laps": 2, "weather": "NightMist", "time_of_day": "01:30", "required_chapter_id": "ch09_boss_nikos", "min_rep": 4200, "boss_id": "boss_ren", "pink_slip": False, "reward_credits": 25000, "reward_rep": 800, "briefing": "145 m elevation mountain battle against Renji Sato.", "debrief_win": "Act 2 complete! Pro Motorsport Track License granted."},

        # ACT 3: European Grand Tour & Bathurst (Monza, Paris, Lisbon, Bathurst)
        {"id": "ch11_lisbon_slopes", "act": 3, "order": 1, "title": "Lisbon Tramline Charge", "city_or_track": "Lisbon", "track3d_id": "city_lisbon", "discipline": "StreetSprint", "laps": 2, "weather": "GoldenHour", "time_of_day": "18:45", "required_chapter_id": "ch10_boss_ren", "min_rep": 5000, "boss_id": "", "pink_slip": False, "reward_credits": 22000, "reward_rep": 650, "briefing": "Steep European hills and coarse asphalt — dial in soft damper compliance.", "debrief_win": "Lisbon cleared. Monza Temple of Speed awaits."},
        {"id": "ch12_boss_dante", "act": 3, "order": 2, "title": "Boss Duel: Temple of Slipstream", "city_or_track": "Monza", "track3d_id": "monza", "discipline": "CircuitQualifier", "laps": 4, "weather": "Clear", "time_of_day": "16:00", "required_chapter_id": "ch11_lisbon_slopes", "min_rep": 5600, "boss_id": "boss_dante", "pink_slip": False, "reward_credits": 28000, "reward_rep": 800, "briefing": "High-speed Monza aero draft battle against Dante Moretti.", "debrief_win": "Monza mastered. Paris rain showdown unlocked."},
        {"id": "ch13_boss_claire", "act": 3, "order": 3, "title": "Boss Duel: Rain Over Bastille", "city_or_track": "Paris", "track3d_id": "city_paris", "discipline": "StreetSprint", "laps": 3, "weather": "LightRain", "time_of_day": "22:00", "required_chapter_id": "ch12_boss_dante", "min_rep": 6800, "boss_id": "boss_claire", "pink_slip": False, "reward_credits": 30000, "reward_rep": 850, "briefing": "Wet-line inversion mastery against Claire Beaumont in Paris.", "debrief_win": "Wet street mastery proved. Pack for Australia."},
        {"id": "ch14_brands_plunge", "act": 3, "order": 4, "title": "Paddock Hill Qualifier", "city_or_track": "Brands Hatch", "track3d_id": "brands_hatch", "discipline": "CircuitQualifier", "laps": 4, "weather": "Cloudy", "time_of_day": "14:00", "required_chapter_id": "ch13_boss_claire", "min_rep": 8000, "boss_id": "", "pink_slip": False, "reward_credits": 28000, "reward_rep": 750, "briefing": "Nail Brands Hatch's blind Paddock Hill plunge and Druids climb.", "debrief_win": "Pro GT pace confirmed. Mount Panorama finale next."},
        {"id": "ch15_boss_jacko", "act": 3, "order": 5, "title": "Act 3 Finale: King of the Mountain", "city_or_track": "Mount Panorama", "track3d_id": "mount_panorama", "discipline": "EnduranceRace", "laps": 4, "weather": "Clear", "time_of_day": "11:00", "required_chapter_id": "ch14_brands_plunge", "min_rep": 8800, "boss_id": "boss_jacko", "pink_slip": False, "reward_credits": 40000, "reward_rep": 1100, "briefing": "174 m vertical climb & Skyline descent against Jacko Mercer.", "debrief_win": "Act 3 complete! Factory GT3 Championship contract offered."},

        # ACT 4: GT3 Factory Championship (London, Silverstone, Miami, Laguna Corkscrew, Seoul)
        {"id": "ch16_london_rain", "act": 4, "order": 1, "title": "Thames Midnight Drizzle", "city_or_track": "London", "track3d_id": "city_london", "discipline": "StreetSprint", "laps": 3, "weather": "LightRain", "time_of_day": "21:30", "required_chapter_id": "ch15_boss_jacko", "min_rep": 10000, "boss_id": "", "pink_slip": False, "reward_credits": 32000, "reward_rep": 900, "briefing": "Showroom night showcase across wet central London.", "debrief_win": "Clean win. Silverstone GP grid slot secured."},
        {"id": "ch17_boss_freya", "act": 4, "order": 2, "title": "Boss Duel: Maggotts & Becketts", "city_or_track": "Silverstone", "track3d_id": "silverstone", "discipline": "CircuitQualifier", "laps": 5, "weather": "LightRain", "time_of_day": "13:30", "required_chapter_id": "ch16_london_rain", "min_rep": 11000, "boss_id": "boss_freya", "pink_slip": False, "reward_credits": 42000, "reward_rep": 1150, "briefing": "High-speed aero & tyre wear duel against Freya Lindholm.", "debrief_win": "Freya defeated. Miami & Monterey beckon."},
        {"id": "ch18_miami_neon", "act": 4, "order": 3, "title": "Biscayne Midnight Sprint", "city_or_track": "Miami", "track3d_id": "city_miami", "discipline": "MidnightHighway", "laps": 3, "weather": "NightNeon", "time_of_day": "23:00", "required_chapter_id": "ch17_boss_freya", "min_rep": 12500, "boss_id": "", "pink_slip": False, "reward_credits": 36000, "reward_rep": 950, "briefing": "High-speed night exhibition on porous Miami asphalt.", "debrief_win": "Miami cleared. Head west to Monterey."},
        {"id": "ch19_boss_mateo", "act": 4, "order": 4, "title": "Boss Duel: Corkscrew Drop", "city_or_track": "Monterey Corkscrew", "track3d_id": "laguna_corkscrew", "discipline": "CircuitQualifier", "laps": 5, "weather": "GoldenHour", "time_of_day": "17:45", "required_chapter_id": "ch18_miami_neon", "min_rep": 13500, "boss_id": "boss_mateo", "pink_slip": False, "reward_credits": 48000, "reward_rep": 1300, "briefing": "Take on Mateo Alvarez down the blind 19 m Corkscrew drop.", "debrief_win": "Mateo beaten. Singapore night heat test next."},
        {"id": "ch20_singapore_night", "act": 4, "order": 5, "title": "Act 4 Finale: Marina Bay Heat", "city_or_track": "Singapore", "track3d_id": "city_singapore", "discipline": "EnduranceRace", "laps": 4, "weather": "NightRain", "time_of_day": "22:30", "required_chapter_id": "ch19_boss_mateo", "min_rep": 15000, "boss_id": "", "pink_slip": False, "reward_credits": 55000, "reward_rep": 1400, "briefing": "Humid tropical night endurance test — brake and tyre thermals maxed.", "debrief_win": "Act 4 complete! Qualified for the OpenGrid World Finale."},

        # ACT 5: World Championship Finale (Seoul, Berlin, Suzuka, Spa)
        {"id": "ch21_seoul_express", "act": 5, "order": 1, "title": "Gangnam Night Blitz", "city_or_track": "Seoul", "track3d_id": "city_seoul", "discipline": "MidnightHighway", "laps": 3, "weather": "NightNeon", "time_of_day": "23:15", "required_chapter_id": "ch20_singapore_night", "min_rep": 16500, "boss_id": "", "pink_slip": False, "reward_credits": 50000, "reward_rep": 1200, "briefing": "Exhibition night run before the World Finals.", "debrief_win": "Seoul conquered. Berlin shootout next."},
        {"id": "ch22_berlin_sprint", "act": 5, "order": 2, "title": "Autobahn City Circuit", "city_or_track": "Berlin", "track3d_id": "city_berlin", "discipline": "StreetSprint", "laps": 3, "weather": "Overcast", "time_of_day": "20:00", "required_chapter_id": "ch21_seoul_express", "min_rep": 17500, "boss_id": "", "pink_slip": False, "reward_credits": 52000, "reward_rep": 1300, "briefing": "Flat-out German urban sprint against championship contenders.", "debrief_win": "Podium locked. Fly to Suzuka."},
        {"id": "ch23_boss_kenji", "act": 5, "order": 3, "title": "World Semi-Final: Suzuka Rhythm", "city_or_track": "Suzuka", "track3d_id": "suzuka", "discipline": "EnduranceRace", "laps": 6, "weather": "GoldenHour", "time_of_day": "17:15", "required_chapter_id": "ch22_berlin_sprint", "min_rep": 19000, "boss_id": "boss_kenji", "pink_slip": False, "reward_credits": 75000, "reward_rep": 1800, "briefing": "6-lap tyre-strategy showdown with Kenji Kuroda at Suzuka.", "debrief_win": "Suzuka won! Only Spa-Francorchamps remains."},
        {"id": "ch24_spa_quali", "act": 5, "order": 4, "title": "Spa 3D Pole Shootout", "city_or_track": "Spa-Francorchamps", "track3d_id": "spa", "discipline": "CircuitQualifier", "laps": 3, "weather": "Overcast", "time_of_day": "15:00", "required_chapter_id": "ch23_boss_kenji", "min_rep": 21000, "boss_id": "", "pink_slip": False, "reward_credits": 65000, "reward_rep": 1500, "briefing": "Set a qualifying benchmark up Eau Rouge and Raidillon.", "debrief_win": "Front row locked for the Grand Finale."},
        {"id": "ch25_boss_elena", "act": 5, "order": 5, "title": "World Championship Finale: Crown of Spa", "city_or_track": "Spa-Francorchamps", "track3d_id": "spa", "discipline": "EnduranceRace", "laps": 8, "weather": "DynamicRain", "time_of_day": "16:30", "required_chapter_id": "ch24_spa_quali", "min_rep": 22500, "boss_id": "boss_elena", "pink_slip": False, "reward_credits": 120000, "reward_rep": 3500, "briefing": "8-lap dynamic-weather GT3 finale with mandatory pit strategy against Elena Vance.", "debrief_win": "WORLD CHAMPION! You beat OpenGrid from midnight streets to Spa glory."},
    ]

    sponsors = [
        {"id": "sp_kuro_tuning", "name": "Kuro Streetworks", "bonus_per_clean_win_cr": 2000, "max_incidents_allowed": 4, "min_act": 1},
        {"id": "sp_apex_brakes", "name": "Apex Carbon-Ceramic", "bonus_per_clean_win_cr": 3500, "max_incidents_allowed": 2, "min_act": 2},
        {"id": "sp_aero_lab", "name": "OpenGrid WindTunnel Labs", "bonus_per_clean_win_cr": 5500, "max_incidents_allowed": 1, "min_act": 3},
        {"id": "sp_gt3_works", "name": "Valenza Factory Motorsport", "bonus_per_clean_win_cr": 9000, "max_incidents_allowed": 0, "min_act": 4},
        {"id": "sp_global_pro", "name": "OpenGrid Pro Esports", "bonus_per_clean_win_cr": 15000, "max_incidents_allowed": 0, "min_act": 5},
    ]

    return {"schema": "campaign/1", "title": "OpenGrid: Midnight to Monza", "bosses": bosses, "chapters": chapters, "sponsors": sponsors}


def build_upgrades_and_liveries():
    parts = [
        {"id": "ecu_1", "category": "ECU", "name": "Stage 1 Street Flash", "stage": 1, "price_cr": 2800, "delta_summary": "+7% torque, +250 RPM redline"},
        {"id": "ecu_2", "category": "ECU", "name": "Stage 2 Dyno Remap", "stage": 2, "price_cr": 7200, "delta_summary": "+15% torque, +500 RPM redline"},
        {"id": "ecu_3", "category": "ECU", "name": "Stage 3 Standalone Motorsport ECU", "stage": 3, "price_cr": 15500, "delta_summary": "+24% torque, +800 RPM redline"},
        {"id": "fi_turbo1", "category": "Induction", "name": "Street Single Turbo Kit", "stage": 1, "price_cr": 8500, "delta_summary": "+18% torque + BOV flutter"},
        {"id": "fi_turbo2", "category": "Induction", "name": "Sport Twin-Scroll Turbo", "stage": 2, "price_cr": 16500, "delta_summary": "+32% torque, crisp spool"},
        {"id": "fi_turbo3", "category": "Induction", "name": "Race Ball-Bearing Twin-Turbo", "stage": 3, "price_cr": 29000, "delta_summary": "+48% top-end torque"},
        {"id": "fi_sc", "category": "Induction", "name": "Helical Twin-Screw Supercharger", "stage": 4, "price_cr": 19500, "delta_summary": "+28% instant low-end torque + whine"},
        {"id": "wt_1", "category": "Weight", "name": "Street Strip & Forged Wheels", "stage": 1, "price_cr": 3200, "delta_summary": "-4.0% mass & inertia"},
        {"id": "wt_2", "category": "Weight", "name": "Carbon Hood, Roof & Buckets", "stage": 2, "price_cr": 8400, "delta_summary": "-8.5% mass, -16 mm CG"},
        {"id": "wt_3", "category": "Weight", "name": "Full Carbon Tub & Polycarbonate", "stage": 3, "price_cr": 18000, "delta_summary": "-13.0% mass, -24 mm CG"},
        {"id": "susp_1", "category": "Suspension", "name": "Sport Lowering Springs & ARBs", "stage": 1, "price_cr": 2600, "delta_summary": "+12% springs, -6 mm ride height"},
        {"id": "susp_2", "category": "Suspension", "name": "2-Way Track Coilovers", "stage": 2, "price_cr": 6800, "delta_summary": "+28% springs, +32% ARBs"},
        {"id": "susp_3", "category": "Suspension", "name": "FIA 4-Way Race Dampers + Heave", "stage": 3, "price_cr": 14000, "delta_summary": "+48% springs, -18 mm aero platform"},
        {"id": "aero_1", "category": "Aero", "name": "Carbon Front Lip & Ducktail", "stage": 1, "price_cr": 2400, "delta_summary": "+0.35 Cl*A / +0.04 Cd*A"},
        {"id": "aero_2", "category": "Aero", "name": "Track Splitter & Diffuser", "stage": 2, "price_cr": 6200, "delta_summary": "+0.95 Cl*A / +0.12 Cd*A"},
        {"id": "aero_3", "category": "Aero", "name": "GT3 Swan-Neck Wing & Floor", "stage": 3, "price_cr": 14500, "delta_summary": "+1.75 Cl*A / +0.24 Cd*A"},
        {"id": "brk_1", "category": "Brakes", "name": "Slotted High-Carbon Iron Kit", "stage": 1, "price_cr": 2800, "delta_summary": "+12% brake torque"},
        {"id": "brk_2", "category": "Brakes", "name": "6-Piston Carbon-Ceramic Kit", "stage": 2, "price_cr": 11500, "delta_summary": "+24% torque, zero fade to 900 C"},
        {"id": "brk_3", "category": "Brakes", "name": "Endurance Carbon-Carbon Discs", "stage": 3, "price_cr": 22000, "delta_summary": "+36% torque, peak bite > 450 C"},
        {"id": "trn_dog", "category": "Transmission", "name": "6-Speed Sequential Dog-Box", "stage": 1, "price_cr": 12500, "delta_summary": "55 ms flat-shift cut + gear whine"},
        {"id": "trn_dct", "category": "Transmission", "name": "7-Speed Motorsport DCT", "stage": 2, "price_cr": 16000, "delta_summary": "18 ms seamless dual-clutch shifts"},
        {"id": "tyr_1", "category": "Tyres", "name": "Max-Performance Street Compound", "stage": 1, "price_cr": 1800, "delta_summary": "mu ~1.28, strong wet evacuation"},
        {"id": "tyr_2", "category": "Tyres", "name": "Track-Day Semi-Slicks (TW200)", "stage": 2, "price_cr": 4800, "delta_summary": "mu ~1.50, 88 C thermal window"},
        {"id": "tyr_3", "category": "Tyres", "name": "FIA GT3 Racing Slicks", "stage": 3, "price_cr": 9600, "delta_summary": "mu ~1.85, sharp peak slip response"},
    ]

    liveries = [
        {"id": "midnight_purple_pearl", "name": "Midnight Purple III", "finish": "Chameleon", "primary_hex": "#2a1242", "secondary_hex": "#0c2b3a", "metallic": 0.92, "roughness": 0.12, "clearcoat": 1.0},
        {"id": "nyc_satin_bronze", "name": "Midtown Satin Bronze", "finish": "Satin", "primary_hex": "#6b4f35", "secondary_hex": "#18181b", "metallic": 0.85, "roughness": 0.34, "clearcoat": 0.35},
        {"id": "bay_teal_flake", "name": "Bay Crest Teal Flake", "finish": "Metallic", "primary_hex": "#0e5a6a", "secondary_hex": "#f8fafc", "metallic": 0.88, "roughness": 0.16, "clearcoat": 0.95},
        {"id": "aegean_rally_white", "name": "Aegean Rally Heritage", "finish": "GlossLivery", "primary_hex": "#f1f5f9", "secondary_hex": "#1d4ed8", "metallic": 0.10, "roughness": 0.14, "clearcoat": 1.0},
        {"id": "hakone_crimson_carbon", "name": "Hakone Exposed Carbon Red", "finish": "CarbonTint", "primary_hex": "#881337", "secondary_hex": "#111827", "metallic": 0.55, "roughness": 0.18, "clearcoat": 1.0},
        {"id": "modena_rosso_corsa", "name": "Modena Rosso Corsa", "finish": "Gloss", "primary_hex": "#c8102e", "secondary_hex": "#facc15", "metallic": 0.18, "roughness": 0.10, "clearcoat": 1.0},
        {"id": "french_racing_cobalt", "name": "Bastille Cobalt Blue", "finish": "Metallic", "primary_hex": "#1e3a8a", "secondary_hex": "#e2e8f0", "metallic": 0.82, "roughness": 0.15, "clearcoat": 1.0},
        {"id": "bathurst_matte_amber", "name": "Outback Matte Amber", "finish": "Matte", "primary_hex": "#d97706", "secondary_hex": "#0f172a", "metallic": 0.25, "roughness": 0.52, "clearcoat": 0.15},
        {"id": "nordic_glacier_silver", "name": "Nordic Liquid Silver", "finish": "LiquidMetal", "primary_hex": "#cbd5e1", "secondary_hex": "#0284c7", "metallic": 0.96, "roughness": 0.12, "clearcoat": 1.0},
        {"id": "barcelona_gold_carbon", "name": "Solis Gold Carbon", "finish": "CarbonTint", "primary_hex": "#b45309", "secondary_hex": "#09090b", "metallic": 0.80, "roughness": 0.18, "clearcoat": 1.0},
        {"id": "suzuka_championship_white", "name": "Championship Ivory", "finish": "Gloss", "primary_hex": "#f5f5f0", "secondary_hex": "#dc2626", "metallic": 0.08, "roughness": 0.11, "clearcoat": 1.0},
        {"id": "opengrid_works_carbon", "name": "OpenGrid Factory GT3", "finish": "ExposedCarbon", "primary_hex": "#111827", "secondary_hex": "#38bdf8", "metallic": 0.60, "roughness": 0.20, "clearcoat": 1.0},
        {"id": "british_racing_emerald", "name": "Heritage Emerald Green", "finish": "Metallic", "primary_hex": "#064e3b", "secondary_hex": "#fbbf24", "metallic": 0.80, "roughness": 0.14, "clearcoat": 1.0},
        {"id": "shuto_gunmetal", "name": "Shuto Gunmetal Grey", "finish": "Metallic", "primary_hex": "#334155", "secondary_hex": "#ef4444", "metallic": 0.90, "roughness": 0.18, "clearcoat": 0.90},
        {"id": "miami_violet_cyan", "name": "Biscayne Iridescent", "finish": "Chameleon", "primary_hex": "#5b21b6", "secondary_hex": "#06b6d4", "metallic": 0.94, "roughness": 0.12, "clearcoat": 1.0},
        {"id": "stealth_obsidian_matte", "name": "Stealth Obsidian", "finish": "Matte", "primary_hex": "#0b0d12", "secondary_hex": "#38bdf8", "metallic": 0.20, "roughness": 0.58, "clearcoat": 0.10},
        {"id": "alpine_ice_pearl", "name": "Alpine Ice Pearl", "finish": "Pearlescent", "primary_hex": "#e0f2fe", "secondary_hex": "#0f172a", "metallic": 0.65, "roughness": 0.13, "clearcoat": 1.0},
        {"id": "signal_acid_lime", "name": "GT3 Signal Acid Lime", "finish": "Gloss", "primary_hex": "#84cc16", "secondary_hex": "#111827", "metallic": 0.15, "roughness": 0.10, "clearcoat": 1.0},
        {"id": "papaya_track_orange", "name": "Papaya Endurance", "finish": "Metallic", "primary_hex": "#ea580c", "secondary_hex": "#1e293b", "metallic": 0.72, "roughness": 0.14, "clearcoat": 1.0},
        {"id": "marina_indigo_pearl", "name": "Marina Bay Indigo", "finish": "Pearlescent", "primary_hex": "#1e1b4b", "secondary_hex": "#f43f5e", "metallic": 0.86, "roughness": 0.13, "clearcoat": 1.0},
    ]
    return {"schema": "parts_shop/1", "parts": parts}, {"schema": "livery_presets/1", "presets": liveries}


def build_spotter_and_districts():
    dialogue = {
        "schema": "spotter_and_crew/1",
        "lines": [
            {"key": "car_left", "role": "Spotter", "priority": 9, "variants": ["Car left — hold your line.", "On your left, stay right.", "Still left, keep it steady."]},
            {"key": "car_right", "role": "Spotter", "priority": 9, "variants": ["Car right — give them space.", "Inside right, hold the outside.", "Still right, don't squeeze."]},
            {"key": "three_wide", "role": "Spotter", "priority": 10, "variants": ["Three wide! Hold the center!", "Cars both sides — keep the wheel straight!"]},
            {"key": "clear_all_around", "role": "Spotter", "priority": 8, "variants": ["Clear all around, push now.", "Clear left and right — back on the racing line."]},
            {"key": "tyre_overheat", "role": "RaceEngineer", "priority": 5, "variants": ["Surface temps spiking over 118 C — stop scrubbing on entry.", "Fronts are getting greasy, smooth out your turn-in."]},
            {"key": "tyre_cold_graining", "role": "RaceEngineer", "priority": 5, "variants": ["Cold graining on the front axle — build carcass temp smoothly.", "Tyres aren't up to pressure yet, lean on them gradually."]},
            {"key": "brake_fluid_boil", "role": "RaceEngineer", "priority": 8, "variants": ["Brake fluid boiling — pump the pedal and lift early!", "Pedal going long — cool the calipers down the straight!"]},
            {"key": "rain_box_inters", "role": "RaceEngineer", "priority": 6, "variants": ["Track is getting slick — box for Intermediates when ready.", "Standing film building — switch to the un-rubbered wet line."]},
            {"key": "rain_box_wets", "role": "RaceEngineer", "priority": 7, "variants": ["Heavy standing water — box this lap for Full Wets!", "Aquaplaning risk high — watch puddles on the inside kerbs!"]},
            {"key": "fuel_critical", "role": "RaceEngineer", "priority": 8, "variants": ["Fuel critical — less than a lap left, box this lap!", "Lift and coast — we're running on fumes!"]},
            {"key": "pit_window_open", "role": "RaceEngineer", "priority": 6, "variants": ["Pit window is open — confirm compound and fuel on MFD.", "Box this lap if you want to undercut traffic."]},
            {"key": "yellow_flag_sector", "role": "RaceControl", "priority": 8, "variants": ["Yellow flag ahead — no overtaking, watch for stopped cars.", "Local yellow in this sector, stay sharp."]},
            {"key": "police_heat_escalation", "role": "UndergroundScanner", "priority": 7, "variants": ["Scanner hot — interceptors and roadblocks deploying ahead!", "Heat climbing — break line of sight in the side streets!"]},
            {"key": "boss_closing_in", "role": "CrewChief", "priority": 6, "variants": ["Rival boss is right in your mirrors — defend the inside!", "They're in your slipstream — break the tow down the straight!"]},
        ],
    }

    cities = [
        ("city_tokyo", "Tokyo", "Shuto C1 & Daikoku", 80, 0.92, 0.34, 4, 245, 42000),
        ("city_nyc", "New York", "Midtown Manhattan", 55, 0.96, 0.42, 5, 215, 36000),
        ("city_sanfrancisco", "San Francisco", "Nob Hill & Embarcadero", 60, 0.85, 0.30, 4, 205, 45000),
        ("city_crete", "Crete", "Chania Coastal Touge", 70, 0.55, 0.18, 2, 195, 48000),
        ("city_lisbon", "Lisbon", "Alfama & Baixa Slopes", 55, 0.78, 0.25, 3, 190, 38000),
        ("city_london", "London", "Westminster & Embankment", 50, 0.94, 0.36, 4, 200, 34000),
        ("city_paris", "Paris", "Bastille & Champs-Elysees", 55, 0.92, 0.32, 4, 210, 35000),
        ("city_berlin", "Berlin", "Mitte & Avus Connector", 70, 0.80, 0.28, 3, 250, 33000),
        ("city_miami", "Miami", "Biscayne & Ocean Drive", 70, 0.84, 0.38, 4, 240, 37000),
        ("city_losangeles", "Los Angeles", "Downtown & Mulholland Link", 75, 0.95, 0.36, 5, 255, 41000),
        ("city_seoul", "Seoul", "Gangnam & Han River Bridge", 80, 0.94, 0.35, 4, 245, 39000),
        ("city_singapore", "Singapore", "Marina Bay Street Circuit", 70, 0.86, 0.30, 3, 235, 38000),
        ("city_barcelona", "Barcelona", "Montjuic & Eixample", 60, 0.82, 0.28, 3, 210, 36000),
        ("city_madrid", "Madrid", "Castellana Boulevard", 65, 0.84, 0.30, 3, 225, 34000),
        ("city_amsterdam", "Amsterdam", "Canal Ring & Harbour", 50, 0.76, 0.24, 2, 185, 32000),
        ("city_chicago", "Chicago", "Lower Wacker & Loop", 60, 0.88, 0.34, 4, 220, 36000),
        ("city_melbourne", "Melbourne", "Albert Park & Docklands", 70, 0.78, 0.26, 3, 235, 35000),
        ("city_toronto", "Toronto", "Lakeshore & Financial Core", 65, 0.85, 0.30, 3, 225, 34000),
        ("city_city", "Old Harbour", "Industrial Docks & Bridge", 70, 0.68, 0.22, 3, 215, 35000),
    ]
    districts = {
        "schema": "city_districts/1",
        "cities": [
            {
                "id": cid, "city": city, "district": dist, "speed_limit_kmh": spd,
                "rush_hour_traffic_density": rush, "midnight_traffic_density": night,
                "police_patrol_tier": pol, "speed_trap_target_kmh": trap, "drift_zone_target_pts": drift,
            }
            for cid, city, dist, spd, rush, night, pol, trap, drift in cities
        ],
    }
    return dialogue, districts


def main() -> int:
    camp = build_campaign()
    parts_doc, liv_doc = build_upgrades_and_liveries()
    dlg_doc, dist_doc = build_spotter_and_districts()

    write_json("data/story/campaign_main.json", camp)
    write_json("data/upgrades/parts_shop.json", parts_doc)
    write_json("data/upgrades/livery_presets.json", liv_doc)
    write_json("data/dialogue/spotter_and_crew.json", dlg_doc)
    write_json("data/world/city_districts.json", dist_doc)

    # Export UE 5.8 DataTable CSVs
    write_csv(
        "campaign_chapters_dt.csv",
        ["RowName", "Act", "Order", "Title", "CityOrTrack", "Track3DId", "Discipline", "Laps", "Weather", "TimeOfDay", "RequiredChapterId", "MinRep", "BossId", "PinkSlip", "RewardCredits", "RewardRep", "Briefing"],
        [
            {
                "RowName": c["id"], "Act": c["act"], "Order": c["order"], "Title": c["title"],
                "CityOrTrack": c["city_or_track"], "Track3DId": c["track3d_id"], "Discipline": c["discipline"],
                "Laps": c["laps"], "Weather": c["weather"], "TimeOfDay": c["time_of_day"],
                "RequiredChapterId": c["required_chapter_id"], "MinRep": c["min_rep"], "BossId": c["boss_id"],
                "PinkSlip": str(c["pink_slip"]).lower(), "RewardCredits": c["reward_credits"],
                "RewardRep": c["reward_rep"], "Briefing": c["briefing"],
            }
            for c in camp["chapters"]
        ],
    )
    write_csv(
        "rival_bosses_dt.csv",
        ["RowName", "Name", "Crew", "Act", "CarId", "LiveryId", "Skill", "Aggression", "UnlockRewardCar", "RewardCredits", "RewardRep", "IntroLine", "DefeatLine"],
        [
            {
                "RowName": b["id"], "Name": b["name"], "Crew": b["crew"], "Act": b["act"],
                "CarId": b["car_id"], "LiveryId": b["livery_id"], "Skill": b["skill"],
                "Aggression": b["aggression"], "UnlockRewardCar": b["unlock_reward_car"],
                "RewardCredits": b["reward_credits"], "RewardRep": b["reward_rep"],
                "IntroLine": b["intro_line"], "DefeatLine": b["defeat_line"],
            }
            for b in camp["bosses"]
        ],
    )
    write_csv(
        "dialogue_lines_dt.csv",
        ["RowName", "Role", "Priority", "PrimaryText", "VariantCount"],
        [
            {"RowName": d["key"], "Role": d["role"], "Priority": d["priority"], "PrimaryText": d["variants"][0], "VariantCount": len(d["variants"])}
            for d in dlg_doc["lines"]
        ],
    )
    write_csv(
        "upgrades_shop_dt.csv",
        ["RowName", "Category", "DisplayName", "Stage", "PriceCr", "DeltaSummary"],
        [
            {"RowName": p["id"], "Category": p["category"], "DisplayName": p["name"], "Stage": p["stage"], "PriceCr": p["price_cr"], "DeltaSummary": p["delta_summary"]}
            for p in parts_doc["parts"]
        ],
    )
    write_csv(
        "livery_presets_dt.csv",
        ["RowName", "DisplayName", "Finish", "PrimaryHex", "SecondaryHex", "Metallic", "Roughness", "Clearcoat"],
        [
            {"RowName": l["id"], "DisplayName": l["name"], "Finish": l["finish"], "PrimaryHex": l["primary_hex"], "SecondaryHex": l["secondary_hex"], "Metallic": l["metallic"], "Roughness": l["roughness"], "Clearcoat": l["clearcoat"]}
            for l in liv_doc["presets"]
        ],
    )
    write_csv(
        "city_districts_dt.csv",
        ["RowName", "City", "District", "SpeedLimitKmh", "RushTraffic", "MidnightTraffic", "PoliceTier", "SpeedTrapKmh", "DriftZonePts"],
        [
            {"RowName": d["id"], "City": d["city"], "District": d["district"], "SpeedLimitKmh": d["speed_limit_kmh"], "RushTraffic": d["rush_hour_traffic_density"], "MidnightTraffic": d["midnight_traffic_density"], "PoliceTier": d["police_patrol_tier"], "SpeedTrapKmh": d["speed_trap_target_kmh"], "DriftZonePts": d["drift_zone_target_pts"]}
            for d in dist_doc["cities"]
        ],
    )

    print(
        f"Exported Story & World Content: {len(camp['chapters'])} chapters, {len(camp['bosses'])} bosses, "
        f"{len(parts_doc['parts'])} tuning parts, {len(liv_doc['presets'])} liveries, "
        f"{len(dlg_doc['lines'])} crew-chief callouts, {len(dist_doc['cities'])} city districts + 6 UE 5.8 DataTables."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
