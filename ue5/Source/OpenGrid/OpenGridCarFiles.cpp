// Apache-2.0 — see OpenGridCarFiles.h
#include "OpenGridCarFiles.h"

#include "Dom/JsonObject.h"
#include "Engine/StaticMesh.h"
#include "Engine/Texture2D.h"
#include "Materials/MaterialInterface.h"
#include "Misc/FileHelper.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"

namespace OpenGridCarFiles
{
namespace
{
template <class T>
T* LoadFrom(const FString& Folder, const FString& Name)
{
    const FString Package = Folder / Name;
    if (!FPackageName::DoesPackageExist(Package)) return nullptr;       // asking first keeps the log free of warnings
    return LoadObject<T>(nullptr, *(Package + TEXT(".") + Name));
}

template <class T>
T* LoadCarOrShared(const FString& CarId, const TCHAR* Folder, const FString& Id)
{
    const FString Name = AssetName(Id);
    if (T* Own = LoadFrom<T>(FString::Printf(TEXT("/Game/OpenGrid/Cars/%s/%s"), *CarId, Folder), Name)) return Own;
    return LoadFrom<T>(FString::Printf(TEXT("/Game/OpenGrid/CarsShared/%s"), Folder), Name);
}
}  // namespace

FString CarIdFromConfig(const FString& CarConfigRelativePath)
{
    return FPaths::GetBaseFilename(CarConfigRelativePath);
}

TSharedPtr<FJsonObject> LoadCarJson(const TCHAR* Kind, const FString& CarId)
{
    const bool bCabin = FCString::Strcmp(Kind, TEXT("cabins")) == 0;
    const FString Exported = CarId == TEXT("_library") ? FString(TEXT("_shared/cabin/library.json"))
                                                       : CarId / (bCabin ? TEXT("cabin.json") : TEXT("fit.json"));
    const FString Candidates[] = {
        FPaths::ProjectContentDir() / TEXT("OpenGridData") / Kind / (CarId + TEXT(".json")),
        FPaths::ProjectDir() / TEXT("Import") / Exported,
    };
    for (const FString& File : Candidates)
    {
        FString Text;
        if (!FPaths::FileExists(File) || !FFileHelper::LoadFileToString(Text, *File)) continue;
        TSharedPtr<FJsonObject> Object;
        const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Text);
        if (FJsonSerializer::Deserialize(Reader, Object) && Object.IsValid()) return Object;
    }
    return nullptr;
}

FString AssetName(const FString& Id)
{
    FString Out;
    Out.Reserve(Id.Len());
    for (const TCHAR Ch : Id) Out.AppendChar(FChar::IsAlnum(Ch) || Ch == TEXT('_') ? Ch : TEXT('_'));
    return Out;
}

UStaticMesh* LoadMesh(const FString& CarId, const TCHAR* Folder, const FString& Id)
{
    return LoadCarOrShared<UStaticMesh>(CarId, Folder, Id);
}

UTexture2D* LoadTexture(const FString& CarId, const TCHAR* Folder, const FString& Id)
{
    return LoadCarOrShared<UTexture2D>(CarId, Folder, Id);
}

UMaterialInterface* LoadMaterial(const TCHAR* Name)
{
    return LoadFrom<UMaterialInterface>(TEXT("/Game/OpenGrid/Materials"), Name);
}

FVector ReadVector(const TArray<TSharedPtr<FJsonValue>>& Values)
{
    return Values.Num() < 3 ? FVector::ZeroVector
                            : FVector(Values[0]->AsNumber(), Values[1]->AsNumber(), Values[2]->AsNumber());
}

FVector ReadVector(const FJsonObject& Object, const TCHAR* Field)
{
    const TArray<TSharedPtr<FJsonValue>>* Values = nullptr;
    return Object.TryGetArrayField(Field, Values) && Values ? ReadVector(*Values) : FVector::ZeroVector;
}

FTransform ReadPose(const TSharedPtr<FJsonObject>& Object)
{
    if (!Object.IsValid()) return FTransform::Identity;
    FQuat Rotation = FQuat::Identity;
    const TArray<TSharedPtr<FJsonValue>>* Q = nullptr;
    if (Object->TryGetArrayField(TEXT("q"), Q) && Q && Q->Num() == 4)
    {
        Rotation = FQuat((*Q)[0]->AsNumber(), (*Q)[1]->AsNumber(), (*Q)[2]->AsNumber(), (*Q)[3]->AsNumber()).GetNormalized();
    }
    double Scale = 1.0;
    Object->TryGetNumberField(TEXT("s"), Scale);
    return FTransform(Rotation, ReadVector(*Object, TEXT("p")), FVector(Scale));
}

FTransform ReadPose(const FJsonObject& Parent, const TCHAR* Field)
{
    const TSharedPtr<FJsonObject>* Object = nullptr;
    return Parent.TryGetObjectField(Field, Object) && Object ? ReadPose(*Object) : FTransform::Identity;
}

FLinearColor Color(const FString& Hex, const FLinearColor& Default)
{
    const FString Digits = Hex.StartsWith(TEXT("#")) ? Hex.RightChop(1) : Hex;
    if (Digits.Len() != 6) return Default;
    for (const TCHAR Ch : Digits)
    {
        if (!FChar::IsHexDigit(Ch)) return Default;
    }
    return FLinearColor(FColor::FromHex(Digits));       // from sRGB
}
}  // namespace OpenGridCarFiles
