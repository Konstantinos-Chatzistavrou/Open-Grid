// Apache-2.0 — OpenGrid UE 5.8 Tactical Police Pursuit Subsystem implementation.
#include "OpenGridPoliceSubsystem.h"

#include "rs/ue5_bridge.hpp"
#include <string>

bool UOpenGridPoliceSubsystem::ConfigureRouteFromJson(const FString& RouteJson, float SpeedLimitKmh, int32 MaxCameras)
{
    try
    {
        const std::string Raw(TCHAR_TO_UTF8(*RouteJson));
        Route_ = rs::Route::parse(Raw);
        bHasRoute_ = !Route_.samples().empty();
        if (bHasRoute_)
        {
            Cops_.place_rare_speed_cameras(Route_, static_cast<double>(SpeedLimitKmh) / 3.6, FMath::Max(1, MaxCameras));
        }
        return bHasRoute_;
    }
    catch (...)
    {
        bHasRoute_ = false;
        return false;
    }
}

void UOpenGridPoliceSubsystem::SpawnPursuit(const FVector& PlayerPosCm, const FVector& PlayerVelCms,
                                            float PlayerHeadingDeg, int32 Heat)
{
    if (!bHasRoute_) return;
    rs::CopTargetState Tgt{};
    Tgt.position = rs::ue5::pos_from_ue({PlayerPosCm.X, PlayerPosCm.Y, PlayerPosCm.Z});
    Tgt.velocity = rs::ue5::vel_from_ue({PlayerVelCms.X, PlayerVelCms.Y, PlayerVelCms.Z});
    Tgt.speed_ms = rs::length(Tgt.velocity);
    Tgt.heading_rad = -static_cast<double>(PlayerHeadingDeg) * (rs::kPi / 180.0);
    const rs::Route::Projection Proj = Route_.project(Tgt.position);
    Tgt.route_s = Proj.s;
    Tgt.lateral_m = Proj.lateral;
    Cops_.spawn_pursuit_behind(Route_, Tgt, FMath::Clamp(Heat, 1, 5));
    SyncSnapshot();
}

void UOpenGridPoliceSubsystem::StepPursuit(float DeltaSeconds, const FVector& PlayerPosCm, const FVector& PlayerVelCms,
                                           float PlayerHeadingDeg, bool bCheckSpeedCameras)
{
    if (!bHasRoute_ || DeltaSeconds <= 0.0f) return;
    rs::CopTargetState Tgt{};
    Tgt.position = rs::ue5::pos_from_ue({PlayerPosCm.X, PlayerPosCm.Y, PlayerPosCm.Z});
    Tgt.velocity = rs::ue5::vel_from_ue({PlayerVelCms.X, PlayerVelCms.Y, PlayerVelCms.Z});
    Tgt.speed_ms = rs::length(Tgt.velocity);
    Tgt.heading_rad = -static_cast<double>(PlayerHeadingDeg) * (rs::kPi / 180.0);
    const rs::Route::Projection Proj = Route_.project(Tgt.position);
    Tgt.route_s = Proj.s;
    Tgt.lateral_m = Proj.lateral;

    const double Dt = FMath::Clamp(static_cast<double>(DeltaSeconds), 1.0 / 400.0, 0.05);
    if (bCheckSpeedCameras)
    {
        Cops_.check_speed_cameras(Route_, Tgt, 5.0, Dt);
    }
    Cops_.update(Route_, Tgt, FMath::Max(1, Cops_.heat_level()), true, true, false, Dt);
    SyncSnapshot();
}

void UOpenGridPoliceSubsystem::BreakOffPursuit()
{
    Cops_.break_off();
    SyncSnapshot();
}

void UOpenGridPoliceSubsystem::SyncSnapshot()
{
    Phase = static_cast<EOpenGridPursuitPhase>(static_cast<uint8>(Cops_.pursuit_phase()));
    HeatLevel = Cops_.heat_level();

    const auto& Units = Cops_.units();
    CopUnits.SetNum(static_cast<int32>(Units.size()));
    for (int32 i = 0; i < CopUnits.Num(); ++i)
    {
        const rs::CopUnit& U = Units[static_cast<std::size_t>(i)];
        FOpenGridCopUnitState& Out = CopUnits[i];
        Out.Role = static_cast<int32>(U.role);
        Out.bActive = U.active;
        Out.bHasVisual = U.has_visual;
        Out.bCrashed = U.crashed;
        const auto P = rs::ue5::pos_to_ue(U.position);
        const auto Q = rs::ue5::quat_to_ue(U.orientation);
        const auto V = rs::ue5::vel_to_ue(U.velocity);
        Out.PositionCm = FVector(P.x, P.y, P.z);
        Out.Orientation = FQuat(Q.x, Q.y, Q.z, Q.w);
        Out.VelocityCms = FVector(V.x, V.y, V.z);
        Out.SpeedKmh = static_cast<float>(U.speed_ms * 3.6);
        Out.CornerGripFactor = static_cast<float>(U.corner_grip_factor);
        Out.bPitContactTriggered = U.pit_contact_triggered;
    }

    const auto& Rb = Cops_.roadblock();
    bRoadblockActive = Rb.active;
    const auto A = rs::ue5::pos_to_ue(Rb.cruiser_positions[0]);
    const auto B = rs::ue5::pos_to_ue(Rb.cruiser_positions[1]);
    RoadblockCruiserACm = FVector(A.x, A.y, A.z);
    RoadblockCruiserBCm = FVector(B.x, B.y, B.z);
}
