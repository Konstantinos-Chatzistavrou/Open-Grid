// Apache-2.0 — OpenGrid UE 5.8 Neural Sophy v2, Race Strategy, Nemesis Profiler & Fault-Attribution Steward Subsystem.
// Wraps core/include/rs/{neural_driver.hpp, ai_strategy.hpp, race_control.hpp} directly for Unreal Engine 5.8
// with zero Python/PyTorch runtime dependencies and 100% parity with WebGPU WASM.
#pragma once

#include "CoreMinimal.h"
#include "Subsystems/WorldSubsystem.h"

THIRD_PARTY_INCLUDES_START
#include "rs/ai_strategy.hpp"
#include "rs/neural_driver.hpp"
#include "rs/race_control.hpp"
THIRD_PARTY_INCLUDES_END

#include "OpenGridSophySubsystem.generated.h"

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridSophyAction
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Sophy") float Steer = 0.0f;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Sophy") float Throttle = 0.0f;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Sophy") float Brake = 0.0f;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridStrategyResult
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Strategy") int32 CallKind = 0;       // rs::AIStrategyCall
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Strategy") int32 TargetCompound = 1; // rs::TyreCompoundKind
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Strategy") float PaceMultiplier = 1.0f;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Strategy") float LiftAndCoast = 0.0f;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Strategy") bool bBoxThisLap = false;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridNemesisPlan
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Nemesis") bool bActive = false;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Nemesis") float EarlyDefendBonusM = 0.0f;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Nemesis") float SwitchbackPreference = 0.0f;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Nemesis") float SideClearanceBonusM = 0.0f;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Nemesis") float WetPushBonus = 0.0f;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridStewardVerdict
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Steward") int32 IncidentA = 0;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Steward") int32 IncidentB = 0;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Steward") int32 PointsA = 0;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Steward") int32 PointsB = 0;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Steward") int32 PenaltyA = 0;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Steward") int32 PenaltyB = 0;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Steward") bool bAutoProtestA = false;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Steward") bool bAutoProtestB = false;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Steward") FString Reason;
};

UCLASS()
class OPENGRIDPHYSICS_API UOpenGridSophySubsystem : public UWorldSubsystem
{
    GENERATED_BODY()

public:
    /** Load a trained 26-dim Sophy JSON brain (data/ai/sophy_street.json or sophy_gt3.json). */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Sophy")
    bool LoadSophyPolicyJson(const FString& PolicyJson);

    UFUNCTION(BlueprintPure, Category="OpenGrid|Sophy")
    bool IsSophyLoaded() const { return SophyPolicy_.is_loaded(); }

    /** Deterministic zero-allocation 26-dim radar + tyre + wet inference (< 5 us). */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Sophy")
    FOpenGridSophyAction InferSophy26(const TArray<float>& Obs26) const;

    /** Evaluate live multi-lap strategy (Undercut / Overcut / Rain Crossover / Lift-and-Coast). */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Strategy")
    FOpenGridStrategyResult EvaluateRaceStrategy(
        int32 CurrentLap, int32 TotalLaps, float CurrentFuelL, float AvgFuelPerLapL,
        float MaxTyreWear01, float WearPerLap01, int32 CurrentCompound, float RoadWaterMm,
        float GapAheadS, bool bRivalBehindJustPitted, bool bWeatherBoxNow, int32 WeatherBestCompound) const;

    /** Record one player corner battle so Campaign Bosses & Rivals adapt their counter-tactics. */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Nemesis")
    void ObservePlayerBattle(bool bDivebombedInside, bool bBrakedDeepWide, float SideContactKj,
                             bool bWetTrack, float PlayerWetPaceRatio = 1.0f);

    UFUNCTION(BlueprintPure, Category="OpenGrid|Nemesis")
    FOpenGridNemesisPlan GetNemesisCounterPlan() const;

    /** Fault-Attribution Telemetry Steward (Brake-Check, Late Divebomb, Forcing Off-Track, 0x Victim Shield). */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Steward")
    FOpenGridStewardVerdict EvaluateContactFault(
        float TrackSA, float TrackSB, float SpeedMsA, float SpeedMsB,
        float BrakeA, float BrakeB, float ThrottleA, float ThrottleB,
        float SteerRadA, float SteerRadB, float TrackCurvature,
        float LatA, float LatB, float RoadHalfWidthM,
        bool bRejoiningA, bool bRejoiningB, bool bOverlapAtTurnInA, bool bOverlapAtTurnInB,
        bool bHasCarAheadA, bool bHasCarAheadB, float ImpactEnergyKj) const;

private:
    rs::NeuralSophyPolicy SophyPolicy_{};
    rs::AIRaceStrategyController Strategy_{};
    rs::PitStrategyEngine PitEngine_{};
    rs::PlayerHabitProfiler Profiler_{};
};
