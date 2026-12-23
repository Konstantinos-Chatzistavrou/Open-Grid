// Apache-2.0 - background city traffic in the game: trafficSim.ts moves the cars on the street graph, this draws them. Every car is an instance of one low-poly body and one lights mesh, so the cost is
// two draw calls and about 190 triangles per car however many there are; the rival cars of a race (ai.ts) are different and cost about 28k triangles and a SpotLight each.
// Upload rules (scene/instancing.ts): instance buffers are static and only the used range is re-uploaded, with at least INSTANCE_MIN slots so the matrices live in a vertex buffer.
import * as THREE from 'three/webgpu';
import { instanceSlots } from './scene/instancing';
import { BASE_HEIGHT, BASE_LENGTH, BASE_WIDTH, buildCarBody, buildCarLights, type ShapeArrays } from './trafficCarShape';
import { loadGLTF } from './scene/loaders';
import { pubUrl } from './assetBase';
import { TrafficSim } from './trafficSim';
import type { RoadGraph } from './roadGraph';
import type { PhysicsWorld } from './physics/world';
import { TrafficCollision, type TrafficVfxHooks } from './trafficCollision';
import { SharedDamageVfx, type RoadObstacle } from './vehicleDamage';
import type RAPIER from '@dimforge/rapier3d-compat';

/** 4 verified CC-BY 4.0 sports traffic archetypes + Comrade1280 CC-BY 4.0 everyday passenger & civic vehicle packs. */
const TRAFFIC_MODELS = [
  '/assets/cars/v5/valenza_integrale_traffic.glb',
  '/assets/cars/v5/kaze_kurogane_traffic.glb',
  '/assets/cars/v5/falcorn_hellhound_traffic.glb',
  '/assets/cars/v5/hayate_traffic.glb',
];
const PASSENGER_PACK_URL = '/assets/kit/models/sketchfab_traffic_passenger/model.glb';
const CIVIC_PACK_URL = '/assets/kit/models/sketchfab_traffic_civic/model.glb';
const PASSENGER_BODIES = [
  'Sedan Body',
  'Hatchback Body',
  'SUV Body',
  'Compact Body',
  'Pickup Body',
  'minivan body',
  'Wagon Body',
  'Coupe Body',
];
const CIVIC_VEHICLES = ['taxi', 'postvan', 'ambulance', 'police_sedan'];
const LONDON_BUS_URL = '/assets/kit/models/traffic_london_bus/model.glb';
const HIFI_TRAFFIC_DIST_SQ = 125 * 125;

let trafficGeosP: Promise<(THREE.BufferGeometry | null)[]> | null = null;
let londonBusGeoP: Promise<THREE.BufferGeometry | null> | null = null;

function classifyTrafficVertColor(mat: THREE.Material | undefined): [number, number, number] {
  const name = (mat?.name || '').toLowerCase();
  const std = mat as THREE.MeshStandardMaterial | undefined;
  const col = std?.color;
  const lum = col ? col.r * 0.299 + col.g * 0.587 + col.b * 0.114 : 0.5;
  if (/glass|window|windscreen|windshield|visor/.test(name) || (std && std.transparent && std.opacity < 0.85)) {
    return [0.045, 0.058, 0.078];
  }
  if (/headlight|lamp_front|drl/.test(name)) return [0.95, 0.96, 1.0];
  if (/taillight|brake_light|tail_lamp/.test(name)) return [0.65, 0.04, 0.04];
  if (/paint|carpaint|body|enamel|coat/.test(name)) return [1, 1, 1];
  if (/chrome|alloy|alum|rim|wheel_metal|mirror/.test(name)) return [0.64, 0.67, 0.72];
  if (/tire|tyre|rubber|black|dark|trim|plastic|interior|seat|dash|grille|under|chassis|carbon|brake|caliper|exhaust/.test(name)) {
    return [0.032, 0.033, 0.038];
  }
  // Heuristic for unnamed materials in CC-BY Sketchfab meshes: very dark stays dark trim/tires, mid/bright tints as body paint
  if (lum < 0.14) return [0.035, 0.036, 0.042];
  if (std && std.metalness > 0.75 && std.roughness < 0.3 && lum > 0.55) return [0.64, 0.67, 0.72];
  return [1, 1, 1];
}

function bakeTrafficCarGeometry(
  root: THREE.Object3D,
  extraNodes?: THREE.Object3D[],
  preserveOriginalColors = false,
): THREE.BufferGeometry | null {
  root.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();

  const rawMeshes: { mesh: THREE.Mesh; mat: THREE.Matrix4 }[] = [];
  const rawBox = new THREE.Box3();
  const collect = (obj: THREE.Object3D) => {
    obj.updateMatrixWorld(true);
    obj.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.geometry) return;
      const pos = mesh.geometry.getAttribute('position');
      if (!pos || pos.count === 0) return;
      const wm = mesh.matrixWorld.clone();
      rawMeshes.push({ mesh, mat: wm });
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(wm);
        rawBox.expandByPoint(v);
      }
    });
  };
  collect(root);
  if (extraNodes) for (const en of extraNodes) collect(en);
  if (!rawMeshes.length || rawBox.isEmpty()) return null;

  const rawSize = new THREE.Vector3();
  rawBox.getSize(rawSize);
  // Align car length along +X (traffic forward): if source length is along Z, rotate +90 deg around Y
  const rotY = rawSize.z >= rawSize.x ? new THREE.Matrix4().makeRotationY(Math.PI / 2) : new THREE.Matrix4();
  const m = new THREE.Matrix4();
  const nMat = new THREE.Matrix3();

  const box = new THREE.Box3();
  const meshes: { mesh: THREE.Mesh; mat: THREE.Matrix4 }[] = [];
  for (const rm of rawMeshes) {
    const wm = new THREE.Matrix4().multiplyMatrices(rotY, rm.mat);
    meshes.push({ mesh: rm.mesh, mat: wm });
    const pos = rm.mesh.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(wm);
      box.expandByPoint(v);
    }
  }

  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  if (size.x < 0.1 || size.y < 0.1 || size.z < 0.1) return null;

  // Normalize to BASE_LENGTH x BASE_WIDTH, grounding minY to 0 while keeping authentic car/SUV/van height proportions
  const sx = BASE_LENGTH / size.x;
  const sz = BASE_WIDTH / size.z;
  const sy = Math.min((BASE_HEIGHT * 1.32) / size.y, (sx + sz) * 0.52);

  const outPos: number[] = [];
  const outNrm: number[] = [];
  const outCol: number[] = [];

  for (const { mesh, mat } of meshes) {
    const g = mesh.geometry;
    const pos = g.getAttribute('position');
    const nrm = g.getAttribute('normal');
    const idx = g.getIndex();
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const groups = g.groups.length
      ? g.groups
      : [{ start: 0, count: idx ? idx.count : pos.count, materialIndex: 0 }];
    m.copy(mat);
    nMat.getNormalMatrix(m);

    for (const grp of groups) {
      const mt = mats[grp.materialIndex ?? 0];
      let rgb = classifyTrafficVertColor(mt);
      if (preserveOriginalColors) {
        const std = mt as THREE.MeshStandardMaterial | undefined;
        if (std?.color && rgb[0] === 1 && rgb[1] === 1 && rgb[2] === 1) {
          rgb = [std.color.r, std.color.g, std.color.b];
        }
      }
      const end = grp.start + grp.count;
      for (let k = grp.start; k < end; k++) {
        const vi = idx ? idx.getX(k) : k;
        v.fromBufferAttribute(pos, vi).applyMatrix4(m);
        outPos.push((v.x - center.x) * sx, (v.y - box.min.y) * sy, (v.z - center.z) * sz);
        if (nrm) {
          n.fromBufferAttribute(nrm, vi).applyMatrix3(nMat).normalize();
          outNrm.push(n.x, n.y, n.z);
        } else {
          outNrm.push(0, 1, 0);
        }
        outCol.push(rgb[0], rgb[1], rgb[2]);
      }
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(outNrm, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(outCol, 3));
  out.computeBoundingSphere();
  return out;
}

function extractPackVehicles(scene: THREE.Object3D, names: string[], attachWheels: boolean, preserveColors: boolean): THREE.BufferGeometry[] {
  scene.updateMatrixWorld(true);
  const wheels: { obj: THREE.Object3D; center: THREE.Vector3 }[] = [];
  if (attachWheels) {
    scene.traverse((o) => {
      if (/^wheel_/i.test(o.name)) {
        const b = new THREE.Box3().setFromObject(o);
        if (!b.isEmpty()) wheels.push({ obj: o, center: b.getCenter(new THREE.Vector3()) });
      }
    });
  }
  const out: THREE.BufferGeometry[] = [];
  for (const nm of names) {
    const body = scene.getObjectByName(nm);
    if (!body) continue;
    let extras: THREE.Object3D[] | undefined;
    if (attachWheels && wheels.length) {
      const bb = new THREE.Box3().setFromObject(body);
      const bc = bb.getCenter(new THREE.Vector3());
      const near = wheels
        .map((w) => ({ obj: w.obj, d2: (w.center.x - bc.x) ** 2 + (w.center.z - bc.z) ** 2 }))
        .sort((a, b) => a.d2 - b.d2)
        .slice(0, 4)
        .map((w) => w.obj);
      extras = near;
    }
    const geo = bakeTrafficCarGeometry(body, extras, preserveColors);
    if (geo) out.push(geo);
  }
  return out;
}

function loadTrafficArchetypes(): Promise<(THREE.BufferGeometry | null)[]> {
  if (!trafficGeosP) {
    trafficGeosP = Promise.all([
      loadGLTF(pubUrl(PASSENGER_PACK_URL))
        .then((g) => extractPackVehicles(g.scene, PASSENGER_BODIES, true, false))
        .catch(() => [] as THREE.BufferGeometry[]),
      loadGLTF(pubUrl(CIVIC_PACK_URL))
        .then((g) => extractPackVehicles(g.scene, CIVIC_VEHICLES, false, true))
        .catch(() => [] as THREE.BufferGeometry[]),
      ...TRAFFIC_MODELS.map((rel) =>
        loadGLTF(pubUrl(rel))
          .then((gltf) => {
            const g = bakeTrafficCarGeometry(gltf.scene);
            return g ? [g] : [];
          })
          .catch(() => [] as THREE.BufferGeometry[]),
      ),
    ]).then((groups) => groups.flat());
  }
  return trafficGeosP;
}

/** sRGB paint colours: white, black, silver, graphite, navy, red, green, yellow (a taxi in a big city) */
const PAINT = [0xe8e8ea, 0x15161a, 0x9a9da3, 0x3b3f46, 0x1d2f55, 0x8c1c1c, 0x1f3a2c, 0xd9a413];
const PITCH_SPAN = 0.7;   // fraction of the car's length between the two ground samples that give its pitch

function geometry(a: ShapeArrays): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(a.position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(a.normal, 3));
  g.setAttribute('color', new THREE.BufferAttribute(a.color, 3));
  return g;
}

function loadLondonBusArchetype(): Promise<THREE.BufferGeometry | null> {
  if (!londonBusGeoP) {
    londonBusGeoP = loadGLTF(pubUrl(LONDON_BUS_URL))
      .then((g) => bakeTrafficCarGeometry(g.scene, undefined, true))
      .catch(() => null);
  }
  return londonBusGeoP;
}

export interface CityTrafficOptions {
  graph: RoadGraph;
  /** most cars that will ever be asked for (the top tier): sizes the instance buffers */
  maxCars: number;
  leftHand: boolean;
  /** active city id (enables city-specific vehicles such as London double-decker buses) */
  cityId?: string;
  seed?: number;
  /** ground height under a three.js position (x, z); flat when omitted */
  heightAt?: (x: number, z: number) => number;
  /** the physics world: when given, the cars nearest the player are solid (trafficCollision.ts) */
  physics?: PhysicsWorld;
}

export class CityTraffic {
  readonly sim: TrafficSim;
  readonly group = new THREE.Group();
  /** solid boxes for the nearest cars, or null without a physics world */
  readonly collision: TrafficCollision | null;
  /** CPU time of the last update (ms): the simulation plus writing the instances */
  lastUpdateMs = 0;
  private readonly body: THREE.InstancedMesh;
  /** bodies that throw a sun shadow */
  sunCasters(): THREE.Mesh[] { return this.hifiBodies.length ? this.hifiBodies : [this.body]; }
  private readonly bodyMat: THREE.MeshPhysicalNodeMaterial;
  private readonly hifiBodies: THREE.InstancedMesh[] = [];
  private disposed = false;
  private readonly lights: THREE.InstancedMesh;
  private readonly lightMat: THREE.MeshBasicNodeMaterial;
  private readonly heightAt: (x: number, z: number) => number;
  private readonly slots: number;
  private readonly vfx: SharedDamageVfx | null;
  private readonly vfxPos = new THREE.Vector3();
  private readonly prev = { x: 0, z: 0, set: false };
  private started = false;
  private readonly colors: THREE.Color[] = PAINT.map((h) => new THREE.Color(h));
  private readonly m4 = new THREE.Matrix4();
  private readonly pos = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();
  private readonly scl = new THREE.Vector3();
  private readonly eul = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(scene: THREE.Scene, opt: CityTrafficOptions) {
    this.sim = new TrafficSim(opt.graph, { count: 0, seed: opt.seed ?? 1, leftHand: opt.leftHand });
    this.heightAt = opt.heightAt ?? (() => 0);
    this.vfx = opt.physics ? new SharedDamageVfx(scene) : null;
    const vfxHooks: TrafficVfxHooks | null = this.vfx
      ? {
          emitSparks: (x, y, z, energyKj) => {
            this.vfxPos.set(x, y, z);
            this.vfx!.emitSparks(this.vfxPos, 5 + energyKj * 0.35, Math.min(1.4, 0.6 + energyKj * 0.03));
          },
          emitSmoke: (x, y, z, dark, fire) => {
            this.vfxPos.set(x, y, z);
            this.vfx!.emitHoodSmoke(this.vfxPos, dark);
            if (fire > 0) this.vfx!.emitHoodFire(this.vfxPos, 0.5 + fire * 0.65);
          },
          update: (dt) => this.vfx!.update(dt),
          clear: () => this.vfx!.clear(),
        }
      : null;
    this.collision = opt.physics ? new TrafficCollision(opt.physics, this.sim, this.heightAt, vfxHooks) : null;
    this.slots = instanceSlots(opt.maxCars);
    this.bodyMat = new THREE.MeshPhysicalNodeMaterial({
      vertexColors: true,
      roughness: 0.24,
      metalness: 0.52,
      clearcoat: 0.92,
      clearcoatRoughness: 0.05,
      envMapIntensity: 1.35,
    });
    this.lightMat = new THREE.MeshBasicNodeMaterial({ vertexColors: true });
    this.lightMat.color.setScalar(0.6);
    this.body = this.makeMesh(geometry(buildCarBody()), this.bodyMat);
    this.lights = this.makeMesh(geometry(buildCarLights()), this.lightMat);
    const ic = new THREE.InstancedBufferAttribute(new Float32Array(this.slots * 3), 3);
    ic.setUsage(THREE.StaticDrawUsage);
    this.body.instanceColor = ic;
    this.group.name = 'city-traffic';
    this.group.matrixAutoUpdate = false;
    this.group.add(this.body, this.lights);
    scene.add(this.group);

    // Async load real CC-BY 4.0 everyday & civic traffic vehicles (+ London double-decker bus when in London!)
    const extraP = opt.cityId === 'london' ? loadLondonBusArchetype() : Promise.resolve(null);
    void Promise.all([loadTrafficArchetypes(), extraP]).then(([baseGeos, londonBus]) => {
      if (this.disposed) return;
      const geos = londonBus ? [...baseGeos, londonBus, londonBus] : baseGeos;
      for (let i = 0; i < geos.length; i++) {
        const g = geos[i];
        if (!g) continue;
        const m = this.makeMesh(g, this.bodyMat);
        m.name = `city-traffic-hifi-${i}`;
        m.receiveShadow = true;
        const hic = new THREE.InstancedBufferAttribute(new Float32Array(this.slots * 3), 3);
        hic.setUsage(THREE.StaticDrawUsage);
        m.instanceColor = hic;
        this.hifiBodies.push(m);
        this.group.add(m);
      }
    });
  }

  private makeMesh(g: THREE.BufferGeometry, mat: THREE.Material): THREE.InstancedMesh {
    const m = new THREE.InstancedMesh(g, mat, this.slots);
    m.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    m.matrixAutoUpdate = false;
    m.count = 0;
    m.visible = false;
    m.frustumCulled = false;   // the instances are around the player and the bounding sphere of the base shape knows nothing of them
    m.castShadow = false;
    m.receiveShadow = false;
    return m;
  }

  /** target number of cars now (a tier change, or the time of day's traffic density) */
  setCount(n: number) { this.sim.setCount(Math.min(n, this.slots)); }

  /** 0 = day, 1 = night: head and tail lights glow brighter */
  setNight(f: number) { this.lightMat.color.setScalar(0.6 + 2.4 * Math.max(0, Math.min(1, f))); }

  /**
   * Advance the cars by dt seconds and write them into the instances. `playerX`, `playerZ` are three.js world coordinates; the street graph's frame is the core frame
   * (x east, y north), which is (x, -z) here.
   */
  update(dt: number, playerX: number, playerZ: number, dynamicObstacles?: readonly { x: number; y: number; vx: number; vy: number }[]) {
    const t0 = performance.now();
    let vx = 0, vy = 0;
    if (dt > 0 && this.prev.set) {
      const dx = playerX - this.prev.x, dz = playerZ - this.prev.z;
      if (dx * dx + dz * dz > 50 * 50) { this.sim.reset({ x: playerX, y: -playerZ, vx: 0, vy: 0 }); }   // teleported: a new neighbourhood
      else { vx = dx / dt; vy = -dz / dt; }
    }
    this.prev.x = playerX; this.prev.z = playerZ; this.prev.set = true;
    const player = { x: playerX, y: -playerZ, vx, vy };
    if (!this.started && this.sim.count > 0) { this.started = true; this.sim.reset(player); }   // the first frame with traffic fills the street at once
    this.sim.update(dt, player, dynamicObstacles);
    this.collision?.sync(playerX, playerZ, dt);
    this.write(playerX, playerZ);
    this.lastUpdateMs = performance.now() - t0 || 1e-3;
  }

  private write(playerX: number, playerZ: number) {
    const A = this.sim.agents, n = Math.min(A.length, this.slots);
    const bm = this.body.instanceMatrix.array as Float32Array, lm = this.lights.instanceMatrix.array as Float32Array;
    const col = this.body.instanceColor!.array as Float32Array;
    const hifiN = this.hifiBodies.length;
    const hifiCounts = hifiN > 0 ? new Int32Array(hifiN) : null;
    let farCount = 0;

    for (let i = 0; i < n; i++) {
      const a = A[i];
      const dyn = this.collision?.poseOf(a) ?? null;
      let x: number, z: number;
      if (dyn) {
        x = dyn.x;
        z = dyn.z;
        this.pos.set(dyn.x, dyn.y, dyn.z);
        this.quat.set(dyn.qx, dyn.qy, dyn.qz, dyn.qw);
      } else {
        x = a.x;
        z = -a.y;
        const c = Math.cos(a.h), s = Math.sin(a.h);
        const half = a.length * PITCH_SPAN * 0.5;
        // forward in three.js is (cos h, -sin h) in (x, z)
        const hf = this.heightAt(x + c * half, z - s * half), hr = this.heightAt(x - c * half, z + s * half);
        const pitch = Math.atan2(hf - hr, a.length * PITCH_SPAN);
        this.pos.set(x, (hf + hr) / 2, z);
        this.eul.set(0, a.h, pitch);
        this.quat.setFromEuler(this.eul);
      }
      this.scl.set(a.length / BASE_LENGTH, a.kind === 2 ? 1.22 : 1, a.width / BASE_WIDTH);
      this.m4.compose(this.pos, this.quat, this.scl);
      this.m4.toArray(lm, i * 16);

      const p = this.colors[a.color % this.colors.length];
      // Visibly char/darken heavily damaged or totaled civilian vehicles
      const charMul = dyn ? Math.max(0.32, 1 - dyn.severity * 0.65) : 1;
      const dx = x - playerX, dz = z - playerZ;
      if (hifiCounts && dx * dx + dz * dz <= HIFI_TRAFFIC_DIST_SQ) {
        const bucket = (a.color + a.kind * 3) % hifiN;
        const slot = hifiCounts[bucket]++;
        const hm = this.hifiBodies[bucket];
        this.m4.toArray(hm.instanceMatrix.array as Float32Array, slot * 16);
        const hcol = hm.instanceColor!.array as Float32Array;
        hcol[slot * 3] = p.r * charMul; hcol[slot * 3 + 1] = p.g * charMul; hcol[slot * 3 + 2] = p.b * charMul;
      } else {
        this.m4.toArray(bm, farCount * 16);
        col[farCount * 3] = p.r * charMul; col[farCount * 3 + 1] = p.g * charMul; col[farCount * 3 + 2] = p.b * charMul;
        farCount++;
      }
    }

    this.body.count = farCount;
    this.body.visible = farCount > 0;
    if (farCount > 0) {
      this.body.instanceMatrix.clearUpdateRanges();
      this.body.instanceMatrix.addUpdateRange(0, farCount * 16);
      this.body.instanceMatrix.needsUpdate = true;
      const ic = this.body.instanceColor!;
      ic.clearUpdateRanges();
      ic.addUpdateRange(0, farCount * 3);
      ic.needsUpdate = true;
    }

    if (hifiCounts) {
      for (let b = 0; b < hifiN; b++) {
        const hm = this.hifiBodies[b];
        const cnt = hifiCounts[b];
        hm.count = cnt;
        hm.visible = cnt > 0;
        if (cnt > 0) {
          hm.instanceMatrix.clearUpdateRanges();
          hm.instanceMatrix.addUpdateRange(0, cnt * 16);
          hm.instanceMatrix.needsUpdate = true;
          const hic = hm.instanceColor!;
          hic.clearUpdateRanges();
          hic.addUpdateRange(0, cnt * 3);
          hic.needsUpdate = true;
        }
      }
    }

    this.lights.count = n;
    this.lights.visible = n > 0;
    if (n > 0) {
      this.lights.instanceMatrix.clearUpdateRanges();
      this.lights.instanceMatrix.addUpdateRange(0, n * 16);
      this.lights.instanceMatrix.needsUpdate = true;
    }
  }

  /** show or hide the traffic; hidden traffic is not solid either */
  setActive(on: boolean) {
    this.group.visible = on;
    if (!on) this.collision?.releaseAll();
  }

  /** every physics step, before it */
  physicsTick(dt: number) { this.collision?.tick(dt); }

  /** every physics step, after it: the player's collisions with the cars */
  afterStep(playerCollider: RAPIER.Collider, playerBody: RAPIER.RigidBody, preV: { x: number; y: number; z: number }, preW: { x: number; y: number; z: number }): boolean {
    return this.collision?.afterStep(playerCollider, playerBody, preV, preW) ?? false;
  }

  private readonly obsBuf: RoadObstacle[] = [];

  /** Zero-allocation list of active civilian traffic cars near (nearX, nearZ) so AI racers & police avoid them cleanly. */
  obstacleList(nearX: number, nearZ: number, maxDistM = 185): readonly RoadObstacle[] {
    const out = this.obsBuf;
    let count = 0;
    if (!this.group.visible) {
      out.length = 0;
      return out;
    }
    const maxD2 = maxDistM * maxDistM;
    const A = this.sim.agents;
    for (let i = 0; i < A.length; i++) {
      const a = A[i];
      const dyn = this.collision?.poseOf(a) ?? null;
      const x = dyn ? dyn.x : a.x;
      const z = dyn ? dyn.z : -a.y;
      const dx = x - nearX, dz = z - nearZ;
      if (dx * dx + dz * dz > maxD2) continue;
      let slot = out[count];
      if (!slot) {
        slot = { x: 0, z: 0, v: 0, lat: Number.NaN, radius: 1.25, isCop: false, isBlock: false };
        out[count] = slot;
      }
      slot.x = x;
      slot.z = z;
      slot.v = dyn ? 0 : a.v;
      slot.lat = Number.NaN;
      slot.radius = Math.max(1.1, a.width * 0.62);
      slot.isCop = false;
      slot.isBlock = !!dyn || a.v < 1.2;
      count++;
    }
    out.length = count;
    return out;
  }

  /** cars drawn right now */
  get drawn(): number { return this.lights.count; }

  dispose(scene: THREE.Scene) {
    this.disposed = true;
    scene.remove(this.group);
    this.collision?.dispose();
    if (this.vfx) {
      this.vfx.smoke.sprite.removeFromParent();
      this.vfx.fire.sprite.removeFromParent();
      this.vfx.sparks.sprite.removeFromParent();
    }
    this.body.geometry.dispose();
    this.body.dispose();
    for (const hm of this.hifiBodies) hm.dispose();
    this.hifiBodies.length = 0;
    this.bodyMat.dispose();
    this.lights.geometry.dispose();
    this.lightMat.dispose();
    this.lights.dispose();
  }
}
