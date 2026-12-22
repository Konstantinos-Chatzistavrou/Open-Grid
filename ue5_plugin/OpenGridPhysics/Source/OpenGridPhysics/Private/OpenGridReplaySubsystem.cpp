// Apache-2.0 — Unreal Engine 5.8 Replay, Ghost & Photo Mode World Subsystem implementation.
#include "OpenGridReplaySubsystem.h"

#include <algorithm>
#include <cmath>

namespace
{
constexpr double kRadToDeg = 180.0 / 3.14159265358979323846;

// Right-handed core meters (X fwd, Y left, Z up) <-> UE 5.8 left-handed cm (X fwd, Y right, Z up)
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

inline rs::Quat UeQuatToCore(const FQuat& Q)
{
    return rs::Quat{ static_cast<double>(Q.W), -static_cast<double>(Q.X), static_cast<double>(Q.Y), -static_cast<double>(Q.Z) }.normalized();
}

inline FQuat CoreQuatToUe(const rs::Quat& Q)
{
    return FQuat(
        static_cast<float>(-Q.x),
        static_cast<float>(Q.y),
        static_cast<float>(-Q.z),
        static_cast<float>(Q.w)).GetNormalized();
}
}  // namespace

void UOpenGridReplaySubsystem::Initialize(FSubsystemCollectionBase& Collection)
{
    Super::Initialize(Collection);
    Session_.reset();
    bRecording_ = false;
    bPlayingBack_ = false;
    bPhotoMode_ = false;
    PlaybackTimeSec_ = 0.0f;
    PlaybackRate_ = 1.0f;
}

void UOpenGridReplaySubsystem::Deinitialize()
{
    bRecording_ = false;
    bPlayingBack_ = false;
    bPhotoMode_ = false;
    Session_.reset();
    Super::Deinitialize();
}

void UOpenGridReplaySubsystem::StartRecording(const FString& TrackId, const FString& WeatherPreset, float SampleRateHz)
{
    Session_.reset(TCHAR_TO_UTF8(*TrackId), TCHAR_TO_UTF8(*WeatherPreset), static_cast<double>(SampleRateHz));
    bRecording_ = true;
    bPlayingBack_ = false;
    PlaybackTimeSec_ = 0.0f;
}

void UOpenGridReplaySubsystem::StopRecording()
{
    bRecording_ = false;
}

int32 UOpenGridReplaySubsystem::RegisterReplayCar(const FString& CarId, const FString& DriverName)
{
    return Session_.register_car(TCHAR_TO_UTF8(*CarId), TCHAR_TO_UTF8(*DriverName));
}

bool UOpenGridReplaySubsystem::RecordCarTransform(int32 CarIndex,
                                                  float TimeSec,
                                                  const FTransform& CarTransformCm,
                                                  const FVector& VelocityCmS,
                                                  float Steer,
                                                  float Throttle,
                                                  float Brake,
                                                  float EngineRpm,
                                                  int32 Gear,
                                                  int32 Lap,
                                                  float LapTimeSec)
{
    if (!bRecording_) return false;
    rs::ReplayCarFrame Frame;
    Frame.car_index = CarIndex;
    Frame.time_s = static_cast<double>(TimeSec);
    Frame.pos = UeCmToCoreM(CarTransformCm.GetLocation());
    Frame.vel = UeCmToCoreM(VelocityCmS);
    Frame.ori = UeQuatToCore(CarTransformCm.GetRotation());
    Frame.speed_mps = std::sqrt(Frame.vel.x * Frame.vel.x + Frame.vel.y * Frame.vel.y + Frame.vel.z * Frame.vel.z);
    Frame.steer = static_cast<double>(Steer);
    Frame.throttle = static_cast<double>(Throttle);
    Frame.brake = static_cast<double>(Brake);
    Frame.rpm = static_cast<double>(EngineRpm);
    Frame.gear = Gear;
    Frame.lap = Lap;
    Frame.lap_time_s = static_cast<double>(LapTimeSec);
    return Session_.record_frame(Frame);
}

void UOpenGridReplaySubsystem::StartPlayback(float StartTimeSec, float PlaybackRate)
{
    bRecording_ = false;
    bPlayingBack_ = true;
    PlaybackRate_ = FMath::Clamp(PlaybackRate, -4.0f, 8.0f);
    ScrubToTime(StartTimeSec);
}

void UOpenGridReplaySubsystem::StopPlayback()
{
    bPlayingBack_ = false;
}

void UOpenGridReplaySubsystem::SetPlaybackRate(float Rate)
{
    PlaybackRate_ = FMath::Clamp(Rate, -4.0f, 8.0f);
}

void UOpenGridReplaySubsystem::ScrubToTime(float TimeSec)
{
    const float Start = static_cast<float>(Session_.start_time_s());
    const float End = static_cast<float>(Session_.end_time_s());
    PlaybackTimeSec_ = End > Start ? FMath::Clamp(TimeSec, Start, End) : Start;
}

float UOpenGridReplaySubsystem::AdvancePlayback(float DeltaSeconds)
{
    if (bPlayingBack_ && !bPhotoMode_)
    {
        ScrubToTime(PlaybackTimeSec_ + DeltaSeconds * PlaybackRate_);
    }
    return PlaybackTimeSec_;
}

FOpenGridReplaySampleBP UOpenGridReplaySubsystem::SampleCarAtTime(int32 CarIndex, float TimeSec) const
{
    FOpenGridReplaySampleBP Out;
    rs::ReplayCarFrame Frame;
    if (!Session_.sample_car_at(CarIndex, static_cast<double>(TimeSec), Frame))
    {
        return Out;
    }

    Out.bValid = true;
    Out.TimeSec = static_cast<float>(Frame.time_s);
    Out.CarTransformCm = FTransform(CoreQuatToUe(Frame.ori), CoreMToUeCm(Frame.pos), FVector::OneVector);
    Out.SpeedKmh = static_cast<float>(Frame.speed_mps * 3.6);
    Out.Steer = static_cast<float>(Frame.steer);
    Out.Throttle = static_cast<float>(Frame.throttle);
    Out.Brake = static_cast<float>(Frame.brake);
    Out.EngineRpm = static_cast<float>(Frame.rpm);
    Out.Gear = Frame.gear;
    Out.Lap = Frame.lap;
    Out.WheelSpinDeg.Reserve(4);
    Out.WheelSteerDeg.Reserve(4);
    Out.SuspCompressionCm.Reserve(4);
    for (int i = 0; i < 4; ++i)
    {
        Out.WheelSpinDeg.Add(static_cast<float>(Frame.wheel_spin_rad[i] * kRadToDeg));
        Out.WheelSteerDeg.Add(static_cast<float>(-Frame.wheel_steer_rad[i] * kRadToDeg));
        Out.SuspCompressionCm.Add(static_cast<float>(Frame.susp_compression_m[i] * 100.0));
    }
    return Out;
}

float UOpenGridReplaySubsystem::GetReplayDurationSec() const
{
    return static_cast<float>(Session_.duration_s());
}

bool UOpenGridReplaySubsystem::SaveReplayToFile(const FString& FilePath) const
{
    return Session_.save_file(TCHAR_TO_UTF8(*FilePath));
}

bool UOpenGridReplaySubsystem::LoadReplayFromFile(const FString& FilePath)
{
    try
    {
        Session_ = rs::ReplaySession::load_file(TCHAR_TO_UTF8(*FilePath));
        bRecording_ = false;
        PlaybackTimeSec_ = static_cast<float>(Session_.start_time_s());
        return true;
    }
    catch (...)
    {
        return false;
    }
}

bool UOpenGridReplaySubsystem::SaveGhostLapToFile(int32 CarIndex, const FString& FilePath, int32 TargetLap) const
{
    const rs::ReplaySession Ghost = Session_.extract_ghost_lap(CarIndex, TargetLap);
    return Ghost.total_frame_count() > 0 && Ghost.save_file(TCHAR_TO_UTF8(*FilePath));
}

bool UOpenGridReplaySubsystem::ExportCarReplayToMotecLd(int32 CarIndex, const FString& BasePathWithoutExtension) const
{
    return Session_.export_motec_ld(CarIndex, TCHAR_TO_UTF8(*BasePathWithoutExtension));
}

void UOpenGridReplaySubsystem::SetPhotoModeActive(bool bActive)
{
    bPhotoMode_ = bActive;
}

FOpenGridPhotoCameraPoseBP UOpenGridReplaySubsystem::ComputePhotoCameraPose(
    int32 TargetCarIndex,
    float TimeSec,
    const FOpenGridPhotoModeSettingsBP& Settings) const
{
    FOpenGridPhotoCameraPoseBP Out;
    rs::ReplayCarFrame Frame;
    if (!Session_.sample_car_at(TargetCarIndex, static_cast<double>(TimeSec), Frame))
    {
        return Out;
    }

    rs::PhotoModeSettings Native;
    Native.orbit_yaw_deg = Settings.OrbitYawDeg;
    Native.orbit_pitch_deg = Settings.OrbitPitchDeg;
    Native.distance_m = Settings.DistanceM;
    Native.height_offset_m = Settings.HeightOffsetM;
    Native.lateral_offset_m = Settings.LateralOffsetM;
    Native.fov_deg = Settings.FovDeg;
    Native.roll_deg = Settings.RollDeg;
    Native.aperture_fstop = Settings.ApertureFStop;
    Native.shutter_speed_s = Settings.ShutterSpeedSec;
    Native.track_car_yaw = Settings.bTrackCarYaw;

    const rs::PhotoCameraPose Pose = rs::ReplaySession::compute_photo_camera(Frame, Native);
    const FVector CamLoc = CoreMToUeCm(Pose.position);
    const FVector LookLoc = CoreMToUeCm(Pose.look_at);
    FRotator LookRot = (LookLoc - CamLoc).GetSafeNormal().Rotation();
    LookRot.Roll = static_cast<float>(Pose.roll_deg);

    Out.CameraTransformCm = FTransform(LookRot.Quaternion(), CamLoc, FVector::OneVector);
    Out.FovDeg = static_cast<float>(Pose.fov_deg);
    Out.ApertureFStop = static_cast<float>(Pose.aperture_fstop);
    Out.FocusDistanceCm = static_cast<float>(Pose.focus_distance_m * 100.0);
    return Out;
}
