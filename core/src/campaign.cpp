// Apache-2.0 — OpenGrid Story Mode & Career Campaign Engine implementation.

#include "rs/campaign.hpp"

#include <algorithm>
#include <fstream>
#include <sstream>
#include <stdexcept>
#include <nlohmann/json.hpp>

namespace rs {

namespace {

EventDiscipline parse_discipline(const std::string& s) {
    if (s == "MidnightHighway") return EventDiscipline::MidnightHighway;
    if (s == "MountainTouge") return EventDiscipline::MountainTouge;
    if (s == "DriftDuel") return EventDiscipline::DriftDuel;
    if (s == "PoliceEscape") return EventDiscipline::PoliceEscape;
    if (s == "PinkSlipBoss") return EventDiscipline::PinkSlipBoss;
    if (s == "CircuitQualifier") return EventDiscipline::CircuitQualifier;
    if (s == "EnduranceRace") return EventDiscipline::EnduranceRace;
    return EventDiscipline::StreetSprint;
}

bool contains_str(const std::vector<std::string>& v, const std::string& key) {
    return std::find(v.begin(), v.end(), key) != v.end();
}

void push_unique(std::vector<std::string>& v, const std::string& key) {
    if (!key.empty() && !contains_str(v, key)) v.push_back(key);
}

}  // namespace

CampaignDefinition CampaignDefinition::load(const std::string& json_path) {
    std::ifstream f(json_path);
    if (!f) throw std::runtime_error("CampaignDefinition::load: cannot open " + json_path);
    std::ostringstream ss;
    ss << f.rdbuf();
    return parse(ss.str());
}

CampaignDefinition CampaignDefinition::parse(const std::string& json_text) {
    const auto j = nlohmann::json::parse(json_text);
    const std::string schema = j.value("schema", "");
    if (schema != "campaign/1") {
        throw std::runtime_error("CampaignDefinition::parse: expected schema \"campaign/1\", got \"" + schema + "\"");
    }

    CampaignDefinition def;
    def.title = j.value("title", "OpenGrid Story Campaign");

    if (j.contains("bosses") && j["bosses"].is_array()) {
        for (const auto& b : j["bosses"]) {
            RivalBossSpec bs;
            bs.id = b.at("id").get<std::string>();
            bs.name = b.at("name").get<std::string>();
            bs.crew = b.value("crew", "Underground");
            bs.act = b.value("act", 1);
            bs.car_id = b.value("car_id", "vela_gt");
            bs.livery_id = b.value("livery_id", "midnight_carbon");
            bs.skill = b.value("skill", 0.94);
            bs.aggression = b.value("aggression", 0.70);
            bs.intro_line = b.value("intro_line", "");
            bs.mid_race_line = b.value("mid_race_line", "");
            bs.defeat_line = b.value("defeat_line", "");
            bs.unlock_reward_car = b.value("unlock_reward_car", "");
            bs.reward_credits = b.value("reward_credits", 15000);
            bs.reward_rep = b.value("reward_rep", 500);
            def.bosses.push_back(std::move(bs));
        }
    }

    if (j.contains("chapters") && j["chapters"].is_array()) {
        for (const auto& c : j["chapters"]) {
            CampaignChapterSpec ch;
            ch.id = c.at("id").get<std::string>();
            ch.act = c.value("act", 1);
            ch.order = c.value("order", 1);
            ch.title = c.at("title").get<std::string>();
            ch.city_or_track = c.value("city_or_track", "Tokyo");
            ch.track3d_id = c.value("track3d_id", "city_tokyo");
            ch.discipline = parse_discipline(c.value("discipline", "StreetSprint"));
            ch.laps = c.value("laps", 2);
            ch.weather = c.value("weather", "NightWet");
            ch.time_of_day = c.value("time_of_day", "23:00");
            ch.required_chapter_id = c.value("required_chapter_id", "");
            ch.min_rep = c.value("min_rep", 0);
            ch.boss_id = c.value("boss_id", "");
            ch.pink_slip = c.value("pink_slip", false);
            ch.reward_credits = c.value("reward_credits", 5000);
            ch.reward_rep = c.value("reward_rep", 250);
            ch.briefing = c.value("briefing", "");
            ch.debrief_win = c.value("debrief_win", "");
            def.chapters.push_back(std::move(ch));
        }
    }

    if (j.contains("sponsors") && j["sponsors"].is_array()) {
        for (const auto& sp : j["sponsors"]) {
            SponsorContract sc;
            sc.id = sp.at("id").get<std::string>();
            sc.name = sp.at("name").get<std::string>();
            sc.bonus_per_clean_win_cr = sp.value("bonus_per_clean_win_cr", 1500);
            sc.max_incidents_allowed = sp.value("max_incidents_allowed", 2);
            sc.min_act = sp.value("min_act", 1);
            def.sponsors.push_back(std::move(sc));
        }
    }
    return def;
}

std::string CampaignSaveState::to_json() const {
    nlohmann::json j;
    j["schema"] = "campaign_save/1";
    j["driver_name"] = driver_name;
    j["current_act"] = current_act;
    j["credits"] = credits;
    j["reputation"] = reputation;
    j["street_heat_level"] = street_heat_level;
    j["active_sponsor_id"] = active_sponsor_id;
    j["active_car_id"] = active_car_id;
    j["owned_cars"] = owned_cars;
    j["completed_chapters"] = completed_chapters;
    j["defeated_bosses"] = defeated_bosses;
    j["total_races"] = total_races;
    j["total_wins"] = total_wins;
    j["clean_races"] = clean_races;
    return j.dump(2);
}

CampaignSaveState CampaignSaveState::from_json(const std::string& json_text) {
    const auto j = nlohmann::json::parse(json_text);
    CampaignSaveState s;
    s.driver_name = j.value("driver_name", "Rookie");
    s.current_act = j.value("current_act", 1);
    s.credits = j.value("credits", 25000);
    s.reputation = j.value("reputation", 0);
    s.street_heat_level = j.value("street_heat_level", 0);
    s.active_sponsor_id = j.value("active_sponsor_id", "");
    s.active_car_id = j.value("active_car_id", "mistra_200t");
    if (j.contains("owned_cars") && j["owned_cars"].is_array()) {
        s.owned_cars = j["owned_cars"].get<std::vector<std::string>>();
    }
    if (j.contains("completed_chapters") && j["completed_chapters"].is_array()) {
        s.completed_chapters = j["completed_chapters"].get<std::vector<std::string>>();
    }
    if (j.contains("defeated_bosses") && j["defeated_bosses"].is_array()) {
        s.defeated_bosses = j["defeated_bosses"].get<std::vector<std::string>>();
    }
    s.total_races = j.value("total_races", 0);
    s.total_wins = j.value("total_wins", 0);
    s.clean_races = j.value("clean_races", 0);
    return s;
}

CampaignEngine::CampaignEngine(CampaignDefinition def) : def_(std::move(def)) {}

bool CampaignEngine::is_chapter_completed(const std::string& chapter_id) const {
    return contains_str(state_.completed_chapters, chapter_id);
}

bool CampaignEngine::is_boss_defeated(const std::string& boss_id) const {
    return contains_str(state_.defeated_bosses, boss_id);
}

const CampaignChapterSpec* CampaignEngine::find_chapter(const std::string& chapter_id) const {
    for (const auto& c : def_.chapters) {
        if (c.id == chapter_id) return &c;
    }
    return nullptr;
}

const RivalBossSpec* CampaignEngine::find_boss(const std::string& boss_id) const {
    for (const auto& b : def_.bosses) {
        if (b.id == boss_id) return &b;
    }
    return nullptr;
}

bool CampaignEngine::is_chapter_unlocked(const std::string& chapter_id) const {
    const auto* ch = find_chapter(chapter_id);
    if (!ch) return false;
    if (state_.reputation < ch->min_rep) return false;
    if (!ch->required_chapter_id.empty() && !is_chapter_completed(ch->required_chapter_id)) {
        return false;
    }
    return true;
}

std::vector<const CampaignChapterSpec*> CampaignEngine::available_chapters() const {
    std::vector<const CampaignChapterSpec*> out;
    for (const auto& c : def_.chapters) {
        if (is_chapter_unlocked(c.id) && !is_chapter_completed(c.id)) {
            out.push_back(&c);
        }
    }
    return out;
}

bool CampaignEngine::select_sponsor(const std::string& sponsor_id) {
    for (const auto& sp : def_.sponsors) {
        if (sp.id == sponsor_id && state_.current_act >= sp.min_act) {
            state_.active_sponsor_id = sponsor_id;
            return true;
        }
    }
    return false;
}

ChapterOutcome CampaignEngine::record_event_result(const std::string& chapter_id,
                                                   int finish_position_1_based,
                                                   int incident_points,
                                                   bool clean_race) {
    ChapterOutcome out{};
    const auto* ch = find_chapter(chapter_id);
    if (!ch) return out;

    ++state_.total_races;
    if (clean_race) ++state_.clean_races;

    const bool won = (finish_position_1_based == 1);
    const bool podium = (finish_position_1_based >= 1 && finish_position_1_based <= 3);
    if (won) ++state_.total_wins;

    // Podium completes non-boss chapters; boss / pink-slip duels require P1 victory
    const bool qualifies = ch->boss_id.empty() ? podium : won;
    const double finish_scale = won ? 1.0 : (podium ? 0.55 : 0.25);

    out.credits_earned = static_cast<int>(static_cast<double>(ch->reward_credits) * finish_scale);
    out.rep_earned = static_cast<int>(static_cast<double>(ch->reward_rep) * finish_scale);

    // Sponsor clean-race bonus
    if (won && !state_.active_sponsor_id.empty()) {
        for (const auto& sp : def_.sponsors) {
            if (sp.id == state_.active_sponsor_id && incident_points <= sp.max_incidents_allowed) {
                out.sponsor_bonus_cr = sp.bonus_per_clean_win_cr;
                break;
            }
        }
    }

    state_.credits += out.credits_earned + out.sponsor_bonus_cr;
    state_.reputation += out.rep_earned;

    if (ch->discipline == EventDiscipline::PoliceEscape || ch->discipline == EventDiscipline::MidnightHighway) {
        state_.street_heat_level = std::min(5, state_.street_heat_level + 1);
    }

    if (qualifies) {
        out.completed = true;
        push_unique(state_.completed_chapters, ch->id);
        out.debrief_text = ch->debrief_win;

        if (!ch->boss_id.empty()) {
            const auto* boss = find_boss(ch->boss_id);
            if (boss && !is_boss_defeated(boss->id)) {
                push_unique(state_.defeated_bosses, boss->id);
                out.boss_defeated = true;
                state_.credits += boss->reward_credits;
                state_.reputation += boss->reward_rep;
                out.credits_earned += boss->reward_credits;
                out.rep_earned += boss->reward_rep;
                if (!boss->unlock_reward_car.empty()) {
                    push_unique(state_.owned_cars, boss->unlock_reward_car);
                    out.car_won = true;
                    out.unlocked_car_id = boss->unlock_reward_car;
                }
            }
        }

        // Advance Act if the player just completed the final chapter of their current act
        int max_order_in_act = 0;
        for (const auto& c : def_.chapters) {
            if (c.act == state_.current_act) max_order_in_act = std::max(max_order_in_act, c.order);
        }
        if (ch->act == state_.current_act && ch->order >= max_order_in_act && state_.current_act < 5) {
            ++state_.current_act;
            out.act_unlocked = true;
        }
    }
    return out;
}

double CampaignEngine::completion_percent() const {
    if (def_.chapters.empty()) return 0.0;
    return 100.0 * static_cast<double>(state_.completed_chapters.size()) /
           static_cast<double>(def_.chapters.size());
}

}  // namespace rs
