// Apache-2.0 — OpenGrid Underground-to-Pro Story Mode & Career Campaign Engine.
// Pure C++20, engine-agnostic: compiles cleanly into UE 5.8 (RsCoreUnity.cpp) & headless servers.
// Supports 5 Acts, 25 Chapters, 12 Rival Bosses, Pink-Slip ownership, Sponsor Contracts,
// Reputation/Heat progression, and deterministic JSON Save/Load.
#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace rs {

enum class EventDiscipline : int {
    StreetSprint = 0,
    MidnightHighway = 1,
    MountainTouge = 2,
    DriftDuel = 3,
    PoliceEscape = 4,
    PinkSlipBoss = 5,
    CircuitQualifier = 6,
    EnduranceRace = 7
};

struct RivalBossSpec {
    std::string id;
    std::string name;
    std::string crew;
    int act = 1;
    std::string car_id;
    std::string livery_id;
    double skill = 0.94;
    double aggression = 0.70;
    std::string intro_line;
    std::string mid_race_line;
    std::string defeat_line;
    std::string unlock_reward_car;
    int reward_credits = 15000;
    int reward_rep = 500;
};

struct CampaignChapterSpec {
    std::string id;
    int act = 1;
    int order = 1;
    std::string title;
    std::string city_or_track;
    std::string track3d_id;
    EventDiscipline discipline = EventDiscipline::StreetSprint;
    int laps = 2;
    std::string weather = "NightWet";
    std::string time_of_day = "23:00";
    std::string required_chapter_id;
    int min_rep = 0;
    std::string boss_id;           // empty if non-boss chapter
    bool pink_slip = false;
    int reward_credits = 5000;
    int reward_rep = 250;
    std::string briefing;
    std::string debrief_win;
};

struct SponsorContract {
    std::string id;
    std::string name;
    int bonus_per_clean_win_cr = 1500;
    int max_incidents_allowed = 2;
    int min_act = 1;
};

struct CampaignDefinition {
    std::string title;
    std::vector<RivalBossSpec> bosses;
    std::vector<CampaignChapterSpec> chapters;
    std::vector<SponsorContract> sponsors;

    static CampaignDefinition load(const std::string& json_path);
    static CampaignDefinition parse(const std::string& json_text);
};

struct CampaignSaveState {
    std::string driver_name = "Rookie";
    int current_act = 1;
    int credits = 25000;
    int reputation = 0;
    int street_heat_level = 0;     // 0..5 police notoriety
    std::string active_sponsor_id;
    std::string active_car_id = "mistra_200t";
    std::vector<std::string> owned_cars{"mistra_200t"};
    std::vector<std::string> completed_chapters;
    std::vector<std::string> defeated_bosses;
    int total_races = 0;
    int total_wins = 0;
    int clean_races = 0;

    std::string to_json() const;
    static CampaignSaveState from_json(const std::string& json_text);
};

struct ChapterOutcome {
    bool completed = false;
    bool boss_defeated = false;
    bool act_unlocked = false;
    bool car_won = false;
    int credits_earned = 0;
    int sponsor_bonus_cr = 0;
    int rep_earned = 0;
    std::string unlocked_car_id;
    std::string debrief_text;
};

class CampaignEngine {
public:
    explicit CampaignEngine(CampaignDefinition def);

    const CampaignDefinition& definition() const noexcept { return def_; }
    const CampaignSaveState& state() const noexcept { return state_; }
    CampaignSaveState& mutable_state() noexcept { return state_; }

    void load_state(CampaignSaveState s) { state_ = std::move(s); }
    bool is_chapter_completed(const std::string& chapter_id) const;
    bool is_boss_defeated(const std::string& boss_id) const;
    bool is_chapter_unlocked(const std::string& chapter_id) const;
    std::vector<const CampaignChapterSpec*> available_chapters() const;
    const CampaignChapterSpec* find_chapter(const std::string& chapter_id) const;
    const RivalBossSpec* find_boss(const std::string& boss_id) const;

    bool select_sponsor(const std::string& sponsor_id);
    ChapterOutcome record_event_result(const std::string& chapter_id,
                                       int finish_position_1_based,
                                       int incident_points,
                                       bool clean_race);

    double completion_percent() const;

private:
    CampaignDefinition def_;
    CampaignSaveState state_;
};

}  // namespace rs
