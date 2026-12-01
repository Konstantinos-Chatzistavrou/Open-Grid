// Apache-2.0 - pedestrians in the game: pedestrianSim.ts walks them on the pavements of the street graph, this draws them as ONE instanced mesh (72 triangles each, one draw call).
// Same upload rules as cityTraffic.ts (scene/instancing.ts). People are not solid: they stay on pavements and vanish when a car comes at them (pedestrianSim.ts).
import * as THREE from 'three/webgpu';
import { PROP_DETAIL_LAYER } from './fx/roadReflections';
import { instanceSlots } from './scene/instancing';
import { buildPerson } from './pedestrianShape';
import { PedestrianSim } from './pedestrianSim';
import type { RoadGraph } from './roadGraph';

/** sRGB clothes: charcoal, navy, grey, olive, burgundy, tan, white, dark teal */
const CLOTHES = [0x2a2c31, 0x1f2c4d, 0x777a80, 0x4a5030, 0x5a1f28, 0x9c8458, 0xcfcfcf, 0x1f4a4e];
const KERB_HEIGHT = 0.15;   // the pavement is 15 cm above the road (tools/nyc/ground.py)

export interface CityPeopleOptions {
  graph: RoadGraph;
  maxPeople: number;
  seed?: number;
  /** ground height under a three.js position (x, z); flat when omitted */
  heightAt?: (x: number, z: number) => number;
}

export class CityPeople {
  readonly sim: PedestrianSim;
  readonly group = new THREE.Group();
  lastUpdateMs = 0;
  private readonly mesh: THREE.InstancedMesh;
  private readonly heightAt: (x: number, z: number) => number;
  private readonly slots: number;
  private readonly prev = { x: 0, z: 0, set: false };
  private started = false;
  private readonly colors = CLOTHES.map((h) => new THREE.Color(h));
  private readonly m4 = new THREE.Matrix4();
  private readonly pos = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();
  private readonly scl = new THREE.Vector3(1, 1, 1);
  private readonly eul = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(scene: THREE.Scene, opt: CityPeopleOptions) {
    this.sim = new PedestrianSim(opt.graph, { count: 0, seed: opt.seed ?? 1 });
    this.heightAt = opt.heightAt ?? (() => 0);
    this.slots = instanceSlots(opt.maxPeople);
    const a = buildPerson();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(a.position, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(a.normal, 3));
    g.setAttribute('color', new THREE.BufferAttribute(a.color, 3));
    const mat = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
    this.mesh = new THREE.InstancedMesh(g, mat, this.slots);
    this.mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    const ic = new THREE.InstancedBufferAttribute(new Float32Array(this.slots * 3), 3);
    ic.setUsage(THREE.StaticDrawUsage);
    this.mesh.instanceColor = ic;
    this.mesh.count = 0; this.mesh.visible = false; this.mesh.frustumCulled = false; this.mesh.castShadow = false; this.mesh.receiveShadow = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.layers.set(PROP_DETAIL_LAYER);   // visible in main view, skipped in wet-road planar reflection & rear-view mirror
    this.group.name = 'city-people';
    this.group.matrixAutoUpdate = false;
    this.group.add(this.mesh);
    scene.add(this.group);
  }

  setCount(n: number) { this.sim.setCount(Math.min(n, this.slots)); }
  setActive(on: boolean) { this.group.visible = on; }
  get drawn(): number { return this.mesh.count; }

  /** playerX, playerZ in three.js coordinates (the street graph's frame is x east, y north = (x, -z)) */
  update(dt: number, playerX: number, playerZ: number) {
    const t0 = performance.now();
    let speed = 0;
    if (dt > 0 && this.prev.set) {
      const dx = playerX - this.prev.x, dz = playerZ - this.prev.z;
      if (dx * dx + dz * dz > 50 * 50) this.sim.reset({ x: playerX, y: -playerZ, speed: 0 });   // teleported: a new neighbourhood
      else speed = Math.hypot(dx, dz) / dt;
    }
    this.prev.x = playerX; this.prev.z = playerZ; this.prev.set = true;
    const player = { x: playerX, y: -playerZ, speed };
    if (!this.started && this.sim.count > 0) { this.started = true; this.sim.reset(player); }
    this.sim.update(dt, player);
    this.write();
    this.lastUpdateMs = performance.now() - t0 || 1e-3;
  }

  private write() {
    const A = this.sim.agents, n = Math.min(A.length, this.slots);
    const mm = this.mesh.instanceMatrix.array as Float32Array, col = this.mesh.instanceColor!.array as Float32Array;
    for (let i = 0; i < n; i++) {
      const w = A[i];
      const x = w.x, z = -w.y;
      const bob = Math.abs(Math.sin(w.phase)) * 0.03;
      this.pos.set(x, this.heightAt(x, z) + KERB_HEIGHT + bob, z);
      this.eul.set(Math.sin(w.phase) * 0.04, w.h, 0, 'YXZ');   // heading, and a little sway side to side about the walking direction
      this.quat.setFromEuler(this.eul);
      this.m4.compose(this.pos, this.quat, this.scl);
      this.m4.toArray(mm, i * 16);
      const c = this.colors[w.color % this.colors.length];
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    }
    this.mesh.count = n; this.mesh.visible = n > 0;
    if (n > 0) {
      this.mesh.instanceMatrix.clearUpdateRanges(); this.mesh.instanceMatrix.addUpdateRange(0, n * 16); this.mesh.instanceMatrix.needsUpdate = true;
      const ic = this.mesh.instanceColor!; ic.clearUpdateRanges(); ic.addUpdateRange(0, n * 3); ic.needsUpdate = true;
    }
  }

  dispose(scene: THREE.Scene) {
    scene.remove(this.group);
    this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose(); this.mesh.dispose();
  }
}
