#!/usr/bin/env python3
"""The rendered rooms (shop_rooms.py -- render) in one picture: web/public/assets/cities/room_atlas.webp, 5 x 5 tiles of 512 x 320 in the
order of shops.json kinds + homes, first tile top left. facadeKit.ts and facade.ts map them back into 3D behind the glass."""
import json
import os

from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
D = json.load(open(os.path.join(ROOT, "data", "cities", "shops.json"), encoding="utf-8"))
N, W, H = 5, 512, 320
out = Image.new("RGB", (N * W, N * H))
for i, kind in enumerate(D["kinds"] + D["homes"]):
    im = Image.open(os.path.join(ROOT, "assets_source", "masters", "shop_rooms", kind + ".png")).convert("RGB")
    b = 4                                                        # the render's rim shows the window plane itself
    out.paste(im.crop((b, b, im.width - b, im.height - b)).resize((W, H), Image.LANCZOS), (i % N * W, i // N * H))
path = os.path.join(ROOT, "web", "public", "assets", "cities", "room_atlas.webp")
out.save(path, quality=82, method=6)
print(path, os.path.getsize(path) // 1024, "kB", out.size)
