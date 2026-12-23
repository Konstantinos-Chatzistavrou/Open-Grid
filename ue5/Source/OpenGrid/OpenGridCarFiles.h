// Apache-2.0 — What tools/ue5/export_cars_for_ue.mjs measured on each car, and where its meshes are in the Content folder.
#pragma once

#include "CoreMinimal.h"

class FJsonObject;
class FJsonValue;
class UMaterialInterface;
class UStaticMesh;
class UTexture2D;

namespace OpenGridCarFiles
{
/** "cars/kestrel_gt.json" -> "kestrel_gt" */
FString CarIdFromConfig(const FString& CarConfigRelativePath);

/** Content/OpenGridData/<Kind>/<CarId>.json (tools/ue5/stage_ue5_data.mjs), else the exporter's own file in ue5/Import. Kind: "cabins" or "fit". */
TSharedPtr<FJsonObject> LoadCarJson(const TCHAR* Kind, const FString& CarId);

/** Same letters as _sanitize_asset_name in tools/ue5/ue5_import_all.py: "sw-gt" -> "sw_gt" */
FString AssetName(const FString& Id);

/** /Game/OpenGrid/Cars/<CarId>/<Folder>/<Id>, else what all cars share: /Game/OpenGrid/CarsShared/<Folder>/<Id>. Null if neither was imported. */
UStaticMesh* LoadMesh(const FString& CarId, const TCHAR* Folder, const FString& Id);
UTexture2D* LoadTexture(const FString& CarId, const TCHAR* Folder, const FString& Id);
UMaterialInterface* LoadMaterial(const TCHAR* Name);

/** [x, y, z] in cm */
FVector ReadVector(const TArray<TSharedPtr<FJsonValue>>& Values);
FVector ReadVector(const FJsonObject& Object, const TCHAR* Field);
/** { p: [x, y, z], q: [x, y, z, w], s: scale }; identity if it is missing */
FTransform ReadPose(const TSharedPtr<FJsonObject>& Object);
FTransform ReadPose(const FJsonObject& Parent, const TCHAR* Field);
/** "#rrggbb" as sRGB */
FLinearColor Color(const FString& Hex, const FLinearColor& Default = FLinearColor::Black);
}  // namespace OpenGridCarFiles
