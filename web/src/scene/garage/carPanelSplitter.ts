// Modular Car Panel Partitioner & Precision Hinge Rig (Open Grid):
// Makes EVERY hero vehicle genuinely modular in the garage & showroom:
//  - Preserves authored modular nodes (`door_L`, `door_R`, `hood`, `hood_inner`, `hood_vent*`,
//    `gt3_livery_door_*`, `trunk`, `mirror_L/R`) on GLBs that ship them (vela_gt, tornado_gt, tornado_gt3).
//  - For unified-body GLBs (v4/v5 Sketchfab & custom cars), performs exact Sutherland-Hodgman
//    convex half-space triangle plane-clipping along real automotive shut-lines derived from the
//    car's measured wheel arches & greenhouse profile — producing razor-clean real `door_L`,
//    `door_R`, `hood`, and `trunk` meshes (with zero fake floating box overlays and zero gaps).
//  - Mounts every panel on a dedicated model-space hinge `THREE.Group` pivot at its exact physical
//    hinge axis (immune to meshopt/quantization node scale bugs) + live telescoping hydraulic struts,
//    sculpted inner door cards, and authentic engine bay / frunk / trunk detailing.
import * as THREE from 'three/webgpu';
import type { HingeStyle } from '../parts/modular';

export interface ModularPanelRig {
  readonly doorLPivot: THREE.Group;
  readonly doorRPivot: THREE.Group;
  readonly hoodPivot: THREE.Group;
  readonly trunkPivot: THREE.Group;
  readonly doorLBox: THREE.Box3;
  readonly doorRBox: THREE.Box3;
  readonly hoodBox: THREE.Box3;
  readonly trunkBox: THREE.Box3;
  readonly scissorDoors: boolean;
  /** garage choice: how the doors open ('stock' = the car's own way) */
  doorStyle: HingeStyle;
  /** the door pivots' closed positions, the belt line, and the cut roof skin's extent (null: open car or glass roof) */
  readonly doorLRest: THREE.Vector3;
  readonly doorRRest: THREE.Vector3;
  readonly beltY: number;
  readonly roofBox: THREE.Box3 | null;
  /** Run `fn` with every hinged panel shut (parts are built from the panels' closed shape), then put them back. */
  whileShut<T>(fn: () => T): T;
  readonly midRearEngine: boolean;
  /** Calibrated max opening angle (rad) for hood & trunk (shallower on wide supercar clamshells). */
  readonly hoodMaxAngle: number;
  readonly trunkMaxAngle: number;
  /** Update live telescoping gas struts & cavity/liner visibility for the current open fractions (0..1). */
  updateVisuals(doorLFrac: number, doorRFrac: number, hoodFrac: number, trunkFrac: number): void;
  /** Sync only the hood bay, underside liner & telescoping hood struts (used by CarCustomizer.setHoodOpen). */
  setHoodVisual(hoodFrac: number): void;
  /** All hinge pivots, attached panels, and cavity groups that must stay out of static merge & matrix freeze. */
  ownedNodes(): THREE.Object3D[];
}

const SCISSOR_RE = /valenza_sp3|valenza_fiamma|kronos|aether|basilisk|strix/i;
const MID_REAR_RE = /falcorn_9r|falcorn_hellhound|aether|basilisk|kronos|valenza_sp3|valenza_fiamma|strix/i;

const SKIP_SPLIT_NODE_RE = /^(wheel|caliper|disc|interior|seat|dash|steering|driver|helmet|shadow|blur|beam|flame|underbody|wheel_well|bumper_|wing|spoiler|splitter|diffuser|skirt|exhaust|badge_|plate|headlight|taillight|lamp|drl|lens|modular_|cabin_|tub|wiper|antenna|light_)/i;
const SKIP_SPLIT_MAT_RE = /^(wheel|tyre|tire|rim|caliper|disc|brake|interior|seat|dash|carpet|fabric|stitch|alcantara|leather|headlight|taillight|lamp|drl|lens|light|emissive|chrome_lamp|plate|badge|exhaust|underbody|wiper)/i;
const GLASS_RE = /glass|window|windscreen|windshield|backlight/i;

interface ClipPlane {
  nx: number;
  ny: number;
  nz: number;
  /** Inside satisfies nx*x + ny*y + nz*z >= d */
  d: number;
}

interface ClipVert {
  px: number; py: number; pz: number;
  nx: number; ny: number; nz: number;
  u: number; v: number;
  u1: number; v1: number;
}

interface TriBuf {
  pos: number[];
  nor: number[];
  uv: number[];
  uv1: number[];
  hasUv: boolean;
  hasUv1: boolean;
}

function makeTriBuf(hasUv: boolean, hasUv1: boolean): TriBuf {
  return { pos: [], nor: [], uv: [], uv1: [], hasUv, hasUv1 };
}

function pushTri(b: TriBuf, a: ClipVert, c: ClipVert, d: ClipVert) {
  b.pos.push(a.px, a.py, a.pz, c.px, c.py, c.pz, d.px, d.py, d.pz);
  b.nor.push(a.nx, a.ny, a.nz, c.nx, c.ny, c.nz, d.nx, d.ny, d.nz);
  if (b.hasUv) b.uv.push(a.u, a.v, c.u, c.v, d.u, d.v);
  if (b.hasUv1) b.uv1.push(a.u1, a.v1, c.u1, c.v1, d.u1, d.v1);
}

function emitFan(b: TriBuf, poly: ClipVert[]) {
  for (let i = 1; i + 1 < poly.length; i++) {
    pushTri(b, poly[0], poly[i], poly[i + 1]);
  }
}

function lerpVert(a: ClipVert, b: ClipVert, t: number): ClipVert {
  const nx = a.nx + (b.nx - a.nx) * t;
  const ny = a.ny + (b.ny - a.ny) * t;
  const nz = a.nz + (b.nz - a.nz) * t;
  const len = Math.hypot(nx, ny, nz) || 1;
  return {
    px: a.px + (b.px - a.px) * t,
    py: a.py + (b.py - a.py) * t,
    pz: a.pz + (b.pz - a.pz) * t,
    nx: nx / len,
    ny: ny / len,
    nz: nz / len,
    u: a.u + (b.u - a.u) * t,
    v: a.v + (b.v - a.v) * t,
    u1: a.u1 + (b.u1 - a.u1) * t,
    v1: a.v1 + (b.v1 - a.v1) * t,
  };
}

/** Split a convex polygon by one plane into inside (dot >= d) and outside (dot < d) polygons. */
function splitPolyByPlane(poly: ClipVert[], p: ClipPlane): { inside: ClipVert[]; outside: ClipVert[] } {
  const inside: ClipVert[] = [];
  const outside: ClipVert[] = [];
  const n = poly.length;
  if (n < 3) return { inside, outside };
  const eps = 1e-6;
  let prev = poly[n - 1];
  let prevDist = p.nx * prev.px + p.ny * prev.py + p.nz * prev.pz - p.d;
  let prevIn = prevDist >= -eps;
  for (let i = 0; i < n; i++) {
    const cur = poly[i];
    const curDist = p.nx * cur.px + p.ny * cur.py + p.nz * cur.pz - p.d;
    const curIn = curDist >= -eps;
    if (curIn !== prevIn) {
      const denom = prevDist - curDist;
      const t = Math.abs(denom) > 1e-9 ? Math.max(0, Math.min(1, prevDist / denom)) : 0.5;
      const mid = lerpVert(prev, cur, t);
      inside.push(mid);
      outside.push(mid);
    }
    if (curIn) inside.push(cur);
    else outside.push(cur);
    prev = cur;
    prevDist = curDist;
    prevIn = curIn;
  }
  return { inside, outside };
}

/**
 * Exact convex region splitter: routes all geometry inside the intersection of `planes` into `panelOut`
 * and every remaining piece outside into `remOut`, guaranteeing panelOut ∪ remOut === input with zero gaps.
 */
function routeTriByPlanes(a: ClipVert, b: ClipVert, c: ClipVert, planes: ClipPlane[], panelOut: TriBuf, remOut: TriBuf): void {
  // Fast reject/accept before allocating polygon arrays
  let allInside = true;
  for (let pi = 0; pi < planes.length; pi++) {
    const p = planes[pi];
    const d0 = p.nx * a.px + p.ny * a.py + p.nz * a.pz - p.d;
    const d1 = p.nx * b.px + p.ny * b.py + p.nz * b.pz - p.d;
    const d2 = p.nx * c.px + p.ny * c.py + p.nz * c.pz - p.d;
    if (d0 < 0 && d1 < 0 && d2 < 0) {
      pushTri(remOut, a, b, c);
      return;
    }
    if (d0 < 0 || d1 < 0 || d2 < 0) allInside = false;
  }
  if (allInside) {
    pushTri(panelOut, a, b, c);
    return;
  }
  let cur: ClipVert[] = [a, b, c];
  for (let pi = 0; pi < planes.length; pi++) {
    const { inside, outside } = splitPolyByPlane(cur, planes[pi]);
    if (outside.length >= 3) emitFan(remOut, outside);
    cur = inside;
    if (cur.length < 3) return;
  }
  if (cur.length >= 3) emitFan(panelOut, cur);
}

function buildGeometryFromBuf(buf: TriBuf, pivotOffset?: THREE.Vector3): THREE.BufferGeometry | null {
  if (buf.pos.length < 9) return null;
  const g = new THREE.BufferGeometry();
  const pos = new Float32Array(buf.pos.length);
  if (pivotOffset) {
    const ox = pivotOffset.x, oy = pivotOffset.y, oz = pivotOffset.z;
    for (let i = 0; i < buf.pos.length; i += 3) {
      pos[i] = buf.pos[i] - ox;
      pos[i + 1] = buf.pos[i + 1] - oy;
      pos[i + 2] = buf.pos[i + 2] - oz;
    }
  } else {
    pos.set(buf.pos);
  }
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(buf.nor), 3));
  if (buf.hasUv && buf.uv.length) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(buf.uv), 2));
  if (buf.hasUv1 && buf.uv1.length) g.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(buf.uv1), 2));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/** Measure exact model-space vertex bounds and edge height for a list of objects. */
function measureNodesModelSpace(
  model: THREE.Object3D,
  nodes: THREE.Object3D[],
  edgeMode: 'minZ' | 'maxZ' | 'frontOuterX' | 'none' = 'none',
  side: 1 | -1 = 1,
): { box: THREE.Box3; edgeY: number; edgeX: number } {
  model.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(model.matrixWorld).invert();
  const m = new THREE.Matrix4();
  const v = new THREE.Vector3();
  const box = new THREE.Box3();
  const pts: number[] = [];
  for (const root of nodes) {
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      const p = mesh.isMesh ? mesh.geometry?.attributes.position : null;
      if (!p) return;
      m.multiplyMatrices(inv, mesh.matrixWorld);
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(m);
        box.expandByPoint(v);
        if (edgeMode !== 'none') pts.push(v.x, v.y, v.z);
      }
    });
  }
  let edgeY = box.isEmpty() ? 0.75 : (box.min.y + box.max.y) * 0.5;
  let edgeX = box.isEmpty() ? side * 0.85 : (side > 0 ? box.max.x : box.min.x);
  if (!box.isEmpty() && pts.length > 0 && edgeMode !== 'none') {
    if (edgeMode === 'minZ' || edgeMode === 'maxZ') {
      const targetZ = edgeMode === 'minZ' ? box.min.z : box.max.z;
      let sumY = 0, cnt = 0, maxEdgeY = -Infinity;
      for (let i = 0; i < pts.length; i += 3) {
        if (Math.abs(pts[i + 2] - targetZ) < 0.085) {
          sumY += pts[i + 1];
          if (pts[i + 1] > maxEdgeY) maxEdgeY = pts[i + 1];
          cnt++;
        }
      }
      if (cnt > 0) {
        // Blend average & upper cowl lip so hood/trunk hinge sits flush just under the outer skin
        edgeY = (sumY / cnt) * 0.45 + maxEdgeY * 0.55;
      }
    } else if (edgeMode === 'frontOuterX') {
      let bestX = side > 0 ? -Infinity : Infinity;
      for (let i = 0; i < pts.length; i += 3) {
        if (pts[i + 2] > box.max.z - 0.14) {
          if (side > 0 && pts[i] > bestX) bestX = pts[i];
          if (side < 0 && pts[i] < bestX) bestX = pts[i];
        }
      }
      if (Number.isFinite(bestX)) edgeX = bestX;
    }
  }
  return { box, edgeY, edgeX };
}

interface StrutPair {
  body: THREE.Mesh;
  rod: THREE.Mesh;
  baseModel: THREE.Vector3;
  tipLocal: THREE.Vector3;
  pivot: THREE.Group;
}

const _strutStart = new THREE.Vector3();
const _strutEnd = new THREE.Vector3();
const _strutDir = new THREE.Vector3();
const _strutMid = new THREE.Vector3();
const _upY = new THREE.Vector3(0, 1, 0);

function updateStrutPair(s: StrutPair, visible: boolean): void {
  s.body.visible = visible;
  s.rod.visible = visible;
  if (!visible) return;
  _strutStart.copy(s.baseModel);
  _strutEnd.copy(s.tipLocal).applyQuaternion(s.pivot.quaternion).add(s.pivot.position);
  _strutDir.subVectors(_strutEnd, _strutStart);
  const len = _strutDir.length();
  if (len < 0.04) { s.body.visible = s.rod.visible = false; return; }
  _strutDir.multiplyScalar(1 / len);
  const bodyLen = Math.min(len * 0.56, 0.28);
  const rodLen = Math.max(0.03, len - bodyLen * 0.65);

  _strutMid.copy(_strutStart).addScaledVector(_strutDir, bodyLen * 0.5);
  s.body.position.copy(_strutMid);
  s.body.scale.set(1, bodyLen, 1);
  s.body.quaternion.setFromUnitVectors(_upY, _strutDir);

  _strutMid.copy(_strutEnd).addScaledVector(_strutDir, -rodLen * 0.5);
  s.rod.position.copy(_strutMid);
  s.rod.scale.set(1, rodLen, 1);
  s.rod.quaternion.setFromUnitVectors(_upY, _strutDir);
}

/**
 * Prepare real modular doors, hood, and trunk on `model` in model space (`x = left, y = up, z = forward`).
 * Must be called BEFORE `new CarCustomizer(...)` and BEFORE `mergeStatic()` so:
 *  - Aftermarket hoods automatically bind to the real `hood` mesh on all 24 cars;
 *  - `mergeStatic()` keeps all 4 hinge pivots & their children unmerged and dynamically updatable.
 */
export function prepareModularCarPanels(
  model: THREE.Object3D,
  wheelNodes: THREE.Object3D[],
  carTag: string,
): ModularPanelRig {
  model.updateMatrixWorld(true);
  const invModel = new THREE.Matrix4().copy(model.matrixWorld).invert();
  const scissorDoors = SCISSOR_RE.test(carTag);
  const midRearEngine = MID_REAR_RE.test(carTag);

  // 1. Measure wheels in model space
  let frontAxleZ = 1.25;
  let rearAxleZ = -1.28;
  let wheelR = 0.34;
  if (wheelNodes.length >= 4) {
    const fz: number[] = [];
    const rz: number[] = [];
    const rs: number[] = [];
    for (const wn of wheelNodes) {
      const wb = measureNodesModelSpace(model, [wn]).box;
      if (wb.isEmpty()) continue;
      const cz = (wb.min.z + wb.max.z) * 0.5;
      const r = Math.max(wb.max.y - wb.min.y, wb.max.z - wb.min.z) * 0.5;
      if (cz >= 0) fz.push(cz);
      else rz.push(cz);
      if (r > 0.15 && r < 0.65) rs.push(r);
    }
    if (fz.length) frontAxleZ = fz.reduce((a, b) => a + b, 0) / fz.length;
    if (rz.length) rearAxleZ = rz.reduce((a, b) => a + b, 0) / rz.length;
    if (rs.length) wheelR = rs.reduce((a, b) => a + b, 0) / rs.length;
  }
  const wheelbase = Math.max(2.0, frontAxleZ - rearAxleZ);

  // 2. Detect any authored named modular panels already present in the GLB
  const namedDoorL: THREE.Object3D[] = [];
  const namedDoorR: THREE.Object3D[] = [];
  const namedHood: THREE.Object3D[] = [];
  const namedTrunk: THREE.Object3D[] = [];
  const namedMirrorsL: THREE.Object3D[] = [];
  const namedMirrorsR: THREE.Object3D[] = [];

  model.traverse((o) => {
    if (o === model || !o.name) return;
    const n = o.name.toLowerCase();
    if (/^(door_?l|gt3_livery_door_l)$/.test(n)) namedDoorL.push(o);
    else if (/^(door_?r|gt3_livery_door_r)$/.test(n)) namedDoorR.push(o);
    else if (/^(hood|hood_inner|hood_vent(_[lr])?)$/.test(n)) namedHood.push(o);
    else if (/^(trunk|boot|decklid|engine_cover)$/.test(n)) namedTrunk.push(o);
    else if (/^mirror(_stalk)?_l$/.test(n)) namedMirrorsL.push(o);
    else if (/^mirror(_stalk)?_r$/.test(n)) namedMirrorsR.push(o);
  });

  const hasNamedDoorL = namedDoorL.length > 0;
  const hasNamedDoorR = namedDoorR.length > 0;
  const hasNamedHood = namedHood.some((o) => o.name.toLowerCase() === 'hood');
  const hasNamedTrunk = namedTrunk.length > 0;

  // 3. Scan exterior body vertices for bounds & longitudinal roof/cowl/deck profile
  const wheelSet = new Set<THREE.Object3D>(wheelNodes);
  const isSkippedForBody = (obj: THREE.Object3D): boolean => {
    for (let p: THREE.Object3D | null = obj; p && p !== model; p = p.parent) {
      if (wheelSet.has(p) || SKIP_SPLIT_NODE_RE.test(p.name)) return true;
    }
    return false;
  };
  const bodyBox = new THREE.Box3();
  const SLICES = 48;
  const centerTopY = new Float32Array(SLICES).fill(-Infinity);
  const candidateMeshes: { mesh: THREE.Mesh; isGlass: boolean }[] = [];
  const namedSet = new Set<THREE.Object3D>([...namedDoorL, ...namedDoorR, ...namedHood, ...namedTrunk, ...namedMirrorsL, ...namedMirrorsR]);
  const insideNamed = (o: THREE.Object3D) => {
    for (let p: THREE.Object3D | null = o; p && p !== model; p = p.parent) if (namedSet.has(p)) return true;
    return false;
  };

  const m4 = new THREE.Matrix4();
  const v3 = new THREE.Vector3();
  const allBodyPts: number[] = [];

  model.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry?.attributes.position || Array.isArray(mesh.material)) return;
    if (isSkippedForBody(mesh)) return;
    let hidden = false;
    for (let p: THREE.Object3D | null = mesh; p && p !== model; p = p.parent) if (!p.visible) hidden = true;
    if (hidden) return;
    const matName = (mesh.material as THREE.Material)?.name ?? '';
    const isGlass = GLASS_RE.test(mesh.name) || GLASS_RE.test(matName);
    if (!isGlass && SKIP_SPLIT_MAT_RE.test(matName)) return;

    const pos = mesh.geometry.attributes.position;
    m4.multiplyMatrices(invModel, mesh.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      v3.fromBufferAttribute(pos, i).applyMatrix4(m4);
      bodyBox.expandByPoint(v3);
      allBodyPts.push(v3.x, v3.y, v3.z);
    }
    if (!insideNamed(mesh)) {
      candidateMeshes.push({ mesh, isGlass });
    }
  });

  if (bodyBox.isEmpty()) {
    bodyBox.set(new THREE.Vector3(-0.95, 0.12, -2.25), new THREE.Vector3(0.95, 1.32, 2.25));
  }
  const halfW = Math.max(Math.abs(bodyBox.max.x), Math.abs(bodyBox.min.x), 0.78);
  const bodyH = Math.max(0.75, bodyBox.max.y - bodyBox.min.y);
  const bodyLen = Math.max(3.2, bodyBox.max.z - bodyBox.min.z);
  const zMin = bodyBox.min.z;
  const zMax = bodyBox.max.z;

  for (let i = 0; i < allBodyPts.length; i += 3) {
    const x = allBodyPts[i], y = allBodyPts[i + 1], z = allBodyPts[i + 2];
    if (Math.abs(x) < halfW * 0.38) {
      const idx = Math.max(0, Math.min(SLICES - 1, Math.floor(((z - zMin) / bodyLen) * SLICES)));
      if (y > centerTopY[idx]) centerTopY[idx] = y;
    }
  }
  // Find highest roof slice index
  let peakIdx = Math.floor(SLICES * 0.45);
  let peakY = -Infinity;
  for (let i = 4; i < SLICES - 4; i++) {
    if (centerTopY[i] > peakY) { peakY = centerTopY[i]; peakIdx = i; }
  }
  const sliceZ = (idx: number) => zMin + ((idx + 0.5) / SLICES) * bodyLen;

  // Walk forward (+Z) from roof peak to find exact windshield-to-hood cowl crease
  const cowlThreshY = bodyBox.min.y + bodyH * 0.72;
  let cowlZ = frontAxleZ - wheelbase * 0.16;
  for (let i = peakIdx + 1; i < SLICES - 2; i++) {
    if (centerTopY[i] > -Infinity && centerTopY[i] <= cowlThreshY) {
      cowlZ = sliceZ(i);
      break;
    }
  }
  cowlZ = THREE.MathUtils.clamp(cowlZ, frontAxleZ - wheelbase * 0.28, frontAxleZ + 0.04);

  // Walk backward (-Z) from roof peak to find exact rear-glass-to-trunk deck hinge
  const deckThreshY = bodyBox.min.y + bodyH * 0.78;
  let rearDeckZ = rearAxleZ + wheelbase * 0.10;
  for (let i = peakIdx - 1; i >= 2; i--) {
    if (centerTopY[i] > -Infinity && centerTopY[i] <= deckThreshY) {
      rearDeckZ = sliceZ(i);
      break;
    }
  }
  rearDeckZ = THREE.MathUtils.clamp(rearDeckZ, rearAxleZ - 0.18, rearAxleZ + wheelbase * 0.22);

  // 4. Compute exact automotive shut-line bounds
  let doorMaxZ = Math.min(cowlZ + 0.10, frontAxleZ - wheelR * 1.08);
  let doorMinZ = Math.max(rearAxleZ + wheelR * 1.10, doorMaxZ - Math.min(1.22, wheelbase * 0.45));
  if (hasNamedDoorL && hasNamedDoorR) {   // a real door: only the window above IT opens with it (a 4-door's rear window stays)
    const b = measureNodesModelSpace(model, namedDoorL).box;
    if (!b.isEmpty()) { doorMinZ = b.min.z; doorMaxZ = b.max.z; }
  }
  const doorMinY = bodyBox.min.y + Math.max(0.13, bodyH * 0.12);
  const doorMaxY = bodyBox.max.y - Math.max(0.085, bodyH * 0.08);
  const beltY = bodyBox.min.y + bodyH * 0.54;
  // Frameless coupe doors: opaque door body stops right at the beltline shoulder so A/B-pillars & roof rails stay solid!
  const doorMetalMaxY = beltY + Math.max(0.04, bodyH * 0.045);

  const hoodMinZ = cowlZ;
  const hoodMaxZ = Math.max(hoodMinZ + 0.45, zMax - Math.max(0.24, bodyLen * 0.062));
  const hoodRearHalfW = halfW * 0.61;
  const hoodFrontHalfW = halfW * 0.49;

  const trunkMaxZ = rearDeckZ;
  const trunkMinZ = Math.min(trunkMaxZ - 0.34, zMin + Math.max(0.18, bodyLen * 0.048));
  const trunkFrontHalfW = halfW * 0.58;
  const trunkRearHalfW = halfW * 0.50;
  const trunkMaxY = bodyBox.min.y + bodyH * 0.80;

  // Build exact linear-taper convex clip planes for Hood & Trunk
  const makeTaperXPlanes = (zA: number, wA: number, zB: number, wB: number): [ClipPlane, ClipPlane] => {
    // Boundary x = wA + s * (z - zA), where s = (wB - wA) / (zB - zA)
    // Inside left boundary:  x <= wA + s*(z - zA)  =>  -x + s*z >= -(wA - s*zA)
    // Inside right boundary: x >= -(wA + s*(z - zA)) => +x + s*z >= -(wA - s*zA)
    const s = (wB - wA) / Math.max(0.05, zB - zA);
    const invLen = 1 / Math.hypot(1, s);
    const rhs = -(wA - s * zA) * invLen;
    return [
      { nx: -invLen, ny: 0, nz: s * invLen, d: rhs },
      { nx: invLen, ny: 0, nz: s * invLen, d: rhs },
    ];
  };

  const [hoodLeftP, hoodRightP] = makeTaperXPlanes(hoodMinZ, hoodRearHalfW, hoodMaxZ, hoodFrontHalfW);
  const hoodPlanes: ClipPlane[] = [
    { nx: 0, ny: 0, nz: 1, d: hoodMinZ },
    { nx: 0, ny: 0, nz: -1, d: -hoodMaxZ },
    hoodLeftP,
    hoodRightP,
  ];

  const [trunkLeftP, trunkRightP] = makeTaperXPlanes(trunkMinZ, trunkRearHalfW, trunkMaxZ, trunkFrontHalfW);
  const trunkPlanes: ClipPlane[] = [
    { nx: 0, ny: 0, nz: 1, d: trunkMinZ },
    { nx: 0, ny: 0, nz: -1, d: -trunkMaxZ },
    { nx: 0, ny: -1, nz: 0, d: -trunkMaxY },
    trunkLeftP,
    trunkRightP,
  ];

  // Bumpers and roof of a one-piece body: the fascia ahead of the front arches (behind the rear ones) up to the hood's
  // (boot lid's) edge, and the roof skin between the screens. The hood and boot are taken first (step 5).
  const topAt = (z: number) => { const y = centerTopY[Math.max(0, Math.min(SLICES - 1, Math.floor(((z - zMin) / bodyLen) * SLICES)))]; return Number.isFinite(y) ? y : bodyBox.min.y + bodyH * 0.6; };
  const frontSeamZ = frontAxleZ + wheelR * 1.14, rearSeamZ = rearAxleZ - wheelR * 1.14;
  const frontTopY = THREE.MathUtils.clamp(topAt(hoodMaxZ + 0.03), bodyBox.min.y + bodyH * 0.40, bodyBox.min.y + bodyH * 0.66);
  const rearTopY = THREE.MathUtils.clamp(topAt(trunkMinZ - 0.02), bodyBox.min.y + bodyH * 0.40, bodyBox.min.y + bodyH * 0.72);
  const frontPlanes: ClipPlane[] = [{ nx: 0, ny: 0, nz: 1, d: frontSeamZ }, { nx: 0, ny: -1, nz: 0, d: -frontTopY }];
  const rearPlanes: ClipPlane[] = [{ nx: 0, ny: 0, nz: -1, d: -rearSeamZ }, { nx: 0, ny: -1, nz: 0, d: -rearTopY }];
  let roofA = peakIdx, roofB = peakIdx;
  while (roofA > 1 && centerTopY[roofA - 1] > peakY - 0.075) roofA--;
  while (roofB < SLICES - 2 && centerTopY[roofB + 1] > peakY - 0.075) roofB++;
  const roofMinZ = sliceZ(roofA), roofMaxZ = sliceZ(roofB), roofHalfW = halfW * 0.56, roofLowY = peakY - 0.17;
  const roofPlanes: ClipPlane[] = [
    { nx: 0, ny: 0, nz: 1, d: roofMinZ }, { nx: 0, ny: 0, nz: -1, d: -roofMaxZ }, { nx: 1, ny: 0, nz: 0, d: -roofHalfW }, { nx: -1, ny: 0, nz: 0, d: -roofHalfW }, { nx: 0, ny: 1, nz: 0, d: roofLowY },
  ];

  // Door clip planes: separate beltline-capped opaque metal planes & frameless glass planes!
  const doorLMetalPlanes: ClipPlane[] = [
    { nx: 0, ny: 0, nz: 1, d: doorMinZ },
    { nx: 0, ny: 0, nz: -1, d: -doorMaxZ },
    { nx: 0, ny: 1, nz: 0, d: doorMinY },
    { nx: 0, ny: -1, nz: 0, d: -doorMetalMaxY },
    { nx: 1, ny: 0, nz: 0, d: halfW * 0.56 },
  ];
  const doorRMetalPlanes: ClipPlane[] = [
    { nx: 0, ny: 0, nz: 1, d: doorMinZ },
    { nx: 0, ny: 0, nz: -1, d: -doorMaxZ },
    { nx: 0, ny: 1, nz: 0, d: doorMinY },
    { nx: 0, ny: -1, nz: 0, d: -doorMetalMaxY },
    { nx: -1, ny: 0, nz: 0, d: halfW * 0.56 },
  ];
  const doorLGlassPlanes: ClipPlane[] = [
    { nx: 0, ny: 0, nz: 1, d: doorMinZ + 0.03 },
    { nx: 0, ny: 0, nz: -1, d: -(doorMaxZ - 0.03) },
    { nx: 0, ny: 1, nz: 0, d: beltY - 0.03 },
    { nx: 0, ny: -1, nz: 0, d: -doorMaxY },
    { nx: 1, ny: 0, nz: 0, d: halfW * 0.44 },
  ];
  const doorRGlassPlanes: ClipPlane[] = [
    { nx: 0, ny: 0, nz: 1, d: doorMinZ + 0.03 },
    { nx: 0, ny: 0, nz: -1, d: -(doorMaxZ - 0.03) },
    { nx: 0, ny: 1, nz: 0, d: beltY - 0.03 },
    { nx: 0, ny: -1, nz: 0, d: -doorMaxY },
    { nx: -1, ny: 0, nz: 0, d: halfW * 0.44 },
  ];

  // 5. Partition unified candidate meshes into exact non-overlapping panel & remainder buffers
  interface SplitPiece {
    mat: THREE.Material;
    buf: TriBuf;
    isGlass: boolean;
    castShadow: boolean;
    receiveShadow: boolean;
    renderOrder: number;
    srcName: string;
  }
  const cutDoorL: SplitPiece[] = [];
  const cutDoorR: SplitPiece[] = [];
  const cutHood: SplitPiece[] = [];
  const cutTrunk: SplitPiece[] = [];
  const cutFront: SplitPiece[] = [], cutRear: SplitPiece[] = [], cutRoof: SplitPiece[] = [];

  const needSplitDoorL = !hasNamedDoorL;
  const needSplitDoorR = !hasNamedDoorR;
  const needSplitHood = !hasNamedHood;
  const needSplitTrunk = !hasNamedTrunk;
  // Only the materials that make up the fascia (paint, and whatever covers >= 6 % of it) are cut: every material in a
  // panel is one more draw call. The rest (a badge, a sensor) stays with the body.
  const share = { front: new Map<THREE.Mesh, number>(), rear: new Map<THREE.Mesh, number>(), roof: new Map<THREE.Mesh, number>() };
  {
    const M = new THREE.Matrix4(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
    for (const { mesh, isGlass } of candidateMeshes) {
      if (isGlass) continue;
      const p = mesh.geometry.attributes.position, ix = mesh.geometry.index, T = (ix ? ix.count : p.count) - 2;
      M.multiplyMatrices(invModel, mesh.matrixWorld);
      let f = 0, r = 0, t = 0;
      for (let i = 0; i < T; i += 3) {
        a.fromBufferAttribute(p, ix ? ix.getX(i) : i).applyMatrix4(M); b.fromBufferAttribute(p, ix ? ix.getX(i + 1) : i + 1).applyMatrix4(M); c.fromBufferAttribute(p, ix ? ix.getX(i + 2) : i + 2).applyMatrix4(M);
        const z = (a.z + b.z + c.z) / 3, y = (a.y + b.y + c.y) / 3, x = (a.x + b.x + c.x) / 3;
        const fr = z > frontSeamZ && y < frontTopY, re = z < rearSeamZ && y < rearTopY, ro = z > roofMinZ && z < roofMaxZ && y > roofLowY && Math.abs(x) < roofHalfW;
        if (!fr && !re && !ro) continue;
        n.crossVectors(b.sub(a), c.sub(a)); const A = n.length() / 2;
        if (fr) f += A; else if (re) r += A; else if (Math.abs(n.y) > 1.5 * A) t += A;
      }
      if (f) share.front.set(mesh, f); if (r) share.rear.set(mesh, r); if (t) share.roof.set(mesh, t);
    }
  }
  const pick = (m: Map<THREE.Mesh, number>, minArea: number) => {
    const all = [...m.values()].reduce((x, y) => x + y, 0), paint = [...m].filter(([k]) => /^paint/i.test((k.material as THREE.Material).name)).reduce((x, [, y]) => x + y, 0);
    if (paint < minArea) return new Set<THREE.Mesh>();
    return new Set([...m].filter(([k, v]) => /^paint/i.test((k.material as THREE.Material).name) || v > all * 0.06).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([k]) => k));
  };
  const none = new Set<THREE.Mesh>();
  const inFront = model.getObjectByName('bumper_front') ? none : pick(share.front, 0.12);
  const inRear = model.getObjectByName('bumper_rear') ? none : pick(share.rear, 0.12);
  const inRoof = pick(share.roof, 0.30);

  const toModel = new THREE.Matrix4();
  const norMat = new THREE.Matrix3();
  const pA = new THREE.Vector3(), pB = new THREE.Vector3(), pC = new THREE.Vector3();
  const nA = new THREE.Vector3(), nB = new THREE.Vector3(), nC = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fN = new THREE.Vector3();

  for (const { mesh, isGlass } of candidateMeshes) {
    // If all 4 panels are already named AND this isn't glass (we still split side windows out of unified glass!), skip
    if (!isGlass && !needSplitDoorL && !needSplitDoorR && !needSplitHood && !needSplitTrunk && !inFront.has(mesh) && !inRear.has(mesh) && !inRoof.has(mesh)) continue;
    const geo = mesh.geometry;
    const pos = geo.attributes.position;
    if (!pos || pos.count < 3) continue;
    const nor = geo.attributes.normal;
    const uvAttr = geo.attributes.uv;
    const uv1Attr = geo.attributes.uv1;
    const hasUv = !!uvAttr;
    const hasUv1 = !!uv1Attr;
    const idx = geo.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    if (triCount === 0) continue;

    toModel.multiplyMatrices(invModel, mesh.matrixWorld);
    const flipped = toModel.determinant() < 0;
    norMat.getNormalMatrix(toModel);

    // Quick bounding-box overlap test in model space
    if (!geo.boundingBox) geo.computeBoundingBox();
    const mb = geo.boundingBox!.clone().applyMatrix4(toModel);
    const hitsHood = !isGlass && needSplitHood && mb.max.z > hoodMinZ && mb.min.z < hoodMaxZ && mb.max.y > bodyBox.min.y + bodyH * 0.32;
    const hitsTrunk = !isGlass && needSplitTrunk && mb.max.z > trunkMinZ && mb.min.z < trunkMaxZ && mb.max.y > bodyBox.min.y + bodyH * 0.40;
    const hitsDoorL = (needSplitDoorL || isGlass) && mb.max.x > halfW * 0.42 && mb.max.z > doorMinZ && mb.min.z < doorMaxZ;
    const hitsDoorR = (needSplitDoorR || isGlass) && mb.min.x < -halfW * 0.42 && mb.max.z > doorMinZ && mb.min.z < doorMaxZ;
    const hitsFront = inFront.has(mesh), hitsRear = inRear.has(mesh), hitsRoof = inRoof.has(mesh);
    if (!hitsHood && !hitsTrunk && !hitsDoorL && !hitsDoorR && !hitsFront && !hitsRear && !hitsRoof) continue;

    const bDoorL = makeTriBuf(hasUv, hasUv1);
    const bDoorR = makeTriBuf(hasUv, hasUv1);
    const bHood = makeTriBuf(hasUv, hasUv1);
    const bTrunk = makeTriBuf(hasUv, hasUv1);
    const bRem = makeTriBuf(hasUv, hasUv1);
    const bFront = makeTriBuf(hasUv, hasUv1), bRear = makeTriBuf(hasUv, hasUv1), bRoof = makeTriBuf(hasUv, hasUv1);
    /** cut one panel out; what is left of the triangle goes to the panel next to it, then to the body */
    const routeOn = (a: ClipVert, b: ClipVert, c: ClipVert, first: ClipPlane[], out: TriBuf, next: ClipPlane[] | null, nextOut: TriBuf) => {
      if (!next) { routeTriByPlanes(a, b, c, first, out, bRem); return; }
      const rest = makeTriBuf(true, true);
      routeTriByPlanes(a, b, c, first, out, rest);
      const at = (i: number): ClipVert => ({ px: rest.pos[i * 3], py: rest.pos[i * 3 + 1], pz: rest.pos[i * 3 + 2], nx: rest.nor[i * 3], ny: rest.nor[i * 3 + 1], nz: rest.nor[i * 3 + 2], u: rest.uv[i * 2], v: rest.uv[i * 2 + 1], u1: rest.uv1[i * 2], v1: rest.uv1[i * 2 + 1] });
      for (let i = 0; i < rest.pos.length / 3; i += 3) routeTriByPlanes(at(i), at(i + 1), at(i + 2), next, nextOut, bRem);
    };

    const readVert = (vi: number, outP: THREE.Vector3, outN: THREE.Vector3): ClipVert => {
      outP.fromBufferAttribute(pos, vi).applyMatrix4(toModel);
      if (nor) outN.fromBufferAttribute(nor, vi).applyMatrix3(norMat).normalize();
      else outN.set(0, 1, 0);
      return {
        px: outP.x, py: outP.y, pz: outP.z,
        nx: outN.x, ny: outN.y, nz: outN.z,
        u: hasUv ? uvAttr.getX(vi) : 0,
        v: hasUv ? uvAttr.getY(vi) : 0,
        u1: hasUv1 ? uv1Attr.getX(vi) : 0,
        v1: hasUv1 ? uv1Attr.getY(vi) : 0,
      };
    };

    const hoodMinY = bodyBox.min.y + bodyH * 0.34;
    const trunkMinY = bodyBox.min.y + bodyH * 0.42;

    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + (flipped ? 2 : 1)) : t * 3 + (flipped ? 2 : 1);
      const i2 = idx ? idx.getX(t * 3 + (flipped ? 1 : 2)) : t * 3 + (flipped ? 1 : 2);
      const v0 = readVert(i0, pA, nA);
      const v1 = readVert(i1, pB, nB);
      const v2 = readVert(i2, pC, nC);

      e1.subVectors(pB, pA);
      e2.subVectors(pC, pA);
      fN.crossVectors(e1, e2);
      const area2 = fN.length();
      if (area2 < 1e-10) continue;
      fN.multiplyScalar(1 / area2);

      const cx = (v0.px + v1.px + v2.px) / 3;
      const cy = (v0.py + v1.py + v2.py) / 3;
      const cz = (v0.pz + v1.pz + v2.pz) / 3;
      const maxX = Math.max(v0.px, v1.px, v2.px);
      const minX = Math.min(v0.px, v1.px, v2.px);
      const maxZ = Math.max(v0.pz, v1.pz, v2.pz);
      const minZ = Math.min(v0.pz, v1.pz, v2.pz);

      // 1. Hood candidate: upward-facing front upper deck within fender shoulders
      if (hitsHood && maxZ > hoodMinZ && minZ < hoodMaxZ && cy > hoodMinY && cy < beltY + 0.16 && fN.y > 0.36 && Math.abs(cx) < hoodRearHalfW + 0.12) {
        routeOn(v0, v1, v2, hoodPlanes, bHood, hitsFront ? frontPlanes : null, bFront);
        continue;
      }

      // 2. Trunk / rear decklid candidate: upward-facing rear upper deck strictly below any high rear wing
      if (hitsTrunk && maxZ > trunkMinZ && minZ < trunkMaxZ && cy > trunkMinY && cy < trunkMaxY && fN.y > 0.30 && Math.abs(cx) < trunkFrontHalfW + 0.12) {
        routeOn(v0, v1, v2, trunkPlanes, bTrunk, hitsRear ? rearPlanes : null, bRear);
        continue;
      }
      if (hitsFront && maxZ > frontSeamZ && Math.min(v0.py, v1.py, v2.py) < frontTopY) { routeTriByPlanes(v0, v1, v2, frontPlanes, bFront, bRem); continue; }
      if (hitsRear && minZ < rearSeamZ && Math.min(v0.py, v1.py, v2.py) < rearTopY) { routeTriByPlanes(v0, v1, v2, rearPlanes, bRear, bRem); continue; }
      if (hitsRoof && fN.y > 0.55 && maxZ > roofMinZ && minZ < roofMaxZ && cy > roofLowY && Math.abs(cx) < roofHalfW + 0.15) { routeTriByPlanes(v0, v1, v2, roofPlanes, bRoof, bRem); continue; }

      // 3. Door L (+X) & Door R (-X) candidates:
      //    - Opaque body metal: outer side skin BELOW beltline shoulder (keeps A/B-pillars & roof rail 100% intact!)
      //    - Glass: frameless side window ONLY (lateral normal |nx| > 0.52, |nz| < 0.52 — never windshield or rear glass!)
      const isSideGlass = isGlass && Math.abs(fN.x) > 0.52 && Math.abs(fN.z) < 0.52 && cy > beltY - 0.04 && cy < doorMaxY;
      const isSideBody = !isGlass && cy < doorMetalMaxY + 0.03 && fN.y > -0.38 && Math.abs(fN.z) < 0.65;

      if (hitsDoorL && (isSideGlass || isSideBody) && maxZ > doorMinZ && minZ < doorMaxZ) {
        if (isSideGlass && cx > halfW * 0.42) {
          routeTriByPlanes(v0, v1, v2, doorLGlassPlanes, bDoorL, bRem);
          continue;
        }
        if (isSideBody && maxX > halfW * 0.56 && cx > halfW * 0.48) {
          routeTriByPlanes(v0, v1, v2, doorLMetalPlanes, bDoorL, bRem);
          continue;
        }
      }
      if (hitsDoorR && (isSideGlass || isSideBody) && maxZ > doorMinZ && minZ < doorMaxZ) {
        if (isSideGlass && cx < -halfW * 0.42) {
          routeTriByPlanes(v0, v1, v2, doorRGlassPlanes, bDoorR, bRem);
          continue;
        }
        if (isSideBody && minX < -halfW * 0.56 && cx < -halfW * 0.48) {
          routeTriByPlanes(v0, v1, v2, doorRMetalPlanes, bDoorR, bRem);
          continue;
        }
      }

      pushTri(bRem, v0, v1, v2);
    }

    const extracted = bDoorL.pos.length + bDoorR.pos.length + bHood.pos.length + bTrunk.pos.length + bFront.pos.length + bRear.pos.length + bRoof.pos.length;
    if (extracted === 0) continue;

    // Replace original mesh's geometry with its clean model-space remainder (removing cut panel triangles!)
    const remGeo = buildGeometryFromBuf(bRem);
    if (remGeo) {
      const remMesh = new THREE.Mesh(remGeo, mesh.material);
      remMesh.name = mesh.name || 'body_shell_rem';
      remMesh.castShadow = mesh.castShadow;
      remMesh.receiveShadow = mesh.receiveShadow;
      remMesh.renderOrder = mesh.renderOrder;
      remMesh.layers.mask = mesh.layers.mask;
      model.add(remMesh);
    }
    mesh.removeFromParent();
    geo.dispose();

    const pushPiece = (list: SplitPiece[], buf: TriBuf) => {
      if (buf.pos.length >= 9) {
        list.push({
          mat: mesh.material as THREE.Material,
          buf,
          isGlass,
          castShadow: mesh.castShadow,
          receiveShadow: mesh.receiveShadow,
          renderOrder: mesh.renderOrder,
          srcName: mesh.name,
        });
      }
    };
    pushPiece(cutDoorL, bDoorL);
    pushPiece(cutDoorR, bDoorR);
    pushPiece(cutHood, bHood);
    pushPiece(cutTrunk, bTrunk);
    pushPiece(cutFront, bFront); pushPiece(cutRear, bRear); pushPiece(cutRoof, bRoof);
  }

  const mergePiecesByMaterial = (list: SplitPiece[]): SplitPiece[] => {
    if (list.length <= 1) return list;
    const byKey = new Map<string, SplitPiece>();
    const matIds = new Map<THREE.Material, number>();
    for (const p of list) {
      let mid = matIds.get(p.mat);
      if (mid === undefined) { mid = matIds.size; matIds.set(p.mat, mid); }
      const key = `${mid}|${+p.isGlass}|${+p.buf.hasUv}|${+p.buf.hasUv1}|${p.renderOrder}`;
      const dst = byKey.get(key);
      if (!dst) {
        byKey.set(key, p);
      } else {
        for (let i = 0; i < p.buf.pos.length; i++) dst.buf.pos.push(p.buf.pos[i]);
        for (let i = 0; i < p.buf.nor.length; i++) dst.buf.nor.push(p.buf.nor[i]);
        if (dst.buf.hasUv) for (let i = 0; i < p.buf.uv.length; i++) dst.buf.uv.push(p.buf.uv[i]);
        if (dst.buf.hasUv1) for (let i = 0; i < p.buf.uv1.length; i++) dst.buf.uv1.push(p.buf.uv1[i]);
      }
    }
    return [...byKey.values()];
  };

  const mergedDoorL = mergePiecesByMaterial(cutDoorL);
  const mergedDoorR = mergePiecesByMaterial(cutDoorR);
  const mergedHood = mergePiecesByMaterial(cutHood);
  const mergedTrunk = mergePiecesByMaterial(cutTrunk);

  // Bumpers and roof do not hinge: named groups in the car's own space, which the garage (custom.ts) swaps
  const roofBox = new THREE.Box3();
  const skins: THREE.Object3D[] = [];
  for (const [name, list] of [['bumper_front', cutFront], ['bumper_rear', cutRear], ['roof_skin', cutRoof]] as [string, SplitPiece[]][]) {
    const pieces = mergePiecesByMaterial(list);
    if (!pieces.length) continue;
    const g = new THREE.Group();
    g.name = name;
    pieces.forEach((p, i) => {
      const geo = buildGeometryFromBuf(p.buf);
      if (!geo) return;
      const m = new THREE.Mesh(geo, p.mat);
      m.name = `${name}_${i}`; m.castShadow = p.castShadow; m.receiveShadow = p.receiveShadow; m.renderOrder = p.renderOrder;
      if (name === 'roof_skin') roofBox.union(geo.boundingBox!);
      g.add(m);
    });
    model.add(g);
    skins.push(g);
  }

  // 6. Helper to measure a list of cut pieces' model-space bounds & hinge edge
  const measureCutPieces = (
    pieces: SplitPiece[],
    edgeMode: 'minZ' | 'maxZ' | 'frontOuterX',
    side: 1 | -1 = 1,
  ): { box: THREE.Box3; edgeY: number; edgeX: number } => {
    const box = new THREE.Box3();
    const pt = new THREE.Vector3();
    for (const p of pieces) {
      const arr = p.buf.pos;
      for (let i = 0; i < arr.length; i += 3) {
        pt.set(arr[i], arr[i + 1], arr[i + 2]);
        box.expandByPoint(pt);
      }
    }
    let edgeY = box.isEmpty() ? 0.72 : (box.min.y + box.max.y) * 0.5;
    let edgeX = box.isEmpty() ? side * halfW : (side > 0 ? box.max.x : box.min.x);
    if (!box.isEmpty()) {
      if (edgeMode === 'minZ' || edgeMode === 'maxZ') {
        const tz = edgeMode === 'minZ' ? box.min.z : box.max.z;
        let sumY = 0, cnt = 0, maxY = -Infinity;
        for (const p of pieces) {
          const arr = p.buf.pos;
          for (let i = 0; i < arr.length; i += 3) {
            if (Math.abs(arr[i + 2] - tz) < 0.085) {
              sumY += arr[i + 1];
              if (arr[i + 1] > maxY) maxY = arr[i + 1];
              cnt++;
            }
          }
        }
        if (cnt > 0) edgeY = (sumY / cnt) * 0.45 + maxY * 0.55;
      } else {
        let bestX = side > 0 ? -Infinity : Infinity;
        for (const p of pieces) {
          const arr = p.buf.pos;
          for (let i = 0; i < arr.length; i += 3) {
            if (arr[i + 2] > box.max.z - 0.14) {
              if (side > 0 && arr[i] > bestX) bestX = arr[i];
              if (side < 0 && arr[i] < bestX) bestX = arr[i];
            }
          }
        }
        if (Number.isFinite(bestX)) edgeX = bestX;
      }
    }
    return { box, edgeY, edgeX };
  };

  // 7. Create the 4 precision hinge pivots directly under `model` (identity rotation & unit scale!)
  const doorLPivot = new THREE.Group();
  doorLPivot.name = 'modular_pivot_door_L';
  const doorRPivot = new THREE.Group();
  doorRPivot.name = 'modular_pivot_door_R';
  const hoodPivot = new THREE.Group();
  hoodPivot.name = 'modular_pivot_hood';
  const trunkPivot = new THREE.Group();
  trunkPivot.name = 'modular_pivot_trunk';
  model.add(doorLPivot, doorRPivot, hoodPivot, trunkPivot);
  model.updateMatrixWorld(true);

  const attachPiecesToPivot = (
    pivot: THREE.Group,
    pieces: SplitPiece[],
    primaryName: string,
    partTag: 'doorL' | 'doorR' | 'hood' | 'trunk',
  ) => {
    let mainAssigned = false;
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      const geo = buildGeometryFromBuf(p.buf, pivot.position);
      if (!geo) continue;
      const m = new THREE.Mesh(geo, p.mat);
      if (!mainAssigned && !p.isGlass) {
        m.name = primaryName;
        mainAssigned = true;
      } else {
        m.name = p.isGlass ? `glass_${primaryName}_${i}` : `${primaryName}_sub_${i}`;
      }
      m.castShadow = p.castShadow;
      m.receiveShadow = p.receiveShadow;
      m.renderOrder = p.renderOrder;
      m.userData.carPart = partTag;
      pivot.add(m);
    }
  };

  // --- Mount LEFT DOOR (+X) ---
  const doorLMeas = hasNamedDoorL
    ? measureNodesModelSpace(model, namedDoorL, 'frontOuterX', 1)
    : measureCutPieces(mergedDoorL, 'frontOuterX', 1);
  const doorLBox = doorLMeas.box.isEmpty()
    ? new THREE.Box3(new THREE.Vector3(halfW * 0.72, doorMinY, doorMinZ), new THREE.Vector3(halfW, doorMaxY, doorMaxZ))
    : doorLMeas.box;
  doorLPivot.position.set(
    doorLMeas.edgeX - 0.025,
    (doorLBox.min.y + doorLBox.max.y) * 0.5,
    doorLBox.max.z - 0.032,
  );
  doorLPivot.updateMatrixWorld(true);
  if (hasNamedDoorL) {
    for (const o of [...namedDoorL, ...namedMirrorsL]) {
      doorLPivot.attach(o);
      o.traverse((c) => { c.userData.carPart = 'doorL'; });
    }
  }
  attachPiecesToPivot(doorLPivot, mergedDoorL, hasNamedDoorL ? 'door_L_glass' : 'door_L', 'doorL');

  // --- Mount RIGHT DOOR (-X) ---
  const doorRMeas = hasNamedDoorR
    ? measureNodesModelSpace(model, namedDoorR, 'frontOuterX', -1)
    : measureCutPieces(mergedDoorR, 'frontOuterX', -1);
  const doorRBox = doorRMeas.box.isEmpty()
    ? new THREE.Box3(new THREE.Vector3(-halfW, doorMinY, doorMinZ), new THREE.Vector3(-halfW * 0.72, doorMaxY, doorMaxZ))
    : doorRMeas.box;
  doorRPivot.position.set(
    doorRMeas.edgeX + 0.025,
    (doorRBox.min.y + doorRBox.max.y) * 0.5,
    doorRBox.max.z - 0.032,
  );
  doorRPivot.updateMatrixWorld(true);
  if (hasNamedDoorR) {
    for (const o of [...namedDoorR, ...namedMirrorsR]) {
      doorRPivot.attach(o);
      o.traverse((c) => { c.userData.carPart = 'doorR'; });
    }
  }
  attachPiecesToPivot(doorRPivot, mergedDoorR, hasNamedDoorR ? 'door_R_glass' : 'door_R', 'doorR');

  // --- Mount HOOD (+Z) ---
  const hoodMeas = hasNamedHood
    ? measureNodesModelSpace(model, namedHood, 'minZ')
    : measureCutPieces(mergedHood, 'minZ');
  const hoodBox = hoodMeas.box.isEmpty()
    ? new THREE.Box3(new THREE.Vector3(-hoodRearHalfW, bodyBox.min.y + bodyH * 0.45, hoodMinZ), new THREE.Vector3(hoodRearHalfW, bodyBox.min.y + bodyH * 0.68, hoodMaxZ))
    : hoodMeas.box;
  hoodPivot.position.set(0, hoodMeas.edgeY - 0.014, hoodBox.min.z + 0.026);
  hoodPivot.updateMatrixWorld(true);
  if (hasNamedHood) {
    for (const o of namedHood) {
      hoodPivot.attach(o);
      o.traverse((c) => { c.userData.carPart = 'hood'; });
    }
  } else {
    // Wrap cut hood pieces in a named `hood` group so CarCustomizer.bodyStock.hood finds & swaps it cleanly!
    const hoodGroup = new THREE.Group();
    hoodGroup.name = 'hood';
    hoodPivot.add(hoodGroup);
    let idx = 0;
    for (const p of mergedHood) {
      const geo = buildGeometryFromBuf(p.buf, hoodPivot.position);
      if (!geo) continue;
      const m = new THREE.Mesh(geo, p.mat);
      m.name = idx === 0 ? 'hood_skin' : `hood_skin_${idx}`;
      m.castShadow = p.castShadow;
      m.receiveShadow = p.receiveShadow;
      m.renderOrder = p.renderOrder;
      m.userData.carPart = 'hood';
      hoodGroup.add(m);
      idx++;
    }
  }

  // --- Mount TRUNK / REAR DECKLID (-Z) ---
  const trunkMeas = hasNamedTrunk
    ? measureNodesModelSpace(model, namedTrunk, 'maxZ')
    : measureCutPieces(mergedTrunk, 'maxZ');
  const trunkBox = trunkMeas.box.isEmpty()
    ? new THREE.Box3(new THREE.Vector3(-trunkFrontHalfW, bodyBox.min.y + bodyH * 0.50, trunkMinZ), new THREE.Vector3(trunkFrontHalfW, bodyBox.min.y + bodyH * 0.74, trunkMaxZ))
    : trunkMeas.box;
  trunkPivot.position.set(0, trunkMeas.edgeY - 0.014, trunkBox.max.z - 0.026);
  trunkPivot.updateMatrixWorld(true);
  if (hasNamedTrunk) {
    for (const o of namedTrunk) {
      trunkPivot.attach(o);
      o.traverse((c) => { c.userData.carPart = 'trunk'; });
    }
  } else {
    attachPiecesToPivot(trunkPivot, mergedTrunk, 'trunk', 'trunk');
  }

  // 8. Build AAA body-contoured inner backing shells, recessed engine/frunk/trunk bays & live hydraulic struts
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x101319, roughness: 0.82, metalness: 0.25, name: 'interior_modular_trim' });
  const carbonTrimMat = new THREE.MeshStandardMaterial({ color: 0x1c212b, roughness: 0.42, metalness: 0.45, name: 'interior_modular_carbon' });
  const alloyMat = new THREE.MeshStandardMaterial({ color: 0x9fa8b6, roughness: 0.26, metalness: 0.90, name: 'underbody_modular_alloy' });
  const chromeMat = new THREE.MeshStandardMaterial({ color: 0xdce2ec, roughness: 0.14, metalness: 0.96, name: 'underbody_modular_chrome' });
  const redAccentMat = new THREE.MeshStandardMaterial({ color: 0xb91c22, roughness: 0.30, metalness: 0.55, name: 'underbody_modular_red' });
  const goldFoilMat = new THREE.MeshStandardMaterial({ color: 0xc99c38, roughness: 0.34, metalness: 0.85, name: 'underbody_modular_gold' });
  const nosBlueMat = new THREE.MeshStandardMaterial({ color: 0x1d68c4, roughness: 0.24, metalness: 0.72, name: 'underbody_modular_nos' });
  const safetyRedMat = new THREE.MeshBasicMaterial({ color: 0xff2233, name: 'interior_door_safety_led' });

  /**
   * Build an exact body-contoured inward-offset flipped-winding backing shell from the real panel meshes
   * attached to `pivot` — follows every supercar curve to the millimetre with ZERO boxy poke-through!
   */
  const buildContourLiner = (pivot: THREE.Group, insetM: number, name: string, mat: THREE.Material): THREE.Mesh | null => {
    pivot.updateMatrixWorld(true);
    const invPivot = new THREE.Matrix4().copy(pivot.matrixWorld).invert();
    const toPivot = new THREE.Matrix4();
    const lpA = new THREE.Vector3(), lpB = new THREE.Vector3(), lpC = new THREE.Vector3();
    const le1 = new THREE.Vector3(), le2 = new THREE.Vector3(), lfn = new THREE.Vector3();
    const outPos: number[] = [];
    const outNor: number[] = [];

    pivot.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.geometry?.attributes.position) return;
      const matName = Array.isArray(m.material) ? '' : ((m.material as THREE.Material)?.name ?? '');
      if (GLASS_RE.test(m.name) || GLASS_RE.test(matName) || /mirror|liner|inner|card/i.test(m.name)) return;
      const pos = m.geometry.attributes.position;
      const idx = m.geometry.index;
      const tris = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
      toPivot.multiplyMatrices(invPivot, m.matrixWorld);
      const flip = toPivot.determinant() < 0;
      for (let t = 0; t < tris; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + (flip ? 2 : 1)) : t * 3 + (flip ? 2 : 1);
        const i2 = idx ? idx.getX(t * 3 + (flip ? 1 : 2)) : t * 3 + (flip ? 1 : 2);
        lpA.fromBufferAttribute(pos, i0).applyMatrix4(toPivot);
        lpB.fromBufferAttribute(pos, i1).applyMatrix4(toPivot);
        lpC.fromBufferAttribute(pos, i2).applyMatrix4(toPivot);
        le1.subVectors(lpB, lpA);
        le2.subVectors(lpC, lpA);
        lfn.crossVectors(le1, le2);
        const len = lfn.length();
        if (len < 1e-9) continue;
        lfn.multiplyScalar(1 / len);
        // Offset strictly INWARD along -faceNormal & reverse winding (A, C, B) so inner face shades cleanly
        const ox = -lfn.x * insetM, oy = -lfn.y * insetM, oz = -lfn.z * insetM;
        outPos.push(
          lpA.x + ox, lpA.y + oy, lpA.z + oz,
          lpC.x + ox, lpC.y + oy, lpC.z + oz,
          lpB.x + ox, lpB.y + oy, lpB.z + oz,
        );
        outNor.push(-lfn.x, -lfn.y, -lfn.z, -lfn.x, -lfn.y, -lfn.z, -lfn.x, -lfn.y, -lfn.z);
      }
    });
    if (outPos.length < 9) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(outPos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(outNor), 3));
    g.computeBoundingSphere();
    const liner = new THREE.Mesh(g, mat);
    liner.name = name;
    liner.visible = false;
    pivot.add(liner);
    return liner;
  };

  // --- Body-Contoured Inner Door Cards + Trailing Safety Reflector ---
  const doorCardL = new THREE.Group();
  doorCardL.name = 'interior_door_card_L';
  const doorShellL = buildContourLiner(doorLPivot, 0.012, 'interior_door_shell_L', darkMat);
  if (doorShellL) { doorShellL.visible = true; doorCardL.add(doorShellL); }
  {
    const dLen = Math.max(0.55, Math.min(1.15, (doorLBox.max.z - doorLBox.min.z) * 0.86));
    const localMidZ = ((doorLBox.min.z + doorLBox.max.z) * 0.5) - doorLPivot.position.z;
    const localMidY = (doorLBox.min.y + (beltY - doorLBox.min.y) * 0.45) - doorLPivot.position.y;
    const safety = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.048, 0.016), safetyRedMat);
    safety.position.set(-0.04, localMidY, localMidZ - dLen * 0.48);
    doorCardL.add(safety);
  }
  doorCardL.visible = false;
  doorLPivot.add(doorCardL);

  const doorCardR = new THREE.Group();
  doorCardR.name = 'interior_door_card_R';
  const doorShellR = buildContourLiner(doorRPivot, 0.012, 'interior_door_shell_R', darkMat);
  if (doorShellR) { doorShellR.visible = true; doorCardR.add(doorShellR); }
  {
    const dLen = Math.max(0.55, Math.min(1.15, (doorRBox.max.z - doorRBox.min.z) * 0.86));
    const localMidZ = ((doorRBox.min.z + doorRBox.max.z) * 0.5) - doorRPivot.position.z;
    const localMidY = (doorRBox.min.y + (beltY - doorRBox.min.y) * 0.45) - doorRPivot.position.y;
    const safety = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.048, 0.016), safetyRedMat);
    safety.position.set(0.04, localMidY, localMidZ - dLen * 0.48);
    doorCardR.add(safety);
  }
  doorCardR.visible = false;
  doorRPivot.add(doorCardR);

  // --- Door Sill Scuff Plates & Dark Cabin Floor Tub (visible only when a door opens) ---
  const cabinSillGroup = new THREE.Group();
  cabinSillGroup.name = 'interior_modular_cabin_sills';
  const sillLen = Math.max(0.70, (doorMaxZ - doorMinZ) * 0.88);
  const sillMidZ = (doorMinZ + doorMaxZ) * 0.5;
  const floorTub = new THREE.Mesh(new THREE.BoxGeometry(halfW * 1.38, 0.035, sillLen * 1.05), darkMat);
  floorTub.position.set(0, doorMinY + 0.005, sillMidZ);
  cabinSillGroup.add(floorTub);
  for (const s of [-1, 1] as const) {
    const scuff = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.012, sillLen * 0.82), alloyMat);
    scuff.position.set(s * (halfW * 0.72), doorMinY + 0.015, sillMidZ);
    cabinSillGroup.add(scuff);
  }
  cabinSillGroup.visible = false;
  model.add(cabinSillGroup);

  // --- Body-Contoured Hood & Trunk Underside Liners ---
  const hasBakedHoodInner = namedHood.some((o) => o.name.toLowerCase() === 'hood_inner');
  const hoodLiner = hasBakedHoodInner ? null : buildContourLiner(hoodPivot, 0.010, 'hood_inner_liner', darkMat);
  const trunkLiner = buildContourLiner(trunkPivot, 0.010, 'interior_trunk_liner', darkMat);

  const hoodSpanX = hoodBox.max.x - hoodBox.min.x;
  const trunkSpanX = trunkBox.max.x - trunkBox.min.x;
  // Wide clamshell hoods/trunks (e.g. Vela GT) open to a realistic ~34°; standard hoods/trunks open ~41–44°
  const hoodMaxAngle = hoodSpanX > halfW * 1.45 ? 0.58 : 0.72;
  const trunkMaxAngle = trunkSpanX > halfW * 1.45 ? 0.58 : 0.76;

  const hoodW = Math.max(0.68, Math.min(1.26, hoodSpanX * 0.80));
  const hoodL = Math.max(0.50, Math.min(1.28, (hoodBox.max.z - hoodBox.min.z) * 0.80));
  const trunkW = Math.max(0.62, Math.min(1.22, trunkSpanX * 0.78));
  const trunkL = Math.max(0.36, Math.min(1.04, (trunkBox.max.z - trunkBox.min.z) * 0.78));

  // --- Detailed Engine Bay Helper (used up front for FR/AWD cars, in rear for MR/RR supercars!) ---
  const buildEngineBay = (w: number, len: number, topY: number, cz: number, isRear: boolean): THREE.Group => {
    const bay = new THREE.Group();
    bay.name = isRear ? 'underbody_modular_rear_engine_bay' : 'underbody_modular_front_engine_bay';
    const depth = Math.min(0.32, Math.max(0.20, topY - bodyBox.min.y - 0.14));
    const floor = new THREE.Mesh(new THREE.BoxGeometry(w, 0.035, len), darkMat);
    floor.position.set(0, topY - depth, cz);
    bay.add(floor);
    for (const s of [-1, 1] as const) {
      const apron = new THREE.Mesh(new THREE.BoxGeometry(0.04, depth, len), darkMat);
      apron.position.set(s * (w * 0.48), topY - depth * 0.5, cz);
      bay.add(apron);
      const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.105, depth * 0.82, 14), carbonTrimMat);
      tower.position.set(s * (w * 0.39), topY - depth * 0.42, cz + (isRear ? len * 0.12 : -len * 0.10));
      bay.add(tower);
    }
    const bulkhead = new THREE.Mesh(new THREE.BoxGeometry(w, depth, 0.04), isRear ? goldFoilMat : darkMat);
    bulkhead.position.set(0, topY - depth * 0.5, cz + (isRear ? len * 0.47 : -len * 0.47));
    bay.add(bulkhead);

    // Engine block + sculpted carbon plenum + twin valve covers + intake piping
    const block = new THREE.Mesh(new THREE.BoxGeometry(w * 0.44, depth * 0.72, len * 0.62), carbonTrimMat);
    block.position.set(0, topY - depth * 0.56, cz);
    bay.add(block);
    const plenum = new THREE.Mesh(new THREE.BoxGeometry(w * 0.34, 0.065, len * 0.52), carbonTrimMat);
    plenum.position.set(0, topY - depth * 0.16, cz);
    bay.add(plenum);
    for (const s of [-1, 1] as const) {
      const vc = new THREE.Mesh(new THREE.BoxGeometry(w * 0.13, 0.05, len * 0.50), redAccentMat);
      vc.position.set(s * (w * 0.22), topY - depth * 0.22, cz);
      bay.add(vc);
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, len * 0.56, 10), alloyMat);
      pipe.rotation.x = Math.PI / 2;
      pipe.position.set(s * (w * 0.31), topY - depth * 0.28, cz + (isRear ? -0.04 : 0.05));
      bay.add(pipe);
    }
    // Radiator core support (front) or twin turbo intercooler (rear)
    const rad = new THREE.Mesh(new THREE.BoxGeometry(w * 0.76, depth * 0.68, 0.045), alloyMat);
    rad.position.set(0, topY - depth * 0.52, cz + (isRear ? -len * 0.42 : len * 0.42));
    bay.add(rad);
    // Performance anodized strut tower brace
    const brace = new THREE.Mesh(new THREE.BoxGeometry(w * 0.78, 0.022, 0.032), redAccentMat);
    brace.position.set(0, topY - 0.025, cz + (isRear ? len * 0.12 : -len * 0.10));
    bay.add(brace);

    bay.visible = false;
    model.add(bay);
    return bay;
  };

  // --- Detailed Luggage Frunk / Street Trunk Bay ---
  const buildLuggageBay = (w: number, len: number, topY: number, cz: number, isFrontFrunk: boolean): THREE.Group => {
    const bay = new THREE.Group();
    bay.name = isFrontFrunk ? 'underbody_modular_frunk_bay' : 'underbody_modular_trunk_bay';
    const depth = Math.min(0.28, Math.max(0.18, topY - bodyBox.min.y - 0.16));
    const floor = new THREE.Mesh(new THREE.BoxGeometry(w * 0.94, 0.035, len * 0.92), darkMat);
    floor.position.set(0, topY - depth, cz);
    bay.add(floor);
    for (const s of [-1, 1] as const) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(0.038, depth, len * 0.92), darkMat);
      wall.position.set(s * (w * 0.46), topY - depth * 0.5, cz);
      bay.add(wall);
    }
    for (const s of [-1, 1] as const) {
      const endWall = new THREE.Mesh(new THREE.BoxGeometry(w * 0.94, depth, 0.038), darkMat);
      endWall.position.set(0, topY - depth * 0.5, cz + s * (len * 0.45));
      bay.add(endWall);
    }
    if (isFrontFrunk) {
      const brace = new THREE.Mesh(new THREE.BoxGeometry(w * 0.80, 0.020, 0.028), alloyMat);
      brace.position.set(0, topY - 0.03, cz - len * 0.30);
      bay.add(brace);
      const serviceBox = new THREE.Mesh(new THREE.BoxGeometry(w * 0.36, 0.04, len * 0.24), carbonTrimMat);
      serviceBox.position.set(0, topY - depth + 0.03, cz - len * 0.22);
      bay.add(serviceBox);
    } else {
      // Street-racing rear trunk: billet rear strut brace + twin polished blue N2O bottle
      const brace = new THREE.Mesh(new THREE.BoxGeometry(w * 0.82, 0.022, 0.028), redAccentMat);
      brace.position.set(0, topY - 0.04, cz + len * 0.28);
      bay.add(brace);
      const bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, Math.min(0.42, w * 0.44), 14), nosBlueMat);
      bottle.rotation.z = Math.PI / 2;
      bottle.position.set(0, topY - depth + 0.085, cz + len * 0.06);
      bay.add(bottle);
      const valve = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.032, 0.06, 10), alloyMat);
      valve.rotation.z = Math.PI / 2;
      valve.position.set(Math.min(0.24, w * 0.25), topY - depth + 0.085, cz + len * 0.06);
      bay.add(valve);
    }
    bay.visible = false;
    model.add(bay);
    return bay;
  };

  const hoodBayTopY = Math.min(hoodBox.min.y, hoodPivot.position.y - 0.04) - 0.032;
  const hoodBayCz = (hoodBox.min.z + hoodBox.max.z) * 0.5;
  const hoodBay = midRearEngine
    ? buildLuggageBay(hoodW * 0.84, hoodL * 0.82, hoodBayTopY, hoodBayCz, true)
    : buildEngineBay(hoodW * 0.86, hoodL * 0.84, hoodBayTopY, hoodBayCz, false);

  const trunkBayTopY = Math.min(trunkBox.min.y, trunkPivot.position.y - 0.04) - 0.032;
  const trunkBayCz = (trunkBox.min.z + trunkBox.max.z) * 0.5;
  const trunkBay = midRearEngine
    ? buildEngineBay(trunkW * 0.84, trunkL * 0.82, trunkBayTopY, trunkBayCz, true)
    : buildLuggageBay(trunkW * 0.84, trunkL * 0.80, trunkBayTopY, trunkBayCz, false);

  // --- Live Telescoping Hydraulic Gas Struts (Hood & Trunk) ---
  const strutBodyGeo = new THREE.CylinderGeometry(0.010, 0.010, 1, 8);
  const strutRodGeo = new THREE.CylinderGeometry(0.0055, 0.0055, 1, 8);
  const hoodStruts: StrutPair[] = [];
  const trunkStruts: StrutPair[] = [];

  for (const s of [-1, 1] as const) {
    const hBody = new THREE.Mesh(strutBodyGeo, darkMat);
    const hRod = new THREE.Mesh(strutRodGeo, chromeMat);
    hBody.name = `underbody_hood_strut_body_${s > 0 ? 'L' : 'R'}`;
    hRod.name = `underbody_hood_strut_rod_${s > 0 ? 'L' : 'R'}`;
    hBody.visible = hRod.visible = false;
    model.add(hBody, hRod);
    const sx = s * Math.max(0.28, hoodW * 0.42);
    hoodStruts.push({
      body: hBody,
      rod: hRod,
      baseModel: new THREE.Vector3(sx, hoodBayTopY - 0.07, hoodBox.min.z + hoodL * 0.24),
      tipLocal: new THREE.Vector3(sx, -0.025, hoodL * 0.48),
      pivot: hoodPivot,
    });

    const tBody = new THREE.Mesh(strutBodyGeo, darkMat);
    const tRod = new THREE.Mesh(strutRodGeo, chromeMat);
    tBody.name = `underbody_trunk_strut_body_${s > 0 ? 'L' : 'R'}`;
    tRod.name = `underbody_trunk_strut_rod_${s > 0 ? 'L' : 'R'}`;
    tBody.visible = tRod.visible = false;
    model.add(tBody, tRod);
    const tx = s * Math.max(0.24, trunkW * 0.40);
    trunkStruts.push({
      body: tBody,
      rod: tRod,
      baseModel: new THREE.Vector3(tx, trunkBayTopY - 0.06, trunkBox.max.z - trunkL * 0.22),
      tipLocal: new THREE.Vector3(tx, -0.022, -trunkL * 0.46),
      pivot: trunkPivot,
    });
  }

  const doorLRest = doorLPivot.position.clone(), doorRRest = doorRPivot.position.clone();
  const owned: THREE.Object3D[] = [
    ...skins,
    doorLPivot,
    doorRPivot,
    hoodPivot,
    trunkPivot,
    cabinSillGroup,
    hoodBay,
    trunkBay,
    ...hoodStruts.flatMap((s) => [s.body, s.rod]),
    ...trunkStruts.flatMap((s) => [s.body, s.rod]),
  ];

  const setHoodVisual = (hoodFrac: number) => {
    const showHood = hoodFrac > 0.008;
    hoodBay.visible = showHood;
    if (hoodLiner) hoodLiner.visible = showHood;
    for (const s of hoodStruts) updateStrutPair(s, showHood);
  };

  const updateVisuals = (doorLFrac: number, doorRFrac: number, hoodFrac: number, trunkFrac: number) => {
    const showDoorL = doorLFrac > 0.008;
    const showDoorR = doorRFrac > 0.008;
    const showTrunk = trunkFrac > 0.008;

    doorCardL.visible = showDoorL;
    doorCardR.visible = showDoorR;
    cabinSillGroup.visible = showDoorL || showDoorR;
    setHoodVisual(hoodFrac);
    trunkBay.visible = showTrunk;
    if (trunkLiner) trunkLiner.visible = showTrunk;

    for (const s of trunkStruts) updateStrutPair(s, showTrunk);
  };

  return {
    doorLPivot,
    doorRPivot,
    hoodPivot,
    trunkPivot,
    doorLBox,
    doorRBox,
    hoodBox,
    trunkBox,
    scissorDoors,
    doorStyle: 'stock' as HingeStyle,
    doorLRest,
    doorRRest,
    beltY,
    roofBox: roofBox.isEmpty() ? null : roofBox,
    whileShut<T>(fn: () => T): T {
      const P = [doorLPivot, doorRPivot, hoodPivot, trunkPivot], q = P.map((p) => p.quaternion.clone()), at = P.map((p) => p.position.clone());
      P.forEach((p) => p.quaternion.identity()); doorLPivot.position.copy(doorLRest); doorRPivot.position.copy(doorRRest);
      P.forEach((p) => p.updateMatrix()); model.updateMatrixWorld(true);
      try { return fn(); } finally { P.forEach((p, i) => { p.quaternion.copy(q[i]); p.position.copy(at[i]); p.updateMatrix(); }); model.updateMatrixWorld(true); }
    },
    midRearEngine,
    hoodMaxAngle,
    trunkMaxAngle,
    updateVisuals,
    setHoodVisual,
    ownedNodes: () => owned,
  };
}
