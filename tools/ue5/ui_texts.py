"""Every English text of the Unreal menu, collected from the source, for the language files ue5/Content/UI/Text/<language>.json.

    python3 tools/ue5/ui_texts.py          lists what the language files lack or have too much
"""
from __future__ import annotations

import json
import os
import re

from ui_core import CHOICES, MENU, REPO, UI

TEXT = os.path.join(REPO, "ue5", "Content", "UI", "Text")
LANGUAGES = ("de", "es", "fr", "ja")
# names, keys and numbers that are the same in every language
SAME = re.compile(r'^(OPEN GRID|OpenGridUi|Cities/|[A-Z]$|[A-Z], [A-Z]$|Esc, P$|RT$|LT$|RB$|LB$|English$|Deutsch$|Fran|Espa|Text/|Grids/|\d+ x \d+$|\d+( %)?$|\{0\} (kg|km|km/h|s|Cr)$)')


def unescape(s: str) -> str:
    raw = re.sub(rb"\\x([0-9A-Fa-f]{2})", lambda m: bytes([int(m[1], 16)]), s.encode())
    return raw.decode("utf-8").replace('\\"', '"')


def texts() -> list[str]:
    found: dict[str, None] = {}
    with open(os.path.join(UI, "OpenGridUiScreens.cpp"), encoding="utf-8") as f:
        source = f.read()
    with open(os.path.join(UI, "OpenGridUiCore.cpp"), encoding="utf-8") as f:
        core = f.read()
    with open(os.path.join(UI, "OpenGridMenuSubsystem.cpp"), encoding="utf-8") as f:
        game = f.read()
    source = re.sub(r"//[^\n\"]*$", "", source, flags=re.M)
    for literal in re.findall(r'"((?:[^"\\\n]|\\.)*)"', source):
        s = unescape(literal)
        if re.match(r"^([A-Z]|\{\d\}|\d+ [a-z])", s):
            found[s] = None
    for literal in re.findall(r'\btr\("((?:[^"\\]|\\.)*)"', core) + re.findall(r'\bUiText\("((?:[^"\\]|\\.)*)"', game):
        found[unescape(literal)] = None
    with open(MENU, encoding="utf-8") as f:
        menu = json.load(f)
    for tab in menu["garage"]:
        found[tab["name"]] = None
        for group in tab["groups"]:
            found[group["name"]] = None
            for option in group["options"]:
                if group["kind"] == "choice" or option["id"] in ("stock", "same", "none"):       # names of parts stay as they are
                    found[option["name"]] = None
    for row in CHOICES.values():
        for value in row["values"]:
            found[value] = None
    return [s for s in found if s and not SAME.match(s)]


def load(language: str) -> dict:
    with open(os.path.join(TEXT, f"{language}.json"), encoding="utf-8") as f:
        return json.load(f)


if __name__ == "__main__":
    wanted = texts()
    print(len(wanted), "texts")
    for lang in LANGUAGES:
        have = load(lang) if os.path.exists(os.path.join(TEXT, f"{lang}.json")) else {}
        print(lang, "lacks", [s for s in wanted if s not in have], "has too much", [s for s in have if s not in wanted])
