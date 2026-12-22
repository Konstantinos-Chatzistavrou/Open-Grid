// Apache-2.0 — OpenGrid Unreal Engine 5 build rules (UnrealBuildTool)
using System.IO;
using UnrealBuildTool;

public class OpenGridPhysics : ModuleRules
{
    public OpenGridPhysics(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = ModuleRules.PCHUsageMode.UseExplicitOrSharedPCHs;
        CppStandard = CppStandardVersion.Cpp20;
        bEnableExceptions = true;   // nlohmann::json and the car-spec loader report errors by throwing
        bUseUnity = false;          // RsCoreUnity.cpp is already one unit; merging it with the component risks name clashes

        // rs_core is not copied into the plugin: find the repo's core/ folder above this module, wherever the plugin
        // sits (ue5_plugin/ next to core/, or a project's Plugins/ folder inside the repo).
        string CoreRoot = FindCoreRoot(ModuleDirectory);
        PublicIncludePaths.Add(Path.Combine(CoreRoot, "include"));
        PrivateIncludePaths.Add(Path.Combine(CoreRoot, "third_party"));
        PrivateIncludePaths.Add(CoreRoot);   // RsCoreUnity.cpp includes "src/*.cpp"
        PrivateDefinitions.Add("RS_UNREAL=1");

        PublicDependencyModuleNames.AddRange(new string[]
        {
            "Core",
            "CoreUObject",
            "Engine",
            "PhysicsCore",
            "Chaos",
            "AudioMixer",
            "SignalProcessing",
            "HTTP",
            "Json",
            "JsonUtilities"
        });

        PrivateDependencyModuleNames.AddRange(new string[]
        {
            "Slate",
            "SlateCore"
        });

        // Engine sound: rs::EngineAudioSynth (core/src/engine_audio.cpp) and the vendored engine-sim it runs on are compiled into
        // this module by RsAudioUnity.cpp, like the core by RsCoreUnity.cpp, so there is no library to build before Unreal.
        string EngineSim = Path.Combine(CoreRoot, "third_party", "engine_sim");
        PrivateIncludePaths.Add(Path.Combine(EngineSim, "include"));
        PrivateIncludePaths.Add(Path.Combine(EngineSim, "scs", "include"));
        PrivateIncludePaths.Add(Path.Combine(EngineSim, "csv_io", "include"));
        // The game module (UOpenGridEngineSynthComponent) calls rs::EngineAudioSynth too: export it from this module.
        PublicDefinitions.Add("RS_AUDIO_API=OPENGRIDPHYSICS_API");

        if (Target.Platform == UnrealTargetPlatform.Win64)
        {
            PublicSystemLibraries.Add("ws2_32.lib");   // SimHub UDP telemetry (core/src/telemetry.cpp)
            PublicSystemLibraries.Add("dinput8.lib");  // Native 400 Hz DirectInput wheel Force Feedback
            PublicSystemLibraries.Add("dxguid.lib");   // GUID_ConstantForce / DIJOFS_X DirectInput symbols
        }
    }

    private static string FindCoreRoot(string Start)
    {
        DirectoryInfo Dir = new DirectoryInfo(Start);
        while (Dir != null)
        {
            string Candidate = Path.Combine(Dir.FullName, "core");
            if (File.Exists(Path.Combine(Candidate, "CMakeLists.txt")) && Directory.Exists(Path.Combine(Candidate, "include", "rs")))
            {
                return Candidate;
            }
            Dir = Dir.Parent;
        }
        throw new BuildException("OpenGridPhysics: no core/ folder (core/CMakeLists.txt + core/include/rs) above " + Start +
                                 ". Keep the plugin inside the Open-Grid repo.");
    }
}
