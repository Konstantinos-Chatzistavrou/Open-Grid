// Apache-2.0 — see OpenGridCustomizationComponent.h
#include "OpenGridCustomizationComponent.h"

#include "Components/MeshComponent.h"
#include "Components/SkeletalMeshComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Dom/JsonObject.h"
#include "Engine/StaticMesh.h"
#include "GameFramework/Actor.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "OpenGridCabinComponent.h"
#include "OpenGridCarFiles.h"
#include "OpenGridVehicleComponent.h"
#include "Policies/CondensedJsonPrintPolicy.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

DEFINE_LOG_CATEGORY_STATIC(LogOpenGridCustomization, Log, All);

namespace
{
struct FPaintFinishPreset
{
    float Clearcoat = 1.0f;
    float ClearcoatRoughness = 0.020f;
    float Roughness = 0.22f;
    float Metallic = 0.45f;
    float FlakeStrength = 0.18f;
    float FlopStrength = 0.32f;
};

// Mirrors CAR_PAINT_FINISHES in web/src/gpu/materials/carPaint.ts.
FPaintFinishPreset ResolvePaintFinish(const FString& FinishName)
{
    const FString Lower = FinishName.ToLower();
    if (Lower == TEXT("satin"))    return {0.35f, 0.120f, 0.42f, 0.32f, 0.08f, 0.18f};
    if (Lower == TEXT("metallic")) return {1.00f, 0.028f, 0.18f, 0.88f, 0.48f, 0.58f};
    if (Lower == TEXT("pearl"))    return {1.00f, 0.020f, 0.20f, 0.65f, 0.36f, 0.85f};
    if (Lower == TEXT("candy"))    return {1.00f, 0.012f, 0.14f, 0.94f, 0.55f, 0.72f};
    if (Lower == TEXT("matte"))    return {0.04f, 0.500f, 0.72f, 0.15f, 0.00f, 0.06f};
    return {1.00f, 0.020f, 0.22f, 0.45f, 0.18f, 0.32f};   // gloss default
}

void ResolveRimFinish(const FString& RimFinishName, float& OutMetallic, float& OutRoughness)
{
    const FString Lower = RimFinishName.ToLower();
    if (Lower == TEXT("gloss"))      { OutMetallic = 0.55f; OutRoughness = 0.18f; }
    else if (Lower == TEXT("satin")) { OutMetallic = 0.70f; OutRoughness = 0.38f; }
    else if (Lower == TEXT("matte")) { OutMetallic = 0.35f; OutRoughness = 0.70f; }
    else                             { OutMetallic = 1.00f; OutRoughness = 0.05f; }   // chrome default
}

// Arch flare width (m) matching WIDEBODY in web/src/scene/parts/widebody.ts.
float WidebodyArchWidthMeters(const FString& FendersId)
{
    const FString Key = FendersId.ToLower();
    if (Key == TEXT("fender-smooth"))        return 0.022f;
    if (Key == TEXT("fender-plus"))          return 0.038f;
    if (Key == TEXT("fender-wide") || Key == TEXT("widebody_street")) return 0.060f;
    if (Key == TEXT("fender-bolt"))          return 0.070f;
    if (Key == TEXT("fender-rs-louvre"))     return 0.082f;
    if (Key == TEXT("fender-race") || Key == TEXT("widebody_race"))   return 0.086f;
    if (Key == TEXT("fender-integrale-box")) return 0.092f;
    if (Key == TEXT("fender-extreme") || Key == TEXT("widebody_gt"))  return 0.110f;
    return 0.0f;
}

bool IsStockOrEmpty(const FString& Id)
{
    return Id.IsEmpty() || Id.Equals(TEXT("stock"), ESearchCase::IgnoreCase);
}

bool IsNoneId(const FString& Id)
{
    return Id.Equals(TEXT("none"), ESearchCase::IgnoreCase);
}

const FName kSocketWing(TEXT("SOCKET_Wing"));
const FName kWheelSockets[4] = {
    FName(TEXT("SOCKET_Wheel_FL")),
    FName(TEXT("SOCKET_Wheel_FR")),
    FName(TEXT("SOCKET_Wheel_RL")),
    FName(TEXT("SOCKET_Wheel_RR")),
};
const FName kMorphWidebodyStreet(TEXT("widebody_street"));
const FName kMorphWidebodyRace(TEXT("widebody_race"));
}  // namespace

UOpenGridCustomizationComponent::UOpenGridCustomizationComponent()
{
    PrimaryComponentTick.bCanEverTick = false;
    PaintMaterialSlotIndices.Add(0);
}

void UOpenGridCustomizationComponent::BeginPlay()
{
    Super::BeginPlay();
    ResolveOwnerMeshes();
    ApplyLook(CurrentLook);
}

void UOpenGridCustomizationComponent::BindPawnMeshes(USkeletalMeshComponent* InDeformableBody,
                                                     UStaticMeshComponent* InStaticBody,
                                                     UStaticMeshComponent* InStockWing,
                                                     const TArray<UStaticMeshComponent*>& InWheels,
                                                     const TArray<UStaticMeshComponent*>& InCalipers)
{
    DeformableBodyMesh_ = InDeformableBody;
    StaticBodyMesh_ = InStaticBody;
    if (InStockWing)
    {
        StockWingMesh = InStockWing;
    }

    WheelMeshes_.Reset();
    for (UStaticMeshComponent* W : InWheels)
    {
        WheelMeshes_.Add(W);
    }

    CaliperMeshes_.Reset();
    for (UStaticMeshComponent* C : InCalipers)
    {
        CaliperMeshes_.Add(C);
    }
}

void UOpenGridCustomizationComponent::ResolveOwnerMeshes()
{
    AActor* Owner = GetOwner();
    if (!Owner) return;

    if (!DeformableBodyMesh_.IsValid())
    {
        DeformableBodyMesh_ = Owner->FindComponentByClass<USkeletalMeshComponent>();
    }

    if (!StaticBodyMesh_.IsValid() || !StockWingMesh)
    {
        TArray<UStaticMeshComponent*> StaticMeshes;
        Owner->GetComponents<UStaticMeshComponent>(StaticMeshes);
        for (UStaticMeshComponent* SM : StaticMeshes)
        {
            if (!SM) continue;
            const FString CompName = SM->GetName();
            if (!StaticBodyMesh_.IsValid() && CompName.Contains(TEXT("BodyMesh")))
            {
                StaticBodyMesh_ = SM;
            }
            if (!StockWingMesh && (CompName.Equals(TEXT("StockWingMesh"), ESearchCase::IgnoreCase) ||
                                   CompName.Equals(TEXT("stock_wing"), ESearchCase::IgnoreCase)))
            {
                StockWingMesh = SM;
            }
        }
    }
}

USceneComponent* UOpenGridCustomizationComponent::GetAttachmentRoot() const
{
    if (USkeletalMeshComponent* Skel = DeformableBodyMesh_.Get())
    {
        if (Skel->GetSkeletalMeshAsset() && Skel->IsVisible())
        {
            return Skel;
        }
    }
    if (UStaticMeshComponent* Static = StaticBodyMesh_.Get())
    {
        return Static;
    }
    if (AActor* Owner = GetOwner())
    {
        return Owner->GetRootComponent();
    }
    return nullptr;
}

UMeshComponent* UOpenGridCustomizationComponent::GetActiveBodyMesh() const
{
    if (USkeletalMeshComponent* Skel = DeformableBodyMesh_.Get())
    {
        if (Skel->GetSkeletalMeshAsset() && Skel->IsVisible())
        {
            return Skel;
        }
    }
    return StaticBodyMesh_.Get();
}

UStaticMesh* UOpenGridCustomizationComponent::ResolvePartMesh(const FString& PartId, const TCHAR* Suffix) const
{
    if (IsStockOrEmpty(PartId) || IsNoneId(PartId)) return nullptr;

    if (Suffix && Suffix[0] != TEXT('\0'))
    {
        const FName SuffixedKey(*(PartId + Suffix));
        if (const TSoftObjectPtr<UStaticMesh>* Found = PartMeshRegistry.Find(SuffixedKey))
        {
            return Found->LoadSynchronous();
        }
    }

    const FName DirectKey(*PartId);
    if (const TSoftObjectPtr<UStaticMesh>* Found = PartMeshRegistry.Find(DirectKey))
    {
        return Found->LoadSynchronous();
    }
    const FString Id = PartId + (Suffix ? Suffix : TEXT(""));
    if (UStaticMesh* Own = OpenGridCarFiles::LoadMesh(CarId, TEXT("Parts"), Id)) return Own;
    return OpenGridCarFiles::LoadMesh(CarId, TEXT("Rims"), Id);
}

void UOpenGridCustomizationComponent::LoadFit()
{
    if (CarId.IsEmpty())
    {
        if (const UOpenGridVehicleComponent* Vehicle = GetOwner() ? GetOwner()->FindComponentByClass<UOpenGridVehicleComponent>() : nullptr)
        {
            CarId = OpenGridCarFiles::CarIdFromConfig(Vehicle->CarConfigRelativePath);
        }
    }
    if (FitCar_ == CarId) return;
    FitCar_ = CarId;
    RimFit_.Reset();
    StockRimSlots_.Reset();
    StockTyreSlots_.Reset();
    const TSharedPtr<FJsonObject> Fit = OpenGridCarFiles::LoadCarJson(TEXT("fit"), CarId);
    if (!Fit)
    {
        UE_LOG(LogOpenGridCustomization, Warning, TEXT("%s has no fit data: run tools/ue5/export_cars_for_ue.mjs, then tools/ue5/stage_ue5_data.mjs"), *CarId);
        return;
    }
    const TArray<TSharedPtr<FJsonValue>>* Rims = nullptr;
    if (Fit->TryGetArrayField(TEXT("rims"), Rims))
    {
        for (const TSharedPtr<FJsonValue>& Value : *Rims)
        {
            const TSharedPtr<FJsonObject> R = Value->AsObject();
            FRimFit& F = RimFit_.AddDefaulted_GetRef();
            R->TryGetNumberField(TEXT("offset_cm"), F.OffsetCm);
            F.Scale = OpenGridCarFiles::ReadVector(*R, TEXT("scale"));
        }
    }
    const TSharedPtr<FJsonObject>* Slots = nullptr;
    if (Fit->TryGetObjectField(TEXT("wheel_slots"), Slots))
    {
        (*Slots)->TryGetStringArrayField(TEXT("rim"), StockRimSlots_);
        (*Slots)->TryGetStringArrayField(TEXT("tyre"), StockTyreSlots_);
    }
}

/** A hidden slot wears a material with nothing in it; taking that off brings back the mesh's own. */
void UOpenGridCustomizationComponent::HideSlots(UMeshComponent* Mesh, const TArray<FString>& Names, bool bHide) const
{
    if (!Mesh || !HiddenMaterial_) return;
    const TArray<FName> Slots = Mesh->GetMaterialSlotNames();
    for (int32 i = 0; i < Slots.Num(); ++i)
    {
        if (!Names.Contains(Slots[i].ToString())) continue;
        if (bHide) Mesh->SetMaterial(i, HiddenMaterial_);
        else if (Mesh->GetMaterial(i) == HiddenMaterial_) Mesh->SetMaterial(i, nullptr);
    }
}

void UOpenGridCustomizationComponent::HidePanels(UMeshComponent* Mesh) const
{
    if (!Mesh || !HiddenMaterial_) return;
    const TArray<FName> Slots = Mesh->GetMaterialSlotNames();
    for (int32 i = 0; i < Slots.Num(); ++i)
    {
        FString Material, Panel;
        if (!Slots[i].ToString().Split(TEXT("__"), &Material, &Panel, ESearchCase::CaseSensitive, ESearchDir::FromEnd)) continue;
        if (HiddenPanels_.Contains(Panel)) Mesh->SetMaterial(i, HiddenMaterial_);
        else if (Mesh->GetMaterial(i) == HiddenMaterial_) Mesh->SetMaterial(i, nullptr);
    }
}

void UOpenGridCustomizationComponent::ApplyPanelPart(TObjectPtr<UStaticMeshComponent>& Slot, FName ComponentName, const TCHAR* Panel, const FString& PartId, const TCHAR* Suffix)
{
    ApplySocketPart(Slot, ComponentName, NAME_None, PartId, Suffix);
    // a part that was not imported leaves the car its own panel
    if (Panel && ((Slot && Slot->IsVisible()) || IsNoneId(PartId))) HiddenPanels_.Add(Panel);
}

UStaticMeshComponent* UOpenGridCustomizationComponent::GetOrCreatePartComponent(
    TObjectPtr<UStaticMeshComponent>& Slot, FName ComponentName)
{
    if (Slot) return Slot.Get();
    AActor* Owner = GetOwner();
    if (!Owner) return nullptr;

    UStaticMeshComponent* Comp = NewObject<UStaticMeshComponent>(Owner, ComponentName);
    if (!Comp) return nullptr;

    Comp->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    Comp->SetGenerateOverlapEvents(false);
    Comp->SetVisibility(false);
    Comp->RegisterComponent();
    Slot = Comp;
    return Comp;
}

void UOpenGridCustomizationComponent::ApplySocketPart(TObjectPtr<UStaticMeshComponent>& Slot,
                                                      FName ComponentName,
                                                      FName SocketName,
                                                      const FString& PartId,
                                                      const TCHAR* Suffix)
{
    UStaticMesh* MeshAsset = ResolvePartMesh(PartId, Suffix);
    if (!MeshAsset)
    {
        if (Slot)
        {
            Slot->SetStaticMesh(nullptr);
            Slot->SetVisibility(false);
        }
        return;
    }

    UStaticMeshComponent* Comp = GetOrCreatePartComponent(Slot, ComponentName);
    if (!Comp) return;

    USceneComponent* Parent = GetAttachmentRoot();
    if (Parent)
    {
        const FName EffectiveSocket = (SocketName != NAME_None && Parent->DoesSocketExist(SocketName))
                                          ? SocketName
                                          : NAME_None;
        Comp->AttachToComponent(Parent, FAttachmentTransformRules::SnapToTargetNotIncludingScale, EffectiveSocket);
    }

    Comp->SetStaticMesh(MeshAsset);
    Comp->SetRelativeLocation(FVector::ZeroVector);
    Comp->SetRelativeRotation(FRotator::ZeroRotator);
    Comp->SetRelativeScale3D(FVector::OneVector);
    Comp->SetVisibility(true);
}

void UOpenGridCustomizationComponent::ApplyRimParts()
{
    RimPartMeshes_.SetNum(4);
    TyrePartMeshes_.SetNum(4);
    USceneComponent* BodyRoot = GetAttachmentRoot();
    static const TCHAR* Corner[4] = {TEXT("FL"), TEXT("FR"), TEXT("RL"), TEXT("RR")};

    for (int32 i = 0; i < 4; ++i)
    {
        UStaticMeshComponent* WheelComp = WheelMeshes_.IsValidIndex(i) ? WheelMeshes_[i].Get() : nullptr;
        const bool bRear = i > 1, bRight = i % 2 == 1;
        const FString& RimId = bRear && CurrentLook.RearRimsId != TEXT("same") ? CurrentLook.RearRimsId : CurrentLook.RimsId;
        // the meshes are built for the left side, their outer face to the left; on the right they are turned round
        const FQuat Side = bRight ? FQuat(FVector::UpVector, UE_DOUBLE_PI) : FQuat::Identity;
        const FRimFit Fit = RimFit_.IsValidIndex(i) ? RimFit_[i] : FRimFit();

        auto Put = [&](TObjectPtr<UStaticMeshComponent>& Slot, const TCHAR* Kind, UStaticMesh* Mesh, const FTransform& At) -> bool
        {
            if (!Mesh)
            {
                if (Slot) { Slot->SetStaticMesh(nullptr); Slot->SetVisibility(false); }
                return false;
            }
            UStaticMeshComponent* Comp = GetOrCreatePartComponent(Slot, FName(FString::Printf(TEXT("Custom%s%s"), Kind, Corner[i])));
            // on the wheel it spins and steers with the physics; a showroom car without wheels has the body's sockets
            USceneComponent* Parent = WheelComp ? static_cast<USceneComponent*>(WheelComp) : BodyRoot;
            if (!Comp || !Parent) return false;
            Comp->AttachToComponent(Parent, FAttachmentTransformRules::SnapToTargetNotIncludingScale, Parent->DoesSocketExist(kWheelSockets[i]) ? kWheelSockets[i] : NAME_None);
            Comp->SetStaticMesh(Mesh);
            Comp->SetRelativeTransform(At);
            Comp->SetVisibility(true);
            return true;
        };
        const bool bRim = Put(RimPartMeshes_[i], TEXT("Rim"), ResolvePartMesh(RimId), FTransform(Side, FVector(0.0, Fit.OffsetCm, 0.0), Fit.Scale));
        const bool bTyre = Put(TyrePartMeshes_[i], TEXT("Tyre"), ResolvePartMesh(CurrentLook.TyresId, bRear ? TEXT("_R") : TEXT("_F")), FTransform(Side));
        HideSlots(WheelComp, StockRimSlots_, bRim);
        HideSlots(WheelComp, StockTyreSlots_, bTyre);
    }
}

void UOpenGridCustomizationComponent::ApplyWidebodyMorphs(const FString& FendersId)
{
    USkeletalMeshComponent* Skel = DeformableBodyMesh_.Get();
    if (!Skel || !Skel->GetSkeletalMeshAsset()) return;

    float StreetWeight = 0.0f;
    float RaceWeight = 0.0f;
    const FString Key = FendersId.ToLower();

    if (Key == TEXT("fender-smooth"))
    {
        StreetWeight = 0.40f;
    }
    else if (Key == TEXT("fender-plus"))
    {
        StreetWeight = 0.70f;
    }
    else if (Key == TEXT("fender-wide") || Key == TEXT("widebody_street"))
    {
        StreetWeight = 1.00f;
    }
    else if (Key == TEXT("fender-bolt"))
    {
        StreetWeight = 1.00f;
        RaceWeight = 0.25f;
    }
    else if (Key == TEXT("fender-rs-louvre"))
    {
        RaceWeight = 0.90f;
    }
    else if (Key == TEXT("fender-race") || Key == TEXT("widebody_race") ||
             Key == TEXT("fender-integrale-box") || Key == TEXT("fender-extreme") || Key == TEXT("widebody_gt"))
    {
        RaceWeight = 1.00f;
    }

    Skel->SetMorphTarget(kMorphWidebodyStreet, StreetWeight);
    Skel->SetMorphTarget(kMorphWidebodyRace, RaceWeight);
}

UMaterialInstanceDynamic* UOpenGridCustomizationComponent::GetOrCreateDynamicMaterial(UMeshComponent* Mesh, int32 SlotIndex)
{
    if (!Mesh || SlotIndex < 0 || SlotIndex >= Mesh->GetNumMaterials()) return nullptr;
    if (UMaterialInstanceDynamic* Existing = Cast<UMaterialInstanceDynamic>(Mesh->GetMaterial(SlotIndex)))
    {
        return Existing;
    }
    return Mesh->CreateAndSetMaterialInstanceDynamic(SlotIndex);
}

void UOpenGridCustomizationComponent::ApplyMaterialParameters()
{
    PaintMaterials_.Reset();
    AeroMaterials_.Reset();
    RimMaterials_.Reset();
    CaliperMaterials_.Reset();

    const FLinearColor BaseColor = ParseHexColor(CurrentLook.PaintHex, FLinearColor(0.53f, 0.01f, 0.01f, 1.0f));
    const FLinearColor LiveryColor = ParseHexColor(CurrentLook.LiveryColorHex, FLinearColor::White);
    const bool bGlowEnabled = !CurrentLook.UnderglowHex.IsEmpty();
    const FLinearColor UnderglowColor = bGlowEnabled
                                            ? ParseHexColor(CurrentLook.UnderglowHex, FLinearColor::Black)
                                            : FLinearColor::Black;
    const FPaintFinishPreset Finish = ResolvePaintFinish(CurrentLook.Finish);

    // Every slot the exporter named og_paint... is paint, on the body and on the parts made of the car's own panels. A mesh
    // without such a slot (one of your own) uses PaintMaterialSlotIndices.
    UMaterialInterface* PaintParent = OpenGridCarFiles::LoadMaterial(*(TEXT("MI_Paint_") + OpenGridCarFiles::AssetName(CarId)));
    if (!PaintParent) PaintParent = OpenGridCarFiles::LoadMaterial(TEXT("M_OG_CarPaint"));
    for (UMeshComponent* Mesh : {static_cast<UMeshComponent*>(DeformableBodyMesh_.Get()), static_cast<UMeshComponent*>(StaticBodyMesh_.Get())})
    {
        if (Mesh && !PaintParent && Mesh->GetNumMaterials() > 0) PaintParent = Mesh->GetMaterial(0);
    }
    if (const UMaterialInstanceDynamic* Mid = Cast<UMaterialInstanceDynamic>(PaintParent)) PaintParent = Mid->Parent;
    auto UpdatePaintMid = [&](UMeshComponent* Mesh, bool bBody)
    {
        if (!Mesh || (!bBody && !Mesh->IsVisible())) return;
        const TArray<FName> Names = Mesh->GetMaterialSlotNames();
        bool bNamed = false;
        for (int32 i = 0; i < Names.Num(); ++i)
        {
            if (!Names[i].ToString().StartsWith(TEXT("og_paint"))) continue;
            bNamed = true;
            if (Mesh->GetMaterial(i) == HiddenMaterial_ && HiddenMaterial_) continue;
            if (PaintParent && !Cast<UMaterialInstanceDynamic>(Mesh->GetMaterial(i))) Mesh->SetMaterial(i, PaintParent);
            if (UMaterialInstanceDynamic* Mid = GetOrCreateDynamicMaterial(Mesh, i)) PaintMaterials_.AddUnique(Mid);
        }
        if (bNamed || !bBody) return;
        for (const int32 SlotIdx : PaintMaterialSlotIndices)
        {
            if (UMaterialInstanceDynamic* Mid = GetOrCreateDynamicMaterial(Mesh, SlotIdx)) PaintMaterials_.AddUnique(Mid);
        }
    };
    UStaticMeshComponent* const Parts[] = {
        WingPartMesh_, SplitterPartMesh_, DiffuserPartMesh_, SkirtLeftPartMesh_, FrontPartMesh_, RearPartMesh_, HoodPartMesh_,
        TrunkPartMesh_, RoofPartMesh_, DoorLeftPartMesh_, DoorRightPartMesh_, CanardPartMesh_, TipPartMesh_
    };
    UpdatePaintMid(DeformableBodyMesh_.Get(), true);
    UpdatePaintMid(StaticBodyMesh_.Get(), true);
    UpdatePaintMid(StockWingMesh, false);
    for (UStaticMeshComponent* Part : Parts) UpdatePaintMid(Part, false);

    for (UMaterialInstanceDynamic* Mid : PaintMaterials_)
    {
        if (!Mid) continue;
        Mid->SetVectorParameterValue(TEXT("BaseColor"), BaseColor);
        Mid->SetVectorParameterValue(TEXT("LiveryColor"), LiveryColor);
        Mid->SetVectorParameterValue(TEXT("UnderglowColor"), UnderglowColor);

        Mid->SetScalarParameterValue(TEXT("Clearcoat"), Finish.Clearcoat);
        Mid->SetScalarParameterValue(TEXT("ClearcoatRoughness"), Finish.ClearcoatRoughness);
        Mid->SetScalarParameterValue(TEXT("Roughness"), Finish.Roughness);
        Mid->SetScalarParameterValue(TEXT("Metallic"), Finish.Metallic);
        Mid->SetScalarParameterValue(TEXT("FlakeStrength"), Finish.FlakeStrength);
        Mid->SetScalarParameterValue(TEXT("FlopStrength"), Finish.FlopStrength);
        Mid->SetScalarParameterValue(TEXT("LiveryStyle"), static_cast<float>(FMath::Clamp(CurrentLook.Livery, 0, 4)));
        Mid->SetScalarParameterValue(TEXT("DirtWear"), FMath::Clamp(DirtWear, 0.0f, 1.0f));
        Mid->SetScalarParameterValue(TEXT("ScuffWear"), FMath::Clamp(ScuffWear, 0.0f, 1.0f));
        Mid->SetScalarParameterValue(TEXT("UnderglowStrength"), bGlowEnabled ? 1.0f : 0.0f);
        Mid->SetScalarParameterValue(TEXT("WindowTint"), static_cast<float>(FMath::Clamp(CurrentLook.WindowTint, 0, 2)));
        Mid->SetScalarParameterValue(TEXT("SmokedTails"), CurrentLook.SmokedTails ? 1.0f : 0.0f);
    }

    // Aero modular parts material parameters (carbon / gloss / matte / body colour)
    const FString AeroLower = CurrentLook.AeroFinish.ToLower();
    FLinearColor AeroColor(0.04f, 0.045f, 0.05f, 1.0f);
    float AeroRoughness = 0.28f;
    float AeroMetallic = 0.20f;
    float AeroFlat = 0.0f;
    if (AeroLower == TEXT("gloss"))      { AeroRoughness = 0.14f; AeroFlat = 1.0f; }
    else if (AeroLower == TEXT("matte")) { AeroRoughness = 0.65f; AeroFlat = 1.0f; }
    else if (AeroLower == TEXT("body"))  { AeroColor = BaseColor; AeroRoughness = Finish.Roughness; AeroMetallic = Finish.Metallic; AeroFlat = 1.0f; }

    // one of our masters on every slot of that name; a slot of another name keeps what it was imported with
    auto Named = [&](UStaticMeshComponent* Mesh, const TCHAR* SlotName, const TCHAR* Master, TArray<TObjectPtr<UMaterialInstanceDynamic>>& Into)
    {
        if (!Mesh || !Mesh->IsVisible()) return;
        const int32 i = Mesh->GetMaterialIndex(SlotName);
        if (i == INDEX_NONE) return;
        if (!Cast<UMaterialInstanceDynamic>(Mesh->GetMaterial(i)))
        {
            if (UMaterialInterface* Parent = OpenGridCarFiles::LoadMaterial(Master)) Mesh->SetMaterial(i, Parent);
        }
        if (UMaterialInstanceDynamic* Mid = GetOrCreateDynamicMaterial(Mesh, i)) Into.Add(Mid);
    };
    for (UStaticMeshComponent* Part : Parts) Named(Part, TEXT("og_aero"), TEXT("M_OG_CarAero"), AeroMaterials_);
    for (UMaterialInstanceDynamic* Mid : AeroMaterials_)
    {
        Mid->SetVectorParameterValue(TEXT("BaseColor"), AeroColor);
        Mid->SetScalarParameterValue(TEXT("Roughness"), AeroRoughness);
        Mid->SetScalarParameterValue(TEXT("Metallic"), AeroMetallic);
        Mid->SetScalarParameterValue(TEXT("AeroFlat"), AeroFlat);
    }
    TArray<TObjectPtr<UMaterialInstanceDynamic>> Tips;
    Named(TipPartMesh_, TEXT("og_exhaust"), TEXT("M_OG_CarMetal"), Tips);
    for (UMaterialInstanceDynamic* Mid : Tips)
    {
        const bool bBlack = CurrentLook.ExhaustFinish == TEXT("black"), bTitanium = CurrentLook.ExhaustFinish == TEXT("titanium");
        Mid->SetVectorParameterValue(TEXT("BaseColor"), bBlack ? FLinearColor(0.01f, 0.01f, 0.011f) : bTitanium ? FLinearColor(0.30f, 0.24f, 0.34f) : FLinearColor(0.81f, 0.82f, 0.86f));
        Mid->SetScalarParameterValue(TEXT("Metallic"), 1.0f);
        Mid->SetScalarParameterValue(TEXT("Roughness"), bBlack ? 0.30f : bTitanium ? 0.22f : 0.05f);
    }

    // Rim colour & finish
    const FLinearColor RimColor = ParseHexColor(CurrentLook.RimColorHex, FLinearColor(0.32f, 0.35f, 0.40f, 1.0f));
    float RimMetallic = 1.0f;
    float RimRoughness = 0.05f;
    ResolveRimFinish(CurrentLook.RimFinish, RimMetallic, RimRoughness);

    for (UStaticMeshComponent* Rim : RimPartMeshes_) Named(Rim, TEXT("og_rim"), TEXT("M_OG_CarMetal"), RimMaterials_);
    for (UMaterialInstanceDynamic* Mid : RimMaterials_)
    {
        Mid->SetVectorParameterValue(TEXT("BaseColor"), RimColor);
        Mid->SetScalarParameterValue(TEXT("Metallic"), RimMetallic);
        Mid->SetScalarParameterValue(TEXT("Roughness"), RimRoughness);
    }

    // Brake caliper colour
    const FLinearColor CaliperColor = ParseHexColor(CurrentLook.CaliperHex, FLinearColor(0.53f, 0.01f, 0.01f, 1.0f));
    for (const TWeakObjectPtr<UStaticMeshComponent>& CaliperWeak : CaliperMeshes_)
    {
        if (UStaticMeshComponent* CaliperComp = CaliperWeak.Get())
        {
            if (UMaterialInstanceDynamic* Mid = GetOrCreateDynamicMaterial(CaliperComp, 0))
            {
                Mid->SetVectorParameterValue(TEXT("BaseColor"), CaliperColor);
                CaliperMaterials_.Add(Mid);
            }
        }
    }
}

void UOpenGridCustomizationComponent::ApplyLook(const FOpenGridCarLook& Look)
{
    CurrentLook = Look;
    CurrentLook.Livery = FMath::Clamp(CurrentLook.Livery, 0, 4);
    CurrentLook.WindowTint = FMath::Clamp(CurrentLook.WindowTint, 0, 2);

    ResolveOwnerMeshes();

    // Hide StockWingMesh when a custom wing or "none" is selected; show it for "stock".
    const bool bKeepStockWing = IsStockOrEmpty(CurrentLook.WingId);
    if (StockWingMesh)
    {
        StockWingMesh->SetVisibility(bKeepStockWing);
    }

    ApplySocketPart(WingPartMesh_, TEXT("CustomWingMesh"), kSocketWing, CurrentLook.WingId);
    LoadFit();
    if (!HiddenMaterial_) HiddenMaterial_ = OpenGridCarFiles::LoadMaterial(TEXT("M_OG_CarHidden"));
    HiddenPanels_.Reset();
    ApplyPanelPart(SplitterPartMesh_, TEXT("CustomSplitterMesh"), TEXT("splitter"), CurrentLook.SplitterId);
    ApplyPanelPart(DiffuserPartMesh_, TEXT("CustomDiffuserMesh"), nullptr, CurrentLook.DiffuserId);
    ApplyPanelPart(SkirtLeftPartMesh_, TEXT("CustomSkirtMesh"), TEXT("skirt"), CurrentLook.SkirtId);      // one mesh for both sides
    ApplyPanelPart(FrontPartMesh_, TEXT("CustomFrontMesh"), TEXT("front"), CurrentLook.FrontBumperId);
    ApplyPanelPart(RearPartMesh_, TEXT("CustomRearMesh"), TEXT("rear"), CurrentLook.RearBumperId);
    ApplyPanelPart(HoodPartMesh_, TEXT("CustomHoodMesh"), TEXT("hood"), CurrentLook.HoodId);
    ApplyPanelPart(TrunkPartMesh_, TEXT("CustomTrunkMesh"), TEXT("trunk"), CurrentLook.TrunkId);
    ApplyPanelPart(RoofPartMesh_, TEXT("CustomRoofMesh"), TEXT("roof"), CurrentLook.RoofId);
    ApplyPanelPart(DoorLeftPartMesh_, TEXT("CustomDoorLeftMesh"), TEXT("doorL"), CurrentLook.DoorsId, TEXT("_L"));
    ApplyPanelPart(DoorRightPartMesh_, TEXT("CustomDoorRightMesh"), TEXT("doorR"), CurrentLook.DoorsId, TEXT("_R"));
    ApplyPanelPart(CanardPartMesh_, TEXT("CustomCanardMesh"), nullptr, CurrentLook.CanardsId);
    ApplyPanelPart(TipPartMesh_, TEXT("CustomTipMesh"), TEXT("exhaust"), CurrentLook.TipsId);
    const UOpenGridCabinComponent* Cabin = GetOwner() ? GetOwner()->FindComponentByClass<UOpenGridCabinComponent>() : nullptr;
    if (Cabin && Cabin->HasBuiltCabin()) HiddenPanels_.Add(TEXT("liner"));       // our door cards take the place of the body's
    HidePanels(DeformableBodyMesh_.Get());
    HidePanels(StaticBodyMesh_.Get());

    ApplyRimParts();
    ApplyWidebodyMorphs(CurrentLook.FendersId);
    ApplyMaterialParameters();

    OnLookApplied.Broadcast(CurrentLook);
}

bool UOpenGridCustomizationComponent::ApplyLookFromJson(const FString& JsonString)
{
    if (JsonString.IsEmpty()) return false;

    TSharedPtr<FJsonObject> Obj;
    const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(JsonString);
    if (!FJsonSerializer::Deserialize(Reader, Obj) || !Obj.IsValid())
    {
        UE_LOG(LogOpenGridCustomization, Warning, TEXT("ApplyLookFromJson: failed to parse JSON"));
        return false;
    }

    FOpenGridCarLook Parsed = CurrentLook;
    auto ReadStr = [&](const TCHAR* PrimaryKey, const TCHAR* AltKey, FString& Target)
    {
        FString Val;
        if (Obj->TryGetStringField(PrimaryKey, Val) || (AltKey && Obj->TryGetStringField(AltKey, Val)))
        {
            Target = Val;
        }
    };

    ReadStr(TEXT("paint"), TEXT("PaintHex"), Parsed.PaintHex);
    ReadStr(TEXT("finish"), TEXT("Finish"), Parsed.Finish);

    int32 IntVal = 0;
    if (Obj->TryGetNumberField(TEXT("livery"), IntVal) || Obj->TryGetNumberField(TEXT("Livery"), IntVal))
    {
        Parsed.Livery = FMath::Clamp(IntVal, 0, 4);
    }
    ReadStr(TEXT("liveryColor"), TEXT("LiveryColorHex"), Parsed.LiveryColorHex);
    ReadStr(TEXT("wing"), TEXT("WingId"), Parsed.WingId);
    ReadStr(TEXT("splitter"), TEXT("SplitterId"), Parsed.SplitterId);
    ReadStr(TEXT("diffuser"), TEXT("DiffuserId"), Parsed.DiffuserId);
    ReadStr(TEXT("skirt"), TEXT("SkirtId"), Parsed.SkirtId);
    ReadStr(TEXT("frontB"), TEXT("FrontBumperId"), Parsed.FrontBumperId);
    ReadStr(TEXT("rearB"), TEXT("RearBumperId"), Parsed.RearBumperId);
    ReadStr(TEXT("hood"), TEXT("HoodId"), Parsed.HoodId);
    ReadStr(TEXT("fenders"), TEXT("FendersId"), Parsed.FendersId);
    ReadStr(TEXT("rims"), TEXT("RimsId"), Parsed.RimsId);
    ReadStr(TEXT("aero"), TEXT("AeroFinish"), Parsed.AeroFinish);
    ReadStr(TEXT("rimColor"), TEXT("RimColorHex"), Parsed.RimColorHex);
    ReadStr(TEXT("rimFinish"), TEXT("RimFinish"), Parsed.RimFinish);
    ReadStr(TEXT("caliper"), TEXT("CaliperHex"), Parsed.CaliperHex);
    ReadStr(TEXT("headlights"), TEXT("Headlights"), Parsed.Headlights);

    bool BoolVal = false;
    if (Obj->TryGetBoolField(TEXT("smokedTails"), BoolVal) || Obj->TryGetBoolField(TEXT("SmokedTails"), BoolVal))
    {
        Parsed.SmokedTails = BoolVal;
    }
    ReadStr(TEXT("underglow"), TEXT("UnderglowHex"), Parsed.UnderglowHex);

    if (Obj->TryGetNumberField(TEXT("tint"), IntVal) || Obj->TryGetNumberField(TEXT("WindowTint"), IntVal))
    {
        Parsed.WindowTint = FMath::Clamp(IntVal, 0, 2);
    }
    ReadStr(TEXT("exhaust"), TEXT("ExhaustFinish"), Parsed.ExhaustFinish);
    ReadStr(TEXT("rimsR"), TEXT("RearRimsId"), Parsed.RearRimsId);
    ReadStr(TEXT("tyres"), TEXT("TyresId"), Parsed.TyresId);
    ReadStr(TEXT("tips"), TEXT("TipsId"), Parsed.TipsId);
    ReadStr(TEXT("doors"), TEXT("DoorsId"), Parsed.DoorsId);
    ReadStr(TEXT("hinge"), TEXT("HingeId"), Parsed.HingeId);
    ReadStr(TEXT("trunk"), TEXT("TrunkId"), Parsed.TrunkId);
    ReadStr(TEXT("roof"), TEXT("RoofId"), Parsed.RoofId);
    ReadStr(TEXT("canards"), TEXT("CanardsId"), Parsed.CanardsId);
    const TSharedPtr<FJsonObject>* CabinObject = nullptr;
    if (Obj->TryGetObjectField(TEXT("cabin"), CabinObject))
    {
        // the cabin first: whether it is ours decides which of the body's door cards are shown
        if (UOpenGridCabinComponent* Cabin = GetOwner() ? GetOwner()->FindComponentByClass<UOpenGridCabinComponent>() : nullptr) Cabin->ApplyCabinFromJson(*CabinObject);
    }

    ApplyLook(Parsed);
    return true;
}

FString UOpenGridCustomizationComponent::SerializeLookToJson() const
{
    const TSharedRef<FJsonObject> Obj = MakeShared<FJsonObject>();
    Obj->SetStringField(TEXT("paint"), CurrentLook.PaintHex);
    Obj->SetStringField(TEXT("finish"), CurrentLook.Finish);
    Obj->SetNumberField(TEXT("livery"), FMath::Clamp(CurrentLook.Livery, 0, 4));
    Obj->SetStringField(TEXT("liveryColor"), CurrentLook.LiveryColorHex);
    Obj->SetStringField(TEXT("wing"), CurrentLook.WingId);
    Obj->SetStringField(TEXT("splitter"), CurrentLook.SplitterId);
    Obj->SetStringField(TEXT("diffuser"), CurrentLook.DiffuserId);
    Obj->SetStringField(TEXT("skirt"), CurrentLook.SkirtId);
    Obj->SetStringField(TEXT("frontB"), CurrentLook.FrontBumperId);
    Obj->SetStringField(TEXT("rearB"), CurrentLook.RearBumperId);
    Obj->SetStringField(TEXT("hood"), CurrentLook.HoodId);
    Obj->SetStringField(TEXT("fenders"), CurrentLook.FendersId);
    Obj->SetStringField(TEXT("rims"), CurrentLook.RimsId);
    Obj->SetStringField(TEXT("aero"), CurrentLook.AeroFinish);
    Obj->SetStringField(TEXT("rimColor"), CurrentLook.RimColorHex);
    Obj->SetStringField(TEXT("rimFinish"), CurrentLook.RimFinish);
    Obj->SetStringField(TEXT("caliper"), CurrentLook.CaliperHex);
    Obj->SetStringField(TEXT("headlights"), CurrentLook.Headlights);
    Obj->SetBoolField(TEXT("smokedTails"), CurrentLook.SmokedTails);
    Obj->SetStringField(TEXT("underglow"), CurrentLook.UnderglowHex);
    Obj->SetNumberField(TEXT("tint"), FMath::Clamp(CurrentLook.WindowTint, 0, 2));
    Obj->SetStringField(TEXT("exhaust"), CurrentLook.ExhaustFinish);
    Obj->SetStringField(TEXT("rimsR"), CurrentLook.RearRimsId);
    Obj->SetStringField(TEXT("tyres"), CurrentLook.TyresId);
    Obj->SetStringField(TEXT("tips"), CurrentLook.TipsId);
    Obj->SetStringField(TEXT("doors"), CurrentLook.DoorsId);
    Obj->SetStringField(TEXT("hinge"), CurrentLook.HingeId);
    Obj->SetStringField(TEXT("trunk"), CurrentLook.TrunkId);
    Obj->SetStringField(TEXT("roof"), CurrentLook.RoofId);
    Obj->SetStringField(TEXT("canards"), CurrentLook.CanardsId);
    if (const UOpenGridCabinComponent* Cabin = GetOwner() ? GetOwner()->FindComponentByClass<UOpenGridCabinComponent>() : nullptr)
    {
        if (const TSharedPtr<FJsonObject> CabinObject = Cabin->CabinToJson()) Obj->SetObjectField(TEXT("cabin"), CabinObject);
    }

    FString OutJson;
    const TSharedRef<TJsonWriter<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>> Writer =
        TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&OutJson);
    FJsonSerializer::Serialize(Obj, Writer);
    return OutJson;
}

void UOpenGridCustomizationComponent::SetWear(float InDirtWear, float InScuffWear)
{
    DirtWear = FMath::Clamp(InDirtWear, 0.0f, 1.0f);
    ScuffWear = FMath::Clamp(InScuffWear, 0.0f, 1.0f);
    for (UMaterialInstanceDynamic* Mid : PaintMaterials_)
    {
        if (!Mid) continue;
        Mid->SetScalarParameterValue(TEXT("DirtWear"), DirtWear);
        Mid->SetScalarParameterValue(TEXT("ScuffWear"), ScuffWear);
    }
}

float UOpenGridCustomizationComponent::GetWidebodyTrackOffsetCm() const
{
    const float ArchWidthM = WidebodyArchWidthMeters(CurrentLook.FendersId);
    if (ArchWidthM <= 0.0f) return 0.0f;
    // Exact match to web/src/scene/parts/widebody.ts: widebodyTrack = min(0.095, w * 0.85) m -> cm
    return FMath::Min(0.095f, ArchWidthM * 0.85f) * 100.0f;
}

FLinearColor UOpenGridCustomizationComponent::ParseHexColor(const FString& HexString, const FLinearColor& DefaultColor)
{
    FString Clean = HexString.TrimStartAndEnd();
    if (Clean.StartsWith(TEXT("#")))
    {
        Clean.RightChopInline(1);
    }
    if (Clean.Len() != 6 && Clean.Len() != 8)
    {
        return DefaultColor;
    }
    for (TCHAR Ch : Clean)
    {
        if (!FChar::IsHexDigit(Ch))
        {
            return DefaultColor;
        }
    }
    return FLinearColor(FColor::FromHex(Clean));
}
