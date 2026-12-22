#!/usr/bin/env bash
# The driver figure from start to game file. toktx must be in PATH, web/node_modules installed.
#   tools/pipeline/build_driver.sh <human_base_meshes_bundle.blend> <work dir> [pack]
# The bundle is Blender Studio's Human Base Meshes v1.4.1 (CC0): https://www.blender.org/download/demo-files/
# "pack" skips the rig and the cloth simulation and only packs what is in the work dir.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; T="$ROOT/tools/pipeline"; D="$ROOT/web/public/assets/kit/models/driver"; W="$2"; mkdir -p "$D" "$W/out"
if [ "${3:-}" != pack ]; then
  blender -b --factory-startup "$1" -P "$T/driver_rig.py" -- "$W/rig.blend"
  blender -b "$W/rig.blend" -P "$T/driver_suit.py" -- "$W/suit.blend" 1
  blender -b "$W/suit.blend" -P "$T/driver_parts.py" -- "$W/out" 2048
fi
"$ROOT/web/node_modules/.bin/gltfpack" -i "$W/out/driver_raw.glb" -o "$D/model.glb" -cc -kn -km -ke -kv -vpf -vtf
# glTF's v runs down the picture: the green channel is turned to match
python3 - "$W/out" <<'P'
import sys
from PIL import Image, ImageOps
d = sys.argv[1]; r, g, b = Image.open(d + '/suit_normal.png').convert('RGB').split(); Image.merge('RGB', (r, ImageOps.invert(g), b)).save(d + '/n.png')
Image.open(d + '/suit_mask.png').convert('RGB').resize((1024, 1024), Image.LANCZOS).save(d + '/m.png')
P
toktx --t2 --genmipmap --assign_oetf linear --encode uastc --uastc_quality 2 --uastc_rdo_l 1.5 --zcmp 19 "$D/suit_normal.ktx2" "$W/out/n.png" &
toktx --t2 --genmipmap --assign_oetf linear --encode etc1s --clevel 4 --qlevel 200 "$D/suit_mask.ktx2" "$W/out/m.png"; wait
