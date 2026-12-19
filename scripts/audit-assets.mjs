#!/usr/bin/env node
/**
 * Open-Grid Stage 1 Asset Audit Tool (`scripts/audit-assets.mjs`)
 *
 * Audits all runtime GLBs, textures, HDRIs, car visual configs, kit manifests,
 * license ledgers, and `docs/asset_manifest.json` against Open-Grid's AAA
 * graphics budgets and governance guardrails.
 *
 * Usage:
 *   node scripts/audit-assets.mjs
 *   node scripts/audit-assets.mjs --json docs/audit_baseline.json
 *   node scripts/audit-assets.mjs --strict          # exits 1 on hard-cap or license violations
 *   node scripts/audit-assets.mjs --include-cities  # also summarizes per-city tile counts/sizes
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const strict = args.includes('--strict');
const includeCities = args.includes('--include-cities');
const jsonIdx = args.indexOf('--json');
const jsonOut = jsonIdx >= 0 ? args[jsonIdx + 1] : null;

const BUDGETS = {
  player_hero_car: { lod0: 120_000, hardCap: 150_000, lod1: 60_000, lod2: 24_000, maxMeshes: 80, maxMats: 45 },
  close_rival_car: { lod0: 60_000, lod1: 25_000, lod2: 10_000 },
  traffic_car: { lod0: 15_000, lod1: 6_000, lod2: 2_000 },
  car_part: { lod0: 20_000 },
  hero_building_block: { lod0: 30_000, lod1: 10_000, lod2: 3_000 },
  street_prop: { lod0: 3_000, lod1: 1_000 },
  garage_prop: { lod0: 15_000 },
};

function rel(p) {
  return path.relative(ROOT, p).split(path.sep).join('/');
}

function walk(dir, filterFn = () => true) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full, filterFn));
    else if (filterFn(full)) out.push(full);
  }
  return out;
}

/** Fast zero-dependency GLB binary header parser (reads JSON chunk + binary sizes). */
export function inspectGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 20 || buf.toString('ascii', 0, 4) !== 'glTF') {
    return { error: 'Not a valid GLB header', file: rel(filePath), bytes: buf.length };
  }
  const version = buf.readUInt32LE(4);
  const chunk0Len = buf.readUInt32LE(12);
  const chunk0Type = buf.readUInt32LE(16);
  if (chunk0Type !== 0x4e4f534a) {
    return { error: 'First GLB chunk is not JSON', file: rel(filePath), bytes: buf.length };
  }
  const json = JSON.parse(buf.toString('utf8', 20, 20 + chunk0Len));
  const accessors = json.accessors ?? [];
  const meshes = json.meshes ?? [];
  const materials = json.materials ?? [];
  const images = json.images ?? [];
  const nodes = json.nodes ?? [];
  const extensionsUsed = json.extensionsUsed ?? [];
  const extensionsRequired = json.extensionsRequired ?? [];

  let triangles = 0;
  let primitives = 0;
  let vertices = 0;
  for (const m of meshes) {
    for (const p of m.primitives ?? []) {
      primitives++;
      const mode = p.mode ?? 4; // TRIANGLES default
      if (p.attributes?.POSITION !== undefined) {
        vertices += accessors[p.attributes.POSITION]?.count ?? 0;
      }
      if (mode === 4) {
        if (p.indices !== undefined) {
          triangles += Math.floor((accessors[p.indices]?.count ?? 0) / 3);
        } else if (p.attributes?.POSITION !== undefined) {
          triangles += Math.floor((accessors[p.attributes.POSITION]?.count ?? 0) / 3);
        }
      }
    }
  }

  const mimes = {};
  for (const img of images) {
    const mime = img.mimeType ?? (img.uri ? path.extname(img.uri).slice(1) || 'uri' : 'unknown');
    mimes[mime] = (mimes[mime] ?? 0) + 1;
  }

  const nodeNames = nodes.map((n) => n.name).filter(Boolean);
  const hasWheels = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'].every((w) => nodeNames.includes(w));
  const hasMeshopt = extensionsUsed.includes('EXT_meshopt_compression');
  const hasDraco = extensionsUsed.includes('KHR_draco_mesh_compression');
  const hasKtx2 = extensionsUsed.includes('KHR_texture_basisu') || Boolean(mimes['image/ktx2']);
  const hasWebp = extensionsUsed.includes('EXT_texture_webp') || Boolean(mimes['image/webp']);
  const hasUncompressedImages = Boolean(mimes['image/png'] || mimes['image/jpeg']);

  return {
    file: rel(filePath),
    version,
    bytes: buf.length,
    mb: Number((buf.length / 1048576).toFixed(2)),
    triangles,
    vertices,
    meshes: meshes.length,
    primitives,
    materials: materials.length,
    images: images.length,
    mimes,
    hasMeshopt,
    hasDraco,
    hasKtx2,
    hasWebp,
    hasUncompressedImages,
    hasWheels,
    extensionsUsed,
    extensionsRequired,
  };
}

function classifyGlb(relPath) {
  const base = path.basename(relPath);
  if (relPath.startsWith('web/public/assets/cars/traffic/') || base.includes('_traffic')) return 'traffic_car';
  if (relPath.startsWith('web/public/assets/cars/')) {
    if (base.includes('_lod1')) return 'car_lod1';
    if (base.includes('_lod2')) return 'car_lod2';
    if (base.includes('_hero')) return 'player_hero_car';
    return 'car_part';
  }
  if (relPath.startsWith('web/public/assets/kit/facades/')) return 'hero_building_block';
  if (relPath.startsWith('web/public/assets/kit/props/')) return 'street_prop';
  if (relPath.startsWith('web/public/assets/kit/nature/')) return 'street_prop';
  if (relPath.startsWith('web/public/assets/garage/props/')) return 'garage_prop';
  if (relPath.startsWith('web/public/assets/city/')) return 'legacy_city';
  return 'other';
}

function evaluateGlb(info) {
  const kind = classifyGlb(info.file);
  const warnings = [];
  const errors = [];

  if (info.error) {
    errors.push(info.error);
    return { kind, warnings, errors };
  }

  if (!info.hasMeshopt && info.triangles > 1000) {
    warnings.push('missing EXT_meshopt_compression');
  }
  if (info.hasDraco) {
    warnings.push('uses Draco (GLTFLoader registers Meshopt+KTX2 only)');
  }
  if (info.images > 0 && !info.hasKtx2) {
    warnings.push(`non-KTX2 textures (${Object.keys(info.mimes).join(', ')})`);
  }

  if (kind === 'player_hero_car') {
    if (info.triangles > BUDGETS.player_hero_car.hardCap) {
      errors.push(`tris ${info.triangles} exceeds hard cap ${BUDGETS.player_hero_car.hardCap}`);
    } else if (info.triangles > BUDGETS.player_hero_car.lod0) {
      warnings.push(`tris ${info.triangles} above 120k target (within 150k cap)`);
    }
    if (info.meshes > BUDGETS.player_hero_car.maxMeshes) {
      warnings.push(`high mesh fragmentation (${info.meshes} meshes)`);
    }
    if (info.materials > BUDGETS.player_hero_car.maxMats) {
      warnings.push(`high material count (${info.materials} materials)`);
    }
    if (!info.hasWheels) {
      warnings.push('missing standard wheel_FL/FR/RL/RR nodes');
    }
  } else if (kind === 'car_lod1' && info.triangles > BUDGETS.player_hero_car.lod1) {
    errors.push(`LOD1 tris ${info.triangles} exceeds ${BUDGETS.player_hero_car.lod1}`);
  } else if (kind === 'car_lod2' && info.triangles > BUDGETS.player_hero_car.lod2) {
    errors.push(`LOD2 tris ${info.triangles} exceeds ${BUDGETS.player_hero_car.lod2}`);
  } else if (kind === 'traffic_car' && info.triangles > BUDGETS.traffic_car.lod0) {
    warnings.push(`traffic tris ${info.triangles} exceeds 15k LOD0 budget`);
  } else if (kind === 'car_part' && info.triangles > BUDGETS.car_part.lod0) {
    warnings.push(`custom part tris ${info.triangles} exceeds 20k part budget`);
  } else if (kind === 'hero_building_block' && info.triangles > BUDGETS.hero_building_block.lod0) {
    errors.push(`building block tris ${info.triangles} exceeds 30k LOD0 budget`);
  } else if (kind === 'street_prop' && info.triangles > BUDGETS.street_prop.lod0) {
    errors.push(`street prop tris ${info.triangles} exceeds 3k LOD0 budget`);
  }

  return { kind, warnings, errors };
}

function auditCarVisualConfigs() {
  const dir = path.join(ROOT, 'web/public/data/cars');
  if (!fs.existsSync(dir)) return { total: 0, missingModels: [], sharedVelaLodCount: 0, entries: [] };
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.visual.json')).sort();
  const entries = [];
  const missingModels = [];
  let sharedVelaLodCount = 0;

  for (const f of files) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const resolveRes = (res) => (res ? path.join(ROOT, 'web/public/assets', res.replace(/^res:\/\/assets\//, '')) : null);
    const heroPath = resolveRes(j.model);
    const lodPath = resolveRes(j.lod_model);
    const heroExists = heroPath ? fs.existsSync(heroPath) : false;
    const lodExists = lodPath ? fs.existsSync(lodPath) : false;
    if (!heroExists) missingModels.push({ visual: f, field: 'model', value: j.model });
    if (j.lod_model && !lodExists) missingModels.push({ visual: f, field: 'lod_model', value: j.lod_model });
    if (j.lod_model && j.lod_model.includes('vela_gt_traffic.glb') && !f.startsWith('vela_gt')) {
      sharedVelaLodCount++;
    }
    entries.push({
      file: f,
      model: j.model,
      lod_model: j.lod_model ?? null,
      heroExists,
      lodExists,
      hasCustomLod: Boolean(j.lod_model && !j.lod_model.includes('vela_gt_traffic.glb')),
    });
  }
  return { total: files.length, missingModels, sharedVelaLodCount, entries };
}

function auditKitAndTrees() {
  const hdriManifestPath = path.join(ROOT, 'web/public/assets/kit/hdri/manifest.json');
  const matManifestPath = path.join(ROOT, 'web/public/assets/kit/materials/manifest.json');
  const treeDir = path.join(ROOT, 'web/public/assets/trees');

  const hdris = fs.existsSync(hdriManifestPath)
    ? (JSON.parse(fs.readFileSync(hdriManifestPath, 'utf8')).hdris ?? [])
    : [];
  const materials = fs.existsSync(matManifestPath)
    ? (JSON.parse(fs.readFileSync(matManifestPath, 'utf8')).materials ?? [])
    : [];

  const hdriRoles = {};
  for (const h of hdris) hdriRoles[h.role] = (hdriRoles[h.role] ?? 0) + 1;

  const missingKitFiles = [];
  for (const h of hdris) {
    const fp = path.join(ROOT, 'web/public/assets/kit/hdri', h.file);
    if (!fs.existsSync(fp)) missingKitFiles.push(rel(fp));
  }
  for (const m of materials) {
    for (const f of Object.values(m.files ?? {})) {
      const fp = path.join(ROOT, 'web/public/assets/kit/materials', f);
      if (!fs.existsSync(fp)) missingKitFiles.push(rel(fp));
    }
  }

  const treeFiles = walk(treeDir).map((p) => ({
    file: rel(p),
    ext: path.extname(p).toLowerCase(),
    kb: Math.round(fs.statSync(p).size / 1024),
  }));
  const nonKtxTrees = treeFiles.filter((t) => /\.(png|jpe?g|webp)$/i.test(t.ext));

  return {
    hdriCount: hdris.length,
    hdriRoles,
    materialCount: materials.length,
    missingKitFiles,
    treeFilesCount: treeFiles.length,
    nonKtxTreeTextures: nonKtxTrees.map((t) => t.file),
  };
}

function auditCitiesSummary() {
  const summary = [];
  const nycDir = path.join(ROOT, 'web/public/assets/nyc');
  if (fs.existsSync(nycDir)) {
    const files = walk(nycDir);
    summary.push({
      city: 'nyc',
      files: files.length,
      mb: Number((files.reduce((a, p) => a + fs.statSync(p).size, 0) / 1048576).toFixed(2)),
    });
  }
  const citiesDir = path.join(ROOT, 'web/public/assets/cities');
  if (fs.existsSync(citiesDir)) {
    for (const e of fs.readdirSync(citiesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isDirectory()) continue;
      const files = walk(path.join(citiesDir, e.name));
      summary.push({
        city: e.name,
        files: files.length,
        mb: Number((files.reduce((a, p) => a + fs.statSync(p).size, 0) / 1048576).toFixed(2)),
      });
    }
  }
  return summary;
}

function runLicenseCheck() {
  try {
    const out = execFileSync(process.execPath, [path.join(ROOT, 'tools/assets/check_licences.mjs')], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    return { ok: true, output: out.trim() };
  } catch (err) {
    return { ok: false, output: `${err.stdout ?? ''}\n${err.stderr ?? ''}`.trim() };
  }
}

function main() {
  const glbRoots = [
    'web/public/assets/cars',
    'web/public/assets/city',
    'web/public/assets/garage/props',
    'web/public/assets/kit',
  ];
  const glbFiles = glbRoots.flatMap((d) => walk(path.join(ROOT, d), (p) => p.endsWith('.glb')));

  const glbResults = [];
  let totalErrors = 0;
  let totalWarnings = 0;
  for (const f of glbFiles) {
    const info = inspectGlb(f);
    const evalRes = evaluateGlb(info);
    totalErrors += evalRes.errors.length;
    totalWarnings += evalRes.warnings.length;
    glbResults.push({ ...info, ...evalRes });
  }

  const carVisuals = auditCarVisualConfigs();
  const kitAndTrees = auditKitAndTrees();
  const licenseCheck = runLicenseCheck();
  if (!licenseCheck.ok) totalErrors++;
  totalErrors += carVisuals.missingModels.length + kitAndTrees.missingKitFiles.length;

  const manifestPath = path.join(ROOT, 'docs/asset_manifest.json');
  const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null;

  const report = {
    generatedAt: new Date().toISOString(),
    summary: {
      glbCount: glbResults.length,
      totalGlbMB: Number(glbResults.reduce((a, g) => a + (g.mb ?? 0), 0).toFixed(2)),
      heroCars: glbResults.filter((g) => g.kind === 'player_hero_car').length,
      nonKtx2Glbs: glbResults.filter((g) => g.images > 0 && !g.hasKtx2).length,
      uncompressedMeshoptGlbs: glbResults.filter((g) => !g.hasMeshopt && g.triangles > 1000).length,
      carsUsingSharedVelaLod: carVisuals.sharedVelaLodCount,
      missingReferencedAssets: carVisuals.missingModels.length + kitAndTrees.missingKitFiles.length,
      errors: totalErrors,
      warnings: totalWarnings,
      licenseLedgersOk: licenseCheck.ok,
      manifestCandidates: manifest?.acquisition_candidates?.length ?? 0,
    },
    licenseCheck,
    kitAndTrees,
    carVisuals,
    glbs: glbResults,
    ...(includeCities ? { cities: auditCitiesSummary() } : {}),
  };

  if (jsonOut) {
    const target = path.resolve(ROOT, jsonOut);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(report, null, 2) + '\n');
  }

  // Human-readable CLI summary
  const s = report.summary;
  console.log('=== Open-Grid Asset Audit ===');
  console.log(`GLBs scanned:      ${s.glbCount} (${s.totalGlbMB} MB total, ${s.heroCars} hero cars)`);
  console.log(`Non-KTX2 GLBs:     ${s.nonKtx2Glbs}`);
  console.log(`No-Meshopt GLBs:   ${s.uncompressedMeshoptGlbs}`);
  console.log(`Shared Vela LOD:   ${s.carsUsingSharedVelaLod}/${carVisuals.total} car visual configs`);
  console.log(`Kit HDRIs:         ${kitAndTrees.hdriCount} (${JSON.stringify(kitAndTrees.hdriRoles)})`);
  console.log(`Kit PBR sets:      ${kitAndTrees.materialCount}`);
  console.log(`Non-KTX2 trees:    ${kitAndTrees.nonKtxTreeTextures.length}`);
  console.log(`License ledgers:   ${licenseCheck.ok ? 'OK' : 'FAILED'} (${licenseCheck.output.split('\n')[0]})`);
  console.log(`Manifest items:    ${s.manifestCandidates} staged candidates`);
  console.log(`Findings:          ${s.errors} error(s), ${s.warnings} warning(s)`);

  const flagged = glbResults.filter((g) => g.errors.length || g.warnings.length);
  if (flagged.length) {
    console.log('\n--- Flagged GLBs ---');
    for (const g of flagged) {
      const msgs = [...g.errors.map((e) => `ERR:${e}`), ...g.warnings.map((w) => `WARN:${w}`)];
      console.log(`  [${g.kind}] ${g.file} (${g.tris ?? g.triangles} tris, ${g.mb} MB): ${msgs.join('; ')}`);
    }
  }
  if (carVisuals.missingModels.length || kitAndTrees.missingKitFiles.length) {
    console.log('\n--- Missing Referenced Files ---');
    for (const m of carVisuals.missingModels) console.log(`  ERR: ${m.visual} ${m.field}=${m.value}`);
    for (const m of kitAndTrees.missingKitFiles) console.log(`  ERR: missing kit file ${m}`);
  }
  if (jsonOut) console.log(`\nJSON report written to ${rel(path.resolve(ROOT, jsonOut))}`);

  if (strict && totalErrors > 0) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
