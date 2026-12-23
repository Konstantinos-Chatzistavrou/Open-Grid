#!/usr/bin/env python3
"""Draws the screens of the Unreal menu as pictures, without Unreal: the composition, the texts and their widths come from the
same C++ files and the same fonts as in the game (ui_core.py), only the painting is done by Pillow here.

    python3 tools/ue5/preview_ui.py --out <folder> [--only home,cities] [--content <folder>] [--size 1920x1080] [--language de] [--scene <picture>]

This is a preview and NOT a picture of the game: letters are smoothed differently, and where the game shows the car and the
city behind the menu, --scene puts any picture there (without it a plain grey stage is drawn). --content is a folder with
Cities/<id>.png and Grids/<id>.json in place of ue5/Content/UI, to look at pictures and street grids that are not there yet.
"""
from __future__ import annotations

import argparse
import functools
import os

from PIL import Image, ImageDraw, ImageFont

from ui_core import CONTENT, FONTS, SCREENS, Menu

OVER = 2      # lines are drawn at twice the size and made smaller, so they are smooth


@functools.lru_cache(maxsize=512)
def font(index: int, px: float):
    path = os.path.join(CONTENT, "Fonts", FONTS[index])
    return ImageFont.truetype(path if os.path.exists(path) else os.path.join(CONTENT, "Fonts", FONTS[3]), max(1, px), layout_engine=ImageFont.Layout.BASIC)


@functools.lru_cache(maxsize=65536)
def measure(index: int, px: float, text: str) -> float:
    return font(index, 100).getlength(text) * px / 100


def rgba(c, alpha=1.0):
    return tuple(int(round(v * 255)) for v in c[:3]) + (int(round(c[3] * 255 * alpha)),)


def stage(size, scene):
    """what the game would show behind the menu"""
    if scene:
        img = Image.open(scene).convert("RGB")
        k = max(size[0] / img.width, size[1] / img.height)
        img = img.resize((round(img.width * k), round(img.height * k)), Image.LANCZOS)
        x, y = (img.width - size[0]) // 2, (img.height - size[1]) // 2
        return img.crop((x, y, x + size[0], y + size[1]))
    img = Image.new("RGB", size, (58, 60, 63))
    d = ImageDraw.Draw(img)
    w, h = size
    d.rectangle((0, h * 0.66, w, h), fill=(36, 37, 39))
    d.rectangle((w * 0.36, h * 0.44, w * 0.86, h * 0.70), fill=(92, 95, 99))
    d.text((w * 0.61, h * 0.57), "the car stands here", font=font(2, 26 * h / 1080), fill=(20, 21, 23), anchor="mm")
    return img


def paint(frame, size, content, scene=None):
    k = frame["scale"]
    img = stage(size, scene).convert("RGB")
    lines = []

    def flush():
        nonlocal img, lines
        if not lines:
            return
        box = [min(min(p[::2]) for p, _, _ in lines), min(min(p[1::2]) for p, _, _ in lines), max(max(p[::2]) for p, _, _ in lines), max(max(p[1::2]) for p, _, _ in lines)]
        x0, y0 = max(0, int(box[0] * k) - 8), max(0, int(box[1] * k) - 8)
        x1, y1 = min(size[0], int(box[2] * k) + 9), min(size[1], int(box[3] * k) + 9)
        if x1 > x0 and y1 > y0:
            layer = Image.new("RGBA", ((x1 - x0) * OVER, (y1 - y0) * OVER), (0, 0, 0, 0))
            d = ImageDraw.Draw(layer)
            tint = lines[-1][2]
            d.rectangle((0, 0, *layer.size), fill=(*rgba(tint)[:3], 0))
            for p, width, color in lines:
                pts = [((p[i] * k - x0) * OVER, (p[i + 1] * k - y0) * OVER) for i in range(0, len(p), 2)]
                d.line(pts, fill=rgba(color), width=max(1, round(width * k * OVER)), joint="curve")
            layer = layer.resize((x1 - x0, y1 - y0), Image.BOX)
            img.paste(layer.convert("RGB"), (x0, y0), layer.getchannel("A"))
        lines = []

    for c in frame["list"]:
        x, y, w, h = (v * k for v in c["r"])
        if c["op"] == 3:
            lines.append((c["p"], c["s"], c["c"]))
            continue
        flush()
        if c["op"] == 0:
            box = (round(x), round(y), max(round(x + w), round(x) + 1), max(round(y + h), round(y) + 1))
            img.paste(Image.new("RGB", (box[2] - box[0], box[3] - box[1]), rgba(c["c"])[:3]), box[:2], Image.new("L", (box[2] - box[0], box[3] - box[1]), rgba(c["c"])[3]))
        elif c["op"] == 1:
            n = max(2, round(h if c["v"] else w))
            a0, a1 = c["c"][3] * 255, c["c2"][3] * 255
            ramp = Image.new("L", (1, n) if c["v"] else (n, 1))
            ramp.putdata([round(a0 + (a1 - a0) * i / (n - 1)) for i in range(n)])
            target = (max(1, round(x + w) - round(x)), max(1, round(y + h) - round(y)))
            img.paste(Image.new("RGB", target, rgba(c["c"])[:3]), (round(x), round(y)), ramp.resize(target))
        elif c["op"] == 4:
            photo = Image.open(os.path.join(content, c["t"])).convert("RGB")
            s = max(size[0] / photo.width, size[1] / photo.height)
            photo = photo.resize((round(photo.width * s), round(photo.height * s)), Image.LANCZOS)
            left, top = (photo.width - size[0]) // 2, (photo.height - size[1]) // 2
            img = Image.blend(img, photo.crop((left, top, left + size[0], top + size[1])), min(1.0, c["c"][3]))
        elif c["op"] == 2:
            f = font(c["f"], c["s"] * k)
            mask = Image.new("L", (int(w + c["s"] * k) + 8, int(c["s"] * k * 1.7) + 4), 0)
            ImageDraw.Draw(mask).text((4, int(c["s"] * k * 1.2)), c["t"], font=f, fill=255, anchor="ls")
            alpha = c["c"][3]
            if alpha < 1:
                mask = mask.point(lambda v: round(v * alpha))
            img.paste(Image.new("RGB", mask.size, rgba(c["c"])[:3]), (round(x) - 4, round(y) - int(c["s"] * k * 1.2)), mask)
    flush()
    return img


SAVED = {"name": "Mika", "city": "tokyo", "car": "kestrel_gt", "xp": 21500, "credits": 184250, "bought": ["kestrel_gt"], "laps": 3, "partyAddress": "ws://192.168.1.20:8787",
         "records": {"tokyo:3": 312.418, "paris:1": 141.77}, "history": [
             {"city": "tokyo", "laps": 3, "seconds": 312.418, "car": "kestrel_gt", "xp": 640}, {"city": "tokyo", "laps": 3, "seconds": 318.902, "car": "kestrel_gt", "xp": 610}, {"city": "paris", "laps": 1, "seconds": 141.77, "car": "vela_gt", "xp": 280}]}


def shots(new):
    """name -> menu in the state to draw"""
    def start(screen, then=lambda m: None, **more):
        m = new(**more)
        m.open("home")
        m.frame()
        if screen != "home":
            m.push(screen)
        m.settle()
        then(m)
        return m, m.settle()

    def city(name):
        def go(m):
            for _ in range(20):
                if any(h["focused"] and h["label"] == name for h in m.frame()["hits"]):
                    return
                m.press("down")
        return go

    party = {"link": 2, "leader": True, "city": "tokyo", "members": [{"name": "Mika", "car": "kestrel_gt", "leader": True, "you": True}, {"name": "Noor", "car": "hayate", "ready": True}, {"name": "Sascha", "car": "vela_gt"}]}
    yield "home", lambda: start("home")
    yield "home_day_one", lambda: start("home", world={"cities": [], "cars": [], "parts": []}, saved={})
    yield "quit", lambda: start("home", lambda m: m.press("back"))
    yield "cities", lambda: start("cities")
    yield "cities_paris", lambda: start("cities", city("Paris"))
    yield "cities_not_built", lambda: start("cities", city("Toronto"), world={"cities": ["tokyo"]})
    yield "race", lambda: start("race", lambda m: m.press("down"))
    yield "garage_paint", lambda: start("garage", lambda m: m.press("next", "next", "right", "right"))
    yield "garage_wheels", lambda: start("garage", lambda m: m.press(*["previous"] * 3, "right", "right", "right"))
    yield "market", lambda: start("market", lambda m: m.press("right", "right"))
    yield "market_buy", lambda: start("market", lambda m: m.press("right", "right", "accept"), saved={**SAVED, "xp": 0, "credits": 900000})
    yield "multiplayer", lambda: start("multiplayer")
    yield "multiplayer_party", lambda: start("multiplayer", lambda m: m.send("party", party))
    yield "career", lambda: start("career")
    yield "career_races", lambda: start("career", lambda m: m.press("next"))
    yield "career_account", lambda: start("career", lambda m: m.press("next", "next", "down"))
    yield "settings", lambda: start("settings", lambda m: m.press("right", "down"))
    yield "settings_controls", lambda: start("settings", lambda m: m.press("next", "next"))
    yield "settings_help", lambda: start("settings", lambda m: m.press("next", "next", "next", "right", "down", gamepad=True))
    yield "settings_about", lambda: start("settings", lambda m: m.press("previous", "right"))

    def pause():
        m = new()
        m.ingame(True, True)
        m.open("pause")
        return m, m.settle()

    def results(value, saved=SAVED):
        m = new(saved={**saved, "race": {}})
        m.open("home"); m.push("race"); m.frame()
        m.press("up", "accept")
        m.send("results", value)
        return m, m.settle()

    def loading():
        m = new()
        m.loading("tokyo", 0.0)
        m.frame()
        m.loading("tokyo", 0.45)
        return m, m.settle()

    yield "pause", pause
    yield "results", lambda: results({"seconds": 309.204, "bestLap": 101.82, "xp": 660, "credits": 10560, "rows": [{"name": "Mika", "seconds": 309.204, "you": True}]})
    yield "results_places", lambda: results({"place": 2, "seconds": 316.0, "xp": 420, "credits": 0, "rows": [{"name": "Noor", "seconds": 311.3}, {"name": "Mika", "seconds": 316.0, "you": True}, {"name": "Sascha", "seconds": 0, "finished": False}]})
    yield "loading", loading

    def driving(value):
        m = new()
        m.frame()
        m.send("readout", value)
        return m, m.settle()

    yield "driving", lambda: driving({"kmh": 187, "gear": "4", "racing": True, "lap": 2, "laps": 3, "time": 141.38, "last": 101.82, "best": 101.82})
    yield "countdown", lambda: driving({"kmh": 0, "gear": "N", "racing": True, "lap": 1, "laps": 3, "countdown": 1.4})


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", required=True)
    ap.add_argument("--only", default="")
    ap.add_argument("--content", default=CONTENT)
    ap.add_argument("--size", default="1920x1080")
    ap.add_argument("--language", default="en")
    ap.add_argument("--scene")
    ap.add_argument("--sheet", help="also one picture with all of them, small")
    a = ap.parse_args()
    size = tuple(int(v) for v in a.size.split("x"))
    os.makedirs(a.out, exist_ok=True)
    only = [s for s in a.only.split(",") if s]

    def new(saved=SAVED, world=None):
        return Menu(measure, a.content, world, {**saved, "language": a.language}, size)

    small = []
    for name, make in shots(new):
        if only and name not in only:
            continue
        _, frame = make()
        img = paint(frame, size, a.content, a.scene)
        img.save(os.path.join(a.out, f"{name}.png"))
        small.append((name, img.resize((640, round(640 * size[1] / size[0])), Image.LANCZOS)))
        print(name, len(frame["list"]), "things to draw")
    if a.sheet and small:
        h = small[0][1].height + 30
        rows = (len(small) + 2) // 3
        sheet = Image.new("RGB", (3 * 650 + 10, rows * h + 10), (24, 26, 28))
        d = ImageDraw.Draw(sheet)
        for i, (name, img) in enumerate(small):
            x, y = 10 + i % 3 * 650, 10 + i // 3 * h
            sheet.paste(img, (x, y))
            d.text((x, y + img.height + 3), name, font=font(3, 18), fill=(190, 190, 186))
        sheet.save(a.sheet, quality=88)


if __name__ == "__main__":
    main()
