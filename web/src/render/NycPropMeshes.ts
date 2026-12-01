/**
 * NycPropMeshes.ts — Zero-Three.js exact 1:1 port of web/src/scene/nyc/props.ts & signage.ts
 * street-furniture geometry builders for Open-Grid's custom WebGPU engine.
 *
 * Every mesh packs per-vertex `(r, g, b, glow)` directly into `ParsedOgMesh.tangents` so
 * `meshlet_pbr.wgsl` (`SurfaceKind.LegacyProp`) shades lamps, 5-species NYC street trees,
 * animated yellow traffic signals, glowing green subway globes, kiosks, bus shelters, hydrants,
 * benches, and waste bins identically to the legacy Three.js renderer.
 */
import {
  buildOgMeshFromPrimitives,
  parseOgMesh,
  type ParsedOgMesh,
} from '@open-grid/webgpu-renderer';

type RGB = readonly [number, number, number];

export type NycTreeSpecies = 'plane' | 'locust' | 'pear' | 'oak' | 'linden';

export const NYC_TREE_SPECIES: readonly { id: NycTreeSpecies; w: number }[] = [
  { id: 'plane', w: 0.29 },
  { id: 'locust', w: 0.23 },
  { id: 'pear', w: 0.21 },
  { id: 'oak', w: 0.16 },
  { id: 'linden', w: 0.11 },
];

export function nycTreeSpeciesOf(x: number, y: number): NycTreeSpecies {
  const h = Math.abs(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
  let acc = 0;
  for (const sp of NYC_TREE_SPECIES) {
    acc += sp.w;
    if (h < acc) return sp.id;
  }
  return 'plane';
}

const GREY: RGB = [0.08, 0.085, 0.095];
const DARK: RGB = [0.03, 0.032, 0.038];
const GREEN_MET: RGB = [0.04, 0.16, 0.1];

// Unit icosahedron (12 vertices, 20 faces) for organic tree canopies
const PHI = (1 + Math.sqrt(5)) * 0.5;
const ICO_VERTS: readonly [number, number, number][] = [
  [-1, PHI, 0], [1, PHI, 0], [-1, -PHI, 0], [1, -PHI, 0],
  [0, -1, PHI], [0, 1, PHI], [0, -1, -PHI], [0, 1, -PHI],
  [PHI, 0, -1], [PHI, 0, 1], [-PHI, 0, -1], [-PHI, 0, 1],
].map(([x, y, z]) => {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l] as [number, number, number];
});
const ICO_FACES: readonly [number, number, number][] = [
  [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
  [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
  [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
  [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
];

function ring(n: number, r: number, off = 0): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + off;
    out.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  return out;
}

class PureKit {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  indices: number[] = [];
  aux: number[] = []; // per-vertex [r, g, b, glow]

  private pushTri(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    col: RGB,
    glow: number,
    nx?: number, ny?: number, nz?: number,
  ): void {
    let fnx = nx ?? 0;
    let fny = ny ?? 0;
    let fnz = nz ?? 0;
    if (nx === undefined) {
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      fnx = e1y * e2z - e1z * e2y;
      fny = e1z * e2x - e1x * e2z;
      fnz = e1x * e2y - e1y * e2x;
      const len = Math.hypot(fnx, fny, fnz) || 1;
      fnx /= len; fny /= len; fnz /= len;
    }
    const base = this.positions.length / 3;
    this.positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    this.normals.push(fnx, fny, fnz, fnx, fny, fnz, fnx, fny, fnz);
    this.uvs.push(0, 0, 1, 0, 0, 1);
    this.aux.push(col[0], col[1], col[2], glow, col[0], col[1], col[2], glow, col[0], col[1], col[2], glow);
    this.indices.push(base, base + 1, base + 2);
  }

  box(w: number, h: number, d: number, cx: number, cy: number, cz: number, col: RGB, glow = 0): this {
    const hx = w * 0.5, hy = h * 0.5, hz = d * 0.5;
    const faces: readonly [readonly [number, number, number], readonly [number, number, number][]][] = [
      [[0, 0, 1], [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]]],
      [[0, 0, -1], [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]]],
      [[1, 0, 0], [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]]],
      [[-1, 0, 0], [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]]],
      [[0, 1, 0], [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]]],
      [[0, -1, 0], [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]]],
    ];
    for (const [n, v] of faces) {
      this.pushTri(
        cx + v[0][0], cy + v[0][1], cz + v[0][2],
        cx + v[1][0], cy + v[1][1], cz + v[1][2],
        cx + v[2][0], cy + v[2][1], cz + v[2][2],
        col, glow, n[0], n[1], n[2],
      );
      this.pushTri(
        cx + v[0][0], cy + v[0][1], cz + v[0][2],
        cx + v[2][0], cy + v[2][1], cz + v[2][2],
        cx + v[3][0], cy + v[3][1], cz + v[3][2],
        col, glow, n[0], n[1], n[2],
      );
    }
    return this;
  }

  cyl(rb: number, rt: number, h: number, x: number, y: number, z: number, col: RGB, glow = 0, radial = 8): this {
    return this.limb(rb, rt, x, y, z, x, y + h, z, col, glow, radial);
  }

  limb(
    rb: number, rt: number,
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
    col: RGB, glow = 0, radial = 6,
  ): this {
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-3) return this;
    const tx = dx / len, ty = dy / len, tz = dz / len;
    // Orthonormal basis (u, v) perpendicular to limb axis t
    const upx = Math.abs(ty) > 0.95 ? 1 : 0;
    const upy = Math.abs(ty) > 0.95 ? 0 : 1;
    let ux = upy * tz - 0 * ty;
    let uy = 0 * tx - upx * tz;
    let uz = upx * ty - upy * tx;
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    const vx = ty * uz - tz * uy;
    const vy = tz * ux - tx * uz;
    const vz = tx * uy - ty * ux;

    for (let i = 0; i < radial; i++) {
      const a0 = (i / radial) * Math.PI * 2;
      const a1 = ((i + 1) / radial) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const r0x = ux * c0 + vx * s0, r0y = uy * c0 + vy * s0, r0z = uz * c0 + vz * s0;
      const r1x = ux * c1 + vx * s1, r1y = uy * c1 + vy * s1, r1z = uz * c1 + vz * s1;

      const b0x = x0 + r0x * rb, b0y = y0 + r0y * rb, b0z = z0 + r0z * rb;
      const b1x = x0 + r1x * rb, b1y = y0 + r1y * rb, b1z = z0 + r1z * rb;
      const t0x = x1 + r0x * rt, t0y = y1 + r0y * rt, t0z = z1 + r0z * rt;
      const t1x = x1 + r1x * rt, t1y = y1 + r1y * rt, t1z = z1 + r1z * rt;

      // Outward CCW winding
      this.pushTri(b0x, b0y, b0z, b1x, b1y, b1z, t1x, t1y, t1z, col, glow);
      this.pushTri(b0x, b0y, b0z, t1x, t1y, t1z, t0x, t0y, t0z, col, glow);
    }
    return this;
  }

  ico(r: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, col: RGB, glow = 0): this {
    const pts = ICO_VERTS.map(([vx, vy, vz]) => {
      const rx = vx * r, ry = vy * r, rz = vz * r;
      const crinkle = 0.72 + 0.42 * Math.sin(rx * 7.3 + x * 2.1 + ry * 5.7) * Math.cos(rz * 6.9 + z * 1.7 - rx * 4.1);
      return [rx * sx * crinkle + x, ry * sy * crinkle + y, rz * sz * crinkle + z] as [number, number, number];
    });
    for (const [ia, ib, ic] of ICO_FACES) {
      const a = pts[ia], b = pts[ib], c = pts[ic];
      const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
      const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const px = (a[0] + b[0] + c[0]) / 3;
      const py = (a[1] + b[1] + c[1]) / 3;
      const pz = (a[2] + b[2] + c[2]) / 3;
      const leafShade = Math.max(0.32, Math.min(1.38, 0.78 + 0.35 * ny + 0.25 * Math.sin(px * 9.1 + py * 7.3 + pz * 8.7)));
      const w = glow * Math.max(0.15, 0.65 - 0.35 * ny);
      this.pushTri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], [col[0] * leafShade, col[1] * leafShade, col[2] * leafShade], w, nx, ny, nz);
    }
    return this;
  }

  sphere(r: number, x: number, y: number, z: number, col: RGB, glow = 0): this {
    for (const [ia, ib, ic] of ICO_FACES) {
      const a = ICO_VERTS[ia], b = ICO_VERTS[ib], c = ICO_VERTS[ic];
      this.pushTri(
        x + a[0] * r, y + a[1] * r, z + a[2] * r,
        x + b[0] * r, y + b[1] * r, z + b[2] * r,
        x + c[0] * r, y + c[1] * r, z + c[2] * r,
        col, glow,
      );
    }
    return this;
  }

  build(roughness = 0.7, metallic = 0.05): ParsedOgMesh {
    const buf = buildOgMeshFromPrimitives(
      [{ positions: this.positions, normals: this.normals, uvs: this.uvs, indices: this.indices, materialIndex: 0 }],
      [{ baseColor: [1, 1, 1, 1], metallic, roughness, emissive: 0, clearcoat: 0 }],
    );
    const parsed = parseOgMesh(buf);
    return { ...parsed, tangents: Float32Array.from(this.aux) };
  }
}

export function buildNycLampMesh(): ParsedOgMesh {
  const k = new PureKit();
  k.cyl(0.16, 0.14, 0.95, 0, 0, 0, GREY, 0, 8);
  k.cyl(0.10, 0.065, 8.5, 0, 0.95, 0, GREY, 0, 8);
  k.box(2.35, 0.09, 0.09, 1.15, 9.35, 0, GREY);
  k.box(0.95, 0.14, 0.38, 2.25, 9.3, 0, [0.11, 0.11, 0.12]);
  k.box(0.78, 0.03, 0.3, 2.25, 9.2, 0, [1.0, 0.64, 0.3], 1);
  k.box(0.12, 0.22, 0.85, 0, 4.2, 0.38, [0.05, 0.22, 0.55], 0.15);
  return k.build(0.45, 0.35);
}

export function buildNycTreeMesh(sp: NycTreeSpecies): ParsedOgMesh {
  const k = new PureKit();
  k.box(1.55, 0.08, 1.55, 0, 0.04, 0, [0.18, 0.18, 0.17], 0);
  k.box(1.35, 0.09, 1.35, 0, 0.05, 0, [0.035, 0.026, 0.020], 0);
  const bark: RGB = [0.052, 0.040, 0.030];
  const barkMid: RGB = [0.068, 0.054, 0.040];

  if (sp === 'plane') {
    const p1: RGB = [0.13, 0.12, 0.09], p2: RGB = [0.085, 0.085, 0.065];
    k.cyl(0.25, 0.2, 1.0, 0, 0, 0, p2, 0, 7);
    k.limb(0.2, 0.16, 0, 0.95, 0, 0.05, 2.6, 0.02, p1, 0, 7);
    const leaf: RGB = [0.020, 0.046, 0.018];
    for (const [i, [cx, cz]] of ring(5, 1.0, 0.3).entries()) {
      k.limb(0.12, 0.08, 0.04, 2.5, 0.02, cx * 1.9, 4.6, cz * 1.9, i % 2 ? p1 : p2, 0, 5);
      k.limb(0.08, 0.045, cx * 1.9, 4.6, cz * 1.9, cx * 3.0, 6.0, cz * 3.0, p1, 0, 4);
      k.ico(1.35, cx * 2.9, 6.1, cz * 2.9, 1.1, 0.85, 1.1, leaf, 0.12);
    }
    for (const [cx, cz] of ring(5, 1.8, 0.93)) k.ico(1.28, cx, 7.3, cz, 1.05, 0.9, 1.05, [0.022, 0.050, 0.020], 0.03);
    k.ico(1.5, 0, 6.3, 0, 1.0, 0.8, 1.0, [0.016, 0.038, 0.015], 0);
    k.ico(1.2, 0.3, 8.2, -0.2, 1.0, 0.85, 1.0, [0.024, 0.054, 0.022], 0);
    k.ico(1.05, -0.6, 7.9, 0.6, 1.0, 0.85, 1.0, [0.022, 0.050, 0.020], 0);
  } else if (sp === 'locust') {
    k.cyl(0.2, 0.15, 1.0, 0, 0, 0, bark, 0, 6);
    k.limb(0.15, 0.12, 0, 0.95, 0, 0, 2.3, 0, bark, 0, 6);
    const leaf: RGB = [0.034, 0.052, 0.015];
    for (const [cx, cz] of ring(4, 1.0, 0.4)) {
      k.limb(0.09, 0.055, 0, 2.2, 0, cx * 2.0, 5.1, cz * 2.0, barkMid, 0, 5);
      k.limb(0.05, 0.03, cx * 2.0, 5.1, cz * 2.0, cx * 3.0, 6.8, cz * 3.0, barkMid, 0, 4);
      k.limb(0.04, 0.025, cx * 1.5, 4.3, cz * 1.5, cx * 2.6 - cz * 0.9, 5.6, cz * 2.6 + cx * 0.9, barkMid, 0, 4);
    }
    for (const [i, [cx, cz]] of ring(7, 2.7, 0.2).entries()) k.ico(0.72, cx, 6.3 + (i % 2) * 0.6, cz, 1.25, 0.6, 1.25, leaf, 0.1);
    for (const [cx, cz] of ring(5, 1.5, 0.7)) k.ico(0.7, cx, 7.3, cz, 1.2, 0.6, 1.2, [0.038, 0.058, 0.017], 0.02);
    k.ico(0.68, 0, 7.9, 0, 1.2, 0.6, 1.2, [0.038, 0.058, 0.017], 0);
  } else if (sp === 'pear') {
    k.cyl(0.18, 0.15, 1.6, 0, 0, 0, bark, 0, 6);
    for (const [cx, cz] of ring(4, 0.9, 0.5)) k.limb(0.09, 0.05, 0, 1.5, 0, cx, 4.6, cz, barkMid, 0, 4);
    const leaf: RGB = [0.024, 0.052, 0.024];
    k.ico(1.45, 0, 3.6, 0, 1.25, 1.0, 1.25, [0.020, 0.045, 0.021], 0.12);
    for (const [cx, cz] of ring(4, 1.1, 0.0)) k.ico(1.25, cx, 4.8, cz, 1.0, 1.05, 1.0, leaf, 0.05);
    for (const [cx, cz] of ring(3, 0.8, 0.6)) k.ico(1.15, cx, 6.2, cz, 1.0, 1.05, 1.0, leaf, 0);
    k.ico(1.0, 0, 7.3, 0, 1.0, 1.1, 1.0, [0.026, 0.056, 0.026], 0);
    k.ico(0.7, 0.1, 8.2, 0, 1.0, 1.1, 1.0, [0.028, 0.060, 0.028], 0);
  } else if (sp === 'oak') {
    k.cyl(0.21, 0.17, 1.0, 0, 0, 0, bark, 0, 6);
    k.limb(0.17, 0.05, 0, 0.95, 0, 0.05, 9.4, 0, barkMid, 0, 6);
    const leaf: RGB = [0.017, 0.038, 0.016];
    for (const [cx, cz] of ring(4, 1.0, 0.2)) k.limb(0.075, 0.035, 0, 3.0, 0, cx * 2.6, 2.6, cz * 2.6, barkMid, 0, 4);
    for (const [cx, cz] of ring(4, 1.0, 0.98)) k.limb(0.06, 0.03, 0, 5.0, 0, cx * 2.1, 5.6, cz * 2.1, barkMid, 0, 4);
    for (const [cx, cz] of ring(4, 2.3, 0.2)) k.ico(1.1, cx, 3.2, cz, 1.2, 0.72, 1.2, leaf, 0.12);
    for (const [cx, cz] of ring(4, 1.75, 0.98)) k.ico(1.05, cx, 5.2, cz, 1.15, 0.78, 1.15, leaf, 0.03);
    for (const [cx, cz] of ring(3, 1.05, 0.4)) k.ico(0.95, cx, 7.0, cz, 1.1, 0.85, 1.1, [0.019, 0.042, 0.018], 0);
    k.ico(0.8, 0, 8.6, 0, 1.0, 0.95, 1.0, [0.020, 0.044, 0.019], 0);
    k.ico(0.5, 0, 9.5, 0, 1.0, 1.0, 1.0, [0.021, 0.046, 0.020], 0);
  } else {
    k.cyl(0.2, 0.16, 1.0, 0, 0, 0, bark, 0, 6);
    k.limb(0.16, 0.12, 0, 0.95, 0, 0, 2.2, 0, bark, 0, 6);
    for (const [cx, cz] of ring(4, 1.0, 0.3)) k.limb(0.08, 0.04, 0, 2.1, 0, cx * 1.3, 5.2, cz * 1.3, barkMid, 0, 4);
    const leaf: RGB = [0.026, 0.054, 0.022];
    k.ico(1.4, 0, 5.0, 0, 1.0, 1.0, 1.0, [0.020, 0.044, 0.018], 0);
    for (const [cx, cz] of ring(5, 2.0, 0.1)) k.ico(1.15, cx, 3.9, cz, 1.05, 0.85, 1.05, leaf, 0.12);
    for (const [cx, cz] of ring(4, 1.5, 0.75)) k.ico(1.05, cx, 5.7, cz, 1.0, 0.9, 1.0, leaf, 0.03);
    for (const [cx, cz] of ring(3, 0.9, 0.2)) k.ico(0.9, cx, 7.3, cz, 1.0, 0.95, 1.0, [0.028, 0.058, 0.024], 0);
    k.ico(0.75, 0, 8.5, 0, 1.0, 1.0, 1.0, [0.030, 0.060, 0.025], 0);
  }
  return k.build(0.86, 0.02);
}

export function buildNycSignalMesh(side: 1 | -1): ParsedOgMesh {
  const k = new PureKit();
  const f = -side;
  k.cyl(0.14, 0.14, 0.75, 0, 0, 0, [0.22, 0.16, 0.03], 0, 8);
  k.cyl(0.095, 0.075, 5.55, 0, 0.75, 0, [0.24, 0.18, 0.04], 0, 8);
  k.box(7.0, 0.1, 0.1, 3.5, 6.1, 0, GREY);
  k.box(1.4, 0.32, 0.06, 2.1, 6.1, f * 0.08, [0.03, 0.24, 0.11], 0.18);
  for (const x of [6.2, 3.6]) {
    k.box(0.4, 1.2, 0.32, x, 5.45, 0, [0.18, 0.13, 0.02]);
    k.box(0.5, 1.3, 0.04, x, 5.45, -f * 0.17, [0.03, 0.03, 0.03]);
    k.box(0.26, 0.26, 0.06, x, 5.8, f * 0.17, [1, 0.1, 0.06], 1);
    k.box(0.26, 0.26, 0.06, x, 5.45, f * 0.17, [1, 0.72, 0.06], 2);
    k.box(0.26, 0.26, 0.06, x, 5.1, f * 0.17, [0.1, 1, 0.45], 3);
  }
  return k.build(0.55, 0.15);
}

export function buildNycSubwayMesh(): ParsedOgMesh {
  const k = new PureKit();
  k.box(3.4, 0.03, 1.8, 0, 0.02, 0, [0.005, 0.005, 0.006]);
  for (const z of [-0.95, 0.95]) {
    k.box(3.4, 0.07, 0.07, 0, 1.05, z, GREEN_MET);
    k.box(3.4, 0.07, 0.07, 0, 0.55, z, GREEN_MET);
    for (const x of [-1.6, -0.8, 0, 0.8, 1.6]) k.cyl(0.035, 0.035, 1.05, x, 0, z, GREEN_MET, 0, 6);
  }
  for (const x of [-1.75, 1.75]) {
    k.cyl(0.07, 0.07, 2.5, x, 0, 0.95, GREEN_MET, 0, 6);
    k.sphere(0.24, x, 2.75, 0.95, [0.25, 1.0, 0.4], 1);
  }
  return k.build(0.55, 0.35);
}

export function buildNycHydrantMesh(): ParsedOgMesh {
  const k = new PureKit();
  const body: RGB = [0.04, 0.04, 0.045], dome: RGB = [0.68, 0.7, 0.74];
  k.cyl(0.14, 0.12, 0.55, 0, 0, 0, body, 0, 8);
  k.cyl(0.16, 0.16, 0.08, 0, 0.55, 0, dome, 0, 8);
  k.sphere(0.12, 0, 0.7, 0, dome);
  k.box(0.32, 0.1, 0.1, 0, 0.38, 0, dome);
  k.box(0.1, 0.1, 0.12, 0.17, 0.28, 0, dome);
  return k.build(0.4, 0.5);
}

export function buildNycBenchMesh(): ParsedOgMesh {
  const k = new PureKit();
  const wood: RGB = [0.14, 0.09, 0.05];
  k.box(0.5, 0.06, 1.8, 0, 0.45, 0, wood);
  k.box(0.05, 0.5, 1.8, -0.24, 0.78, 0, wood);
  for (const z of [-0.8, 0.8]) k.box(0.45, 0.45, 0.06, 0, 0.22, z, DARK);
  return k.build(0.8, 0.05);
}

export function buildNycBusMesh(): ParsedOgMesh {
  const k = new PureKit();
  const metal: RGB = [0.05, 0.055, 0.065];
  k.box(1.6, 0.1, 3.7, 0, 2.55, 0, metal);
  for (const z of [-1.75, 1.75]) for (const x of [-0.7, 0.7]) k.cyl(0.045, 0.045, 2.5, x, 0, z, metal, 0, 6);
  k.box(0.06, 1.9, 3.6, -0.72, 1.25, 0, [0.03, 0.06, 0.09]);
  k.box(0.07, 1.5, 1.1, -0.66, 1.3, 1.15, [0.82, 0.92, 1.0], 0.55);
  k.box(0.07, 0.9, 1.1, -0.66, 1.3, -0.1, [0.95, 0.62, 0.32], 0.3);
  k.box(0.5, 0.05, 2.2, -0.35, 0.45, -0.3, metal);
  k.box(0.05, 0.12, 3.7, 0.78, 2.45, 0, [0.9, 0.92, 0.98], 0.75);
  return k.build(0.5, 0.3);
}

export function buildNycKioskMesh(): ParsedOgMesh {
  const k = new PureKit();
  k.box(1.1, 2.1, 1.6, 0, 1.05, 0, [0.04, 0.09, 0.11]);
  k.box(1.3, 0.1, 1.8, 0, 2.15, 0, DARK);
  k.box(0.06, 0.9, 1.3, 0.56, 1.3, 0, [1.0, 0.72, 0.38], 0.65);
  k.box(0.06, 0.25, 1.5, 0.57, 1.85, 0, [0.95, 0.25, 0.3], 0.55);
  return k.build(0.65, 0.05);
}

export function buildNycWasteMesh(): ParsedOgMesh {
  const k = new PureKit();
  k.cyl(0.26, 0.24, 0.85, 0, 0, 0, GREEN_MET, 0, 8);
  k.cyl(0.28, 0.28, 0.06, 0, 0.85, 0, DARK, 0, 8);
  return k.build(0.55, 0.35);
}

/** Unit 1x1 quad facing +Z (matching THREE.PlaneGeometry(1, 1)) for real Times Square & NYC shop signs. */
export function buildSignQuadMesh(): ParsedOgMesh {
  const buf = buildOgMeshFromPrimitives(
    [
      {
        positions: [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
        uvs: [0, 0, 1, 0, 1, 1, 0, 1],
        indices: [0, 1, 2, 0, 2, 3],
        materialIndex: 0,
      },
    ],
    [{ baseColor: [1, 1, 1, 1], metallic: 0, roughness: 0.25, emissive: 1, clearcoat: 0 }],
  );
  return parseOgMesh(buf);
}
