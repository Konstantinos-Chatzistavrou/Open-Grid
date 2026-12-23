// Apache-2.0: the menu of the game. It holds ogui::Ui (screens and focus, without engine types), shows it in the window with
// SOpenGridMenu, and does what the screens ask for: cars, cities, races, settings, network (docs/ue5_ui.md).
#pragma once

#include "Containers/Ticker.h"
#include "CoreMinimal.h"
#include "OpenGridCloudSubsystem.h"
#include "Subsystems/GameInstanceSubsystem.h"
#include "UObject/UObjectGlobals.h"

#include <string>
#include <vector>

#include "OpenGridMenuSubsystem.generated.h"

class AActor;
class ACameraActor;
class AOpenGridCarPawn;
class APlayerController;
class FOpenGridMenuHost;
class SOpenGridMenu;
class UTexture2D;
struct FSlateBrush;

namespace ogui
{
class Ui;
struct DrawCmd;
}

UCLASS()
class OPENGRID_API UOpenGridMenuSubsystem : public UGameInstanceSubsystem
{
    GENERATED_BODY()

public:
    virtual bool ShouldCreateSubsystem(UObject* Outer) const override;
    virtual void Initialize(FSubsystemCollectionBase& Collection) override;
    virtual void Deinitialize() override;

    /** The game mode calls this when a level is ready to play. bWithMenu = false: straight into the car, as before the menu. */
    void LevelReady(UWorld* World, bool bWithMenu);

    /** Escape, P or the menu button while driving: pause, or back to driving */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Menu")
    void TogglePause();

    UFUNCTION(BlueprintPure, Category="OpenGrid|Menu")
    bool IsMenuOpen() const;

    // ---- for SOpenGridMenu
    ogui::Ui* GetUi() const { return Ui.Get(); }
    const std::vector<ogui::DrawCmd>* GetFrame() const { return Frame; }
    void BuildFrame(double Seconds, float Width, float Height);
    const FSlateBrush* FindPicture(const std::string& Path) const;

private:
    friend class FOpenGridMenuHost;

    enum class EArrival : uint8 { None, Drive, Race };

    /** a picture below Content/UI that is on the graphics card or on its way there */
    struct FPicture
    {
        TSharedPtr<FSlateBrush> Brush;
        double LastUsed = 0.0;
        double Asked = 0.0;
        bool bLoading = false;
        bool bMissing = false;
    };

    bool Tick(float DeltaTime);
    void Later(TFunction<void()> Task) { Work.Add(MoveTemp(Task)); }

    APlayerController* Player() const;
    AOpenGridCarPawn* Car() const;
    std::string UiText(const char* English) const;

    void Show();                        // the widget in the window
    void UpdateInput();                 // who gets the keys: the menu or the car
    void CloseMenu();
    void UpdateCamera(float DeltaTime);
    void UpdateCar();
    void UpdateReadout();
    void SwapCar();
    void DressCar(AOpenGridCarPawn* Pawn);

    void StartCity(const std::string& City, EArrival Then);
    void UpdateLoading();
    void EnterCity();
    void OnCityLoaded(const FName& PackageName, UPackage* Package, EAsyncLoadingResult::Type Result);
    void StartRace();
    void StopRace();
    void BackToStart();
    void LeaveToMenu();

    void LoadPicture(const FString& Path);
    void DropOldPictures();

    void PushParty();
    void PushAccount(const std::string& Message);

    UFUNCTION()
    void HandleRaceFinished(FName RacerId, int32 FinalPosition, float FinishTimeSec);
    UFUNCTION()
    void HandlePartyConnected(bool bSuccess, const FString& Url);
    UFUNCTION()
    void HandlePartyMessage(const FString& MessageType, const FString& RawJson);
    UFUNCTION()
    void HandlePartyClosed(int32 StatusCode, const FString& Reason);
    UFUNCTION()
    void HandleProfile(bool bSuccess, const FOpenGridCloudProfile& Profile);

    TSharedPtr<FOpenGridMenuHost> Host;
    TSharedPtr<ogui::Ui> Ui;
    TSharedPtr<SOpenGridMenu> Widget;
    const std::vector<ogui::DrawCmd>* Frame = nullptr;
    FTSTicker::FDelegateHandle Ticker;
    TArray<TFunction<void()>> Work;    // what a screen asked for; done after the frame is built, not in the middle of it

    UPROPERTY(Transient)
    TMap<FString, TObjectPtr<UTexture2D>> Textures;
    TMap<FString, FPicture> Pictures;

    UPROPERTY(Transient)
    TObjectPtr<ACameraActor> MenuCamera;

    /** the level that is being loaded, so that it is not thrown away before the game travels to it */
    UPROPERTY(Transient)
    TObjectPtr<UObject> LoadedCity;

    FString CityId;                     // of the level we are in; empty in any other level
    FString TravelTo;
    EArrival Arrival = EArrival::None;
    double NextLoadCheck = 0.0;
    bool bInputForMenu = false;
    bool bRacing = false;
    bool bInGame = false;               // the player is driving, or has paused
    bool bDriveWithoutMenu = false;
    FVector StartLocation = FVector::ZeroVector;
    float StartYaw = 0.0f;
    float CameraSide = 0.0f;

    FString WantedCar, WantedConfig, WantedLook;
    double WantedSince = -1.0;          // below zero: the car on the road is the one the player chose

    TMap<FString, bool> Built;          // which packages exist; asked once per level
    double SettingsChanged = -1.0;
    bool bSigningIn = false;
};
