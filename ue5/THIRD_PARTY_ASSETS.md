# Assets that are not in the repo

The repo is public. Assets whose licence does not allow redistributing the source files (Fab, Unreal Marketplace,
anything paid) live in `ue5/Content/ThirdParty/`, which git ignores. Anyone cloning the repo fetches them from the
source below with their own account.

Add a row for every asset you place there:

| Folder in Content/ThirdParty | Asset | Source (URL) | Licence | Used for |
|---|---|---|---|---|
| | | | | |

Assets that may be redistributed (CC0, CC BY with credit, our own) go in the normal `Content/` folders and are
credited in `CREDITS.md`.

## Packaging & Trade-Dress Compliance Notes (UE 5.8)

1. **Offline LGPL-3.0 validation data:** Never copy `data/validation/` into `ue5/Content/`. Always stage runtime data with
   `node tools/ue5/stage_ue5_data.mjs`, which allowlists only runtime cars, tracks, tyres, radio, and environment JSON.
2. **Original / fictional car silhouettes (safe for commercial release as-is):** `Vela GT` (CC BY 4.0 concept), `Hayate`
   (CC BY 4.0 generic coupe), `Basilisk V12` (CC BY 4.0 fictional supercar), and `Strix GT7` (CC BY 4.0 fictional GT).
3. **Real-car-derived Sketchfab CC BY 4.0 models (`Kestrel GT`, `Harrier GT`, `Valenza *`, `Kronos *`, `Falcorn *`,
   `Aether *`, `Kaze *`):** All OEM badges, logos, plates, and brand names are stripped and ~2.5% proportional restyling is
   applied, with full CC BY 4.0 credits in `CREDITS.md`. Note that CC BY 4.0 covers the 3D artist's copyright, not
   automaker design patents or trade dress; before any paid commercial Steam/UE 5.8 release, replace or heavily re-sculpt
   any silhouette that closely resembles a trademarked production car.

## Fonts

- **Fonts of the Unreal menu** (`ue5/Content/UI/Fonts/`, made by `tools/ue5/build_ui_fonts.py` from https://github.com/google/fonts, all
  SIL Open Font License 1.1, licence texts next to the files): **Archivo** (Omnibus-Type; two fixed cuts of the variable font),
  **Barlow** and **Barlow Condensed** (Jeremy Tribby; Barlow with its own tabular figures as the default ones) and
  **M PLUS 1p** (M+ Fonts Project; only the letters of the Japanese menu).
