// Apache-2.0 — OpenGrid UE 5.8 Walkable Garage Avatar & Additive Animation State Controller.
// Mirrors web/src/scene/garage/walkAvatar.ts and web/src/scene/animation/additiveHumanoid.ts
// so players can walk around their own or a friend's garage, move their head/camera to inspect
// vehicles, sprint, crouch, inspect, and trigger additive gestures (Wave / Agree / HeadShake).
#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Character.h"
#include "OpenGridGarageAvatar.generated.h"

class UCameraComponent;
class USpringArmComponent;

UENUM(BlueprintType)
enum class EOpenGridAvatarLocomotion : uint8
{
	Idle = 0,
	Walk = 1,
	Run = 2,
};

UENUM(BlueprintType)
enum class EOpenGridAvatarGesture : uint8
{
	None = 0,
	Wave = 1,
	Agree = 2,
	HeadShake = 3,
};

/**
 * Smoothly damped AnimBlueprint parameters matching Open Grid's Three.js additive blending state machine.
 * Wire BaseLocomotion/SpeedRatio into a 1D Locomotion BlendSpace and the weights into Apply Additive nodes.
 */
USTRUCT(BlueprintType)
struct OPENGRID_API FOpenGridAdditiveAnimState
{
	GENERATED_BODY()

	UPROPERTY(BlueprintReadOnly, Category = "OpenGrid|Animation")
	EOpenGridAvatarLocomotion BaseLocomotion = EOpenGridAvatarLocomotion::Idle;

	UPROPERTY(BlueprintReadOnly, Category = "OpenGrid|Animation")
	float SpeedRatio = 0.0f;

	UPROPERTY(BlueprintReadOnly, Category = "OpenGrid|Animation")
	float CrouchWeight = 0.0f;

	UPROPERTY(BlueprintReadOnly, Category = "OpenGrid|Animation")
	float InspectWeight = 0.0f;

	UPROPERTY(BlueprintReadOnly, Category = "OpenGrid|Animation")
	float WaveWeight = 0.0f;

	UPROPERTY(BlueprintReadOnly, Category = "OpenGrid|Animation")
	float AgreeWeight = 0.0f;

	UPROPERTY(BlueprintReadOnly, Category = "OpenGrid|Animation")
	float HeadShakeWeight = 0.0f;

	UPROPERTY(BlueprintReadOnly, Category = "OpenGrid|Animation")
	float HeadLookYawDeg = 0.0f;

	UPROPERTY(BlueprintReadOnly, Category = "OpenGrid|Animation")
	float HeadLookPitchDeg = 0.0f;
};

UCLASS()
class OPENGRID_API AOpenGridGarageAvatar : public ACharacter
{
	GENERATED_BODY()

public:
	AOpenGridGarageAvatar();

	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "OpenGrid|Garage")
	TObjectPtr<USpringArmComponent> CameraBoom = nullptr;

	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "OpenGrid|Garage")
	TObjectPtr<UCameraComponent> InspectCamera = nullptr;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "OpenGrid|Garage")
	float WalkSpeedCmS = 220.0f;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "OpenGrid|Garage")
	float SprintSpeedCmS = 410.0f;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "OpenGrid|Garage")
	float CrouchSpeedCmS = 135.0f;

	UPROPERTY(BlueprintReadOnly, Category = "OpenGrid|Animation")
	FOpenGridAdditiveAnimState AnimState;

	/** Move forward/right (-1..1), usable from keyboard, gamepad, or on-screen HUD buttons. */
	UFUNCTION(BlueprintCallable, Category = "OpenGrid|Garage")
	void MoveGarageInput(float ForwardAxis, float RightAxis);

	/** Adjust free head/camera inspection look (degrees). */
	UFUNCTION(BlueprintCallable, Category = "OpenGrid|Garage")
	void AddHeadLookInput(float YawDeltaDeg, float PitchDeltaDeg);

	UFUNCTION(BlueprintCallable, Category = "OpenGrid|Garage")
	void SetSprinting(bool bInSprinting);

	UFUNCTION(BlueprintCallable, Category = "OpenGrid|Garage")
	void SetGarageCrouch(bool bInCrouching);

	UFUNCTION(BlueprintCallable, Category = "OpenGrid|Garage")
	void SetInspecting(bool bInInspecting);

	UFUNCTION(BlueprintCallable, Category = "OpenGrid|Garage")
	void ToggleInspecting();

	UFUNCTION(BlueprintCallable, Category = "OpenGrid|Garage")
	void TriggerGesture(EOpenGridAvatarGesture Gesture, float DurationSec = 1.6f);

	/** Export garage walk pose in docs/protocol_party.md Three.js XZ metres for Web/UE5 cross-play. */
	UFUNCTION(BlueprintPure, Category = "OpenGrid|Garage")
	void GetGarageWalkNetPose(FVector2D& OutThreeXZ, float& OutYawRad) const;

	virtual void Tick(float DeltaSeconds) override;

private:
	bool bSprinting = false;
	bool bCrouchPose = false;
	bool bInspecting = false;
	EOpenGridAvatarGesture ActiveGesture = EOpenGridAvatarGesture::None;
	float GestureRemainingSec = 0.0f;
	float HeadYawDeg = 0.0f;
	float HeadPitchDeg = 0.0f;
};
