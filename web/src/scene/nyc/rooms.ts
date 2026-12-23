// Rooms behind glass. Real furnished rooms (tools/nyc/shop_rooms.py, Blender) photographed through their window into one atlas; the shader
// follows the view ray to the room's walls, floor and ceiling and looks the point up in the picture, so the room shifts with the viewer
// like a real one. The same rooms stand as models behind broken walls (breach.ts) and in Unreal.
import * as THREE from 'three/webgpu';
import { clamp, float, floor, max, min, mod, select, texture, vec2 } from 'three/tsl';
import shops from '../../../../data/cities/shops.json';

export const KINDS: string[] = [...shops.kinds, ...shops.homes];
export const HOME0 = shops.kinds.length, CLOSED_KIND = shops.kinds.indexOf('closed');
export const ROOM = shops.room;
const N = 5;
let atlas: THREE.Texture | null = null;
export const getRoomAtlas = () => atlas;
/** Await before the facade materials are built. */
export async function loadRoomAtlas() {
  if (atlas) return;
  const t = await new THREE.TextureLoader().loadAsync('assets/cities/room_atlas.webp');
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
  atlas = t;
}

/** Colour of room `kind` at the point (x, y 0..1 across the window, z 0..1 into the room); gx / gy = screen derivatives of the window's x, y */
export function roomAt(kind: any, x: any, y: any, z: any, gx: any, gy: any) {
  const s = float(1).div(float(1).add(z)), u = clamp(x.sub(0.5).mul(s).add(0.5), 0.012, 0.988), v = clamp(y.sub(0.5).mul(s).add(0.5), 0.015, 0.985);
  const col = mod(kind, N), row = floor(kind.div(N));
  // (sampled inside a branch: the derivatives come from the window's own coordinates, not from the jumps at the room's edges)
  return texture(atlas!, vec2(col.add(u).div(N), float(1).sub(row.add(float(1).sub(v)).div(N)))).grad(gx.div(N), gy.div(N)).rgb;
}

/** Where the ray from o (x, y 0..1 on the glass) along d (room units; z into the room) meets the room */
export function roomHit(o: any, d: any) {
  const far = float(1e4), ax = max(d.x.abs(), 1e-4), ay = max(d.y.abs(), 1e-4), dz = max(d.z, 0.02);
  const tx = select(d.x.greaterThan(0), float(1).sub(o.x), o.x).div(ax), ty = select(d.y.greaterThan(0), float(1).sub(o.y), o.y).div(ay), t = min(min(max(tx, 0), max(ty, 0)), min(float(1).div(dz), far));
  return { x: o.x.add(d.x.mul(t)), y: o.y.add(d.y.mul(t)), z: clamp(dz.mul(t), 0, 1) };
}

/** The shop signs of a city: one row per kind, white letters on black. Generic words (data/cities/shops.json), never a real business's name. */
export function signTexture(city: string): THREE.CanvasTexture {
  const words = (shops.signs as Record<string, string[]>)[(shops.language as Record<string, string>)[city] ?? 'en'], W = 1024, R = 128, n = shops.kinds.length;
  const c = document.createElement('canvas'); c.width = W; c.height = R * n;
  const g = c.getContext('2d')!; g.fillStyle = '#000'; g.fillRect(0, 0, W, R * n); g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  words.forEach((w, i) => {
    let px = 86; const font = () => { g.font = `600 ${px}px "Gill Sans", "Optima", "Noto Sans", "Noto Sans CJK JP", "Helvetica Neue", Arial, sans-serif`; };
    font(); while (g.measureText(w).width > 520 && px > 30) { px -= 4; font(); }
    g.fillText(w, W / 2, R * i + R / 2 + 4);
  });
  const t = new THREE.CanvasTexture(c); t.anisotropy = 4; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}
/** metres one row is wide (its height is the board's 0.64 m) */
export const SIGN_ROW_M = (0.64 * 1024) / 128;

// ---- the rooms as models (shop_rooms.py -- web packs them into rooms.bin; format there)
interface RoomModel { look: number[]; groups: number[][]; pos: Int16Array; nor: Int8Array; mat: Uint16Array; group: Uint8Array; n: number }
export type RoomMat = [r: number, g: number, b: number, rough: number, metal: number, glow: number, surface: number];
export interface RoomPart { pos: number[]; nor: number[]; mat: RoomMat[]; /** x0, x1, y0, y1, z0, z1 (z: metres into the room) */ box: number[]; loose: boolean; solid: boolean }
let models: { rooms: Record<string, RoomModel>; mats: RoomMat[] } | null = null, loading: Promise<void> | null = null;
export const loadRoomModels = () => (loading ??= fetch('assets/cities/rooms.bin').then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.arrayBuffer(); }).then((b) => {
  const n = new DataView(b).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 4, n)));
  let o = 4 + n;
  for (const k in head.rooms) {
    const r = head.rooms[k] as RoomModel;
    r.pos = new Int16Array(b, o, r.n * 9); o += r.n * 18;
    r.mat = new Uint16Array(b, o, r.n); o += r.n * 2;
    r.nor = new Int8Array(b, o, r.n * 9); o += r.n * 9;
    r.group = new Uint8Array(b, o, r.n); o += r.n; o += (4 - (o % 4)) % 4;
  }
  models = head;
}));

/** The room of a kind, furniture placed for a room of w x h x d metres (things on a wall stay on it): shell materials (floor, walls, back, ceiling, trim,
 *  panelling) and its pieces. loose: a car can throw it. */
export function furnish(kind: string, w: number, h: number, d: number): { look: (RoomMat | null)[]; parts: RoomPart[] } | null {
  const r = models?.rooms[kind]; if (!models || !r) return null;
  const W = ROOM.width, D = ROOM.depth, mats = models.mats;
  const place = r.groups.map(([x0, x1, y0, y1, z0, z1]) => {
    const left = x0 < -W / 2 + 0.06, right = x1 > W / 2 - 0.06, back = z1 > D - 0.06, long = z1 - z0 > 2.2, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const sx = (left && right) || x1 - x0 > 3.4 ? w / W : 1, sz = long ? d / D : 1;
    const ox = sx !== 1 ? 0 : left ? (W - w) / 2 : right ? (w - W) / 2 : cx * (w / W - 1), oz = long ? 0 : back ? d - D : cz * (d / D - 1);
    return { sx, sz, ox, oz, oy: y0 > 1 && y1 > ROOM.height - 0.12 ? h - ROOM.height : 0, wall: left || right || back };
  });
  const parts: RoomPart[] = r.groups.map(([x0, x1, y0, y1, z0, z1], i) => {
    const p = place[i], floor = y0 < 0.06, box = [x0 * p.sx + p.ox, x1 * p.sx + p.ox, y0 + p.oy, y1 + p.oy, z0 * p.sz + p.oz, z1 * p.sz + p.oz];
    const loose = floor && !p.wall && x1 - x0 < 1.15 && z1 - z0 < 1.15 && y1 > 0.2 && y1 < 2;
    return { pos: [], nor: [], mat: [], box, loose, solid: floor && !loose && y1 > 0.35 };
  });
  for (let t = 0; t < r.n; t++) {
    const g = r.group[t], p = place[g], q = parts[g]; q.mat.push(mats[r.mat[t]]);
    for (let i = t * 9; i < t * 9 + 9; i += 3) {
      q.pos.push((r.pos[i] / 4000) * p.sx + p.ox, r.pos[i + 1] / 4000 + p.oy, (r.pos[i + 2] / 4000) * p.sz + p.oz);
      q.nor.push(r.nor[i] / 127, r.nor[i + 1] / 127, r.nor[i + 2] / 127);
    }
  }
  return { look: r.look.map((m) => (m < 0 ? null : mats[m])), parts };
}
