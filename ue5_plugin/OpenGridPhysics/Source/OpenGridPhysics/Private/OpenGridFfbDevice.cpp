// Apache-2.0 — Native Win64 400 Hz DirectInput Force Feedback Driver & UE 5.8 Subsystem implementation.
#include "OpenGridFfbDevice.h"
#include "OpenGridVehicleComponent.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <mutex>

#if PLATFORM_WINDOWS
#include "Windows/AllowWindowsPlatformTypes.h"
#ifndef DIRECTINPUT_VERSION
#define DIRECTINPUT_VERSION 0x0800
#endif
#include <dinput.h>
#include "Windows/HideWindowsPlatformTypes.h"
#include "Framework/Application/SlateApplication.h"
#include "Widgets/SWindow.h"
#endif

namespace
{
inline int64 NowSteadyMs()
{
    using namespace std::chrono;
    return duration_cast<milliseconds>(steady_clock::now().time_since_epoch()).count();
}
}  // namespace

struct FOpenGridDirectInputFfb::FPlatformImpl
{
    std::mutex NameMutex;
    std::string DeviceName = "None";

#if PLATFORM_WINDOWS
    IDirectInput8W* DirectInput = nullptr;
    IDirectInputDevice8W* WheelDevice = nullptr;
    IDirectInputEffect* ConstantForceEffect = nullptr;
    HWND WindowHandle = nullptr;

    struct FEnumContext
    {
        IDirectInput8W* DI = nullptr;
        IDirectInputDevice8W* FoundDevice = nullptr;
        std::string FoundName;
    };

    static BOOL CALLBACK EnumFfbWheelsCallback(const DIDEVICEINSTANCEW* Instance, VOID* UserRef)
    {
        auto* Ctx = static_cast<FEnumContext*>(UserRef);
        if (!Ctx || !Ctx->DI || !Instance) return DIENUM_STOP;

        IDirectInputDevice8W* Dev = nullptr;
        if (SUCCEEDED(Ctx->DI->CreateDevice(Instance->guidInstance, &Dev, nullptr)) && Dev != nullptr)
        {
            Ctx->FoundDevice = Dev;
            // Convert UTF-16 product name cleanly to UTF-8
            const FString Product(Instance->tszProductName);
            Ctx->FoundName = TCHAR_TO_UTF8(*Product);
            return DIENUM_STOP;
        }
        return DIENUM_CONTINUE;
    }

    void ReleaseHandles()
    {
        if (ConstantForceEffect)
        {
            ConstantForceEffect->Stop();
            ConstantForceEffect->Release();
            ConstantForceEffect = nullptr;
        }
        if (WheelDevice)
        {
            WheelDevice->Unacquire();
            WheelDevice->Release();
            WheelDevice = nullptr;
        }
        if (DirectInput)
        {
            DirectInput->Release();
            DirectInput = nullptr;
        }
        std::lock_guard<std::mutex> Lock(NameMutex);
        DeviceName = "None";
    }
#endif
};

FOpenGridDirectInputFfb::FOpenGridDirectInputFfb()
    : Impl_(std::make_unique<FPlatformImpl>())
{
}

FOpenGridDirectInputFfb::~FOpenGridDirectInputFfb()
{
    Shutdown();
}

bool FOpenGridDirectInputFfb::Initialize(void* NativeWindowHandle)
{
    Shutdown();

#if PLATFORM_WINDOWS
    HWND Hwnd = static_cast<HWND>(NativeWindowHandle);
    if (!Hwnd)
    {
        Hwnd = ::GetActiveWindow();
        if (!Hwnd) Hwnd = ::GetForegroundWindow();
    }
    Impl_->WindowHandle = Hwnd;

    HINSTANCE HInst = ::GetModuleHandleW(nullptr);
    if (FAILED(::DirectInput8Create(HInst, DIRECTINPUT_VERSION, IID_IDirectInput8W,
                                    reinterpret_cast<void**>(&Impl_->DirectInput), nullptr)) ||
        !Impl_->DirectInput)
    {
        Impl_->ReleaseHandles();
        return false;
    }

    FPlatformImpl::FEnumContext Ctx;
    Ctx.DI = Impl_->DirectInput;
    Impl_->DirectInput->EnumDevices(
        DI8DEVCLASS_GAMECTRL,
        &FPlatformImpl::EnumFfbWheelsCallback,
        &Ctx,
        DIEDFL_ATTACHEDONLY | DIEDFL_FORCEFEEDBACK);

    if (!Ctx.FoundDevice)
    {
        Impl_->ReleaseHandles();
        return false;
    }

    Impl_->WheelDevice = Ctx.FoundDevice;
    {
        std::lock_guard<std::mutex> Lock(Impl_->NameMutex);
        Impl_->DeviceName = Ctx.FoundName;
    }

    if (FAILED(Impl_->WheelDevice->SetDataFormat(&c_dfDIJoystick2)))
    {
        Impl_->ReleaseHandles();
        return false;
    }

    // Exclusive foreground access is required by DirectInput drivers for Force Feedback effects.
    const DWORD CoopFlags = DISCL_EXCLUSIVE | DISCL_BACKGROUND;
    if (Hwnd && FAILED(Impl_->WheelDevice->SetCooperativeLevel(Hwnd, CoopFlags)))
    {
        if (FAILED(Impl_->WheelDevice->SetCooperativeLevel(Hwnd, DISCL_EXCLUSIVE | DISCL_FOREGROUND)))
        {
            Impl_->ReleaseHandles();
            return false;
        }
    }

    // Disable Windows' fake autocenter spring so OpenGrid's physical pneumatic-trail torque owns the wheel.
    DIPROPDWORD AutoCenter{};
    AutoCenter.diph.dwSize = sizeof(DIPROPDWORD);
    AutoCenter.diph.dwHeaderSize = sizeof(DIPROPHEADER);
    AutoCenter.diph.dwObj = 0;
    AutoCenter.diph.dwHow = DIPH_DEVICE;
    AutoCenter.dwData = DIPROPAUTOCENTER_OFF;
    Impl_->WheelDevice->SetProperty(DIPROP_AUTOCENTER, &AutoCenter.diph);

    Impl_->WheelDevice->Acquire();

    DWORD RgAxes[1] = { DIJOFS_X };
    LONG RglDirection[1] = { 0 };
    DICONSTANTFORCE Cf{ 0 };

    DIEFFECT Eff{};
    Eff.dwSize = sizeof(DIEFFECT);
    Eff.dwFlags = DIEFF_CARTESIAN | DIEFF_OBJECTOFFSETS;
    Eff.dwDuration = INFINITE;
    Eff.dwSamplePeriod = 0;
    Eff.dwGain = DI_FFNOMINALMAX;
    Eff.dwTriggerButton = DIEB_NOTRIGGER;
    Eff.dwTriggerRepeatInterval = 0;
    Eff.cAxes = 1;
    Eff.rgdwAxes = RgAxes;
    Eff.rglDirection = RglDirection;
    Eff.lpEnvelope = nullptr;
    Eff.cbTypeSpecificParams = sizeof(DICONSTANTFORCE);
    Eff.lpvTypeSpecificParams = &Cf;
    Eff.dwStartDelay = 0;

    if (FAILED(Impl_->WheelDevice->CreateEffect(GUID_ConstantForce, &Eff, &Impl_->ConstantForceEffect, nullptr)) ||
        !Impl_->ConstantForceEffect)
    {
        Impl_->ReleaseHandles();
        return false;
    }

    Impl_->ConstantForceEffect->Start(1, 0);
    LastSubmitMs_.store(NowSteadyMs(), std::memory_order_release);
    bConnected_.store(true, std::memory_order_release);
    bRunning_.store(true, std::memory_order_release);
    WorkerThread_ = std::thread(&FOpenGridDirectInputFfb::WorkerLoop, this);
    return true;
#else
    (void)NativeWindowHandle;
    return false;
#endif
}

void FOpenGridDirectInputFfb::Shutdown()
{
    bRunning_.store(false, std::memory_order_release);
    if (WorkerThread_.joinable())
    {
        WorkerThread_.join();
    }
    TargetTorque_.store(0.0f, std::memory_order_release);
    LastAppliedTorque_.store(0.0f, std::memory_order_release);
    bConnected_.store(false, std::memory_order_release);
#if PLATFORM_WINDOWS
    ApplyConstantForceMagnitude(0);
    if (Impl_)
    {
        Impl_->ReleaseHandles();
    }
#endif
}

void FOpenGridDirectInputFfb::SubmitTorqueNormalized(float TorqueNeg1To1)
{
    const float Clamped = std::isfinite(TorqueNeg1To1) ? std::clamp(TorqueNeg1To1, -1.0f, 1.0f) : 0.0f;
    TargetTorque_.store(Clamped, std::memory_order_release);
    LastSubmitMs_.store(NowSteadyMs(), std::memory_order_release);
}

void FOpenGridDirectInputFfb::SetGainAndInvert(float MasterGain, bool bInvertDirection)
{
    MasterGain_.store(std::clamp(MasterGain, 0.0f, 1.5f), std::memory_order_release);
    bInvert_.store(bInvertDirection, std::memory_order_release);
}

void FOpenGridDirectInputFfb::SetSlewRateLimit(float MaxDeltaPerSecond)
{
    SlewRateLimit_.store(std::clamp(MaxDeltaPerSecond, 2.0f, 120.0f), std::memory_order_release);
}

void FOpenGridDirectInputFfb::SetEmergencyStop(bool bStop)
{
    bEmergencyStop_.store(bStop, std::memory_order_release);
    if (bStop)
    {
        TargetTorque_.store(0.0f, std::memory_order_release);
    }
}

std::string FOpenGridDirectInputFfb::GetDeviceName() const
{
    if (!Impl_) return "None";
    std::lock_guard<std::mutex> Lock(Impl_->NameMutex);
    return Impl_->DeviceName;
}

void FOpenGridDirectInputFfb::ApplyConstantForceMagnitude(int32 MagnitudeNeg10000To10000)
{
#if PLATFORM_WINDOWS
    if (!Impl_ || !Impl_->WheelDevice || !Impl_->ConstantForceEffect) return;
    DICONSTANTFORCE Cf{};
    Cf.lMagnitude = std::clamp<LONG>(static_cast<LONG>(MagnitudeNeg10000To10000), -DI_FFNOMINALMAX, DI_FFNOMINALMAX);
    DIEFFECT Eff{};
    Eff.dwSize = sizeof(DIEFFECT);
    Eff.cbTypeSpecificParams = sizeof(DICONSTANTFORCE);
    Eff.lpvTypeSpecificParams = &Cf;

    HRESULT Hr = Impl_->ConstantForceEffect->SetParameters(&Eff, DIEP_TYPESPECIFICPARAMS | DIEP_NORESTART);
    if (Hr == DIERR_INPUTLOST || Hr == DIERR_NOTACQUIRED)
    {
        if (SUCCEEDED(Impl_->WheelDevice->Acquire()))
        {
            Impl_->ConstantForceEffect->Start(1, 0);
            Impl_->ConstantForceEffect->SetParameters(&Eff, DIEP_TYPESPECIFICPARAMS | DIEP_NORESTART);
        }
    }
#else
    (void)MagnitudeNeg10000To10000;
#endif
}

void FOpenGridDirectInputFfb::WorkerLoop()
{
    constexpr float kStepSec = 0.0025f;  // 400 Hz FFB output loop matching rs::Vehicle 400 Hz physics
    constexpr int64 kWatchdogTimeoutMs = 150;
    float CurrentTorque = 0.0f;

    while (bRunning_.load(std::memory_order_acquire))
    {
        const int64 AgeMs = NowSteadyMs() - LastSubmitMs_.load(std::memory_order_acquire);
        float Desired = 0.0f;
        if (!bEmergencyStop_.load(std::memory_order_acquire) && AgeMs <= kWatchdogTimeoutMs)
        {
            const float Raw = TargetTorque_.load(std::memory_order_acquire);
            const float Gain = MasterGain_.load(std::memory_order_acquire);
            const float Sign = bInvert_.load(std::memory_order_acquire) ? -1.0f : 1.0f;
            Desired = std::clamp(Raw * Gain * Sign, -1.0f, 1.0f);
        }

        const float MaxStep = SlewRateLimit_.load(std::memory_order_acquire) * kStepSec;
        const float Delta = std::clamp(Desired - CurrentTorque, -MaxStep, MaxStep);
        CurrentTorque = std::clamp(CurrentTorque + Delta, -1.0f, 1.0f);
        LastAppliedTorque_.store(CurrentTorque, std::memory_order_relaxed);

        ApplyConstantForceMagnitude(static_cast<int32>(std::lround(CurrentTorque * 10000.0f)));
        std::this_thread::sleep_for(std::chrono::microseconds(2500));
    }

    ApplyConstantForceMagnitude(0);
}

// ============================================================================
// UOpenGridFfbSubsystem
// ============================================================================

void UOpenGridFfbSubsystem::Initialize(FSubsystemCollectionBase& Collection)
{
    Super::Initialize(Collection);
    Ffb_ = std::make_unique<FOpenGridDirectInputFfb>();
}

void UOpenGridFfbSubsystem::Deinitialize()
{
    if (Ffb_)
    {
        Ffb_->Shutdown();
        Ffb_.reset();
    }
    Super::Deinitialize();
}

bool UOpenGridFfbSubsystem::InitializeWheelDevice()
{
    if (!Ffb_) Ffb_ = std::make_unique<FOpenGridDirectInputFfb>();
    void* NativeHwnd = nullptr;
#if PLATFORM_WINDOWS
    if (FSlateApplication::IsInitialized())
    {
        TSharedPtr<SWindow> TopWindow = FSlateApplication::Get().GetActiveTopLevelWindow();
        if (TopWindow.IsValid() && TopWindow->GetNativeWindow().IsValid())
        {
            NativeHwnd = TopWindow->GetNativeWindow()->GetOSWindowHandle();
        }
    }
#endif
    return Ffb_->Initialize(NativeHwnd);
}

void UOpenGridFfbSubsystem::ShutdownWheelDevice()
{
    if (Ffb_) Ffb_->Shutdown();
}

void UOpenGridFfbSubsystem::SubmitNormalizedTorque(float TorqueNeg1To1)
{
    if (Ffb_) Ffb_->SubmitTorqueNormalized(TorqueNeg1To1);
}

void UOpenGridFfbSubsystem::ApplyVehicleFfb(UOpenGridVehicleComponent* Vehicle)
{
    if (!Ffb_) return;
    if (!Vehicle)
    {
        Ffb_->SubmitTorqueNormalized(0.0f);
        return;
    }
    Ffb_->SubmitTorqueNormalized(Vehicle->DirectDriveFfbNormalized);
}

void UOpenGridFfbSubsystem::ConfigureFfb(float MasterGain, bool bInvertDirection, float SlewRateLimit)
{
    if (!Ffb_) return;
    Ffb_->SetGainAndInvert(MasterGain, bInvertDirection);
    Ffb_->SetSlewRateLimit(SlewRateLimit);
}

void UOpenGridFfbSubsystem::SetEmergencyStop(bool bStop)
{
    if (Ffb_) Ffb_->SetEmergencyStop(bStop);
}

bool UOpenGridFfbSubsystem::IsWheelConnected() const
{
    return Ffb_ && Ffb_->IsConnected();
}

FString UOpenGridFfbSubsystem::GetConnectedWheelName() const
{
    return Ffb_ ? UTF8_TO_TCHAR(Ffb_->GetDeviceName().c_str()) : TEXT("None");
}

float UOpenGridFfbSubsystem::GetLastCommandedTorque() const
{
    return Ffb_ ? Ffb_->GetLastCommandedTorque() : 0.0f;
}
