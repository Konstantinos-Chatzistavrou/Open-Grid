// Apache-2.0 — OpenGrid UE 5.8 Cross-Platform Online Subsystem implementation (Cloudflare Workers + D1).
#include "OpenGridOnlineSubsystem.h"

#include "HttpModule.h"
#include "Interfaces/IHttpRequest.h"
#include "Interfaces/IHttpResponse.h"
#include "Dom/JsonObject.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

void UOpenGridOnlineSubsystem::Initialize(FSubsystemCollectionBase& Collection)
{
    Super::Initialize(Collection);
}

bool UOpenGridOnlineSubsystem::RestoreRecoveryCode(const FString& RecoveryCode)
{
    FString Id, Tok;
    if (!RecoveryCode.TrimStartAndEnd().Split(TEXT("."), &Id, &Tok)) return false;
    if (Id.Len() < 8 || Tok.Len() < 20) return false;
    AuthAccountId_ = Id;
    AuthToken_ = Tok;
    CurrentProfile.AccountId = Id;
    CurrentProfile.bSignedIn = true;
    return true;
}

void UOpenGridOnlineSubsystem::LoginEmail(const FString& Email, const FString& Password, const FString& TotpCode)
{
    TSharedRef<FJsonObject> Obj = MakeShared<FJsonObject>();
    Obj->SetStringField(TEXT("email"), Email);
    Obj->SetStringField(TEXT("password"), Password);
    if (!TotpCode.IsEmpty()) Obj->SetStringField(TEXT("totpCode"), TotpCode);
    FString Body;
    TSharedRef<TJsonWriter<>> W = TJsonWriterFactory<>::Create(&Body);
    FJsonSerializer::Serialize(Obj, W);
    SendJsonRequest(TEXT("POST"), TEXT("/v1/auth/login"), Body, true);
}

void UOpenGridOnlineSubsystem::RegisterEmail(const FString& Email, const FString& Password, const FString& Username)
{
    TSharedRef<FJsonObject> Obj = MakeShared<FJsonObject>();
    Obj->SetStringField(TEXT("email"), Email);
    Obj->SetStringField(TEXT("password"), Password);
    if (!Username.IsEmpty()) Obj->SetStringField(TEXT("username"), Username);
    FString Body;
    TSharedRef<TJsonWriter<>> W = TJsonWriterFactory<>::Create(&Body);
    FJsonSerializer::Serialize(Obj, W);
    SendJsonRequest(TEXT("POST"), TEXT("/v1/auth/register"), Body, true);
}

void UOpenGridOnlineSubsystem::FetchProfile()
{
    SendJsonRequest(TEXT("GET"), TEXT("/v1/me"), TEXT(""), true);
}

void UOpenGridOnlineSubsystem::FetchSchedule()
{
    SendJsonRequest(TEXT("GET"), TEXT("/v1/schedule"), TEXT(""), false);
}

void UOpenGridOnlineSubsystem::UploadReplay(const FString& RaceId, const FString& Base64ReplayData)
{
    TSharedRef<FJsonObject> Obj = MakeShared<FJsonObject>();
    Obj->SetStringField(TEXT("data"), Base64ReplayData);
    FString Body;
    TSharedRef<TJsonWriter<>> W = TJsonWriterFactory<>::Create(&Body);
    FJsonSerializer::Serialize(Obj, W);
    SendJsonRequest(TEXT("POST"), FString::Printf(TEXT("/v1/replay/%s"), *RaceId), Body, false);
}

void UOpenGridOnlineSubsystem::SyncCloudSave(const FString& PrefsJson, int32 ClientVersion)
{
    const FString Body = FString::Printf(TEXT("{\"prefs\":%s,\"clientVersion\":%d}"),
                                         PrefsJson.IsEmpty() ? TEXT("{}") : *PrefsJson, ClientVersion);
    SendJsonRequest(TEXT("POST"), TEXT("/v1/save"), Body, true);
}

void UOpenGridOnlineSubsystem::FetchAuctionListings()
{
    SendJsonRequest(TEXT("GET"), TEXT("/v1/auction/listings"), TEXT(""), false);
}

void UOpenGridOnlineSubsystem::PlaceAuctionBid(const FString& ListingId, int32 BidCredits)
{
    TSharedRef<FJsonObject> Obj = MakeShared<FJsonObject>();
    Obj->SetStringField(TEXT("listingId"), ListingId);
    Obj->SetNumberField(TEXT("amount"), BidCredits);
    FString Body;
    TSharedRef<TJsonWriter<>> W = TJsonWriterFactory<>::Create(&Body);
    FJsonSerializer::Serialize(Obj, W);
    SendJsonRequest(TEXT("POST"), TEXT("/v1/auction/bid"), Body, false);
}

void UOpenGridOnlineSubsystem::SendJsonRequest(const FString& Method, const FString& Path, const FString& BodyJson, bool bParseProfile)
{
    FHttpModule& Http = FHttpModule::Get();
    TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Req = Http.CreateRequest();
    FString Base = ApiBaseUrl;
    Base.RemoveFromEnd(TEXT("/"));
    Req->SetURL(Base + Path);
    Req->SetVerb(Method);
    Req->SetHeader(TEXT("Content-Type"), TEXT("application/json"));
    if (!AuthAccountId_.IsEmpty() && !AuthToken_.IsEmpty())
    {
        Req->SetHeader(TEXT("Authorization"), FString::Printf(TEXT("Bearer %s.%s"), *AuthAccountId_, *AuthToken_));
    }
    if (!BodyJson.IsEmpty())
    {
        Req->SetContentAsString(BodyJson);
    }

    TWeakObjectPtr<UOpenGridOnlineSubsystem> WeakSelf(this);
    Req->OnProcessRequestComplete().BindLambda(
        [WeakSelf, bParseProfile](FHttpRequestPtr /*Request*/, FHttpResponsePtr Response, bool bConnected)
        {
            UOpenGridOnlineSubsystem* Self = WeakSelf.Get();
            if (!Self) return;
            const bool bOk = bConnected && Response.IsValid() && EHttpResponseCodes::IsOk(Response->GetResponseCode());
            const FString Payload = Response.IsValid() ? Response->GetContentAsString() : TEXT("{}");

            if (bOk && bParseProfile)
            {
                TSharedPtr<FJsonObject> Root;
                TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Payload);
                if (FJsonSerializer::Deserialize(Reader, Root) && Root.IsValid())
                {
                    FString NewId, NewTok;
                    if (Root->TryGetStringField(TEXT("id"), NewId) && Root->TryGetStringField(TEXT("token"), NewTok))
                    {
                        Self->AuthAccountId_ = NewId;
                        Self->AuthToken_ = NewTok;
                    }
                    const TSharedPtr<FJsonObject>* ProfPtr = nullptr;
                    TSharedPtr<FJsonObject> Prof = (Root->TryGetObjectField(TEXT("profile"), ProfPtr) && ProfPtr) ? *ProfPtr : Root;
                    if (Prof.IsValid())
                    {
                        Prof->TryGetStringField(TEXT("id"), Self->CurrentProfile.AccountId);
                        Prof->TryGetStringField(TEXT("username"), Self->CurrentProfile.Username);
                        double Val = 0.0;
                        if (Prof->TryGetNumberField(TEXT("xp"), Val)) Self->CurrentProfile.Xp = static_cast<int32>(Val);
                        if (Prof->TryGetNumberField(TEXT("credits"), Val)) Self->CurrentProfile.Credits = static_cast<int32>(Val);
                        if (Prof->TryGetNumberField(TEXT("dr"), Val)) Self->CurrentProfile.DriverRating = static_cast<float>(Val);
                        if (Prof->TryGetNumberField(TEXT("sr"), Val)) Self->CurrentProfile.SafetyRating = static_cast<float>(Val);
                        Prof->TryGetStringField(TEXT("license"), Self->CurrentProfile.LicenseClass);
                        Self->CurrentProfile.bSignedIn = !Self->CurrentProfile.AccountId.IsEmpty();
                    }
                }
                Self->OnProfileLoaded.Broadcast(true, Self->CurrentProfile);
            }
            else if (bParseProfile)
            {
                Self->OnProfileLoaded.Broadcast(false, Self->CurrentProfile);
            }
            Self->OnCloudResponse.Broadcast(bOk, Payload);
        });
    Req->ProcessRequest();
}
