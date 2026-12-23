// Apache-2.0 — OpenGrid UE 5.8 Cross-Platform Online Subsystem (Cloudflare Workers + D1 Backend).
// Talks to the EXACT same REST API as web/src/cloud.ts (https://opengrid.opengrid-racing.workers.dev)
// so Unreal Engine 5.8 Steam/Desktop players and WebGPU browser players share:
//   - Accounts (Email+Password, Recovery Code, 2FA) & Cross-Progression Cloud Saves
//   - Glicko-2 Driver Rating (DR), Safety Rating (SR 0.00-4.99) & License Ladder (R -> PRO)
//   - Scheduled Official SOF Splits, Global Hotlap Leaderboards & .ogreplay Submission
//   - Live CS2-Style Auction House listings & bids
#pragma once

#include "CoreMinimal.h"
#include "Subsystems/GameInstanceSubsystem.h"
#include "OpenGridCloudSubsystem.generated.h"

USTRUCT(BlueprintType)
struct OPENGRIDPHYSICS_API FOpenGridCloudProfile
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Online") FString AccountId;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Online") FString Username;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Online") int32 Xp = 0;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Online") int32 Credits = 0;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Online") float DriverRating = 1500.0f;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Online") float SafetyRating = 2.50f;
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Online") FString LicenseClass = TEXT("R");
    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Online") bool bSignedIn = false;
};

DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams(FOnOpenGridCloudResponse, bool, bSuccess, const FString&, JsonPayload);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_TwoParams(FOnOpenGridProfileLoaded, bool, bSuccess, const FOpenGridCloudProfile&, Profile);

UCLASS()
class OPENGRIDPHYSICS_API UOpenGridCloudSubsystem : public UGameInstanceSubsystem
{
    GENERATED_BODY()

public:
    virtual void Initialize(FSubsystemCollectionBase& Collection) override;

    /** Default shared OpenGrid Cloudflare Worker URL (identical to web/src/cloud.ts). */
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category="OpenGrid|Online")
    FString ApiBaseUrl = TEXT("https://opengrid.opengrid-racing.workers.dev");

    UPROPERTY(BlueprintReadOnly, Category="OpenGrid|Online")
    FOpenGridCloudProfile CurrentProfile;

    UPROPERTY(BlueprintAssignable, Category="OpenGrid|Online")
    FOnOpenGridProfileLoaded OnProfileLoaded;

    UPROPERTY(BlueprintAssignable, Category="OpenGrid|Online")
    FOnOpenGridCloudResponse OnCloudResponse;

    /** Restore an existing account from WebGPU or another PC using `id.token` recovery code. */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Online")
    bool RestoreRecoveryCode(const FString& RecoveryCode);

    /** Sign in with Email + Password (optional 2FA TOTP code), identical to web/src/cloud.ts. */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Online")
    void LoginEmail(const FString& Email, const FString& Password, const FString& TotpCode = TEXT(""));

    /** Create or upgrade an account with Email + Password + Username. */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Online")
    void RegisterEmail(const FString& Email, const FString& Password, const FString& Username);

    /** The `id.token` code that signs this account in again; empty when signed out. Treat it like a password. */
    UFUNCTION(BlueprintPure, Category="OpenGrid|Online")
    FString GetRecoveryCode() const { return AuthAccountId_.IsEmpty() || AuthToken_.IsEmpty() ? FString() : AuthAccountId_ + TEXT(".") + AuthToken_; }

    /** Forget the account on this computer (nothing changes on the server). */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Online")
    void SignOut();

    /** Fetch current profile (DR, SR, License, Credits, owned cars & mods). */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Online")
    void FetchProfile();

    /** Fetch Official Scheduled SOF Splits (/v1/schedule). */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Online")
    void FetchSchedule();

    /** Upload a deterministic .ogreplay payload for automated GitHub Actions verification (/v1/replay/{raceId}). */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Online")
    void UploadReplay(const FString& RaceId, const FString& Base64ReplayData);

    /** Sync cross-platform save preferences/garage JSON (/v1/save). */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Online")
    void SyncCloudSave(const FString& PrefsJson, int32 ClientVersion = 1);

    /** Fetch shared Auction House listings (/v1/auction/listings) & place bids (/v1/auction/bid). */
    UFUNCTION(BlueprintCallable, Category="OpenGrid|Online")
    void FetchAuctionListings();

    UFUNCTION(BlueprintCallable, Category="OpenGrid|Online")
    void PlaceAuctionBid(const FString& ListingId, int32 BidCredits);

private:
    void SendJsonRequest(const FString& Method, const FString& Path, const FString& BodyJson, bool bParseProfile);
    FString AuthAccountId_;
    FString AuthToken_;
};
