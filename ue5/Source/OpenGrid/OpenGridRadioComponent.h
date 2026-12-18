// Apache-2.0 — OpenGrid UE 5.8 Multi-Station Copyright-Free Car Radio Component.
// Consumes DT_RadioCatalog (generated from data/radio.json by tools/ue5/export_radio_for_ue.mjs)
// and drives a UE 5.8 UAudioComponent for seamless in-car / garage playback.
#pragma once

#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "OpenGridDataTables.h"
#include "OpenGridRadioComponent.generated.h"

class UAudioComponent;
class UDataTable;
class USoundBase;

DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FOnOpenGridRadioChanged, const FOpenGridRadioTrackRow&, ActiveTrack);

UCLASS(ClassGroup = (OpenGrid), meta = (BlueprintSpawnableComponent))
class OPENGRID_API UOpenGridRadioComponent : public UActorComponent
{
	GENERATED_BODY()

public:
	UOpenGridRadioComponent();

	/** DataTable populated from data/ue5/radio_catalog_dt.csv (FOpenGridRadioTrackRow). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "OpenGrid|Radio")
	TObjectPtr<UDataTable> RadioCatalog = nullptr;

	/** Target UAudioComponent (auto-created on owner if left null). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "OpenGrid|Radio")
	TObjectPtr<UAudioComponent> AudioComponent = nullptr;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "OpenGrid|Radio", meta = (ClampMin = "0.0", ClampMax = "1.0"))
	float Volume = 0.55f;

	UPROPERTY(BlueprintReadOnly, Category = "OpenGrid|Radio")
	bool bMuted = false;

	UPROPERTY(BlueprintReadOnly, Category = "OpenGrid|Radio")
	FName ActiveStationId = NAME_None;

	UPROPERTY(BlueprintReadOnly, Category = "OpenGrid|Radio")
	int32 ActiveTrackIndex = 0;

	UPROPERTY(BlueprintAssignable, Category = "OpenGrid|Radio")
	FOnOpenGridRadioChanged OnRadioChanged;

	UFUNCTION(BlueprintCallable, Category = "OpenGrid|Radio")
	void SetStation(FName StationId);

	UFUNCTION(BlueprintCallable, Category = "OpenGrid|Radio")
	void NextStation();

	UFUNCTION(BlueprintCallable, Category = "OpenGrid|Radio")
	void PrevStation();

	UFUNCTION(BlueprintCallable, Category = "OpenGrid|Radio")
	void NextTrack();

	UFUNCTION(BlueprintCallable, Category = "OpenGrid|Radio")
	void SetMuted(bool bInMuted);

	UFUNCTION(BlueprintCallable, Category = "OpenGrid|Radio")
	void ToggleMute();

	UFUNCTION(BlueprintCallable, Category = "OpenGrid|Radio")
	void SetVolume(float InVolume);

	UFUNCTION(BlueprintPure, Category = "OpenGrid|Radio")
	bool GetCurrentTrack(FOpenGridRadioTrackRow& OutTrack) const;

protected:
	virtual void BeginPlay() override;

private:
	void RebuildIndex();
	void PlayCurrentSelection();

	TArray<FName> StationOrder;
	TMap<FName, TArray<FOpenGridRadioTrackRow>> TracksByStation;
};
