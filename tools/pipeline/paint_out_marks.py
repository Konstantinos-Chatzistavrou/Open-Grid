"""
Apache-2.0 - Open Grid. Paints maker names and logos out of the pictures inside the car files (marks.json).
Only the named pictures change; geometry, materials and every other picture stay byte for byte.
  python3 tools/pipeline/paint_out_marks.py [--check DIR] [car ...]
--check writes the pictures after the change to DIR and leaves the car files alone.
"""
import io
import json
import pathlib
import struct
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image, ImageFilter

ROOT = pathlib.Path(__file__).resolve().parents[2]


def unpack(kind, data):
    if kind == "image/webp":
        return Image.open(io.BytesIO(data))
    with tempfile.TemporaryDirectory() as t:
        pathlib.Path(t, "a.ktx2").write_bytes(data)
        subprocess.run(["ktx", "extract", "--transcode", "rgba8", f"{t}/a.ktx2", f"{t}/a.png"], check=True, capture_output=True)
        p = Image.open(f"{t}/a.png"); p.load(); return p.convert("RGBA")


def pack(kind, p, colour):
    if kind == "image/webp":
        o = io.BytesIO(); p.save(o, "WEBP", quality=90 if colour else 96, method=6); return o.getvalue()
    if p.mode == "RGBA" and p.getextrema()[3][0] == 255:
        p = p.convert("RGB")
    with tempfile.TemporaryDirectory() as t:     # same settings as the rest of the file
        p.save(f"{t}/a.png")
        subprocess.run(["toktx", "--t2", "--genmipmap", "--encode", "etc1s", "--qlevel", "192", "--assign_oetf", "srgb" if colour else "linear", f"{t}/a.ktx2", f"{t}/a.png"], check=True, capture_output=True)
        return pathlib.Path(t, "a.ktx2").read_bytes()


def paint(px, box, near=9):
    """what stands out from the colour along the edge of the box is filled from around it, transparency included"""
    h, w = px.shape[:2]; x0, y0, x1, y1 = [int(round(v * s / 348)) for v, s in zip(box, (w, h, w, h))]; how = (box[4:] or [""])[0]
    b = px[y0:y1, x0:x1]
    if how.startswith("#"):
        b[..., :3] = [int(how[i:i + 2], 16) for i in (1, 3, 5)]; return
    if how == "soft":                            # a sheet spanned between the four edges
        e = b.astype(float); u = np.linspace(0, 1, e.shape[1])[None, :, None]; v = np.linspace(0, 1, e.shape[0])[:, None, None]
        b[:] = (e[:, :1] * (1 - u) + e[:, -1:] * u) * .5 + (e[:1] * (1 - v) + e[-1:] * v) * .5; return
    rim = np.concatenate([b[0], b[-1], b[:, 0], b[:, -1]]).astype(np.int16); mid = np.median(rim, 0)
    off = np.abs(b.astype(np.int16) - mid).max(2) > near
    off = np.array(Image.fromarray(off.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(3))) > 0
    grain = b[~off].astype(float) - mid if (~off).any() else np.zeros((1, b.shape[2]))
    pick = np.random.default_rng(1).integers(0, len(grain), int(off.sum())); b[off] = np.clip(mid + grain[pick], 0, 255).astype(np.uint8)


def run(path, jobs, check=None):
    b = path.read_bytes(); n = struct.unpack("<I", b[12:16])[0]; j = json.loads(b[20:20 + n]); d = b[28 + n:]; new = {}
    bump = {t.get("source", next((e["source"] for e in t.get("extensions", {}).values() if "source" in e), None)) for t in (j["textures"][m["normalTexture"]["index"]] for m in j["materials"] if "normalTexture" in m)}
    for i, boxes in jobs.items():
        im = j["images"][int(i)]; v = j["bufferViews"][im["bufferView"]]; o = v.get("byteOffset", 0)
        p = unpack(im["mimeType"], d[o:o + v["byteLength"]]); px = np.array(p.convert("RGBA" if "A" in p.getbands() else "RGB"))
        for box in boxes:
            paint(px, box, 2 if int(i) in bump else 9)
        p = Image.fromarray(px)
        if check:
            p.save(pathlib.Path(check) / f"{path.stem}__{i}.png"); continue
        new[im["bufferView"]] = pack(im["mimeType"], p, int(i) not in bump)
    if check:
        return
    out = bytearray(); order = sorted((i for i, v in enumerate(j["bufferViews"]) if v.get("buffer", 0) == 0), key=lambda i: j["bufferViews"][i].get("byteOffset", 0))
    move = {}
    for i in order:                              # meshopt views carry their own offset into the same buffer
        v = j["bufferViews"][i]; e = v.get("extensions", {}).get("EXT_meshopt_compression")
        if e and e.get("buffer", 0) == 0:
            continue
        o = v.get("byteOffset", 0); move[i] = new.get(i, d[o:o + v["byteLength"]])
    for i, v in enumerate(j["bufferViews"]):
        e = v.get("extensions", {}).get("EXT_meshopt_compression")
        if e and e.get("buffer", 0) == 0:
            o = e.get("byteOffset", 0); data = d[o:o + e["byteLength"]]; t = e
        elif i in move:
            data = move[i]; t = v; v["byteLength"] = len(data)
        else:
            continue
        out += b"\0" * (-len(out) % 16); t["byteOffset"] = len(out); out += data
    out += b"\0" * (-len(out) % 4); j["buffers"][0]["byteLength"] = len(out)
    t = json.dumps(j, separators=(",", ":")).encode(); t += b" " * (-len(t) % 4)
    path.write_bytes(struct.pack("<4sII", b"glTF", 2, 28 + len(t) + len(out)) + struct.pack("<I4s", len(t), b"JSON") + t + struct.pack("<I4s", len(out), b"BIN\0") + bytes(out))
    print(f"{path.name}: {len(new)} pictures, {len(b) // 1024} -> {path.stat().st_size // 1024} KB")


if __name__ == "__main__":
    a = sys.argv[1:]; check = None
    if a[:1] == ["--check"]:
        check = a[1]; pathlib.Path(check).mkdir(parents=True, exist_ok=True); a = a[2:]
    marks = json.loads((pathlib.Path(__file__).parent / "marks.json").read_text())
    for name, jobs in marks.items():
        car, _, lod = name.partition(":")
        if car != "about" and (not a or car in a):
            run(next(ROOT.glob(f"web/public/assets/cars/v[345]/{car}_{lod or 'hero'}.glb")), {i: marks[car][b] if isinstance(b, str) else b for i, b in jobs.items()}, check)
