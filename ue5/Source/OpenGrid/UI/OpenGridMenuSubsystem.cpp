// Apache-2.0: see OpenGridMenuSubsystem.h
#include "OpenGridMenuSubsystem.h"

#include "Async/Async.h"
#include "Camera/CameraActor.h"
#include "Camera/CameraComponent.h"
#include "CollisionQueryParams.h"
#include "Engine/GameInstance.h"
#include "Engine/GameViewportClient.h"
#include "Engine/HitResult.h"
#include "Engine/Texture2D.h"
#include "Engine/World.h"
#include "GameFramework/GameUserSettings.h"
#include "GameFramework/PlayerController.h"
#include "HAL/PlatformApplicationMisc.h"
#include "HAL/PlatformProcess.h"
#include "HAL/PlatformTime.h"
#include "ImageCore.h"
#include "ImageUtils.h"
#include "Kismet/GameplayStatics.h"
#include "Kismet/KismetSystemLibrary.h"
#include "Misc/App.h"
#include "Misc/FileHelper.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"
#include "Modules/ModuleManager.h"
#include "OpenGridCarFiles.h"
#include "OpenGridCarPawn.h"
#include "OpenGridCloudSubsystem.h"
#include "OpenGridCustomizationComponent.h"
#include "OpenGridEngineSynthComponent.h"
#include "OpenGridOnlineSubsystem.h"
#include "OpenGridRaceSubsystem.h"
#include "OpenGridVehicleComponent.h"
#include "OpenGridWeatherSubsystem.h"
#include "SOpenGridMenu.h"
#include "Styling/SlateBrush.h"

DEFINE_LOG_CATEGORY_STATIC(LogOpenGridMenu, Log, All);

namespace OpenGridMenu
{
const FName PlayerId(TEXT("player"));
constexpr double PictureDelay = 0.12;           // a picture is loaded once the focus rests on its city
constexpr int32 PicturesKept = 6;               // about 8 MB each
constexpr double CarDelay = 0.15;

FString ToUnreal(const std::string& S) { return FString(UTF8_TO_TCHAR(S.c_str())); }
std::string FromUnreal(const FString& S) { return std::string(TCHAR_TO_UTF8(*S)); }

bool ReadFile(const FString& File, std::string& Out)
{
    TArray<uint8> Bytes;
    if (!FPaths::FileExists(File) || !FFileHelper::LoadFileToArray(Bytes, *File)) return false;
    Out.assign(reinterpret_cast<const char*>(Bytes.GetData()), static_cast<std::size_t>(Bytes.Num()));
    return true;
}
FString SaveFile() { return FPaths::ProjectSavedDir() / TEXT("OpenGrid/menu.json"); }
FString UiFile(const FString& Path) { return FPaths::ProjectContentDir() / TEXT("UI") / Path; }
/** staged data first, then the repository's own (in the editor) */
bool ReadData(const FString& Staged, const FString& InRepository, std::string& Out)
{
    return ReadFile(FPaths::ProjectContentDir() / TEXT("OpenGridData") / Staged, Out) || ReadFile(FPaths::ProjectDir() / TEXT("../data") / InRepository, Out);
}

FString CityPackage(const FString& City) { return TEXT("/Game/OpenGrid/Maps/L_") + City; }
FString CityOf(const FString& Package) { return Package.RightChop(CityPackage(FString()).Len()); }
FString CarBlueprint(const FString& Car) { return TEXT("/Game/OpenGrid/Blueprints/Cars/BP_Car_") + OpenGridCarFiles::AssetName(Car); }

constexpr float FrameLimits[] = {0.0f, 30.0f, 60.0f, 90.0f, 120.0f, 144.0f};

/** the car on the road at this place: the ground is looked for below it */
void PutOnRoad(AOpenGridCarPawn* Pawn, const FVector& Near, float Yaw)
{
    FHitResult Hit;
    const FCollisionQueryParams Ignore(SCENE_QUERY_STAT(OpenGridMenuGround), false, Pawn);
    const UWorld* World = Pawn->GetWorld();
    const bool bGround = World && World->LineTraceSingleByObjectType(Hit, Near + FVector(0.0f, 0.0f, 250.0f), Near - FVector(0.0f, 0.0f, 1500.0f), FCollisionObjectQueryParams(ECC_WorldStatic), Ignore);
    Pawn->PlaceAt((bGround ? FVector(Hit.Location) : Near) + FVector(0.0f, 0.0f, 80.0f), Yaw);
}
}  // namespace OpenGridMenu

// ---------------------------------------------------------------------------------------------------- what the screens ask for

class FOpenGridMenuHost final : public ogui::Host
{
public:
    explicit FOpenGridMenuHost(UOpenGridMenuSubsystem& InMenu) : M(InMenu) {}

    virtual float textWidth(ogui::Font Font, float Size, const std::string& Text) override
    {
        // the same few hundred texts every frame
        std::string Key = Text;
        Key += '\n';
        Key += static_cast<char>('A' + static_cast<int>(Font));
        Key += std::to_string(static_cast<int>(Size * 4.0f));
        const auto Found = Widths.find(Key);
        if (Found != Widths.end()) return Found->second;
        if (Widths.size() > 4000) Widths.clear();
        const float Width = OpenGridUiFonts::Width(Font, Size, Text);
        Widths[Key] = Width;
        return Width;
    }
    virtual PictureState pictureState(const std::string& Path) override
    {
        const FString Name = OpenGridMenu::ToUnreal(Path);
        const double Now = FPlatformTime::Seconds();
        UOpenGridMenuSubsystem::FPicture& P = M.Pictures.FindOrAdd(Name);
        if (Now - P.LastUsed > 0.25) P.Asked = Now;
        P.LastUsed = Now;
        if (P.Brush.IsValid()) return PictureState::Ready;
        if (!P.bLoading && !P.bMissing && Now - P.Asked >= OpenGridMenu::PictureDelay) M.LoadPicture(Name);
        return P.bMissing ? PictureState::Missing : PictureState::Waiting;
    }
    virtual bool readFile(const std::string& Path, std::string& Out) override { return OpenGridMenu::ReadFile(OpenGridMenu::UiFile(OpenGridMenu::ToUnreal(Path)), Out); }
    virtual void save(const std::string& Text) override
    {
        const FString File = OpenGridMenu::SaveFile();
        if (!FFileHelper::SaveStringToFile(OpenGridMenu::ToUnreal(Text), *File, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM))
        {
            UE_LOG(LogOpenGridMenu, Warning, TEXT("Could not write %s"), *File);
        }
    }

    virtual bool cityBuilt(const std::string& City) override { return Exists(OpenGridMenu::CityPackage(OpenGridMenu::ToUnreal(City))); }
    virtual bool carBuilt(const std::string& Car) override { return Exists(FString(TEXT("/Game/OpenGrid/Cars/")) + OpenGridMenu::ToUnreal(Car) + TEXT("/body")); }
    virtual bool partBuilt(const std::string& Car, const std::string& Key, const std::string& Part) override
    {
        if (Key == "fenders")       // the wide body is a shape of the body itself (UOpenGridCustomizationComponent::ApplyWidebodyMorphs)
        {
            const AOpenGridCarPawn* Pawn = M.Car();
            return Pawn && Pawn->DeformableBodyMeshAsset != nullptr;
        }
        const FString Id = OpenGridCarFiles::AssetName(OpenGridMenu::ToUnreal(Part) + (Key == "doors" ? TEXT("_L") : Key == "tyres" ? TEXT("_F") : TEXT("")));
        const FString Own = FString(TEXT("/Game/OpenGrid/Cars/")) + OpenGridMenu::ToUnreal(Car);
        for (const TCHAR* Folder : {TEXT("/Parts/"), TEXT("/Rims/")})
        {
            if (Exists(Own + Folder + Id) || Exists(FString(TEXT("/Game/OpenGrid/CarsShared")) + Folder + Id)) return true;
        }
        return false;
    }

    virtual void showCar(const ogui::CarInfo& Car, const std::string& Look) override
    {
        M.WantedCar = OpenGridMenu::ToUnreal(Car.id);
        M.WantedConfig = OpenGridMenu::ToUnreal(Car.config);
        M.WantedLook = OpenGridMenu::ToUnreal(Look);
        M.WantedSince = FPlatformTime::Seconds();
    }
    virtual void drive(const std::string& City) override { M.Later([this, City]() { M.StartCity(City, UOpenGridMenuSubsystem::EArrival::Drive); }); }
    virtual void race(const ogui::RaceSetup& Setup) override { M.Later([this, City = Setup.city]() { M.StartCity(City, UOpenGridMenuSubsystem::EArrival::Race); }); }
    virtual void resume() override { M.Later([this]() { M.CloseMenu(); }); }
    virtual void restart() override
    {
        M.Later([this]()
        {
            if (M.bRacing) { M.StartRace(); return; }
            M.BackToStart();
            M.CloseMenu();
        });
    }
    virtual void leave() override { M.Later([this]() { M.LeaveToMenu(); }); }
    virtual void quit() override { M.Later([this]() { UKismetSystemLibrary::QuitGame(M.GetGameInstance(), M.Player(), EQuitPreference::Quit, false); }); }
    virtual void openLink(const std::string& Url) override { FPlatformProcess::LaunchURL(*OpenGridMenu::ToUnreal(Url), nullptr, nullptr); }
    virtual void applyHelp(const ogui::DrivingHelp& Help) override
    {
        const AOpenGridCarPawn* Pawn = M.Car();
        if (!Pawn || !Pawn->Vehicle) return;
        Pawn->Vehicle->bAbs = Help.abs;
        Pawn->Vehicle->bTractionControl = Help.traction;
        Pawn->Vehicle->bStabilityControl = Help.stability;
        Pawn->Vehicle->bAutoGearbox = Help.automatic;
        Pawn->Vehicle->SteeringAssistMode = static_cast<EOpenGridSteeringAssistMode>(FMath::Clamp(Help.steering, 0, 2));
    }

    // ---- settings that Unreal keeps (GameUserSettings.ini)
    virtual std::vector<std::string> choices(const std::string& Id) override
    {
        if (Id == "quality")
        {
            std::vector<std::string> Names = {"Low", "Medium", "High", "Very high", "Film"};
            const UGameUserSettings* S = UGameUserSettings::GetGameUserSettings();
            if (S && S->GetOverallScalabilityLevel() < 0) Names.push_back(M.UiText("Mixed"));       // after "Measure now"
            return Names;
        }
        if (Id == "window") return {"Full screen", "Full screen, no border", "Window"};
        if (Id == "resolution")
        {
            std::vector<std::string> Names;
            for (const FIntPoint& R : Resolutions()) Names.push_back(std::to_string(R.X) + " x " + std::to_string(R.Y));
            return Names;
        }
        if (Id == "scale") return {"50 %", "60 %", "70 %", "80 %", "90 %", "100 %"};
        if (Id == "frames") return {"No limit", "30", "60", "90", "120", "144"};
        if (Id == "vsync") return {"Off", "On"};
        if (Id == "automatic") return {"Measure now"};
        return {};
    }
    virtual int choice(const std::string& Id) override
    {
        const UGameUserSettings* S = UGameUserSettings::GetGameUserSettings();
        if (!S) return 0;
        if (Id == "quality") { const int32 Level = S->GetOverallScalabilityLevel(); return Level < 0 ? 5 : FMath::Min(Level, 4); }
        if (Id == "window") return S->GetFullscreenMode() == EWindowMode::Fullscreen ? 0 : S->GetFullscreenMode() == EWindowMode::WindowedFullscreen ? 1 : 2;
        if (Id == "resolution")
        {
            const FIntPoint Now = S->GetScreenResolution();
            const TArray<FIntPoint>& All = Resolutions();
            for (int32 i = 0; i < All.Num(); ++i) if (All[i] == Now) return i;
            return 0;
        }
        if (Id == "scale")
        {
            float Share = 1.0f, Value = 100.0f, Lowest = 0.0f, Highest = 100.0f;
            S->GetResolutionScaleInformationEx(Share, Value, Lowest, Highest);
            return Value <= 0.0f ? 5 : FMath::Clamp(FMath::RoundToInt((Value - 50.0f) / 10.0f), 0, 5);
        }
        if (Id == "frames")
        {
            const float Limit = S->GetFrameRateLimit();
            for (int32 i = 0; i < 6; ++i) if (FMath::Abs(Limit - OpenGridMenu::FrameLimits[i]) < 0.5f) return i;
            return 0;
        }
        if (Id == "vsync") return S->IsVSyncEnabled() ? 1 : 0;
        return 0;
    }
    virtual void choose(const std::string& Id, int Index) override
    {
        if (Id == "volume") return;                 // the subsystem reads the two volumes every frame
        UGameUserSettings* S = UGameUserSettings::GetGameUserSettings();
        if (!S) return;
        if (Id == "quality") { if (Index < 5) S->SetOverallScalabilityLevel(Index); }
        else if (Id == "window") S->SetFullscreenMode(Index == 0 ? EWindowMode::Fullscreen : Index == 1 ? EWindowMode::WindowedFullscreen : EWindowMode::Windowed);
        else if (Id == "resolution") { if (Resolutions().IsValidIndex(Index)) S->SetScreenResolution(Resolutions()[Index]); }
        else if (Id == "scale") S->SetResolutionScaleValueEx(50.0f + 10.0f * static_cast<float>(FMath::Clamp(Index, 0, 5)));
        else if (Id == "frames") S->SetFrameRateLimit(OpenGridMenu::FrameLimits[FMath::Clamp(Index, 0, 5)]);
        else if (Id == "vsync") S->SetVSyncEnabled(Index == 1);
        else if (Id == "automatic") { S->RunHardwareBenchmark(); S->ApplyHardwareBenchmarkResults(); return; }
        else return;
        M.SettingsChanged = FPlatformTime::Seconds();       // applied when the player stops pressing: the window may flicker
    }

    // ---- online
    virtual void connectParty(const std::string& Address, const std::string& Name, const std::string& Password) override
    {
        UOpenGridOnlineSubsystem* Online = M.GetGameInstance()->GetSubsystem<UOpenGridOnlineSubsystem>();
        if (!Online) return;
        const ogui::Profile& P = M.Ui->profile();
        Party = ogui::PartyState();
        Party.link = ogui::PartyState::Link::Connecting;
        Party.city = P.city;
        M.PushParty();
        const FLinearColor Paint = OpenGridCarFiles::Color(OpenGridMenu::ToUnreal(ogui::Json::parse(M.Ui->look(P.car))["paint"].str("#ffffff")), FLinearColor::White);
        const FColor C = Paint.ToFColor(true);
        Online->ConnectPartyServer(OpenGridMenu::ToUnreal(Address), OpenGridMenu::ToUnreal(Name), OpenGridMenu::ToUnreal(P.car), (C.R << 16) | (C.G << 8) | C.B, OpenGridMenu::ToUnreal(P.city), OpenGridMenu::ToUnreal(Password));
    }
    virtual void leaveParty() override
    {
        Party = ogui::PartyState();
        if (UOpenGridOnlineSubsystem* Online = M.GetGameInstance()->GetSubsystem<UOpenGridOnlineSubsystem>()) Online->DisconnectPartyServer();
        M.PushParty();
    }
    virtual void signIn(const std::string& Email, const std::string& Password, const std::string& Code) override
    {
        UOpenGridCloudSubsystem* Cloud = M.GetGameInstance()->GetSubsystem<UOpenGridCloudSubsystem>();
        if (!Cloud) return;
        M.bSigningIn = true;
        M.PushAccount(M.UiText("Signing in"));
        Cloud->LoginEmail(OpenGridMenu::ToUnreal(Email), OpenGridMenu::ToUnreal(Password), OpenGridMenu::ToUnreal(Code));
    }
    virtual void signInWithCode(const std::string& Code) override
    {
        UOpenGridCloudSubsystem* Cloud = M.GetGameInstance()->GetSubsystem<UOpenGridCloudSubsystem>();
        if (!Cloud) return;
        M.bSigningIn = true;
        M.PushAccount(M.UiText("Signing in"));
        if (Cloud->RestoreRecoveryCode(OpenGridMenu::ToUnreal(Code))) return;      // the profile follows
        M.bSigningIn = false;
        M.PushAccount(M.UiText("That is not a recovery code."));
    }
    virtual void signOut() override
    {
        if (UOpenGridCloudSubsystem* Cloud = M.GetGameInstance()->GetSubsystem<UOpenGridCloudSubsystem>()) Cloud->SignOut();
        M.PushAccount(std::string());
    }
    virtual std::string clipboard() override
    {
        FString Text;
        FPlatformApplicationMisc::ClipboardPaste(Text);
        return OpenGridMenu::FromUnreal(Text);
    }

    ogui::PartyState Party;

private:
    bool Exists(const FString& Package)
    {
        if (const bool* Known = M.Built.Find(Package)) return *Known;
        const bool bThere = FPackageName::DoesPackageExist(Package);
        M.Built.Add(Package, bThere);
        return bThere;
    }
    const TArray<FIntPoint>& Resolutions()
    {
        if (Sizes.Num() == 0)
        {
            UKismetSystemLibrary::GetSupportedFullscreenResolutions(Sizes);
            const UGameUserSettings* S = UGameUserSettings::GetGameUserSettings();
            if (S && !Sizes.Contains(S->GetScreenResolution())) Sizes.Add(S->GetScreenResolution());
        }
        return Sizes;
    }

    UOpenGridMenuSubsystem& M;
    std::map<std::string, float> Widths;
    TArray<FIntPoint> Sizes;
};

// ---------------------------------------------------------------------------------------------------- start and end

bool UOpenGridMenuSubsystem::ShouldCreateSubsystem(UObject* Outer) const
{
    return !IsRunningDedicatedServer() && Super::ShouldCreateSubsystem(Outer);
}

void UOpenGridMenuSubsystem::Initialize(FSubsystemCollectionBase& Collection)
{
    Super::Initialize(Collection);
    Collection.InitializeDependency<UOpenGridOnlineSubsystem>();
    Collection.InitializeDependency<UOpenGridCloudSubsystem>();
    FModuleManager::Get().LoadModule(TEXT("ImageWrapper"));         // pictures are decoded on another thread, which must not load modules

    Host = MakeShared<FOpenGridMenuHost>(*this);
    Ui = MakeShared<ogui::Ui>(*Host);

    std::string Lists, Saved;
    if (!OpenGridMenu::ReadData(TEXT("ui/menu.json"), TEXT("ue5/ui_menu.json"), Lists))
    {
        UE_LOG(LogOpenGridMenu, Warning, TEXT("Menu lists not found: run `node tools/ue5/stage_ue5_data.mjs`"));
    }
    OpenGridMenu::ReadFile(OpenGridMenu::SaveFile(), Saved);
    if (!Ui->load(Lists, Saved)) UE_LOG(LogOpenGridMenu, Warning, TEXT("The menu lists could not be read"));

    if (UOpenGridOnlineSubsystem* Online = GetGameInstance()->GetSubsystem<UOpenGridOnlineSubsystem>())
    {
        Online->OnPartyServerConnected.AddDynamic(this, &UOpenGridMenuSubsystem::HandlePartyConnected);
        Online->OnPartyMessage.AddDynamic(this, &UOpenGridMenuSubsystem::HandlePartyMessage);
        Online->OnPartyServerClosed.AddDynamic(this, &UOpenGridMenuSubsystem::HandlePartyClosed);
    }
    if (UOpenGridCloudSubsystem* Cloud = GetGameInstance()->GetSubsystem<UOpenGridCloudSubsystem>())
    {
        Cloud->OnProfileLoaded.AddDynamic(this, &UOpenGridMenuSubsystem::HandleProfile);
        PushAccount(std::string());
    }
    Ticker = FTSTicker::GetCoreTicker().AddTicker(FTickerDelegate::CreateUObject(this, &UOpenGridMenuSubsystem::Tick), 0.0f);
}

void UOpenGridMenuSubsystem::Deinitialize()
{
    FTSTicker::RemoveTicker(Ticker);
    if (UGameViewportClient* Viewport = GetGameInstance()->GetGameViewportClient())
    {
        if (Widget.IsValid()) Viewport->RemoveViewportWidgetContent(Widget.ToSharedRef());
    }
    Frame = nullptr;
    Work.Reset();
    Widget.Reset();
    Ui.Reset();
    Host.Reset();
    Pictures.Reset();
    Textures.Reset();
    Super::Deinitialize();
}

APlayerController* UOpenGridMenuSubsystem::Player() const { return GetGameInstance()->GetFirstLocalPlayerController(); }
AOpenGridCarPawn* UOpenGridMenuSubsystem::Car() const
{
    const APlayerController* PC = Player();
    return PC ? Cast<AOpenGridCarPawn>(PC->GetPawn()) : nullptr;
}
std::string UOpenGridMenuSubsystem::UiText(const char* English) const { return Ui->tr(English); }
bool UOpenGridMenuSubsystem::IsMenuOpen() const { return Ui.IsValid() && Ui->visible(); }

void UOpenGridMenuSubsystem::LevelReady(UWorld* World, bool bWithMenu)
{
    if (!World || !Ui.IsValid()) return;
    Built.Reset();
    LoadedCity = nullptr;
    MenuCamera = nullptr;
    bRacing = false;
    bDriveWithoutMenu = false;
    WantedSince = -1.0;
    CityId = UGameplayStatics::GetCurrentLevelName(World, true);
    if (!CityId.RemoveFromStart(TEXT("L_"))) CityId.Reset();
    if (UOpenGridRaceSubsystem* Race = World->GetSubsystem<UOpenGridRaceSubsystem>()) Race->OnRaceFinished.AddUniqueDynamic(this, &UOpenGridMenuSubsystem::HandleRaceFinished);

    const EArrival Then = Arrival;
    Arrival = EArrival::None;
    TravelTo.Reset();
    Show();
    // the car and its controller are certain to be there one frame later
    Later([this, Then, bWithMenu]()
    {
        if (const AOpenGridCarPawn* Pawn = Car())
        {
            StartLocation = Pawn->GetActorLocation();
            StartYaw = static_cast<float>(Pawn->GetActorRotation().Yaw);
        }
        if (Then == EArrival::None && !bWithMenu)
        {
            bDriveWithoutMenu = true;
            CloseMenu();
            return;
        }
        if (Then == EArrival::None)
        {
            bInGame = false;
            Ui->open(ogui::Screen::Home);
            UpdateInput();
        }
        if (const ogui::CarInfo* Mine = Ui->car(Ui->profile().car))
        {
            WantedCar = OpenGridMenu::ToUnreal(Mine->id);
            WantedConfig = OpenGridMenu::ToUnreal(Mine->config);
            WantedLook = OpenGridMenu::ToUnreal(Ui->look(Mine->id));
            SwapCar();
        }
        if (Then == EArrival::Race) StartRace();
        else if (Then == EArrival::Drive) CloseMenu();
    });
}

// ---------------------------------------------------------------------------------------------------- every frame

void UOpenGridMenuSubsystem::BuildFrame(double Seconds, float Width, float Height)
{
    if (!Ui.IsValid() || Width < 1.0f || Height < 1.0f) return;
    Ui->setInGame(bInGame, bRacing);
    Frame = &Ui->frame(Seconds, Width, Height);
}

bool UOpenGridMenuSubsystem::Tick(float DeltaTime)
{
    if (!Ui.IsValid()) return false;
    const TArray<TFunction<void()>> Now = MoveTemp(Work);
    Work.Reset();
    for (const TFunction<void()>& Task : Now) Task();

    if (!TravelTo.IsEmpty()) UpdateLoading();
    UpdateInput();
    UpdateCar();
    UpdateCamera(DeltaTime);
    UpdateReadout();
    DropOldPictures();
    if (SettingsChanged > 0.0 && FPlatformTime::Seconds() - SettingsChanged > 0.6)
    {
        SettingsChanged = -1.0;
        if (UGameUserSettings* S = UGameUserSettings::GetGameUserSettings()) S->ApplySettings(false);      // also saves them
    }
    if (FApp::HasFocus()) FApp::SetVolumeMultiplier(static_cast<float>(Ui->profile().volume) / 10.0f);      // without the focus Unreal uses its own
    return true;
}

void UOpenGridMenuSubsystem::UpdateReadout()
{
    AOpenGridCarPawn* Pawn = Car();
    UWorld* World = GetGameInstance()->GetWorld();
    const UOpenGridRaceSubsystem* Race = World ? World->GetSubsystem<UOpenGridRaceSubsystem>() : nullptr;
    ogui::Readout R;
    if (Pawn && Pawn->Vehicle)
    {
        Pawn->bHeld = IsMenuOpen() || (bRacing && Race && Race->GetRaceState() == EOpenGridRaceState::Countdown);
        // quiet in the menu, as in the garage of the web game
        if (Pawn->EngineSynth) Pawn->EngineSynth->SetVolumeMultiplier(IsMenuOpen() ? 0.0f : static_cast<float>(Ui->profile().engineVolume) / 10.0f);
        R.shown = !bDriveWithoutMenu && Pawn->Vehicle->bCarLoaded;
        R.kmh = FMath::RoundToInt(FMath::Abs(Pawn->Vehicle->SpeedKmh));
        const int32 Gear = Pawn->Vehicle->CurrentGear;
        R.gear = Gear == 0 ? "R" : Gear == 1 ? "N" : std::to_string(Gear - 1);
    }
    FOpenGridRacerEntry Me;
    if (bRacing && Race && Race->GetRacerProgress(OpenGridMenu::PlayerId, Me))
    {
        R.racing = true;
        R.countdown = Race->GetRaceState() == EOpenGridRaceState::Countdown ? Race->GetCountdownRemainingSec() : 0.0f;
        R.time = Race->GetRaceElapsedTimeSec();
        R.laps = Race->GetTotalLaps();
        R.lap = FMath::Min(Me.CompletedLaps + 1, R.laps);
        R.last = Me.LastLapTimeSec;
        R.best = Me.BestLapTimeSec;
        if (Me.bDnf)
        {
            StopRace();
            Ui->toast(UiText("The race is over: the car stood still or lay on its roof for too long."), true);
        }
    }
    Ui->readout(R);
}

// ---------------------------------------------------------------------------------------------------- the window

void UOpenGridMenuSubsystem::Show()
{
    UGameViewportClient* Viewport = GetGameInstance()->GetGameViewportClient();
    if (!Viewport) return;
    if (Widget.IsValid()) Viewport->RemoveViewportWidgetContent(Widget.ToSharedRef());
    else SAssignNew(Widget, SOpenGridMenu, this);
    Viewport->AddViewportWidgetContent(Widget.ToSharedRef(), 50);
    bInputForMenu = !IsMenuOpen();      // the new level has a new player controller: set its input again
}

void UOpenGridMenuSubsystem::UpdateInput()
{
    APlayerController* PC = Player();
    if (!PC || !Widget.IsValid() || bInputForMenu == IsMenuOpen()) return;
    bInputForMenu = IsMenuOpen();
    if (bInputForMenu)
    {
        PC->FlushPressedKeys();
        FInputModeUIOnly Mode;
        Mode.SetWidgetToFocus(Widget);
        Mode.SetLockMouseToViewportBehavior(EMouseLockMode::DoNotLock);
        PC->SetInputMode(Mode);
    }
    else
    {
        PC->SetInputMode(FInputModeGameOnly());
    }
    PC->SetShowMouseCursor(bInputForMenu);
    Widget->SetVisibility(bInputForMenu ? EVisibility::Visible : EVisibility::HitTestInvisible);
    if (UWorld* World = PC->GetWorld()) UGameplayStatics::SetGamePaused(World, bInputForMenu && bInGame && TravelTo.IsEmpty());
}

void UOpenGridMenuSubsystem::TogglePause()
{
    if (!Ui.IsValid()) return;
    if (!IsMenuOpen())
    {
        bInGame = true;
        Ui->setInGame(true, bRacing);
        Ui->open(ogui::Screen::Pause);
    }
    else if (bInGame && TravelTo.IsEmpty()) Ui->open(ogui::Screen::None);
    UpdateInput();
}

void UOpenGridMenuSubsystem::CloseMenu()
{
    bInGame = true;
    Ui->open(ogui::Screen::None);
    UpdateInput();
}

void UOpenGridMenuSubsystem::LeaveToMenu()
{
    StopRace();
    BackToStart();
    bInGame = false;
    if (UWorld* World = GetGameInstance()->GetWorld()) UGameplayStatics::SetGamePaused(World, false);
    Ui->open(ogui::Screen::Home);
    UpdateInput();
}

/** In the menu a camera looks at the car from the front and leaves room for the texts on the left. */
void UOpenGridMenuSubsystem::UpdateCamera(float DeltaTime)
{
    APlayerController* PC = Player();
    AOpenGridCarPawn* Pawn = Car();
    if (!PC || !Pawn) return;
    if (!IsMenuOpen() || bInGame)
    {
        if (MenuCamera && PC->GetViewTarget() == MenuCamera) PC->SetViewTarget(Pawn);
        return;
    }
    UWorld* World = PC->GetWorld();
    if (!World) return;
    if (!MenuCamera)
    {
        MenuCamera = World->SpawnActor<ACameraActor>(Pawn->GetActorLocation(), FRotator::ZeroRotator);
        if (!MenuCamera) return;
        MenuCamera->GetCameraComponent()->SetFieldOfView(42.0f);
        MenuCamera->GetCameraComponent()->SetConstraintAspectRatio(false);
        CameraSide = 140.0f;
    }
    const bool bGarage = Ui->screen() == ogui::Screen::Garage;
    const float Side = bGarage ? 80.0f : 140.0f;
    CameraSide = Ui->profile().reduceMotion ? Side : FMath::FInterpTo(CameraSide, Side, DeltaTime, 5.0f);

    const FRotator Yaw(0.0f, Pawn->GetActorRotation().Yaw, 0.0f);
    const FVector Middle = Pawn->GetActorLocation();
    FVector Eye = Middle + Yaw.RotateVector(FVector(480.0f, 760.0f, 75.0f));
    FHitResult Hit;
    const FCollisionQueryParams Ignore(SCENE_QUERY_STAT(OpenGridMenuCamera), false, Pawn);
    if (World->LineTraceSingleByChannel(Hit, Middle + FVector(0.0f, 0.0f, 60.0f), Eye, ECC_Visibility, Ignore)) Eye = FVector(Hit.Location) + (Middle - FVector(Hit.Location)) * 0.08f;
    const FVector Ahead = (Middle - Eye).GetSafeNormal2D();
    const FVector Right(-Ahead.Y, Ahead.X, 0.0f);
    const FVector Target = Middle - Right * CameraSide + FVector(0.0f, 0.0f, bGarage ? -25.0f : 15.0f);
    MenuCamera->SetActorLocationAndRotation(Eye, (Target - Eye).Rotation());
    if (PC->GetViewTarget() != MenuCamera) PC->SetViewTarget(MenuCamera);
}

// ---------------------------------------------------------------------------------------------------- the car

void UOpenGridMenuSubsystem::UpdateCar()
{
    if (WantedSince < 0.0 || !TravelTo.IsEmpty()) return;
    AOpenGridCarPawn* Pawn = Car();
    if (!Pawn || !Pawn->Vehicle) return;
    if (OpenGridCarFiles::CarIdFromConfig(Pawn->Vehicle->CarConfigRelativePath) == WantedCar)
    {
        WantedSince = -1.0;
        DressCar(Pawn);
        return;
    }
    if (FPlatformTime::Seconds() - WantedSince < OpenGridMenu::CarDelay) return;       // the player is still browsing
    WantedSince = -1.0;
    const FString Package = OpenGridMenu::CarBlueprint(WantedCar);
    if (!FPackageName::DoesPackageExist(Package)) { SwapCar(); return; }
    LoadPackageAsync(Package, FLoadPackageAsyncDelegate::CreateWeakLambda(this, [this, Id = WantedCar](const FName&, UPackage*, EAsyncLoadingResult::Type)
    {
        Later([this, Id]() { if (Id == WantedCar && WantedSince < 0.0 && TravelTo.IsEmpty()) SwapCar(); });
    }));
}

void UOpenGridMenuSubsystem::SwapCar()
{
    WantedSince = -1.0;
    APlayerController* PC = Player();
    AOpenGridCarPawn* Old = Car();
    UWorld* World = PC ? PC->GetWorld() : nullptr;
    if (!World || !Old || WantedConfig.IsEmpty()) return;
    if (OpenGridCarFiles::CarIdFromConfig(Old->Vehicle->CarConfigRelativePath) == WantedCar) { DressCar(Old); return; }

    UClass* Class = AOpenGridCarPawn::StaticClass();        // without an imported body: the plain box with this car's figures
    const FString Package = OpenGridMenu::CarBlueprint(WantedCar);
    if (FPackageName::DoesPackageExist(Package))
    {
        const FString Name = Package + TEXT(".") + FPaths::GetBaseFilename(Package) + TEXT("_C");
        if (UClass* Own = LoadClass<AOpenGridCarPawn>(nullptr, *Name)) Class = Own;
    }
    const FVector At = (bInGame ? Old->GetActorLocation() : StartLocation) + FVector(0.0f, 0.0f, 15.0f);
    const FTransform Place(FRotator(0.0f, bInGame ? Old->GetActorRotation().Yaw : StartYaw, 0.0f), At);
    PC->UnPossess();
    Old->Destroy();
    AOpenGridCarPawn* Pawn = World->SpawnActorDeferred<AOpenGridCarPawn>(Class, Place, nullptr, nullptr, ESpawnActorCollisionHandlingMethod::AlwaysSpawn);
    if (!Pawn)
    {
        UE_LOG(LogOpenGridMenu, Error, TEXT("Could not create the car %s"), *WantedCar);
        return;
    }
    Pawn->Vehicle->CarConfigRelativePath = WantedConfig;
    Pawn->bHeld = IsMenuOpen();
    Pawn->FinishSpawning(Place);
    PC->Possess(Pawn);
    DressCar(Pawn);
}

void UOpenGridMenuSubsystem::DressCar(AOpenGridCarPawn* Pawn)
{
    Pawn->bShowDebugHud = false;        // the menu shows speed and gear itself
    if (Pawn->Customization && !WantedLook.IsEmpty()) Pawn->Customization->ApplyLookFromJson(WantedLook);
    Host->applyHelp(Ui->profile().help);
}

void UOpenGridMenuSubsystem::BackToStart()
{
    if (AOpenGridCarPawn* Pawn = Car()) OpenGridMenu::PutOnRoad(Pawn, StartLocation, StartYaw);
}

// ---------------------------------------------------------------------------------------------------- cities

void UOpenGridMenuSubsystem::StartCity(const std::string& City, EArrival Then)
{
    const FString Id = OpenGridMenu::ToUnreal(City);
    if (Id == CityId || !Host->cityBuilt(City))         // here already, or a level that is not in this version: drive where we are
    {
        if (Then == EArrival::Race) { StartRace(); return; }
        StopRace();
        CloseMenu();
        return;
    }
    StopRace();
    TravelTo = OpenGridMenu::CityPackage(Id);
    Arrival = Then;
    NextLoadCheck = 0.0;
    Ui->loading(City, 0.0f);
    if (UWorld* World = GetGameInstance()->GetWorld()) UGameplayStatics::SetGamePaused(World, false);
    UpdateInput();
    LoadPackageAsync(TravelTo, FLoadPackageAsyncDelegate::CreateUObject(this, &UOpenGridMenuSubsystem::OnCityLoaded));
}

void UOpenGridMenuSubsystem::UpdateLoading()
{
    const double Now = FPlatformTime::Seconds();
    if (Now < NextLoadCheck || LoadedCity) return;
    NextLoadCheck = Now + 0.2;
    const float Percent = GetAsyncLoadPercentage(FName(*TravelTo));     // below zero: not started or done
    if (Percent >= 0.0f) Ui->loading(OpenGridMenu::FromUnreal(OpenGridMenu::CityOf(TravelTo)), Percent * 0.0095f);
}

void UOpenGridMenuSubsystem::OnCityLoaded(const FName& PackageName, UPackage* Package, EAsyncLoadingResult::Type Result)
{
    if (TravelTo.IsEmpty() || PackageName != FName(*TravelTo)) return;
    if (Result != EAsyncLoadingResult::Succeeded || !Package)
    {
        UE_LOG(LogOpenGridMenu, Error, TEXT("Could not load %s"), *TravelTo);
        TravelTo.Reset();
        Arrival = EArrival::None;
        bInGame = false;
        Ui->open(ogui::Screen::Home);
        Ui->toast(UiText("The city could not be loaded."), true);
        return;
    }
    LoadedCity = Package;
    // one more frame, so that the loading screen shows the whole city while the level is put together
    Ui->loading(OpenGridMenu::FromUnreal(OpenGridMenu::CityOf(TravelTo)), 1.0f);
    Later([this]() { Later([this]() { EnterCity(); }); });
}

void UOpenGridMenuSubsystem::EnterCity()
{
    if (!TravelTo.IsEmpty()) UGameplayStatics::OpenLevel(GetGameInstance(), FName(*TravelTo));      // LevelReady goes on from here
}

// ---------------------------------------------------------------------------------------------------- races

void UOpenGridMenuSubsystem::StartRace()
{
    UWorld* World = GetGameInstance()->GetWorld();
    UOpenGridRaceSubsystem* Race = World ? World->GetSubsystem<UOpenGridRaceSubsystem>() : nullptr;
    AOpenGridCarPawn* Pawn = Car();
    if (!Race || !Pawn) return;
    ogui::RaceSetup& Setup = Ui->profile().race;

    std::string File;
    const FString Name = FString(TEXT("tracks/")) + OpenGridMenu::ToUnreal(Setup.city) + TEXT("_route.json");
    ogui::Json Route;
    if (OpenGridMenu::ReadData(Name, Name, File)) Route = ogui::Json::parse(File);
    const ogui::Json& Samples = Route["samples"];
    const int32 Count = static_cast<int32>(Samples.size());
    if (Count < 20)
    {
        StopRace();
        CloseMenu();
        Ui->toast(UiText("The route of this city is missing."), true);
        return;
    }
    // the core's metres (x, y, z up, right-handed) to Unreal's centimetres (y the other way)
    const auto Gate = [&Samples](int32 Index)
    {
        const ogui::Json& P = Samples.at(static_cast<std::size_t>(Index));
        FOpenGridCheckpoint C;
        C.Location = FVector(P["x"].num() * 100.0, P["y"].num() * -100.0, P["z"].num() * 100.0);
        C.Forward = FRotator(0.0f, FMath::RadiansToDegrees(-P["heading"].num()), 0.0f).Vector();
        C.RadiusCm = static_cast<float>(FMath::Max(1200.0, (P["width_left"].num(6.0) + P["width_right"].num(6.0)) * 50.0 + 400.0));
        return C;
    };
    const bool bClosed = Route["closed"].truth(true);
    const FOpenGridCheckpoint Start = Gate(0);
    TArray<FOpenGridCheckpoint> Gates;
    Gates.Add(bClosed ? Start : Gate(Count - 1));       // gate 0 ends a lap; on a route from A to B that is B
    for (int32 i = 5; i < Count - 4; i += 5) Gates.Add(Gate(i));
    if (!bClosed) Setup.laps = 1;

    if (UOpenGridWeatherSubsystem* Weather = World->GetSubsystem<UOpenGridWeatherSubsystem>())
    {
        Weather->ConfigureWeather(static_cast<EOpenGridWeatherPreset>(FMath::Clamp(Setup.weather, 0, 5)));
    }
    OpenGridMenu::PutOnRoad(Pawn, Start.Location, static_cast<float>(Start.Forward.Rotation().Yaw));
    Race->StopRace();
    Race->ClearRacers();
    Race->ConfigureRace(Gates, Setup.laps, false, false);
    Race->RegisterRacer(OpenGridMenu::PlayerId, OpenGridMenu::ToUnreal(Ui->profile().name), Pawn, false, 1);
    Race->StartRace(static_cast<float>(FMath::Max(1, Setup.countdown)));
    bRacing = true;
    bDriveWithoutMenu = false;
    Pawn->bShowDebugHud = false;
    CloseMenu();
}

void UOpenGridMenuSubsystem::StopRace()
{
    if (!bRacing) return;
    bRacing = false;
    UWorld* World = GetGameInstance()->GetWorld();
    if (UOpenGridRaceSubsystem* Race = World ? World->GetSubsystem<UOpenGridRaceSubsystem>() : nullptr) Race->StopRace();
}

void UOpenGridMenuSubsystem::HandleRaceFinished(FName RacerId, int32 FinalPosition, float FinishTimeSec)
{
    if (!bRacing || RacerId != OpenGridMenu::PlayerId) return;
    // the race subsystem is still in the middle of its work: read the result afterwards
    Later([this, FinalPosition, FinishTimeSec]()
    {
        UWorld* World = GetGameInstance()->GetWorld();
        const UOpenGridRaceSubsystem* Race = World ? World->GetSubsystem<UOpenGridRaceSubsystem>() : nullptr;
        if (!bRacing || !Race) return;
        const ogui::DrivingHelp& Help = Ui->profile().help;
        const int32 Off = (Help.abs ? 0 : 1) + (Help.traction ? 0 : 1) + (Help.stability ? 0 : 1) + (Help.steering == 0 ? 1 : 0);
        ogui::RaceResult Result;
        Result.place = FinalPosition;
        Result.seconds = FinishTimeSec;
        for (const FOpenGridRacerEntry& R : Race->GetStandings())
        {
            const bool bMe = R.RacerId == OpenGridMenu::PlayerId;
            if (bMe) Result.bestLap = R.BestLapTimeSec;
            Result.rows.push_back({OpenGridMenu::FromUnreal(R.DisplayName), R.FinishTimeSec, R.BestLapTimeSec, R.bFinished, bMe});
        }
        Result.xp = Race->ComputeRaceReward(OpenGridMenu::PlayerId, false, Off, !Help.automatic, false).TotalXp;
        Result.credits = Result.xp * 16;            // web/src/career.ts: what a race without other players pays
        StopRace();
        bInGame = false;
        Ui->results(Result);
        UpdateInput();
    });
}

// ---------------------------------------------------------------------------------------------------- pictures

const FSlateBrush* UOpenGridMenuSubsystem::FindPicture(const std::string& Path) const
{
    const FPicture* P = Pictures.Find(OpenGridMenu::ToUnreal(Path));
    return P ? P->Brush.Get() : nullptr;
}

/** read and decoded on another thread, so that the list of cities does not stutter */
void UOpenGridMenuSubsystem::LoadPicture(const FString& Path)
{
    FPicture& P = Pictures.FindOrAdd(Path);
    const FString File = OpenGridMenu::UiFile(Path);
    if (!FPaths::FileExists(File)) { P.bMissing = true; return; }
    P.bLoading = true;
    TWeakObjectPtr<UOpenGridMenuSubsystem> Weak(this);
    AsyncTask(ENamedThreads::AnyBackgroundThreadNormalTask, [Weak, Path, File]()
    {
        const TSharedPtr<FImage> Image = MakeShared<FImage>();
        const bool bRead = FImageUtils::LoadImage(*File, *Image);
        AsyncTask(ENamedThreads::GameThread, [Weak, Path, Image, bRead]()
        {
            UOpenGridMenuSubsystem* Self = Weak.Get();
            FPicture* Entry = Self ? Self->Pictures.Find(Path) : nullptr;
            if (!Entry) return;
            Entry->bLoading = false;
            UTexture2D* Texture = bRead ? FImageUtils::CreateTexture2DFromImage(*Image) : nullptr;
            if (!Texture)
            {
                Entry->bMissing = true;
                UE_LOG(LogOpenGridMenu, Warning, TEXT("Could not read the picture %s"), *Path);
                return;
            }
            Self->Textures.Add(Path, Texture);
            Entry->Brush = MakeShared<FSlateBrush>();
            Entry->Brush->DrawAs = ESlateBrushDrawType::Image;
            Entry->Brush->SetResourceObject(Texture);
            Entry->Brush->SetImageSize(FVector2f(static_cast<float>(Texture->GetSizeX()), static_cast<float>(Texture->GetSizeY())));
        });
    });
}

void UOpenGridMenuSubsystem::DropOldPictures()
{
    while (Textures.Num() > OpenGridMenu::PicturesKept)
    {
        FString Oldest;
        double Since = FPlatformTime::Seconds() - 1.0;      // never one that is on the screen
        for (const TPair<FString, FPicture>& Entry : Pictures)
        {
            if (Entry.Value.Brush.IsValid() && Entry.Value.LastUsed < Since) { Since = Entry.Value.LastUsed; Oldest = Entry.Key; }
        }
        if (Oldest.IsEmpty()) return;
        Pictures.Remove(Oldest);
        Textures.Remove(Oldest);
    }
}

// ---------------------------------------------------------------------------------------------------- party and account

void UOpenGridMenuSubsystem::PushParty() { if (Ui.IsValid() && Host.IsValid()) Ui->party(Host->Party); }

void UOpenGridMenuSubsystem::HandlePartyConnected(bool bSuccess, const FString& Url)
{
    if (!Host.IsValid() || Host->Party.link == ogui::PartyState::Link::Off) return;
    if (!bSuccess) Host->Party.link = ogui::PartyState::Link::Lost;        // a success counts once the room has sent its list
    PushParty();
}

void UOpenGridMenuSubsystem::HandlePartyMessage(const FString& MessageType, const FString& RawJson)
{
    if (!Host.IsValid() || Host->Party.link == ogui::PartyState::Link::Off) return;
    ogui::PartyState& Party = Host->Party;
    if (MessageType == TEXT("bye"))
    {
        Party.link = ogui::PartyState::Link::Lost;
        Party.note = UiText("The room refused: wrong password, or it is full.");
        PushParty();
        return;
    }
    if (MessageType != TEXT("lobby")) return;
    const UOpenGridOnlineSubsystem* Online = GetGameInstance()->GetSubsystem<UOpenGridOnlineSubsystem>();
    const std::string MyId = Online ? OpenGridMenu::FromUnreal(Online->PartyAssignedId) : std::string();
    const ogui::Json Message = ogui::Json::parse(OpenGridMenu::FromUnreal(RawJson));
    Party.link = ogui::PartyState::Link::On;
    Party.note.clear();
    Party.members.clear();
    bool bSomebodyLeads = false, bILead = false;
    for (const ogui::Json& Entry : Message["members"].items)
    {
        ogui::PartyMember Member;
        Member.name = Entry["name"].str("?");
        const ogui::CarInfo* Info = Ui->car(Entry["car"].str());
        Member.car = Info ? Info->name : Entry["car"].str();
        Member.leader = Entry["host"].truth();
        Member.ready = Entry["ready"].truth();
        Member.you = !MyId.empty() && Entry["id"].str() == MyId;
        bSomebodyLeads = bSomebodyLeads || Member.leader;
        bILead = bILead || (Member.leader && Member.you);
        if (Member.leader && Entry.has("city")) Party.city = Entry["city"].str();
        Party.members.push_back(Member);
    }
    Party.leader = bILead || !bSomebodyLeads;           // a room server has no leader: everybody chooses for themselves
    PushParty();
}

void UOpenGridMenuSubsystem::HandlePartyClosed(int32 StatusCode, const FString& Reason)
{
    if (!Host.IsValid() || Host->Party.link == ogui::PartyState::Link::Off) return;     // we left ourselves
    Host->Party.link = ogui::PartyState::Link::Lost;
    Host->Party.members.clear();
    if (Host->Party.note.empty()) Host->Party.note = UiText("The room closed the connection.");
    PushParty();
}

void UOpenGridMenuSubsystem::HandleProfile(bool bSuccess, const FOpenGridCloudProfile& Profile)
{
    const bool bFailed = bSigningIn && !bSuccess;
    bSigningIn = false;
    PushAccount(bFailed ? UiText("Signing in did not work. Check the e-mail, password and code.") : std::string());
}

void UOpenGridMenuSubsystem::PushAccount(const std::string& Message)
{
    const UOpenGridCloudSubsystem* Cloud = GetGameInstance()->GetSubsystem<UOpenGridCloudSubsystem>();
    if (!Cloud || !Ui.IsValid()) return;
    const FOpenGridCloudProfile& P = Cloud->CurrentProfile;
    ogui::Account A;
    A.signedIn = P.bSignedIn && !P.Username.IsEmpty();
    A.name = OpenGridMenu::FromUnreal(P.Username);
    A.licence = OpenGridMenu::FromUnreal(P.LicenseClass);
    A.xp = P.Xp;
    A.credits = P.Credits;
    A.rating = P.DriverRating;
    A.safety = P.SafetyRating;
    Ui->account(A, Message);
}
