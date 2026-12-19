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
import { TrafficCollision } from './trafficCollision';
import type RAPIER from '@dimforge/rapier3d-compat';

/** 4 verified CC-BY 4.0 decimated Meshopt traffic archetypes (22-34 KB each, ~3.3k tris). */
const TRAFFIC_MODELS = [
  '/assets/cars/v5/valenza_integrale_traffic.glb',
  '/assets/cars/v5/kaze_kurogane_traffic.glb',
  '/assets/cars/v5/falcorn_hellhound_traffic.glb',
  '/assets/cars/v5/hayate_traffic.glb',
];
const HIFI_TRAFFIC_DIST_SQ = 125 * 125;

let trafficGeosP: Promise<(THREE.BufferGeometry | null)[]> | null = null;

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

function bakeTrafficCarGeometry(root: THREE.Object3D): THREE.BufferGeometry | null {
  root.updateMatrixWorld(true);
  const rotY = new THREE.Matrix4().makeRotationY(Math.PI / 2); // car +Z forward -> traffic +X forward
  const m = new THREE.Matrix4();
  const nMat = new THREE.Matrix3();
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();

  // First pass: measure rotated world bounds across all meshes
  const box = new THREE.Box3();
  const meshes: { mesh: THREE.Mesh; mat: THREE.Matrix4 }[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const pos = mesh.geometry.getAttribute('position');
    if (!pos || pos.count === 0) return;
    const wm = new THREE.Matrix4().multiplyMatrices(rotY, mesh.matrixWorld);
    meshes.push({ mesh, mat: wm });
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(wm);
      box.expandByPoint(v);
    }
  });
  if (!meshes.length || box.isEmpty()) return null;

  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  if (size.x < 0.1 || size.y < 0.1 || size.z < 0.1) return null;

  // Normalize to BASE_LENGTH x BASE_WIDTH, grounding minY to 0 while keeping authentic car height proportions
  const sx = BASE_LENGTH / size.x;
  const sz = BASE_WIDTH / size.z;
  const sy = Math.min(BASE_HEIGHT / size.y, (sx + sz) * 0.52);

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
      const rgb = classifyTrafficVertColor(mats[grp.materialIndex ?? 0]);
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

function loadTrafficArchetypes(): Promise<(THREE.BufferGeometry | null)[]> {
  if (!trafficGeosP) {
    trafficGeosP = Promise.all(
      TRAFFIC_MODELS.map((rel) =>
        loadGLTF(pubUrl(rel))
          .then((gltf) => bakeTrafficCarGeometry(gltf.scene))
          .catch(() => null),
      ),
    );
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

export interface CityTrafficOptions {
  graph: RoadGraph;
  /** most cars that will ever be asked for (the top tier): sizes the instance buffers */
  maxCars: number;
  leftHand: boolean;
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
  private readonly bodyMat: THREE.MeshPhysicalNodeMaterial;
  private readonly hifiBodies: THREE.InstancedMesh[] = [];
  private disposed = false;
  private readonly lights: THREE.InstancedMesh;
  private readonly lightMat: THREE.MeshBasicNodeMaterial;
  private readonly heightAt: (x: number, z: number) => number;
  private readonly slots: number;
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
    this.collision = opt.physics ? new TrafficCollision(opt.physics, this.sim, this.heightAt) : null;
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

    // Async load 4 real CC-BY 4.0 car meshes (22-34 KB each) so near/mid city traffic uses real automotive geometry
    void loadTrafficArchetypes().then((geos) => {
      if (this.disposed) return;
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
  update(dt: number, playerX: number, playerZ: number) {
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
    this.sim.update(dt, player);
    this.write(playerX, playerZ);
    this.collision?.sync(playerX, playerZ);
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
      const x = a.x, z = -a.y, c = Math.cos(a.h), s = Math.sin(a.h);
      const half = a.length * PITCH_SPAN * 0.5;
      // forward in three.js is (cos h, -sin h) in (x, z)
      const hf = this.heightAt(x + c * half, z - s * half), hr = this.heightAt(x - c * half, z + s * half);
      const pitch = Math.atan2(hf - hr, a.length * PITCH_SPAN);
      this.pos.set(x, (hf + hr) / 2, z);
      this.eul.set(0, a.h, pitch);
      this.quat.setFromEuler(this.eul);
      this.scl.set(a.length / BASE_LENGTH, a.kind === 2 ? 1.22 : 1, a.width / BASE_WIDTH);
      this.m4.compose(this.pos, this.quat, this.scl);
      this.m4.toArray(lm, i * 16);

      const p = this.colors[a.color % this.colors.length];
      const dx = x - playerX, dz = z - playerZ;
      if (hifiCounts && dx * dx + dz * dz <= HIFI_TRAFFIC_DIST_SQ) {
        const bucket = (a.color + a.kind * 3) % hifiN;
        const slot = hifiCounts[bucket]++;
        const hm = this.hifiBodies[bucket];
        this.m4.toArray(hm.instanceMatrix.array as Float32Array, slot * 16);
        const hcol = hm.instanceColor!.array as Float32Array;
        hcol[slot * 3] = p.r; hcol[slot * 3 + 1] = p.g; hcol[slot * 3 + 2] = p.b;
      } else {
        this.m4.toArray(bm, farCount * 16);
        col[farCount * 3] = p.r; col[farCount * 3 + 1] = p.g; col[farCount * 3 + 2] = p.b;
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

  /** cars drawn right now */
  get drawn(): number { return this.lights.count; }

  dispose(scene: THREE.Scene) {
    this.disposed = true;
    scene.remove(this.group);
    this.collision?.dispose();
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
