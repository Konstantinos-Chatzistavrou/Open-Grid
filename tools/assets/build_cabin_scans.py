#!/usr/bin/env python3
"""Scanned cabin and clothing surfaces (ambientCG, CC0) as small tiling KTX2 pairs for web/src/scene/cockpit/materials.ts.

python3 tools/assets/build_cabin_scans.py <folder with the unpacked 1K scans, one subfolder per id>     (toktx in PATH)
<kit id>/col.ktx2: brightness around 0.8 without the scan's own hue (the player tints it), alpha = roughness / mean / 2.
<kit id>/nor.ktx2: OpenGL normal map. Rows go bottom-up, so v runs up like in the generated patterns.
"""
import glob, os, subprocess, sys, tempfile
import numpy as np
from PIL import Image
SRC = sys.argv[1]; OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'web', 'public', 'assets', 'kit', 'materials')
def rd(i, k, n):
    f = glob.glob(os.path.join(SRC, i, f'*_{k}.jpg'))[0]; return np.asarray(Image.open(f).convert('RGB').resize((n, n), Image.LANCZOS), float) / 255
def nrm(n): return n / np.linalg.norm(n, axis=2, keepdims=True)
def bend(n, h, amp):
    """lay a tiling height (texels) over a normal map"""
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) / 2 * amp; dy = -(np.roll(h, -1, 0) - np.roll(h, 1, 0)) / 2 * amp; o = n.copy(); o[..., 0] -= dx * n[..., 2]; o[..., 1] -= dy * n[..., 2]; return nrm(o)
def smooth(t): t = np.clip(t, 0, 1); return t * t * (3 - 2 * t)
def grid(n): y, x = np.mgrid[0:n, 0:n]; return (x + 0.5) / n, (y + 0.5) / n
def plain(c, n, r, N): return c, n, r
def holes(c, n, r, N):
    x, y = grid(N); row = np.floor(y * 18); u = (x * 18 + (row % 2) / 2) % 1 - 0.5; v = (y * 18) % 1 - 0.5; d = np.hypot(u, v); m = smooth((d - 0.17) / 0.07); return c * (0.10 + 0.90 * m), bend(n, m * 3.0, 1), np.maximum(r, 0.8 * (1 - m))
def ribs(c, n, r, N):
    x, _ = grid(N); t = np.abs((x * 4 % 1) * 2 - 1); h = np.sqrt(np.maximum(0, 1 - t ** 5)); st = smooth((t - 0.90) / 0.08); return c * (1 - 0.55 * st), bend(n, h * 15, 1), r
SETS = [  # kit id, scan, size, treatment, contrast kept
    ('leather_037', 'Leather037', 512, plain, 1.0, 1.0), ('leather_026', 'Leather026', 512, plain, 0.7, 1.4), ('leather_034c', 'Leather034C', 1024, plain, 0.55, 1.15),
    ('leather_037_perforated', 'Leather037', 512, holes, 1.0, 1.0), ('leather_037_ribbed', 'Leather037', 512, ribs, 1.0, 1.0),
    ('fabric_030', 'Fabric030', 512, plain, 0.8, 1.0), ('fabric_061', 'Fabric061', 512, plain, 0.8, 1.0), ('carpet_016', 'Carpet016', 512, plain, 0.8, 1.6)]
def tok(im, out, srgb, uastc):
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, 'a.png'); im.save(p); subprocess.run(['toktx', '--t2', '--genmipmap', '--assign_oetf', 'srgb' if srgb else 'linear', *(['--encode', 'uastc', '--uastc_quality', '2', '--uastc_rdo_l', '1.2', '--zcmp', '19'] if uastc else ['--encode', 'etc1s', '--clevel', '4', '--qlevel', '190']), out, p], check=True)
for kid, src, N, fn, con, ng in SETS:
    base = kid.replace('_perforated', '').replace('_ribbed', ''); sub = kid[len(base):].strip('_'); d = os.path.join(OUT, base); os.makedirs(d, exist_ok=True)
    c = rd(src, 'Color', N); lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4) @ [0.2126, 0.7152, 0.0722]; c = 0.62 * (lin / lin.mean()) ** con
    n = rd(src, 'NormalGL', N) * 2 - 1; n[..., :2] *= ng; n = nrm(n); r = rd(src, 'Roughness', N)[..., 0]; rm = r.mean(); c, n, r = fn(c, n, r, N); c = np.clip(c, 0, 1); s = np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)
    a = np.clip(r / rm / 2, 0, 1); col = Image.fromarray((np.dstack([s, s, s, a])[::-1] * 255).round().astype('uint8'), 'RGBA'); nor = Image.fromarray(((n[::-1] * 0.5 + 0.5) * 255).round().astype('uint8'), 'RGB')
    x = f'_{sub}' if sub else ''; tok(col, os.path.join(d, f'col{x}.ktx2'), True, False); tok(nor, os.path.join(d, f'nor{x}.ktx2'), False, True)
    print(kid, 'rough', round(rm, 2), [os.path.getsize(os.path.join(d, f'{k}{x}.ktx2')) // 1024 for k in ('col', 'nor')], 'KB')
