// Apache-2.0 — OpenGrid UE 5.8 In-Car Radio, Race Spotter & Police Scanner Subsystem.
// Brings web/src/musicRadio.ts + spotter.ts + radioComms.ts to Unreal Engine 5.8 using the exact
// same data/radio.json, data/dialogue/spotter_and_crew.json, and core/include/rs/crew_chief.hpp.
#pragma once

#include "CoreMinimal.h"
#include "Subsystems/WorldSubsystem.h"

THIRD_PARTY_INCLUDES_START
#include "rs/crew_chief.hpp"
THIRD_PARTY_INCLUDES_END

#include "OpenGridRadioSubsystem.generated.h"

class UOpenGridVehicleComponent;

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridRadioStation
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Radio") FString StationId;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Radio") FString DisplayName;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Radio") FString Genre;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Radio") TArray<FString> TrackTitles;
};

DECLARE_DYNAMIC_MULTICAST_DELEGATE_ThreeParams(FOnOpenGridRadioCallout, const FString&, Key, const FString&, Text, int32, Priority);

UCLASS()
class OPENGRIDPHYSICS_API UOpenGridRadioSubsystem : public UWorldSubsystem
{
    GENERATED_BODY()

public:
    virtual void Initialize(FSubsystemCollectionBase& Collection) override;

    /** Load stations from staged OpenGridData/radio.json. */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Radio")
    bool LoadRadioCatalog();

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Radio")
    void NextStation();

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Radio")
    void PrevStation();

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Radio")
    void SetRadioMuted(bool bMute) { bRadioMuted = bMute; }

    /** Evaluate core rs::CrewChiefEngine spotter/engineer/police-scanner callouts & duck music volume automatically. */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Radio")
    void TickCrewChief(UOpenGridVehicleComponent* PlayerVehicle, float SimTimeSeconds, float RoadWaterMm = 0.0f,
                       bool bSectorYellow = false, int32 PoliceHeatLevel = 0, bool bBossWithin25m = false);

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Radio")
    TArray<FOpenGridRadioStation> Stations;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Radio")
    int32 ActiveStationIndex = 0;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Radio")
    bool bRadioMuted = false;

    /** Effective music gain (0..1) automatically ducked to 0.28 while a spotter/police callout plays. */
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Radio")
    float EffectiveMusicGain = 0.85f;

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Radio")
    FString LastCalloutText;

    UPROPERTY(BlueprintAssignable, Category="OpenGrid|Radio")
    FOnOpenGridRadioCallout OnRadioCallout;

private:
    rs::CrewChiefEngine CrewChief_;
    float DuckUntilTimeS_ = -1.0f;
};
