// Golden Line custom TSL lighting models & shared wind field for Open Grid.
// Adapted from StarKnightt/golden-line (MIT) for Three.js r187 WebGPU / TSL:
// - SunlitGroundMaterial: low-sun directional lift + grazing specular suppression on matte terrain/grass.
// - ThinMaterial: backlit leaf transmission + wrap + suppressed grazing sheen on trees.
// - BladeMaterial: fast grass lighting model skipping PBR specular/PMREM lookups.
// - Shared multi-scale rolling gust wind uniforms (renderGroup).
import * as THREE from 'three/webgpu';
import {
  float,
  vec2,
  vec3,
  max,
  dot,
  sin,
  clamp,
  texture,
  uniform,
  renderGroup,
  normalView,
  diffuseColor,
  positionViewDirection,
} from 'three/tsl';
import { getGoldenTextures } from './textures';

/** Global uniform belonging to renderGroup so Three.js r187 always uploads updates on static/fog materials. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function globalUniform<T>(value: T): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const node: any = uniform(value as any);
  return typeof node.setGroup === 'function' && renderGroup ? node.setGroup(renderGroup) : node;
}

export interface SunlitGroundParams {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  lift?: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  glow?: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  specular?: any;
}

class SunlitGroundModel extends THREE.PhysicalLightingModel {
  constructor(private readonly params: SunlitGroundParams) {
    super();
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  override direct(input: any, builder: any) {
    super.direct(input, builder);
    const { specular = null } = this.params;
    if (specular) input.reflectedLight.directSpecular.mulAssign(specular);
    if (input.lightNode?.light?.isDirectionalLight !== true) return;
    const { lightDirection, lightColor, reflectedLight } = input;
    const { lift = null, glow = null } = this.params;
    if (lift) {
      const facing = normalView.dot(lightDirection).saturate();
      reflectedLight.directDiffuse.addAssign(
        lightColor.mul(diffuseColor.rgb).mul(max(float(lift).sub(facing), 0).mul(1 / Math.PI)),
      );
    }
    if (glow) reflectedLight.directDiffuse.addAssign(lightColor.mul(vec3(glow)));
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  override indirect(builder: any) {
    super.indirect(builder);
    if (this.params.specular) {
      builder.context.reflectedLight.indirectSpecular.mulAssign(this.params.specular);
    }
  }
}

export class SunlitGroundMaterial extends THREE.MeshStandardNodeMaterial {
  sunlit: SunlitGroundParams;
  constructor(sunlit: SunlitGroundParams = {}, parameters?: THREE.MeshStandardNodeMaterialParameters) {
    super(parameters);
    this.sunlit = sunlit;
  }
  override setupLightingModel() {
    return new SunlitGroundModel(this.sunlit);
  }
}

export interface ThinFoliageParams {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transmit: any;
  wrap?: number;
  specular?: number;
  skySheen?: number;
}

class ThinLightingModel extends THREE.PhysicalLightingModel {
  constructor(private readonly params: ThinFoliageParams) {
    super();
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  override direct(input: any, builder: any) {
    super.direct(input, builder);
    const { lightDirection, lightColor, reflectedLight } = input;
    const { transmit, wrap = 0.18, specular = 0.12 } = this.params;
    reflectedLight.directSpecular.mulAssign(specular);
    const through = positionViewDirection.dot(lightDirection.negate()).saturate().pow(3.0);
    const back = normalView.dot(lightDirection).mul(-0.7).add(0.3).saturate();
    reflectedLight.directDiffuse.addAssign(lightColor.mul(transmit).mul(through.add(back.mul(wrap))));
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  override indirect(builder: any) {
    super.indirect(builder);
    builder.context.reflectedLight.indirectSpecular.mulAssign(this.params.skySheen ?? 0.18);
  }
}

export class ThinMaterial extends THREE.MeshStandardNodeMaterial {
  thin: ThinFoliageParams;
  constructor(thin: ThinFoliageParams = { transmit: vec3(0), wrap: 0.18 }, parameters?: THREE.MeshStandardNodeMaterialParameters) {
    super(parameters);
    this.thin = thin;
  }
  override setupLightingModel() {
    return new ThinLightingModel(this.thin);
  }
}

export interface BladeGrassParams {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transmit: any;
  wrap?: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rim?: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  depth?: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sky: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  fill?: any;
}

class BladeLightingModel extends THREE.LightingModel {
  constructor(private readonly params: BladeGrassParams) {
    super();
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  override direct({ lightDirection, lightColor: arriving, reflectedLight, lightNode }: any) {
    const { transmit, wrap = 0.2, rim = null, depth = null } = this.params;
    const lightColor = depth ? arriving.mul(depth) : arriving;
    if (rim && lightNode?.light?.isDirectionalLight === true) {
      reflectedLight.directDiffuse.addAssign(lightColor.mul(rim));
    }
    const facing = normalView.dot(lightDirection).saturate();
    reflectedLight.directDiffuse.addAssign(lightColor.mul(facing).mul(diffuseColor.rgb).mul(1 / Math.PI));
    const through = positionViewDirection.dot(lightDirection.negate()).saturate().pow(3.0);
    const back = normalView.dot(lightDirection).mul(-0.7).add(0.3).saturate();
    reflectedLight.directDiffuse.addAssign(lightColor.mul(transmit).mul(through.add(back.mul(wrap))));
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  override indirect(builder: any) {
    const { irradiance, reflectedLight, ambientOcclusion } = builder.context;
    const { sky, fill = null } = this.params;
    const ambient = fill ? irradiance.mul(1 / Math.PI).mul(fill) : irradiance.mul(1 / Math.PI);
    reflectedLight.indirectDiffuse.addAssign(ambient.add(sky).mul(diffuseColor.rgb).mul(ambientOcclusion));
  }
}

export class BladeMaterial extends THREE.MeshStandardNodeMaterial {
  thin: BladeGrassParams;
  constructor(thin: BladeGrassParams = { transmit: vec3(0), wrap: 0.2, sky: vec3(0) }, parameters?: THREE.MeshStandardNodeMaterialParameters) {
    super(parameters);
    this.thin = thin;
  }
  override setupEnvironment() {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return null as any;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  override setupLightingModel(): any {
    return new BladeLightingModel(this.thin);
  }
}

// ---- Shared Golden Line rolling wind field (128m + 32m gusts + swell) ----
export const goldenWind = {
  dir: globalUniform(new THREE.Vector2(0.84, 0.54).normalize()),
  time: globalUniform(0),
  strength: globalUniform(0.65),
};

export function updateGoldenWind(dt: number, windMps = 4.5, windAzRad = 0.55): void {
  goldenWind.time.value += Math.max(0, Math.min(0.1, dt));
  goldenWind.dir.value.set(Math.sin(windAzRad), Math.cos(windAzRad)).normalize();
  goldenWind.strength.value = Math.max(0.25, Math.min(1.85, 0.32 + windMps * 0.095));
}

/** Multi-scale rolling wind gust in 0..1 at world xz (adapted from golden-line vegetation/shading.js). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function goldenGustAt(xz: any) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const noise: any = texture(getGoldenTextures().noise);
  const drift = goldenWind.dir.mul(goldenWind.time);
  const a = noise.sample(xz.sub(drift.mul(4.8)).div(128.0)).g;
  const b = noise.sample(xz.sub(drift.mul(7.0)).div(32.0).add(vec2(0.37, 0.61))).g;
  return clamp(a.mul(0.72).add(b.mul(0.28)).sub(0.33).mul(2.4), 0.0, 1.0);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function goldenSwellAt(xz: any, phase: any = float(0)) {
  return sin(dot(xz, goldenWind.dir).mul(0.36).sub(goldenWind.time.mul(2.3)).add(phase));
}
