// Apache-2.0 — OpenGrid UE 5.8 Walkable Garage Avatar & Additive Animation State Controller.
#include "OpenGridGarageAvatar.h"

#include "Camera/CameraComponent.h"
#include "GameFramework/CharacterMovementComponent.h"
#include "GameFramework/SpringArmComponent.h"

AOpenGridGarageAvatar::AOpenGridGarageAvatar()
{
	PrimaryActorTick.bCanEverTick = true;

	bUseControllerRotationYaw = false;
	if (UCharacterMovementComponent* Move = GetCharacterMovement())
	{
		Move->bOrientRotationToMovement = true;
		Move->MaxWalkSpeed = WalkSpeedCmS;
		Move->RotationRate = FRotator(0.0f, 540.0f, 0.0f);
	}

	CameraBoom = CreateDefaultSubobject<USpringArmComponent>(TEXT("GarageCameraBoom"));
	CameraBoom->SetupAttachment(RootComponent);
	CameraBoom->TargetArmLength = 210.0f;
	CameraBoom->SocketOffset = FVector(0.0f, 35.0f, 65.0f);
	CameraBoom->bUsePawnControlRotation = false;

	InspectCamera = CreateDefaultSubobject<UCameraComponent>(TEXT("GarageInspectCamera"));
	InspectCamera->SetupAttachment(CameraBoom, USpringArmComponent::SocketName);
}

void AOpenGridGarageAvatar::MoveGarageInput(float ForwardAxis, float RightAxis)
{
	const FRotator YawRot(0.0f, HeadYawDeg, 0.0f);
	const FVector ForwardDir = FRotationMatrix(YawRot).GetUnitAxis(EAxis::X);
	const FVector RightDir = FRotationMatrix(YawRot).GetUnitAxis(EAxis::Y);
	if (FMath::Abs(ForwardAxis) > KINDA_SMALL_NUMBER) AddMovementInput(ForwardDir, ForwardAxis);
	if (FMath::Abs(RightAxis) > KINDA_SMALL_NUMBER) AddMovementInput(RightDir, RightAxis);
}

void AOpenGridGarageAvatar::AddHeadLookInput(float YawDeltaDeg, float PitchDeltaDeg)
{
	HeadYawDeg = FRotator::NormalizeAxis(HeadYawDeg + YawDeltaDeg);
	HeadPitchDeg = FMath::Clamp(HeadPitchDeg + PitchDeltaDeg, -55.0f, 45.0f);
	if (CameraBoom)
	{
		CameraBoom->SetWorldRotation(FRotator(HeadPitchDeg, HeadYawDeg, 0.0f));
	}
}

void AOpenGridGarageAvatar::SetSprinting(bool bInSprinting)
{
	bSprinting = bInSprinting;
}

void AOpenGridGarageAvatar::SetGarageCrouch(bool bInCrouching)
{
	bCrouchPose = bInCrouching;
}

void AOpenGridGarageAvatar::SetInspecting(bool bInInspecting)
{
	bInspecting = bInInspecting;
}

void AOpenGridGarageAvatar::ToggleInspecting()
{
	bInspecting = !bInspecting;
}

void AOpenGridGarageAvatar::TriggerGesture(EOpenGridAvatarGesture Gesture, float DurationSec)
{
	ActiveGesture = Gesture;
	GestureRemainingSec = FMath::Max(0.25f, DurationSec);
}

void AOpenGridGarageAvatar::GetGarageWalkNetPose(FVector2D& OutThreeXZ, float& OutYawRad) const
{
	const FVector Loc = GetActorLocation();
	OutThreeXZ = FVector2D(Loc.X * 0.01f, Loc.Y * 0.01f);
	OutYawRad = FMath::DegreesToRadians(-GetActorRotation().Yaw);
}

void AOpenGridGarageAvatar::Tick(float DeltaSeconds)
{
	Super::Tick(DeltaSeconds);

	const float Dt = FMath::Clamp(DeltaSeconds, 0.0f, 0.1f);
	if (UCharacterMovementComponent* Move = GetCharacterMovement())
	{
		Move->MaxWalkSpeed = bCrouchPose ? CrouchSpeedCmS : (bSprinting ? SprintSpeedCmS : WalkSpeedCmS);
	}

	const float PlanarSpeed = GetVelocity().Size2D();
	AnimState.SpeedRatio = FMath::Clamp(PlanarSpeed / FMath::Max(1.0f, SprintSpeedCmS), 0.0f, 1.0f);
	if (PlanarSpeed > WalkSpeedCmS * 1.15f && !bCrouchPose)
	{
		AnimState.BaseLocomotion = EOpenGridAvatarLocomotion::Run;
	}
	else if (PlanarSpeed > 18.0f)
	{
		AnimState.BaseLocomotion = EOpenGridAvatarLocomotion::Walk;
	}
	else
	{
		AnimState.BaseLocomotion = EOpenGridAvatarLocomotion::Idle;
	}

	if (GestureRemainingSec > 0.0f)
	{
		GestureRemainingSec = FMath::Max(0.0f, GestureRemainingSec - Dt);
		if (GestureRemainingSec <= 0.0f) ActiveGesture = EOpenGridAvatarGesture::None;
	}

	const float Damp = FMath::Clamp(Dt * 9.0f, 0.0f, 1.0f);
	AnimState.CrouchWeight = FMath::Lerp(AnimState.CrouchWeight, bCrouchPose ? 1.0f : 0.0f, Damp);
	AnimState.InspectWeight = FMath::Lerp(AnimState.InspectWeight, bInspecting ? 1.0f : 0.0f, Damp);
	AnimState.WaveWeight = FMath::Lerp(AnimState.WaveWeight, ActiveGesture == EOpenGridAvatarGesture::Wave ? 1.0f : 0.0f, Damp);
	AnimState.AgreeWeight = FMath::Lerp(AnimState.AgreeWeight, ActiveGesture == EOpenGridAvatarGesture::Agree ? 1.0f : 0.0f, Damp);
	AnimState.HeadShakeWeight = FMath::Lerp(AnimState.HeadShakeWeight, ActiveGesture == EOpenGridAvatarGesture::HeadShake ? 1.0f : 0.0f, Damp);
	AnimState.HeadLookYawDeg = FRotator::NormalizeAxis(HeadYawDeg - GetActorRotation().Yaw);
	AnimState.HeadLookPitchDeg = HeadPitchDeg;
}
