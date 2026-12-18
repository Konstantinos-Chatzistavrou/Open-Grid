// Unified Golden Line Atmosphere for Open Grid:
// Sky dome (backgroundNode, compatible with KitSky.wrapSky), chromatic aerial perspective +
// exponential valley height mist (fogNode), 4-layer parallax far mountain ridgelines,
// procedural cumulus/cirrus/backlit cloud bars, exponential sun/moon + twinkling stars,
// and shared skyReflect / hazeColor / aerialAt functions for water, terrain, trees & birds.
// Adapted from StarKnightt/golden-line (MIT) for Three.js r187 WebGPU / TSL.
import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  vec2,
  vec3,
  vec4,
  float,
  exp,
  abs,
  select,
  max,
  min,
  dot,
  mix,
  pow,
  smoothstep,
  length,
  normalize,
  positionWorld,
  cameraPosition,
  positionWorldDirection,
  output,
  texture,
  time,
  fract,
  floor,
  sin,
  step,
} from 'three/tsl';
import { getGoldenTextures } from './textures';
import { globalUniform } from './materials';

const DEG = Math.PI / 180;

interface SkyKey {
  /** Mood parameter: 0 = bright day/afternoon, 0.25 = golden hour, 0.50 = sunset, 0.68 = dusk, 0.85 = blue hour, 1.0 = midnight street */
  t: number;
  sunElevation: number;
  sunIntensity: number;
  hemiIntensity: number;
  fogDensity: number;
  valleyDensity: number;
  cloudAmount: number;
  glow: number;
  stars: number;
  sunColor: number;
  skyZenith: number;
  skyMid: number;
  skyHorizonSun: number;
  skyHorizonAway: number;
  skyGlow: number;
  fogSun: number;
  fogAway: number;
  hemiSky: number;
  hemiGround: number;
  cloudLit: number;
  cloudShade: number;
}

const KEYS: SkyKey[] = [
  {
    t: 0.0, sunElevation: 32.0, sunIntensity: 3.1, hemiIntensity: 0.72, fogDensity: 0.00020, valleyDensity: 0.0008,
    cloudAmount: 0.42, glow: 0.65, stars: 0,
    sunColor: 0xffe8c4, skyZenith: 0x3564a2, skyMid: 0x89acd0, skyHorizonSun: 0xf4dec2, skyHorizonAway: 0xc6d6e4, skyGlow: 0xffdeb0,
    fogSun: 0xdfd0be, fogAway: 0xb6c5d4, hemiSky: 0xa6c1df, hemiGround: 0x625546, cloudLit: 0xfff4e2, cloudShade: 0x8c97a8,
  },
  {
    t: 0.24, sunElevation: 11.0, sunIntensity: 3.4, hemiIntensity: 0.66, fogDensity: 0.00024, valleyDensity: 0.0016,
    cloudAmount: 0.46, glow: 1.05, stars: 0,
    sunColor: 0xffc683, skyZenith: 0x537aa9, skyMid: 0xa8b2bb, skyHorizonSun: 0xf6cd98, skyHorizonAway: 0xe3cbac, skyGlow: 0xffbd72,
    fogSun: 0xe9bd8c, fogAway: 0xc3b1a6, hemiSky: 0xb3bbd2, hemiGround: 0x97744a, cloudLit: 0xffe0b6, cloudShade: 0x93929f,
  },
  {
    t: 0.46, sunElevation: 2.2, sunIntensity: 2.3, hemiIntensity: 0.68, fogDensity: 0.00030, valleyDensity: 0.0020,
    cloudAmount: 0.50, glow: 1.25, stars: 0,
    sunColor: 0xff7a34, skyZenith: 0x3d5880, skyMid: 0x8a8b92, skyHorizonSun: 0xff8c44, skyHorizonAway: 0x93809e, skyGlow: 0xff7a30,
    fogSun: 0xd57a52, fogAway: 0x7a7494, hemiSky: 0x978cb4, hemiGround: 0x77492f, cloudLit: 0xff8d58, cloudShade: 0x584f73,
  },
  {
    t: 0.66, sunElevation: -1.5, sunIntensity: 0.58, hemiIntensity: 0.56, fogDensity: 0.00048, valleyDensity: 0.0017,
    cloudAmount: 0.48, glow: 0.85, stars: 0.12,
    sunColor: 0xff6a46, skyZenith: 0x20325c, skyMid: 0x485080, skyHorizonSun: 0xd46a46, skyHorizonAway: 0x51577e, skyGlow: 0xe05c34,
    fogSun: 0x865458, fogAway: 0x43496b, hemiSky: 0x5b69a0, hemiGround: 0x2c242c, cloudLit: 0xd46f60, cloudShade: 0x2c3150,
  },
  {
    t: 0.84, sunElevation: -5.5, sunIntensity: 0.18, hemiIntensity: 0.50, fogDensity: 0.00110, valleyDensity: 0.0011,
    cloudAmount: 0.44, glow: 0.36, stars: 0.65,
    sunColor: 0x7c8cc8, skyZenith: 0x0b1634, skyMid: 0x1c2a54, skyHorizonSun: 0x543c4e, skyHorizonAway: 0x1e2848, skyGlow: 0x583c54,
    fogSun: 0x342838, fogAway: 0x1a223c, hemiSky: 0x364472, hemiGround: 0x12131d, cloudLit: 0x46364e, cloudShade: 0x141b32,
  },
  {
    // Midnight underground street racing: keeps Open Grid's crisp dark sodium-horizon look while adding clouds, stars & far ridges
    t: 1.0, sunElevation: -10.0, sunIntensity: 0.06, hemiIntensity: 0.48, fogDensity: 0.00175, valleyDensity: 0.0005,
    cloudAmount: 0.38, glow: 0.18, stars: 0.85,
    sunColor: 0x7088c0, skyZenith: 0x050814, skyMid: 0x101424, skyHorizonSun: 0x4a2a24, skyHorizonAway: 0x181722, skyGlow: 0x523026,
    fogSun: 0x22181c, fogAway: 0x14131c, hemiSky: 0x241716, hemiGround: 0x09080c, cloudLit: 0x2c2128, cloudShade: 0x0b0e1c,
  },
];

const RIDGE_LAYERS = [
  { ring: 0.52, tile: 9200, drift: 0.5, base: 0.022, rise: 0.032, air: 0.35, woods: 0.0024, at: [0.13, 0.71] },
  { ring: 0.60, tile: 11500, drift: 0.4, base: 0.034, rise: 0.040, air: 0.56, woods: 0.0014, at: [0.57, 0.23] },
  { ring: 0.46, tile: 15000, drift: 0.32, base: 0.046, rise: 0.048, air: 0.75, woods: 0, at: [0.31, 0.47] },
  { ring: 0.40, tile: 19000, drift: 0.26, base: 0.056, rise: 0.056, air: 0.88, woods: 0, at: [0.83, 0.05] },
] as const;

const RIDGE_HIGHEST = Math.max(...RIDGE_LAYERS.map((l) => l.base + l.rise + l.woods * 2)) * 1.45 + 0.006;

export interface GoldenAtmosphereSync {
  dt: number;
  hour: number;
  sanctionedMode: boolean;
  weather: 'dry' | 'rain';
  lightning?: number;
  cityId?: string;
  camera: THREE.PerspectiveCamera;
  bufferHeight?: number;
  sunLight?: THREE.DirectionalLight;
  rimLight?: THREE.DirectionalLight;
  baseFogDensity?: number;
  /** Optional explicit override: 'golden' | 'sunset' | 'dusk' | 'night' | 'day' | null */
  timeOverride?: string | null;
}

export interface GoldenAtmosphereHandle {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  uniforms: Record<string, any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  hazeColor: (rd: any) => any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  aerialAt: (world: any) => any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  skyReflect: (rd: any) => any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  skyNode: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  fogNode: any;
  fog: THREE.FogExp2;
  hemi: THREE.HemisphereLight;
  glow: { value: number };
  /** 0 = bright day/golden hour, 1 = deep night */
  get nightFactor(): number;
  sync(opts: GoldenAtmosphereSync): void;
  dispose(): void;
}

let activeAtmosphere: GoldenAtmosphereHandle | null = null;
export function getGoldenAtmosphere(): GoldenAtmosphereHandle | null {
  return activeAtmosphere;
}

/** Maps Open Grid's 24-hour clock + sanctionedMode + optional ?time= override onto Golden Line's 0..1 track. */
function computeMoodT(hour: number, sanctionedMode: boolean, override?: string | null): number {
  const ov = (override ?? '').toLowerCase();
  if (ov === 'day' || ov === 'afternoon') return 0.05;
  if (ov === 'golden') return 0.24;
  if (ov === 'sunset') return 0.45;
  if (ov === 'dusk') return 0.66;
  if (ov === 'blue' || ov === 'bluehour') return 0.84;
  if (ov === 'night' || ov === 'midnight') return 1.0;

  // Sanctioned Day Circuit runs in Golden Line's iconic golden hour!
  if (sanctionedMode) return 0.24;

  const h = ((hour % 24) + 24) % 24;
  // 09:00..15:30 afternoon -> 0.05
  // 15:30..18:30 golden hour -> 0.24
  // 18:30..20:00 sunset -> 0.46
  // 20:00..21:15 dusk/blue hour -> 0.68..0.88
  // 21:15..04:45 midnight street -> 1.0
  // 04:45..07:00 dawn -> 1.0..0.28
  if (h >= 9.0 && h < 15.5) return 0.05;
  if (h >= 15.5 && h < 18.5) return 0.05 + ((h - 15.5) / 3.0) * 0.21;
  if (h >= 18.5 && h < 20.0) return 0.26 + ((h - 18.5) / 1.5) * 0.24;
  if (h >= 20.0 && h < 21.25) return 0.50 + ((h - 20.0) / 1.25) * 0.46;
  if (h >= 21.25 || h < 4.75) return 1.0;
  if (h >= 4.75 && h < 6.5) return 1.0 - ((h - 4.75) / 1.75) * 0.56;
  return 0.44 - ((h - 6.5) / 2.5) * 0.39;
}

export function createGoldenAtmosphere(
  scene: THREE.Scene,
  opts: { fogDensity?: number; heat?: boolean; enableFogNode?: boolean } = {},
): GoldenAtmosphereHandle {
  const prev = {
    background: scene.background,
    backgroundNode: scene.backgroundNode,
    fog: scene.fog,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    fogNode: (scene as any).fogNode ?? null,
  };

  const heat = opts.heat ?? false;
  const textures = getGoldenTextures();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const noiseTex: any = texture(textures.noise);

  const sunAz = 38 * DEG;
  const u = {
    sunDir: globalUniform(new THREE.Vector3(Math.sin(sunAz) * 0.98, 0.19, Math.cos(sunAz) * 0.98).normalize()),
    sunFlat: globalUniform(new THREE.Vector2(Math.sin(sunAz), Math.cos(sunAz)).normalize()),
    sunColor: globalUniform(new THREE.Color(0xffc683)),
    sunIntensity: globalUniform(3.2),
    sunVisible: globalUniform(0.0),
    zenith: globalUniform(new THREE.Color(0x050814)),
    mid: globalUniform(new THREE.Color(0x101424)),
    horizonSun: globalUniform(new THREE.Color(0x4a2a24)),
    horizonAway: globalUniform(new THREE.Color(0x181722)),
    glow: globalUniform(new THREE.Color(0x523026)),
    glowStrength: globalUniform(0.18),
    fogSun: globalUniform(new THREE.Color(0x22181c)),
    fogAway: globalUniform(new THREE.Color(0x14131c)),
    fogDensity: globalUniform(opts.fogDensity ?? 0.0018),
    valleyDensity: globalUniform(0.0005),
    valleyBase: globalUniform(-14.0),
    valleyFalloff: globalUniform(1 / 24),
    cloudLit: globalUniform(new THREE.Color(0x2c2128)),
    cloudShade: globalUniform(new THREE.Color(0x0b0e1c)),
    cloudAmount: globalUniform(0.38),
    cloudShift: globalUniform(new THREE.Vector2(0, 0)),
    stars: globalUniform(0.85),
    groundBounce: globalUniform(new THREE.Color(0x121016)),
    bounce: globalUniform(new THREE.Color(0.02, 0.02, 0.02)),
    ridgeScale: globalUniform(1.0),
    ridgeVis: globalUniform(0.75),
    lightning: globalUniform(0.0),
    hazeScale: globalUniform(1.0),
    skyGain: globalUniform(heat ? 1.08 : 1.0),
  };

  const skyPixel = globalUniform(0.0009);
  const ridgeShifts = RIDGE_LAYERS.map((l) => globalUniform(new THREE.Vector2(l.at[0], l.at[1])));

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const hazeColor = Fn(([rd]: [any]) => {
    const flat = normalize(rd.xz.add(vec2(1e-5, 0)));
    const toward = max(dot(flat, u.sunFlat), 0).toVar();
    const side = pow(toward, 3);
    const base = mix(u.fogAway, u.fogSun, side).toVar();
    const mu = max(dot(rd, u.sunDir), 0).toVar();
    base.addAssign(u.glow.mul(pow(mu, 7).mul(0.2).add(pow(mu, 48).mul(0.42))).mul(u.glowStrength));
    base.addAssign(vec3(0.55, 0.68, 0.92).mul(u.lightning.mul(0.55)));
    return base;
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const valleyDepth = Fn(([ro, rd, dist]: [any, any, any]) => {
    const k = u.valleyFalloff;
    const x = max(k.mul(rd.y).mul(dist), -40.0).toVar();
    const flat = abs(x).lessThan(1e-3);
    const safeX = select(flat, float(1.0), x);
    const factor = select(flat, float(1.0).sub(x.mul(0.5)), float(1.0).sub(exp(safeX.negate())).div(safeX));
    const atEye = exp(min(k.negate().mul(ro.y.sub(u.valleyBase)), 2.2));
    return u.valleyDensity.mul(atEye).mul(dist).mul(factor);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const aerialAt = Fn(([world]: [any]) => {
    const v = world.sub(cameraPosition).toVar();
    const dist = length(v).toVar();
    const rd = v.div(max(dist, 1e-4)).toVar();
    const air = max(dist.sub(28), 0);
    const depth = u.fogDensity.mul(air).add(valleyDepth(cameraPosition, rd, dist).mul(smoothstep(24, 240, dist)));
    const T = exp(vec3(0.9, 1.0, 1.16).mul(depth.mul(u.hazeScale)).negate()).toVar();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const hazeCol: any = hazeColor(rd);
    return vec4(hazeCol, dot(T, vec3(1 / 3)));
  });

  const fogNode = Fn(() => {
    const v = positionWorld.sub(cameraPosition).toVar();
    const dist = length(v).toVar();
    const rd = v.div(max(dist, 1e-4)).toVar();
    const air = max(dist.sub(28), 0);
    const depth = u.fogDensity.mul(air).add(valleyDepth(cameraPosition, rd, dist).mul(smoothstep(24, 240, dist)));
    const T = exp(vec3(0.9, 1.0, 1.16).mul(depth.mul(u.hazeScale)).negate()).toVar();
    return vec4(output.rgb.mul(T).add(hazeColor(rd).mul(T.oneMinus())), output.a);
  })();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cloudDensity = Fn(([p]: [any]) => {
    const a = noiseTex.sample(p).r;
    const b = noiseTex.sample(p.mul(3.17).add(vec2(0.31, 0.77))).g;
    const c = noiseTex.sample(p.mul(9.3)).b;
    return a.mul(0.68).add(b.mul(0.24)).add(c.mul(0.08));
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const paintFarRidges = (rd: any, sky: any, pixel: any) => {
    const flat = normalize(rd.xz.add(vec2(1e-5, 0))).toVar();
    const toward = dot(flat, u.sunFlat).toVar();
    const nearSun = pow(max(toward, 0.0), 5).toVar();
    const air = hazeColor(rd).toVar();
    const mu = max(dot(rd, u.sunDir), 0).toVar();
    const el = rd.y.toVar();
    const land = u.groundBounce.mul(0.45).add(u.fogAway.mul(0.10)).toVar();
    const colour = sky.toVar();

    If(el.lessThan(RIDGE_HIGHEST).and(u.ridgeVis.greaterThan(0.01)), () => {
      for (let i = RIDGE_LAYERS.length - 1; i >= 0; i--) {
        const layer = RIDGE_LAYERS[i];
        const p = flat.mul(layer.ring).add(ridgeShifts[i]).toVar();
        const s = noiseTex.sample(p).level(i < 2 ? 1.0 : 1.4).toVar();
        const broad = smoothstep(0.22, 0.8, s.r);
        const peaks = float(1).sub(abs(s.g.mul(2).sub(1)));
        const shape = broad.mul(0.78).add(peaks.mul(peaks).mul(0.22));
        const saddle = float(1).sub(exp(toward.sub(1).mul(16)).mul(0.42));
        const height = shape.mul(layer.rise).add(layer.base).mul(saddle).mul(u.ridgeScale).toVar();
        const serrated = layer.woods
          ? height.add(
              noiseTex.sample(p.mul(7)).level(0.6).b
                .sub(0.45)
                .mul(layer.woods * 2.2)
                .mul(smoothstep(0.34, 0.62, s.g).mul(0.75).add(0.25)),
            )
          : height;
        const under = height.sub(el).toVar();
        const cover = smoothstep(pixel.negate(), pixel, serrated.sub(el)).mul(u.ridgeVis);
        const amount = float(layer.air).add(nearSun.mul((1 - layer.air) * 0.42));
        const ground = i < 2
          ? land.mul(
              noiseTex.sample(p.mul(5).add(vec2(el.mul(9.0), el.mul(-23.0)))).level(1.0).g
                .sub(0.5)
                .mul(1.0)
                .add(1),
            )
          : land;
        const body = mix(ground, air, amount).toVar();
        const mist = air.mul(1.05).add(u.glow.mul(nearSun).mul(0.05));
        const pooled = [0.42, 0.56, 0.70, 0.74][i];
        const patchy = noiseTex.sample(p.mul(2.3).add(vec2(el.mul(5.0), el.mul(-11.0)))).level(1.2).r.mul(0.7).add(0.65);
        body.assign(mix(body, mist, smoothstep(0.003, 0.03 + i * 0.004, under).mul(pooled).mul(patchy).saturate()));
        body.addAssign(
          u.glow.mul(u.glowStrength).mul(pow(mu, 22)).mul(exp(max(under, 0).mul(-420))).mul((1 - layer.air) * 0.42),
        );
        body.assign(mix(body, air, smoothstep(0.011, -0.002, el)));
        colour.assign(mix(colour, body, cover));
      }
    });
    return colour;
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const makeSky = ({ disc, clouds, bars, far, pixel }: { disc: boolean; clouds: boolean; bars: boolean; far: boolean; pixel?: any }) => Fn(([dirIn]: [any]) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rd: any = normalize(dirIn).toVar();
    const el = rd.y.toVar();
    const up = max(el, 0).toVar();
    const flat = normalize(rd.xz.add(vec2(1e-5, 0)));
    const side = pow(max(dot(flat, u.sunFlat).mul(0.5).add(0.5), 0.0), 3.2).toVar();
    const horizon = mix(u.horizonAway, u.horizonSun, side);
    const col = mix(horizon, u.mid, smoothstep(0.0, 0.24, up)).toVar();
    col.assign(mix(col, u.zenith, smoothstep(0.08, 0.78, up)));

    const mu = max(dot(rd, u.sunDir), 0).toVar();
    const glare = pow(mu, 5).mul(0.2).add(pow(mu, 28).mul(0.42)).add(pow(mu, 240).mul(1.1));
    col.addAssign(u.glow.mul(glare).mul(u.glowStrength));
    col.addAssign(u.glow.mul(exp(up.mul(-13)).mul(side).mul(0.22)).mul(u.glowStrength));

    if (clouds) {
      const proj = rd.xz.div(up.add(0.11)).toVar();
      const p = proj.mul(0.115).add(u.cloudShift).toVar();
      const d0 = cloudDensity(p).toVar();
      const d1 = cloudDensity(p.add(u.sunFlat.mul(0.012)));
      const cover = u.cloudAmount;
      const body = smoothstep(float(0.74).sub(cover.mul(0.36)), float(0.9).sub(cover.mul(0.26)), d0).toVar();
      const lit = d0.sub(d1).mul(7).add(0.45).clamp(0, 1);
      const thin = body.mul(body.oneMinus()).mul(4);
      const cumulus = mix(u.cloudShade, u.cloudLit, lit).toVar();
      cumulus.addAssign(u.glow.mul(pow(mu, 10).mul(thin).mul(1.4).add(pow(mu, 3).mul(0.1))).mul(u.glowStrength));
      const fade = smoothstep(0.012, 0.2, up);
      col.assign(mix(col, cumulus, body.mul(fade).mul(0.88)));

      const q = proj.mul(vec2(0.032, 0.115)).add(u.cloudShift.mul(0.4)).add(vec2(0.37, 0.13));
      const streak = noiseTex.sample(q).g.mul(0.7).add(noiseTex.sample(q.mul(4.1)).b.mul(0.3));
      const veil = smoothstep(0.56, 0.86, streak).mul(smoothstep(0.05, 0.3, up)).mul(0.46).mul(body.oneMinus());
      col.assign(mix(col, u.cloudLit.mul(1.08).add(u.glow.mul(pow(mu, 4).mul(0.32))), veil));
    }

    if (bars) {
      const reach = up.add(0.085);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const along: any = dot(rd.xz, u.sunFlat).div(reach).toVar();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const across: any = rd.x.mul(u.sunFlat.y).sub(rd.z.mul(u.sunFlat.x)).div(reach).toVar();
      const drift = u.cloudShift.mul(0.55);
      const field = noiseTex.sample(vec2(across.mul(0.042), along.mul(0.21)).add(drift)).g.mul(0.68)
        .add(noiseTex.sample(vec2(across.mul(0.15), along.mul(0.62)).add(drift.mul(1.6)).add(vec2(0.43, 0.29))).b.mul(0.32)).toVar();
      const body = smoothstep(0.545, 0.72, field);
      const band = smoothstep(0.03, 0.085, up).mul(smoothstep(0.46, 0.17, up));
      const burning = u.cloudLit.mul(1.1).add(
        u.glow.mul(pow(mu, 3).mul(0.42).add(pow(mu, 16).mul(0.72))).mul(u.glowStrength),
      );
      const dull = mix(col, u.cloudShade, 0.42);
      const bar = mix(dull, burning, smoothstep(0.6, 0.76, field));
      col.assign(mix(col, bar, body.mul(band).mul(0.76)));
    }

    col.assign(mix(hazeColor(rd), col, smoothstep(0.0, 0.075, up)));
    col.assign(mix(col, hazeColor(rd), step(el, 0)));

    if (disc) {
      const ang = length(rd.sub(u.sunDir)).toVar();
      const core = exp(ang.mul(ang).mul(-1 / (0.0082 * 0.0082))).mul(16);
      const halo = exp(ang.mul(-1 / 0.019)).mul(2.1).add(exp(ang.mul(-1 / 0.075)).mul(0.35));
      const tint = mix(u.sunColor, vec3(1.0, 0.93, 0.82), exp(ang.mul(-70)).mul(0.55));
      col.addAssign(tint.mul(core.add(halo)).mul(u.sunVisible).mul(smoothstep(-0.004, 0.006, el)));

      const cell = rd.mul(380).toVar();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cellFloor: any = floor(cell);
      const h = fract(sin(dot(cellFloor, vec3(12.9898, 78.233, 37.719))).mul(43758.5453));
      const dotShape = smoothstep(0.38, 0.0, length(fract(cell).sub(0.5)));
      const twinkle = sin(time.mul(2.3).add(h.mul(400))).mul(0.25).add(0.75);
      col.addAssign(
        vec3(0.75, 0.82, 1.0)
          .mul(smoothstep(0.9965, 1.0, h).mul(dotShape).mul(twinkle).mul(u.stars).mul(smoothstep(0.06, 0.35, up)).mul(1.5)),
      );
    }

    if (far && pixel) {
      col.assign(paintFarRidges(rd, col, pixel));
      col.addAssign(
        u.glow.mul(pow(mu, 60).mul(0.14).add(pow(mu, 12).mul(0.03))).mul(u.glowStrength).mul(u.sunVisible),
      );
    }

    col.addAssign(vec3(0.72, 0.84, 1.0).mul(u.lightning.mul(1.1)));
    return col.mul(u.skyGain);
  });

  const skyVisible = makeSky({ disc: true, clouds: true, bars: true, far: true, pixel: skyPixel });
  const skyReflect = makeSky({ disc: false, clouds: true, bars: false, far: false });

  const skyNode = skyVisible(positionWorldDirection);
  scene.backgroundNode = skyNode;
  scene.background = null;

  const fog = new THREE.FogExp2(0x16141e, opts.fogDensity ?? 0.0018);
  scene.fog = fog;
  if (opts.enableFogNode !== false) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (scene as any).fogNode = fogNode;
  }

  let hemi = scene.children.find((c) => (c as THREE.HemisphereLight).isHemisphereLight) as THREE.HemisphereLight | undefined;
  const ownHemi = !hemi;
  const hemiPrev = hemi ? { c: hemi.color.clone(), g: hemi.groundColor.clone(), i: hemi.intensity } : null;
  if (!hemi) {
    hemi = new THREE.HemisphereLight();
    scene.add(hemi);
  }
  hemi.color.setRGB(0.24, 0.17, 0.16);
  hemi.groundColor.setRGB(0.035, 0.03, 0.038);
  hemi.intensity = 0.48;

  const linearKeys = KEYS.map((k) => ({
    ...k,
    sunColorC: new THREE.Color(k.sunColor),
    skyZenithC: new THREE.Color(k.skyZenith),
    skyMidC: new THREE.Color(k.skyMid),
    skyHorizonSunC: new THREE.Color(k.skyHorizonSun),
    skyHorizonAwayC: new THREE.Color(k.skyHorizonAway),
    skyGlowC: new THREE.Color(k.skyGlow),
    fogSunC: new THREE.Color(k.fogSun),
    fogAwayC: new THREE.Color(k.fogAway),
    hemiSkyC: new THREE.Color(k.hemiSky),
    hemiGroundC: new THREE.Color(k.hemiGround),
    cloudLitC: new THREE.Color(k.cloudLit),
    cloudShadeC: new THREE.Color(k.cloudShade),
  }));

  const rainCool = new THREE.Color(0x283242);
  const rainFog = new THREE.Color(0x364152);
  const heatHorizon = new THREE.Color(0.110, 0.035, 0.085);
  const heatZenith = new THREE.Color(0.012, 0.005, 0.030);
  const heatFog = new THREE.Color(0.058, 0.020, 0.062);

  let currentNight = 1.0;

  const sync = (s: GoldenAtmosphereSync) => {
    const dt = Math.max(0, Math.min(0.1, s.dt));
    const targetT = computeMoodT(s.hour, s.sanctionedMode, s.timeOverride);
    currentNight = targetT;

    let idx = 0;
    while (idx < linearKeys.length - 2 && targetT > linearKeys[idx + 1].t) idx++;
    const a = linearKeys[idx];
    const b = linearKeys[idx + 1];
    const raw = Math.max(0, Math.min(1, (targetT - a.t) / Math.max(1e-4, b.t - a.t)));
    const sm = raw * raw * (3 - 2 * raw);
    const f = raw * 0.65 + sm * 0.35;
    const lerpN = (x: number, y: number) => x + (y - x) * f;

    const rain = s.weather === 'rain' ? 1.0 : 0.0;
    const elevDeg = lerpN(a.sunElevation, b.sunElevation);
    const elevRad = elevDeg * DEG;
    const az = sunAz + (s.hour - 17.5) * 0.08;
    const fx = Math.sin(az);
    const fz = Math.cos(az);
    u.sunDir.value.set(Math.cos(elevRad) * fx, Math.sin(elevRad), Math.cos(elevRad) * fz).normalize();
    u.sunFlat.value.set(fx, fz).normalize();

    const sunVis = Math.max(0, Math.min(1, (elevDeg + 1.2) / 3.0)) * (1 - rain * 0.72);
    u.sunColor.value.copy(a.sunColorC).lerp(b.sunColorC, f);
    u.sunIntensity.value = lerpN(a.sunIntensity, b.sunIntensity) * (1 - rain * 0.55);
    u.sunVisible.value = sunVis;

    u.zenith.value.copy(a.skyZenithC).lerp(b.skyZenithC, f).lerp(rainCool, rain * 0.55);
    u.mid.value.copy(a.skyMidC).lerp(b.skyMidC, f).lerp(rainCool, rain * 0.58);
    u.horizonSun.value.copy(a.skyHorizonSunC).lerp(b.skyHorizonSunC, f).lerp(rainFog, rain * 0.65);
    u.horizonAway.value.copy(a.skyHorizonAwayC).lerp(b.skyHorizonAwayC, f).lerp(rainFog, rain * 0.60);
    u.glow.value.copy(a.skyGlowC).lerp(b.skyGlowC, f);
    u.glowStrength.value = lerpN(a.glow, b.glow) * (1 - rain * 0.68);
    u.fogSun.value.copy(a.fogSunC).lerp(b.fogSunC, f).lerp(rainFog, rain * 0.62);
    u.fogAway.value.copy(a.fogAwayC).lerp(b.fogAwayC, f).lerp(rainFog, rain * 0.60);

    // Preserve ?look=heat magenta underground vibe at night
    if (heat && targetT > 0.72) {
      const hm = Math.min(1, (targetT - 0.72) / 0.28);
      u.horizonSun.value.lerp(heatHorizon, hm * 0.85);
      u.zenith.value.lerp(heatZenith, hm * 0.85);
      u.fogSun.value.lerp(heatFog, hm * 0.85);
      u.fogAway.value.lerp(heatFog, hm * 0.75);
    }

    const isMountain = s.cityId === 'crete' || s.cityId === 'sanfrancisco' || s.cityId === 'lisbon';
    const baseDensity = s.baseFogDensity ?? fog.density;
    const keyFog = lerpN(a.fogDensity, b.fogDensity);
    const mergedFog = isMountain ? Math.min(baseDensity, keyFog * 1.15) : keyFog * 0.72 + baseDensity * 0.28;
    u.fogDensity.value = mergedFog * (1 + rain * 0.45);
    u.valleyDensity.value = lerpN(a.valleyDensity, b.valleyDensity) * (isMountain ? 1.25 : 0.65) * (1 + rain * 0.4);
    u.valleyBase.value = s.camera.position.y - (isMountain ? 35 : 16);

    u.cloudLit.value.copy(a.cloudLitC).lerp(b.cloudLitC, f).lerp(rainFog, rain * 0.55);
    u.cloudShade.value.copy(a.cloudShadeC).lerp(b.cloudShadeC, f).lerp(rainCool, rain * 0.55);
    u.cloudAmount.value = Math.min(0.92, lerpN(a.cloudAmount, b.cloudAmount) + rain * 0.36);
    u.stars.value = lerpN(a.stars, b.stars) * (1 - rain * 0.88);
    u.lightning.value = s.lightning ?? 0;

    u.ridgeScale.value = isMountain ? 1.38 : 0.72;
    u.ridgeVis.value = isMountain ? 0.96 : 0.62;

    u.cloudShift.value.x = (u.cloudShift.value.x + dt * 0.00042) % 1;
    u.cloudShift.value.y = (u.cloudShift.value.y + dt * 0.00017) % 1;

    // Parallax far ridgelines follow camera position smoothly
    const cx = s.camera.position.x;
    const cz = s.camera.position.z;
    for (let i = 0; i < RIDGE_LAYERS.length; i++) {
      const layer = RIDGE_LAYERS[i];
      const rx = (cx * layer.drift) / layer.tile + layer.at[0];
      const rz = (cz * layer.drift) / layer.tile + layer.at[1];
      ridgeShifts[i].value.set(rx - Math.floor(rx), rz - Math.floor(rz));
    }
    const bh = s.bufferHeight ?? (typeof window !== 'undefined' ? window.innerHeight : 900);
    skyPixel.value = (Math.tan((s.camera.fov * Math.PI) / 360) * 2) / Math.max(1, bh);

    // Sync Hemisphere + Directional Sun/Moon + Rim + FogExp2 fallback
    hemi!.color.copy(a.hemiSkyC).lerp(b.hemiSkyC, f);
    hemi!.groundColor.copy(a.hemiGroundC).lerp(b.hemiGroundC, f);
    hemi!.intensity = lerpN(a.hemiIntensity, b.hemiIntensity) * (1 - rain * 0.18) + (s.lightning ?? 0) * 0.4;
    u.groundBounce.value.copy(hemi!.groundColor).multiplyScalar(0.85);
    u.bounce.value.copy(u.sunColor.value).multiplyScalar(u.sunIntensity.value * 0.028 * sunVis);

    fog.color.copy(u.fogAway.value).lerp(u.fogSun.value, 0.45);
    fog.density = u.fogDensity.value;

    if (s.sunLight) {
      const keyElev = Math.max(4.5, elevDeg) * DEG;
      s.sunLight.position.set(
        Math.cos(keyElev) * fx * 140,
        Math.sin(keyElev) * 140,
        Math.cos(keyElev) * fz * 140,
      );
      s.sunLight.color.copy(u.sunColor.value);
      s.sunLight.intensity = u.sunIntensity.value + (s.lightning ?? 0) * 1.6;
    }
    if (s.rimLight) {
      s.rimLight.intensity = 0.07 + (1 - targetT) * 0.22;
    }
  };

  const handle: GoldenAtmosphereHandle = {
    uniforms: u,
    hazeColor,
    aerialAt,
    skyReflect,
    skyNode,
    fogNode,
    fog,
    hemi: hemi!,
    glow: u.skyGain,
    get nightFactor() {
      return currentNight;
    },
    sync,
    dispose() {
      if (activeAtmosphere === handle) activeAtmosphere = null;
      scene.backgroundNode = prev.backgroundNode ?? null;
      scene.background = prev.background;
      scene.fog = prev.fog;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (scene as any).fogNode = prev.fogNode ?? null;
      if (ownHemi) hemi!.removeFromParent();
      else if (hemiPrev) {
        hemi!.color.copy(hemiPrev.c);
        hemi!.groundColor.copy(hemiPrev.g);
        hemi!.intensity = hemiPrev.i;
      }
    },
  };

  activeAtmosphere = handle;
  return handle;
}
