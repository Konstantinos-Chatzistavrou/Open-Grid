// Apache-2.0 — OpenGrid UE 5.8 In-Car Radio, Race Spotter & Police Scanner Subsystem implementation.
#include "OpenGridRadioSubsystem.h"

#include "OpenGridVehicleComponent.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "Dom/JsonObject.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"

void UOpenGridRadioSubsystem::Initialize(FSubsystemCollectionBase& Collection)
{
    Super::Initialize(Collection);
    LoadRadioCatalog();
}

bool UOpenGridRadioSubsystem::LoadRadioCatalog()
{
    Stations.Reset();
    const TArray<FString> Candidates = {
        FPaths::Combine(FPaths::ProjectContentDir(), TEXT("OpenGridData/radio.json")),
        FPaths::Combine(FPaths::ProjectDir(), TEXT("../data/radio.json")),
    };
    FString Raw;
    for (const FString& Path : Candidates)
    {
        if (FPaths::FileExists(Path) && FFileHelper::LoadFileToString(Raw, *Path)) break;
    }
    if (Raw.IsEmpty()) return false;

    TSharedPtr<FJsonObject> Root;
    TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Raw);
    if (!FJsonSerializer::Deserialize(Reader, Root) || !Root.IsValid()) return false;

    const TArray<TSharedPtr<FJsonValue>>* StationArr = nullptr;
    if (!Root->TryGetArrayField(TEXT("stations"), StationArr) || !StationArr) return false;

    for (const TSharedPtr<FJsonValue>& Val : *StationArr)
    {
        const TSharedPtr<FJsonObject> Obj = Val.IsValid() ? Val->AsObject() : nullptr;
        if (!Obj.IsValid()) continue;
        FOpenGridRadioStation St;
        Obj->TryGetStringField(TEXT("id"), St.StationId);
        Obj->TryGetStringField(TEXT("name"), St.DisplayName);
        Obj->TryGetStringField(TEXT("genre"), St.Genre);
        const TArray<TSharedPtr<FJsonValue>>* Tracks = nullptr;
        if (Obj->TryGetArrayField(TEXT("tracks"), Tracks) && Tracks)
        {
            for (const TSharedPtr<FJsonValue>& TV : *Tracks)
            {
                if (TV.IsValid() && TV->AsObject().IsValid())
                {
                    FString Title;
                    if (TV->AsObject()->TryGetStringField(TEXT("title"), Title)) St.TrackTitles.Add(Title);
                }
            }
        }
        Stations.Add(MoveTemp(St));
    }
    return Stations.Num() > 0;
}

void UOpenGridRadioSubsystem::NextStation()
{
    if (Stations.Num() > 0) ActiveStationIndex = (ActiveStationIndex + 1) % Stations.Num();
}

void UOpenGridRadioSubsystem::PrevStation()
{
    if (Stations.Num() > 0) ActiveStationIndex = (ActiveStationIndex + Stations.Num() - 1) % Stations.Num();
}

void UOpenGridRadioSubsystem::TickCrewChief(UOpenGridVehicleComponent* PlayerVehicle, float SimTimeSeconds,
                                            float RoadWaterMm, bool bSectorYellow, int32 PoliceHeatLevel,
                                            bool bBossWithin25m)
{
    if (PlayerVehicle)
    {
        rs::CrewChiefInput In{};
        In.sim_time_s = static_cast<double>(SimTimeSeconds);
        In.vehicle = PlayerVehicle->GetLastVehicleOutput();
        In.road_water_mm = static_cast<double>(RoadWaterMm);
        In.sector_yellow = bSectorYellow;
        In.police_heat_level = PoliceHeatLevel;
        In.boss_within_25m = bBossWithin25m;

        const rs::CrewCallout Call = CrewChief_.evaluate(In);
        if (Call.kind != rs::CalloutKind::None)
        {
            const FString Key = UTF8_TO_TCHAR(Call.key.c_str());
            const FString Text = UTF8_TO_TCHAR(Call.text.c_str());
            LastCalloutText = Text;
            DuckUntilTimeS_ = SimTimeSeconds + 3.2f;
            OnRadioCallout.Broadcast(Key, Text, Call.priority);
        }
    }
    const bool bDucking = (SimTimeSeconds < DuckUntilTimeS_);
    EffectiveMusicGain = bRadioMuted ? 0.0f : (bDucking ? 0.28f : 0.85f);
}
