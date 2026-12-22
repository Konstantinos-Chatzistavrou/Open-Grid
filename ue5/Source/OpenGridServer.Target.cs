// Apache-2.0 — OpenGrid headless 50-car dedicated server target (Linux & Win64 Steam Dedicated Server)
using UnrealBuildTool;

public class OpenGridServerTarget : TargetRules
{
    public OpenGridServerTarget(TargetInfo Target) : base(Target)
    {
        Type = TargetType.Server;
        DefaultBuildSettings = BuildSettingsVersion.Latest;
        IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
        bUsesSteam = true;
        ExtraModuleNames.Add("OpenGrid");
    }
}
