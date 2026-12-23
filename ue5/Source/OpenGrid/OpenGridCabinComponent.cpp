// Apache-2.0 — see OpenGridCabinComponent.h
#include "OpenGridCabinComponent.h"

#include "Components/PoseableMeshComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Components/TextRenderComponent.h"
#include "Dom/JsonObject.h"
#include "Engine/SkeletalMesh.h"
#include "Engine/StaticMesh.h"
#include "Engine/Texture2D.h"
#include "Engine/World.h"
#include "GameFramework/Actor.h"
#include "JsonObjectConverter.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Misc/PackageName.h"
#include "OpenGridCarFiles.h"
#include "OpenGridVehicleComponent.h"

DEFINE_LOG_CATEGORY_STATIC(LogOpenGridCabin, Log, All);

namespace
{
constexpr double kHandsLimit = 1.95;         // the arms follow the rim this far (radians), then the hands slide along it
const TCHAR* const kCabin = TEXT("Cabin");
const TCHAR* const kDriver = TEXT("Driver");
const FName kRpm(TEXT("rpm")), kSpeed(TEXT("speed")), kFuel(TEXT("fuel")), kWater(TEXT("water")), kOil(TEXT("oil")),
    kBoost(TEXT("boost")), kGear(TEXT("gear")), kTyres(TEXT("tyres"));

const TSharedPtr<FJsonObject> Child(const TSharedPtr<FJsonObject>& Object, const FString& Field)
{
    const TSharedPtr<FJsonObject>* Found = nullptr;
    return Object.IsValid() && Object->TryGetObjectField(Field, Found) && Found ? *Found : nullptr;
}

double Number(const TSharedPtr<FJsonObject>& Object, const TCHAR* Field, double Default)
{
    double Value = Default;
    if (Object.IsValid()) Object->TryGetNumberField(Field, Value);
    return Value;
}

FString Text(const TSharedPtr<FJsonObject>& Object, const TCHAR* Field, const FString& Default)
{
    FString Value;
    return Object.IsValid() && Object->TryGetStringField(Field, Value) && !Value.IsEmpty() ? Value : Default;
}

bool Flag(const TSharedPtr<FJsonObject>& Object, const TCHAR* Field)
{
    bool bValue = false;
    return Object.IsValid() && Object->TryGetBoolField(Field, bValue) && bValue;
}

TArray<TSharedPtr<FJsonValue>> List(const TSharedPtr<FJsonObject>& Object, const TCHAR* Field)
{
    const TArray<TSharedPtr<FJsonValue>>* Found = nullptr;
    return Object.IsValid() && Object->TryGetArrayField(Field, Found) && Found ? *Found : TArray<TSharedPtr<FJsonValue>>();
}

/** the vehicle counts 0 = reverse, 1 = neutral, 2 = first; the lever and the figure here want -1, 0, 1 */
int32 GearOf(const UOpenGridVehicleComponent& V) { return V.CurrentGear - 1; }

FQuat AboutX(double Radians) { return FQuat(FVector(1.0, 0.0, 0.0), Radians); }
FQuat AboutY(double Radians) { return FQuat(FVector(0.0, 1.0, 0.0), Radians); }

/** lowest and highest reading of the small dials (web/src/scene/cockpit/gauges.ts, RANGE) */
FVector2D DialRange(FName What)
{
    if (What == kWater) return FVector2D(40.0, 130.0);
    if (What == kOil) return FVector2D(40.0, 150.0);
    if (What == kBoost) return FVector2D(-1.0, 2.0);
    return FVector2D(0.0, 1.0);
}
}  // namespace

UOpenGridCabinComponent::UOpenGridCabinComponent()
{
    PrimaryComponentTick.bCanEverTick = true;
    PrimaryComponentTick.TickGroup = TG_PostPhysics;
}

// ---- Pieces ---------------------------------------------------------------------------------------------------------

USceneComponent* UOpenGridCabinComponent::Pivot(const TCHAR* Name, USceneComponent* Parent, const FTransform& At)
{
    TObjectPtr<USceneComponent>& Slot = Pivots_.FindOrAdd(Name);
    if (!Slot)
    {
        Slot = NewObject<USceneComponent>(GetOwner());
        Slot->SetupAttachment(Parent);
        Slot->RegisterComponent();
    }
    Slot->SetRelativeTransform(At);
    return Slot;
}

UStaticMeshComponent* UOpenGridCabinComponent::Place(const FString& Key, const TCHAR* Folder, const FString& Mesh,
                                                     USceneComponent* Parent, const FTransform& At, const FString& Accent)
{
    UStaticMesh* Asset = OpenGridCarFiles::LoadMesh(CarId_, Folder, Mesh);
    if (!Asset) return nullptr;
    TObjectPtr<UStaticMeshComponent>& Slot = Pieces_.FindOrAdd(Key);
    if (!Slot)
    {
        Slot = NewObject<UStaticMeshComponent>(GetOwner());
        Slot->SetupAttachment(Parent);
        Slot->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        Slot->SetGenerateOverlapEvents(false);
        Slot->RegisterComponent();
    }
    if (Slot->GetStaticMesh() != Asset)
    {
        Slot->EmptyOverrideMaterials();
        Slot->SetStaticMesh(Asset);
    }
    Slot->SetRelativeTransform(At);
    Slot->SetVisibility(true);
    Dress(Slot, Accent);
    Used_.Add(Key);
    return Slot;
}

void UOpenGridCabinComponent::SweepUnused()
{
    for (auto It = Pieces_.CreateIterator(); It; ++It)
    {
        if (Used_.Contains(It.Key())) continue;
        if (It.Value()) It.Value()->DestroyComponent();
        It.RemoveCurrent();
    }
    for (auto It = Texts_.CreateIterator(); It; ++It)
    {
        if (Used_.Contains(It.Key())) continue;
        if (It.Value()) It.Value()->DestroyComponent();
        It.RemoveCurrent();
    }
}

// ---- Materials ------------------------------------------------------------------------------------------------------

/** One material per kind of surface and car, shared by all pieces; `Accent` keeps apart what has a colour of its own (belts, cage, knob). */
UMaterialInterface* UOpenGridCabinComponent::MaterialFor(const FString& Slot, const FString& Accent)
{
    static const TMap<FString, FString> Masters = {
        {TEXT("cabin_soft"), TEXT("M_OG_CabinSurface")},     {TEXT("cabin_soft2"), TEXT("M_OG_CabinSurface")},
        {TEXT("cabin_top"), TEXT("M_OG_CabinSurface")},      {TEXT("cabin_grip"), TEXT("M_OG_CabinSurface")},
        {TEXT("cabin_trim"), TEXT("M_OG_CabinSurface")},     {TEXT("cabin_carpet"), TEXT("M_OG_CabinSurface")},
        {TEXT("cabin_lining"), TEXT("M_OG_CabinSurface")},   {TEXT("cabin_multi"), TEXT("M_OG_CabinMulti")},
        {TEXT("cabin_shell"), TEXT("M_OG_CabinShell")},      {TEXT("cabin_glow"), TEXT("M_OG_CabinGlow")},
        {TEXT("cabin_mirror"), TEXT("M_OG_CabinMirror")},    {TEXT("gauge_face"), TEXT("M_OG_GaugeFace")},
        {TEXT("gauge_face_wheel"), TEXT("M_OG_GaugeFace")},  {TEXT("gauge_pod_boost"), TEXT("M_OG_GaugeFace")},
        {TEXT("gauge_pod_oil"), TEXT("M_OG_GaugeFace")},     {TEXT("gauge_pod_water"), TEXT("M_OG_GaugeFace")},
        {TEXT("gauge_needle"), TEXT("M_OG_CabinGlow")},      {TEXT("shift_lights"), TEXT("M_OG_ShiftLights")},
        {TEXT("driver_suit"), TEXT("M_OG_DriverSuit")},      {TEXT("driver_gloves"), TEXT("M_OG_DriverCloth")},
        {TEXT("driver_boots"), TEXT("M_OG_DriverCloth")},    {TEXT("driver_knit"), TEXT("M_OG_DriverCloth")},
        {TEXT("driver_helmet"), TEXT("M_OG_DriverHelmet")},  {TEXT("driver_visor"), TEXT("M_OG_DriverVisor")},
    };
    const FString* Master = Masters.Find(Slot);
    if (!Master) return nullptr;
    const FString Key = Slot == TEXT("cabin_multi") ? Slot + TEXT("|") + Accent : Slot;
    TObjectPtr<UMaterialInstanceDynamic>& Made = Materials_.FindOrAdd(Key);
    if (!Made)
    {
        UMaterialInterface* Parent = OpenGridCarFiles::LoadMaterial(**Master);
        Made = Parent ? UMaterialInstanceDynamic::Create(Parent, this) : nullptr;
    }
    if (Made && Slot == TEXT("cabin_multi"))
    {
        // the mesh says where: the third UV's second value is 1 on the accent, 2 on the rim's centre mark, 3 on the stitches
        const bool bAccent = !Accent.IsEmpty() && Accent != TEXT("wheel");
        Made->SetVectorParameterValue(TEXT("Accent"), OpenGridCarFiles::Color(Accent));
        Made->SetScalarParameterValue(TEXT("UseAccent"), bAccent ? 1.0f : 0.0f);
        Made->SetVectorParameterValue(TEXT("Mark"), OpenGridCarFiles::Color(Look.Mark));
        Made->SetScalarParameterValue(TEXT("UseMark"), Look.Mark.IsEmpty() ? 0.0f : 1.0f);
        Made->SetVectorParameterValue(TEXT("Stitch"), OpenGridCarFiles::Color(Look.Stitch));
        Made->SetScalarParameterValue(TEXT("UseStitch"), Look.Stitch.IsEmpty() ? 0.0f : 1.0f);
    }
    return Made;
}

void UOpenGridCabinComponent::Dress(UStaticMeshComponent* Mesh, const FString& Accent)
{
    const TArray<FName> Slots = Mesh->GetMaterialSlotNames();
    for (int32 i = 0; i < Slots.Num(); ++i)
    {
        if (UMaterialInterface* Material = MaterialFor(Slots[i].ToString(), Accent))
        {
            Mesh->SetMaterial(i, Material);
        }
        else if (Accent == TEXT("factory"))      // the car's own cabin: its materials, recoloured when the player asks for it
        {
            UMaterialInstanceDynamic* Own = Cast<UMaterialInstanceDynamic>(Mesh->GetMaterial(i));
            if (!Own && !Look.DashColor.IsEmpty()) Own = Mesh->CreateAndSetMaterialInstanceDynamic(i);
            if (!Own) continue;
            Own->SetVectorParameterValue(TEXT("Tint"), OpenGridCarFiles::Color(Look.DashColor, FLinearColor::White));
            Own->SetScalarParameterValue(TEXT("TintAmount"), Look.DashColor.IsEmpty() ? 0.0f : 1.0f);
        }
    }
}

/** leather, suede, tartan, carbon ...: the pattern's pictures and numbers, tinted */
void UOpenGridCabinComponent::SetSurface(const TCHAR* Slot, const FString& Pattern, const FString& Hex)
{
    UMaterialInstanceDynamic* Material = Cast<UMaterialInstanceDynamic>(MaterialFor(Slot, FString()));
    const TSharedPtr<FJsonObject> P = Child(Child(Library_, TEXT("patterns")), Pattern);
    if (!Material || !P) return;
    if (UTexture2D* Color = OpenGridCarFiles::LoadTexture(CarId_, kCabin, TEXT("pattern_") + Pattern)) Material->SetTextureParameterValue(TEXT("Pattern"), Color);
    if (UTexture2D* Normal = OpenGridCarFiles::LoadTexture(CarId_, kCabin, TEXT("pattern_") + Pattern + TEXT("_normal"))) Material->SetTextureParameterValue(TEXT("PatternNormal"), Normal);
    Material->SetVectorParameterValue(TEXT("Tint"), OpenGridCarFiles::Color(Hex, FLinearColor::White));
    Material->SetScalarParameterValue(TEXT("Tiles"), 1.0 / FMath::Max(0.01, Number(P, TEXT("size"), 0.1)));     // the UVs are in metres
    Material->SetScalarParameterValue(TEXT("Roughness"), Number(P, TEXT("rough"), 0.6));
    Material->SetScalarParameterValue(TEXT("Metallic"), Number(P, TEXT("metal"), 0.0));
    Material->SetScalarParameterValue(TEXT("ClearCoat"), Number(P, TEXT("coat"), 0.0));
    Material->SetScalarParameterValue(TEXT("Sheen"), Number(P, TEXT("sheen"), 0.0));
    Material->SetScalarParameterValue(TEXT("Scanned"), Flag(P, TEXT("scan")) ? 1.0f : 0.0f);                    // a scan keeps its roughness in alpha
}

// ---- Setup ----------------------------------------------------------------------------------------------------------

bool UOpenGridCabinComponent::Setup(const FString& InCarId, UOpenGridVehicleComponent* InVehicle)
{
    CarId_ = InCarId;
    Vehicle_ = InVehicle;
    Data_ = OpenGridCarFiles::LoadCarJson(TEXT("cabins"), CarId_);
    Library_ = OpenGridCarFiles::LoadCarJson(TEXT("cabins"), TEXT("_library"));
    if (!Data_ || !Library_)
    {
        UE_LOG(LogOpenGridCabin, Warning, TEXT("%s has no cabin data: run tools/ue5/export_cars_for_ue.mjs, then tools/ue5/stage_ue5_data.mjs"), *CarId_);
        Data_.Reset();
        return false;
    }
    Eye_ = OpenGridCarFiles::ReadVector(*Data_, TEXT("eye"));
    Column_ = OpenGridCarFiles::ReadPose(*Data_, TEXT("column"));
    if (InVehicle) FuelMax_ = FMath::Max(1.0, static_cast<double>(InVehicle->FuelLiters));

    const TSharedPtr<FJsonObject> Driver = Child(Data_, TEXT("driver"));
    DriverRoot_ = OpenGridCarFiles::ReadPose(Child(Driver, TEXT("root")));
    DriverBody_ = OpenGridCarFiles::ReadPose(Child(Driver, TEXT("body")));
    Limbs_.Reset();
    for (const TSharedPtr<FJsonValue>& Value : List(Driver, TEXT("limbs")))
    {
        const TSharedPtr<FJsonObject> L = Value->AsObject();
        FLimb& Limb = Limbs_.AddDefaulted_GetRef();
        Limb.Side = Number(L, TEXT("side"), 1.0);          // 1 = left
        Limb.Shoulder = OpenGridCarFiles::ReadVector(*L, TEXT("S"));
        Limb.Elbow = OpenGridCarFiles::ReadVector(*L, TEXT("E"));
        Limb.Wrist = OpenGridCarFiles::ReadVector(*L, TEXT("W"));
        Limb.WristInHand = OpenGridCarFiles::ReadVector(*L, TEXT("off"));
    }
    ApplyCabin(Look);
    ApplyDriver(DriverLook);
    return true;
}

void UOpenGridCabinComponent::ApplyCabin(const FOpenGridCabinLook& InLook)
{
    Look = InLook;
    if (!Data_) return;
    Used_.Reset();
    Needles_.Reset();
    Digits_.Reset();

    const FOpenGridCabinLook Plain;
    const TSharedPtr<FJsonObject> Factory = Child(Data_, TEXT("factory")), Trim = Child(Factory, TEXT("trim"));
    const bool bEmptyCar = Flag(Data_, TEXT("built"));                 // the model came without an interior: "stock" is one of ours
    FString Style = Look.Cabin;
    const TSharedPtr<FJsonObject> Styles = Child(Data_, TEXT("styles"));
    if (!Child(Styles, Style)) Style = TEXT("stock");
    const TSharedPtr<FJsonObject> At = Child(Styles, Style);
    const bool bStock = Style == TEXT("stock");
    bBuiltCabin_ = !bStock || bEmptyCar;
    const FString Kind = !bStock ? Style : bEmptyCar ? Text(Trim, TEXT("style"), TEXT("gt")) : FString();   // street | gt | race | "" = the car's own

    // colours: "as built" where the player has not chosen
    auto Own = [&](const FString& Chosen, const FString& Default, const TCHAR* Field) { return Chosen == Default ? Text(Trim, Field, Default) : Chosen; };
    const FString SeatMat = Own(Look.SeatMat, Plain.SeatMat, TEXT("seatMat")), SeatColor = Own(Look.SeatColor, Plain.SeatColor, TEXT("color"));
    SetSurface(TEXT("cabin_soft"), SeatMat, SeatColor);
    SetSurface(TEXT("cabin_top"), SeatMat == TEXT("suede") || SeatMat == TEXT("cloth") ? SeatMat : FString(TEXT("leather")), SeatColor);
    SetSurface(TEXT("cabin_soft2"), Own(Look.InsertMat, Plain.InsertMat, TEXT("insertMat")), Own(Look.InsertColor, Plain.InsertColor, TEXT("insert")));
    SetSurface(TEXT("cabin_grip"), Look.Wrap, Look.WrapColor);
    SetSurface(TEXT("cabin_trim"), Own(Look.Trim, Plain.Trim, TEXT("trim")), Look.TrimColor);
    SetSurface(TEXT("cabin_carpet"), TEXT("carpet"), Look.Carpet);
    SetSurface(TEXT("cabin_lining"), TEXT("suede"), Look.Lining);
    if (UMaterialInstanceDynamic* Glow = Cast<UMaterialInstanceDynamic>(MaterialFor(TEXT("cabin_glow"), FString())))
    {
        Glow->SetVectorParameterValue(TEXT("Color"), OpenGridCarFiles::Color(Look.Ambient));
        Glow->SetScalarParameterValue(TEXT("Strength"), Look.Ambient.IsEmpty() ? 0.0f : 1.5f);
    }
    if (UMaterialInstanceDynamic* Needle = Cast<UMaterialInstanceDynamic>(MaterialFor(TEXT("gauge_needle"), FString())))
    {
        Needle->SetScalarParameterValue(TEXT("Strength"), 1.7f);
    }

    // room
    if (bBuiltCabin_)
    {
        Place(TEXT("dash"), kCabin, Style + TEXT("_dash"), this, FTransform::Identity);
        Place(TEXT("card_L"), kCabin, Style + TEXT("_card_L"), this, FTransform::Identity);
        Place(TEXT("card_R"), kCabin, Style + TEXT("_card_R"), this, FTransform::Identity);
    }
    else
    {
        Place(TEXT("dash"), kCabin, TEXT("stock_dash"), this, FTransform::Identity, TEXT("factory"));
    }
    Place(TEXT("lining"), kCabin, TEXT("lining"), this, FTransform::Identity);
    Place(TEXT("side_mirrors"), kCabin, TEXT("side_mirrors"), this, FTransform::Identity);

    // seats, belts, cage
    const TArray<TSharedPtr<FJsonValue>> Hips = List(Data_, TEXT("hips"));
    const FString Seat = Look.Seats == TEXT("stock") ? (bBuiltCabin_ ? Text(Trim, TEXT("seat"), TEXT("seat-sport")) : FString(TEXT("stock"))) : Look.Seats;
    if (Seat == TEXT("stock")) Place(TEXT("seats"), kCabin, TEXT("stock_seats"), this, FTransform::Identity, TEXT("factory"));
    for (int32 i = 0; i < Hips.Num(); ++i)
    {
        const FTransform Hip(OpenGridCarFiles::ReadVector(Hips[i]->AsArray()));
        if (Seat != TEXT("stock")) Place(FString::Printf(TEXT("seat_%d"), i), kCabin, Seat, this, Hip);
        if (Look.Harness != TEXT("none")) Place(FString::Printf(TEXT("belt_%d"), i), kCabin, TEXT("harness_") + Look.Harness, this, Hip, Look.HarnessColor);
    }
    const FString Cage = Look.Cage == TEXT("none") && Kind == TEXT("race") && bStock ? FString(TEXT("full")) : Look.Cage;
    if (Cage != TEXT("none")) Place(TEXT("cage"), kCabin, TEXT("cage_") + Cage, this, FTransform::Identity, Look.CageColor);

    // steering wheel; its hub may carry a screen
    USceneComponent* Column = Pivot(TEXT("column"), this, Column_);
    USceneComponent* Spin = Pivot(TEXT("spin"), Column, FTransform::Identity);
    FString Wheel = Look.Wheel == TEXT("stock") ? Text(Factory, TEXT("wheel"), TEXT("sw-gt")) : Look.Wheel;
    const TSharedPtr<FJsonObject> Wheels = Child(Library_, TEXT("wheels"));
    if (!Child(Wheels, Wheel)) Wheel = TEXT("sw-gt");
    const TSharedPtr<FJsonObject> WheelInfo = Child(Wheels, Wheel);
    const double Size = FMath::Clamp(static_cast<double>(Look.WheelSize), 0.88, 1.12);
    Place(TEXT("wheel"), kCabin, Wheel, Spin, FTransform(FQuat::Identity, FVector::ZeroVector, FVector(1.0, Size, Size)), TEXT("wheel"));
    WheelRadius_ = Number(WheelInfo, TEXT("r"), 18.0) * Size;
    bFixedHands_ = Flag(WheelInfo, TEXT("fixed_hands"));
    Grips_.Reset();
    for (const TSharedPtr<FJsonValue>& G : List(WheelInfo, TEXT("grips"))) Grips_.Add({OpenGridCarFiles::ReadVector(G->AsArray()) * FVector(1.0, Size, Size)});

    // dials
    const FString Dials = Look.Gauges == TEXT("stock") ? Text(Factory, TEXT("gauges"), TEXT("gg-sport")) : Look.Gauges;
    USceneComponent* Cluster = Pivot(TEXT("cluster"), this, OpenGridCarFiles::ReadPose(Child(At, TEXT("cluster"))));
    Place(TEXT("cluster_frame"), kCabin, TEXT("cluster_frame"), Cluster, FTransform::Identity);
    const TArray<TSharedPtr<FJsonValue>> ClusterSize = List(Data_, TEXT("cluster_cm")), Screen = List(WheelInfo, TEXT("screen_cm"));
    if (ClusterSize.Num() == 2) BuildDials(Dials, Cluster, ClusterSize[0]->AsNumber(), ClusterSize[1]->AsNumber(), TEXT("cluster"), true);
    if (Screen.Num() == 2) BuildDials(TEXT("gg-race"), Pivot(TEXT("wheel_screen"), Spin, FTransform(FVector(1.0, 0.0, 1.4))), Screen[0]->AsNumber(), Screen[1]->AsNumber(), TEXT("screen"), false);
    auto Face = [&](const TCHAR* Slot, UTexture2D* Picture)
    {
        UMaterialInstanceDynamic* M = Cast<UMaterialInstanceDynamic>(MaterialFor(Slot, FString()));
        if (M && Picture) M->SetTextureParameterValue(TEXT("Face"), Picture);
    };
    Face(TEXT("gauge_face"), OpenGridCarFiles::LoadTexture(CarId_, kCabin, TEXT("dial_") + Dials));
    Face(TEXT("gauge_face_wheel"), OpenGridCarFiles::LoadTexture(CarId_, kCabin, TEXT("dial_gg-race")));
    const TArray<TSharedPtr<FJsonValue>> PodAt = List(At, TEXT("pods"));
    const TCHAR* PodKinds[3] = {TEXT("boost"), TEXT("oil"), TEXT("water")};
    const int32 PodCount = Look.Pods == TEXT("one") ? 1 : Look.Pods == TEXT("two") ? 2 : Look.Pods == TEXT("three") ? 3 : 0;
    for (int32 i = 0; i < PodCount && i < PodAt.Num(); ++i)
    {
        const FTransform PodPose = OpenGridCarFiles::ReadPose(PodAt[i]->AsObject());
        const FString Name = FString(TEXT("pod_")) + PodKinds[i];
        Place(Name, kCabin, Name, this, PodPose);
        Face(*(TEXT("gauge_") + Name), OpenGridCarFiles::LoadTexture(CarId_, kCabin, Name));
        constexpr double R = 2.9 * 0.92;
        const FTransform Rest = FTransform(FQuat::Identity, FVector(0.2, 0.0, 0.0), FVector(R / 100.0)) * PodPose;       // the needle is built 1 m long
        if (UStaticMeshComponent* N = Place(TEXT("needle_") + Name, kCabin, TEXT("needle"), this, Rest)) Needles_.Add({N, FName(PodKinds[i]), 225.0f, -45.0f, Rest});
    }

    // lever and handbrake
    const FString Shifter = Look.Shifter != TEXT("stock") ? Look.Shifter : Kind == TEXT("race") ? FString(TEXT("sequential")) : Kind == TEXT("street") ? FString(TEXT("manual")) : FString(TEXT("none"));
    const TSharedPtr<FJsonObject> Lever = Child(Child(Library_, TEXT("shifters")), Shifter);
    bHasLever_ = Lever.IsValid();
    if (Lever)
    {
        Shifter_ = OpenGridCarFiles::ReadPose(Child(At, TEXT("shifter")));
        StickAt_ = OpenGridCarFiles::ReadVector(*Lever, TEXT("stick"));
        bSequential_ = Flag(Lever, TEXT("sequential"));
        USceneComponent* Base = Pivot(TEXT("shifter"), this, Shifter_);
        // the handbrake stands on the driver's side of the lever: mirrored for a car with its wheel on the right
        FVector Brake = OpenGridCarFiles::ReadVector(*Lever, TEXT("brake"));
        if (Column_.GetLocation().Y > 0.0) Brake.Y = -Brake.Y;
        Place(TEXT("shifter_base"), kCabin, TEXT("shifter_") + Shifter, Base, FTransform::Identity, Look.KnobColor);
        Place(TEXT("stick"), kCabin, FString::Printf(TEXT("stick_%s_%s"), *Shifter, *Look.Knob), Pivot(TEXT("stick"), Base, FTransform(StickAt_)), FTransform::Identity, Look.KnobColor);
        Place(TEXT("handbrake"), kCabin, Text(Lever, TEXT("brake_mesh"), TEXT("handbrake_lever")), Pivot(TEXT("handbrake"), Base, FTransform(Brake)), FTransform::Identity);
    }

    // pedals: a clutch only with a lever to use it for
    USceneComponent* Pedals = Pivot(TEXT("pedals"), this, OpenGridCarFiles::ReadPose(Child(At, TEXT("pedals"))));
    const FString PedalSet = Look.Pedals + (bHasLever_ ? TEXT("_3") : TEXT("_2"));
    const TSharedPtr<FJsonObject> PedalAt = Child(Child(Library_, TEXT("pedals")), PedalSet);
    for (const TCHAR* Name : {TEXT("throttle"), TEXT("brake"), TEXT("clutch")})
    {
        if (!PedalAt || !PedalAt->HasField(Name)) continue;
        Place(FString(TEXT("pedal_")) + Name, kCabin, FString::Printf(TEXT("pedal_%s_%s"), *PedalSet, Name),
              Pivot(*(FString(TEXT("pedal_")) + Name), Pedals, FTransform(OpenGridCarFiles::ReadVector(*PedalAt, Name))), FTransform::Identity);
    }

    // mirror and what hangs or stands around it
    if (Look.Mirror != TEXT("none")) Place(TEXT("mirror"), kCabin, TEXT("mirror_") + Look.Mirror, this, OpenGridCarFiles::ReadPose(Child(At, TEXT("mirror"))));
    if (Look.Hanger != TEXT("none")) Place(TEXT("hanger"), kCabin, TEXT("hanger_") + Look.Hanger, Pivot(TEXT("hanger"), this, OpenGridCarFiles::ReadPose(Child(At, TEXT("hanger")))), FTransform::Identity);
    if (Look.Toy != TEXT("none"))
    {
        USceneComponent* Toy = Pivot(TEXT("toy"), this, OpenGridCarFiles::ReadPose(Child(At, TEXT("toy"))));
        Place(TEXT("toy"), kCabin, TEXT("toy_") + Look.Toy, Toy, FTransform::Identity);
        const TSharedPtr<FJsonObject> ToyInfo = Child(Child(Library_, TEXT("toys")), Look.Toy);
        if (ToyInfo && ToyInfo->HasTypedField<EJson::Array>(TEXT("head")))
        {
            Place(TEXT("toy_head"), kCabin, TEXT("toy_") + Look.Toy + TEXT("_head"), Pivot(TEXT("toy_head"), Toy, FTransform(OpenGridCarFiles::ReadVector(*ToyInfo, TEXT("head")))), FTransform::Identity);
        }
    }

    // driver
    USceneComponent* Root = Pivot(TEXT("driver"), this, DriverRoot_);
    USceneComponent* Body = Pivot(TEXT("driver_body"), Root, DriverBody_);
    Place(TEXT("driver_trunk"), kDriver, TEXT("trunk"), Body, FTransform::Identity);
    Place(TEXT("driver_neck"), kDriver, TEXT("neck"), Body, FTransform::Identity);
    Place(TEXT("driver_head"), kDriver, TEXT("head"), Body, OpenGridCarFiles::ReadPose(Child(Child(Data_, TEXT("driver")), TEXT("head"))));
    Place(TEXT("driver_legs"), kDriver, TEXT("legs"), Root, FTransform::Identity);
    Place(TEXT("driver_boots"), kDriver, TEXT("boots"), Root, FTransform::Identity);
    Place(TEXT("driver_hand_L"), kDriver, TEXT("hand_L"), Root, FTransform::Identity);
    Place(TEXT("driver_hand_R"), kDriver, TEXT("hand_R"), Root, FTransform::Identity);
    if (!Arms_)
    {
        const TCHAR* Path = TEXT("/Game/OpenGrid/CarsShared/Driver/arms");
        USkeletalMesh* Mesh = FPackageName::DoesPackageExist(Path) ? LoadObject<USkeletalMesh>(nullptr, TEXT("/Game/OpenGrid/CarsShared/Driver/arms.arms")) : nullptr;
        if (Mesh)
        {
            Arms_ = NewObject<UPoseableMeshComponent>(GetOwner());
            Arms_->SetupAttachment(Root);
            Arms_->SetCollisionEnabled(ECollisionEnabled::NoCollision);
            Arms_->RegisterComponent();
            Arms_->SetSkinnedAssetAndUpdate(Mesh);
            ArmRootRest_ = Arms_->GetBoneTransformByName(TEXT("arm_root"), EBoneSpaces::ComponentSpace);
            bArmsReady_ = Arms_->GetBoneIndex(TEXT("arm_root")) != INDEX_NONE;
            for (FLimb& L : Limbs_)
            {
                L.UpperRest = Arms_->GetBoneTransformByName(L.Side > 0.0f ? TEXT("arm_upL") : TEXT("arm_upR"), EBoneSpaces::ComponentSpace);
                L.LowerRest = Arms_->GetBoneTransformByName(L.Side > 0.0f ? TEXT("arm_loL") : TEXT("arm_loR"), EBoneSpaces::ComponentSpace);
            }
        }
    }
    if (Arms_)
    {
        const TArray<FName> Slots = Arms_->GetMaterialSlotNames();
        for (int32 i = 0; i < Slots.Num(); ++i)
        {
            if (UMaterialInterface* M = MaterialFor(Slots[i].ToString(), FString())) Arms_->SetMaterial(i, M);
        }
    }

    SweepUnused();
    UpdateView();
    UpdateHands();
}

void UOpenGridCabinComponent::ApplyDriver(const FOpenGridDriverLook& InLook)
{
    DriverLook = InLook;
    const FLinearColor Gloves = OpenGridCarFiles::Color(InLook.Gloves), Dark(0.02f, 0.02f, 0.022f);
    auto Set = [&](const TCHAR* Slot, const TCHAR* Parameter, const FLinearColor& Value)
    {
        if (UMaterialInstanceDynamic* M = Cast<UMaterialInstanceDynamic>(MaterialFor(Slot, FString()))) M->SetVectorParameterValue(Parameter, Value);
    };
    Set(TEXT("driver_suit"), TEXT("Color"), OpenGridCarFiles::Color(InLook.Suit));
    Set(TEXT("driver_suit"), TEXT("Accent"), OpenGridCarFiles::Color(InLook.Accent));
    Set(TEXT("driver_gloves"), TEXT("Color"), Gloves);
    Set(TEXT("driver_boots"), TEXT("Color"), FMath::Lerp(Gloves, Dark, 0.6f));
    Set(TEXT("driver_knit"), TEXT("Color"), Dark);
    Set(TEXT("driver_visor"), TEXT("Color"), OpenGridCarFiles::Color(InLook.Visor));
    Set(TEXT("driver_helmet"), TEXT("Color"), OpenGridCarFiles::Color(InLook.Helmet));
    Set(TEXT("driver_helmet"), TEXT("Accent"), OpenGridCarFiles::Color(InLook.Accent));
    if (UMaterialInstanceDynamic* M = Cast<UMaterialInstanceDynamic>(MaterialFor(TEXT("driver_helmet"), FString()))) M->SetScalarParameterValue(TEXT("Design"), InLook.Design);
}

bool UOpenGridCabinComponent::ApplyCabinFromJson(const TSharedPtr<FJsonObject>& Object)
{
    FOpenGridCabinLook New;
    if (!Object || !FJsonObjectConverter::JsonObjectToUStruct(Object.ToSharedRef(), &New)) return false;
    ApplyCabin(New);
    return true;
}

TSharedPtr<FJsonObject> UOpenGridCabinComponent::CabinToJson() const
{
    return FJsonObjectConverter::UStructToJsonObject(Look);     // "SeatColor" is written "seatColor", as in cabin-data.ts
}

void UOpenGridCabinComponent::SetSeated(bool bInSeated)
{
    bSeated_ = bInSeated;
    UpdateView();
}

void UOpenGridCabinComponent::UpdateView()
{
    const bool bWheel = !bSeated_ || bShowWheelInCockpit, bArms = !bSeated_ || (bShowArmsInCockpit && bShowWheelInCockpit);
    auto Show = [&](const TCHAR* Key, bool bShow) { if (const TObjectPtr<UStaticMeshComponent>* P = Pieces_.Find(Key)) (*P)->SetVisibility(bShow); };
    Show(TEXT("driver_head"), !bSeated_);
    Show(TEXT("driver_neck"), !bSeated_);
    Show(TEXT("driver_trunk"), bArms);
    Show(TEXT("driver_hand_L"), bArms);
    Show(TEXT("driver_hand_R"), bArms);
    if (Arms_) Arms_->SetVisibility(bArms);
    Show(TEXT("lining"), bSeated_);        // the dark inside of the body panels: only ever seen from the seat
    if (const TObjectPtr<USceneComponent>* Column = Pivots_.Find(TEXT("column"))) (*Column)->SetVisibility(bWheel, true);
}

// ---- Dials ----------------------------------------------------------------------------------------------------------

void UOpenGridCabinComponent::BuildDials(const FString& GaugeId, USceneComponent* Parent, double W, double H, const FString& Prefix, bool bNeedles)
{
    const TSharedPtr<FJsonObject> G = Child(Child(Data_, TEXT("gauges")), GaugeId);
    if (!G) return;
    if (bNeedles)
    {
        RpmMax_ = Number(G, TEXT("max"), 8000.0);
        SpeedMax_ = Number(G, TEXT("vmax"), 320.0);
        if (UMaterialInstanceDynamic* M = Cast<UMaterialInstanceDynamic>(MaterialFor(TEXT("gauge_needle"), FString())))
        {
            M->SetVectorParameterValue(TEXT("Color"), OpenGridCarFiles::Color(Text(G, TEXT("needle"), TEXT("#ff3b22"))));
        }
    }
    // the bar of lights along the top, or round the dial, is part of the face's material
    if (UMaterialInstanceDynamic* M = Cast<UMaterialInstanceDynamic>(MaterialFor(bNeedles ? TEXT("gauge_face") : TEXT("gauge_face_wheel"), FString())))
    {
        const TArray<TSharedPtr<FJsonValue>> Box = List(G, TEXT("bar_box"));
        const TSharedPtr<FJsonObject> Bar = Child(G, TEXT("bar"));
        if (Box.Num() == 4) M->SetVectorParameterValue(TEXT("BarBox"), FLinearColor(Box[0]->AsNumber(), Box[1]->AsNumber(), Box[2]->AsNumber(), Box[3]->AsNumber()));
        M->SetScalarParameterValue(TEXT("BarArc"), Text(Bar, TEXT("kind"), FString()) == TEXT("arc") ? 1.0f : 0.0f);
        M->SetScalarParameterValue(TEXT("BarCells"), Number(Bar, TEXT("cells"), 40.0));
        M->SetScalarParameterValue(TEXT("BarRed"), Number(G, TEXT("red"), 0.85));
        M->SetVectorParameterValue(TEXT("Ink"), OpenGridCarFiles::Color(Look.GaugeColor, OpenGridCarFiles::Color(Text(G, TEXT("ink"), TEXT("f2f3f5")))));
    }
    // a point of the panel (0..1 from its upper left corner) in the cluster's own frame, which faces the driver
    auto On = [&](const TSharedPtr<FJsonObject>& D, double Out) { return FVector(Out, -(Number(D, TEXT("x"), 0.5) - 0.5) * W, (0.5 - Number(D, TEXT("y"), 0.5)) * H); };
    int32 i = 0;
    for (const TSharedPtr<FJsonValue>& Value : List(G, TEXT("dials")))
    {
        const TSharedPtr<FJsonObject> D = Value->AsObject();
        if (!bNeedles || !Flag(D, TEXT("needle"))) continue;
        const FTransform Rest(FQuat::Identity, On(D, 0.3), FVector(Number(D, TEXT("r"), 0.4) * H / 100.0));
        if (UStaticMeshComponent* N = Place(FString::Printf(TEXT("needle_%d"), i++), kCabin, TEXT("needle"), Parent, Rest))
        {
            Needles_.Add({N, FName(Text(D, TEXT("what"), TEXT("rpm"))), static_cast<float>(Number(D, TEXT("a0"), 225.0)), static_cast<float>(Number(D, TEXT("a1"), -45.0)), Rest});
        }
    }
    const FLinearColor Ink = GaugeId == TEXT("gg-cream") ? OpenGridCarFiles::Color(TEXT("#e8b070")) : OpenGridCarFiles::Color(Look.GaugeColor, OpenGridCarFiles::Color(Text(G, TEXT("ink"), TEXT("f2f3f5"))));
    i = 0;
    for (const TSharedPtr<FJsonValue>& Value : List(G, TEXT("digits")))
    {
        const TSharedPtr<FJsonObject> D = Value->AsObject();
        const FString Key = FString::Printf(TEXT("%s_digits_%d"), *Prefix, i++);
        TObjectPtr<UTextRenderComponent>& T = Texts_.FindOrAdd(Key);
        if (!T)
        {
            T = NewObject<UTextRenderComponent>(GetOwner());
            T->SetupAttachment(Parent);
            T->SetHorizontalAlignment(EHTA_Center);
            T->SetVerticalAlignment(EVRTA_TextCenter);
            T->SetCollisionEnabled(ECollisionEnabled::NoCollision);
            T->RegisterComponent();
        }
        T->SetRelativeLocation(On(D, 0.25));                   // text faces +X, as the cluster does
        T->SetWorldSize(static_cast<float>(Number(D, TEXT("h"), 0.1) * H));
        T->SetTextRenderColor(Ink.ToFColor(true));
        Used_.Add(Key);
        Digits_.Add({T, FName(Text(D, TEXT("what"), TEXT("gear"))), TEXT("?")});
    }
}

double UOpenGridCabinComponent::Reading(FName What) const
{
    const UOpenGridVehicleComponent* V = Vehicle_.Get();
    if (!V) return 0.0;
    if (What == kRpm) return V->EngineRpm;
    if (What == kSpeed) return FMath::Abs(V->SpeedKmh) / (bMilesPerHour ? 1.609344 : 1.0);
    if (What == kFuel) return V->FuelLiters;
    if (What == kWater) return V->CockpitVisuals.DashWaterTempC;
    if (What == kOil) return V->OilTempC;
    if (What == kBoost) return V->BoostBar;
    return 0.0;
}

FString UOpenGridCabinComponent::ReadingText(FName What) const
{
    const UOpenGridVehicleComponent* V = Vehicle_.Get();
    if (!V) return FString();
    if (What == kGear)
    {
        const int32 Gear = GearOf(*V);
        return Gear < 0 ? FString(TEXT("R")) : Gear == 0 ? FString(TEXT("N")) : FString::FromInt(Gear);
    }
    if (What == kBoost) return FString::Printf(TEXT("%.1f"), Reading(What));
    if (What == kTyres)
    {
        int32 T[4] = {0, 0, 0, 0};
        for (int32 i = 0; i < 4 && i < V->WheelStates.Num(); ++i) T[i] = FMath::RoundToInt(V->WheelStates[i].CarcassTempC);
        return FString::Printf(TEXT("%d %d<br>%d %d"), T[0], T[1], T[2], T[3]);
    }
    if (What == kRpm) return FString::FromInt(FMath::RoundToInt(Reading(What) / 10.0) * 10);
    return FString::FromInt(FMath::RoundToInt(Reading(What)));
}

void UOpenGridCabinComponent::UpdateDials(float DeltaTime)
{
    FuelMax_ = FMath::Max(FuelMax_, Reading(kFuel));
    auto Share = [&](FName What)
    {
        if (What == kRpm) return Reading(What) / RpmMax_;
        if (What == kSpeed) return Reading(What) / SpeedMax_;
        if (What == kFuel) return Reading(What) / FuelMax_;
        const FVector2D R = DialRange(What);
        return (Reading(What) - R.X) / (R.Y - R.X);
    };
    for (FNeedle& N : Needles_)
    {
        UStaticMeshComponent* Mesh = N.Mesh.Get();
        if (!Mesh) continue;
        const double Angle = FMath::DegreesToRadians(FMath::Lerp(static_cast<double>(N.From), static_cast<double>(N.To), FMath::Clamp(Share(N.What), 0.0, 1.03)));
        Mesh->SetRelativeRotation(N.Rest.GetRotation() * AboutX(-Angle));
    }
    const double Now = GetWorld() ? GetWorld()->GetTimeSeconds() : 0.0, Rpm = Share(kRpm);
    for (const TCHAR* Slot : {TEXT("gauge_face"), TEXT("gauge_face_wheel")})
    {
        if (const TObjectPtr<UMaterialInstanceDynamic>* M = Materials_.Find(Slot); M && *M) (*M)->SetScalarParameterValue(TEXT("BarFill"), FMath::Clamp(Rpm, 0.0, 1.0));
    }
    if (const TObjectPtr<UMaterialInstanceDynamic>* M = Materials_.Find(TEXT("shift_lights")); M && *M)
    {
        const TSharedPtr<FJsonObject> G = Child(Child(Data_, TEXT("gauges")), TEXT("gg-race"));
        const double Red = FMath::Max(1000.0, Number(G, TEXT("max"), 8000.0) * Number(G, TEXT("red"), 0.85)), R = Reading(kRpm) / Red;
        const bool bLimit = R > 0.975, bBlink = FMath::Fmod(Now, 0.130) < 0.075;
        (*M)->SetScalarParameterValue(TEXT("Lit"), bLimit && !bBlink ? 0.0 : FMath::Clamp((R - 0.70) / 0.26, 0.0, 1.0));
        (*M)->SetScalarParameterValue(TEXT("Flash"), bLimit && bBlink ? 1.0f : 0.0f);
    }
    if (Now - DigitsAt_ < 0.1) return;         // figures that change faster cannot be read
    DigitsAt_ = Now;
    for (FDigits& D : Digits_)
    {
        const FString New = ReadingText(D.What);
        if (New == D.Shown || !D.Text.IsValid()) continue;
        D.Shown = New;
        D.Text->SetText(FText::FromString(New));
    }
}

// ---- Movement -------------------------------------------------------------------------------------------------------

void UOpenGridCabinComponent::TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction)
{
    Super::TickComponent(DeltaTime, TickType, ThisTickFunction);
    const UOpenGridVehicleComponent* V = Vehicle_.Get();
    if (!Data_ || !V || DeltaTime <= 0.0f) return;
    const double Dt = FMath::Min(static_cast<double>(DeltaTime), 0.1), Now = GetWorld()->GetTimeSeconds();
    // In the browser game a turn about x (left), y (up), z (forward) is right-handed. Unreal's axes mirror that, so the same
    // turn about the same line has the opposite sign here: about z -> -X, about x -> +Y (whose direction is mirrored as well).
    auto Turn = [&](const TCHAR* Name, const FQuat& Q) { if (const TObjectPtr<USceneComponent>* P = Pivots_.Find(Name)) (*P)->SetRelativeRotation(Q); };

    const double Target = FMath::Clamp(static_cast<double>(V->SteerInput), -1.0, 1.0) * FMath::DegreesToRadians(WheelRangeDeg) * 0.5;
    WheelAngle_ += (Target - WheelAngle_) * FMath::Min(1.0, Dt * 30.0);
    Turn(TEXT("spin"), AboutX(-WheelAngle_));
    Turn(TEXT("pedal_throttle"), AboutY(0.28 * V->ThrottleInput));
    Turn(TEXT("pedal_brake"), AboutY(-0.16 * V->BrakeInput));
    Turn(TEXT("pedal_clutch"), AboutY(-0.30 * V->ClutchInput));

    // the lever: a gate of three rows, or a sequential one that is pushed and pulled
    const int32 Gear = GearOf(*V);
    if (Gear != LastGear_)
    {
        GearAt_ = Now;
        if (bSequential_) Lever_.Y = Gear > LastGear_ ? -0.22 : 0.22;
        LastGear_ = Gear;
    }
    if (bHasLever_)
    {
        if (bSequential_) Lever_ *= FMath::Exp(-Dt * 9.0);
        else
        {
            const double Row = Gear < 0 ? 1.5 : Gear == 0 ? 0.0 : (Gear - 1) / 2 - 1, Way = Gear == 0 ? 0.0 : Gear < 0 ? -1.0 : Gear % 2 ? 1.0 : -1.0;
            Lever_ = FMath::Lerp(Lever_, FVector2D(-Row * 0.17, Way * 0.20), FMath::Min(1.0, Dt * 14.0));
        }
        Turn(TEXT("stick"), AboutY(Lever_.Y) * AboutX(Lever_.X));
        Turn(TEXT("handbrake"), AboutY((bSequential_ ? -0.35 : 0.42) * V->HandbrakeInput));
    }
    UpdateHands();
    UpdateDials(DeltaTime);

    // what hangs from the mirror and nods on the dash, swung by the car
    if (bSeated_ && (Look.Hanger != TEXT("none") || Look.Toy != TEXT("none")))
    {
        const FVector Velocity = GetOwner()->GetVelocity();
        const double Left = -FVector::DotProduct(Velocity - LastVelocity_, GetRightVector()) / (100.0 * Dt);        // m/s2
        LastVelocity_ = Velocity;
        const double H = FMath::Min(Dt, 0.033);
        SwingSpeed_.X += (-FMath::Clamp(Left, -30.0, 30.0) * 5.0 - Swing_.X * 60.0 - SwingSpeed_.X * 1.6) * H;
        SwingSpeed_.Y += ((V->ThrottleInput - V->BrakeInput * 2.0) * 22.0 - Swing_.Y * 60.0 - SwingSpeed_.Y * 1.6) * H;
        Swing_ += SwingSpeed_ * H;
        Swing_.X = FMath::Clamp(Swing_.X, -0.8, 0.8);
        Swing_.Y = FMath::Clamp(Swing_.Y, -0.8, 0.8);
        Turn(TEXT("hanger"), AboutY(Swing_.Y) * AboutX(-Swing_.X));
        NodSpeed_ += ((SwingSpeed_.X + SwingSpeed_.Y) * 3.0 - Nod_ * 170.0 - NodSpeed_ * 3.0) * H;
        Nod_ += NodSpeed_ * H;
        Turn(TEXT("toy_head"), AboutY(Nod_ * 0.5) * AboutX(-Swing_.X * 0.5));
    }
}

/** Hands on the rim. Past a turn of the arms they slide along it; the one beside the lever goes there for a gear change. */
void UOpenGridCabinComponent::UpdateHands()
{
    if (Grips_.Num() < 2 || Limbs_.Num() < 2) return;
    const double Now = GetWorld() ? GetWorld()->GetTimeSeconds() : 0.0;
    const double Reach = bHasLever_ && LastGear_ != 0 ? FMath::Max(0.0, 1.0 - FMath::Abs(Now - GearAt_ - 0.16) / 0.20) : 0.0;
    const int32 LeverHand = Column_.GetLocation().Y <= 0.0 ? 1 : 0;             // wheel on the left: the right hand shifts
    for (int32 i = 0; i < 2; ++i)
    {
        FLimb& L = Limbs_[i];
        const FVector& G = Grips_[i].At;
        const double Start = FMath::Atan2(G.Z, -G.Y), A = Start + FMath::Clamp(WheelAngle_, -kHandsLimit, kHandsLimit);
        const double R = bFixedHands_ || FMath::Abs(WheelAngle_) < kHandsLimit ? FMath::Sqrt(G.Y * G.Y + G.Z * G.Z) : WheelRadius_ - 1.6;
        const double C = FMath::Cos(A), S = FMath::Sin(A), Way = i ? 1.0 : -1.0;
        FVector At = Column_.TransformPosition(FVector(G.X, -C * R, S * R));
        if (i == LeverHand && Reach > 0.0)
        {
            const FVector Knob = Shifter_.TransformPosition(StickAt_ + (AboutY(Lever_.Y) * AboutX(Lever_.X)).RotateVector(FVector(0.0, 0.0, 17.0)));
            At = FMath::Lerp(At, Knob, Reach * Reach * (3.0 - 2.0 * Reach));
        }
        const FVector Outward = Column_.TransformVectorNoScale(FVector(0.0, -C, S)).GetSafeNormal();
        FVector Along = Column_.TransformVectorNoScale(FVector(0.0, S * Way, C * Way)).GetSafeNormal();
        const FVector Side = Outward * L.Side;
        FVector Front = -FVector::CrossProduct(Side, Along);
        if (Front.X < 0.0) { Along = -Along; Front = -FVector::CrossProduct(Side, Along); }                     // the thumb is up when the wheel is straight
        L.Hand = FTransform(FQuat(FMatrix(Front, -Side, Along, FVector::ZeroVector)), DriverRoot_.InverseTransformPosition(At));
        const FString Key = L.Side > 0.0f ? TEXT("driver_hand_L") : TEXT("driver_hand_R");
        if (const TObjectPtr<UStaticMeshComponent>* Hand = Pieces_.Find(Key)) (*Hand)->SetRelativeTransform(L.Hand);
    }
    SolveArms();
}

/** Orientation with Y along the bone and X across the arm's bend. */
FQuat UOpenGridCabinComponent::ArmFrame(const FVector& Along, const FVector& Bend, double Sense)
{
    const FVector Y = Along.GetSafeNormal();
    FVector X = FVector::CrossProduct(Y, Bend) * Sense;
    if (!X.Normalize()) X = FVector::CrossProduct(Y, FVector(0.0, 0.0, 1.0)).GetSafeNormal();
    return FQuat(FMatrix(X, Y, FVector::CrossProduct(X, Y), FVector::ZeroVector));
}

/** Bends both arms from the shoulders to the wrists of the hands. */
void UOpenGridCabinComponent::SolveArms()
{
    if (!bArmsReady_ || !Arms_ || !Arms_->IsVisible()) return;
    Arms_->SetBoneTransformByName(TEXT("arm_root"), ArmRootRest_ * DriverBody_, EBoneSpaces::ComponentSpace);
    for (const FLimb& L : Limbs_)
    {
        const FVector Shoulder = DriverBody_.TransformPosition(L.Shoulder), Wrist = L.Hand.TransformPosition(L.WristInHand);
        const double Upper0 = FVector::Dist(L.Shoulder, L.Elbow), Lower0 = FVector::Dist(L.Elbow, L.Wrist);
        FVector Way = Wrist - Shoulder;
        const double Reach = FMath::Max(22.0, Way.Size()), Stretch = FMath::Max(1.0, Reach / ((Upper0 + Lower0) * 0.995));
        const double Upper = Upper0 * Stretch, Lower = Lower0 * Stretch;
        Way = Way.GetSafeNormal();
        const double C = FMath::Clamp((Upper * Upper + Reach * Reach - Lower * Lower) / (2.0 * Upper * Reach), -1.0, 1.0);
        FVector Down(-0.10, -L.Side * 0.62, -1.0);                                  // where elbows go
        Down = (Down - Way * FVector::DotProduct(Down, Way)).GetSafeNormal();
        const FVector Elbow = Shoulder + Way * (Upper * C) + Down * (Upper * FMath::Sqrt(FMath::Max(0.0, 1.0 - C * C)));
        const FVector U = Elbow - Shoulder, F = Wrist - Elbow, U0 = L.Elbow - L.Shoulder, F0 = L.Wrist - L.Elbow;
        const FQuat UpperQ = ArmFrame(U, F, 1.0) * ArmFrame(U0, F0, 1.0).Inverse() * L.UpperRest.GetRotation();
        const FQuat LowerQ = ArmFrame(F, -U, -1.0) * ArmFrame(F0, -U0, -1.0).Inverse() * L.LowerRest.GetRotation();
        const bool bLeft = L.Side > 0.0f;
        Arms_->SetBoneTransformByName(bLeft ? TEXT("arm_upL") : TEXT("arm_upR"), FTransform(UpperQ, Shoulder, L.UpperRest.GetScale3D() * Stretch), EBoneSpaces::ComponentSpace);
        Arms_->SetBoneTransformByName(bLeft ? TEXT("arm_loL") : TEXT("arm_loR"), FTransform(LowerQ, Elbow, L.LowerRest.GetScale3D() * Stretch), EBoneSpaces::ComponentSpace);
    }
}
