/**
 * SceneGraph.ts — Three.js-inspired scene graph, materials, lights, and cameras
 * backed by the Open-Grid GPU-driven meshlet renderer.
 *
 * Designed so gameplay code can author hierarchies (`Scene`, `Group`, `Mesh`, `InstancedMesh`,
 * `PerspectiveCamera`, `MeshPhysicalMaterial`, `SpotLight`, `DirectionalLight`) with zero
 * runtime dependencies and zero per-draw CPU overhead.
 */
import { Color, Euler, Matrix4, Quaternion, Vector3, type Vec3Tuple } from './Math.ts';
import type { ParsedOgMesh } from './MeshletAsset.ts';
import { ATMOSPHERE_PRESETS, type AtmosphereSettings, type TimeOfDayPreset } from './Quality.ts';

let nextObjectId = 1;

export class Object3D {
  readonly id = nextObjectId++;
  name = '';
  parent: Object3D | null = null;
  readonly children: Object3D[] = [];

  readonly position = new Vector3(0, 0, 0);
  readonly rotation = new Euler(0, 0, 0, 'YXZ');
  readonly quaternion = new Quaternion(0, 0, 0, 1);
  readonly scale = new Vector3(1, 1, 1);

  /** When true, `updateMatrix()` syncs `quaternion` from `rotation` before composing `matrix`. */
  useEuler = true;
  matrixAutoUpdate = true;
  visible = true;
  castShadow = true;
  receiveShadow = true;

  readonly matrix = new Matrix4();
  readonly matrixWorld = new Matrix4();

  add(...objects: Object3D[]): this {
    for (const child of objects) {
      if (child === this) continue;
      if (child.parent) child.parent.remove(child);
      child.parent = this;
      this.children.push(child);
    }
    return this;
  }

  remove(...objects: Object3D[]): this {
    for (const child of objects) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parent = null;
      }
    }
    return this;
  }

  updateMatrix(): void {
    if (this.useEuler) {
      this.quaternion.setFromEuler(this.rotation);
    }
    this.matrix.compose(this.position, this.quaternion, this.scale);
  }

  updateMatrixWorld(force = false): void {
    if (this.matrixAutoUpdate) this.updateMatrix();
    if (this.parent === null) {
      this.matrixWorld.copy(this.matrix);
    } else {
      this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
    }
    for (let i = 0; i < this.children.length; i++) {
      this.children[i].updateMatrixWorld(force);
    }
  }

  traverse(visitor: (node: Object3D) => void): void {
    visitor(this);
    for (let i = 0; i < this.children.length; i++) {
      this.children[i].traverse(visitor);
    }
  }

  traverseVisible(visitor: (node: Object3D) => void): void {
    if (!this.visible) return;
    visitor(this);
    for (let i = 0; i < this.children.length; i++) {
      this.children[i].traverseVisible(visitor);
    }
  }
}

export class Group extends Object3D {
  readonly isGroup = true;
}

export class PerspectiveCamera extends Object3D {
  readonly isPerspectiveCamera = true;
  fov: number;
  aspect: number;
  near: number;
  readonly target = new Vector3(0, 0, -1);
  readonly up = new Vector3(0, 1, 0);

  readonly matrixWorldInverse = new Matrix4();
  readonly projectionMatrix = new Matrix4();
  readonly viewProjectionMatrix = new Matrix4();
  readonly frustumPlanes = new Float32Array(24);

  constructor(fovDeg = 60, aspect = 16 / 9, near = 0.1) {
    super();
    this.fov = fovDeg;
    this.aspect = aspect;
    this.near = near;
    this.updateProjectionMatrix();
  }

  lookAt(x: number | Vector3, y = 0, z = 0): void {
    if (x instanceof Vector3) {
      this.target.copy(x);
    } else {
      this.target.set(x, y, z);
    }
  }

  updateProjectionMatrix(): void {
    const fovRad = (this.fov * Math.PI) / 180;
    this.projectionMatrix.makePerspectiveReversedZ(fovRad, this.aspect, this.near);
  }

  updateCameraMatrices(): void {
    const eye: Vec3Tuple = [this.position.x, this.position.y, this.position.z];
    const tgt: Vec3Tuple = [this.target.x, this.target.y, this.target.z];
    const up: Vec3Tuple = [this.up.x, this.up.y, this.up.z];
    this.matrixWorldInverse.makeLookAtView(eye, tgt, up);
    this.updateProjectionMatrix();
    this.viewProjectionMatrix.multiplyMatrices(this.projectionMatrix, this.matrixWorldInverse);
    this.viewProjectionMatrix.extractFrustumPlanes(this.frustumPlanes, 0);
  }
}

// --------------------------------------------------------------------------- Materials
/** Procedural surface shading mode interpreted by `meshlet_pbr.wgsl`. */
export const SurfaceKind = {
  StandardPBR: 0,
  RoadDeck: 1,
  CityBuilding: 2,
  CarClearcoat: 3,
  EmissiveLamp: 4,
} as const;
export type SurfaceKindValue = (typeof SurfaceKind)[keyof typeof SurfaceKind];

export interface StandardMaterialParams {
  color?: number | Color;
  metalness?: number;
  roughness?: number;
  emissive?: number | Color;
  emissiveIntensity?: number;
  surfaceKind?: SurfaceKindValue;
}

export class MeshStandardMaterial {
  readonly color: Color;
  metalness: number;
  roughness: number;
  readonly emissive: Color;
  emissiveIntensity: number;
  surfaceKind: SurfaceKindValue;

  constructor(params: StandardMaterialParams = {}) {
    this.color = params.color instanceof Color ? params.color.clone() : new Color(params.color ?? 0xffffff);
    this.metalness = params.metalness ?? 0.0;
    this.roughness = params.roughness ?? 0.65;
    this.emissive = params.emissive instanceof Color ? params.emissive.clone() : new Color(params.emissive ?? 0x000000);
    this.emissiveIntensity = params.emissiveIntensity ?? 0.0;
    this.surfaceKind = params.surfaceKind ?? SurfaceKind.StandardPBR;
  }
}

export interface PhysicalMaterialParams extends StandardMaterialParams {
  clearcoat?: number;
  clearcoatRoughness?: number;
  ior?: number;
  envMapIntensity?: number;
}

export class MeshPhysicalMaterial extends MeshStandardMaterial {
  clearcoat: number;
  clearcoatRoughness: number;
  ior: number;
  envMapIntensity: number;

  constructor(params: PhysicalMaterialParams = {}) {
    super(params);
    this.clearcoat = params.clearcoat ?? 0.0;
    this.clearcoatRoughness = params.clearcoatRoughness ?? 0.08;
    this.ior = params.ior ?? 1.5;
    this.envMapIntensity = params.envMapIntensity ?? 1.0;
  }
}

// --------------------------------------------------------------------------- Lights & Fog
export class Light extends Object3D {
  readonly color: Color;
  intensity: number;

  constructor(color: number | Color = 0xffffff, intensity = 1) {
    super();
    this.color = color instanceof Color ? color.clone() : new Color(color);
    this.intensity = intensity;
    this.castShadow = false;
  }
}

export class DirectionalLight extends Light {
  readonly isDirectionalLight = true;
  readonly target = new Object3D();

  constructor(color: number | Color = 0xffffff, intensity = 1) {
    super(color, intensity);
    this.castShadow = true;
  }
}

export class HemisphereLight extends Light {
  readonly isHemisphereLight = true;
  readonly groundColor: Color;

  constructor(skyColor: number | Color = 0x80a8ff, groundColor: number | Color = 0x1a1e2e, intensity = 1) {
    super(skyColor, intensity);
    this.groundColor = groundColor instanceof Color ? groundColor.clone() : new Color(groundColor);
  }
}

export class PointLight extends Light {
  readonly isPointLight = true;
  distance: number;
  decay: number;

  constructor(color: number | Color = 0xffffff, intensity = 1, distance = 35, decay = 2) {
    super(color, intensity);
    this.distance = distance;
    this.decay = decay;
  }
}

export class SpotLight extends Light {
  readonly isSpotLight = true;
  readonly target = new Object3D();
  distance: number;
  angle: number;
  penumbra: number;
  decay: number;

  constructor(
    color: number | Color = 0xffffff,
    intensity = 1,
    distance = 80,
    angle = Math.PI / 5,
    penumbra = 0.45,
    decay = 1.6,
  ) {
    super(color, intensity);
    this.distance = distance;
    this.angle = angle;
    this.penumbra = penumbra;
    this.decay = decay;
  }
}

export class FogExp2 {
  readonly color: Color;
  density: number;

  constructor(color: number | Color = 0x060b1c, density = 0.0011) {
    this.color = color instanceof Color ? color.clone() : new Color(color);
    this.density = density;
  }
}

// --------------------------------------------------------------------------- Mesh & InstancedMesh
export interface MeshAssetHandle {
  readonly id: number;
  readonly parsed: ParsedOgMesh;
  readonly label: string;
}

export class Mesh extends Object3D {
  readonly isMesh = true;
  asset: MeshAssetHandle;
  material: MeshPhysicalMaterial | MeshStandardMaterial | null;
  /** Optional per-object tint multiplied with the `.ogmesh` material colour (default white). */
  readonly tint = new Color(1, 1, 1);
  /** Optional override for procedural surface shader kind (-1 uses asset/material default). */
  surfaceKindOverride: number;
  /** Emissive boost scalar for dynamic car brake lights / indicators. */
  emissiveBoost = 1.0;

  constructor(asset: MeshAssetHandle, material: MeshPhysicalMaterial | MeshStandardMaterial | null = null) {
    super();
    this.asset = asset;
    this.material = material;
    this.surfaceKindOverride = material ? material.surfaceKind : -1;
  }
}

export class InstancedMesh extends Object3D {
  readonly isInstancedMesh = true;
  readonly asset: MeshAssetHandle;
  readonly maxCount: number;
  count: number;
  material: MeshPhysicalMaterial | MeshStandardMaterial | null;

  /** Packed per-instance transforms (16 floats each). */
  readonly instanceMatrices: Float32Array;
  /** Packed per-instance linear tint + surface kind (4 floats each: r, g, b, kind). */
  readonly instanceColorKinds: Float32Array;
  /** Packed per-instance world-space bounding spheres (4 floats each: cx, cy, cz, r) or 0 radius for auto. */
  readonly instanceBounds: Float32Array;
  /** Version counter bumped whenever instance buffers change so the renderer only re-uploads on mutation. */
  version = 1;

  constructor(
    asset: MeshAssetHandle,
    maxCount: number,
    material: MeshPhysicalMaterial | MeshStandardMaterial | null = null,
  ) {
    super();
    this.asset = asset;
    this.maxCount = maxCount;
    this.count = 0;
    this.material = material;
    this.instanceMatrices = new Float32Array(maxCount * 16);
    this.instanceColorKinds = new Float32Array(maxCount * 4);
    this.instanceBounds = new Float32Array(maxCount * 4);
    const defaultKind = material ? material.surfaceKind : SurfaceKind.StandardPBR;
    for (let i = 0; i < maxCount; i++) {
      const m = i * 16;
      this.instanceMatrices[m] = 1;
      this.instanceMatrices[m + 5] = 1;
      this.instanceMatrices[m + 10] = 1;
      this.instanceMatrices[m + 15] = 1;
      const c = i * 4;
      this.instanceColorKinds[c] = 1;
      this.instanceColorKinds[c + 1] = 1;
      this.instanceColorKinds[c + 2] = 1;
      this.instanceColorKinds[c + 3] = defaultKind;
    }
  }

  setMatrixAt(index: number, matrix: Matrix4): void {
    if (index < 0 || index >= this.maxCount) return;
    this.instanceMatrices.set(matrix.elements, index * 16);
  }

  setColorAt(index: number, color: Color | Vec3Tuple): void {
    if (index < 0 || index >= this.maxCount) return;
    const o = index * 4;
    if (color instanceof Color) {
      this.instanceColorKinds[o] = color.r;
      this.instanceColorKinds[o + 1] = color.g;
      this.instanceColorKinds[o + 2] = color.b;
    } else {
      this.instanceColorKinds[o] = color[0];
      this.instanceColorKinds[o + 1] = color[1];
      this.instanceColorKinds[o + 2] = color[2];
    }
  }

  setSurfaceKindAt(index: number, kind: SurfaceKindValue): void {
    if (index < 0 || index >= this.maxCount) return;
    this.instanceColorKinds[index * 4 + 3] = kind;
  }

  setBoundsAt(index: number, cx: number, cy: number, cz: number, radius: number): void {
    if (index < 0 || index >= this.maxCount) return;
    const o = index * 4;
    this.instanceBounds[o] = cx;
    this.instanceBounds[o + 1] = cy;
    this.instanceBounds[o + 2] = cz;
    this.instanceBounds[o + 3] = radius;
  }

  markNeedsUpdate(): void {
    this.version++;
  }
}

// --------------------------------------------------------------------------- Scene
export class Scene extends Object3D {
  readonly isScene = true;
  readonly background = new Color(0.008, 0.015, 0.036);
  fog: FogExp2 | null = new FogExp2(new Color(0.008, 0.015, 0.036), 0.00115);
  atmosphere: AtmosphereSettings = ATMOSPHERE_PRESETS.night;
  /** Optional world focus point (e.g. player car position) for texel-snapped CSM cascades. */
  readonly shadowFocus = new Vector3(0, 0, 0);
  /** Car speed in m/s forwarded to speed-reactive post-processing vignette. */
  speedMetersPerSec = 0;

  setTimeOfDay(preset: TimeOfDayPreset): void {
    const a = ATMOSPHERE_PRESETS[preset];
    this.atmosphere = a;
    this.background.setRGB(a.fogColor[0], a.fogColor[1], a.fogColor[2]);
    if (this.fog) {
      this.fog.color.setRGB(a.fogColor[0], a.fogColor[1], a.fogColor[2]);
      this.fog.density = a.fogDensity;
    }
  }
}
