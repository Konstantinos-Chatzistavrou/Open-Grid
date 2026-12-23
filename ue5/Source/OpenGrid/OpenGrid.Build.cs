// Apache-2.0 — OpenGrid game module
using UnrealBuildTool;

public class OpenGrid : ModuleRules
{
    public OpenGrid(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        CppStandard = CppStandardVersion.Cpp20;

        PublicDependencyModuleNames.AddRange(new string[]
        {
            "Core",
            "CoreUObject",
            "Engine",
            "InputCore",
            "EnhancedInput",
            "HTTP",
            "WebSockets",
            "Json",
            "JsonUtilities",
            "AudioMixer",
            "Niagara",
            "OpenGridPhysics"
        });

        // the menu (UI/, docs/ue5_ui.md)
        PrivateDependencyModuleNames.AddRange(new string[] { "ApplicationCore", "ImageCore", "Slate", "SlateCore" });
        PrivateIncludePaths.Add(ModuleDirectory);
    }
}
