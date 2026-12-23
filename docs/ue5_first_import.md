# First import into Unreal, step by step

For someone who has never opened Unreal: first **one car**, then **a small part of one city**. Stop at the first step that fails
and see "What to send back".

> **UNTESTED = nobody has done this in Unreal yet.** The scripts were checked against Epic's documentation and run against a
> stand-in (`tools/ue5/test_unreal_scripts.py`). Unreal has never compiled our C++ either. Expect problems.

## 1. The computer

Epic recommends for 5.8: Windows 11, quad-core 2.5 GHz or faster, **32 GB RAM**, a DirectX 12 graphics card with **8 GB or more**
and the latest driver ([source](https://dev.epicgames.com/documentation/en-us/unreal-engine/hardware-and-software-specifications-for-unreal-engine?application_version=5.8)).
An 8 GB laptop is far below this: use it for step 3 only.

## 2. Install

1. Epic Games Launcher, and in it **Unreal Engine 5.8**.
2. **Visual Studio 2026**, with the parts [Epic's page](https://dev.epicgames.com/documentation/en-us/unreal-engine/setting-up-visual-studio-development-environment-for-cplusplus-projects-in-unreal-engine?application_version=5.8) lists.
3. Copy the **whole repository** to a short folder without spaces, for example `C:\OpenGrid`.

## 3. Export the files (the laptop can do this)

In the repository's main folder. Needs Node.js, Chrome, Blender, and once `npm install` in `web/` and in `tools/ue5/`.

```
node tools/ue5/export_cars_for_ue.mjs vela_gt
python3 tools/ue5/export_city_for_ue.py paris
node tools/ue5/export_facades_for_ue.mjs paris --radius 150
blender -b --factory-startup -P tools/nyc/facade_kit.py -- ue paris
blender -b --factory-startup -P tools/nyc/shop_rooms.py -- ue
blender -b --factory-startup -P tools/nyc/street_furniture.py -- ue paris
blender -b --factory-startup -P tools/ue5/build_facade_textures.py
```

The last line needs the texture masters (`docs/kit.md`); without it walls are plain colours. Everything lands in `ue5/Import/`,
which is not in Git: copy it to the Unreal computer yourself.

## 4. Open the project (UNTESTED, most likely place to fail)

Double-click `ue5\OpenGrid.uproject` and answer **Yes** when it asks to rebuild modules. This takes long. If it cannot be compiled,
stop and send the log. A message that the level `L_nyc` is missing is right: no level exists yet.

## 5. Switch on two plugins

**Edit > Plugins**: tick **Python Editor Script Plugin** and **Editor Scripting Utilities**, then restart the editor
([source](https://dev.epicgames.com/documentation/en-us/unreal-engine/scripting-the-unreal-editor-using-python?application_version=5.8)).

## 6. Import one car (UNTESTED)

**Window > Output Log**, choose **Cmd** left of its input line, paste this in one line and press Enter. The editor does not react
while it works.

```
py "C:\OpenGrid\tools\ue5\ue5_import_all.py" OG_ONLY_CAR=vela_gt OG_CITY=none OG_SKIP_KIT=1 OG_SKIP_AUDIO=1
```

The log ends with a list: `OK`, `PROBLEM(S)` or `FAILED` for each step. Then look in the Content Browser under `OpenGrid`:
`Cars/vela_gt/body` looks like the car and has morph targets such as `crush_front`; `Blueprints/Cars/BP_Car_vela_gt` exists.
Write down: does the nose point along the red X axis, is the car 4 to 5 m long, are the colours right?

## 7. Import the part of Paris and build its level (UNTESTED)

**Save your own work first**: the second line opens another level without saving the open one.

```
py "C:\OpenGrid\tools\ue5\ue5_import_all.py" OG_ONLY_CAR=vela_gt OG_CITY=paris OG_SKIP_KIT=1 OG_SKIP_AUDIO=1
py "C:\OpenGrid\tools\ue5\ue5_build_city_level.py" OG_CITY=paris
```

You should see the level `OpenGrid/Maps/L_paris`: night, flat dark ground, street lamps, buildings around the start point only.
Click `OG_PlayerStart` in the Outliner and press **F** to go there. Known limits: the ground is flat (hills must be imported by
hand, the log prints the numbers) and you can drive through buildings.

## 8. Drive (UNTESTED)

Drag `BP_Car_vela_gt` into the level next to `OG_PlayerStart`, set **Auto Possess Player** to **Player 0** in Details, press
**Play**. W/A/S/D drive, Space handbrake, Q/E shift, R recover, C camera, Esc ends.

If all works, add one thing at a time: another car, a larger `--radius`, then audio and kit (leave out the `OG_SKIP_…`). Files you
exported again need `OG_FORCE_REIMPORT=1`.

## What to send back

1. The step number and a screenshot.
2. `ue5\Saved\OpenGrid\import_report.txt` and `city_level_report.txt` from the same folder, if they exist.
3. The newest `.log` in `ue5\Saved\Logs`. **It contains your Windows user name**: replace it in Notepad (Ctrl+H) first.

`py` is an unknown command: step 5 is missing. The editor closes while importing: probably too little memory; use a smaller
`--radius` and run the same line again, it continues.
