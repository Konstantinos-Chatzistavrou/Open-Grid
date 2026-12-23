// Where a building's windows, shopfronts and cornices go. Pure arithmetic without three.js: the browser runs it on every tile it loads and
// tools/ue5/export_facades_for_ue.mjs runs the same file for Unreal, so both show the same fronts.
//
// Input: the walls of a tile as tools/nyc/buildings.py wrote them: vertical quads whose uv is (metres along the footprint, metres up) and
// _bld = (seed, floors, kind, era). Real fronts are drawn wall by wall: whole window bays between two corners, whole floors under the roof.
// The running metre knows neither, so windows were cut at corners and eaves. fitFacade() rewrites the uv so that
//   * every straight or gently curved run of wall holds a whole number of bays and starts on a shopfront boundary,
//   * every building holds a whole number of floors above its ground floor and a strip of `top` metres under the eaves.
// Everything that draws by uv (facade.ts) then lines up with the modules placed by placeModules().
import data from '../../../../data/cities/facades.json' with { type: 'json' };

export interface Dims { bay: number; floor: number; ground: number; winW: number; winH: number }
/** Bay and floor sizes of a building type in a city: the same numbers facade.ts computes from its uniforms. */
export function dimsOf(city: string, kind: number): Dims {
  const k = data.kinds[Math.max(0, Math.min(5, Math.round(kind)))], c = data.cities[(city in data.cities ? city : 'nyc') as keyof typeof data.cities], [b, w, h, f] = c.scale;
  return { bay: k.bay * b, floor: k.floor * f, ground: k.ground, winW: Math.min(k.win_w * w, 0.92), winH: Math.min(k.win_h * h, 0.8) };
}

/** One straight piece of a run: from a to b (x, z of the tile's space), its run coordinates and heights. */
export interface Edge { ax: number; az: number; bx: number; bz: number; s0: number; s1: number }
/** A wall between two corners. y = groundY + v / vScale for a fitted height v. */
export interface Run {
  edges: Edge[]; length: number; bays: number; kind: number; seed: number; era: number;
  /** metres of real height per building, floors above the ground floor, first and last height of this wall (real metres) */
  bay0: number; height: number; floors: number; low: number; high: number; groundY: number; vScale: number; tint: [number, number, number];
}
export interface WallMesh {
  /** xyz per vertex in metres (y up), uv per vertex (rewritten in place), bld = 4 per vertex, col = 3 or 4 per vertex, index or null */
  pos: ArrayLike<number>; uv: { [i: number]: number; length: number }; bld: ArrayLike<number>; col?: ArrayLike<number>; colSize?: number; index?: ArrayLike<number> | null;
}

const TOP: number = data.top, SHOP: number = data.shop_bays, SOFT = Math.cos((24 * Math.PI) / 180);

interface Quad { key: string; ax: number; az: number; bx: number; bz: number; u0: number; u1: number; v0: number; v1: number; y0: number; verts: number[] }

export function fitFacade(m: WallMesh, city: string): Run[] {
  const { pos, uv, bld, index } = m, n = index ? index.length : pos.length / 3;
  // 1. triangles -> wall pieces, by building
  const buildings = new Map<string, Map<string, Quad>>();
  for (let t = 0; t + 2 < n; t += 3) {
    const v = [0, 1, 2].map((k) => (index ? index[t + k] : t + k));
    const u = v.map((i) => uv[i * 2]), lo = Math.min(...u), hi = Math.max(...u);
    if (!(hi - lo > 0.02)) continue;
    const mid = (lo + hi) / 2, a = v[u.findIndex((x) => x < mid)], b = v[u.findIndex((x) => x > mid)];
    const id = `${bld[a * 4].toFixed(5)}|${bld[a * 4 + 2]}`, ax = pos[a * 3], az = pos[a * 3 + 2], bx = pos[b * 3], bz = pos[b * 3 + 2];
    const key = `${lo.toFixed(2)}|${hi.toFixed(2)}|${ax.toFixed(1)}|${az.toFixed(1)}`;
    let B = buildings.get(id); if (!B) buildings.set(id, (B = new Map()));
    let q = B.get(key); if (!q) B.set(key, (q = { key, ax, az, bx, bz, u0: lo, u1: hi, v0: Infinity, v1: -Infinity, y0: 0, verts: [] }));
    for (const i of v) {
      const h = uv[i * 2 + 1]; q.verts.push(i);
      if (h < q.v0) { q.v0 = h; q.y0 = pos[i * 3 + 1] - h; }
      if (h > q.v1) q.v1 = h;
    }
  }
  const out: Run[] = [], done = new Map<number, [number, number]>();
  for (const B of buildings.values()) {
    const quads = [...B.values()].sort((a, b) => a.u0 - b.u0), i0 = quads[0].verts[0], kind = Math.round(bld[i0 * 4 + 2]), D = dimsOf(city, kind);
    if (kind > 5) continue;                                              // monuments have no windows
    const height = quads.reduce((h, q) => Math.max(h, q.v1), 0), floors = Math.max(0, Math.round((height - D.ground - TOP) / D.floor));
    const vScale = (D.ground + floors * D.floor + TOP) / Math.max(height, 1);
    // 2. chain the pieces that continue each other into walls
    const starts = new Map<string, Quad[]>(), at = (x: number, z: number, u: number) => `${x.toFixed(1)}|${z.toFixed(1)}|${u.toFixed(1)}`;
    for (const q of quads) { const k = at(q.ax, q.az, q.u0), l = starts.get(k); if (l) l.push(q); else starts.set(k, [q]); }
    const used = new Set<Quad>(), dir = (q: Quad) => { const l = Math.hypot(q.bx - q.ax, q.bz - q.az) || 1; return [(q.bx - q.ax) / l, (q.bz - q.az) / l]; };
    let bay = 0;
    for (const first of quads) {
      if (used.has(first)) continue;
      const chain = [first]; used.add(first);
      for (;;) {
        const q = chain[chain.length - 1], d = dir(q);
        const next = starts.get(at(q.bx, q.bz, q.u1))?.find((c) => { const e = dir(c); return !used.has(c) && Math.abs(c.v1 - q.v1) < 0.3 && Math.abs(c.v0 - q.v0) < 0.3 && d[0] * e[0] + d[1] * e[1] > SOFT; });
        if (!next) break;
        chain.push(next); used.add(next);
      }
      // 3. whole bays; an even number from three up, so that shopfronts (two bays) fit as well
      const U0 = chain[0].u0, length = chain[chain.length - 1].u1 - U0, want = length / D.bay;
      const bays = want < 0.62 ? 0 : want < 1.5 ? 1 : want < 2.6 ? 2 : Math.max(2, 2 * Math.round(want / 2));
      bay += SHOP - (bay % SHOP);                                        // each wall begins on a shopfront boundary of its own
      const pier = (1 - D.winW) * 0.45 * D.bay, half = Math.min(length / 2, pier);
      const U = (u: number) => (bays ? (bay + ((u - U0) / length) * bays) * D.bay : bay * D.bay + ((u - U0) / length - 0.5) * 2 * half);
      for (const q of chain) for (const i of q.verts) if (!done.has(i)) done.set(i, [U(uv[i * 2]), uv[i * 2 + 1] * vScale]);
      const i = chain[0].verts[0], cs = m.colSize ?? 4, c = m.col;
      out.push({
        edges: chain.map((q) => ({ ax: q.ax, az: q.az, bx: q.bx, bz: q.bz, s0: q.u0 - U0, s1: q.u1 - U0 })), length, bays, kind, seed: bld[i * 4], era: bld[i * 4 + 3], bay0: bay, height, floors,
        low: chain[0].v0, high: chain[0].v1, groundY: chain[0].y0, vScale, tint: c ? [c[i * cs], c[i * cs + 1], c[i * cs + 2]] : [0.5, 0.5, 0.5],
      });
      bay += Math.max(1, bays);
    }
  }
  for (const [i, [a, b]] of done) { uv[i * 2] = a; uv[i * 2 + 1] = b; }
  return out;
}

// ---- modules ------------------------------------------------------------------------------------------------------------------------
type Kit = (typeof data.cities)['paris']['kit'];
/** Share test per building / window: plain multiplications, so a 32-bit shader (facade.ts) and this file agree on every building. */
export const pick = (seed: number, k: number) => { const v = seed * k; return v - Math.floor(v); };
export const SHARE = { balcony: 97.31, shutters: 57.77, closed: 57.3, pier: 41.3, hood: 23.9, quoins: 71.3, bay: 31.7 };
/** Shopfront pier, share of the two bays (facade.ts paints the glass between the same piers). */
export const pierOf = (kind: number, seed: number) => (kind > 2.5 ? 0.09 : pick(seed, SHARE.pier) * 0.05 + 0.12);

/** x, z on the wall; y = height of the piece's origin (real metres above groundY); d = direction along the wall; w, h = size of the opening */
export type Emit = (model: string, x: number, y: number, z: number, dx: number, dz: number, w: number, h: number, vary: number, run: Run) => void;
/** true when (x, z) at height y above ground touches or nearly touches another building */
export interface Surroundings { blocked(x: number, z: number, nx: number, nz: number, y: number, seed: number, reach: number): boolean; flush(x: number, z: number, nx: number, nz: number, y: number, seed: number): boolean; mansard(x: number, z: number, y: number): boolean }

/** What stands around the walls of a tile: other walls (hash of samples every metre) and steep roofs starting at an eave. */
export function surroundings(runs: Run[], roof?: { pos: ArrayLike<number>; index?: ArrayLike<number> | null }): Surroundings {
  const cell = (x: number, z: number) => Math.round(x) * 100003 + Math.round(z), walls = new Map<number, number[]>(), eaves = new Map<number, number[]>();
  for (const r of runs) for (const e of r.edges) {
    const l = e.s1 - e.s0, dx = (e.bx - e.ax) / l, dz = (e.bz - e.az) / l;
    for (let s = 0.25; s < l; s += 0.9) {
      const k = cell(e.ax + dx * s, e.az + dz * s); let a = walls.get(k); if (!a) walls.set(k, (a = []));
      a.push(r.seed, -dz, dx, r.groundY + r.high);
    }
  }
  if (roof) {
    const { pos, index } = roof, n = index ? index.length : pos.length / 3;
    for (let t = 0; t + 2 < n; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => (index ? index[t + k] : t + k) * 3), y = Math.min(pos[a + 1], pos[b + 1], pos[c + 1]);
      const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, up = Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1);
      if (up < 0.2 || up > 0.72 || Math.max(pos[a + 1], pos[b + 1], pos[c + 1]) - y < 1.8) continue;
      const low = [a, b, c].filter((i) => pos[i + 1] < y + 0.1);
      if (low.length < 2) continue;
      const [p, q] = low, l = Math.hypot(pos[q] - pos[p], pos[q + 2] - pos[p + 2]);
      for (let s = 0; s <= l; s += 0.8) { const k = cell(pos[p] + ((pos[q] - pos[p]) * s) / (l || 1), pos[p + 2] + ((pos[q + 2] - pos[p + 2]) * s) / (l || 1)); const e = eaves.get(k); if (e) e.push(y); else eaves.set(k, [y]); }
    }
  }
  const any = (x: number, z: number, test: (a: number[], i: number) => boolean) => {
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const a = walls.get(cell(x + i, z + j)); if (a) for (let k = 0; k < a.length; k += 4) if (test(a, k)) return true; }
    return false;
  };
  return {
    blocked: (x, z, nx, nz, y, seed, reach) => { for (let d = 0.2; d <= reach; d += 1.2) if (any(x + nx * d, z + nz * d, (a, k) => Math.abs(a[k] - seed) > 1e-6 && a[k + 3] > y && a[k + 1] * nx + a[k + 2] * nz < -0.6)) return true; return false; },
    flush: (x, z, nx, nz, y, seed) => any(x, z, (a, k) => Math.abs(a[k] - seed) > 1e-6 && a[k + 3] > y - 0.5 && a[k + 1] * nx + a[k + 2] * nz > 0.9),
    mansard: (x, z, y) => { for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (eaves.get(cell(x + i, z + j))?.some((e) => Math.abs(e - y) < 0.4)) return true; return false; },
  };
}

/** Every module of these walls. The same list for the browser (facadeKit.ts) and Unreal (tools/ue5/export_facades_for_ue.mjs). */
export function placeModules(runs: Run[], city: string, around: Surroundings, emit: Emit) {
  const c = data.cities[(city in data.cities ? city : 'nyc') as keyof typeof data.cities], kit = c.kit as Kit;
  for (const r of runs) {
    const D = dimsOf(city, r.kind), k = 1 / r.vScale, L = r.length, solid = r.kind === 0 || r.kind === 1 || r.kind === 4, gf = D.ground * k, fh = D.floor * k;
    if (r.kind > 4 || L < 0.9 || r.high - r.low < 2.2) continue;
    const at = (s: number) => {
      const e = r.edges.find((q) => s <= q.s1 + 1e-6) ?? r.edges[r.edges.length - 1], l = e.s1 - e.s0, t = s - e.s0, dx = (e.bx - e.ax) / l, dz = (e.bz - e.az) / l;
      return { x: e.ax + dx * t, z: e.az + dz * t, dx, dz };
    };
    const put = (m: string, s: number, y: number, w: number, h: number, vary = 0) => { const p = at(s); emit(m, p.x, y, p.z, p.dx, p.dz, w, h, vary, r); };
    const free = (s: number, y: number, reach: number) => { const p = at(s); return !around.blocked(p.x, p.z, -p.dz, p.dx, r.groundY + y, r.seed, reach); };
    const top = r.high >= r.height - 0.6, mid = (r.low + r.high) / 2, open = free(L / 2, mid, 2.7) || free(L * 0.15, mid, 2.7) || free(L * 0.85, mid, 2.7) || free(L / 2, r.high - 0.5, 2.7);
    if (!open) continue;                                                 // a wall shared with the neighbour
    const rb = r.bays ? L / r.bays : 0, bay = (b: number) => c.balcony > pick(r.seed, SHARE.balcony) && solid && b >= 0;
    const taken = new Set<number>();
    // projecting bays (San Francisco, London): two window bays wide, from the first floor to the eave
    if (solid && r.kind < 2 && r.low < 1 && r.bays >= 2 && r.floors >= 1 && pick(r.seed, SHARE.bay) < kit.bay_windows && free(L / 2, mid, 6)) {
      const pairs = r.bays >> 1;
      for (let i = 0; i < pairs; i++) {
        if (pairs > 1 && i % 2) continue;
        taken.add(2 * i); taken.add(2 * i + 1);
        for (let f = 0; f < r.floors; f++) put('bay_window', (2 * i + 1) * rb, gf + f * fh, Math.min(3.1, 2 * rb * 0.94), fh, pick(r.seed * 7 + i * 0.37 + f * 0.61, 1));
      }
    }
    // windows
    if (solid && r.bays) {
      const hood = pick(r.seed, SHARE.hood) < kit.hoods, shut = pick(r.seed, SHARE.shutters) < c.shutters, w = D.winW * rb, h = D.winH * fh, ac = r.kind < 2 ? kit.ac : 0;
      for (let f = 0; f < r.floors; f++) {
        const y = gf + (f + data.sill) * fh, band = c.bands > 0 && (f === 1 || f === 4);
        if (y < r.low + 0.1 || y + h > r.high - 0.1) continue;
        for (let b = 0; b < r.bays; b++) {
          const s = (b + 0.5) * rb;
          if (taken.has(b) || !free(s, y + h / 2, 1.5)) continue;
          const bal = bay(b) && (c.bands === 0 || band) && free(s, y, 2.7);
          put(hood && f === 1 ? 'surround_hood' : kit.surround, s, y, w, h);
          if (bal) { if (band) put('balcony_long', s, y, rb, 1); else if (kit.balcony_model !== 'balcony_slab' || (b & 1) === 0) put(kit.balcony_model, kit.balcony_model === 'balcony_slab' && r.bays > 1 ? s + rb / 2 : s, y, kit.balcony_model === 'balcony_iron' ? w : kit.balcony_model === 'balcony_slab' && r.bays > 1 ? 1.9 * rb : 0.94 * rb, 1); }
          if (shut) { const q = (r.bay0 + b) * 0.754877 + f * 0.56984 + r.seed * SHARE.closed; put(q - Math.floor(q) < 0.3 ? 'shutters_closed' : 'shutters_open', s, y, w, h); }
          const q = b * 0.618 + f * 0.447 + r.seed * 83.1;
          if (!bal && ac > 0 && q - Math.floor(q) < ac * 0.6) put('ac_unit', s, y - 0.72, 0, 0);
        }
      }
    }
    // curtain walls and offices: uprights between the panes, floor edges
    if ((r.kind === 2 || r.kind === 3) && r.bays) {
      const y0 = Math.max(r.low, gf), h = r.high - y0 - 0.25;
      if (h > 2) for (let b = 0; b <= r.bays; b++) if (free(Math.min(L - 0.05, b * rb), y0 + h / 2, 1.5)) put('mullion', b * rb, y0, 0, h);
      if (r.kind === 2) for (let f = 0; f < r.floors; f++) for (const e of r.edges) { const y = gf + f * fh; if (y > r.low && y < r.high - 1) put('slab_edge', (e.s0 + e.s1) / 2, y, e.s1 - e.s0, data.sill * fh * 0.8); }
    }
    // shopfronts between the piers of every two bays
    if (r.low < 0.6 && r.high > gf + 0.5) {
      for (const e of r.edges) put(solid ? 'belt' : 'slab_edge', (e.s0 + e.s1) / 2, gf - 0.28 * k, e.s1 - e.s0, 0.3 * k);
      for (let i = 0; i + 1 < r.bays; i += 2) {
        const s = (i + 1) * rb, w = 2 * rb * (1 - 2 * pierOf(r.kind, r.seed)), q = r.seed * 61.7 + i * 0.309, v = q - Math.floor(q);
        if (!free(s, 2, 2.7)) continue;
        put(solid ? kit.shop : 'shop_modern', s, 0, w, (D.ground - 0.3) * k, v);
        const a = v * 7.13 - Math.floor(v * 7.13);
        if (solid && a < kit.awnings && free(s, 2, 4)) put('awning', s, (D.ground - 1.2) * k, w, 0, v);
      }
    }
    if (solid && kit.belts) for (let f = 4; f < r.floors; f += 4) for (const e of r.edges) { const y = gf + f * fh; if (y > r.low && y < r.high - 1) put('belt', (e.s0 + e.s1) / 2, y, e.s1 - e.s0, 0.09 * fh); }
    // the top edge: run on round the corner unless the neighbour's front continues the line
    const ends = [0, L].map((s, i) => { const p = at(s), d = i ? 0.8 : -0.8; return !around.flush(p.x + p.dx * d, p.z + p.dz * d, -p.dz, p.dx, r.groundY + r.high, r.seed); });
    if (solid && kit.cornice === 'cornice_classical') {
      const a = ends[0] ? -0.57 : 0, b = L + (ends[1] ? 0.57 : 0), n = Math.max(1, Math.round((b - a) / 2.2)), w = (b - a) / n, h = r.high > 9 ? 0.8 : 0.6;
      for (let i = 0; i < n; i++) put(kit.cornice, a + (i + 0.5) * w, r.high - h + 0.04, w + 0.002, h);
    } else { const m = solid ? kit.cornice : 'coping', h = m === 'coping' ? 0.32 : 0.42; for (const e of r.edges) put(m, (e.s0 + e.s1) / 2, r.high - h + 0.04, e.s1 - e.s0, h); }
    if (solid && r.low < 0.6 && L > 4 && pick(r.seed, SHARE.quoins) < kit.quoins) { if (ends[0]) put('quoins', 0, gf, 0, r.high - gf - 0.6); if (ends[1]) put('quoins_r', L, gf, 0, r.high - gf - 0.6); }
    if (kit.hoist && top && r.kind < 2 && r.low < 1 && L > 4 && L < 9.5 && free(L / 2, r.high - 1, 6)) put('hoist', L / 2, r.high - 0.95, 0, 0);
    if (kit.dormers && r.bays && solid) for (let b = 0; b < r.bays; b += rb < 2.1 && r.bays > 1 ? 2 : 1) {
      const p = at((b + 0.5) * rb); if (around.mansard(p.x, p.z, r.groundY + r.high)) put('dormer', (b + 0.5) * rb, r.high + 0.42, Math.min(1.15, 0.6 * rb), 1.55, pick(r.seed * 11 + b * 0.43, 1));
    }
  }
}
