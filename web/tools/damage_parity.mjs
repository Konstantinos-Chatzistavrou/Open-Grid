// Parity check: the TypeScript crash-damage twin (web/src/coreDamageSim.ts, used for AI racers and Police Interceptors) against the
// C++ core (core/src/damage.cpp, used for the player's car) through the same WASM build the game ships.
//
// Both are fed the same random crash sequences (impact point, size, how many ticks it is spread over, several sources, gaps) on
// cars of all four chassis materials, with and without carbon panels / roll cage / race suspension, and compared field by field:
// panel crush, zone damage, per-wheel damage, engine, severity, totaled, energy, fuel leak, smoulder and fire.
// Why it exists: the TS class says "exact 1:1 mirror", and it was not (zone threshold, structural speed bands, wheel hits, the
// three-wheels-gone rule, and it treated every car as mild steel). Two copies of a rule drift; this fails the build when they do.
//
//   node tools/damage_parity.mjs [--scenarios 300] [--seed 1] [--impl ../src/coreDamageSim.ts]
//
// Needs Node 22.18+ (it imports the .ts file directly, which has no imports of its own). Does not need npm install.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import createRsCore from '../src/physics/rs_core.js';

const arg = (name, d) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : d; };
const N = Number(arg('scenarios', 400));
const SEED = Number(arg('seed', 1));
const implPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), arg('impl', '../src/coreDamageSim.ts'));
const { CoreDamageSim, damageSetupFromCar, inferChassisMaterial } = await import(pathToFileURL(implPath).href);

const M = await createRsCore({ wasmBinary: fs.readFileSync(new URL('../src/physics/rs_core.wasm', import.meta.url)) });
const CARS = ['hayate', 'vela_gt', 'harrier_gt', 'strix_gt7', 'kronos_taurus'];   // mild steel, HSS, aluminium, carbon, carbon: masses and wheelbases differ
const DT = 1 / 400;

function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

class WasmCar {
  constructor(name, flags, stiffness) {
    this.json = JSON.parse(fs.readFileSync(new URL(`../../data/cars/${name}.json`, import.meta.url), 'utf8'));
    if (stiffness) this.json.chassis.torsional_stiffness_nm_per_deg = stiffness;   // sit exactly on a material threshold
    const p = M.stringToNewUTF8(JSON.stringify(this.json)); this.id = M._rs_create(p); M._free(p);
    if (this.id < 0) throw new Error(`${name}: ${M.UTF8ToString(M._rs_last_error())}`);
    this.ptr = M._rs_buffer(this.id);
    M._rs_info(this.id);
    this.mass = this.b[0]; this.cg = this.b[4];
    // the web page re-applies the spec with the player's mods (main.ts syncStructuralSpec); do the same here
    if (flags) M._rs_set_structural_spec(this.id, inferChassisMaterial(this.json.chassis.torsional_stiffness_nm_per_deg), flags.carbonPanels ? 1 : 0, flags.rollCage ? 1 : 0, flags.raceSusp ? 1 : 0);
  }
  get b() { return new Float64Array(M.HEAPF64.buffer, this.ptr, 496); }
  /** The car sits at the origin facing +Z (three axes: X left, Y up, Z forward). */
  state() { this.b.set([0, this.cg, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0], 0); }
  /** One physics tick: state, rays (no ground: no wheel contacts), optional contact, step. Same order as web/src/physics/world.ts. */
  tick(contact) {
    this.state();
    M._rs_rays(this.id);
    const b = this.b;
    for (let i = 0; i < 4; i++) b[48 + 8 * i] = 0;
    b.set([0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0], 80);
    if (contact) M._rs_contact(this.id, contact.x, contact.y, contact.z, contact.impulse, contact.source);
    M._rs_step(this.id, DT);
  }
  report() {
    M._rs_damage(this.id);
    const b = this.b, a = (o) => [b[o], b[o + 1], b[o + 2], b[o + 3]];
    return { crush: a(200), zone: a(204), wheel: a(208), engine: b[212], totaled: b[219] > 0.5, totalKj: b[220], smoulder: b[221], fire: b[222], severity: b[225], fuelLeak: b[466] };
  }
}

const rand = mulberry32(SEED);
const uni = (lo, hi) => lo + (hi - lo) * rand();
const pick = (xs) => xs[Math.floor(rand() * xs.length)];

const fields = ['crush', 'zone', 'wheel'];
const worst = {};          // field -> { diff, scenario }
const cover = { engine: 0, wheelHit: 0, wheelOff: 0, totaled: 0, fuelLeak: 0, smoulder: 0, fire: 0 };   // paths the random crashes reached
let failed = 0, thermalChecked = 0;
const TOL = 1e-6;
const note = (key, d, i) => { if (!(key in worst) || d > worst[key].diff) worst[key] = { diff: d, scenario: i }; };

/** Run one crash plan through both models and compare them. Returns the first mismatch, or null. */
function runCase(label, carName, mods, stiffness, plan) {
  const car = new WasmCar(carName, mods, stiffness);
  const setup = damageSetupFromCar(car.json);
  if (mods) Object.assign(setup.options.spec, { carbonBodyPanels: mods.carbonPanels, rollCage: mods.rollCage, raceSuspension: mods.raceSusp });
  const ts = new CoreDamageSim(setup.massKg, setup.options);
  for (const ev of plan) {
    const impulseTick = ((ev.dv ?? 0) * car.mass + (ev.extraImpulse ?? 0)) / ev.ticks;
    for (let k = 0; k < ev.ticks; k++) {
      car.tick({ x: ev.x, y: ev.y, z: ev.z, impulse: impulseTick, source: ev.source });
      ts.addImpact(impulseTick / car.mass, ev.x, ev.y, ev.z, DT, ev.source);
      ts.step(DT);
    }
    for (let k = 0; k < ev.gapTicks; k++) { car.tick(null); ts.step(DT); }
  }
  const c = car.report();
  if (c.engine > 0) cover.engine++;
  if (c.wheel.some((v) => v > 0)) cover.wheelHit++;
  if (c.wheel.some((v) => v >= 0.95)) cover.wheelOff++;
  if (c.totaled) cover.totaled++;
  if (c.fuelLeak > 0) cover.fuelLeak++;
  let bad = null, sawFire = false;
  for (const f of fields) for (let i = 0; i < 4; i++) { const d = Math.abs(c[f][i] - ts[f][i]); note(f, d, label); if (d > TOL && !bad) bad = `${f}[${i}] core ${c[f][i]} vs ts ${ts[f][i]}`; }
  for (const [key, a, b] of [['engine', c.engine, ts.engine], ['severity', c.severity, ts.severity], ['totalKj', c.totalKj, ts.totalEnergyKj], ['fuelLeak', c.fuelLeak, ts.fuelLeak]]) {
    const d = Math.abs(a - b) / Math.max(1, Math.abs(a)); note(key, d, label); if (d > TOL && !bad) bad = `${key} core ${a} vs ts ${b}`;
  }
  if (c.totaled !== ts.totaled) { note('totaled', 1, label); bad ??= `totaled core ${c.totaled} vs ts ${ts.totaled}`; }
  // smoulder, then fire (it grows faster with a leaking tank). Compared every 2 s, not just at the end: fire saturates at 1.0 and
  // would hide any difference in how fast it got there.
  if (c.severity >= 0.5) {
    thermalChecked++;
    let sawSmoulder = false;
    for (let sec = 2; sec <= 80; sec += 2) {
      for (let k = 0; k < 2 * 400; k++) { car.tick(null); ts.step(DT); }
      const t = car.report();
      sawSmoulder ||= t.smoulder > 0; sawFire ||= t.fire > 0;
      for (const [key, a, b] of [['smoulder', t.smoulder, ts.smoulder], ['fire', t.fire, ts.fire]]) {
        const d = Math.abs(a - b); note(key, d, label); if (d > 1e-6 && !bad) bad = `${key} at +${sec}s core ${a} vs ts ${b}`;
      }
    }
    if (sawSmoulder) cover.smoulder++;
    if (sawFire) cover.fire++;
  }
  return { bad: bad ? `${label} (${carName}, ${car.mass.toFixed(0)} kg): ${bad}` : null, report: c, sawFire };
}

// ---- Directed cases: rules random crashes almost never reach on their own.
const hub = (name, w) => {   // a wheel hub of a shipped car, [left, forward]
  const j = JSON.parse(fs.readFileSync(new URL(`../../data/cars/${name}.json`, import.meta.url), 'utf8'));
  return damageSetupFromCar(j).options.wheels[w];
};
const atHub = (name, w, dv, source) => { const [x, z] = hub(name, w); return { x, y: 0.3, z, dv, extraImpulse: 600, ticks: 1, source, gapTicks: 200 }; };
const sideHits = (dv) => [{ x: 0.95, y: 0.5, z: 0.1, dv, ticks: 4, source: 1, gapTicks: 200 }, { x: 0.95, y: 0.5, z: -0.2, dv, ticks: 4, source: 2, gapTicks: 200 }];
const wheelsOff = (c) => c.wheel.filter((v) => v >= 0.95).length;
// [label, car, mods, stiffness override, plan, what the core must show, so the case keeps testing the rule it is named after]
const DIRECTED = [
  // three wheels knocked off by hub hits while engine, cabin and shell stay under their own limits: only "three wheels gone" totals it
  ['three wheels gone', 'hayate', null, 0, [atHub('hayate', 0, 22.5, 1), atHub('hayate', 1, 22.5, 2), atHub('hayate', 2, 22.5, 3)],
    (c) => c.totaled && wheelsOff(c) === 3 && c.engine < 0.9 && c.severity < 1],
  ['two wheels gone', 'hayate', null, 0, [atHub('hayate', 0, 22.5, 1), atHub('hayate', 2, 22.5, 3)], (c) => !c.totaled && wheelsOff(c) === 2],
  // two side impacts into the cabin of a high-strength-steel car: totaled by the cabin rule, unless it has a roll cage
  ['cabin, no cage', 'vela_gt', null, 0, sideHits(27), (c) => c.totaled && c.engine < 0.9 && c.severity < 1],
  ['cabin, roll cage', 'vela_gt', { carbonPanels: false, rollCage: true, raceSusp: false }, 0, sideHits(27), (c) => !c.totaled],
  // one crash spread over several ticks from the same source, against the same size in separate events
  ['one event, 8 ticks', 'strix_gt7', null, 0, [{ x: 0, y: 0.4, z: 2.3, dv: 30, ticks: 8, source: 1, gapTicks: 10 }], (c) => c.engine > 0],
  ['separate events', 'strix_gt7', null, 0, [{ x: 0, y: 0.4, z: 2.3, dv: 15, ticks: 4, source: 1, gapTicks: 100 }, { x: 0, y: 0.4, z: 2.3, dv: 15, ticks: 4, source: 1, gapTicks: 100 }], (c) => c.totalKj > 0],
  // a rear hit punctures the tank, then a head-on wrecks the engine: it steams, then burns, faster for the leak
  ['tank leak, then fire', 'hayate', null, 0, [{ x: 0, y: 0.4, z: -2.3, dv: 12, ticks: 3, source: 1, gapTicks: 200 }, { x: 0.1, y: 0.4, z: 2.3, dv: 37, ticks: 3, source: 2, gapTicks: 40 }],
    (c, fire) => c.fuelLeak > 0.3 && fire],
];
let directedFailed = 0;
for (const [label, carName, mods, stiffness, plan, expect] of DIRECTED) {
  const { bad, report, sawFire } = runCase(label, carName, mods, stiffness, plan);
  if (bad) { directedFailed++; console.log(`  ${bad}`); }
  else if (!expect(report, sawFire)) { directedFailed++; console.log(`  ${label}: no longer reaches the rule it tests (core: totaled ${report.totaled}, engine ${report.engine.toFixed(3)}, severity ${report.severity.toFixed(3)}, wheels off ${wheelsOff(report)}, fuel leak ${report.fuelLeak.toFixed(2)}, fire seen ${sawFire}): re-tune it`); }
}
console.log(`directed cases: ${DIRECTED.length - directedFailed}/${DIRECTED.length} identical`);

// ---- Random crashes
for (let s = 0; s < N; s++) {
  const mods = rand() < 0.5 ? { carbonPanels: rand() < 0.5, rollCage: rand() < 0.5, raceSusp: rand() < 0.5 } : null;
  // a quarter of the cars sit exactly either side of a material threshold, which the shipped cars never do
  const stiffness = rand() < 0.25 ? pick([25999, 26000, 31999, 32000, 41999, 42000]) : 0;
  const carName = pick(CARS);
  const events = Math.floor(uni(1, 5));
  const plan = [];
  const wreck = rand() < 0.3;   // a head-on or rear-end crash big enough to total the car, so the fire path is reached often
  for (let e = 0; e < events; e++) {
    // a point on the car's outline: along the sides, the nose, the tail, or a corner
    let lz = pick([uni(-2.3, 2.3), 2.3 * pick([-1, 1]) * uni(0.9, 1)]);
    const edge = pick([-1, 1]) * 0.95;
    let lx = Math.abs(lz) > 2.0 ? uni(-0.95, 0.95) : edge * uni(0.9, 1.0);
    if (wreck && e === 0) { lz = 2.3 * pick([-1, 1]); lx = uni(-0.9, 0.9); }
    plan.push({
      x: lx, y: uni(0.1, 0.7), z: lz, source: Math.floor(uni(1, 4)),
      dv: wreck && e === 0 ? uni(26, 38) : rand() < 0.4 ? Math.exp(uni(Math.log(0.5), Math.log(10))) : uni(8, 38),   // m/s: scrapes and bumps, and crashes up to ~135 km/h
      ticks: Math.floor(uni(1, 9)), gapTicks: Math.floor(uni(0, 1) < 0.3 ? uni(5, 40) : uni(80, 400)),   // some events land inside the 0.15 s window
    });
  }
  const { bad } = runCase(`scenario ${s}`, carName, mods, stiffness, plan);
  if (bad) { failed++; if (failed <= 8) console.log(`  ${bad}`); }
}

console.log(`damage parity: ${N - failed}/${N} scenarios identical (tolerance ${TOL}); thermal compared in ${thermalChecked}`);
console.log('worst difference per field:', Object.fromEntries(Object.entries(worst).map(([k, v]) => [k, v.diff.toExponential(2)])));
// A pass that never reached the heavy paths proves nothing: require each to have been exercised in a good share of the runs.
const thin = Object.entries(cover).filter(([, n]) => n < Math.max(3, N * 0.04));
console.log('paths reached (scenarios):', cover);
if (thin.length) { console.log('COVERAGE TOO THIN for:', thin.map(([k]) => k).join(', '), '(raise --scenarios or check the generator)'); failed ||= 1; }
process.exit(failed || directedFailed ? 1 : 0);
