#!/usr/bin/env python3
"""Checks the Unreal menu without Unreal: its lists, its translations, and a walk through every screen (needs g++ and Pillow).

    python3 tools/ue5/test_ui.py
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import preview_ui  # noqa: E402
import ui_core  # noqa: E402
import ui_texts  # noqa: E402

failed = 0


def check(what, good, detail=""):
    global failed
    failed += not good
    print(("ok    " if good else "WRONG ") + what + ("" if good or not detail else f": {detail}"))


def said(menu):
    return "\n".join(menu.log())


def outside(menu):
    """texts that do not fit into the window"""
    frame = menu.frame()
    wide = menu.size[0] / frame["scale"]
    texts = [d for d in frame["list"] if d["op"] == 2]
    return ["nothing is drawn"] if not texts else [d["t"] for d in texts if d["r"][0] < -1 or d["r"][0] + d["r"][2] > wide + 1]


def crossed(frame):
    """pairs of texts that lie on each other, and texts under 18 px at 1080 lines"""
    texts = [(d["t"], d["r"][0], d["r"][1] - d["s"] * 0.72, d["r"][0] + d["r"][2], d["r"][1] + d["s"] * 0.18) for d in frame["list"] if d["op"] == 2 and d["c"][3] > 0.05]
    out = [f"small: {d['t']}" for d in frame["list"] if d["op"] == 2 and d["s"] < 18]
    for i, a in enumerate(texts):
        out += [f"{a[0][:40]} | {b[0][:40]}" for b in texts[i + 1:] if min(a[3], b[3]) - max(a[1], b[1]) > 1 and min(a[4], b[4]) - max(a[2], b[2]) > 1]
    return out


run = subprocess.run(["node", os.path.join(HERE, "generate_ui_data.mjs"), "--check"], capture_output=True, text=True)
check("data/ue5/ui_menu.json is what the web game's modules say", run.returncode == 0, (run.stdout + run.stderr)[-300:])

wanted = ui_texts.texts()
for lang in ui_texts.LANGUAGES:
    have = ui_texts.load(lang)
    check(f"{lang}: every text is translated", all(t in have for t in wanted), [t for t in wanted if t not in have])

m = ui_core.Menu(preview_ui.measure)
check("the lists are read", m.loaded)
for name in ui_core.SCREENS[1:-1]:
    m.open("home")
    if name != "home":
        m.push(name)
    m.settle()
    check(f"{name}: all texts are in the window", not outside(m), outside(m))
    for key in ("down", "right", "left", "up", "next", "previous"):
        m.press(key)
        m.frame()
m.open("home"); m.settle(); said(m)
m.press("accept"); m.settle()
check("Drive on the first screen starts driving", "drive " in said(m))
m.open("home"); m.push("cities"); m.settle(); m.press("back"); m.settle()
check("back leads from the cities to the first screen", m.screen == "home", m.screen)
m.ingame(True, False); m.open("pause"); m.settle(); said(m); m.press("back"); m.settle()
check("back in the pause goes on driving", "resume" in said(m))

saves = []
for rows in ([{"name": "A", "you": True}], [{"name": "A", "you": True}, {"name": "B"}]):
    m = ui_core.Menu(preview_ui.measure, saved={"credits": 1000, "xp": 100})
    m.open("home"); m.settle()
    m.send("results", {"seconds": 90.0, "xp": 50, "credits": 800, "rows": rows}); m.settle()
    saves.append((m.saved().get("credits"), m.saved().get("xp"), any("Cr" in d["t"] for d in m.frame()["list"] if d["op"] == 2 and "XP" in d["t"])))
check("a race driven alone pays experience and no credits, and says no credits", saves[0] == (1000, 150, False), saves)
check("a race against others pays both", saves[1] == (1800, 150, True), saves)

m = ui_core.Menu(preview_ui.measure)
m.open("home"); m.frame()
for size in ((1280, 720), (1024, 768), (3440, 1440), (640, 360)):
    m.size = size
    for name in ("home", "race", "settings"):
        m.open("home")
        if name != "home":
            m.push(name)
        m.settle()
        check(f"{name} at {size[0]} x {size[1]}", not outside(m), outside(m))

for lang in ["en", *ui_texts.LANGUAGES]:
    for size in ((1920, 1080), (1280, 960)):
        def new(saved=preview_ui.SAVED, world=None):
            return ui_core.Menu(preview_ui.measure, ui_core.CONTENT, world, {**saved, "language": lang}, size)
        for name, make in preview_ui.shots(new):
            menu, frame = make()
            wrong = crossed(frame) + outside(menu)
            check(f"{lang} {size[0]} x {size[1]} {name}: large enough, no text on another", not wrong, wrong)

print("everything is right" if not failed else f"{failed} checks went wrong")
sys.exit(1 if failed else 0)
