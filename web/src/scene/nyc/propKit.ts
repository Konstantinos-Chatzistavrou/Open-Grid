// Small geometry kit for the instanced street furniture (props.ts, streetFurniture.ts): vertex-coloured parts merged into one mesh.
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export type RGB = [number, number, number];

// ---- geometry kit (three frame: y up, +x = the prop's forward / arm direction, z lateral) ---------------------------------------------------
export class Kit {
  parts: THREE.BufferGeometry[] = [];
  add(g: THREE.BufferGeometry, col: RGB, glow: number) {
    const n = g.index ? g.toNonIndexed() : g;
    n.deleteAttribute('uv');
    n.computeVertexNormals();
    const c = new Float32Array(n.attributes.position.count * 3), w = new Float32Array(n.attributes.position.count).fill(glow);
    for (let i = 0; i < n.attributes.position.count; i++) { c[i * 3] = col[0]; c[i * 3 + 1] = col[1]; c[i * 3 + 2] = col[2]; }
    n.setAttribute('color', new THREE.BufferAttribute(c, 3));
    n.setAttribute('glow', new THREE.BufferAttribute(w, 1));
    this.parts.push(n);
    return this;
  }
  box(w: number, h: number, d: number, x: number, y: number, z: number, col: RGB, glow = 0) {
    return this.add(new THREE.BoxGeometry(w, h, d).translate(x, y, z), col, glow);
  }
  /** cylinder with its base at y */
  cyl(rb: number, rt: number, h: number, x: number, y: number, z: number, col: RGB, glow = 0, radial = 8) {
    return this.add(new THREE.CylinderGeometry(rt, rb, h, radial, 1, true).translate(x, y + h / 2, z), col, glow);
  }
  /** Angled branch/limb cylinder from (x0, y0, z0) to (x1, y1, z1). */
  limb(rb: number, rt: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, col: RGB, glow = 0, radial = 6) {
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-3) return this;
    const g = new THREE.CylinderGeometry(rt, rb, len, radial, 1, true);
    const up = new THREE.Vector3(0, 1, 0);
    const dir = new THREE.Vector3(dx / len, dy / len, dz / len);
    const q = new THREE.Quaternion().setFromUnitVectors(up, dir);
    const m = new THREE.Matrix4().compose(new THREE.Vector3((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5), q, new THREE.Vector3(1, 1, 1));
    g.applyMatrix4(m);
    return this.add(g, col, glow);
  }
  ico(r: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, col: RGB, glow = 0, detail = 0) {
    const g = new THREE.IcosahedronGeometry(r, detail);
    const pos = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i);
      const crinkle = 0.72 + 0.42 * Math.sin(vx * 7.3 + x * 2.1 + vy * 5.7) * Math.cos(vz * 6.9 + z * 1.7 - vx * 4.1);
      pos.setXYZ(i, vx * sx * crinkle + x, vy * sy * crinkle + y, vz * sz * crinkle + z);
    }
    const n = g.index ? g.toNonIndexed() : g;
    n.deleteAttribute('uv');
    n.computeVertexNormals();
    const nrm = n.attributes.normal as THREE.BufferAttribute;
    const nPos = n.attributes.position as THREE.BufferAttribute;
    const c = new Float32Array(nPos.count * 3), w = new Float32Array(nPos.count);
    for (let i = 0; i < nPos.count; i++) {
      const ny = nrm.getY(i);
      const px = nPos.getX(i), py = nPos.getY(i), pz = nPos.getZ(i);
      const leafShade = Math.max(0.32, Math.min(1.38, 0.78 + 0.35 * ny + 0.25 * Math.sin(px * 9.1 + py * 7.3 + pz * 8.7)));
      c[i * 3] = col[0] * leafShade;
      c[i * 3 + 1] = col[1] * leafShade;
      c[i * 3 + 2] = col[2] * leafShade;
      w[i] = glow * Math.max(0.15, 0.65 - 0.35 * ny);
    }
    n.setAttribute('color', new THREE.BufferAttribute(c, 3));
    n.setAttribute('glow', new THREE.BufferAttribute(w, 1));
    this.parts.push(n);
    return this;
  }
  sphere(r: number, x: number, y: number, z: number, col: RGB, glow = 0) {
    return this.add(new THREE.SphereGeometry(r, 8, 6).translate(x, y, z), col, glow);
  }
  build() {
    const g = mergeGeometries(this.parts, false)!;
    for (const p of this.parts) p.dispose();
    g.computeBoundingSphere();
    return g;
  }
}

export const GREY: RGB = [0.08, 0.085, 0.095], DARK: RGB = [0.03, 0.032, 0.038], GREEN_MET: RGB = [0.04, 0.16, 0.1];
