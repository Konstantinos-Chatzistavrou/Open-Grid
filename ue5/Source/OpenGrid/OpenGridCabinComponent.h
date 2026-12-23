// Apache-2.0 — The car's interior in Unreal: dashboard, seats, belts, cage, steering wheel, dials, levers, pedals, mirror and
// the driver, every piece exchangeable. A port of web/src/scene/cockpit/cockpit.ts and web/src/scene/driver.ts: it reads the
// same looks, places the meshes tools/ue5/export_cars_for_ue.mjs took from the browser game, and moves them from the physics.
// The same sums are drawn by tools/ue5/preview_car_export.py, which is how they are checked without Unreal.
#pragma once

#include "CoreMinimal.h"
#include "Components/SceneComponent.h"
#include "OpenGridCabinComponent.generated.h"

class FJsonObject;
class UMaterialInstanceDynamic;
class UMaterialInterface;
class UPoseableMeshComponent;
class UStaticMeshComponent;
class UTextRenderComponent;
class UOpenGridVehicleComponent;

/** Everything a player can choose inside, with the ids and defaults of web/src/cabin-data.ts ("stock" / "" = as built). */
USTRUCT(BlueprintType)
struct OPENGRID_API FOpenGridCabinLook
{
    GENERATED_BODY()

    /** stock | street | gt | race */
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Cabin = TEXT("stock");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Wheel = TEXT("stock");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin", meta=(ClampMin="0.88", ClampMax="1.12")) float WheelSize = 1.0f;
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Wrap = TEXT("leather");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString WrapColor = TEXT("#141416");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Stitch;
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Mark;
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Gauges = TEXT("stock");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString GaugeColor;
    /** none | one | two | three */
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Pods = TEXT("none");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Seats = TEXT("stock");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString SeatMat = TEXT("leather");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString SeatColor = TEXT("#1b1b1e");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString InsertMat = TEXT("suede");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString InsertColor = TEXT("#2a2a2f");
    /** none | belt | six */
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Harness = TEXT("none");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString HarnessColor = TEXT("#c0160f");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Trim = TEXT("carbon");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString TrimColor = TEXT("#ffffff");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString DashColor;
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Carpet = TEXT("#141416");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Lining = TEXT("#1c1c20");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") bool Stars = false;
    /** stock | none | manual | short | gated | sequential | rally */
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Shifter = TEXT("stock");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Knob = TEXT("ball");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString KnobColor = TEXT("#0d0e10");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Pedals = TEXT("alu");
    /** none | half | full */
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Cage = TEXT("none");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString CageColor = TEXT("#c0160f");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Ambient;
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Mirror = TEXT("stock");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Hanger = TEXT("none");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") FString Toy = TEXT("none");
};

/** The driver's colours (web/src/scene/driver.ts, SKINS). */
USTRUCT(BlueprintType)
struct OPENGRID_API FOpenGridDriverLook
{
    GENERATED_BODY()

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Driver") FString Helmet = TEXT("#f4f4f6");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Driver") FString Accent = TEXT("#c0160f");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Driver") FString Visor = TEXT("#1a1d24");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Driver") FString Suit = TEXT("#e9e9ec");
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Driver") FString Gloves = TEXT("#15171c");
    /** 0 plain, 1 centre stripe, 2 split crown, 3 chevron, 4 halves, 5 band */
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Driver", meta=(ClampMin="0", ClampMax="5")) int32 Design = 1;
};

/**
 * Attach it to the car's body at zero: every measurement is in the body's own frame (origin on the ground at its length
 * centre, X forward, Y right, Z up, cm).
 */
UCLASS(ClassGroup=(OpenGrid), meta=(BlueprintSpawnableComponent))
class OPENGRID_API UOpenGridCabinComponent : public USceneComponent
{
    GENERATED_BODY()

public:
    UOpenGridCabinComponent();

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin")
    FOpenGridCabinLook Look;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Driver")
    FOpenGridDriverLook DriverLook;

    /** Whole turn of the steering wheel from lock to lock, in degrees; set it to the wheel on the player's desk. */
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin", meta=(ClampMin="180", ClampMax="1080"))
    float WheelRangeDeg = 540.0f;

    /** Cockpit view: off when a real wheel stands in front of the screen. */
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") bool bShowWheelInCockpit = true;
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") bool bShowArmsInCockpit = true;
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Cabin") bool bMilesPerHour = false;

    /** Reads the car's cabin and builds it. False (and nothing shown) if the car was not exported or imported. */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Cabin")
    bool Setup(const FString& InCarId, UOpenGridVehicleComponent* InVehicle);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Cabin")
    void ApplyCabin(const FOpenGridCabinLook& InLook);

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Driver")
    void ApplyDriver(const FOpenGridDriverLook& InLook);

    /** The `cabin` object of a saved look (web/src/cabin-data.ts). Fields it lacks keep their default. */
    bool ApplyCabinFromJson(const TSharedPtr<FJsonObject>& Object);
    TSharedPtr<FJsonObject> CabinToJson() const;

    /** The camera sits in the driver's head: the head and neck are left out, and the inside of the body panels is shown. */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Cabin")
    void SetSeated(bool bInSeated);

    UFUNCTION(BlueprintPure, Category="OpenGrid|Cabin") FVector GetEyeLocation() const { return Eye_; }
    UFUNCTION(BlueprintPure, Category="OpenGrid|Cabin") bool IsReady() const { return Data_.IsValid(); }
    /** The factory cabin is out: the body's own door cards ("__liner" slots) must be hidden. */
    UFUNCTION(BlueprintPure, Category="OpenGrid|Cabin") bool HasBuiltCabin() const { return bBuiltCabin_; }

    virtual void TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction) override;

private:
    struct FNeedle { TWeakObjectPtr<UStaticMeshComponent> Mesh; FName What; float From = 0.0f; float To = 0.0f; FTransform Rest; };
    struct FDigits { TWeakObjectPtr<UTextRenderComponent> Text; FName What; FString Shown; };
    struct FLimb { float Side = 1.0f; FVector Shoulder, Elbow, Wrist, WristInHand; FTransform UpperRest, LowerRest; FTransform Hand; };
    struct FGrip { FVector At = FVector::ZeroVector; };

    UStaticMeshComponent* Place(const FString& Key, const TCHAR* Folder, const FString& Mesh, USceneComponent* Parent, const FTransform& At, const FString& Accent = FString());
    USceneComponent* Pivot(const TCHAR* Name, USceneComponent* Parent, const FTransform& At);
    void Dress(UStaticMeshComponent* Mesh, const FString& Accent);
    UMaterialInterface* MaterialFor(const FString& Slot, const FString& Accent);
    void SetSurface(const TCHAR* Slot, const FString& Pattern, const FString& Hex);
    void BuildDials(const FString& GaugeId, USceneComponent* Parent, double WidthCm, double HeightCm, const FString& Prefix, bool bNeedles);
    void SweepUnused();
    void UpdateView();
    void UpdateDials(float DeltaTime);
    void UpdateHands();
    void SolveArms();
    double Reading(FName What) const;
    FString ReadingText(FName What) const;
    static FQuat ArmFrame(const FVector& Along, const FVector& Bend, double Sense);

    FString CarId_;
    TSharedPtr<FJsonObject> Data_;
    TSharedPtr<FJsonObject> Library_;
    TWeakObjectPtr<UOpenGridVehicleComponent> Vehicle_;

    UPROPERTY(Transient) TMap<FString, TObjectPtr<UStaticMeshComponent>> Pieces_;
    UPROPERTY(Transient) TMap<FString, TObjectPtr<USceneComponent>> Pivots_;
    UPROPERTY(Transient) TMap<FString, TObjectPtr<UTextRenderComponent>> Texts_;
    UPROPERTY(Transient) TMap<FString, TObjectPtr<UMaterialInstanceDynamic>> Materials_;
    UPROPERTY(Transient) TObjectPtr<UPoseableMeshComponent> Arms_;
    TSet<FString> Used_;

    TArray<FNeedle> Needles_;
    TArray<FDigits> Digits_;
    TArray<FLimb> Limbs_;
    TArray<FGrip> Grips_;
    FTransform ArmRootRest_ = FTransform::Identity;
    FTransform Column_ = FTransform::Identity;
    FTransform DriverRoot_ = FTransform::Identity;
    FTransform DriverBody_ = FTransform::Identity;
    FTransform Shifter_ = FTransform::Identity;
    FVector StickAt_ = FVector::ZeroVector;
    FVector Eye_ = FVector::ZeroVector;
    double WheelRadius_ = 18.0;
    double RpmMax_ = 8000.0, SpeedMax_ = 320.0, FuelMax_ = 1.0;
    bool bFixedHands_ = false;
    bool bBuiltCabin_ = false;
    bool bSeated_ = false;
    bool bHasLever_ = false;
    bool bSequential_ = false;
    bool bArmsReady_ = false;

    double WheelAngle_ = 0.0;          // radians, + = left
    FVector2D Lever_ = FVector2D::ZeroVector;
    FVector2D Swing_ = FVector2D::ZeroVector, SwingSpeed_ = FVector2D::ZeroVector;
    double Nod_ = 0.0, NodSpeed_ = 0.0;
    FVector LastVelocity_ = FVector::ZeroVector;
    int32 LastGear_ = 0;
    double GearAt_ = -10.0;
    double DigitsAt_ = -10.0;
};
