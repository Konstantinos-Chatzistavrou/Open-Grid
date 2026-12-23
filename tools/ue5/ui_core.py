"""The menu of the Unreal version as a Python object, for preview_ui.py and test_ui.py: compiles the engine-free part
(ue5/Source/OpenGrid/UI/OpenGridUi*.cpp) with g++ or clang++ into a temporary folder and drives it. No Unreal in here."""
from __future__ import annotations

import ctypes
import json
import os
import shutil
import subprocess
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
UI = os.path.join(REPO, "ue5", "Source", "OpenGrid", "UI")
CONTENT = os.path.join(REPO, "ue5", "Content", "UI")
MENU = os.path.join(REPO, "data", "ue5", "ui_menu.json")
FONTS = ["Archivo-Title.ttf", "Archivo-Name.ttf", "Barlow-Regular.ttf", "Barlow-Medium.ttf", "Barlow-SemiBold.ttf", "BarlowCondensed-BlackItalic.ttf", "MPLUS1p-Medium-Subset.ttf"]
SCREENS = ["none", "home", "cities", "race", "garage", "market", "multiplayer", "career", "settings", "pause", "results", "loading"]
KEYS = ["up", "down", "left", "right", "accept", "back", "previous", "next", "extra", "menu", "erase", "paste"]
# what UOpenGridMenuSubsystem offers, for a screen of 1080 lines
CHOICES = {
    "quality": {"values": ["Low", "Medium", "High", "Very high", "Film"], "index": 2},
    "window": {"values": ["Full screen", "Full screen, no border", "Window"], "index": 1},
    "resolution": {"values": ["1280 x 720", "1600 x 900", "1920 x 1080"], "index": 2},
    "scale": {"values": ["50 %", "60 %", "70 %", "80 %", "90 %", "100 %"], "index": 5},
    "frames": {"values": ["No limit", "30", "60", "90", "120", "144"], "index": 2},
    "vsync": {"values": ["Off", "On"], "index": 0},
    "automatic": {"values": ["Measure now"], "index": 0},
}
_LIB = None


def library():
    """compiled once per process"""
    global _LIB
    if _LIB:
        return _LIB
    compiler = shutil.which("g++") or shutil.which("clang++")
    if not compiler:
        raise SystemExit("needs g++ or clang++")
    folder = tempfile.mkdtemp(prefix="og_ui_")
    out = os.path.join(folder, "ui.so")
    sources = [os.path.join(UI, f) for f in ("OpenGridUiJson.cpp", "OpenGridUiCore.cpp", "OpenGridUiScreens.cpp")] + [os.path.join(HERE, "ui_core_host.cpp")]
    # the engine compiles game code without exceptions and RTTI and treats a shadowed name as an error
    subprocess.run([compiler, "-std=c++20", "-O1", "-fPIC", "-shared", "-fno-exceptions", "-fno-rtti", "-Wall", "-Wextra", "-Wshadow", "-Werror", *sources, "-o", out], check=True)
    lib = ctypes.CDLL(out)
    shutil.rmtree(folder)
    for name in ("ui_new",):
        getattr(lib, name).restype = ctypes.c_void_p
    for name in ("ui_log", "ui_saved", "ui_frame"):
        getattr(lib, name).restype = ctypes.c_char_p
    lib.ui_frame.argtypes = [ctypes.c_void_p, ctypes.c_double, ctypes.c_float, ctypes.c_float]
    lib.ui_pointer.argtypes = [ctypes.c_void_p, ctypes.c_float, ctypes.c_float, ctypes.c_int]
    lib.ui_loading.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_float]
    lib.ui_type.argtypes = [ctypes.c_void_p, ctypes.c_uint]
    for name in ("ui_open", "ui_push"):
        getattr(lib, name).argtypes = [ctypes.c_void_p, ctypes.c_int]
    for name in ("ui_press", "ui_ingame"):
        getattr(lib, name).argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int]
    for name in ("ui_clip", "ui_readout", "ui_results", "ui_party", "ui_account"):
        getattr(lib, name).argtypes = [ctypes.c_void_p, ctypes.c_char_p]
    for name in ("ui_free", "ui_screen", "ui_typing", "ui_log", "ui_saved"):
        getattr(lib, name).argtypes = [ctypes.c_void_p]
    _LIB = lib
    return lib


CALLBACK = ctypes.CFUNCTYPE(ctypes.c_float, ctypes.c_int, ctypes.c_float, ctypes.c_char_p)


class Menu:
    def __init__(self, measure=None, content=CONTENT, world=None, saved=None, size=(1920, 1080)):
        self.lib, self.size, self.time = library(), size, 0.0
        measure = measure or (lambda font, px, text: len(text) * px * 0.5)
        self._callback = CALLBACK(lambda font, px, text: measure(font, px, text.decode("utf-8")))       # kept alive
        world = {"cities": True, "cars": True, "parts": True, "choices": CHOICES, **(world or {})}
        self.lib.ui_new.argtypes = [CALLBACK, ctypes.c_char_p, ctypes.c_char_p]
        self.lib.ui_load.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p]
        self.me = self.lib.ui_new(self._callback, content.encode(), json.dumps(world).encode())
        with open(MENU, encoding="utf-8") as f:
            self.loaded = self.lib.ui_load(self.me, f.read().encode(), json.dumps(saved or {}).encode()) == 1

    def open(self, name): self.lib.ui_open(self.me, SCREENS.index(name))
    def push(self, name): self.lib.ui_push(self.me, SCREENS.index(name))
    @property
    def screen(self): return SCREENS[self.lib.ui_screen(self.me)]
    @property
    def typing(self): return self.lib.ui_typing(self.me) == 1
    def log(self): return self.lib.ui_log(self.me).decode().splitlines()
    def saved(self): return json.loads(self.lib.ui_saved(self.me).decode() or "{}")
    def send(self, what, value): getattr(self.lib, "ui_" + what)(self.me, json.dumps(value).encode())
    def ingame(self, playing, racing): self.lib.ui_ingame(self.me, int(playing), int(racing))
    def loading(self, city, progress): self.lib.ui_loading(self.me, city.encode(), progress)
    def clip(self, text): self.lib.ui_clip(self.me, text.encode())

    def frame(self, dt=1 / 60):
        self.time += dt
        return json.loads(self.lib.ui_frame(self.me, self.time, *self.size).decode())

    def settle(self):
        """lets everything that moves come to rest"""
        for _ in range(40):
            out = self.frame(0.05)
        return out

    def press(self, *keys, gamepad=False):
        for key in keys:
            self.lib.ui_press(self.me, KEYS.index(key), int(gamepad))
            out = self.frame()
        return out

    def type(self, text):
        for letter in text:
            self.lib.ui_type(self.me, ord(letter))
        return self.frame()

    def click(self, label, part=None):
        """presses the mouse on an entry of the last frame"""
        out = self.frame()
        hit = next(h for h in out["hits"] if h["label"] == label and part in (None, h["part"]))
        x, y, w, h = (v * out["scale"] for v in hit["r"])
        self.lib.ui_pointer(self.me, x + w / 2, y + h / 2, 1)
        return self.frame()

    def __del__(self):
        if getattr(self, "me", None):
            self.lib.ui_free(self.me)
