#!/usr/bin/env python3
"""Makes the font files of the Unreal interface (ue5/Content/UI/Fonts) from the originals of the Google Fonts repository.

    python3 tools/ue5/build_ui_fonts.py <folder with the downloaded files>        (needs fonttools)

Downloads (all SIL Open Font License, no reserved names): https://github.com/google/fonts, folders ofl/archivo, ofl/barlow, ofl/barlowcondensed.
Two changes, because Slate can neither set the axes of a variable font nor switch on a font's OpenType features:
  Archivo   one fixed cut (width 118, weight 660 and 560) out of the variable file
  Barlow    the figures are the font's own tabular ones, so that times and prices do not jump while they count
"""
from __future__ import annotations

import glob
import os
import shutil
import sys

from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "ue5", "Content", "UI", "Fonts")


def find(folder: str, *parts: str) -> str:
    for path in sorted(glob.glob(os.path.join(folder, "**", "*"), recursive=True)):
        name = os.path.basename(path)
        if all(p in name for p in parts):
            return path
    raise SystemExit(f"{' '.join(parts)} is not in {folder}")


def tabular(font: TTFont) -> int:
    """Points the digits at the glyphs of the font's 'tnum' feature."""
    swaps = {}
    gsub = font["GSUB"].table
    for record in gsub.FeatureList.FeatureRecord:
        if record.FeatureTag == "tnum":
            for index in record.Feature.LookupListIndex:
                for sub in gsub.LookupList.Lookup[index].SubTable:
                    swaps.update(getattr(getattr(sub, "ExtSubTable", sub), "mapping", {}))
    changed = 0
    for table in font["cmap"].tables:
        for code in range(0x30, 0x3A):
            glyph = table.cmap.get(code)
            if glyph in swaps:
                table.cmap[code] = swaps[glyph]
                changed += 1
    widths = {font["hmtx"][font.getBestCmap()[c]][0] for c in range(0x30, 0x3A)}
    if len(widths) != 1:
        raise SystemExit(f"the digits still have different widths: {widths}")
    return changed


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    src = sys.argv[1]
    os.makedirs(OUT, exist_ok=True)
    for out, weight in (("Archivo-Title.ttf", 660), ("Archivo-Name.ttf", 560)):
        font = instancer.instantiateVariableFont(TTFont(find(src, "Archivo", "wdth", ".ttf")), {"wdth": 118, "wght": weight})
        font.save(os.path.join(OUT, out))
    for name in ("Barlow-Regular.ttf", "Barlow-Medium.ttf", "Barlow-SemiBold.ttf"):
        font = TTFont(find(src, name))
        tabular(font)
        font.save(os.path.join(OUT, name))
    shutil.copy(find(src, "BarlowCondensed-BlackItalic.ttf"), os.path.join(OUT, "BarlowCondensed-BlackItalic.ttf"))
    for family in ("archivo", "barlow_", "barlowcondensed"):
        shutil.copy(find(src, family, "OFL.txt"), os.path.join(OUT, f"OFL-{family.strip('_')}.txt"))
    for name in sorted(os.listdir(OUT)):
        print(f"{os.path.getsize(os.path.join(OUT, name)) / 1024:7.1f} KB  {name}")


if __name__ == "__main__":
    main()
