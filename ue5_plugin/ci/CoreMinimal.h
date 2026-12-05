// Apache-2.0 — stand-in for Unreal's CoreMinimal.h, used only by CI (.github/workflows/ci.yml) to compile the plugin's
// single-unit files (RsCoreUnity.cpp, RsAudioUnity.cpp) without Unreal installed. Those files need nothing from it but the
// two macros below, which Unreal defines to relax its warnings around third-party code.
#pragma once
#define THIRD_PARTY_INCLUDES_START
#define THIRD_PARTY_INCLUDES_END
