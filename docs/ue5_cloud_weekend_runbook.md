# OpenGrid — One-Weekend Cloud RTX 4090 UE 5.8 Dry-Run & Steam Launch Runbook

Use this playbook whenever you want to compile **UE 5.8**, capture **4K 60 FPS Hardware-RT Lumen trailer footage**, and package a **Win64 Steam Demo** in a single weekend (~$10–$20 total on a rented Cloud Windows GPU) without waiting to buy a local monster PC.

---

## 1. Rent a Cloud Windows GPU (~$0.50–$0.90/hr)
Recommended options with Windows + Parsec/Moonlight low-latency desktop streaming:
- **Shadow PC Power** (~$30–$50/month, flat rate, easiest setup)
- **Paperspace / RunPod / Vast.ai / TensorDock Windows RTX 4090 or L40S** (~$0.60–$0.95/hr, pay only for the ~12–18 hours you actually use)

**Minimum VM spec:** Windows 11, 16+ GB VRAM (RTX 4080/4090/L40S), 32 GB RAM, 150 GB free NVMe SSD, Visual Studio 2022 Community ("Game development with C++") + Epic Games Launcher → **Unreal Engine 5.8**.

---

## 2. Day 1 (Hours 1–4): One-Click Data, Audio & Asset Staging
Open PowerShell on the cloud VM inside your cloned repo:

```powershell
# 1. Stage all 16 shipping runtime data folders (strictly excludes LGPL validation data)
node tools/ue5/stage_ue5_data.mjs

# 2. Export all 25 car GLBs (body + morph targets, 4 wheels, 4 calipers, wings, aftermarket parts)
node tools/ue5/export_cars_for_ue.mjs

# 3. Fetch 4K PBR Kit textures & HDRIs
node tools/assets/masters.mjs fetch

# 4. Generate 15 CC0 soundtrack WAV loops + 12 studio 48 kHz SFX WAVs + 67 pit-radio voice clips
node tools/ue5/export_radio_for_ue.mjs
python tools/ue5/generate_voice_and_sfx_pack.py --placeholders
# (Optional: pass --piper-model en_US-lessac-medium.onnx for neural MIT/CC0 voice acting)
```

---

## 3. Day 1 (Hours 4–6): Compile & Run One-Click UE 5.8 Auto-Importer
1. Right-click `ue5/OpenGrid.uproject` → **Generate Visual Studio project files**, open `OpenGrid.sln`, build `Development Editor | Win64`.
   - Everything in `core/` (38 C++20 sources in `RsCoreUnity.cpp` + `RsAudioUnity.cpp`) is already CI-verified under Windows MSVC.
2. Launch `UnrealEditor-Cmd.exe` (or run inside UE 5.8 Editor Python Console):

```powershell
"C:\Program Files\Epic Games\UE_5.8\Engine\Binaries\Win64\UnrealEditor-Cmd.exe" `
  "$PWD\ue5\OpenGrid.uproject" `
  -ExecutePythonScript="$PWD\tools\ue5\ue5_import_all.py"
```

This single command automatically imports:
- All 25 cars + modular aftermarket parts + sockets
- 4K PBR Kit textures & HDRIs + Tokyo Night 256×16 LUT
- All 9 UE 5.8 DataTables (`DT_CarCatalog`, `DT_PartsCatalog`, `DT_TracksCatalog`, `DT_CampaignChapters`, `DT_RivalBosses`, `DT_DialogueLines`, `DT_UpgradesShop`, `DT_LiveryPresets`, `DT_CityDistricts`)
- Unbound `PPV_TokyoNight` (Hardware RT Lumen, Convolution Bloom, ACES Filmic, TSR, Zero Fog)
- Master Materials (`M_OG_CarPaint` Clear Coat/Substrate, `M_OG_Road_WetAsphalt`, `M_OG_Glass_Laminated`, `M_OG_CarbonFiber`, `M_OG_Headlight_Emissive`) + per-car paint MICs
- All WAV audio stems (`Engine`, `Radio`, `SFX`, `Voice`) and 25 drivable `BP_Car_*` Blueprints.

---

## 4. Day 2: Hero Showcase Map, Trailer Capture & Steam Demo Build
1. Pick **1 hero night street loop** (Tokyo Shuto C1 or NYC Midtown) + **1 elevation GP circuit** (Spa / Mount Panorama via `build_3d_track_spline()` in `ue5_import_all.py`).
2. Drop in your Blender-modeled hero cockpit & Shuto C1 gantry/grandstand `.glb` props.
3. Capture **60 FPS 4K trailer footage & 8 Steam screenshots** using `UOpenGridReplaySubsystem` Photo Mode + Sequencer (wet asphalt reflections, 250 km/h highway traffic lane-splitting, 3-wide Spa Eau Rouge pack racing, dyno/garage customization).
4. Package **Shipping Win64** (`Platforms → Windows → Package Project`):
   - `ue5/Config/DefaultGame.ini` already stages `Content/OpenGridData` and sets `MaxPlayers=50`.
   - `ue5/Config/DefaultEngine.ini` already enables `OnlineSubsystemSteam` + `SteamSocketsNetDriver` (replace `SteamDevAppId=480` with your real Steam AppID before uploading via `steamcmd`).
5. Also build `OpenGridServer` (`ue5/Source/OpenGridServer.Target.cs`) for headless 50-car dedicated server lobbies.

---

## 5. Community & Wishlist Devlog Checklist (Zero GPU Needed Now)
While waiting to rent the cloud VM or buy a local PC:
- **Inspect MoTeC `.ld` traces:** run `python3 tools/validation/audit_motec_traces.py` (or open `.ld` in MoTeC i2 Pro under Wine/GE-Proton).
- **Drive locally at 60 FPS:** `python3 tools/drive2d/skidpad_harness.py` with any USB/Bluetooth controller.
- **Share engineering devlogs** (r/simracing, r/unrealengine, YouTube Shorts, Discord):
  - Milliken Moment Method SVG diagrams (`docs/validation/mmm/*.svg`)
  - MoTeC damper histogram & G-G plots (`docs/validation/motec_audit/*.svg`)
  - Blender cockpit WIP renders + clean engine-sim audio clips
  - Direct link to the live WebGPU demo + GitHub Issue #4 for real wheel-driver feedback.
