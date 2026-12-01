/**
 * Math.ts — Zero-dependency 3D math primitives for the Open-Grid WebGPU renderer.
 *
 * Right-handed, Y-up, metres, column-major 4x4 matrices (matching WGSL `mat4x4<f32>`),
 * Reversed-Z infinite-far clip space [0, 1].
 */

export type Vec3Tuple = readonly [number, number, number];

export class Vector3 {
  x: number;
  y: number;
  z: number;

  constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  set(x: number, y: number, z: number): this {
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }

  copy(v: Vector3): this {
    this.x = v.x;
    this.y = v.y;
    this.z = v.z;
    return this;
  }

  clone(): Vector3 {
    return new Vector3(this.x, this.y, this.z);
  }

  add(v: Vector3): this {
    this.x += v.x;
    this.y += v.y;
    this.z += v.z;
    return this;
  }

  sub(v: Vector3): this {
    this.x -= v.x;
    this.y -= v.y;
    this.z -= v.z;
    return this;
  }

  addScaledVector(v: Vector3, s: number): this {
    this.x += v.x * s;
    this.y += v.y * s;
    this.z += v.z * s;
    return this;
  }

  multiplyScalar(s: number): this {
    this.x *= s;
    this.y *= s;
    this.z *= s;
    return this;
  }

  dot(v: Vector3): number {
    return this.x * v.x + this.y * v.y + this.z * v.z;
  }

  crossVectors(a: Vector3, b: Vector3): this {
    const ax = a.x;
    const ay = a.y;
    const az = a.z;
    const bx = b.x;
    const by = b.y;
    const bz = b.z;
    this.x = ay * bz - az * by;
    this.y = az * bx - ax * bz;
    this.z = ax * by - ay * bx;
    return this;
  }

  lengthSq(): number {
    return this.x * this.x + this.y * this.y + this.z * this.z;
  }

  length(): number {
    return Math.hypot(this.x, this.y, this.z);
  }

  normalize(): this {
    const len = this.length();
    if (len > 1e-12) {
      this.x /= len;
      this.y /= len;
      this.z /= len;
    }
    return this;
  }

  distanceTo(v: Vector3): number {
    return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z);
  }

  lerp(target: Vector3, alpha: number): this {
    this.x += (target.x - this.x) * alpha;
    this.y += (target.y - this.y) * alpha;
    this.z += (target.z - this.z) * alpha;
    return this;
  }

  applyMatrix4(m: Matrix4): this {
    const e = m.elements;
    const vx = this.x;
    const vy = this.y;
    const vz = this.z;
    const invW = 1 / (e[3] * vx + e[7] * vy + e[11] * vz + e[15] || 1);
    this.x = (e[0] * vx + e[4] * vy + e[8] * vz + e[12]) * invW;
    this.y = (e[1] * vx + e[5] * vy + e[9] * vz + e[13]) * invW;
    this.z = (e[2] * vx + e[6] * vy + e[10] * vz + e[14]) * invW;
    return this;
  }

  applyQuaternion(q: Quaternion): this {
    const ux = q.x;
    const uy = q.y;
    const uz = q.z;
    const uw = q.w;
    const vx = this.x;
    const vy = this.y;
    const vz = this.z;
    const tx = 2 * (uy * vz - uz * vy);
    const ty = 2 * (uz * vx - ux * vz);
    const tz = 2 * (ux * vy - uy * vx);
    this.x = vx + uw * tx + (uy * tz - uz * ty);
    this.y = vy + uw * ty + (uz * tx - ux * tz);
    this.z = vz + uw * tz + (ux * ty - uy * tx);
    return this;
  }

  toTuple(): [number, number, number] {
    return [this.x, this.y, this.z];
  }
}

export class Color {
  /** Linear-space RGB components. */
  r: number;
  g: number;
  b: number;

  constructor(rOrHex: number = 1, g?: number, b?: number) {
    if (g === undefined || b === undefined) {
      this.r = 1;
      this.g = 1;
      this.b = 1;
      if (rOrHex !== 1) this.setHex(rOrHex);
    } else {
      this.r = rOrHex;
      this.g = g;
      this.b = b;
    }
  }

  setRGB(r: number, g: number, b: number): this {
    this.r = r;
    this.g = g;
    this.b = b;
    return this;
  }

  /** Converts a 24-bit sRGB hex integer (0xRRGGBB) into linear RGB. */
  setHex(hex: number): this {
    const srgbToLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    this.r = srgbToLinear(((hex >>> 16) & 0xff) / 255);
    this.g = srgbToLinear(((hex >>> 8) & 0xff) / 255);
    this.b = srgbToLinear((hex & 0xff) / 255);
    return this;
  }

  copy(c: Color): this {
    this.r = c.r;
    this.g = c.g;
    this.b = c.b;
    return this;
  }

  clone(): Color {
    return new Color(this.r, this.g, this.b);
  }

  lerp(target: Color, alpha: number): this {
    this.r += (target.r - this.r) * alpha;
    this.g += (target.g - this.g) * alpha;
    this.b += (target.b - this.b) * alpha;
    return this;
  }

  multiplyScalar(s: number): this {
    this.r *= s;
    this.g *= s;
    this.b *= s;
    return this;
  }
}

export type EulerOrder = 'YXZ' | 'XYZ';

export class Euler {
  x: number;
  y: number;
  z: number;
  order: EulerOrder;

  constructor(x = 0, y = 0, z = 0, order: EulerOrder = 'YXZ') {
    this.x = x;
    this.y = y;
    this.z = z;
    this.order = order;
  }

  set(x: number, y: number, z: number, order: EulerOrder = this.order): this {
    this.x = x;
    this.y = y;
    this.z = z;
    this.order = order;
    return this;
  }

  copy(e: Euler): this {
    this.x = e.x;
    this.y = e.y;
    this.z = e.z;
    this.order = e.order;
    return this;
  }
}

export class Quaternion {
  x: number;
  y: number;
  z: number;
  w: number;

  constructor(x = 0, y = 0, z = 0, w = 1) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
  }

  set(x: number, y: number, z: number, w: number): this {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
    return this;
  }

  identity(): this {
    return this.set(0, 0, 0, 1);
  }

  copy(q: Quaternion): this {
    return this.set(q.x, q.y, q.z, q.w);
  }

  clone(): Quaternion {
    return new Quaternion(this.x, this.y, this.z, this.w);
  }

  normalize(): this {
    const len = Math.hypot(this.x, this.y, this.z, this.w);
    if (len < 1e-12) return this.identity();
    const inv = 1 / len;
    this.x *= inv;
    this.y *= inv;
    this.z *= inv;
    this.w *= inv;
    return this;
  }

  setFromAxisAngle(axis: Vector3, radians: number): this {
    const half = radians * 0.5;
    const s = Math.sin(half);
    this.x = axis.x * s;
    this.y = axis.y * s;
    this.z = axis.z * s;
    this.w = Math.cos(half);
    return this;
  }

  setFromEuler(e: Euler): this {
    const cx = Math.cos(e.x * 0.5);
    const sx = Math.sin(e.x * 0.5);
    const cy = Math.cos(e.y * 0.5);
    const sy = Math.sin(e.y * 0.5);
    const cz = Math.cos(e.z * 0.5);
    const sz = Math.sin(e.z * 0.5);

    if (e.order === 'YXZ') {
      this.x = sx * cy * cz + cx * sy * sz;
      this.y = cx * sy * cz - sx * cy * sz;
      this.z = cx * cy * sz - sx * sy * cz;
      this.w = cx * cy * cz + sx * sy * sz;
    } else {
      this.x = sx * cy * cz + cx * sy * sz;
      this.y = cx * sy * cz - sx * cy * sz;
      this.z = cx * cy * sz + sx * sy * cz;
      this.w = cx * cy * cz - sx * sy * sz;
    }
    return this;
  }

  multiplyQuaternions(a: Quaternion, b: Quaternion): this {
    const ax = a.x;
    const ay = a.y;
    const az = a.z;
    const aw = a.w;
    const bx = b.x;
    const by = b.y;
    const bz = b.z;
    const bw = b.w;
    this.x = aw * bx + ax * bw + ay * bz - az * by;
    this.y = aw * by - ax * bz + ay * bw + az * bx;
    this.z = aw * bz + ax * by - ay * bx + az * bw;
    this.w = aw * bw - ax * bx - ay * by - az * bz;
    return this;
  }
}

export class Sphere {
  center: Vector3;
  radius: number;

  constructor(center = new Vector3(), radius = 0) {
    this.center = center;
    this.radius = radius;
  }

  copy(s: Sphere): this {
    this.center.copy(s.center);
    this.radius = s.radius;
    return this;
  }

  applyMatrix4(m: Matrix4): this {
    this.center.applyMatrix4(m);
    this.radius *= m.getMaxScaleOnAxis();
    return this;
  }
}

export class Matrix4 {
  /** Column-major 4x4 elements (WGSL layout). */
  readonly elements = new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);

  identity(): this {
    const e = this.elements;
    e.fill(0);
    e[0] = 1;
    e[5] = 1;
    e[10] = 1;
    e[15] = 1;
    return this;
  }

  copy(m: Matrix4): this {
    this.elements.set(m.elements);
    return this;
  }

  clone(): Matrix4 {
    return new Matrix4().copy(this);
  }

  multiplyMatrices(a: Matrix4, b: Matrix4): this {
    const ae = a.elements;
    const be = b.elements;
    const out = this.elements;
    const tmp = out === ae || out === be ? new Float32Array(16) : out;
    for (let col = 0; col < 4; col++) {
      const c = col * 4;
      const b0 = be[c];
      const b1 = be[c + 1];
      const b2 = be[c + 2];
      const b3 = be[c + 3];
      for (let row = 0; row < 4; row++) {
        tmp[c + row] = ae[row] * b0 + ae[4 + row] * b1 + ae[8 + row] * b2 + ae[12 + row] * b3;
      }
    }
    if (tmp !== out) out.set(tmp);
    return this;
  }

  compose(position: Vector3, quaternion: Quaternion, scale: Vector3): this {
    const e = this.elements;
    const x = quaternion.x;
    const y = quaternion.y;
    const z = quaternion.z;
    const w = quaternion.w;
    const xx = x * x;
    const yy = y * y;
    const zz = z * z;
    const xy = x * y;
    const xz = x * z;
    const yz = y * z;
    const wx = w * x;
    const wy = w * y;
    const wz = w * z;

    const sx = scale.x;
    const sy = scale.y;
    const sz = scale.z;

    e[0] = (1 - 2 * (yy + zz)) * sx;
    e[1] = 2 * (xy + wz) * sx;
    e[2] = 2 * (xz - wy) * sx;
    e[3] = 0;

    e[4] = 2 * (xy - wz) * sy;
    e[5] = (1 - 2 * (xx + zz)) * sy;
    e[6] = 2 * (yz + wx) * sy;
    e[7] = 0;

    e[8] = 2 * (xz + wy) * sz;
    e[9] = 2 * (yz - wx) * sz;
    e[10] = (1 - 2 * (xx + yy)) * sz;
    e[11] = 0;

    e[12] = position.x;
    e[13] = position.y;
    e[14] = position.z;
    e[15] = 1;
    return this;
  }

  getMaxScaleOnAxis(): number {
    const e = this.elements;
    const sx = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
    const sy = e[4] * e[4] + e[5] * e[5] + e[6] * e[6];
    const sz = e[8] * e[8] + e[9] * e[9] + e[10] * e[10];
    return Math.sqrt(Math.max(sx, sy, sz));
  }

  /** Right-handed look-at view matrix with parallel-up fallback so the basis never degenerates. */
  makeLookAtView(eye: Vec3Tuple, target: Vec3Tuple, up: Vec3Tuple = [0, 1, 0]): this {
    const out = this.elements;
    let fx = target[0] - eye[0];
    let fy = target[1] - eye[1];
    let fz = target[2] - eye[2];
    const fl = Math.hypot(fx, fy, fz);
    if (fl < 1e-9) {
      fx = 0;
      fy = 0;
      fz = -1;
    } else {
      fx /= fl;
      fy /= fl;
      fz /= fl;
    }
    let sx = fy * up[2] - fz * up[1];
    let sy = fz * up[0] - fx * up[2];
    let sz = fx * up[1] - fy * up[0];
    let sl = Math.hypot(sx, sy, sz);
    if (sl < 1e-6) {
      const ax = Math.abs(fx);
      const ay = Math.abs(fy);
      const az = Math.abs(fz);
      const alt: Vec3Tuple = ay <= ax && ay <= az ? [0, 1, 0] : ax <= az ? [1, 0, 0] : [0, 0, 1];
      sx = fy * alt[2] - fz * alt[1];
      sy = fz * alt[0] - fx * alt[2];
      sz = fx * alt[1] - fy * alt[0];
      sl = Math.hypot(sx, sy, sz);
      if (sl < 1e-6) {
        sx = 1;
        sy = 0;
        sz = 0;
        sl = 1;
      }
    }
    sx /= sl;
    sy /= sl;
    sz /= sl;

    const ux = sy * fz - sz * fy;
    const uy = sz * fx - sx * fz;
    const uz = sx * fy - sy * fx;

    out[0] = sx;
    out[1] = ux;
    out[2] = -fx;
    out[3] = 0;
    out[4] = sy;
    out[5] = uy;
    out[6] = -fy;
    out[7] = 0;
    out[8] = sz;
    out[9] = uz;
    out[10] = -fz;
    out[11] = 0;
    out[12] = -(sx * eye[0] + sy * eye[1] + sz * eye[2]);
    out[13] = -(ux * eye[0] + uy * eye[1] + uz * eye[2]);
    out[14] = fx * eye[0] + fy * eye[1] + fz * eye[2];
    out[15] = 1;
    return this;
  }

  /** Reversed-Z infinite-far projection for WebGPU [0, 1] clip depth (near -> 1.0, inf -> 0.0). */
  makePerspectiveReversedZ(fovYRad: number, aspect: number, near: number): this {
    const out = this.elements;
    const f = 1 / Math.tan(fovYRad * 0.5);
    out.fill(0);
    out[0] = f / Math.max(aspect, 1e-4);
    out[5] = f;
    out[11] = -1;
    out[14] = near;
    return this;
  }

  /** Standard [0, 1] depth perspective projection (for spotlight shadow maps: near -> 0.0, far -> 1.0). */
  makePerspectiveStandardZ(fovYRad: number, aspect: number, near: number, far: number): this {
    const out = this.elements;
    const f = 1 / Math.tan(fovYRad * 0.5);
    const nf = 1 / (near - far);
    out.fill(0);
    out[0] = f / Math.max(aspect, 1e-4);
    out[5] = f;
    out[10] = far * nf;
    out[11] = -1;
    out[14] = far * near * nf;
    return this;
  }

  /**
   * Standard [0, 1] depth orthographic projection (used for shadow cascades: z in [-near, -far] -> [0, 1]).
   */
  makeOrthographic(left: number, right: number, bottom: number, top: number, near: number, far: number): this {
    const out = this.elements;
    const rl = 1 / (right - left);
    const tb = 1 / (top - bottom);
    const fn = 1 / (far - near);
    out.fill(0);
    out[0] = 2 * rl;
    out[5] = 2 * tb;
    out[10] = -fn;
    out[12] = -(right + left) * rl;
    out[13] = -(top + bottom) * tb;
    out[14] = -near * fn;
    out[15] = 1;
    return this;
  }

  /**
   * Gribb-Hartmann frustum planes for [0, 1] clip depth (normalized so dot(n, p) + d = metric signed distance).
   * Order: left, right, bottom, top, far (z>=0), near (z<=w).
   */
  extractFrustumPlanes(out: Float32Array, offset = 0): void {
    const m = this.elements;
    const specs: ReadonlyArray<readonly [number, number, number]> = [
      [3, 1, 0],
      [3, -1, 0],
      [3, 1, 1],
      [3, -1, 1],
      [2, 0, -1],
      [3, -1, 2],
    ];
    for (let i = 0; i < 6; i++) {
      const [ra, sign, rb] = specs[i];
      const p0 = m[ra] + (rb >= 0 ? sign * m[rb] : 0);
      const p1 = m[4 + ra] + (rb >= 0 ? sign * m[4 + rb] : 0);
      const p2 = m[8 + ra] + (rb >= 0 ? sign * m[8 + rb] : 0);
      const p3 = m[12 + ra] + (rb >= 0 ? sign * m[12 + rb] : 0);
      const len = Math.hypot(p0, p1, p2);
      const o = offset + i * 4;
      if (len < 1e-6) {
        out[o] = 0;
        out[o + 1] = 0;
        out[o + 2] = 0;
        out[o + 3] = 1e30;
      } else {
        out[o] = p0 / len;
        out[o + 1] = p1 / len;
        out[o + 2] = p2 / len;
        out[o + 3] = p3 / len;
      }
    }
  }
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

export function wrapAngle(rad: number): number {
  return rad - Math.PI * 2 * Math.round(rad / (Math.PI * 2));
}

export function expLerpAlpha(rate: number, dt: number): number {
  return 1 - Math.exp(-rate * Math.max(0, dt));
}

/** Radical-inverse Halton sequence value in (0, 1) for 1-based index `i` and prime `base`. */
export function halton(index: number, base: number): number {
  let f = 1;
  let r = 0;
  let i = Math.max(1, index | 0);
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

/** 16-sample Halton (2, 3) sub-pixel jitter converted to WebGPU NDC offsets for a `width x height` target. */
export function halton23JitterNdc(frameIndex: number, width: number, height: number): [number, number] {
  const sample = (frameIndex % 16) + 1;
  const jx = halton(sample, 2) - 0.5;
  const jy = halton(sample, 3) - 0.5;
  return [(jx * 2) / Math.max(width, 1), (jy * 2) / Math.max(height, 1)];
}
