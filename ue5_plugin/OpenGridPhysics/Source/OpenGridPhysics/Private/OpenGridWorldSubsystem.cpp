// Apache-2.0 — Unreal Engine 5.8 World Subsystem implementation for OpenGrid World Systems.
#include "OpenGridWorldSubsystem.h"

#include "Misc/Paths.h"

#include <algorithm>
#include <cmath>
#include <string>

void UOpenGridWorldSubsystem::Initialize(FSubsystemCollectionBase& Collection)
{
    Super::Initialize(Collection);
    CrewChief_.reset();
}

void UOpenGridWorldSubsystem::Deinitialize()
{
    Campaign_.reset();
    Track3D_.reset();
    Super::Deinitialize();
}

FString UOpenGridWorldSubsystem::ResolveDataPath(const FString& RelativePath)
{
    if (FPaths::FileExists(RelativePath))
    {
        return RelativePath;
    }
    const FString InContent = FPaths::Combine(FPaths::ProjectContentDir(), TEXT("OpenGridData"), RelativePath);
    if (FPaths::FileExists(InContent))
    {
        return InContent;
    }
    const FString InRepoData = FPaths::Combine(FPaths::ProjectDir(), TEXT(".."), TEXT("data"), RelativePath);
    if (FPaths::FileExists(InRepoData))
    {
        return FPaths::ConvertRelativePathToFull(InRepoData);
    }
    return RelativePath;
}

bool UOpenGridWorldSubsystem::LoadCampaignFromFile(const FString& RelativeJsonPath)
{
    const FString FullPath = ResolveDataPath(RelativeJsonPath);
    try
    {
        rs::CampaignDefinition Def = rs::CampaignDefinition::load(TCHAR_TO_UTF8(*FullPath));
        Campaign_ = std::make_unique<rs::CampaignEngine>(std::move(Def));
        return true;
    }
    catch (...)
    {
        Campaign_.reset();
        return false;
    }
}

bool UOpenGridWorldSubsystem::LoadCampaignFromJsonString(const FString& JsonText)
{
    try
    {
        rs::CampaignDefinition Def = rs::CampaignDefinition::parse(TCHAR_TO_UTF8(*JsonText));
        Campaign_ = std::make_unique<rs::CampaignEngine>(std::move(Def));
        return true;
    }
    catch (...)
    {
        Campaign_.reset();
        return false;
    }
}

TArray<FString> UOpenGridWorldSubsystem::GetAvailableChapterIds() const
{
    TArray<FString> Out;
    if (!Campaign_) return Out;
    for (const rs::CampaignChapterSpec* Ch : Campaign_->available_chapters())
    {
        if (Ch)
        {
            Out.Add(UTF8_TO_TCHAR(Ch->id.c_str()));
        }
    }
    return Out;
}

bool UOpenGridWorldSubsystem::SelectSponsor(const FString& SponsorId)
{
    if (!Campaign_) return false;
    return Campaign_->select_sponsor(TCHAR_TO_UTF8(*SponsorId));
}

FOpenGridChapterOutcome UOpenGridWorldSubsystem::RecordChapterResult(const FString& ChapterId,
                                                                     int32 FinishPosition1Based,
                                                                     int32 IncidentPoints,
                                                                     bool bCleanRace)
{
    FOpenGridChapterOutcome Out;
    if (!Campaign_) return Out;
    const rs::ChapterOutcome Res = Campaign_->record_event_result(
        TCHAR_TO_UTF8(*ChapterId), FinishPosition1Based, IncidentPoints, bCleanRace);
    Out.bCompleted = Res.completed;
    Out.bBossDefeated = Res.boss_defeated;
    Out.bActUnlocked = Res.act_unlocked;
    Out.bCarWon = Res.car_won;
    Out.CreditsEarned = Res.credits_earned;
    Out.SponsorBonusCr = Res.sponsor_bonus_cr;
    Out.RepEarned = Res.rep_earned;
    Out.UnlockedCarId = UTF8_TO_TCHAR(Res.unlocked_car_id.c_str());
    Out.DebriefText = UTF8_TO_TCHAR(Res.debrief_text.c_str());
    return Out;
}

FOpenGridCampaignProgress UOpenGridWorldSubsystem::GetCampaignProgress() const
{
    FOpenGridCampaignProgress Out;
    if (!Campaign_) return Out;
    const rs::CampaignSaveState& S = Campaign_->state();
    Out.CurrentAct = S.current_act;
    Out.Credits = S.credits;
    Out.Reputation = S.reputation;
    Out.StreetHeatLevel = S.street_heat_level;
    Out.CompletedChaptersCount = static_cast<int32>(S.completed_chapters.size());
    Out.DefeatedBossesCount = static_cast<int32>(S.defeated_bosses.size());
    Out.CompletionPercent = static_cast<float>(Campaign_->completion_percent());
    Out.ActiveCarId = UTF8_TO_TCHAR(S.active_car_id.c_str());
    for (const std::string& Car : S.owned_cars)
    {
        Out.OwnedCars.Add(UTF8_TO_TCHAR(Car.c_str()));
    }
    return Out;
}

FString UOpenGridWorldSubsystem::ExportCampaignSaveJson() const
{
    if (!Campaign_) return FString();
    return UTF8_TO_TCHAR(Campaign_->state().to_json().c_str());
}

bool UOpenGridWorldSubsystem::ImportCampaignSaveJson(const FString& SaveJson)
{
    if (!Campaign_) return false;
    try
    {
        Campaign_->load_state(rs::CampaignSaveState::from_json(TCHAR_TO_UTF8(*SaveJson)));
        return true;
    }
    catch (...)
    {
        return false;
    }
}

FOpenGridUpgradePiReport UOpenGridWorldSubsystem::EvaluateUpgradeBuildFromCarFile(
    const FString& CarConfigRelativePath,
    const FOpenGridUpgradeBuild& Build) const
{
    FOpenGridUpgradePiReport Out;
    const FString FullPath = ResolveDataPath(CarConfigRelativePath);
    try
    {
        const rs::CarConfig Base = rs::load_car_config(TCHAR_TO_UTF8(*FullPath));
        rs::UpgradeBuild NativeBuild;
        NativeBuild.ecu_stage = std::clamp(Build.EcuStage, 0, 3);
        NativeBuild.induction = static_cast<rs::ForcedInductionKit>(std::clamp(Build.InductionKit, 0, 4));
        NativeBuild.weight_reduction_stage = std::clamp(Build.WeightReductionStage, 0, 3);
        NativeBuild.suspension_stage = std::clamp(Build.SuspensionStage, 0, 3);
        NativeBuild.aero_stage = std::clamp(Build.AeroStage, 0, 3);
        NativeBuild.brakes = static_cast<rs::BrakeKit>(std::clamp(Build.BrakeKit, 0, 3));
        NativeBuild.transmission = static_cast<rs::TransmissionSwap>(std::clamp(Build.TransmissionSwap, 0, 2));
        NativeBuild.tyres = static_cast<rs::TyreUpgrade>(std::clamp(Build.TyreUpgrade, 0, 3));

        const rs::CarConfig Upgraded = rs::apply_upgrade_build(Base, NativeBuild);
        const rs::UpgradePiReport Rep = rs::compute_upgrade_pi(Upgraded, &NativeBuild);

        Out.PerformanceIndex = Rep.pi;
        Out.CarClass = UTF8_TO_TCHAR(Rep.car_class.c_str());
        Out.PeakHp = static_cast<float>(Rep.peak_hp);
        Out.PeakTorqueNm = static_cast<float>(Rep.peak_torque_nm);
        Out.MassKg = static_cast<float>(Rep.mass_kg);
        Out.PowerToWeightHpPerTon = static_cast<float>(Rep.power_to_weight_hp_per_ton);
        Out.EstZeroTo100Sec = static_cast<float>(Rep.est_0_to_100_s);
        Out.DownforceAt250KmhKg = static_cast<float>(Rep.downforce_at_250kmh_kg);
        Out.TotalUpgradeCostCr = Rep.total_upgrade_cost_cr;
    }
    catch (...)
    {
    }
    return Out;
}

FOpenGridStintAdvice UOpenGridWorldSubsystem::EvaluateStintStrategy(float CurrentFuelL,
                                                                    float AvgFuelPerLapL,
                                                                    float MaxTyreWear01,
                                                                    float WearPerLap01,
                                                                    int32 CurrentLap,
                                                                    int32 TotalLaps,
                                                                    float RoadWaterMm) const
{
    const rs::StintStrategyAdvice Adv = PitStrategy_.evaluate_stint(
        CurrentFuelL, AvgFuelPerLapL, MaxTyreWear01, WearPerLap01, CurrentLap, TotalLaps, RoadWaterMm);
    FOpenGridStintAdvice Out;
    Out.LapsRemainingOnFuel = static_cast<float>(Adv.laps_remaining_on_fuel);
    Out.LapsRemainingOnTyres = static_cast<float>(Adv.laps_remaining_on_tyres);
    Out.RecommendedPitLap = Adv.recommended_pit_lap;
    Out.RecommendedCompound = static_cast<int32>(Adv.recommended_compound);
    Out.EstimatedPitDurationSec = static_cast<float>(Adv.estimated_pit_duration_s);
    Out.bPitNowUrgent = Adv.pit_now_urgent;
    return Out;
}

void UOpenGridWorldSubsystem::ResetCrewChief()
{
    CrewChief_.reset();
}

FOpenGridCrewCallout UOpenGridWorldSubsystem::EvaluateCrewChiefSimple(float SimTimeSec,
                                                                      float MaxTyreTempC,
                                                                      float BrakeFluidTempC,
                                                                      float RoadWaterMm,
                                                                      bool bSectorYellow,
                                                                      int32 PoliceHeatLevel,
                                                                      bool bBossWithin25m)
{
    rs::CrewChiefInput In;
    In.sim_time_s = static_cast<double>(SimTimeSec);
    In.road_water_mm = static_cast<double>(RoadWaterMm);
    In.sector_yellow = bSectorYellow;
    In.police_heat_level = PoliceHeatLevel;
    In.boss_within_25m = bBossWithin25m;
    for (int i = 0; i < 4; ++i)
    {
        In.vehicle.wheels[i].condition.temperature_c = static_cast<double>(MaxTyreTempC);
        In.vehicle.wheels[i].brake_fluid_temp_c = static_cast<double>(BrakeFluidTempC);
    }
    const rs::CrewCallout C = CrewChief_.evaluate(In);
    FOpenGridCrewCallout Out;
    Out.Kind = static_cast<int32>(C.kind);
    Out.Priority = C.priority;
    Out.DialogueKey = UTF8_TO_TCHAR(C.key ? C.key : "");
    Out.DisplayText = UTF8_TO_TCHAR(C.text ? C.text : "");
    Out.SimTimeSec = static_cast<float>(C.sim_time_s);
    return Out;
}

bool UOpenGridWorldSubsystem::LoadTrack3DFromFile(const FString& RelativeTrack3DPath)
{
    const FString FullPath = ResolveDataPath(RelativeTrack3DPath);
    try
    {
        Track3D_ = std::make_shared<rs::Track3D>(rs::Track3D::load(TCHAR_TO_UTF8(*FullPath)));
        return true;
    }
    catch (...)
    {
        Track3D_.reset();
        return false;
    }
}

bool UOpenGridWorldSubsystem::HasLoadedTrack3D() const
{
    return Track3D_ != nullptr;
}

float UOpenGridWorldSubsystem::GetLoadedTrackLengthM() const
{
    return Track3D_ ? static_cast<float>(Track3D_->length()) : 0.0f;
}

FOpenGridTrack3DSampleBP UOpenGridWorldSubsystem::SampleTrack3DAtDistance(float DistanceMeters) const
{
    FOpenGridTrack3DSampleBP Out;
    if (!Track3D_) return Out;
    const rs::Track3DSample S = Track3D_->sample_at(static_cast<double>(DistanceMeters));
    constexpr double kRadToDeg = 180.0 / 3.14159265358979323846;
    Out.ArcLengthM = static_cast<float>(S.s);
    // Core right-handed meters (X, Y, Z-up) -> UE 5.8 left-handed centimeters (X, -Y, Z-up)
    Out.LocationCm = FVector(
        static_cast<float>(S.x * 100.0),
        static_cast<float>(-S.y * 100.0),
        static_cast<float>(S.z * 100.0));
    Out.HeadingDeg = static_cast<float>(-S.heading * kRadToDeg);
    Out.GradeDeg = static_cast<float>(S.grade_rad * kRadToDeg);
    Out.BankDeg = static_cast<float>(S.bank_rad * kRadToDeg);
    Out.WidthLeftM = static_cast<float>(S.width_left);
    Out.WidthRightM = static_cast<float>(S.width_right);
    Out.AsphaltClass = S.asphalt_class;
    return Out;
}
