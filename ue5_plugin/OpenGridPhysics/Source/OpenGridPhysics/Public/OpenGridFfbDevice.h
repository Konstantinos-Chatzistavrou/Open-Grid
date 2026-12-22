// Apache-2.0 — Native Win64 400 Hz DirectInput Force Feedback Driver & UE 5.8 Subsystem.
//
// Bridges UOpenGridVehicleComponent's 400 Hz kingpin tie-rod torque (`DirectDriveFfbNormalized`)
// straight to physical steering wheels (Logitech G29/G920/G923/Pro, Thrustmaster T300/T-GT/T818,
// Fanatec CSL DD/DD1/DD2, Moza R5/R9/R12/R21, Simucube 2, VRS, Asetek) via DirectInput 8
// GUID_ConstantForce on the X steering axis with:
//   - Windows autocenter spring disabled (pure physical pneumatic-trail & scrub-radius torque)
//   - Dedicated 400 Hz lock-free atomic torque update thread
//   - 150 ms deadman safety watchdog (zeros torque automatically on pause / alt-tab / hitch)
//   - Impact slew-rate limiter & Emergency Stop kill switch
//   - Safe no-op stub on non-Windows platforms (Linux dedicated server / macOS editor)
#pragma once

#include "CoreMinimal.h"
#include "Subsystems/GameInstanceSubsystem.h"

#include <atomic>
#include <memory>
#include <string>
#include <thread>

#include "OpenGridFfbDevice.generated.h"

class UOpenGridVehicleComponent;

/** Pure C++ Win64 DirectInput 8 Constant-Force 400 Hz output engine (owned by UOpenGridFfbSubsystem). */
class OPENGRIDPHYSICS_API FOpenGridDirectInputFfb
{
public:
    FOpenGridDirectInputFfb();
    ~FOpenGridDirectInputFfb();

    FOpenGridDirectInputFfb(const FOpenGridDirectInputFfb&) = delete;
    FOpenGridDirectInputFfb& operator=(const FOpenGridDirectInputFfb&) = delete;

    /** Acquire the first attached DirectInput Force Feedback steering wheel and start the 400 Hz worker thread. */
    bool Initialize(void* NativeWindowHandle = nullptr);

    /** Stop the worker thread, zero wheel torque, and release DirectInput handles cleanly. */
    void Shutdown();

    /** Lock-free normalized torque submission (-1.0 .. +1.0) callable from the 400 Hz async physics thread. */
    void SubmitTorqueNormalized(float TorqueNeg1To1);

    /** Master gain multiplier (0.0 .. 1.5; default 1.0) and invert-axis flag. */
    void SetGainAndInvert(float MasterGain, bool bInvertDirection);

    /** Max torque change rate per second (normalized units/s; e.g. 22.0 prevents violent wall-hit wrist snaps). */
    void SetSlewRateLimit(float MaxDeltaPerSecond);

    /** Safety Emergency Stop: immediately commands 0.0 torque until cleared. */
    void SetEmergencyStop(bool bStop);

    bool IsConnected() const { return bConnected_.load(std::memory_order_acquire); }
    bool IsEmergencyStopped() const { return bEmergencyStop_.load(std::memory_order_acquire); }
    float GetLastCommandedTorque() const { return LastAppliedTorque_.load(std::memory_order_relaxed); }
    std::string GetDeviceName() const;

private:
    void WorkerLoop();
    void ApplyConstantForceMagnitude(int32 MagnitudeNeg10000To10000);

    struct FPlatformImpl;
    std::unique_ptr<FPlatformImpl> Impl_;

    std::thread WorkerThread_;
    std::atomic<bool> bRunning_{false};
    std::atomic<bool> bConnected_{false};
    std::atomic<bool> bEmergencyStop_{false};
    std::atomic<float> TargetTorque_{0.0f};
    std::atomic<float> MasterGain_{1.0f};
    std::atomic<bool> bInvert_{false};
    std::atomic<float> SlewRateLimit_{26.0f};
    std::atomic<float> LastAppliedTorque_{0.0f};
    std::atomic<int64> LastSubmitMs_{0};
};

/**
 * UE 5.8 GameInstance Subsystem managing the physical steering wheel Force Feedback device.
 * Survives level transitions cleanly and zeroes wheel torque automatically on shutdown or pause.
 */
UCLASS()
class OPENGRIDPHYSICS_API UOpenGridFfbSubsystem : public UGameInstanceSubsystem
{
    GENERATED_BODY()

public:
    virtual void Initialize(FSubsystemCollectionBase& Collection) override;
    virtual void Deinitialize() override;

    UFUNCTION(BlueprintCallable, Category="OpenGrid|FFB")
    bool InitializeWheelDevice();

    UFUNCTION(BlueprintCallable, Category="OpenGrid|FFB")
    void ShutdownWheelDevice();

    UFUNCTION(BlueprintCallable, Category="OpenGrid|FFB")
    void SubmitNormalizedTorque(float TorqueNeg1To1);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|FFB")
    void ApplyVehicleFfb(UOpenGridVehicleComponent* Vehicle);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|FFB")
    void ConfigureFfb(float MasterGain = 1.0f, bool bInvertDirection = false, float SlewRateLimit = 26.0f);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|FFB")
    void SetEmergencyStop(bool bStop);

    UFUNCTION(BlueprintPure, Category="OpenGrid|FFB")
    bool IsWheelConnected() const;

    UFUNCTION(BlueprintPure, Category="OpenGrid|FFB")
    FString GetConnectedWheelName() const;

    UFUNCTION(BlueprintPure, Category="OpenGrid|FFB")
    float GetLastCommandedTorque() const;

    /** Direct C++ pointer for 400 Hz async physics callback submission without UObject overhead. */
    FOpenGridDirectInputFfb* GetNativeFfb() { return Ffb_.get(); }

private:
    std::unique_ptr<FOpenGridDirectInputFfb> Ffb_;
};
