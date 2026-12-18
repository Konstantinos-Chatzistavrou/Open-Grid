// Golden Line LEAN-variance water material for Open Grid rivers, harbors & seas.
// Adapted from StarKnightt/golden-line (MIT) for Three.js r187 WebGPU / TSL:
// 3 rotated wind-drifting ripple layers from a 96-wave HalfFloat LEAN-variance map,
// drifting wind gust streaks, footprint-to-roughness anti-aliasing, Fresnel + analytic
// skyReflect from the unified Golden Line atmosphere, Beer-Lambert body tint, and
// dual-lobe Beckmann sun/moon glitter with LOD-adaptive flashing facet glints.
import * as THREE from 'three/webgpu';
import {
  Fn,
  vec2,
  vec3,
  vec4,
  float,
  texture,
  positionWorld,
  cameraPosition,
  cameraProjectionMatrix,
  dot,
  normalize,
  length,
  mix,
  smoothstep,
  max,
  min,
  pow,
  exp,
  abs,
  sqrt,
  reflect,
  floor,
  fract,
  log2,
  hash,
  uint,
  select,
  screenSize,
} from 'three/tsl';
import { getGoldenTextures, getGoldenRippleTexture } from './textures';
import { globalUniform } from './materials';
import { getGoldenAtmosphere } from './atmosphere';

const LAYERS = [
  { a: 1, b: 2, size: 8, calm: 0.0045, windy: 0.064, wind: [0.06, 0.17] as const },
  { a: 3, b: 2, size: 32, calm: 0.0056, windy: 0.036, wind: [0.17, 0.25] as const },
  { a: -1, b: 3, size: 64, calm: 0.0038, windy: 0.012, wind: [-0.06, 0.44] as const },
];

const driftUniforms = LAYERS.map(() => globalUniform(new THREE.Vector2(0, 0)));
const windA = globalUniform(new THREE.Vector2(0, 0));
const windB = globalUniform(new THREE.Vector2(0, 0));
const windC = globalUniform(new THREE.Vector2(0, 0));
const twinkleU = globalUniform(0);
const windStrengthU = globalUniform(0.55);

export function updateGoldenWater(dt: number, windMps = 4.5): void {
  const clampedDt = Math.max(0, Math.min(0.1, dt));
  const wSpeed = Math.max(1.5, windMps);
  const scale = 0.55 + Math.min(1.6, wSpeed * 0.14);
  windStrengthU.value = Math.min(1.25, 0.35 + wSpeed * 0.08);
  twinkleU.value += clampedDt * (4.5 + scale * 2.2);

  for (let i = 0; i < LAYERS.length; i++) {
    const l = LAYERS[i];
    driftUniforms[i].value.x = (driftUniforms[i].value.x + l.wind[0] * clampedDt * scale) % 1;
    driftUniforms[i].value.y = (driftUniforms[i].value.y + l.wind[1] * clampedDt * scale) % 1;
  }
  windA.value.x = (windA.value.x + clampedDt * 0.008 * scale) % 1;
  windA.value.y = (windA.value.y + clampedDt * 0.004 * scale) % 1;
  windB.value.x = (windB.value.x + clampedDt * 0.015 * scale) % 1;
  windB.value.y = (windB.value.y - clampedDt * 0.007 * scale) % 1;
  windC.value.x = (windC.value.x - clampedDt * 0.011 * scale) % 1;
  windC.value.y = (windC.value.y + clampedDt * 0.012 * scale) % 1;
}

export function createGoldenWaterMaterial(): THREE.MeshBasicNodeMaterial {
  const textures = getGoldenTextures();
  const ripples = getGoldenRippleTexture();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const noise: any = texture(textures.noise);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ripple: any = texture(ripples);
  const atm = getGoldenAtmosphere();

  const uSunDir = atm ? atm.uniforms.sunDir : globalUniform(new THREE.Vector3(0.45, 0.25, 0.85).normalize());
  const uSunFlat = atm ? atm.uniforms.sunFlat : globalUniform(new THREE.Vector2(0.46, 0.89).normalize());
  const uSunColor = atm ? atm.uniforms.sunColor : globalUniform(new THREE.Color(0xffc683));
  const uSunIntensity = atm ? atm.uniforms.sunIntensity : globalUniform(2.6);
  const uSunVisible = atm ? atm.uniforms.sunVisible : globalUniform(0.5);
  const uFogAway = atm ? atm.uniforms.fogAway : globalUniform(new THREE.Color(0x14131c));

  const shallowCol = vec3(0.055, 0.082, 0.068);
  const deepCol = vec3(0.008, 0.022, 0.034);
  const f0 = float(0.055);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const layerUV = (xz: any, layer: (typeof LAYERS)[number]) =>
    vec2(xz.x.mul(layer.a).add(xz.y.mul(layer.b)), xz.y.mul(layer.a).sub(xz.x.mul(layer.b))).div(layer.size);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const facets = (xz: any, size: any) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cell: any = floor(xz.div(size));
    const id = uint(cell.x.add(32768)).mul(uint(73856093)).bitXor(uint(cell.y.add(32768)).mul(uint(19349663)));
    const own = hash(id);
    const tick = uint(floor(twinkleU.mul(own.mul(0.7).add(0.65)).add(own.mul(9))));
    return pow(hash(id.add(tick.mul(uint(2654435761)))), 7).mul(8);
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const glints = (xz: any, dist: any) => {
    const lod = log2(max(dist.mul(0.0021), 0.085));
    const low = floor(lod);
    const size = pow(float(2), low);
    return mix(facets(xz, size), facets(xz.add(17.3), size.mul(2)), fract(lod));
  };

  const shade = Fn(() => {
    const world = positionWorld;
    const xz = world.xz.toVar();
    const toCamera = cameraPosition.sub(world).toVar();
    const dist = max(length(toCamera), 0.001).toVar();
    const V = toCamera.div(dist).toVar();

    const streakUV = vec2(xz.x.add(xz.y.mul(3)).div(512), xz.x.mul(3).sub(xz.y).div(128));
    const s1 = noise.sample(streakUV.sub(windA)).r;
    const s2 = noise.sample(vec2(xz.x.add(xz.y.mul(2)).div(512), xz.x.mul(2).sub(xz.y).div(64)).sub(windB)).g;
    const s3 = noise.sample(vec2(xz.x.add(xz.y.mul(2)), xz.y.sub(xz.x.mul(2))).div(128).sub(windC)).g;
    const gust = s1.mul(0.5).add(s2.mul(0.34)).add(s3.mul(0.16));
    const wind = smoothstep(0.42, 0.72, gust).mul(windStrengthU).toVar();

    const slope = vec2(0, 0).toVar();
    const lost = float(0).toVar();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const projM: any = cameraProjectionMatrix;
    const footprint = dist.mul(2)
      .div(max(projM.element(1).y.mul(screenSize.y), 1.0))
      .div(max(V.y, 0.006))
      .toVar();

    LAYERS.forEach((layer, index) => {
      const m = Math.hypot(layer.a, layer.b);
      const eu = vec2(layer.a / m, layer.b / m);
      const ev = vec2(-layer.b / m, layer.a / m);
      const amp = mix(float(layer.calm), float(layer.windy), wind).toVar();
      const a = ripple.sample(layerUV(xz, layer).sub(driftUniforms[index])).toVar();
      const local = a.xy;
      const variance = max(a.z.add(a.w).sub(dot(a.xy, a.xy)), 0);
      const wavelength = layer.size / m / 5;
      const keep = mix(float(1), float(0.28), smoothstep(wavelength * 1.4, wavelength * 9, footprint)).toVar();
      slope.addAssign(eu.mul(local.x).add(ev.mul(local.y)).mul(amp).mul(keep));
      lost.addAssign(variance.add(dot(local, local).mul(float(1).sub(keep.mul(keep)))).mul(amp).mul(amp).mul(0.5));
    });

    const micro = mix(float(0.005), float(0.036), wind);
    const sigma2 = lost.add(micro.mul(micro)).toVar();
    const sigma = sqrt(sigma2).toVar();

    const N = normalize(vec3(slope.x.negate(), 1, slope.y.negate())).toVar();
    const NdotV = max(dot(N, V), 0).toVar();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bounced: any = reflect(V.negate(), N).toVar();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const refY: any = abs(bounced.y).add(max(sigma.sub(0.008), 0).mul(1.2)).add(0.004);
    const rd = normalize(vec3(bounced.x, refY, bounced.z)).toVar();
    const against = dot(normalize(rd.xz.add(vec2(1e-5, 0))), uSunFlat);
    rd.assign(
      select(
        against.lessThan(-0.9999),
        normalize(rd.add(vec3(uSunFlat.y.mul(0.03), 0, uSunFlat.x.mul(-0.03)))),
        rd,
      ),
    );
    const sky = atm
      ? atm.skyReflect(rd).toVar()
      : mix(vec3(0.06, 0.05, 0.08), vec3(0.015, 0.02, 0.04), smoothstep(0.0, 0.6, rd.y)).toVar();

    // Distant city/bank silhouette darkening near the water horizon
    const skyline = noise.sample(rd.xz.mul(2.1).add(vec2(0.21, 0.63))).g.mul(0.065);
    const bank = smoothstep(skyline.add(0.006), skyline.sub(0.012), rd.y);
    sky.assign(mix(sky, uFogAway.mul(0.45), bank.mul(0.7)));

    const cosine = min(max(NdotV, sigma.mul(1.15)), 1.0);
    const fresnel = mix(f0, float(1), pow(float(1).sub(cosine), 5)).toVar();

    const bodyNoise = noise.sample(xz.div(64)).g;
    const waterBody = mix(deepCol, shallowCol, bodyNoise.mul(0.32))
      .mul(uSunIntensity.mul(0.14).add(0.28))
      .mul(float(1).sub(fresnel));

    // Dual-lobe Beckmann sun glitter + flashing facet glints
    const L = uSunDir;
    const H = normalize(V.add(L)).toVar();
    const sH = H.xz.div(max(H.y, 0.015)).add(slope).toVar();
    const slope2 = dot(sH, sH).toVar();
    const tight = max(sigma2, 0.00028);
    const broad = max(sigma2.mul(3.4), 0.0024);
    const gTight = exp(slope2.negate().div(tight.mul(2))).div(tight.mul(6.283));
    const gBroad = exp(slope2.negate().div(broad.mul(2))).div(broad.mul(6.283));
    const sparkle = glints(xz, dist);
    const glitter = uSunColor
      .mul(uSunIntensity)
      .mul(uSunVisible)
      .mul(gTight.mul(0.055).mul(sparkle.mul(0.65).add(0.35)).add(gBroad.mul(0.16)))
      .mul(smoothstep(0.01, 0.14, L.y));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const surface: any = sky.mul(fresnel).add(waterBody).add(min(glitter, vec3(4.0)));
    if (atm) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const air: any = atm.aerialAt(world);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const blended: any = mix(air.rgb, surface, air.a);
      return vec4(blended, float(1.0));
    }
    return vec4(surface, float(1.0));
  });

  const m = new THREE.MeshBasicNodeMaterial({ fog: false });
  m.colorNode = shade();
  return m;
}
