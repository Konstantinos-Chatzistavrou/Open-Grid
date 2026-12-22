// Apache-2.0 — Unreal Engine 5.8 World Subsystem for Reactive Civilian NPC Traffic (IDM + MOBIL)
// & Barrier-Safe Spectator / Car-Meet Crowd Zones.
//
// Zero loose sidewalk pedestrians — crowds live strictly behind guardrails/grandstands and react
// dynamically to car RPM, speed, drift angle, close overtakes, and finish-line crossings.
#pragma once

#include "CoreMinimal.h"
#include "Subsystems/WorldSubsystem.h"

THIRD_PARTY_INCLUDES_START
#include "rs/traffic_ai.hpp"
THIRD_PARTY_INCLUDES_END

#include "OpenGridTrafficSubsystem.generated.h"

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridTrafficVehicleBP
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Traffic")
    int32 VehicleId = 0;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Traffic")
    int32 VehicleClass = 1;

    /** UE 5.8 left-handed world transform (cm) ready for MassEntity / InstancedStaticMesh. */
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Traffic")
    FTransform TransformCm = FTransform::Identity;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Traffic")
    float SpeedKmh = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Traffic")
    bool bBrakeLights = false;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Traffic")
    bool bBlinkerLeft = false;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Traffic")
    bool bBlinkerRight = false;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Traffic")
    bool bHazardLights = false;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Traffic")
    bool bHighbeamFlash = false;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Traffic")
    bool bHornActive = false;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Traffic")
    int32 ReactionState = 0;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridCrowdZoneStateBP
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Crowds")
    FString ZoneId;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Crowds")
    int32 ZoneKind = 0;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Crowds")
    FVector CenterCm = FVector::ZeroVector;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Crowds")
    int32 Headcount = 0;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Crowds")
    float Excitement01 = 0.15f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Crowds")
    float CheerGain01 = 0.05f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Crowds")
    float CameraFlashRateHz = 0.2f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Crowds")
    float WaveIntensity01 = 0.1f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Crowds")
    bool bFlagWaveActive = false;
};

UCLASS()
class OPENGRIDPHYSICS_API UOpenGridTrafficSubsystem : public UWorldSubsystem
{
    GENERATED_BODY()

public:
    virtual void Initialize(FSubsystemCollectionBase& Collection) override;
    virtual void Deinitialize() override;

    // --- Reactive Civilian NPC Traffic ---
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Traffic")
    bool InitializeTrafficFromTrack3DFile(const FString& RelativeTrack3DPath,
                                          int32 VehicleCount = 32,
                                          int32 LanesPerDirection = 2,
                                          bool bBidirectional = true,
                                          bool bLeftHandDrive = false,
                                          float SpeedLimitKmh = 80.0f);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Traffic")
    void StepTraffic(float DeltaSeconds,
                     const FVector& PlayerLocationCm,
                     const FVector& PlayerVelocityCmS,
                     bool bPlayerActive,
                     bool bPoliceSirenActive,
                     const FVector& PoliceLocationCm,
                     float SimTimeSec);

    UFUNCTION(BlueprintPure, Category="OpenGrid|Traffic")
    TArray<FOpenGridTrafficVehicleBP> GetTrafficVehicles() const;

    UFUNCTION(BlueprintPure, Category="OpenGrid|Traffic")
    int32 GetActiveHornCount() const;

    // --- Barrier-Safe Spectator & Car-Meet Crowd Zones ---
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Crowds")
    void ClearCrowdZones();

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Crowds")
    void AddSpectatorZoneCm(const FString& ZoneId,
                            int32 ZoneKind,
                            const FVector& CenterCm,
                            float RadiusM = 45.0f,
                            float GuardrailClearanceM = 4.5f,
                            int32 Headcount = 180);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Crowds")
    void StepSpectatorCrowdsSimple(float DeltaSeconds,
                                   const FVector& PlayerLocationCm,
                                   float SpeedKmh,
                                   float EngineRpm,
                                   float MaxRpm,
                                   float SideslipDeg,
                                   bool bCloseOvertake,
                                   bool bLapFinish);

    UFUNCTION(BlueprintPure, Category="OpenGrid|Crowds")
    TArray<FOpenGridCrowdZoneStateBP> GetCrowdZoneStates() const;

    rs::CityTrafficEngine& GetNativeTraffic() { return Traffic_; }
    const rs::CityTrafficEngine& GetNativeTraffic() const { return Traffic_; }
    rs::SpectatorCrowdEngine& GetNativeCrowds() { return Crowds_; }

private:
    static FString ResolveDataPath(const FString& RelativePath);

    rs::CityTrafficEngine Traffic_;
    rs::SpectatorCrowdEngine Crowds_;
};
