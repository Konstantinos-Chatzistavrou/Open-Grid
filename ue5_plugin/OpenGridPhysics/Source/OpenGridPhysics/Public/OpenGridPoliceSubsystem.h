// Apache-2.0 — OpenGrid UE 5.8 Tactical Police Pursuit Subsystem wrapping core/include/rs/cops.hpp.
// Shares the EXACT C++20 TacticalCopSystem between Unreal Engine 5.8 and WebGPU WASM:
//   - NEVER active in Free Roam (!bIsRaceEvent) — enforced by rs::TacticalCopSystem::is_allowed_in_mode()
//   - Rare speed cameras (>= 2400 m spacing), 20 s realistic dispatch delay, PIT / Flank / Roadblock AI
#pragma once

#include "CoreMinimal.h"
#include "Subsystems/WorldSubsystem.h"

THIRD_PARTY_INCLUDES_START
#include "rs/cops.hpp"
THIRD_PARTY_INCLUDES_END

#include "OpenGridPoliceSubsystem.generated.h"

UENUM(BlueprintType)
enum class EOpenGridPursuitPhase : uint8
{
    Inactive    = 0,
    Dispatching = 1,
    Pursuing    = 2,
    Searching   = 3,
    Evading     = 4,
    Busted      = 5,
    Escaped     = 6
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridCopUnitState
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police") int32 Role = 0; // 0=Pit, 1=Flank, 2=Roadblock
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police") bool bActive = false;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police") bool bHasVisual = false;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police") bool bCrashed = false;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police") FVector PositionCm = FVector::ZeroVector;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police") FQuat Orientation = FQuat::Identity;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police") FVector VelocityCms = FVector::ZeroVector;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police") float SpeedKmh = 0.0f;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police") float CornerGripFactor = 1.0f;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police") bool bPitContactTriggered = false;
};

UCLASS()
class OPENGRIDPHYSICS_API UOpenGridPoliceSubsystem : public UWorldSubsystem
{
    GENERATED_BODY()

public:
    /** Enforces the core Open-Grid rule: police are NEVER active in Free Roam. */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Police")
    bool IsAllowedInMode(bool bIsRaceEvent, bool bCopModeEnabled, bool bMandatoryPatrolDistrict) const
    {
        return Cops_.is_allowed_in_mode(bIsRaceEvent, bCopModeEnabled, bMandatoryPatrolDistrict);
    }

    /** Load a closed/open route JSON (same format as data/tracks/*.json) and place rare speed cameras. */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Police")
    bool ConfigureRouteFromJson(const FString& RouteJson, float SpeedLimitKmh = 100.0f, int32 MaxCameras = 3);

    /** Start an active pursuit at Heat 1..5 behind the player car. */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Police")
    void SpawnPursuit(const FVector& PlayerPosCm, const FVector& PlayerVelCms, float PlayerHeadingDeg, int32 HeatLevel = 1);

    /** Step police pursuit AI & update Blueprint-readable unit states. */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Police")
    void StepPursuit(float DeltaSeconds, const FVector& PlayerPosCm, const FVector& PlayerVelCms, float PlayerHeadingDeg,
                     bool bCheckSpeedCameras = true);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Police")
    void BreakOffPursuit();

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police")
    EOpenGridPursuitPhase Phase = EOpenGridPursuitPhase::Inactive;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police")
    int32 HeatLevel = 0;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police")
    TArray<FOpenGridCopUnitState> CopUnits;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police")
    bool bRoadblockActive = false;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police")
    FVector RoadblockCruiserACm = FVector::ZeroVector;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Police")
    FVector RoadblockCruiserBCm = FVector::ZeroVector;

private:
    rs::TacticalCopSystem Cops_;
    rs::Route Route_;
    bool bHasRoute_ = false;
    void SyncSnapshot();
};
