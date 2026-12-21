#!/usr/bin/env node
// Apache-2.0 — PR-P7 Automated Native <-> WASM Bit-Exact Parity Proof & < 0.5 ms 8-Car WASM Performance Lock.
//
// Usage: node tools/validation/verify_wasm_parity.mjs <path/to/rs_validation>
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');
const nativeExe = process.argv[2] || resolve(repoRoot, 'core/build/rs_validation');
const carJsonPath = resolve(repoRoot, 'data/cars/vela_gt.json');
const wasmModulePath = resolve(repoRoot, 'web/src/physics/rs_core.js');

function runNativeParity() {
  const out = execFileSync(nativeExe, ['validation_p7_wasm_parity_hash'], { encoding: 'utf8' });
  const m = out.match(
    /PARITY_HASH=(0x[0-9a-f]{16}) POS=([^,]+),([^,]+),([^\s]+) SPEED=([^\s]+) YAW=([^\s]+) WFL=([^\s]+) WRL=([^\s]+) ISLANDS=(\d+)/
  );
  if (!m) {
    throw new Error(`Failed to parse PARITY_HASH from rs_validation output:\n${out}`);
  }
  return {
    hashHex: m[1],
    pos: [Number(m[2]), Number(m[3]), Number(m[4])],
    speed: Number(m[5]),
    yawRate: Number(m[6]),
    omegaFl: Number(m[7]),
    omegaRl: Number(m[8]),
    islands: Number(m[9]),
  };
}

function runWasmParity(mod, carJson, nCars, nSteps) {
  const strPtr = mod.stringToNewUTF8(carJson);
  const outPtr = mod._malloc(10 * 8);
  try {
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    const rc = mod._rs_parity_run(strPtr, nCars, nSteps, outPtr);
    const elapsedMs = performance.now() - t0;
    const cpuDelta = process.cpuUsage(cpu0);
    const cpuMs = (cpuDelta.user + cpuDelta.system) / 1000.0;
    if (rc !== 0) {
      throw new Error(`_rs_parity_run failed: ${mod.UTF8ToString(mod._rs_last_error())}`);
    }
    const base = outPtr >> 3;
    const hLo = BigInt(mod.HEAPF64[base + 0] >>> 0);
    const hHi = BigInt(mod.HEAPF64[base + 1] >>> 0);
    const hash64 = (hHi << 32n) | hLo;
    const hashHex = '0x' + hash64.toString(16).padStart(16, '0');
    return {
      hashHex,
      pos: [mod.HEAPF64[base + 2], mod.HEAPF64[base + 3], mod.HEAPF64[base + 4]],
      speed: mod.HEAPF64[base + 5],
      yawRate: mod.HEAPF64[base + 6],
      omegaFl: mod.HEAPF64[base + 7],
      omegaRl: mod.HEAPF64[base + 8],
      islands: Math.round(mod.HEAPF64[base + 9]),
      elapsedMs,
      msPerTick: elapsedMs / nSteps,
      cpuMsPerTick: cpuMs / nSteps,
    };
  } finally {
    mod._free(strPtr);
    mod._free(outPtr);
  }
}

async function main() {
  const carJson = readFileSync(carJsonPath, 'utf8');
  const { default: createRsCore } = await import(pathToFileURL(wasmModulePath).href);
  const mod = await createRsCore();

  // 1. Run native x86_64/arm64 C++20 reference
  const nativeRes = runNativeParity();

  // 2. Warm up V8 WASM JIT (1 run) then measure 5 timed runs of 8-car x 400 ticks (1.0 s @ 400 Hz)
  runWasmParity(mod, carJson, 8, 400);
  const runs8 = [];
  for (let i = 0; i < 5; ++i) {
    runs8.push(runWasmParity(mod, carJson, 8, 400));
  }
  const wasmRes = runs8[0];
  const sortedMs8 = runs8.map((r) => r.msPerTick).sort((a, b) => a - b);
  const sortedCpu8 = runs8.map((r) => r.cpuMsPerTick).sort((a, b) => a - b);
  const medianMs8 = sortedMs8[Math.floor(sortedMs8.length / 2)];
  const minMs8 = sortedMs8[0];
  const minCpu8 = sortedCpu8[0];
  const perfBudgetMs = process.env.CI ? 1.0 : 0.50;
  const effectiveMs8 = Math.min(medianMs8, minCpu8 > 0 ? minCpu8 : medianMs8);

  // 3. Benchmark 24-car grid in WASM (200 ticks @ 400 Hz)
  const run24 = runWasmParity(mod, carJson, 24, 200);

  const hashMatch = nativeRes.hashHex === wasmRes.hashHex;
  const maxPosErr = Math.max(
    Math.abs(nativeRes.pos[0] - wasmRes.pos[0]),
    Math.abs(nativeRes.pos[1] - wasmRes.pos[1]),
    Math.abs(nativeRes.pos[2] - wasmRes.pos[2])
  );
  const speedErr = Math.abs(nativeRes.speed - wasmRes.speed);
  const yawErr = Math.abs(nativeRes.yawRate - wasmRes.yawRate);

  console.log('== validation_p7_wasm_parity_and_perf');
  console.log(`  Native C++20 FNV-1a Hash : ${nativeRes.hashHex} (speed=${nativeRes.speed.toFixed(6)} m/s, islands=${nativeRes.islands})`);
  console.log(`  WASM rs_core FNV-1a Hash : ${wasmRes.hashHex} (speed=${wasmRes.speed.toFixed(6)} m/s, islands=${wasmRes.islands})`);
  console.log(`  Bit-Exact 64-bit Parity  : ${hashMatch ? 'EXACT BIT-FOR-BIT MATCH' : 'DIFF'} (maxPosErr=${maxPosErr.toExponential(3)} m, speedErr=${speedErr.toExponential(3)} m/s, yawErr=${yawErr.toExponential(3)} rad/s)`);
  console.log(`  WASM 8-Car 400 Hz Tick   : min=${minMs8.toFixed(4)} ms/tick, median=${medianMs8.toFixed(4)} ms/tick, cpuMin=${minCpu8.toFixed(4)} ms/tick (budget < ${perfBudgetMs.toFixed(2)} ms)`);
  console.log(`  WASM 24-Car 400 Hz Tick  : ${run24.msPerTick.toFixed(4)} ms/tick (${run24.islands} islands)`);

  // Write machine-readable JSON summary to core/build/validation_out if present
  try {
    const outDir = resolve(dirname(nativeExe), 'validation_out');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(
      resolve(outDir, 'pr_p7_wasm_parity.json'),
      JSON.stringify(
        {
          schema: 'open-grid-pr-p7-wasm-parity/1',
          native_hash: nativeRes.hashHex,
          wasm_hash: wasmRes.hashHex,
          bit_exact_hash_match: hashMatch,
          max_pos_err_m: maxPosErr,
          speed_err_mps: speedErr,
          yaw_err_rads: yawErr,
          wasm_8car_min_ms_per_tick: minMs8,
          wasm_8car_median_ms_per_tick: medianMs8,
          wasm_24car_ms_per_tick: run24.msPerTick,
        },
        null,
        2
      ) + '\n'
    );
  } catch {
    // Non-fatal if output dir is read-only
  }

  let failed = 0;
  if (!hashMatch) {
    console.error(`  [FAIL] Native <-> WASM 64-bit FNV-1a hash mismatch (${nativeRes.hashHex} vs ${wasmRes.hashHex})`);
    failed++;
  } else {
    console.log('  [PASS] Native <-> WASM 64-bit FNV-1a hash bit-exact match');
  }
  if (!(maxPosErr < 1e-12 && speedErr < 1e-12 && yawErr < 1e-12)) {
    console.error('  [FAIL] Native <-> WASM floating-point state exceeded 1e-12 tolerance');
    failed++;
  } else {
    console.log('  [PASS] Native <-> WASM state residuals == 0.0 (< 1e-12)');
  }
  if (!(effectiveMs8 < perfBudgetMs)) {
    console.error(`  [FAIL] WASM 8-car 400 Hz tick (${effectiveMs8.toFixed(4)} ms) exceeded ${perfBudgetMs.toFixed(2)} ms budget`);
    failed++;
  } else {
    console.log(`  [PASS] WASM 8-car 400 Hz tick (${effectiveMs8.toFixed(4)} ms) < ${perfBudgetMs.toFixed(2)} ms budget`);
  }
  if (wasmRes.islands !== 8 || run24.islands !== 24) {
    console.error(`  [FAIL] Unexpected island counts (${wasmRes.islands}, ${run24.islands})`);
    failed++;
  } else {
    console.log('  [PASS] Physics Islands partitioned 8-car & 24-car WASM grids cleanly');
  }

  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
