// Apache-2.0 — OpenGrid UE 5.8 Apex Neural Driver v2, Race Strategy, Nemesis Profiler & Steward Subsystem implementation.
#include "OpenGridApexAiSubsystem.h"

#include <string>

bool UOpenGridApexAiSubsystem::LoadApexAiPolicyJson(const FString& PolicyJson)
{
    const std::string Raw(TCHAR_TO_UTF8(*PolicyJson));
    return ApexPolicy_.parse_json(Raw);
}

FOpenGridApexAiAction UOpenGridApexAiSubsystem::InferApexAi26(const TArray<float>& Obs26) const
{
    FOpenGridApexAiAction Out{};
    if (!ApexPolicy_.is_loaded() || Obs26.Num() < rs::kApexObsDim) return Out;

    rs::ApexObs Obs{};
    for (int i = 0; i < rs::kApexObsDim; ++i)
    {
        Obs[static_cast<std::size_t>(i)] = static_cast<double>(Obs26[i]);
    }
    const rs::NeuralAction Act = ApexPolicy_.infer(Obs);
    Out.Steer = static_cast<float>(Act.steer);
    Out.Throttle = static_cast<float>(Act.throttle);
    Out.Brake = static_cast<float>(Act.brake);
    return Out;
}

FOpenGridStrategyResult UOpenGridApexAiSubsystem::EvaluateRaceStrategy(
    int32 CurrentLap, int32 TotalLaps, float CurrentFuelL, float AvgFuelPerLapL,
    float MaxTyreWear01, float WearPerLap01, int32 CurrentCompound, float RoadWaterMm,
    float GapAheadS, bool bRivalBehindJustPitted, bool bWeatherBoxNow, int32 WeatherBestCompound) const
{
    rs::AIRaceStrategyInput In{};
    In.current_lap = CurrentLap;
    In.total_laps = TotalLaps;
    In.current_fuel_l = static_cast<double>(CurrentFuelL);
    In.avg_fuel_per_lap_l = static_cast<double>(AvgFuelPerLapL);
    In.max_tyre_wear_01 = static_cast<double>(MaxTyreWear01);
    In.wear_per_lap_01 = static_cast<double>(WearPerLap01);
    In.current_compound = static_cast<rs::TyreCompoundKind>(FMath::Clamp(CurrentCompound, 0, 4));
    In.road_water_mm = static_cast<double>(RoadWaterMm);
    In.gap_to_car_ahead_s = static_cast<double>(GapAheadS);
    In.rival_behind_just_pitted = bRivalBehindJustPitted;
    In.has_weather_advice = bWeatherBoxNow;
    In.weather_advice.box_now = bWeatherBoxNow;
    In.weather_advice.current_best = static_cast<rs::RecommendedTyreCompound>(FMath::Clamp(WeatherBestCompound, 0, 2));

    const rs::AIRaceStrategyOutput Res = Strategy_.evaluate(In, PitEngine_);
    FOpenGridStrategyResult Out{};
    Out.CallKind = static_cast<int32>(Res.call);
    Out.TargetCompound = static_cast<int32>(Res.target_compound);
    Out.PaceMultiplier = static_cast<float>(Res.pace_multiplier);
    Out.LiftAndCoast = static_cast<float>(Res.lift_and_coast_01);
    Out.bBoxThisLap = Res.box_this_lap;
    return Out;
}

void UOpenGridApexAiSubsystem::ObservePlayerBattle(
    bool bDivebombedInside, bool bBrakedDeepWide, float SideContactKj,
    bool bWetTrack, float PlayerWetPaceRatio)
{
    Profiler_.observe_interaction(
        bDivebombedInside, bBrakedDeepWide, static_cast<double>(SideContactKj),
        bWetTrack, static_cast<double>(PlayerWetPaceRatio));
}

FOpenGridNemesisPlan UOpenGridApexAiSubsystem::GetNemesisCounterPlan() const
{
    const rs::NemesisCounterPlan Plan = Profiler_.build_counter_plan();
    FOpenGridNemesisPlan Out{};
    Out.bActive = Plan.active;
    Out.EarlyDefendBonusM = static_cast<float>(Plan.early_defend_bonus_m);
    Out.SwitchbackPreference = static_cast<float>(Plan.switchback_preference);
    Out.SideClearanceBonusM = static_cast<float>(Plan.side_clearance_bonus_m);
    Out.WetPushBonus = static_cast<float>(Plan.wet_push_bonus);
    return Out;
}

FOpenGridStewardVerdict UOpenGridApexAiSubsystem::EvaluateContactFault(
    float TrackSA, float TrackSB, float SpeedMsA, float SpeedMsB,
    float BrakeA, float BrakeB, float ThrottleA, float ThrottleB,
    float SteerRadA, float SteerRadB, float TrackCurvature,
    float LatA, float LatB, float RoadHalfWidthM,
    bool bRejoiningA, bool bRejoiningB, bool bOverlapAtTurnInA, bool bOverlapAtTurnInB,
    bool bHasCarAheadA, bool bHasCarAheadB, float ImpactEnergyKj) const
{
    rs::CarCollisionTelemetry A{};
    A.driver_id = "CarA";
    A.track_s_m = static_cast<double>(TrackSA);
    A.vel = {static_cast<double>(SpeedMsA), 0.0, 0.0};
    A.brake_01 = static_cast<double>(BrakeA);
    A.throttle_01 = static_cast<double>(ThrottleA);
    A.steer_rad = static_cast<double>(SteerRadA);
    A.rejoining_track = bRejoiningA;
    A.track_curvature = static_cast<double>(TrackCurvature);
    A.on_open_straight = (std::abs(A.track_curvature) < 0.002);
    A.lateral_offset_m = static_cast<double>(LatA);
    A.road_half_width_m = static_cast<double>(RoadHalfWidthM);
    A.has_car_ahead = bHasCarAheadA;
    A.established_overlap_at_turn_in = bOverlapAtTurnInA;

    rs::CarCollisionTelemetry B{};
    B.driver_id = "CarB";
    B.track_s_m = static_cast<double>(TrackSB);
    B.vel = {static_cast<double>(SpeedMsB), 0.0, 0.0};
    B.brake_01 = static_cast<double>(BrakeB);
    B.throttle_01 = static_cast<double>(ThrottleB);
    B.steer_rad = static_cast<double>(SteerRadB);
    B.rejoining_track = bRejoiningB;
    B.track_curvature = static_cast<double>(TrackCurvature);
    B.on_open_straight = (std::abs(B.track_curvature) < 0.002);
    B.lateral_offset_m = static_cast<double>(LatB);
    B.road_half_width_m = static_cast<double>(RoadHalfWidthM);
    B.has_car_ahead = bHasCarAheadB;
    B.established_overlap_at_turn_in = bOverlapAtTurnInB;

    const rs::CollisionFaultVerdict V = rs::evaluate_collision_fault(A, B, static_cast<double>(ImpactEnergyKj));
    FOpenGridStewardVerdict Out{};
    Out.IncidentA = static_cast<int32>(V.incident_a);
    Out.IncidentB = static_cast<int32>(V.incident_b);
    Out.PointsA = V.points_a;
    Out.PointsB = V.points_b;
    Out.PenaltyA = static_cast<int32>(V.penalty_a);
    Out.PenaltyB = static_cast<int32>(V.penalty_b);
    Out.bAutoProtestA = V.auto_flag_protest_a;
    Out.bAutoProtestB = V.auto_flag_protest_b;
    Out.Reason = UTF8_TO_TCHAR(V.reason.c_str());
    return Out;
}

void UOpenGridApexAiSubsystem::ObserveCornerTelemetry(float RouteSM, float RouteLengthM, float LateralM, float HalfWidthM,
                                                     float SideslipRad, bool bAbsOrLockup, float DeltaSeconds)
{
    CornerMemory_.observe(static_cast<double>(RouteSM), static_cast<double>(RouteLengthM),
                          static_cast<double>(LateralM), static_cast<double>(HalfWidthM),
                          static_cast<double>(SideslipRad), bAbsOrLockup, static_cast<double>(DeltaSeconds));
}

float UOpenGridApexAiSubsystem::GetLearnedCornerSpeedMultiplier(float RouteSM, float RouteLengthM) const
{
    return static_cast<float>(CornerMemory_.speed_multiplier_at(static_cast<double>(RouteSM), static_cast<double>(RouteLengthM)));
}

void UOpenGridApexAiSubsystem::EvaluateFlagAndDamage(int32 ActiveFlag, float FcyLimitMps, float LeaderLatM,
                                                    float SuspDmg01, float AeroDmg01, float Puncture01, float EngineDmg01,
                                                    float WidthLeftM, float WidthRightM,
                                                    bool& bOutNoOvertake, bool& bOutBlueYield, bool& bOutBoxRepair,
                                                    float& OutSpeedCapMps, float& OutCornerGripScale) const
{
    rs::FlagAndDamageInput In{};
    In.active_flag = static_cast<rs::RaceFlag>(FMath::Clamp(ActiveFlag, 0, 8));
    In.fcy_speed_limit_mps = static_cast<double>(FcyLimitMps);
    In.leader_lateral_m = static_cast<double>(LeaderLatM);
    In.suspension_damage_01 = static_cast<double>(SuspDmg01);
    In.aero_damage_01 = static_cast<double>(AeroDmg01);
    In.tyre_puncture_severity = static_cast<double>(Puncture01);
    In.engine_damage_01 = static_cast<double>(EngineDmg01);
    const rs::FlagAndDamageDirective Dir =
        rs::RaceFlagAndDamageAdapter::evaluate(In, static_cast<double>(WidthLeftM), static_cast<double>(WidthRightM));
    bOutNoOvertake = Dir.no_overtake;
    bOutBlueYield = Dir.blue_flag_yielding;
    bOutBoxRepair = Dir.box_for_repairs;
    OutSpeedCapMps = static_cast<float>(Dir.speed_cap_mps);
    OutCornerGripScale = static_cast<float>(Dir.corner_grip_scale);
}
