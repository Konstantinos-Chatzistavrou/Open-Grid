#!/usr/bin/env node
// Apache-2.0 — Clean UE 5.8 Runtime Data Stager.
// Copies ONLY shipping runtime data from data/ into ue5/Content/OpenGridData/,
// strictly excluding offline validation datasets (such as data/validation/racetrack-database/
// which is LGPL-3.0) and reference-only archives (data/reference/).
//
// Usage:
//   node tools/ue5/stage_ue5_data.mjs           # stage clean runtime data for UE 5.8 packaging
//   node tools/ue5/stage_ue5_data.mjs --dry-run # print exactly what will be staged
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const srcData = path.join(root, 'data');
const dstData = path.join(root, 'ue5', 'Content', 'OpenGridData');
const dryRun = process.argv.includes('--dry-run');

// Allowlist of shipping runtime-only paths (strictly excludes data/validation [LGPL-3.0] and data/reference).
const ALLOWLIST = [
  'cars',
  'tracks',
  'tracks_3d',
  'tires',
  'story',
  'upgrades',
  'dialogue',
  'world',
  'ai',
  'i18n',
  'powertrain',
  'physics',
  'materials',
  'rivals.json',
  'radio.json',
  'environment_presets.json',
];

function copyRecursive(src, dst) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    let count = 0;
    for (const entry of fs.readdirSync(src)) {
      count += copyRecursive(path.join(src, entry), path.join(dst, entry));
    }
    return count;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  return 1;
}

if (dryRun) {
  console.log('=== UE 5.8 Clean Runtime Data Staging (DRY RUN) ===');
  for (const rel of ALLOWLIST) {
    const full = path.join(srcData, rel);
    console.log(`  ${fs.existsSync(full) ? '+' : '!'} data/${rel}`);
  }
  console.log(`  ${fs.existsSync(path.join(srcData, 'ue5', 'ui_menu.json')) ? '+' : '!'} data/ue5/ui_menu.json -> OpenGridData/ui/menu.json`);
  console.log(`  ${fs.existsSync(path.join(root, 'web', 'public', 'ui', 'grids')) ? '+' : '!'} web/public/ui/grids -> ue5/Content/UI/Grids`);
  console.log('Explicitly excluded: data/validation/ (contains LGPL-3.0 tracks), data/reference/');
  process.exit(0);
}

fs.rmSync(dstData, { recursive: true, force: true });
fs.mkdirSync(dstData, { recursive: true });

let totalFiles = 0;
for (const rel of ALLOWLIST) {
  const src = path.join(srcData, rel);
  if (!fs.existsSync(src)) continue;
  totalFiles += copyRecursive(src, path.join(dstData, rel));
}
// measurements the car exporter wrote (export_cars_for_ue.mjs): cabins/<car>.json, fit/<car>.json and cabins/_library.json
const imported = path.join(root, 'ue5', 'Import');
for (const id of fs.existsSync(imported) ? fs.readdirSync(imported) : []) for (const [from, to] of [['cabin.json', `cabins/${id}.json`], ['fit.json', `fit/${id}.json`], ['cabin/library.json', 'cabins/_library.json']]) if ((id === '_shared') === (from === 'cabin/library.json') && fs.existsSync(path.join(imported, id, from))) totalFiles += copyRecursive(path.join(imported, id, from), path.join(dstData, to));
// the menu: its lists (generate_ui_data.mjs) go with the data, the street grids of the cities next to its fonts and pictures
const uiMenu = path.join(srcData, 'ue5', 'ui_menu.json');
if (fs.existsSync(uiMenu)) totalFiles += copyRecursive(uiMenu, path.join(dstData, 'ui', 'menu.json'));
const grids = path.join(root, 'web', 'public', 'ui', 'grids'), gridNames = fs.existsSync(grids) ? fs.readdirSync(grids).filter((f) => f.endsWith('.json')) : [];
for (const f of gridNames) copyRecursive(path.join(grids, f), path.join(root, 'ue5', 'Content', 'UI', 'Grids', f));
console.log(gridNames.length ? `Copied ${gridNames.length} street grids into ue5/Content/UI/Grids/.` : 'No street grids yet (python3 tools/ui/build_street_grids.py makes them): the menu shows the cities without them.');
console.log(`Staged ${totalFiles} clean runtime data files into ue5/Content/OpenGridData/ (LGPL validation data excluded).`);
