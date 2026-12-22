// Apache-2.0 — Unreal Engine 5.8 World Subsystem for OpenGrid Story Campaign, Physics-Backed
// Upgrade Shop, Setup Presets & Pit Strategy, Crew Chief / Spotter Radio, and 3D Track Splines.
//
// Owns pure C++20 rs::CampaignEngine, rs::PitStrategyEngine, rs::CrewChiefEngine, and rs::Track3D
// per UWorld, plus defines all 7 UDataTable FTableRowBase structs matching data/ue5/*_dt.csv 1:1.
#pragma once

#include "CoreMinimal.h"
#include "Engine/DataTable.h"
#include "Subsystems/WorldSubsystem.h"

#include <memory>

THIRD_PARTY_INCLUDES_START
#include "rs/campaign.hpp"
#include "rs/crew_chief.hpp"
#include "rs/pit_strategy.hpp"
#include "rs/track_3d.hpp"
#include "rs/upgrade_shop.hpp"
THIRD_PARTY_INCLUDES_END

#include "OpenGridWorldSubsystem.generated.h"

// ============================================================================
// UE 5.8 DataTable Row Structs (1:1 with data/ue5/*_dt.csv)
// ============================================================================

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridTrackCatalogRow : public FTableRowBase
{
    GENERATED_BODY()

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Track")
    FString DisplayName;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Track")
    FString Category;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Track")
    FString Track3DPath;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Track")
    float LengthM = 0.0f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Track")
    float ElevationReliefM = 0.0f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Track")
    float MaxBankDeg = 0.0f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Track")
    float MaxGradeDeg = 0.0f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Track")
    FString AsphaltClass;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Track")
    FString DefaultWeather;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Track")
    FString DefaultTimeOfDay;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridCampaignChapterRow : public FTableRowBase
{
    GENERATED_BODY()

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    int32 Act = 1;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    int32 Order = 1;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString Title;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString CityOrTrack;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString Track3DId;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString Discipline;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    int32 Laps = 2;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString Weather;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString TimeOfDay;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString RequiredChapterId;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    int32 MinRep = 0;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString BossId;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    bool PinkSlip = false;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    int32 RewardCredits = 5000;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    int32 RewardRep = 250;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString Briefing;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridRivalBossRow : public FTableRowBase
{
    GENERATED_BODY()

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString Name;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString Crew;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    int32 Act = 1;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString CarId;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString LiveryId;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    float Skill = 0.92f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    float Aggression = 0.68f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString UnlockRewardCar;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    int32 RewardCredits = 15000;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    int32 RewardRep = 500;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString IntroLine;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Campaign")
    FString DefeatLine;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridDialogueLineRow : public FTableRowBase
{
    GENERATED_BODY()

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Audio")
    FString Role;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Audio")
    int32 Priority = 5;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Audio")
    FString PrimaryText;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Audio")
    int32 VariantCount = 1;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridUpgradeShopRow : public FTableRowBase
{
    GENERATED_BODY()

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Upgrades")
    FString Category;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Upgrades")
    FString DisplayName;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Upgrades")
    int32 Stage = 0;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Upgrades")
    int32 PriceCr = 0;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Upgrades")
    FString DeltaSummary;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridLiveryPresetRow : public FTableRowBase
{
    GENERATED_BODY()

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Livery")
    FString DisplayName;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Livery")
    FString Finish;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Livery")
    FString PrimaryHex;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Livery")
    FString SecondaryHex;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Livery")
    float Metallic = 0.8f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Livery")
    float Roughness = 0.14f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Livery")
    float Clearcoat = 1.0f;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridVoiceAssetRow : public FTableRowBase
{
    GENERATED_BODY()

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Audio")
    FString DialogueKey;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Audio")
    FString Role;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Audio")
    int32 Priority = 5;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Audio")
    FString Transcript;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Audio")
    FString SoundAssetPath;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridCityDistrictRow : public FTableRowBase
{
    GENERATED_BODY()

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|World")
    FString City;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|World")
    FString District;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|World")
    int32 SpeedLimitKmh = 60;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|World")
    float RushTraffic = 0.85f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|World")
    float MidnightTraffic = 0.30f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|World")
    int32 PoliceTier = 3;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|World")
    int32 SpeedTrapKmh = 220;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|World")
    int32 DriftZonePts = 30000;
};

// ============================================================================
// Blueprint Runtime Structs (Campaign, Upgrade PI, Pit Strategy, Crew Chief, Track3D)
// ============================================================================

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridUpgradeBuild
{
    GENERATED_BODY()

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Upgrades")
    int32 EcuStage = 0;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Upgrades")
    int32 InductionKit = 0;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Upgrades")
    int32 WeightReductionStage = 0;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Upgrades")
    int32 SuspensionStage = 0;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Upgrades")
    int32 AeroStage = 0;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Upgrades")
    int32 BrakeKit = 0;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Upgrades")
    int32 TransmissionSwap = 0;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Upgrades")
    int32 TyreUpgrade = 0;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridUpgradePiReport
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Upgrades")
    int32 PerformanceIndex = 400;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Upgrades")
    FString CarClass = TEXT("B");

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Upgrades")
    float PeakHp = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Upgrades")
    float PeakTorqueNm = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Upgrades")
    float MassKg = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Upgrades")
    float PowerToWeightHpPerTon = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Upgrades")
    float EstZeroTo100Sec = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Upgrades")
    float DownforceAt250KmhKg = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Upgrades")
    int32 TotalUpgradeCostCr = 0;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridCampaignProgress
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    int32 CurrentAct = 1;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    int32 Credits = 25000;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    int32 Reputation = 0;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    int32 StreetHeatLevel = 0;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    int32 CompletedChaptersCount = 0;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    int32 DefeatedBossesCount = 0;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    float CompletionPercent = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    FString ActiveCarId = TEXT("mistra_200t");

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    TArray<FString> OwnedCars;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridChapterOutcome
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    bool bCompleted = false;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    bool bBossDefeated = false;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    bool bActUnlocked = false;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    bool bCarWon = false;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    int32 CreditsEarned = 0;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    int32 SponsorBonusCr = 0;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    int32 RepEarned = 0;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    FString UnlockedCarId;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Campaign")
    FString DebriefText;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridStintAdvice
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Strategy")
    float LapsRemainingOnFuel = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Strategy")
    float LapsRemainingOnTyres = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Strategy")
    int32 RecommendedPitLap = 0;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Strategy")
    int32 RecommendedCompound = 1;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Strategy")
    float EstimatedPitDurationSec = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Strategy")
    bool bPitNowUrgent = false;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridCrewCallout
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|CrewChief")
    int32 Kind = 0;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|CrewChief")
    int32 Priority = 0;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|CrewChief")
    FString DialogueKey;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|CrewChief")
    FString DisplayText;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|CrewChief")
    float SimTimeSec = 0.0f;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridTrack3DSampleBP
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Track3D")
    float ArcLengthM = 0.0f;

    /** Centerline location in UE 5.8 left-handed centimeters (X forward, Y right, Z up). */
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Track3D")
    FVector LocationCm = FVector::ZeroVector;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Track3D")
    float HeadingDeg = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Track3D")
    float GradeDeg = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Track3D")
    float BankDeg = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Track3D")
    float WidthLeftM = 6.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Track3D")
    float WidthRightM = 6.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Track3D")
    int32 AsphaltClass = 0;
};

/**
 * World subsystem exposing OpenGrid's pure C++20 Story Campaign, Physics Upgrade Shop,
 * Pit Strategy, Crew Chief Spotter, and 3D Track Surface Engine directly to UE 5.8 Blueprints & UMG.
 */
UCLASS()
class OPENGRIDPHYSICS_API UOpenGridWorldSubsystem : public UWorldSubsystem
{
    GENERATED_BODY()

public:
    virtual void Initialize(FSubsystemCollectionBase& Collection) override;
    virtual void Deinitialize() override;

    // --- Story Campaign (5 Acts, 25 Chapters, 12 Rival Bosses, Pink-Slips) ---
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Campaign")
    bool LoadCampaignFromFile(const FString& RelativeJsonPath = TEXT("story/campaign_main.json"));

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Campaign")
    bool LoadCampaignFromJsonString(const FString& JsonText);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Campaign")
    TArray<FString> GetAvailableChapterIds() const;

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Campaign")
    bool SelectSponsor(const FString& SponsorId);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Campaign")
    FOpenGridChapterOutcome RecordChapterResult(const FString& ChapterId,
                                                int32 FinishPosition1Based,
                                                int32 IncidentPoints,
                                                bool bCleanRace);

    UFUNCTION(BlueprintPure, Category="OpenGrid|Campaign")
    FOpenGridCampaignProgress GetCampaignProgress() const;

    UFUNCTION(BlueprintPure, Category="OpenGrid|Campaign")
    FString ExportCampaignSaveJson() const;

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Campaign")
    bool ImportCampaignSaveJson(const FString& SaveJson);

    // --- Physics-Backed Upgrade Shop (real CarConfig mutation & PI calculation) ---
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Upgrades")
    FOpenGridUpgradePiReport EvaluateUpgradeBuildFromCarFile(const FString& CarConfigRelativePath,
                                                             const FOpenGridUpgradeBuild& Build) const;

    // --- Pit Strategy & Race Session Phase ---
    UFUNCTION(BlueprintPure, Category="OpenGrid|Strategy")
    FOpenGridStintAdvice EvaluateStintStrategy(float CurrentFuelL,
                                               float AvgFuelPerLapL,
                                               float MaxTyreWear01,
                                               float WearPerLap01,
                                               int32 CurrentLap,
                                               int32 TotalLaps,
                                               float RoadWaterMm) const;

    // --- Crew Chief / Spotter ---
    UFUNCTION(BlueprintCallable, Category="OpenGrid|CrewChief")
    void ResetCrewChief();

    UFUNCTION(BlueprintCallable, Category="OpenGrid|CrewChief")
    FOpenGridCrewCallout EvaluateCrewChiefSimple(float SimTimeSec,
                                                 float MaxTyreTempC,
                                                 float BrakeFluidTempC,
                                                 float RoadWaterMm,
                                                 bool bSectorYellow,
                                                 int32 PoliceHeatLevel,
                                                 bool bBossWithin25m);

    // --- 3D Track Surface Engine (Elevation, Banking, Crown, Kerbs) ---
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Track3D")
    bool LoadTrack3DFromFile(const FString& RelativeTrack3DPath);

    UFUNCTION(BlueprintPure, Category="OpenGrid|Track3D")
    bool HasLoadedTrack3D() const;

    UFUNCTION(BlueprintPure, Category="OpenGrid|Track3D")
    float GetLoadedTrackLengthM() const;

    UFUNCTION(BlueprintPure, Category="OpenGrid|Track3D")
    FOpenGridTrack3DSampleBP SampleTrack3DAtDistance(float DistanceMeters) const;

    /** Direct C++ access to loaded Track3D for Chaos / Vehicle ground queries. */
    std::shared_ptr<const rs::Track3D> GetNativeTrack3D() const { return Track3D_; }

private:
    static FString ResolveDataPath(const FString& RelativePath);

    std::unique_ptr<rs::CampaignEngine> Campaign_;
    rs::PitStrategyEngine PitStrategy_;
    rs::CrewChiefEngine CrewChief_;
    std::shared_ptr<const rs::Track3D> Track3D_;
};
