/**
 * RacingWorld.ts — Zero-allocation, data-oriented racing world container for Open-Grid.
 *
 * Splits the world into two GPU-friendly tiers:
 *   1. STATIC WORLD (road/track, city skyline, barriers, streetlamps):
 *      Packed once into flat typed arrays and uploaded to the GPU ONCE at load time
 *      (0 bytes/frame CPU upload during gameplay).
 *   2. DYNAMIC RACING ENTITIES (player + rival/traffic vehicles, 4 articulated wheels each,
 *      dynamic headlight/brake/streetlamp lights, underbody contact-shadow OBBs):
 *      Pre-allocated flat SoA buffers updated in place with zero heap allocations per frame.
 */
import { Matrix4, Quaternion, Vector3, type Vec3Tuple } from './Math.ts';
import type { ParsedOgMesh } from './MeshletAsset.ts';
import { ATMOSPHERE_PRESETS, LEGACY_NIGHT_ATMOSPHERE, type AtmosphereSettings, type TimeOfDayPreset } from './Quality.ts';

export const INSTANCE_STRIDE_FLOATS = 24; // 6 x vec4 = 96 bytes
export const INSTANCE_STRIDE_BYTES = INSTANCE_STRIDE_FLOATS * 4;
export const LIGHT_STRIDE_FLOATS = 16; // 4 x vec4 = 64 bytes
export const CONTACT_SHADOW_STRIDE_FLOATS = 8; // 2 x vec4 = 32 bytes
export const MAX_DYNAMIC_LIGHTS = 256;
export const MAX_AMBIENT_LIGHTS = 224;
export const MAX_CONTACT_SHADOWS = 16;

export const SurfaceKind = {
  StandardPBR: 0,
  RoadDeck: 1,
  CityBuilding: 2,
  CarClearcoat: 3,
  EmissiveLamp: 4,
  WheelAssembly: 5,
  SignAtlas: 6,
  LegacyProp: 7,
} as const;
export type SurfaceKindValue = (typeof SurfaceKind)[keyof typeof SurfaceKind];

export interface MeshAssetHandle {
  readonly id: number;
  readonly parsed: ParsedOgMesh;
  readonly label: string;
}

export interface VehicleWheelLayout {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly steerable: boolean;
}

export interface VehicleSpec {
  readonly bodyAsset: MeshAssetHandle;
  /** Optional wheel mesh; omit for hero GLBs that already include wheels inside the chassis mesh. */
  readonly wheelAsset?: MeshAssetHandle | null;
  readonly wheelLayout?: readonly VehicleWheelLayout[];
  /** Optional Y rotation offset (e.g. Math.PI for Open-Grid hero GLBs facing +Z). */
  readonly bodyYawOffset?: number;
  /** Body linear paint tint multiplied with the mesh's base colour. */
  readonly paintTint?: Vec3Tuple;
  /** Half width & half length in metres for analytical underbody contact shadow. */
  readonly shadowHalfSize?: readonly [number, number];
  /** Emit dynamic headlight spotlights (player + closest rivals). */
  readonly emitHeadlights?: boolean;
  /** Emit dynamic red taillight glow on the road. */
  readonly emitTaillight?: boolean;
}

export interface VehiclePose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch?: number;
  roll?: number;
  /** Optional world-space chassis quaternion (overrides Euler pitch/yaw/roll for mesh transform). */
  qx?: number;
  qy?: number;
  qz?: number;
  qw?: number;
  useQuat?: boolean;
  steerAngle?: number;
  wheelSpin?: number;
  speedMs?: number;
  braking?: number; // 0..1
  brakeHeat?: number; // 0..1 glowing ceramic discs
  throttle?: number; // 0..1
  slipRatio?: number; // 0..1 tyre smoke / spray trigger
}

export interface VehicleSlot {
  readonly id: number;
  bodyAsset: MeshAssetHandle;
  wheelAsset: MeshAssetHandle | null;
  readonly wheelLayout: readonly VehicleWheelLayout[];
  bodyYawOffset: number;
  readonly paintTint: [number, number, number];
  readonly shadowHalfSize: [number, number];
  emitHeadlights: boolean;
  emitTaillight: boolean;
  visible: boolean;
  /** Latest pose stored inline for zero-alloc queries (particles, lights, contact shadows). */
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  useQuat: boolean;
  steerAngle: number;
  wheelSpin: number;
  speedMs: number;
  braking: number;
  brakeHeat: number;
  throttle: number;
  slipRatio: number;
}

export interface DynamicPropSpec {
  readonly asset: MeshAssetHandle;
  readonly surfaceKind?: SurfaceKindValue;
  readonly castShadow?: boolean;
  readonly tint?: Vec3Tuple;
  readonly emissiveBoost?: number;
}

export interface DynamicPropSlot {
  readonly id: number;
  asset: MeshAssetHandle;
  surfaceKind: SurfaceKindValue;
  castShadow: boolean;
  visible: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
  sx: number;
  sy: number;
  sz: number;
  readonly tint: [number, number, number];
  emissiveBoost: number;
}

export interface StaticInstanceDesc {
  readonly asset: MeshAssetHandle;
  readonly matrix: Float32Array;
  readonly tint: Vec3Tuple;
  readonly surfaceKind: SurfaceKindValue;
  readonly castShadow: boolean;
  readonly seed: number;
  readonly emissiveBoost?: number;
}

export class RacingCamera {
  fovDeg = 62;
  aspect = 16 / 9;
  near = 0.1;
  readonly position = new Vector3(0, 2, 10);
  readonly target = new Vector3(0, 1, 0);
  readonly up = new Vector3(0, 1, 0);

  readonly viewMatrix = new Matrix4();
  readonly projectionMatrix = new Matrix4();
  readonly viewProjectionMatrix = new Matrix4();
  readonly frustumPlanes = new Float32Array(24);

  setLookAt(
    ex: number,
    ey: number,
    ez: number,
    tx: number,
    ty: number,
    tz: number,
    fovDeg = this.fovDeg,
  ): void {
    this.position.set(ex, ey, ez);
    this.target.set(tx, ty, tz);
    this.fovDeg = fovDeg;
  }

  updateMatrices(): void {
    this.viewMatrix.makeLookAtView(
      [this.position.x, this.position.y, this.position.z],
      [this.target.x, this.target.y, this.target.z],
      [this.up.x, this.up.y, this.up.z],
    );
    this.projectionMatrix.makePerspectiveReversedZ((this.fovDeg * Math.PI) / 180, this.aspect, this.near);
    this.viewProjectionMatrix.multiplyMatrices(this.projectionMatrix, this.viewMatrix);
    this.viewProjectionMatrix.extractFrustumPlanes(this.frustumPlanes, 0);
  }
}

export const DEFAULT_WHEEL_LAYOUT: readonly VehicleWheelLayout[] = [
  { x: -0.92, y: 0.34, z: -1.36, steerable: true },
  { x: 0.92, y: 0.34, z: -1.36, steerable: true },
  { x: -0.94, y: 0.34, z: 1.38, steerable: false },
  { x: 0.94, y: 0.34, z: 1.38, steerable: false },
];

export class RacingWorld {
  atmosphere: AtmosphereSettings = ATMOSPHERE_PRESETS.night;
  legacyParity = false;
  rainIntensity = ATMOSPHERE_PRESETS.night.rainIntensity;
  wetness = ATMOSPHERE_PRESETS.night.wetness;
  readonly shadowFocus = new Vector3(0, 0, 0);
  playerVehicleId = 0;

  // Static world storage (built once at track/city load -> uploaded ONCE to GPU!)
  readonly staticInstances: StaticInstanceDesc[] = [];
  staticVersion = 1;

  // Dynamic racing vehicles (player + rivals)
  readonly vehicles: VehicleSlot[] = [];
  // Dynamic pooled props (traffic cars, pedestrians, moving gates) updated in-place with 0 allocs
  readonly dynamicProps: DynamicPropSlot[] = [];
  dynamicTopologyVersion = 1;

  // Rolling streetlamp/neon/strobe light positions (flat [x, y, z, r, g, b, intensity, range] per slot)
  readonly ambientPointLights = new Float32Array(MAX_AMBIENT_LIGHTS * 8);
  ambientPointLightCount = 0;

  // Scratch math objects reused across pose packing (0 GC allocations)
  private readonly tmpMat = new Matrix4();
  private readonly tmpWheelMat = new Matrix4();
  private readonly tmpFinalMat = new Matrix4();
  private readonly tmpPos = new Vector3();
  private readonly tmpQuat = new Quaternion();
  private readonly tmpScale = new Vector3(1, 1, 1);

  setTimeOfDay(preset: TimeOfDayPreset): void {
    const a = preset === 'night' && this.legacyParity ? LEGACY_NIGHT_ATMOSPHERE : ATMOSPHERE_PRESETS[preset];
    this.atmosphere = a;
    this.wetness = a.wetness;
    this.rainIntensity = a.rainIntensity;
  }

  /** Adds a static world instance (building, road deck, barrier, streetlamp). Upload happens once. */
  addStaticInstance(
    asset: MeshAssetHandle,
    matrix: Matrix4,
    tint: Vec3Tuple = [1, 1, 1],
    surfaceKind: SurfaceKindValue = SurfaceKind.StandardPBR,
    castShadow = true,
    seed = this.staticInstances.length + 1,
    emissiveBoost = 1.0,
  ): number {
    const idx = this.staticInstances.length;
    this.staticInstances.push({
      asset,
      matrix: new Float32Array(matrix.elements),
      tint,
      surfaceKind,
      castShadow,
      seed,
      emissiveBoost,
    });
    this.staticVersion++;
    return idx;
  }

  clearStaticWorld(): void {
    this.staticInstances.length = 0;
    this.staticVersion++;
  }

  /** Registers a dynamic racing vehicle (player or rival) and returns its integer handle. */
  addVehicle(spec: VehicleSpec): number {
    const id = this.vehicles.length;
    const tint = spec.paintTint ?? [1, 1, 1];
    const shadowHalf = spec.shadowHalfSize ?? [1.18, 2.48];
    this.vehicles.push({
      id,
      bodyAsset: spec.bodyAsset,
      wheelAsset: spec.wheelAsset ?? null,
      wheelLayout: spec.wheelAsset ? (spec.wheelLayout ?? DEFAULT_WHEEL_LAYOUT) : [],
      bodyYawOffset: spec.bodyYawOffset ?? 0,
      paintTint: [tint[0], tint[1], tint[2]],
      shadowHalfSize: [shadowHalf[0], shadowHalf[1]],
      emitHeadlights: spec.emitHeadlights ?? false,
      emitTaillight: spec.emitTaillight ?? true,
      visible: true,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      pitch: 0,
      roll: 0,
      qx: 0,
      qy: 0,
      qz: 0,
      qw: 1,
      useQuat: false,
      steerAngle: 0,
      wheelSpin: 0,
      speedMs: 0,
      braking: 0,
      brakeHeat: 0,
      throttle: 0,
      slipRatio: 0,
    });
    this.dynamicTopologyVersion++;
    return id;
  }

  /** Replaces a vehicle's body asset (e.g. live `.ogmesh` swap) without reallocating slots. */
  swapVehicleBody(
    vehicleId: number,
    newAsset: MeshAssetHandle,
    hideSeparateWheels: boolean,
    bodyYawOffset = Math.PI,
  ): void {
    const v = this.vehicles[vehicleId];
    if (!v) return;
    v.bodyAsset = newAsset;
    v.bodyYawOffset = bodyYawOffset;
    if (hideSeparateWheels) {
      v.wheelAsset = null;
    }
    this.dynamicTopologyVersion++;
  }

  /** Allocation-free per-frame pose update for any racing vehicle. */
  setVehiclePose(vehicleId: number, pose: VehiclePose): void {
    const v = this.vehicles[vehicleId];
    if (!v) return;
    v.x = pose.x;
    v.y = pose.y;
    v.z = pose.z;
    v.yaw = pose.yaw;
    v.pitch = pose.pitch ?? 0;
    v.roll = pose.roll ?? 0;
    v.useQuat = pose.useQuat ?? false;
    if (v.useQuat) {
      v.qx = pose.qx ?? 0;
      v.qy = pose.qy ?? 0;
      v.qz = pose.qz ?? 0;
      v.qw = pose.qw ?? 1;
    }
    v.steerAngle = pose.steerAngle ?? 0;
    v.wheelSpin = pose.wheelSpin ?? 0;
    v.speedMs = pose.speedMs ?? 0;
    v.braking = pose.braking ?? 0;
    v.brakeHeat = pose.brakeHeat ?? 0;
    v.throttle = pose.throttle ?? 0;
    v.slipRatio = pose.slipRatio ?? 0;
  }

  /** Registers a pooled dynamic prop (traffic vehicle, pedestrian, animated barrier). */
  addDynamicProp(spec: DynamicPropSpec): number {
    const id = this.dynamicProps.length;
    const tint = spec.tint ?? [1, 1, 1];
    this.dynamicProps.push({
      id,
      asset: spec.asset,
      surfaceKind: spec.surfaceKind ?? SurfaceKind.StandardPBR,
      castShadow: spec.castShadow ?? true,
      visible: false,
      x: 0,
      y: -1000,
      z: 0,
      yaw: 0,
      sx: 0,
      sy: 0,
      sz: 0,
      tint: [tint[0], tint[1], tint[2]],
      emissiveBoost: spec.emissiveBoost ?? 1.0,
    });
    this.dynamicTopologyVersion++;
    return id;
  }

  /** Allocation-free per-frame pose update for a pooled dynamic prop. */
  setDynamicPropPose(
    propId: number,
    x: number,
    y: number,
    z: number,
    yaw: number,
    sx = 1,
    sy = 1,
    sz = 1,
    visible = true,
    tintR?: number,
    tintG?: number,
    tintB?: number,
    emissiveBoost?: number,
  ): void {
    const p = this.dynamicProps[propId];
    if (!p) return;
    p.visible = visible;
    p.x = x;
    p.y = y;
    p.z = z;
    p.yaw = yaw;
    p.sx = visible ? sx : 0;
    p.sy = visible ? sy : 0;
    p.sz = visible ? sz : 0;
    if (tintR !== undefined) p.tint[0] = tintR;
    if (tintG !== undefined) p.tint[1] = tintG;
    if (tintB !== undefined) p.tint[2] = tintB;
    if (emissiveBoost !== undefined) p.emissiveBoost = emissiveBoost;
  }

  clearDynamicProps(): void {
    this.dynamicProps.length = 0;
    this.dynamicTopologyVersion++;
  }

  /** Sets a pooled ambient/streetlamp/neon point light slot (0..223) with zero allocations. */
  setAmbientPointLight(
    slot: number,
    x: number,
    y: number,
    z: number,
    r: number,
    g: number,
    b: number,
    intensity: number,
    range: number,
  ): void {
    if (slot < 0 || slot >= MAX_AMBIENT_LIGHTS) return;
    const o = slot * 8;
    this.ambientPointLights[o] = x;
    this.ambientPointLights[o + 1] = y;
    this.ambientPointLights[o + 2] = z;
    this.ambientPointLights[o + 3] = r;
    this.ambientPointLights[o + 4] = g;
    this.ambientPointLights[o + 5] = b;
    this.ambientPointLights[o + 6] = intensity;
    this.ambientPointLights[o + 7] = range;
    if (slot + 1 > this.ambientPointLightCount) this.ambientPointLightCount = slot + 1;
  }

  /** Counts how many dynamic GPU instance records the current vehicles + props require. */
  countDynamicInstances(): number {
    let n = 0;
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      n += 1 + (v.wheelAsset ? v.wheelLayout.length : 0);
    }
    n += this.dynamicProps.length;
    return n;
  }

  /**
   * Writes all dynamic vehicle + wheel GPU InstanceRecords directly into `out` starting at
   * `baseInstanceIndex`, with zero allocations.
   */
  packDynamicInstances(
    out: Float32Array,
    baseInstanceIndex: number,
    getMaterialBase: (assetId: number) => number,
  ): number {
    let cursor = baseInstanceIndex;
    const writeMat = (
      idx: number,
      e: Float32Array,
      tintR: number,
      tintG: number,
      tintB: number,
      kind: number,
      emissiveBoost: number,
      castShadow: number,
      seed: number,
      matBase: number,
      speedNorm: number,
      brakeHeat: number,
    ): void => {
      const o = idx * INSTANCE_STRIDE_FLOATS;
      const sx = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
      const sy = e[4] * e[4] + e[5] * e[5] + e[6] * e[6];
      const sz = e[8] * e[8] + e[9] * e[9] + e[10] * e[10];
      const maxS = Math.sqrt(Math.max(sx, sy, sz));
      out[o] = e[0];
      out[o + 1] = e[1];
      out[o + 2] = e[2];
      out[o + 3] = speedNorm; // packed in col0.w for wheel motion blur!
      out[o + 4] = e[4];
      out[o + 5] = e[5];
      out[o + 6] = e[6];
      out[o + 7] = brakeHeat; // packed in col1.w for ceramic brake rotor glow!
      out[o + 8] = e[8];
      out[o + 9] = e[9];
      out[o + 10] = e[10];
      out[o + 11] = 0;
      out[o + 12] = e[12];
      out[o + 13] = e[13];
      out[o + 14] = e[14];
      out[o + 15] = maxS;
      out[o + 16] = tintR;
      out[o + 17] = tintG;
      out[o + 18] = tintB;
      out[o + 19] = kind;
      out[o + 20] = emissiveBoost;
      out[o + 21] = castShadow;
      out[o + 22] = seed;
      out[o + 23] = matBase;
    };

    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      // Vehicle root transform (exact quaternion from physics engine, or Euler pitch/yaw/roll)
      this.tmpPos.set(v.x, v.y, v.z);
      if (v.useQuat) {
        this.tmpQuat.set(v.qx, v.qy, v.qz, v.qw);
      } else {
        this.tmpQuat.setFromEuler({ x: v.pitch, y: v.yaw, z: v.roll, order: 'YXZ' } as never);
      }
      this.tmpScale.set(v.visible ? 1 : 0, v.visible ? 1 : 0, v.visible ? 1 : 0);
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);

      // Apply optional bodyYawOffset (e.g. PI for hero GLBs facing +Z under -Z convention)
      if (Math.abs(v.bodyYawOffset) > 1e-4) {
        this.tmpPos.set(0, 0, 0);
        this.tmpQuat.setFromEuler({ x: 0, y: v.bodyYawOffset, z: 0, order: 'YXZ' } as never);
        this.tmpScale.set(1, 1, 1);
        this.tmpWheelMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.tmpFinalMat.multiplyMatrices(this.tmpMat, this.tmpWheelMat);
      } else {
        this.tmpFinalMat.copy(this.tmpMat);
      }

      const emissiveBoost = 1.0 + v.braking * 1.45;
      const speedNorm = Math.min(Math.abs(v.speedMs) / 60, 1.0);
      writeMat(
        cursor++,
        this.tmpFinalMat.elements,
        v.paintTint[0],
        v.paintTint[1],
        v.paintTint[2],
        SurfaceKind.CarClearcoat,
        emissiveBoost,
        v.visible ? 1 : 0,
        10000 + v.id,
        getMaterialBase(v.bodyAsset.id),
        speedNorm,
        v.brakeHeat,
      );

      if (v.wheelAsset) {
        const wheelMatBase = getMaterialBase(v.wheelAsset.id);
        this.tmpScale.set(1, 1, 1);
        for (let w = 0; w < v.wheelLayout.length; w++) {
          const wl = v.wheelLayout[w];
          this.tmpPos.set(wl.x, wl.y, wl.z);
          this.tmpQuat.setFromEuler({
            x: -v.wheelSpin,
            y: wl.steerable ? v.steerAngle : 0,
            z: 0,
            order: 'YXZ',
          } as never);
          this.tmpWheelMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
          this.tmpFinalMat.multiplyMatrices(this.tmpMat, this.tmpWheelMat);
          writeMat(
            cursor++,
            this.tmpFinalMat.elements,
            1,
            1,
            1,
            SurfaceKind.WheelAssembly,
            1.0,
            v.visible ? 1 : 0,
            20000 + v.id * 8 + w,
            wheelMatBase,
            speedNorm,
            v.brakeHeat,
          );
        }
      }
    }

    // Dynamic pooled props (traffic cars, pedestrians, moving street props)
    for (let i = 0; i < this.dynamicProps.length; i++) {
      const p = this.dynamicProps[i];
      if (!p.visible) {
        this.tmpPos.set(0, -1000, 0);
        this.tmpQuat.set(0, 0, 0, 1);
        this.tmpScale.set(0, 0, 0);
      } else {
        this.tmpPos.set(p.x, p.y, p.z);
        const half = p.yaw * 0.5;
        this.tmpQuat.set(0, Math.sin(half), 0, Math.cos(half));
        this.tmpScale.set(p.sx, p.sy, p.sz);
      }
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      writeMat(
        cursor++,
        this.tmpMat.elements,
        p.tint[0],
        p.tint[1],
        p.tint[2],
        p.surfaceKind,
        p.emissiveBoost,
        p.visible && p.castShadow ? 1 : 0,
        30000 + p.id,
        getMaterialBase(p.asset.id),
        0,
        0,
      );
    }
    return cursor - baseInstanceIndex;
  }

  /**
   * Packs analytical underbody contact-shadow OBBs for up to 16 vehicles into `out` (8 floats each):
   *   vec4(centerX, centerZ, cosYaw, sinYaw)
   *   vec4(halfW, halfL, groundY, strength)
   */
  packContactShadows(out: Float32Array): number {
    const count = Math.min(this.vehicles.length, MAX_CONTACT_SHADOWS);
    out.fill(0);
    for (let i = 0; i < count; i++) {
      const v = this.vehicles[i];
      if (!v.visible) continue;
      const o = i * CONTACT_SHADOW_STRIDE_FLOATS;
      out[o] = v.x;
      out[o + 1] = v.z;
      out[o + 2] = Math.cos(v.yaw);
      out[o + 3] = Math.sin(v.yaw);
      out[o + 4] = v.shadowHalfSize[0];
      out[o + 5] = v.shadowHalfSize[1];
      out[o + 6] = v.y;
      out[o + 7] = 0.88;
    }
    return count;
  }

  /**
   * Packs dynamic lights (player headlights + rival headlights/taillights + pooled streetlamps)
   * directly into the GPU light buffer with zero allocations.
   */
  packDynamicLights(out: Float32Array, maxLights: number): number {
    out.fill(0);
    const limit = Math.min(maxLights, MAX_DYNAMIC_LIGHTS);
    const night = this.atmosphere.nightFactor;
    let count = 0;

    let shadowSlotsAssigned = 0;

    const pushSpot = (
      x: number,
      y: number,
      z: number,
      dx: number,
      dy: number,
      dz: number,
      r: number,
      g: number,
      b: number,
      intensity: number,
      range: number,
      outerCos: number,
      innerCos: number,
      castLocalShadow = false,
    ): void => {
      if (count >= limit || intensity <= 0.01) return;
      const dl = Math.hypot(dx, dy, dz) || 1;
      const o = count * LIGHT_STRIDE_FLOATS;
      out[o] = x;
      out[o + 1] = y;
      out[o + 2] = z;
      out[o + 3] = range;
      out[o + 4] = r;
      out[o + 5] = g;
      out[o + 6] = b;
      out[o + 7] = intensity;
      out[o + 8] = dx / dl;
      out[o + 9] = dy / dl;
      out[o + 10] = dz / dl;
      out[o + 11] = outerCos;
      out[o + 12] = innerCos;
      out[o + 13] = 1.6;
      out[o + 14] = castLocalShadow && shadowSlotsAssigned < 4 ? shadowSlotsAssigned++ : -1;
      out[o + 15] = 0;
      count++;
    };

    const pushPoint = (
      x: number,
      y: number,
      z: number,
      r: number,
      g: number,
      b: number,
      intensity: number,
      range: number,
    ): void => {
      if (count >= limit || intensity <= 0.01) return;
      const o = count * LIGHT_STRIDE_FLOATS;
      out[o] = x;
      out[o + 1] = y;
      out[o + 2] = z;
      out[o + 3] = range;
      out[o + 4] = r;
      out[o + 5] = g;
      out[o + 6] = b;
      out[o + 7] = intensity;
      out[o + 8] = 0;
      out[o + 9] = -1;
      out[o + 10] = 0;
      out[o + 11] = -2.0; // point light sentinel
      out[o + 12] = -2.0;
      out[o + 13] = 2.0;
      out[o + 14] = -1;
      out[o + 15] = 0;
      count++;
    };

    // 1. Player & headlight-emitting vehicles first (top 4 headlights claim MegaLights shadow atlas slots)
    for (let i = 0; i < this.vehicles.length && count < limit; i++) {
      const v = this.vehicles[i];
      if (!v.visible) continue;
      const fx = -Math.sin(v.yaw);
      const fz = -Math.cos(v.yaw);
      const rx = Math.cos(v.yaw);
      const rz = -Math.sin(v.yaw);

      if (v.emitHeadlights) {
        const hlInt = (i === this.playerVehicleId ? (this.legacyParity ? 52 : 82) : (this.legacyParity ? 28 : 48)) * Math.max(night, 0.08);
        const range = i === this.playerVehicleId ? (this.legacyParity ? 80 : 95) : 58;
        const bx = v.x + fx * 2.18;
        const bz = v.z + fz * 2.18;
        const wantShadow = shadowSlotsAssigned < 4;
        pushSpot(bx - rx * 0.66, v.y + 0.56, bz - rz * 0.66, fx - rx * 0.04, -0.025, fz - rz * 0.04, 1.0, 0.94, 0.84, hlInt, range, 0.82, 0.93, wantShadow);
        pushSpot(bx + rx * 0.66, v.y + 0.56, bz + rz * 0.66, fx + rx * 0.04, -0.025, fz + rz * 0.04, 1.0, 0.94, 0.84, hlInt, range, 0.82, 0.93, wantShadow);
      }
      if (v.emitTaillight) {
        if (this.legacyParity) {
          // Restrained legacy brake glow placed behind rear bumper (never soaks the license plate or pools neon red)
          const tlInt = (0.85 + v.braking * 5.5) * Math.max(night, 0.22);
          pushPoint(v.x - fx * 2.85, v.y + 0.58, v.z - fz * 2.85, 1.0, 0.06, 0.03, tlInt, 6.2);
        } else {
          const tlInt = (11 + v.braking * 20) * Math.max(night, 0.22);
          pushPoint(v.x - fx * 2.48, v.y + 0.68, v.z - fz * 2.48, 1.0, 0.05, 0.02, tlInt, 13);
        }
      }
    }

    // 2. Pooled streetlamps fill remaining dynamic light budget
    for (let i = 0; i < this.ambientPointLightCount && count < limit; i++) {
      const o = i * 8;
      pushPoint(
        this.ambientPointLights[o],
        this.ambientPointLights[o + 1],
        this.ambientPointLights[o + 2],
        this.ambientPointLights[o + 3],
        this.ambientPointLights[o + 4],
        this.ambientPointLights[o + 5],
        this.ambientPointLights[o + 6],
        this.ambientPointLights[o + 7],
      );
    }

    return count;
  }
}
