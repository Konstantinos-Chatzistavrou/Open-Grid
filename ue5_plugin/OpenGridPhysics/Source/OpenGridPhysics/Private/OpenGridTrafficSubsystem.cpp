// Apache-2.0 — Unreal Engine 5.8 Reactive Civilian Traffic & Barrier-Safe Spectator Crowd Subsystem.
#include "OpenGridTrafficSubsystem.h"

#include "Misc/Paths.h"

THIRD_PARTY_INCLUDES_START
#include "rs/track_3d.hpp"
THIRD_PARTY_INCLUDES_END

#include <cmath>

namespace
{
constexpr double kRadToDegTraffic = 180.0 / 3.14159265358979323846;

inline rs::Vec3 UeCmToCoreM(const FVector& V)
{
    return { static_cast<double>(V.X) * 0.01, -static_cast<double>(V.Y) * 0.01, static_cast<double>(V.Z) * 0.01 };
}

inline FVector CoreMToUeCm(const rs::Vec3& V)
{
    return FVector(
        static_cast<float>(V.x * 100.0),
        static_cast<float>(-V.y * 100.0),
        static_cast<float>(V.z * 100.0));
}
}  // namespace

void UOpenGridTrafficSubsystem::Initialize(FSubsystemCollectionBase& Collection)
{
    Super::Initialize(Collection);
    Crowds_.clear();
}

void UOpenGridTrafficSubsystem::Deinitialize()
{
    Crowds_.clear();
    Super::Deinitialize();
}

FString UOpenGridTrafficSubsystem::ResolveDataPath(const FString& RelativePath)
{
    if (FPaths::FileExists(RelativePath)) return RelativePath;
    const FString InContent = FPaths::Combine(FPaths::ProjectContentDir(), TEXT("OpenGridData"), RelativePath);
    if (FPaths::FileExists(InContent)) return InContent;
    const FString InRepo = FPaths::Combine(FPaths::ProjectDir(), TEXT(".."), TEXT("data"), RelativePath);
    if (FPaths::FileExists(InRepo)) return FPaths::ConvertRelativePathToFull(InRepo);
    return RelativePath;
}

bool UOpenGridTrafficSubsystem::InitializeTrafficFromTrack3DFile(const FString& RelativeTrack3DPath,
                                                                 int32 VehicleCount,
                                                                 int32 LanesPerDirection,
                                                                 bool bBidirectional,
                                                                 bool bLeftHandDrive,
                                                                 float SpeedLimitKmh)
{
    const FString FullPath = ResolveDataPath(RelativeTrack3DPath);
    try
    {
        const rs::Track3D Track = rs::Track3D::load(TCHAR_TO_UTF8(*FullPath));
        rs::TrafficConfig Cfg;
        Cfg.vehicle_count = VehicleCount;
        Cfg.lanes_per_direction = LanesPerDirection;
        Cfg.bidirectional = bBidirectional;
        Cfg.left_hand_drive = bLeftHandDrive;
        Cfg.speed_limit_mps = static_cast<double>(SpeedLimitKmh) / 3.6;
        Traffic_.configure(Track.to_route(), Cfg);
        return !Traffic_.cars().empty();
    }
    catch (...)
    {
        return false;
    }
}

void UOpenGridTrafficSubsystem::StepTraffic(float DeltaSeconds,
                                            const FVector& PlayerLocationCm,
                                            const FVector& PlayerVelocityCmS,
                                            bool bPlayerActive,
                                            bool bPoliceSirenActive,
                                            const FVector& PoliceLocationCm,
                                            float SimTimeSec)
{
    rs::TrafficWorldStimulus Stim;
    Stim.player_pos = UeCmToCoreM(PlayerLocationCm);
    Stim.player_vel = UeCmToCoreM(PlayerVelocityCmS);
    Stim.player_active = bPlayerActive;
    Stim.police_siren_active = bPoliceSirenActive;
    Stim.police_pos = UeCmToCoreM(PoliceLocationCm);
    Stim.time_s = static_cast<double>(SimTimeSec);
    Traffic_.step(static_cast<double>(DeltaSeconds), Stim);
}

TArray<FOpenGridTrafficVehicleBP> UOpenGridTrafficSubsystem::GetTrafficVehicles() const
{
    TArray<FOpenGridTrafficVehicleBP> Out;
    const auto& Cars = Traffic_.cars();
    Out.Reserve(static_cast<int32>(Cars.size()));
    for (const rs::TrafficCarState& C : Cars)
    {
        FOpenGridTrafficVehicleBP Row;
        Row.VehicleId = C.id;
        Row.VehicleClass = static_cast<int32>(C.vehicle_class);
        const FRotator Rot(0.0f, static_cast<float>(-C.heading_rad * kRadToDegTraffic), 0.0f);
        Row.TransformCm = FTransform(Rot.Quaternion(), CoreMToUeCm(C.position), FVector::OneVector);
        Row.SpeedKmh = static_cast<float>(C.speed_mps * 3.6);
        Row.bBrakeLights = C.brake_lights;
        Row.bBlinkerLeft = C.blinker_left;
        Row.bBlinkerRight = C.blinker_right;
        Row.bHazardLights = C.hazard_lights;
        Row.bHighbeamFlash = C.highbeam_flash;
        Row.bHornActive = C.horn_active;
        Row.ReactionState = static_cast<int32>(C.reaction);
        Out.Add(Row);
    }
    return Out;
}

int32 UOpenGridTrafficSubsystem::GetActiveHornCount() const
{
    return Traffic_.active_horns_count();
}

void UOpenGridTrafficSubsystem::ClearCrowdZones()
{
    Crowds_.clear();
}

void UOpenGridTrafficSubsystem::AddSpectatorZoneCm(const FString& ZoneId,
                                                   int32 ZoneKind,
                                                   const FVector& CenterCm,
                                                   float RadiusM,
                                                   float GuardrailClearanceM,
                                                   int32 Headcount)
{
    rs::CrowdZoneSpec Spec;
    Spec.id = TCHAR_TO_UTF8(*ZoneId);
    Spec.kind = static_cast<rs::CrowdZoneKind>(FMath::Clamp(ZoneKind, 0, 3));
    Spec.center = UeCmToCoreM(CenterCm);
    Spec.radius_m = static_cast<double>(RadiusM);
    Spec.guardrail_clearance_m = static_cast<double>(GuardrailClearanceM);
    Spec.headcount = Headcount;
    Crowds_.add_zone(std::move(Spec));
}

void UOpenGridTrafficSubsystem::StepSpectatorCrowdsSimple(float DeltaSeconds,
                                                          const FVector& PlayerLocationCm,
                                                          float SpeedKmh,
                                                          float EngineRpm,
                                                          float MaxRpm,
                                                          float SideslipDeg,
                                                          bool bCloseOvertake,
                                                          bool bLapFinish)
{
    rs::CrowdCarStimulus Car;
    Car.position = UeCmToCoreM(PlayerLocationCm);
    Car.speed_mps = static_cast<double>(SpeedKmh) / 3.6;
    Car.rpm = static_cast<double>(EngineRpm);
    Car.max_rpm = static_cast<double>(MaxRpm);
    Car.sideslip_deg = static_cast<double>(SideslipDeg);
    Car.close_overtake = bCloseOvertake;
    Car.lap_finish = bLapFinish;
    Crowds_.step(static_cast<double>(DeltaSeconds), { Car });
}

TArray<FOpenGridCrowdZoneStateBP> UOpenGridTrafficSubsystem::GetCrowdZoneStates() const
{
    TArray<FOpenGridCrowdZoneStateBP> Out;
    for (const rs::CrowdZoneState& S : Crowds_.states())
    {
        FOpenGridCrowdZoneStateBP Row;
        Row.ZoneId = UTF8_TO_TCHAR(S.id.c_str());
        Row.ZoneKind = static_cast<int32>(S.kind);
        Row.CenterCm = CoreMToUeCm(S.center);
        Row.Headcount = S.headcount;
        Row.Excitement01 = static_cast<float>(S.excitement_01);
        Row.CheerGain01 = static_cast<float>(S.cheer_gain_01);
        Row.CameraFlashRateHz = static_cast<float>(S.camera_flash_rate_hz);
        Row.WaveIntensity01 = static_cast<float>(S.wave_intensity_01);
        Row.bFlagWaveActive = S.flag_wave_active;
        Out.Add(Row);
    }
    return Out;
}
