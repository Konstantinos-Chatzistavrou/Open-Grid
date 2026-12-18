// Apache-2.0 — OpenGrid UE 5.8 Multi-Station Copyright-Free Car Radio Component.
#include "OpenGridRadioComponent.h"

#include "Components/AudioComponent.h"
#include "Engine/DataTable.h"
#include "Sound/SoundBase.h"

UOpenGridRadioComponent::UOpenGridRadioComponent()
{
	PrimaryComponentTick.bCanEverTick = false;
}

void UOpenGridRadioComponent::BeginPlay()
{
	Super::BeginPlay();

	if (!AudioComponent && GetOwner())
	{
		AudioComponent = NewObject<UAudioComponent>(GetOwner(), TEXT("OpenGridRadioAudio"));
		if (AudioComponent)
		{
			AudioComponent->bAutoActivate = false;
			AudioComponent->bIsUISound = true;
			AudioComponent->RegisterComponent();
		}
	}

	RebuildIndex();
	if (ActiveStationId.IsNone() && StationOrder.Num() > 0)
	{
		ActiveStationId = StationOrder[0];
	}
	PlayCurrentSelection();
}

void UOpenGridRadioComponent::RebuildIndex()
{
	StationOrder.Reset();
	TracksByStation.Reset();
	if (!RadioCatalog) return;

	TArray<FOpenGridRadioTrackRow*> AllRows;
	RadioCatalog->GetAllRows<FOpenGridRadioTrackRow>(TEXT("OpenGridRadio"), AllRows);
	for (const FOpenGridRadioTrackRow* Row : AllRows)
	{
		if (!Row || Row->StationId.IsNone()) continue;
		if (!TracksByStation.Contains(Row->StationId))
		{
			StationOrder.Add(Row->StationId);
		}
		TracksByStation.FindOrAdd(Row->StationId).Add(*Row);
	}
	for (auto& Pair : TracksByStation)
	{
		Pair.Value.Sort([](const FOpenGridRadioTrackRow& A, const FOpenGridRadioTrackRow& B) {
			return A.TrackIndex < B.TrackIndex;
		});
	}
}

void UOpenGridRadioComponent::SetStation(FName StationId)
{
	if (StationId.IsNone() || StationId == FName(TEXT("off")))
	{
		ActiveStationId = FName(TEXT("off"));
		if (AudioComponent) AudioComponent->Stop();
		return;
	}
	if (!TracksByStation.Contains(StationId)) return;
	ActiveStationId = StationId;
	ActiveTrackIndex = 0;
	PlayCurrentSelection();
}

void UOpenGridRadioComponent::NextStation()
{
	if (StationOrder.Num() == 0) return;
	const int32 CurIdx = StationOrder.IndexOfByKey(ActiveStationId);
	if (CurIdx == INDEX_NONE)
	{
		SetStation(StationOrder[0]);
	}
	else if (CurIdx + 1 >= StationOrder.Num())
	{
		SetStation(FName(TEXT("off")));
	}
	else
	{
		SetStation(StationOrder[CurIdx + 1]);
	}
}

void UOpenGridRadioComponent::PrevStation()
{
	if (StationOrder.Num() == 0) return;
	const int32 CurIdx = StationOrder.IndexOfByKey(ActiveStationId);
	if (CurIdx <= 0)
	{
		SetStation(StationOrder.Last());
	}
	else
	{
		SetStation(StationOrder[CurIdx - 1]);
	}
}

void UOpenGridRadioComponent::NextTrack()
{
	const TArray<FOpenGridRadioTrackRow>* Tracks = TracksByStation.Find(ActiveStationId);
	if (!Tracks || Tracks->Num() == 0) return;
	ActiveTrackIndex = (ActiveTrackIndex + 1) % Tracks->Num();
	PlayCurrentSelection();
}

void UOpenGridRadioComponent::SetMuted(bool bInMuted)
{
	bMuted = bInMuted;
	if (AudioComponent)
	{
		AudioComponent->SetVolumeMultiplier(bMuted ? 0.0f : Volume);
	}
}

void UOpenGridRadioComponent::ToggleMute()
{
	SetMuted(!bMuted);
}

void UOpenGridRadioComponent::SetVolume(float InVolume)
{
	Volume = FMath::Clamp(InVolume, 0.0f, 1.0f);
	if (AudioComponent && !bMuted)
	{
		AudioComponent->SetVolumeMultiplier(Volume);
	}
}

bool UOpenGridRadioComponent::GetCurrentTrack(FOpenGridRadioTrackRow& OutTrack) const
{
	const TArray<FOpenGridRadioTrackRow>* Tracks = TracksByStation.Find(ActiveStationId);
	if (!Tracks || !Tracks->IsValidIndex(ActiveTrackIndex)) return false;
	OutTrack = (*Tracks)[ActiveTrackIndex];
	return true;
}

void UOpenGridRadioComponent::PlayCurrentSelection()
{
	FOpenGridRadioTrackRow Row;
	if (!GetCurrentTrack(Row)) return;

	OnRadioChanged.Broadcast(Row);

	if (!AudioComponent || Row.SoundAssetPath.IsEmpty()) return;
	if (USoundBase* Sound = LoadObject<USoundBase>(nullptr, *Row.SoundAssetPath))
	{
		AudioComponent->SetSound(Sound);
		AudioComponent->SetVolumeMultiplier(bMuted ? 0.0f : Volume);
		AudioComponent->Play(0.0f);
	}
}
