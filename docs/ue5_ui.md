# The menu of the Unreal version

Design: `docs/ui_design.md`. State: written and checked **without Unreal**; it has not been compiled by Unreal or seen in it yet.

## Structure (`ue5/Source/OpenGrid/UI/`)

| File | What it does |
|---|---|
| `OpenGridUiTokens.h` | colours, sizes, spacing, times and font files, in one place |
| `OpenGridUiCore.*`, `OpenGridUiScreens.cpp`, `OpenGridUiJson.*` | all screens, focus, keys, translations, saved profile; plain C++20 without engine types. Each frame gives a list of boxes, gradients, texts, lines and pictures |
| `SOpenGridMenu.*` | the one Slate widget: paints that list, passes keys, gamepad, mouse and letters on |
| `OpenGridMenuSubsystem.*` | does what the screens ask for: car swap and look, camera, loading a city, races, pause, settings, sound, party, account |

Files the menu reads: `Content/UI/Fonts`, `Content/UI/Text` (translations; the English text is the key), `Content/UI/Grids` (street grids),
`Content/UI/Cities` (pictures), and the lists `Content/OpenGridData/ui/menu.json` (else `data/ue5/ui_menu.json`). Any of the grids and pictures may be
missing. The profile is saved in `Saved/OpenGrid/menu.json`; picture settings are Unreal's own `GameUserSettings.ini`.

## Start

1. `node tools/ue5/stage_ue5_data.mjs`: lists, routes and street grids (see `docs/ue5_first_import.md`).
2. Open the project and press Play: the menu opens over the level.
3. Straight into the car, as before: untick **Start In Menu** in the game mode, or start with `-nomenu`, or open a level with `?nomenu`.

While driving Escape, P or the menu button pauses. In the editor Escape ends Play, so use P there.

## Without Unreal

    python3 tools/ue5/preview_ui.py --out <folder> --sheet <file.jpg>     every screen as a picture (needs g++ and Pillow)
    python3 tools/ue5/test_ui.py                                          lists, translations, a walk through the screens
    node tools/ue5/generate_ui_data.mjs                                   makes data/ue5/ui_menu.json anew after a change in the web game
    python3 tools/ue5/ui_texts.py                                         texts that a translation lacks

The preview uses the real layout code and fonts, but Pillow draws it: Slate's letters and lines can look a little different.

## First real run: look at these

- **It compiles.** Names and signatures come from Epic's public API pages. Not confirmed there: `QuitGame`, the file-path form of `FSlateFontInfo`,
  the default arguments of `LoadPackageAsync`, `OnPaint` / `ComputeDesiredSize` of a leaf widget.
- **Dark edges**: dark at the left, clear towards the middle. If they are turned, `og.ui.TurnGradients 1` in the console, then change the default.
- **Text height**: the red bar and the text next to it are on one line. If all texts sit too high or low, see `OpenGridUiFonts::Ascent`.
- **Line width** of the street grids at 1080 and 2160 lines, and with a display scale other than 100 %.
- **Speed** of the city screen: a dense city is up to about 1,400 `MakeLines` calls a frame (`stat slate`).
- **Focus**: after opening the menu the keyboard and gamepad work without a click, also after a city was loaded.
- **Car**: browsing the market swaps the car without a long stop; the camera has the car on the right, not in a wall.
- **Pause**: the picture stands still and the menu goes on; the camera comes back to the car.
- **Cities**: the loading screen moves, the level opens, the car stands on the road at the start of the race.
- **Volume**: Unreal also sets the main volume when the window loses the focus.
- **Packaged game**: `Content/UI` is there as plain files, and cars and levels are cooked (`DefaultGame.ini`).

## What the menu does not offer, because the Unreal version lacks it

Rivals and police in races, time of day, traffic, driving line and braking aid, steering wheels and force feedback, own key bindings, engine
upgrades and suspension, interior and driver's clothes, friends, party codes, official races and other players' cars, photo mode and replays.
A city, car body or part that has not been imported is marked or left out. Parts change the look only. Weather in a race changes the
weather subsystem; rain is not drawn. Races and credits stay on this computer.
A race driven alone pays experience only, no credits; as there are no rivals yet, new cars come with the level.
