// Sun shadows by day. One shadow map around the camera, drawn every third frame, faded out at its edge and switched off after dark.
//
// Everything that throws a shadow is a stand-in on its own layer: plain copies of the walls and roofs near the camera, and proxies that share the
// geometry of trees, cars and facade pieces. So nothing extra is drawn in the main view, and the headlights' shadow maps (which take whatever
// the main camera's layers show) stay as cheap as before.
import * as THREE from 'three/webgpu';
import { abs, float, max, mix, PCFShadowFilter, smoothstep } from 'three/tsl';

const LAYER = 9, HALF = 115, SIZE = 2048, DIST = 420;

export class SunShadow {
  private tiles = new Map<string, THREE.Mesh>();
  private proxies: { of: THREE.Mesh; to: THREE.Mesh }[] = [];
  private plain = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
  private frame = 0;
  /** the maps are drawn (day) */
  get active() { return this.sun.shadow.intensity > 0; }
  private dir = new THREE.Vector3(0, 1, 0);
  private focus = new THREE.Vector3();
  private x = new THREE.Vector3();
  private y = new THREE.Vector3();

  /** Before the city's materials are compiled: every material that receives shadows samples this map. */
  constructor(private scene: THREE.Scene, private sun: THREE.DirectionalLight) {
    const s = sun.shadow, c = s.camera;
    sun.castShadow = true; s.mapSize.set(SIZE, SIZE); s.autoUpdate = false; s.intensity = 0; s.bias = -0.0006; s.normalBias = 0.12;
    c.left = c.bottom = -HALF; c.right = c.top = HALF; c.near = 1; c.far = DIST * 2; c.layers.set(LAYER); c.updateProjectionMatrix();
    // fade to daylight at the border of the map
    (s as unknown as { filterNode: unknown }).filterNode = (o: { shadowCoord: any }) => {
      const e = max(abs(o.shadowCoord.x.sub(0.5)), abs(o.shadowCoord.y.sub(0.5))).mul(2);
      return mix((PCFShadowFilter as unknown as (o: unknown) => any)(o), float(1), smoothstep(0.82, 0.98, e));
    };
    if (!sun.target.parent) scene.add(sun.target);
  }

  /** Walls and roofs of a tile (world metres). */
  setTile(key: string, parts: { pos: Float32Array; index?: ArrayLike<number> | null }[]) {
    this.removeTile(key);
    let nv = 0, ni = 0;
    for (const p of parts) { nv += p.pos.length / 3; ni += p.index ? p.index.length : p.pos.length / 3; }
    if (!nv) return;
    const pos = new Float32Array(nv * 3), ix = new Uint32Array(ni);
    let v = 0, i = 0;
    for (const p of parts) { pos.set(p.pos, v * 3); const n = p.index ? p.index.length : p.pos.length / 3; for (let k = 0; k < n; k++) ix[i++] = v + (p.index ? p.index[k] : k); v += p.pos.length / 3; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(new THREE.BufferAttribute(ix, 1));
    const m = new THREE.Mesh(g, this.plain); m.name = 'sun_' + key; m.layers.set(LAYER); m.castShadow = true; m.matrixAutoUpdate = false;
    this.scene.add(m); this.tiles.set(key, m);
  }
  removeTile(key: string) { const m = this.tiles.get(key); if (m) { m.removeFromParent(); m.geometry.dispose(); this.tiles.delete(key); } }

  /** Let a mesh (also an instanced one) throw a shadow; its stand-in follows its geometry, count and visibility. */
  private add(of: THREE.Mesh | undefined) {
    if (!of || this.proxies.some((p) => p.of === of)) return;
    const im = of as THREE.InstancedMesh, to = im.isInstancedMesh ? new THREE.InstancedMesh(of.geometry, of.material, 1) : new THREE.Mesh(of.geometry, of.material);
    if (im.isInstancedMesh) (to as THREE.InstancedMesh).instanceMatrix = im.instanceMatrix;
    to.name = 'sun_' + of.name; to.layers.set(LAYER); to.castShadow = true; to.frustumCulled = false; to.matrixAutoUpdate = false; to.matrixWorldAutoUpdate = false;
    this.scene.add(to); this.proxies.push({ of, to });
  }
  /** Exactly these meshes throw shadows from now on (cars, trees and pieces come and go: called about once a second). */
  casters(list: (THREE.Mesh | undefined)[]) {
    const want = new Set(list);
    this.proxies = this.proxies.filter((p) => { if (want.has(p.of)) return true; p.to.removeFromParent(); return false; });
    for (const m of list) this.add(m);
  }

  /** Once per drawn frame, after the sky has set the light's direction. night 0..1. */
  update(camera: THREE.Camera, night: number, rain: boolean) {
    const s = this.sun.shadow, day = 1 - THREE.MathUtils.smoothstep(night, 0.45, 0.85);
    s.intensity = day * (rain ? 0.35 : 1);
    this.dir.copy(this.sun.position).normalize();                       // the sky puts the light at direction x distance from the origin
    if (day > 0 && this.frame++ % 3 === 0) {
      camera.getWorldDirection(this.x); this.x.y = 0; this.x.normalize();
      this.focus.copy(camera.position).addScaledVector(this.x, HALF * 0.55);
      // whole texels only, or the edges crawl while driving
      const texel = (2 * HALF) / SIZE;
      this.x.set(0, 1, 0).cross(this.dir).normalize(); this.y.crossVectors(this.dir, this.x);
      const a = this.focus.dot(this.x), b = this.focus.dot(this.y);
      this.focus.addScaledVector(this.x, Math.round(a / texel) * texel - a).addScaledVector(this.y, Math.round(b / texel) * texel - b);
      for (const { of, to } of this.proxies) {
        let seen = of.visible; for (let p = of.parent; p && seen; p = p.parent) seen = p.visible;
        if ((of as THREE.InstancedMesh).isInstancedMesh && (of as THREE.InstancedMesh).count === 0) seen = false;
        to.visible = seen; if (!seen) continue;
        const g = (of.userData.sunGeometry as THREE.BufferGeometry | undefined) ?? of.geometry;
        if (to.geometry !== g) to.geometry = g;
        if ((of as THREE.InstancedMesh).isInstancedMesh) (to as THREE.InstancedMesh).count = (of as THREE.InstancedMesh).count;
        to.matrixWorld.copy(of.matrixWorld);
      }
      s.needsUpdate = true;
    }
    this.sun.target.position.copy(this.focus); this.sun.position.copy(this.focus).addScaledVector(this.dir, DIST);
    this.sun.target.updateMatrixWorld(); this.sun.updateMatrixWorld();
  }
  dispose() { for (const k of [...this.tiles.keys()]) this.removeTile(k); this.casters([]); }
}
