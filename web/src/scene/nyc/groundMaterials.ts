// Procedural TSL materials for the New York ground tiles (tools/nyc/ground.py -> {ix}_{iy}.ground.glb, docs/nyc_ground.md).
// No textures: everything is derived from the UV (metres, u east / v north) and the vertex colour (rgb tint, a = baked edge darkening: 0.6..1, low at the
// kerb). One shared singleton per glb material NAME; the tile loader just does `mesh.material = mats[mesh.material.name]`.
//
// Night, after rain: asphalt is wet-ish (roughness 0.3..0.5, puddles 0.03, more in the gutter) so the game's screen-space reflections
// (fx/depthFx.ts treats every up-facing surface as wet) have something to reflect. The costs are kept low: <= 3 noise lookups on the road, the fine
// detail (grain, cracks, bump) fades out beyond ~90 m.
//
// Special UVs: `crosswalk` uses LOCAL metres (u across the road, v along it, 0..3.2) so the zebra bars are drawn by the shader at any road angle.
import { cityNight } from './cityNight';
import * as THREE from 'three/webgpu';
import { dot,
  uv, vec2, vec3, float, mix, smoothstep, step, fract, floor, abs, max, min, clamp, hash, vertexColor, positionView, positionWorld, time,
  bumpMap, normalMap, texture, length, normalWorld, uniform, mod, sin,
} from 'three/tsl';
import { noise01, worleyEdge } from '../../fx/noiseTex';
import { getActiveKitMaterials, useAmbientCgRoads, type KitMaterialSet } from '../../fx/kitMaterials';
import { getGoldenTextures } from '../goldenLine/textures';
import { SunlitGroundMaterial } from '../goldenLine/materials';
import { getGoldenAtmosphere } from '../goldenLine/atmosphere';
import { createGoldenWaterMaterial } from '../goldenLine/water';

export const GROUND_MATERIAL_NAMES = ['road', 'sidewalk', 'curb', 'marking', 'crosswalk', 'plaza', 'grass', 'water', 'rail', 'terrain', 'shoulder', 'guardrail'] as const;
export type GroundMaterialName = typeof GROUND_MATERIAL_NAMES[number];

// Manhattan's street grid is rotated 29 degrees from true north: slabs and pavers are laid out along it, so they line up with the kerbs.
// Other cities set their own street-grid angle before the materials are made (setGroundGrid; cities.ts `gridDeg`).
let CS = Math.cos((29 * Math.PI) / 180);
let SN = Math.sin((29 * Math.PI) / 180);
/** The street grid's angle from east (degrees) for slabs and pavers; call before createGroundMaterials. */
export function setGroundGrid(deg: number) { CS = Math.cos((deg * Math.PI) / 180); SN = Math.sin((deg * Math.PI) / 180); }

/**
 * Each city's sidewalk (setGroundCity, before the streamer builds its materials: only that city's pattern is compiled).
 * slab: concrete / stone flags (a x b m, `bond`: rows offset by half); tile: Barcelona's 20 cm "panot de flor" (four
 * raised discs per tile); brick: Amsterdam's klinkers (running bond); calcada: Lisbon's limestone cubes with black waves;
 * asphalt: Paris' asphalt pavements; paver: interlocking concrete blocks, several tones (Tokyo, Seoul, Singapore).
 */
type Sidewalk = { kind: 'slab' | 'tile' | 'brick' | 'calcada' | 'asphalt' | 'paver'; a: number; b: number; col: [number, number, number]; bond?: boolean; grates?: boolean };
const SIDEWALKS: Record<string, Sidewalk> = {
  nyc: { kind: 'slab', a: 1.52, b: 1.52, col: [0.165, 0.162, 0.158], grates: true },
  london: { kind: 'slab', a: 0.9, b: 0.6, col: [0.2, 0.19, 0.17], bond: true },
  paris: { kind: 'asphalt', a: 1, b: 1, col: [0.075, 0.074, 0.078] },
  barcelona: { kind: 'tile', a: 0.2, b: 0.2, col: [0.15, 0.15, 0.155] },
  madrid: { kind: 'slab', a: 0.4, b: 0.4, col: [0.19, 0.185, 0.18] },
  lisbon: { kind: 'calcada', a: 0.065, b: 0.065, col: [0.42, 0.41, 0.38] },
  amsterdam: { kind: 'brick', a: 0.21, b: 0.105, col: [0.16, 0.07, 0.045], bond: true },
  berlin: { kind: 'slab', a: 1.2, b: 0.6, col: [0.17, 0.17, 0.175], bond: true },
  tokyo: { kind: 'paver', a: 0.3, b: 0.3, col: [0.19, 0.18, 0.17] },
  seoul: { kind: 'paver', a: 0.3, b: 0.15, col: [0.17, 0.15, 0.14], bond: true },
  singapore: { kind: 'paver', a: 0.2, b: 0.1, col: [0.15, 0.095, 0.075], bond: true },
  melbourne: { kind: 'slab', a: 0.6, b: 0.3, col: [0.06, 0.065, 0.075], bond: true },
  crete: { kind: 'slab', a: 0.55, b: 0.4, col: [0.34, 0.31, 0.26], bond: true },
};
/** Stone of the city's squares (linear): the scanned setts keep their relief, the colour is the city's. New York keeps the scan as it is. */
const PLAZAS: Record<string, [number, number, number]> = {
  paris: [0.21, 0.205, 0.2], london: [0.27, 0.24, 0.195], berlin: [0.2, 0.2, 0.2], madrid: [0.29, 0.28, 0.265], barcelona: [0.26, 0.24, 0.215],
  lisbon: [0.42, 0.41, 0.38], amsterdam: [0.17, 0.085, 0.06], tokyo: [0.25, 0.245, 0.235], seoul: [0.27, 0.265, 0.255], singapore: [0.27, 0.22, 0.185],
  melbourne: [0.15, 0.15, 0.16], toronto: [0.29, 0.285, 0.28], chicago: [0.28, 0.275, 0.26], losangeles: [0.32, 0.3, 0.27], sanfrancisco: [0.27, 0.22, 0.19],
  miami: [0.36, 0.34, 0.31], crete: [0.36, 0.33, 0.28],
};
let plazaCol: [number, number, number] | null = null;
let SW: Sidewalk = { kind: 'slab', a: 1.52, b: 1.52, col: [0.165, 0.162, 0.158] };
let isRuralGround = false;
/** New York: steel-faced kerbs and its patched avenues; everywhere else stone kerbs and fewer repairs */
let isNycGround = true;
export function setGroundCity(id: string) {
  SW = SIDEWALKS[id] ?? { kind: 'slab', a: 1.5, b: 1.5, col: [0.165, 0.162, 0.158] };
  isRuralGround = id === 'crete';
  isNycGround = id === 'nyc' || id === 'old';
  plazaCol = PLAZAS[id] ?? null;
}

/** Dynamic rain wetness uniform (0.15 dry night sheen .. 1.0 full rainstorm puddles): zero-cost uniform update. */
const roadWetnessU = uniform(0.45);
export function setGroundWetness(w: number) { roadWetnessU.value = Math.max(0.1, Math.min(1.0, w)); }

// ---- shared node snippets (built once per createGroundMaterials call; each material owns its own nodes where they are mutated)
const P = uv();                                                         // metres, world aligned
const R = vec2(P.x.mul(CS).sub(P.y.mul(SN)), P.x.mul(SN).add(P.y.mul(CS)));   // metres along (street, avenue)
const dist = length(positionView);
const near = float(1).sub(smoothstep(35, 95, dist));                    // 1 close .. 0 far: fades high frequency detail (cost + shimmer)
const vc = vertexColor();
const ao = vc.a;                                                        // 0.6 at the kerb .. 1
const n01 = (p: any) => noise01(p);   // precomputed gradient noise (fx/noiseTex.ts): one texture read, not ~40 ops
const cellHash = (c: any) => hash(c.x.mul(127.1).add(c.y.mul(311.7)).add(17.0));

function std(rough: number) {
  const m = new THREE.MeshStandardNodeMaterial();
  m.metalness = 0;
  m.roughness = rough;
  return m;
}

/** Metric tiling UV for a scanned kit material (metres -> texture repeat). */
const kitUV = (coord: any, s: KitMaterialSet, scale = 1) =>
  vec2(coord.x.div(s.tileM[0] * scale), coord.y.div(s.tileM[1] * scale));

function road() {
  const kit = getActiveKitMaterials();
  const preferAcg = useAmbientCgRoads();
  const dryKit = (preferAcg ? kit.asphalt_granular : null) ?? kit.dry_asphalt;
  const wornKit = (preferAcg ? kit.asphalt_cracked : null) ?? kit.worn_asphalt;
  const m = std(0.32);
  const wearLo = n01(P.mul(0.035));                  // ~30 m blotches
  const wearMid = n01(P.mul(0.19).add(vec2(5.3, 1.7)));   // ~5 m
  const grain = n01(P.mul(11.0));                    // fine asphalt aggregate
  // tire-track lane polish along the 3.4 m Manhattan lanes (smoother wheel tracks catch long street-lamp & neon streaks)
  const lanePos = fract(R.x.div(3.4)).sub(0.5).abs();
  const tireTrack = smoothstep(0.36, 0.16, abs(lanePos.sub(0.24))).mul(smoothstep(0.75, 0.96, ao));
  // repair patches: a few rectangles per 9 x 5 m cell, darker and smoother (fresh asphalt)
  const cs = vec2(9.0, 5.0);
  const cell = floor(R.div(cs));
  const loc = fract(R.div(cs));
  const h1 = cellHash(cell), h2 = cellHash(cell.add(vec2(3.0, 7.0))), h3 = cellHash(cell.add(vec2(11.0, 2.0)));
  const x0 = float(0.1), y0 = float(0.15).add(h3.mul(0.2));
  const inX = step(x0, loc.x).mul(step(loc.x, x0.add(h2.mul(0.5).add(0.12))));
  const inY = step(y0, loc.y).mul(step(loc.y, y0.add(h2.mul(0.25).add(0.12))));
  const patch = step(h1, isNycGround ? 0.14 : 0.05).mul(inX).mul(inY);
  // NYC cast-iron manhole covers (r = 0.42 m with tar collar & waffle pattern); omitted on rural mountain roads
  const mcs = vec2(12.0, 19.0);
  const mCell = floor(R.div(mcs));
  const mHas = isRuralGround ? float(0) : step(cellHash(mCell.add(vec2(19.0, 3.0))), 0.58).mul(step(0.84, ao));
  const mCtr = vec2(0.32, 0.32).add(vec2(cellHash(mCell), cellHash(mCell.add(vec2(7.0, 13.0)))).mul(0.36));
  const mDist = length(fract(R.div(mcs)).sub(mCtr).mul(mcs));
  const manhole = float(1).sub(smoothstep(0.39, 0.43, mDist)).mul(mHas);
  const mCollar = smoothstep(0.37, 0.42, mDist).mul(float(1).sub(smoothstep(0.42, 0.54, mDist))).mul(mHas);
  const waffle = step(0.42, fract(R.x.mul(18.0))).mul(step(0.42, fract(R.y.mul(18.0)))).mul(near);
  // puddles: large-scale noise peaks plus the gutter (low baked alpha at the kerb) collecting water, scaled dynamically by worldClock wetness
  const gutter = float(1).sub(smoothstep(0.76, 0.98, ao));
  const ironCol = vec3(0.065, 0.058, 0.054).mul(float(0.82).add(waffle.mul(0.35)));

  if (dryKit && wornKit) {
    // Kit v1 scanned 2K asphalt PBR (dry_asphalt + worn_asphalt blended by macro wear; wetness from shader only).
    const uvDry = kitUV(P, dryKit, 1.35);
    const uvWorn = kitUV(P, wornKit, 1.35);
    const wornMix = smoothstep(0.34, 0.74, wearLo).mul(float(1).sub(patch.mul(0.85))).mul(isNycGround ? 1 : 0.3);   // well kept streets outside New York
    const dryDiff = texture(dryKit.diff, uvDry).rgb;
    const wornDiff = texture(wornKit.diff, uvWorn).rgb;
    const dryArm = texture(dryKit.arm, uvDry);
    const wornArm = texture(wornKit.arm, uvWorn);
    const dryDisp = texture(dryKit.disp, uvDry).r;
    const wornDisp = texture(wornKit.disp, uvWorn).r;
    const dryNor = texture(dryKit.nor, uvDry).rgb;
    const wornNor = texture(wornKit.nor, uvWorn).rgb;

    const scanAlb = mix(dryDiff, wornDiff, wornMix);
    const scanAo = mix(dryArm.r, wornArm.r, wornMix);
    const scanRough = mix(dryArm.g, wornArm.g, wornMix);
    const scanDisp = mix(dryDisp, wornDisp, wornMix);
    const scanNor = mix(dryNor, wornNor, wornMix);

    // Puddles pool in low displacement cavities + macro basins + kerb gutters; wetness comes purely from shader.
    const cavity = float(1).sub(smoothstep(0.30, 0.62, scanDisp));
    const pudMacro = max(
      smoothstep(0.56, 0.74, n01(P.mul(0.068).add(vec2(3.1, 9.4))).add(cavity.mul(0.16))),
      gutter.mul(smoothstep(0.42, 0.70, wearMid.add(cavity.mul(0.18)))),
    ).mul(float(1).sub(manhole));
    // Strictly localized wetness: dry roads (roadWetnessU <= 0.32) stay authentic matte tarmac with zero plastic sheen
    const wetFilm = smoothstep(0.32, 0.88, roadWetnessU);
    const pud = clamp(pudMacro.mul(mix(0.0, 1.38, wetFilm)), 0.0, 1.0);

    // Scanned dry asphalt darkened by porosity when wet, plus tire-track polish, repair patches and kerb AO.
    let albedo: any = scanAlb.mul(0.84).mul(mix(0.86, 1.14, wearMid)).mul(mix(0.68, 1.0, scanAo));
    albedo = albedo.mul(mix(1.0, isNycGround ? 0.66 : 0.86, patch)).mul(mix(1.0, 0.86, tireTrack)).mul(mix(1.0, 0.45, mCollar));
    albedo = albedo.mul(mix(1.0, 0.50, wetFilm));
    albedo = mix(albedo, ironCol, manhole).mul(mix(1.0, 0.48, pud)).mul(mix(0.52, 1.0, ao));
    // by day dry worn asphalt is a neutral mid grey (albedo ~0.1); the night grade was tuned on the darker scan
    const grey = vec3(dot(albedo, vec3(0.3, 0.55, 0.15))).mul(vec3(1.0, 1.0, 1.02));
    m.colorNode = mix(mix(albedo, grey, 0.75).mul(1.9), albedo, cityNight);

    let rough: any = scanRough.mul(mix(1.04, 0.44, wetFilm)).sub(tireTrack.mul(0.08)).add(patch.mul(0.04));
    rough = mix(rough, float(0.36).sub(waffle.mul(0.12)), manhole);
    rough = mix(rough, float(0.022), pud);
    m.roughnessNode = clamp(rough, 0.02, 1.0);
    m.metalnessNode = manhole.mul(0.65);

    // Dual-scale detail normal mapping (<26 m high-frequency aggregate micro-relief + animated rain puddle ripples)
    const detailFade = float(1).sub(smoothstep(8.0, 26.0, dist));
    const detailNor = texture(dryKit.nor, uvDry.mul(4.2)).rgb;
    const ripple = n01(P.mul(7.2).add(vec2(time.mul(0.48), time.mul(-0.38)))).sub(0.5).mul(pud).mul(wetFilm).mul(0.18);
    const ripVec = vec3(float(0.5).add(ripple), float(0.5).sub(ripple), float(1.0));
    const blendedNor = mix(mix(scanNor, detailNor, detailFade.mul(0.36)), ripVec, pud.mul(0.86));
    const nScale = near.mul(1.0).mul(float(1).sub(pud.mul(0.75))).mul(float(1).sub(manhole.mul(0.75)));
    m.normalNode = normalMap(blendedNor, vec2(nScale, nScale));
    return m;
  }

  // Procedural fallback (?kitmat=0 or potato)
  const w = worleyEdge(R.mul(0.55).add(vec2(11.0, 7.0)));
  const crack = float(1).sub(smoothstep(0.0, 0.028, w)).mul(smoothstep(0.58, 0.78, wearLo)).mul(near);
  const pudBase = max(smoothstep(0.58, 0.74, n01(P.mul(0.068).add(vec2(3.1, 9.4)))), gutter.mul(smoothstep(0.45, 0.72, wearMid))).mul(float(1).sub(manhole));
  const pudScale = isRuralGround ? smoothstep(0.3, 0.85, roadWetnessU).mul(1.35) : mix(0.42, 1.35, roadWetnessU);
  const pud = clamp(pudBase.mul(pudScale), 0.0, 1.0);
  let albedo: any = vec3(0.028, 0.030, 0.036).mul(mix(0.72, 1.38, wearLo)).mul(mix(0.88, 1.12, wearMid)).mul(float(0.88).add(grain.mul(0.24)));
  albedo = albedo.mul(mix(1.0, 0.65, patch)).mul(mix(1.0, 0.52, crack)).mul(mix(1.0, 0.86, tireTrack)).mul(mix(1.0, 0.45, mCollar));
  albedo = mix(albedo, ironCol, manhole).mul(mix(1.0, 0.48, pud)).mul(mix(0.52, 1.0, ao));
  m.colorNode = albedo;
  let rough: any = float(isRuralGround ? 0.48 : 0.29).add(grain.mul(0.15).mul(near)).add(float(1).sub(wearLo).mul(0.06)).sub(tireTrack.mul(0.07)).add(patch.mul(0.05)).add(crack.mul(0.38));
  rough = rough.mul(isRuralGround ? mix(1.35, 0.52, roadWetnessU) : mix(1.18, 0.76, roadWetnessU));
  rough = mix(rough, float(0.36).sub(waffle.mul(0.12)), manhole);
  rough = mix(rough, float(0.022), pud);
  m.roughnessNode = clamp(rough, 0.02, 1.0);
  m.metalnessNode = manhole.mul(0.65);
  // Subtle rain micro-ripples on deep puddles, scaled by live rain intensity
  const ripple = n01(P.mul(6.5).add(vec2(time.mul(0.45), time.mul(-0.35)))).mul(pud).mul(mix(0.06, 0.26, roadWetnessU));
  const height = grain.mul(0.5).sub(crack.mul(1.5)).add(patch.mul(0.25)).add(manhole.mul(waffle.mul(0.6).add(0.3))).mul(float(1).sub(pud.mul(0.88))).add(ripple);
  m.normalNode = bumpMap(height, near.mul(0.42));
  return m;
}

function sidewalk() {
  const kit = getActiveKitMaterials();
  const m = std(0.65);
  const sw = SW, small = sw.a < 0.35;
  // the city's units: a x b m, rows offset by half a unit in a running bond
  const q0 = vec2(R.x.div(sw.a), R.y.div(sw.b));
  const q = sw.bond ? vec2(q0.x.add(mod(floor(q0.y), 2.0).mul(0.5)), q0.y) : q0;
  const f = fract(q), id = floor(q);
  const dj = min(min(f.x, float(1).sub(f.x)).mul(sw.a), min(f.y, float(1).sub(f.y)).mul(sw.b));   // metres to the nearest joint
  const jw = small ? 0.004 : 0.004, jw1 = small ? 0.009 : 0.022;
  const nearSmall = small ? float(1).sub(smoothstep(8, 30, dist)) : near;   // tiny units: joints fade sooner (no moire)
  const joint = sw.kind === 'asphalt' ? float(0) : float(1).sub(smoothstep(jw, jw1, dj)).mul(nearSmall);
  const jointV = joint.mul(mix(0.35, 1.0, near));
  const tone = sw.kind === 'paver' ? mix(float(0.78), float(1.12), cellHash(id.add(vec2(9.0, 4.0)))) : float(1);
  const paved = sw.kind === 'asphalt' ? float(0) : float(1);   // asphalt has no slabs of its own tone
  const tint = sw.kind === 'asphalt' ? float(1) : cellHash(id).mul(sw.kind === 'brick' ? 0.4 : 0.24).add(sw.kind === 'brick' ? 0.8 : 0.88).mul(tone);
  const wearLo = n01(P.mul(0.05).add(vec2(2.0, 8.0)));
  const wearMid = n01(P.mul(0.31));
  const speck = n01(P.mul(17.0));
  // damp patches: New York's night sheen always; by day and elsewhere only when it has rained
  const sheen = mix(0.45, 1.35, roadWetnessU), rained = smoothstep(0.3, 0.8, roadWetnessU).mul(1.35);
  const damp = step(0.76, cellHash(id.add(vec2(5.0, 1.0)))).mul(0.8).mul(paved).add(smoothstep(0.62, 0.8, wearMid).mul(0.5)).mul(isNycGround ? mix(rained, sheen, cityNight) : mix(rained, max(rained, sheen.mul(0.6)), cityNight));
  // 1:1 NYC Midtown subway sidewalk ventilation grates (1.52 m x 1.52 m iron bar grates embedded near curbs where ao < 0.90)
  const grateCell = sw.grates ? step(0.88, cellHash(id.add(vec2(23.0, 41.0)))).mul(step(ao, 0.90)) : float(0);
  const grateInset = step(0.08, f.x).mul(step(f.x, 0.92)).mul(step(0.06, f.y)).mul(step(f.y, 0.94));
  const grateBars = step(0.45, fract(R.x.mul(22.0))).max(step(0.84, fract(R.y.mul(5.5))));
  const isGrate = grateCell.mul(grateInset).mul(near);
  let base: any = vec3(...sw.col);
  if (sw.kind === 'calcada') {   // Lisbon: white limestone cubes, black basalt in sweeping waves (the Rossio pattern)
    const wave = sin(R.y.mul(0.9).add(sin(R.x.mul(0.42)).mul(2.2)));
    base = mix(base, vec3(0.03, 0.03, 0.035), smoothstep(0.55, 0.62, wave));
  } else if (sw.kind === 'tile') {   // Barcelona: four raised discs on each 20 cm panot
    const fl = length(fract(q.mul(2.0)).sub(0.5));
    base = base.mul(mix(float(1), mix(float(0.82), float(1.08), smoothstep(0.22, 0.3, fl)), nearSmall));
  }
  const grateCol = mix(vec3(0.008, 0.009, 0.011), vec3(0.095, 0.092, 0.088), grateBars);
  const swKit = sw.kind === 'asphalt' ? kit.dry_asphalt
    : (sw.kind === 'paver' || sw.kind === 'brick' || sw.kind === 'tile') ? (kit.paving_stones ?? kit.concrete_kerb)
    : kit.concrete_kerb;
  if (swKit) {
    const uvS = kitUV(R, swKit, sw.kind === 'slab' ? 1.2 : 1.0);
    const kDiff = texture(swKit.diff, uvS).rgb;
    const kArm = texture(swKit.arm, uvS);
    const kNor = texture(swKit.nor, uvS).rgb;
    const wetFilm = smoothstep(0.14, 0.85, roadWetnessU);
    const dampClamped = clamp(damp, 0, 1);
    // Blend scanned surface micro-variation with the city's characteristic pavement colour and joints.
    // New York keeps the blend its night look was tuned on; elsewhere the colour is the city's and the scan (over its mean colour) only its grain
    const mean = sw.kind === 'asphalt' ? vec3(0.061, 0.061, 0.061) : swKit === kit.concrete_kerb ? vec3(0.147, 0.125, 0.104) : vec3(0.166, 0.12, 0.08);
    const own = base.mul(mix(vec3(1), kDiff.div(mean), 0.7)).mul(mix(1.25, 1, cityNight));
    let albedo: any = (isNycGround ? mix(own, mix(kDiff.mul(0.85), base.mul(kDiff.mul(2.1)), 0.55), cityNight) : own).mul(tint).mul(mix(0.82, 1.12, wearLo)).mul(mix(0.7, 1.0, kArm.r));
    albedo = albedo.mul(mix(1.0, 0.42, jointV)).mul(mix(1.0, 0.56, dampClamped)).mul(mix(1.0, 0.72, wetFilm)).mul(mix(0.48, 1.0, ao));
    m.colorNode = mix(albedo, grateCol, isGrate);
    const rough = mix(kArm.g.mul(mix(1.0, 0.55, wetFilm)), float(0.18), dampClamped);
    m.roughnessNode = clamp(mix(mix(rough, float(0.9), jointV), mix(float(0.95), float(0.32), grateBars), isGrate), 0.05, 1.0);
    m.metalnessNode = isGrate.mul(grateBars).mul(0.72);
    const nScale = near.mul(0.85).mul(float(1).sub(isGrate));
    m.normalNode = normalMap(kNor, vec2(nScale, nScale));
    return m;
  }
  let albedo: any = base.mul(tint).mul(mix(0.78, 1.12, wearLo)).mul(float(0.92).add(speck.mul(0.16).mul(near)));
  albedo = albedo.mul(mix(1.0, 0.42, jointV)).mul(mix(1.0, 0.62, clamp(damp, 0, 1))).mul(mix(0.48, 1.0, ao));
  m.colorNode = mix(albedo, grateCol, isGrate);
  const rough = mix(float(0.72).sub(speck.mul(0.15)), float(0.22), clamp(damp, 0, 1));
  m.roughnessNode = mix(mix(rough, float(0.9), jointV), mix(float(0.95), float(0.32), grateBars), isGrate);
  m.metalnessNode = isGrate.mul(grateBars).mul(0.72);
  m.normalNode = bumpMap(speck.mul(0.15).sub(joint.mul(0.8)).add(isGrate.mul(grateBars.sub(0.5)).mul(0.85)), near.mul(0.34));
  return m;
}

function curb() {
  const kit = getActiveKitMaterials();
  const m = std(0.62);
  m.side = THREE.DoubleSide;   // many tiles' kerb faces run backwards (ground.py lost the outline's direction): one side only leaves a gap to the sky
  const top = step(0.5, normalWorld.y);
  const s = n01(P.mul(6.0));
  // 1:1 NYC granite curb blocks (1.8 m stone joints + steel-faced corner edge strip gleaming under headlights)
  const stoneJoint = float(1).sub(smoothstep(0.004, 0.018, min(fract(P.x.div(1.8)), float(1).sub(fract(P.x.div(1.8)))).mul(1.8)));
  const steelLip = isNycGround ? smoothstep(0.11, 0.145, abs(P.y)).mul(float(1).sub(top)) : float(0);
  const grime = mix(0.42, 1.0, smoothstep(0.0, 0.14, abs(P.y)));    // faces: UV v = height above the road (m)
  const gradient = mix(grime, float(1.0), top);
  if (kit.concrete_kerb) {
    const ck = kit.concrete_kerb;
    const pk = kit.painted_kerb;
    const uvC = kitUV(P, ck, 0.85);
    const cDiff = texture(ck.diff, uvC).rgb;
    const cArm = texture(ck.arm, uvC);
    const cNor = texture(ck.nor, uvC).rgb;
    // Detect painted kerbs from vertex colour saturation (or periodic yellow/red no-parking kerb runs)
    const sat = max(vc.r, max(vc.g, vc.b)).sub(min(vc.r, min(vc.g, vc.b)));
    const isPainted = smoothstep(0.08, 0.22, sat);
    let baseCol: any = isNycGround ? cDiff.mul(vc.rgb).mul(1.15) : mix(vec3(1), cDiff.div(vec3(0.147, 0.125, 0.104)), 0.7).mul(vc.rgb).mul(vec3(0.27, 0.268, 0.262));   // grey granite
    let baseRough: any = cArm.g;
    let baseAo: any = cArm.r;
    let baseNor: any = cNor;
    if (pk) {
      const uvP = kitUV(P, pk, 0.85);
      const pDiff = texture(pk.diff, uvP).rgb;
      const pArm = texture(pk.arm, uvP);
      const pNor = texture(pk.nor, uvP).rgb;
      baseCol = mix(baseCol, pDiff.mul(vc.rgb).mul(1.25), isPainted);
      baseRough = mix(baseRough, pArm.g, isPainted);
      baseAo = mix(baseAo, pArm.r, isPainted);
      baseNor = mix(baseNor, pNor, isPainted);
    }
    const wetFilm = smoothstep(0.14, 0.85, roadWetnessU);
    let col: any = baseCol.mul(mix(0.72, 1.0, baseAo)).mul(gradient).mul(mix(1.0, 0.55, stoneJoint.mul(near)));
    col = mix(col, vec3(0.42, 0.43, 0.45), steelLip.mul(0.7)).mul(mix(1.0, 0.62, wetFilm));
    m.colorNode = col;
    m.roughnessNode = clamp(mix(baseRough.mul(mix(1.0, 0.48, wetFilm)), float(0.24), steelLip), 0.08, 1.0);
    m.metalnessNode = steelLip.mul(0.78);
    const nScale = near.mul(0.8).mul(float(1).sub(steelLip.mul(0.8)));
    m.normalNode = normalMap(baseNor, vec2(nScale, nScale));
    return m;
  }
  let col: any = vec3(0.34, 0.335, 0.32).mul(vc.rgb).mul(mix(0.8, 1.15, s)).mul(gradient).mul(mix(1.0, 0.55, stoneJoint.mul(near)));
  col = mix(col, vec3(0.42, 0.43, 0.45), steelLip.mul(0.7)).mul(mix(1.0, 0.72, roadWetnessU));
  m.colorNode = col;
  m.roughnessNode = mix(float(0.6).add(s.mul(0.2)).mul(mix(1.05, 0.52, roadWetnessU)), float(0.24), steelLip);
  m.metalnessNode = steelLip.mul(0.78);
  return m;
}

function paint(base: 'marking' | 'crosswalk') {
  const m = std(0.45);
  const wear = n01(P.mul(4.5)).mul(0.6).add(n01(P.mul(23.0)).mul(0.4));
  let coverage: any;
  if (base === 'crosswalk') {
    // local UV: u across, v along the road. Bars run along the traffic direction (continental zebra): 0.5 m paint, 0.4 m gap
    const U = uv().x;
    const bar = step(fract(U.div(0.9).add(0.05)), 0.56);
    coverage = mix(0.7, bar, float(1).sub(smoothstep(22, 60, dist)));   // far: the average, no moire
  } else {
    coverage = float(1);
  }
  const eroded = step(0.78, wear.add(hash(floor(P.mul(60.0)).x.add(floor(P.mul(60.0)).y.mul(91.7))).mul(0.12)));
  m.opacityNode = coverage.mul(float(1).sub(eroded));
  m.alphaTest = 0.5;
  m.transparent = false;
  m.depthWrite = true;
  m.polygonOffset = true;
  m.polygonOffsetFactor = -2;
  m.polygonOffsetUnits = -6;
  const col: any = base === 'crosswalk' ? vec3(0.82, 0.82, 0.8) : vc.rgb.mul(0.82);
  const dull = mix(0.7, 1.0, n01(P.mul(0.4)));
  m.colorNode = col.mul(dull);
  m.emissiveNode = col.mul(0.035);   // glass-bead paint: reads a little at night even away from lamps
  m.roughnessNode = float(0.42).add(wear.mul(0.35)).mul(mix(1.0, 0.55, smoothstep(0.24, 0.88, roadWetnessU)));
  // Asphalt aggregate grain bleed-through so painted stripes conform to tarmac relief rather than floating flat
  m.normalNode = bumpMap(n01(P.mul(14.0)).mul(0.55).add(wear.mul(0.45)), near.mul(0.22));
  return m;
}

function plaza() {
  const kit = getActiveKitMaterials();
  const m = std(0.5);
  if (kit.paving_stones) {
    const pv = kit.paving_stones;
    const uvP = kitUV(R, pv, 1.1);
    const pScan = texture(pv.diff, uvP).rgb;
    const pDiff = plazaCol ? pScan.div(vec3(0.166, 0.120, 0.080)).mul(vec3(...plazaCol)) : pScan;   // divided by the scan's measured mean colour
    const pArm = texture(pv.arm, uvP);
    const pNor = texture(pv.nor, uvP).rgb;
    const pDisp = texture(pv.disp, uvP).r;
    const wearLo = n01(P.mul(0.06).add(vec2(9.0, 3.0)));
    const wetFilm = smoothstep(0.14, 0.85, roadWetnessU);
    const cavity = float(1).sub(smoothstep(0.3, 0.65, pDisp));
    const damp = clamp(smoothstep(0.50, 0.76, n01(P.mul(0.2).add(vec2(1.0, 4.0))).add(cavity.mul(0.18))).mul(mix(0.25, 1.3, wetFilm)), 0, 1);
    m.colorNode = pDiff.mul(vc.rgb).mul(mix(0.78, 1.12, wearLo)).mul(mix(0.7, 1.0, pArm.r)).mul(mix(1.0, 0.58, damp)).mul(mix(1.0, 0.72, wetFilm)).mul(mix(0.55, 1.0, ao));
    m.roughnessNode = clamp(mix(pArm.g.mul(mix(1.0, 0.55, wetFilm)), float(0.14), damp), 0.05, 1.0);
    const nScale = near.mul(0.95).mul(float(1).sub(damp.mul(0.65)));
    m.normalNode = normalMap(pNor, vec2(nScale, nScale));
    return m;
  }
  // running-bond pavers 0.9 x 0.45 m
  const row = floor(R.y.div(0.45));
  const off = fract(row.mul(0.5)).mul(0.9);
  const sx = R.x.add(off).div(0.9);
  const col = floor(sx);
  const fx = fract(sx).sub(0.5).abs().mul(0.9), fy = fract(R.y.div(0.45)).sub(0.5).abs().mul(0.45);
  const dj = min(float(0.45).sub(fx), float(0.225).sub(fy));
  const joint = float(1).sub(smoothstep(0.003, 0.016, dj)).mul(mix(0.3, 1.0, near));
  const id = vec2(col, row);
  const tint = cellHash(id).mul(0.4).add(0.8);
  const wearLo = n01(P.mul(0.06).add(vec2(9.0, 3.0)));
  const speck = n01(P.mul(15.0));
  const damp = smoothstep(0.55, 0.78, n01(P.mul(0.2).add(vec2(1.0, 4.0))));
  let albedo: any = vec3(0.3, 0.27, 0.24).mul(vc.rgb).mul(tint).mul(mix(0.75, 1.1, wearLo)).mul(float(0.9).add(speck.mul(0.2).mul(near)));
  albedo = albedo.mul(mix(1.0, 0.45, joint)).mul(mix(1.0, 0.7, damp)).mul(mix(0.55, 1.0, ao));
  m.colorNode = albedo;
  m.roughnessNode = mix(mix(float(0.55), float(0.3), damp), float(0.9), joint);
  m.normalNode = bumpMap(speck.mul(0.12).sub(joint.mul(0.7)), near.mul(0.25));
  return m;
}

function grass() {
  // Golden Line SunlitGroundMaterial + CC0 scanned park turf KTX2 (ambientCG Grass004) when available
  const atm = getGoldenAtmosphere();
  const kit = getActiveKitMaterials();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const glNoise: any = texture(getGoldenTextures().noise);
  const big = glNoise.sample(positionWorld.xz.div(128.0)).r;
  const mid = glNoise.sample(positionWorld.xz.div(32.0).add(vec2(0.0, 0.0))).g;
  const fine = n01(P.mul(14.0));
  const mud = smoothstep(0.68, 0.86, glNoise.sample(positionWorld.xz.div(64.0).add(vec2(0.31, 0.17))).a);
  const green = mix(vec3(0.038, 0.078, 0.024), vec3(0.088, 0.138, 0.038), mid.mul(0.6).add(big.mul(0.4)));
  const dry = mix(green, vec3(0.135, 0.115, 0.048), smoothstep(0.52, 0.88, big).mul(0.55));
  let albedo: any = mix(dry, vec3(0.055, 0.044, 0.032), mud).mul(float(0.84).add(fine.mul(0.32).mul(near))).mul(mix(1.0, 0.72, roadWetnessU));
  const m = new SunlitGroundMaterial(
    {
      lift: float(0.24),
      specular: clamp(mix(float(0.14), float(0.75), roadWetnessU), 0.12, 0.85),
    },
    { roughness: 0.92, metalness: 0 },
  );
  if (kit.park_grass) {
    const gk = kit.park_grass;
    const uvG = kitUV(P, gk, 1.15);
    const gDiff = texture(gk.diff, uvG).rgb;
    const gArm = texture(gk.arm, uvG);
    const gNor = texture(gk.nor, uvG).rgb;
    albedo = mix(albedo, gDiff.mul(0.46).mul(mix(0.72, 1.15, mid)).mul(mix(0.7, 1.0, gArm.r)).mul(mix(1.0, 0.72, roadWetnessU)), near.mul(0.72));
    m.roughnessNode = clamp(mix(float(0.90), gArm.g, near.mul(0.7)).mul(mix(1.0, 0.65, roadWetnessU)), 0.35, 0.96);
    m.normalNode = normalMap(gNor, vec2(near.mul(0.85), near.mul(0.85)));
  } else {
    m.roughnessNode = clamp(float(0.90).sub(mud.mul(0.14)).mul(mix(1.0, 0.65, roadWetnessU)), 0.35, 0.96);
    m.normalNode = bumpMap(fine.mul(0.5).add(mid.mul(0.3)), near.mul(0.5));
  }
  // mown park grass is a duller, lighter green than the scan under this sky
  albedo = mix(mix(vec3(dot(albedo, vec3(0.3, 0.6, 0.1))), albedo, 0.68).mul(vec3(0.98, 1.04, 1.05)), albedo, cityNight);
  m.colorNode = albedo;
  if (atm) m.emissiveNode = albedo.mul(atm.uniforms.bounce);
  return m;
}

function water() {
  return createGoldenWaterMaterial();
}

function rail() {
  const kit = getActiveKitMaterials();
  const m = std(0.85);
  if (kit.rusty_metal) {
    const rm = kit.rusty_metal;
    const uvR = kitUV(P, rm, 1.0);
    const rDiff = texture(rm.diff, uvR).rgb;
    const rArm = texture(rm.arm, uvR);
    const rNor = texture(rm.nor, uvR).rgb;
    const wetFilm = smoothstep(0.14, 0.85, roadWetnessU);
    m.colorNode = rDiff.mul(mix(0.65, 1.0, rArm.r)).mul(mix(1.0, 0.72, wetFilm));
    m.roughnessNode = clamp(rArm.g.mul(mix(1.0, 0.65, wetFilm)), 0.12, 1.0);
    m.metalnessNode = rArm.b;
    m.normalNode = normalMap(rNor, vec2(near.mul(0.9), near.mul(0.9)));
    return m;
  }
  const g = n01(P.mul(11.0));
  const rust = n01(P.mul(0.7));
  m.colorNode = mix(vec3(0.11, 0.1, 0.095), vec3(0.15, 0.09, 0.06), smoothstep(0.55, 0.8, rust)).mul(float(0.8).add(g.mul(0.4)));
  m.normalNode = bumpMap(g, near.mul(0.6));
  return m;
}

function terrain() {
  // Golden Line SunlitGroundMaterial + Mediterranean mountain terrain (Crete Lefka Ori / Imbros Gorge)
  // blended with CC0 scanned cliff rock PBR (`Rock050`) for realistic strata & close-range limestone detail.
  const atm = getGoldenAtmosphere();
  const kit = getActiveKitMaterials();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const glNoise: any = texture(getGoldenTextures().noise);
  const macro = glNoise.sample(positionWorld.xz.div(128.0)).r;
  const mid = glNoise.sample(positionWorld.xz.div(32.0).add(vec2(0.19, 0.43))).g;
  const fine = n01(P.mul(1.8));
  const rockMask = smoothstep(0.87, 0.68, normalWorld.y).max(smoothstep(0.68, 0.84, macro));
  const strata = sin(positionWorld.y.mul(0.55).add(macro.mul(5.0)).add(mid.mul(1.6))).mul(0.5).add(0.5);
  let limestone: any = mix(vec3(0.15, 0.14, 0.125), vec3(0.28, 0.255, 0.22), strata.mul(0.55).add(mid.mul(0.45)));
  const earth = mix(vec3(0.11, 0.095, 0.07), vec3(0.17, 0.145, 0.105), mid);
  const maquis = mix(vec3(0.045, 0.068, 0.030), vec3(0.082, 0.102, 0.042), mid.mul(0.6).add(macro.mul(0.4)));
  const slopeGround = mix(maquis, earth, smoothstep(0.42, 0.72, macro));
  const m = new SunlitGroundMaterial(
    {
      lift: mix(float(0.26), float(0.10), rockMask),
      specular: clamp(mix(float(0.15), float(0.82), roadWetnessU), 0.12, 0.90),
    },
    { roughness: 0.86, metalness: 0 },
  );
  if (kit.cliff_rock) {
    const rk = kit.cliff_rock;
    const uvR = kitUV(vec2(positionWorld.x.add(positionWorld.z.mul(0.5)), positionWorld.y.add(positionWorld.z.mul(0.5))), rk, 1.3);
    const rDiff = texture(rk.diff, uvR).rgb;
    const rArm = texture(rk.arm, uvR);
    const rNor = texture(rk.nor, uvR).rgb;
    limestone = mix(limestone, rDiff.mul(0.62).mul(mix(0.68, 1.0, rArm.r)), near.mul(0.75));
    let col: any = mix(slopeGround, limestone, rockMask).mul(float(0.86).add(fine.mul(0.28).mul(near))).mul(mix(1.0, 0.72, roadWetnessU));
    m.colorNode = col;
    const rough = mix(float(0.92), mix(float(0.76), rArm.g, near.mul(0.75)), rockMask).mul(mix(1.0, 0.62, roadWetnessU));
    m.roughnessNode = clamp(rough, 0.32, 0.96);
    const procN: any = bumpMap(strata.mul(0.35).mul(rockMask).add(mid.mul(0.4)).add(fine.mul(0.45)), near.mul(0.55));
    const rockN: any = normalMap(rNor, vec2(near.mul(0.9), near.mul(0.9)));
    m.normalNode = mix(procN, rockN, rockMask.mul(near).mul(0.75)) as any;
    if (atm) m.emissiveNode = col.mul(atm.uniforms.bounce);
    return m;
  }
  let col: any = mix(slopeGround, limestone, rockMask).mul(float(0.84).add(fine.mul(0.32).mul(near)));
  col = col.mul(mix(1.0, 0.72, roadWetnessU));
  m.colorNode = col;
  const rough = mix(float(0.92), float(0.76), rockMask).mul(mix(1.0, 0.62, roadWetnessU));
  m.roughnessNode = clamp(rough, 0.32, 0.96);
  m.normalNode = bumpMap(strata.mul(0.35).mul(rockMask).add(mid.mul(0.4)).add(fine.mul(0.45)), near.mul(0.55));
  if (atm) m.emissiveNode = col.mul(atm.uniforms.bounce);
  return m;
}

function shoulder() {
  // Compacted pale limestone gravel roadside shoulder (CC0 ambientCG Gravel023 when available)
  const kit = getActiveKitMaterials();
  const m = std(0.84);
  const big = n01(P.mul(0.18).add(vec2(1.4, 7.2)));
  const grain = n01(P.mul(7.5));
  const pebble = n01(P.mul(22.0));
  if (kit.road_gravel) {
    const gk = kit.road_gravel;
    const uvG = kitUV(P, gk, 1.0);
    const gDiff = texture(gk.diff, uvG).rgb;
    const gArm = texture(gk.arm, uvG);
    const gNor = texture(gk.nor, uvG).rgb;
    m.colorNode = gDiff.mul(0.55).mul(mix(0.82, 1.14, big)).mul(mix(0.68, 1.0, gArm.r)).mul(mix(0.62, 1.0, ao)).mul(mix(1.0, 0.66, roadWetnessU));
    m.roughnessNode = clamp(gArm.g.mul(mix(1.0, 0.62, roadWetnessU)), 0.35, 0.95);
    m.normalNode = normalMap(gNor, vec2(near.mul(0.95), near.mul(0.95)));
    return m;
  }
  let col: any = mix(vec3(0.11, 0.105, 0.095), vec3(0.19, 0.18, 0.16), big).mul(float(0.86).add(grain.mul(0.28).mul(near)));
  col = col.mul(mix(0.62, 1.0, ao)).mul(mix(1.0, 0.66, roadWetnessU));
  m.colorNode = col;
  m.roughnessNode = clamp(float(0.84).sub(big.mul(0.1)).mul(mix(1.0, 0.62, roadWetnessU)), 0.35, 0.95);
  m.normalNode = bumpMap(grain.mul(0.5).add(pebble.mul(0.35)), near.mul(0.45));
  return m;
}

function guardrail() {
  // Galvanized corrugated W-beam highway guard rail with retroreflective cat's-eye delineators every 6 m
  const m = std(0.38);
  const rib = sin(P.y.mul(36.0)).mul(0.5).add(0.5);
  const wear = n01(P.mul(1.8));
  const col = vec3(0.42, 0.44, 0.46).mul(vc.rgb).mul(float(0.85).add(rib.mul(0.25))).mul(mix(0.82, 1.1, wear));
  // Retroreflective amber/white marker strips along the rail face (every 6 m, mid-beam)
  const side = float(1).sub(step(0.5, normalWorld.y));
  const reflX = step(fract(P.x.div(6.0)), 0.032);
  const reflY = step(0.60, P.y).mul(step(P.y, 0.74));
  const refl = side.mul(reflX).mul(reflY);
  const reflCol = vec3(1.0, 0.72, 0.22);
  m.colorNode = mix(col, reflCol, refl);
  m.emissiveNode = reflCol.mul(refl.mul(0.55));
  m.metalnessNode = mix(float(0.65), float(0.1), refl);
  m.roughnessNode = mix(float(0.34).add(wear.mul(0.18)), float(0.2), refl);
  m.normalNode = bumpMap(rib.mul(0.45), near.mul(0.35));
  return m;
}

let cached: Record<GroundMaterialName, THREE.Material> | null = null;

/** Shared singletons keyed by the glb material names. Compile them once (renderer.compileAsync) before the first tile streams in. */
export function createGroundMaterials(): Record<string, THREE.Material> {
  if (cached) return cached;
  cached = {
    road: road(), sidewalk: sidewalk(), curb: curb(), marking: paint('marking'), crosswalk: paint('crosswalk'),
    plaza: plaza(), grass: grass(), water: water(), rail: rail(),
    terrain: terrain(), shoulder: shoulder(), guardrail: guardrail(),
  };
  for (const [k, m] of Object.entries(cached)) m.name = k;
  return cached;
}
