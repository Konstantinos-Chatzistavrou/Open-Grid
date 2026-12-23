// Three.js WebGPU + WebGL 2 TSL adapter for the engine-agnostic Dual-Layer PBR Car Paint core (`web/src/gpu/materials/`).
// Uses pure portable TSL nodes matching `car_paint.wgsl` 1:1 so dual-layer metallic clearcoat, Fresnel flop,
// distance-filtered micro-flake sparkle, texture-sampled dirt/splatter/wake-spray wear, livery stripes, and
// 8-node localized clearcoat scratches compile identically on both WebGPU and WebGL 2 (zero `wgslFn` lock-in).
import * as THREE from 'three/webgpu';
import {
  Fn,
  abs,
  cameraPosition,
  clamp,
  dot,
  float,
  floor,
  fract,
  length,
  materialClearcoat,
  materialClearcoatRoughness,
  materialColor,
  materialMetalness,
  materialRoughness,
  max,
  min,
  mix,
  normalWorld,
  normalize,
  positionWorld,
  pow,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import {
  CAR_DIRT_MASK_TEXTURE_PATH,
  CAR_PAINT_FINISHES,
  advancePaintWear,
  carPaintWgslSource,
  createPaintWearState,
  resetPaintWear,
  type CarPaintFinishName,
  type PaintWearAccumulator,
  type PaintWearFrameInput,
} from '../gpu/materials/carPaint';

export {
  CAR_PAINT_FINISHES,
  advancePaintWear,
  carPaintWgslSource,
  createPaintWearState,
  resetPaintWear,
  type CarPaintFinishName,
  type PaintWearAccumulator,
  type PaintWearFrameInput,
};

let sharedDirtTex: THREE.Texture | null = null;
/** Shared 512x512 tileable RGBA dirt/splatter/streak mask loaded once for all cars. */
function getCarDirtMaskTexture(): THREE.Texture {
  if (sharedDirtTex) return sharedDirtTex;
  const tex = new THREE.TextureLoader().load(CAR_DIRT_MASK_TEXTURE_PATH);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  sharedDirtTex = tex;
  return tex;
}

const rgb = (u: THREE.UniformNode<'color', THREE.Color>) => u as unknown as THREE.Node<'vec3'>;

/** Portable 3D cell hash (matches `hash3dPaint` in `car_paint.wgsl`, compiles to both WGSL and GLSL). */
const hash3dPaintTsl = Fn(([p]: [THREE.Node<'vec3'>]) => {
  const q0 = fract(p.mul(vec3(0.1031, 0.1030, 0.0973)));
  const q = q0.add(dot(q0, q0.yzx.add(33.33)));
  return fract(q.xxy.add(q.yzz).mul(q.zyx));
});

export interface CarPaintWgslUniforms {
  /** Livery style index (0=none, 1=twin, 2=wide, 3=side, 4=two-tone) */
  style: THREE.UniformNode<'float', number>;
  color: THREE.UniformNode<'color', THREE.Color>;
  inv: THREE.UniformNode<'mat4', THREE.Matrix4>;
  bottom: THREE.UniformNode<'float', number>;
  top: THREE.UniformNode<'float', number>;
  /** Underglow wash on lower sills */
  glow: THREE.UniformNode<'color', THREE.Color>;
  glowAmt: THREE.UniformNode<'float', number>;
  /** Dual-layer paint tuning (uniforms updated by finish, no shader recompile) */
  flopStrength: THREE.UniformNode<'float', number>;
  flakeStrength: THREE.UniformNode<'float', number>;
  /** Gameplay-driven dirt/wear, scrape/damage scuff, and rival wake spray [0..1] */
  wear: THREE.UniformNode<'float', number>;
  scuff: THREE.UniformNode<'float', number>;
  wakeSpray: THREE.UniformNode<'float', number>;
  /** 8-node localized clearcoat/paint scratches (maps 1:1 to UE5 MPC): A=(FL,FC,FR,L), B=(R,RL,RC,RR) */
  scratchA: THREE.UniformNode<'vec4', THREE.Vector4>;
  scratchB: THREE.UniformNode<'vec4', THREE.Vector4>;
  /** From the driver's seat the door and sill skins inside this box (half width, top, rear, front; model space) wear dark trim; half width 0 = off */
  cabin: THREE.UniformNode<'vec4', THREE.Vector4>;
}

/**
 * Installs the dual-layer PBR clear-coat TSL shader + livery stripes + texture-sampled dirt/wear mask
 * onto a `THREE.MeshPhysicalNodeMaterial`. All finish, livery, underglow, and wear updates are pure
 * uniform writes (zero shader recompiles) and work identically across WebGPU and WebGL 2.
 */
export function installDualLayerCarPaint(paint: THREE.MeshPhysicalNodeMaterial): CarPaintWgslUniforms {
  const u: CarPaintWgslUniforms = {
    style: uniform(0),
    color: uniform(new THREE.Color(1, 1, 1)),
    inv: uniform(new THREE.Matrix4()),
    bottom: uniform(0.15),
    top: uniform(1.25),
    glow: uniform(new THREE.Color(0x000000)),
    glowAmt: uniform(0),
    flopStrength: uniform(0.42),
    flakeStrength: uniform(0.28),
    wear: uniform(0),
    scuff: uniform(0),
    wakeSpray: uniform(0),
    scratchA: uniform(new THREE.Vector4(0, 0, 0, 0)),
    scratchB: uniform(new THREE.Vector4(0, 0, 0, 0)),
    cabin: uniform(new THREE.Vector4(0, 0, 0, 0)),
  };

  const pLocal = u.inv.mul(vec4(positionWorld, 1)).xyz;
  const nLocal = u.inv.mul(vec4(normalWorld, 0)).xyz.normalize();
  const toCam = cameraPosition.sub(positionWorld);
  const camDist = length(toCam);
  const vWorld = normalize(toCam);

  // Model-space livery mask
  const liveryMask = Fn(() => {
    const p = pLocal;
    const ax = abs(p.x);
    const aa = float(0.006);
    const h = p.y.sub(u.bottom).div(u.top.sub(u.bottom).max(0.25));
    const band = (x: THREE.Node<'float'>, a: number, b: number) =>
      smoothstep(a - 0.006, a + 0.006, x).mul(float(1).sub(smoothstep(b - 0.006, b + 0.006, x)));
    const twin = band(ax, 0.07, 0.2);
    const wide = float(1).sub(smoothstep(float(0.24).sub(aa), float(0.24).add(aa), ax));
    const side = smoothstep(0.62, 0.7, ax).mul(band(h, 0.36, 0.45));
    const two = float(1).sub(smoothstep(0.405, 0.415, h));
    const is = (k: number) => float(1).sub(smoothstep(0.4, 0.6, abs(u.style.sub(k))));
    return twin.mul(is(1)).add(wide.mul(is(2))).add(side.mul(is(3))).add(two.mul(is(4))).clamp(0, 1);
  })();

  // Two hardware-filtered samples of the 512x512 tileable RGBA dirt/splatter/streak mask
  const dirtTex = getCarDirtMaskTexture();
  const sideUv = vec2(pLocal.z.mul(0.55), pLocal.y.mul(0.85));
  const topUv = vec2(pLocal.x.mul(0.65), pLocal.z.mul(0.45));
  const texSide = texture(dirtTex, sideUv);
  const texTop = texture(dirtTex, topUv);

  // Portable TSL implementation of `evalCarDirtWearTex` (zero procedural 3D FBM loops)
  const dirtMask = Fn(() => {
    const wearLevel = max(max(u.wear, u.scuff), u.wakeSpray);
    const wearActive = smoothstep(0.001, 0.015, wearLevel);

    const heightSpan = max(u.top.sub(u.bottom), float(0.35));
    const h = clamp(pLocal.y.sub(u.bottom).div(heightSpan), 0.0, 1.0);

    const upBlend = smoothstep(0.35, 0.85, abs(nLocal.y));
    const mask = mix(texSide, texTop, upBlend);
    const blotch = mask.r;
    const splatter = mask.g;
    const streaks = mask.b;
    const grain = mask.a;

    const sillBand = float(1).sub(smoothstep(float(0.05), u.wear.mul(0.16).add(0.48), h.add(blotch.sub(0.5).mul(0.26))));
    const flank = smoothstep(0.54, 0.84, abs(pLocal.x));
    const archSpray = flank
      .mul(float(1).sub(smoothstep(0.10, 0.66, h)))
      .mul(smoothstep(0.20, 0.78, splatter.mul(0.65).add(streaks.mul(0.35))));
    const rearWake = float(1).sub(smoothstep(-1.75, -0.50, pLocal.z)).mul(float(1).sub(smoothstep(0.20, 0.86, h)));
    const frontNose = smoothstep(0.35, 1.85, pLocal.z).mul(float(1).sub(smoothstep(0.30, 0.92, h)));
    const draftMist = frontNose.mul(u.wakeSpray).mul(splatter.mul(0.55).add(0.45));

    const scrapeZone = max(flank, max(smoothstep(1.2, 2.0, pLocal.z), float(1).sub(smoothstep(-2.0, -1.2, pLocal.z))));
    const scuffMask = scrapeZone.mul(u.scuff).mul(smoothstep(0.18, 0.72, streaks.mul(0.6).add(blotch.mul(0.4))));

    const upFacing = smoothstep(0.30, 0.90, nLocal.y);
    const topDust = upFacing.mul(blotch.mul(0.45).add(grain.mul(0.20)).add(0.28)).mul(smoothstep(0.18, 1.0, u.wear));

    const droplet = smoothstep(0.18, 0.72, splatter.mul(0.62).add(streaks.mul(0.24)).add(grain.mul(0.14)));
    const wetRaw = clamp(
      sillBand.mul(droplet.mul(0.52).add(0.58))
        .add(archSpray.mul(0.92))
        .add(rearWake.mul(droplet.mul(0.55).add(0.52)))
        .add(draftMist.mul(0.85)),
      0.0,
      1.0,
    );

    const dirtCoverage = clamp(
      wetRaw.mul(smoothstep(0.02, 0.68, max(u.wear, u.wakeSpray.mul(0.75))))
        .add(scuffMask.mul(0.82))
        .add(topDust.mul(0.50)),
      0.0,
      0.95,
    ).mul(wearActive);
    const wetSplatter = clamp(
      wetRaw.mul(smoothstep(0.04, 0.60, max(u.wear, u.wakeSpray.mul(0.8))))
        .add(scuffMask.mul(0.5)),
      0.0,
      1.0,
    ).mul(wearActive);
    const wearHaze = clamp(
      max(u.wear, u.scuff.mul(0.7))
        .mul(float(1).sub(h.mul(0.55)).mul(0.48).add(0.52))
        .mul(blotch.mul(0.32).add(0.68)),
      0.0,
      1.0,
    ).mul(wearActive);

    return vec3(dirtCoverage, wetSplatter, wearHaze);
  })();

  const basePaint = mix(materialColor, rgb(u.color), liveryMask);

  // Localized 8-node clearcoat & basecoat paint scratches (FL, FrontCenter, FR, Left, Right, RL, RearCenter, RR).
  // Renders crisp horizontal scrape striations exposing metallic primer/scuffed clearcoat ONLY on the grazed panel.
  const localScratch = Fn(() => {
    const p = pLocal;
    const wFront = smoothstep(0.55, 1.35, p.z);
    const wRear = float(1).sub(smoothstep(-1.35, -0.55, p.z));
    const wMidZ = float(1).sub(wFront).sub(wRear).clamp(0, 1);
    const wLeft = smoothstep(0.25, 0.72, p.x);
    const wRight = float(1).sub(smoothstep(-0.72, -0.25, p.x));
    const wCenterX = float(1).sub(wLeft).sub(wRight).clamp(0, 1);
    const nodeAmt = wFront.mul(wLeft).mul(u.scratchA.x)
      .add(wFront.mul(wCenterX).mul(u.scratchA.y))
      .add(wFront.mul(wRight).mul(u.scratchA.z))
      .add(wMidZ.mul(wLeft).mul(u.scratchA.w))
      .add(wMidZ.mul(wRight).mul(u.scratchB.x))
      .add(wRear.mul(wLeft).mul(u.scratchB.y))
      .add(wRear.mul(wCenterX).mul(u.scratchB.z))
      .add(wRear.mul(wRight).mul(u.scratchB.w))
      .clamp(0, 1);
    const grooveA = sin(p.y.mul(95.0).add(p.z.mul(6.5))).mul(0.5).add(0.5);
    const grooveB = sin(p.y.mul(210.0).sub(p.x.mul(14.0))).mul(0.5).add(0.5);
    const streakPattern = smoothstep(0.32, 0.88, grooveA.mul(0.6).add(grooveB.mul(0.4)).mul(texSide.z.mul(0.55).add(0.45)));
    const sideFacing = float(1).sub(smoothstep(0.55, 0.92, abs(nLocal.y)));
    return nodeAmt.mul(streakPattern).mul(sideFacing.mul(0.85).add(0.15)).clamp(0, 1);
  })();

  // Portable TSL dual-layer automotive paint basecoat (Fresnel metallic color-flop,
  // distance-filtered 3D micro-flake sparkle to prevent far-field shimmer, clearcoat depth absorption, and dirt blend).
  const dualPaint = Fn(() => {
    const N = normalize(normalWorld);
    const V = vWorld;
    const ndotv = clamp(dot(N, V), 0.0, 1.0);

    // Dual-stage Fresnel: metallic flop mid-curve + tight grazing lacquer sheen
    const fres = pow(float(1).sub(ndotv), float(2.6));
    const fresTight = pow(float(1).sub(ndotv), float(4.5));
    const coreTint = basePaint.mul(mix(float(1.0), mix(float(0.10), float(0.82), materialMetalness.mul(3).clamp(0, 1)), materialClearcoat.mul(0.55)));
    const flopHue = vec3(
      min(float(1.0), basePaint.r.mul(1.20).add(0.032)),
      min(float(1.0), basePaint.g.mul(1.15).add(0.036)),
      min(float(1.0), basePaint.b.mul(1.26).add(0.052)),
    );
    let paintRgb: THREE.Node<'vec3'> = mix(coreTint, flopHue, fres.mul(u.flopStrength).clamp(0, 1));
    // Subtle deep-lacquer saturation at grazing edge on clean clearcoat
    paintRgb = paintRgb.mul(float(1).sub(fresTight.mul(materialClearcoat).mul(0.14)));

    // Distance-filtered 3D model-space metallic micro-flake platelet sparkle (crisp in garage/near, zero far aliasing)
    const flakeDistFade = float(1).sub(smoothstep(7.5, 26.0, camDist));
    const flakeCell = floor(pLocal.mul(225.0));
    const h3 = hash3dPaintTsl(flakeCell);
    const flakeNormal = normalize(N.add(h3.mul(2.0).sub(vec3(1.0, 1.0, 1.0)).mul(0.36)));
    const sparkle = pow(clamp(dot(flakeNormal, V), 0.0, 1.0), float(20.0)).mul(smoothstep(0.60, 0.96, h3.x));
    const flakeGlow = mix(vec3(0.92, 0.96, 1.0), flopHue.mul(1.48), float(0.55));
    const cleanFactor = float(1).sub(dirtMask.x);
    paintRgb = paintRgb.add(
      flakeGlow.mul(sparkle).mul(u.flakeStrength).mul(cleanFactor).mul(flakeDistFade).mul(ndotv.mul(0.55).add(0.45)),
    );

    const coatDepth = float(1).sub(materialClearcoat.mul(float(1).sub(ndotv).mul(0.13)));
    paintRgb = paintRgb.mul(coatDepth);

    const wetGrimeCol = vec3(0.082, 0.075, 0.066);
    const dryDustCol = vec3(0.26, 0.235, 0.195);
    const grimeCol = mix(dryDustCol, wetGrimeCol, dirtMask.y.mul(0.72));
    paintRgb = mix(paintRgb, grimeCol, dirtMask.x.mul(0.88));
    paintRgb = mix(paintRgb, paintRgb.mul(0.74).add(dryDustCol.mul(0.26)), dirtMask.z.mul(0.34));
    return paintRgb;
  })();

  // Exposed silver-grey primer / scratched clearcoat streaks where glancing contacts grazed the body
  const primerRgb = vec3(0.58, 0.60, 0.63);
  const trim = step(abs(pLocal.x), u.cabin.x).mul(step(pLocal.y, u.cabin.y)).mul(step(u.cabin.z, pLocal.z)).mul(step(pLocal.z, u.cabin.w)), bare = float(1).sub(trim);
  paint.colorNode = mix(mix(dualPaint, primerRgb, localScratch.mul(0.78)), vec3(0.028, 0.028, 0.030), trim);

  paint.roughnessNode = mix(materialRoughness, float(0.88), dirtMask.x.max(dirtMask.z.mul(0.35)).max(localScratch.mul(0.82))).clamp(0.04, 0.96).max(trim.mul(0.8));
  paint.metalnessNode = materialMetalness.mul(float(1).sub(dirtMask.x.mul(0.92))).max(localScratch.mul(0.35)).clamp(0, 1).mul(bare);
  paint.clearcoatNode = materialClearcoat.mul(float(1).sub(dirtMask.x.mul(0.94))).mul(float(1).sub(localScratch.mul(0.95))).clamp(0, 1).mul(bare);
  paint.clearcoatRoughnessNode = mix(
    materialClearcoatRoughness,
    float(0.52),
    dirtMask.x.mul(0.85).add(dirtMask.z.mul(0.4)).add(localScratch.mul(0.9)).clamp(0, 1),
  ).clamp(0.01, 0.65);

  const hLow = pLocal.y.sub(u.bottom).div(u.top.sub(u.bottom).max(0.25));
  const under = float(1).sub(smoothstep(0.02, 0.2, hLow));
  paint.emissiveNode = rgb(u.glow).mul(u.glowAmt.mul(under).mul(0.18));

  return u;
}
