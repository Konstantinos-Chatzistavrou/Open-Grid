// Apache-2.0 — Unreal Engine 5.8 World Subsystem for Deterministic Multi-Car Replay,
// .ogreplay Ghost Laps, Replay -> MoTeC .ld Export, and CineCamera Photo Mode.
#pragma once

#include "CoreMinimal.h"
#include "Subsystems/WorldSubsystem.h"

THIRD_PARTY_INCLUDES_START
#include "rs/replay.hpp"
THIRD_PARTY_INCLUDES_END

#include "OpenGridReplaySubsystem.generated.h"

class UOpenGridVehicleComponent;

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridReplaySampleBP
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Replay")
    bool bValid = false;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Replay")
    float TimeSec = 0.0f;

    /** UE 5.8 left-handed world transform (cm) with smooth SLERP orientation. */
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Replay")
    FTransform CarTransformCm = FTransform::Identity;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Replay")
    float SpeedKmh = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Replay")
    float Steer = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Replay")
    float Throttle = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Replay")
    float Brake = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Replay")
    float EngineRpm = 0.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Replay")
    int32 Gear = 1;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Replay")
    int32 Lap = 1;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Replay")
    TArray<float> WheelSpinDeg;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Replay")
    TArray<float> WheelSteerDeg;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Replay")
    TArray<float> SuspCompressionCm;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridPhotoModeSettingsBP
{
    GENERATED_BODY()

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|PhotoMode")
    float OrbitYawDeg = 32.0f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|PhotoMode")
    float OrbitPitchDeg = 10.0f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|PhotoMode")
    float DistanceM = 4.6f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|PhotoMode")
    float HeightOffsetM = 0.85f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|PhotoMode")
    float LateralOffsetM = 0.0f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|PhotoMode")
    float FovDeg = 42.0f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|PhotoMode")
    float RollDeg = 0.0f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|PhotoMode")
    float ApertureFStop = 2.8f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|PhotoMode")
    float ShutterSpeedSec = 1.0f / 125.0f;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|PhotoMode")
    bool bTrackCarYaw = true;
};

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridPhotoCameraPoseBP
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|PhotoMode")
    FTransform CameraTransformCm = FTransform::Identity;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|PhotoMode")
    float FovDeg = 42.0f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|PhotoMode")
    float ApertureFStop = 2.8f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|PhotoMode")
    float FocusDistanceCm = 460.0f;
};

UCLASS()
class OPENGRIDPHYSICS_API UOpenGridReplaySubsystem : public UWorldSubsystem
{
    GENERATED_BODY()

public:
    virtual void Initialize(FSubsystemCollectionBase& Collection) override;
    virtual void Deinitialize() override;

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Replay")
    void StartRecording(const FString& TrackId, const FString& WeatherPreset = TEXT("Clear"), float SampleRateHz = 60.0f);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Replay")
    void StopRecording();

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Replay")
    int32 RegisterReplayCar(const FString& CarId, const FString& DriverName);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Replay")
    bool RecordCarTransform(int32 CarIndex,
                            float TimeSec,
                            const FTransform& CarTransformCm,
                            const FVector& VelocityCmS,
                            float Steer,
                            float Throttle,
                            float Brake,
                            float EngineRpm,
                            int32 Gear,
                            int32 Lap,
                            float LapTimeSec);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Replay")
    void StartPlayback(float StartTimeSec = 0.0f, float PlaybackRate = 1.0f);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Replay")
    void StopPlayback();

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Replay")
    void SetPlaybackRate(float Rate);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Replay")
    void ScrubToTime(float TimeSec);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Replay")
    float AdvancePlayback(float DeltaSeconds);

    UFUNCTION(BlueprintPure, Category="OpenGrid|Replay")
    FOpenGridReplaySampleBP SampleCarAtTime(int32 CarIndex, float TimeSec) const;

    UFUNCTION(BlueprintPure, Category="OpenGrid|Replay")
    float GetReplayDurationSec() const;

    UFUNCTION(BlueprintPure, Category="OpenGrid|Replay")
    float GetPlaybackTimeSec() const { return PlaybackTimeSec_; }

    UFUNCTION(BlueprintPure, Category="OpenGrid|Replay")
    bool IsRecording() const { return bRecording_; }

    UFUNCTION(BlueprintPure, Category="OpenGrid|Replay")
    bool IsPlayingBack() const { return bPlayingBack_; }

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Replay")
    bool SaveReplayToFile(const FString& FilePath) const;

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Replay")
    bool LoadReplayFromFile(const FString& FilePath);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Replay")
    bool SaveGhostLapToFile(int32 CarIndex, const FString& FilePath, int32 TargetLap = 0) const;

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Replay")
    bool ExportCarReplayToMotecLd(int32 CarIndex, const FString& BasePathWithoutExtension) const;

    UFUNCTION(BlueprintCallable, Category="OpenGrid|PhotoMode")
    void SetPhotoModeActive(bool bActive);

    UFUNCTION(BlueprintPure, Category="OpenGrid|PhotoMode")
    bool IsPhotoModeActive() const { return bPhotoMode_; }

    UFUNCTION(BlueprintPure, Category="OpenGrid|PhotoMode")
    FOpenGridPhotoCameraPoseBP ComputePhotoCameraPose(int32 TargetCarIndex,
                                                      float TimeSec,
                                                      const FOpenGridPhotoModeSettingsBP& Settings) const;

    rs::ReplaySession& GetNativeReplay() { return Session_; }
    const rs::ReplaySession& GetNativeReplay() const { return Session_; }

private:
    rs::ReplaySession Session_;
    bool bRecording_ = false;
    bool bPlayingBack_ = false;
    bool bPhotoMode_ = false;
    float PlaybackTimeSec_ = 0.0f;
    float PlaybackRate_ = 1.0f;
};
