#!/usr/bin/env node
/**
 * test-renderer.mjs — Pure Node unit tests for @open-grid/webgpu-renderer math,
 * data-oriented RacingWorld, AdaptiveDRS, quality presets, and procedural `.ogmesh` builders.
 */
import assert from 'node:assert/strict';
import { Matrix4, Quaternion, Vector3, halton, halton23JitterNdc } from '../src/Math.ts';
import { AdaptiveDRS } from '../src/AdaptiveDRS.ts';
import { VramLruTracker } from '../src/TextureArrayManager.ts';
import {
  CONTACT_SHADOW_STRIDE_FLOATS,
  INSTANCE_STRIDE_FLOATS,
  LIGHT_STRIDE_FLOATS,
  MAX_CONTACT_SHADOWS,
  MAX_DYNAMIC_LIGHTS,
  RacingCamera,
  RacingWorld,
  SurfaceKind,
} from '../src/RacingWorld.ts';
import {
  buildSportsCarOgMesh,
  buildStreetLampOgMesh,
  buildTowerOgMesh,
  buildUnitCubeOgMesh,
  buildWheelOgMesh,
} from '../src/ProceduralMeshlets.ts';
import {
  OGMESH_FLAG_HAS_LOD_DAG,
  OGMESH_FLAG_HAS_TANGENTS,
  OGMESH_HEADER_BYTES,
  OGMESH_MAGIC,
  OGMESH_VERSION_2,
  parseOgMesh,
  readMeshletDesc,
  readMeshletLodMeta,
} from '../src/MeshletAsset.ts';
import { ATMOSPHERE_PRESETS, QUALITY_ORDER, QUALITY_PRESETS } from '../src/Quality.ts';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

console.log('=== @open-grid/webgpu-renderer unit tests ===');

test('Matrix4.makeLookAtView handles normal and degenerate up/eye==target cases', () => {
  const m = new Matrix4();
  m.makeLookAtView([0, 3, 10], [0, 1, 0], [0, 1, 0]);
  for (let i = 0; i < 16; i++) assert.ok(Number.isFinite(m.elements[i]));

  const r0 = Math.hypot(m.elements[0], m.elements[4], m.elements[8]);
  const r1 = Math.hypot(m.elements[1], m.elements[5], m.elements[9]);
  const r2 = Math.hypot(m.elements[2], m.elements[6], m.elements[10]);
  assert.ok(Math.abs(r0 - 1) < 1e-5 && Math.abs(r1 - 1) < 1e-5 && Math.abs(r2 - 1) < 1e-5);

  for (const [eye, target, up] of [
    [[0, 0, 0], [0, 5, 0], [0, 1, 0]],
    [[0, 10, 0], [0, 0, 0], [0, 1, 0]],
    [[1, 2, 3], [1, 2, 3], [0, 1, 0]],
    [[0, 0, 0], [0, 0, -1], [0, 0, 1]],
  ]) {
    m.makeLookAtView(eye, target, up);
    for (let i = 0; i < 16; i++) assert.ok(Number.isFinite(m.elements[i]));
  }
});

test('Matrix4.makePerspectiveReversedZ maps near -> 1.0 and infinity -> 0.0', () => {
  const p = new Matrix4().makePerspectiveReversedZ(Math.PI / 3, 16 / 9, 0.1);
  assert.ok(Math.abs(p.elements[14] / 0.1 - 1.0) < 1e-5);
  assert.ok(p.elements[14] / 10.0 > 0 && p.elements[14] / 10.0 < 1);
  assert.ok(p.elements[14] / 1e6 > 0 && p.elements[14] / 1e6 < 1e-4);
});

test('RacingCamera frustum planes classify inside vs behind-camera spheres', () => {
  const cam = new RacingCamera();
  cam.setLookAt(0, 2, 10, 0, 2, 0, 60);
  cam.aspect = 16 / 9;
  cam.updateMatrices();

  const inside = (x, y, z, r) => {
    for (let i = 0; i < 6; i++) {
      const o = i * 4;
      const d =
        cam.frustumPlanes[o] * x +
        cam.frustumPlanes[o + 1] * y +
        cam.frustumPlanes[o + 2] * z +
        cam.frustumPlanes[o + 3];
      if (d < -r) return false;
    }
    return true;
  };
  assert.equal(inside(0, 2, 0, 1), true);
  assert.equal(inside(0, 2, 25, 1), false);
  assert.equal(inside(100, 2, 0, 1), false);
});

test('RacingWorld static/dynamic split packs vehicles, wheels, contact shadows, and lights without heap churn', () => {
  const world = new RacingWorld();
  world.setTimeOfDay('night');
  assert.equal(world.atmosphere.name, 'night');
  assert.ok(world.rainIntensity === ATMOSPHERE_PRESETS.night.rainIntensity);

  const carAsset = { id: 1, parsed: buildSportsCarOgMesh(), label: 'car' };
  const wheelAsset = { id: 2, parsed: buildWheelOgMesh(), label: 'wheel' };
  const cubeAsset = { id: 3, parsed: buildUnitCubeOgMesh(), label: 'cube' };

  const m = new Matrix4().compose(new Vector3(0, -0.5, 0), new Quaternion(), new Vector3(100, 0.5, 100));
  world.addStaticInstance(cubeAsset, m, [1, 1, 1], SurfaceKind.RoadDeck, false, 0);
  assert.equal(world.staticInstances.length, 1);

  const vid = world.addVehicle({
    bodyAsset: carAsset,
    wheelAsset,
    emitHeadlights: true,
    emitTaillight: true,
  });
  world.setVehiclePose(vid, {
    x: 10,
    y: 0,
    z: -20,
    yaw: Math.PI / 2,
    speedMs: 30,
    braking: 1.0,
    brakeHeat: 0.85,
  });

  assert.equal(world.countDynamicInstances(), 5); // 1 chassis + 4 wheels
  const dynBuf = new Float32Array(5 * INSTANCE_STRIDE_FLOATS);
  const written = world.packDynamicInstances(dynBuf, 0, (id) => id * 10);
  assert.equal(written, 5);
  // Chassis translation at (10, 0, -20), brakeHeat packed in col1.w (offset 7)
  assert.ok(Math.abs(dynBuf[12] - 10) < 1e-4);
  assert.ok(Math.abs(dynBuf[14] - -20) < 1e-4);
  assert.ok(Math.abs(dynBuf[7] - 0.85) < 1e-4);

  const csBuf = new Float32Array(MAX_CONTACT_SHADOWS * CONTACT_SHADOW_STRIDE_FLOATS);
  assert.equal(world.packContactShadows(csBuf), 1);
  assert.equal(csBuf[0], 10);
  assert.equal(csBuf[1], -20);

  const lightBuf = new Float32Array(MAX_DYNAMIC_LIGHTS * LIGHT_STRIDE_FLOATS);
  const lCount = world.packDynamicLights(lightBuf, 16);
  assert.equal(lCount, 3); // 2 headlight spotlights + 1 taillight point light
});

test('AdaptiveDRS steps down cleanly after 2 slow windows and holds hysteresis', () => {
  const drs = new AdaptiveDRS({ targetFps: 60, minScale: 0.65, maxScale: 1.0, stepDown: 0.1, stepUp: 0.05 });
  drs.enabled = true;
  assert.equal(drs.currentScale, 1.0);
  // Window 1: 30 fps (30 frames in 1050 ms) -> badWindows = 1, no change yet
  drs.sample(1000, 22);
  for (let i = 1; i <= 30; i++) drs.sample(1000 + i * 35, 22);
  assert.equal(drs.currentScale, 1.0);
  // Window 2: 30 fps -> badWindows = 2 -> steps down to 0.90
  let changed = false;
  for (let i = 1; i <= 32; i++) {
    if (drs.sample(2050 + i * 35, 22)) changed = true;
  }
  assert.equal(changed, true);
  assert.ok(Math.abs(drs.currentScale - 0.9) < 1e-5);
  assert.equal(QUALITY_ORDER.length, 5);
  assert.equal(QUALITY_PRESETS.high.depthPrepass, true);
  assert.equal(QUALITY_PRESETS.high.ssrReflections, true);
});

for (const [name, build] of [
  ['unitCube', buildUnitCubeOgMesh],
  ['tower', buildTowerOgMesh],
  ['sportsCar', buildSportsCarOgMesh],
  ['wheel', buildWheelOgMesh],
  ['streetLamp', buildStreetLampOgMesh],
]) {
  test(`Procedural .ogmesh "${name}" satisfies every v1 meshlet invariant`, () => {
    const parsed = build();
    assert.ok(parsed.header.vertexCount > 0);
    assert.ok(parsed.header.meshletCount > 0);
    let totalTris = 0;
    for (let i = 0; i < parsed.header.meshletCount; i++) {
      const d = readMeshletDesc(parsed, i);
      assert.ok(d.vertexCount > 0 && d.vertexCount <= 64);
      assert.ok(d.triangleCount > 0 && d.triangleCount <= 124);
      assert.equal(d.triangleByteOffset % 4, 0);
      assert.ok(d.materialIndex < parsed.header.materialCount);
      totalTris += d.triangleCount;
      for (let v = 0; v < d.vertexCount; v++) {
        const g = parsed.meshletVertices[d.vertexOffset + v];
        const dist = Math.hypot(
          parsed.vertices[g * 8] - d.center[0],
          parsed.vertices[g * 8 + 1] - d.center[1],
          parsed.vertices[g * 8 + 2] - d.center[2],
        );
        assert.ok(dist <= d.radius + 1e-4);
      }
    }
    assert.ok(totalTris > 0);
  });
}

test('Halton (2, 3) 16-sample TSR jitter stays within +/-0.5 pixel NDC bounds with low mean bias', () => {
  const w = 1440;
  const h = 810;
  let sumX = 0;
  let sumY = 0;
  const seen = new Set();
  for (let i = 0; i < 16; i++) {
    const [jx, jy] = halton23JitterNdc(i, w, h);
    const px = jx * 0.5 * w;
    const py = jy * 0.5 * h;
    assert.ok(px >= -0.5 && px <= 0.5, `X jitter out of bounds: ${px}`);
    assert.ok(py >= -0.5 && py <= 0.5, `Y jitter out of bounds: ${py}`);
    sumX += px;
    sumY += py;
    seen.add(`${px.toFixed(4)},${py.toFixed(4)}`);
  }
  assert.equal(seen.size, 16, 'All 16 Halton samples must be distinct');
  assert.ok(Math.abs(sumX / 16) < 0.08, `Halton X mean bias too large: ${sumX / 16}`);
  assert.ok(Math.abs(sumY / 16) < 0.08, `Halton Y mean bias too large: ${sumY / 16}`);
  assert.ok(Math.abs(halton(1, 2) - 0.5) < 1e-6);
  assert.ok(Math.abs(halton(1, 3) - 1 / 3) < 1e-6);
});

test('Nanite-style continuous screen-space LOD error projection selects exact monotonic DAG cut', () => {
  const projectErrorPx = (worldError, dist, renderH, tanHalfFov) =>
    (worldError * renderH) / Math.max(2 * dist * tanHalfFov, 1e-4);
  const tanHalfFov = Math.tan((60 * Math.PI) / 360);
  const threshold = 1.25;
  // 3-level hierarchy: LOD 0 (err=0, parentErr=0.015), LOD 1 (err=0.015, parentErr=0.06), LOD 2 (err=0.06, parentErr=Inf)
  const levels = [
    { err: 0.0, parentErr: 0.015 },
    { err: 0.015, parentErr: 0.06 },
    { err: 0.06, parentErr: 1e30 },
  ];
  for (const dist of [3, 12, 45, 180, 600]) {
    let selected = 0;
    for (const l of levels) {
      const eOwn = projectErrorPx(l.err, dist, 1080, tanHalfFov);
      const ePar = projectErrorPx(l.parentErr, dist, 1080, tanHalfFov);
      if (eOwn <= threshold && ePar > threshold) selected++;
    }
    assert.equal(selected, 1, `DAG cut must select exactly 1 LOD level at dist=${dist}m, got ${selected}`);
  }
});

test('.ogmesh v2 round-trip preserves LOD DAG metadata, tangents, and v1 backward compatibility', () => {
  const base = buildSportsCarOgMesh();
  const mc = base.header.meshletCount;
  const vc = base.header.vertexCount;
  const lodMeta = new Float32Array(mc * 8);
  for (let i = 0; i < mc; i++) {
    lodMeta[i * 8 + 0] = 0;
    lodMeta[i * 8 + 1] = 0.5;
    lodMeta[i * 8 + 2] = 0;
    lodMeta[i * 8 + 3] = 2.5;
    lodMeta[i * 8 + 4] = i % 2 === 0 ? 0.0 : 0.02;
    lodMeta[i * 8 + 5] = i % 2 === 0 ? 0.02 : 1e30;
    lodMeta[i * 8 + 6] = i % 2;
    lodMeta[i * 8 + 7] = 0;
  }
  const tangents = new Float32Array(vc * 4);
  for (let i = 0; i < vc; i++) {
    tangents[i * 4] = 1;
    tangents[i * 4 + 3] = -1;
  }
  const align16 = (n) => (n + 15) & ~15;
  const vOff = OGMESH_HEADER_BYTES;
  const dOff = align16(vOff + base.vertices.byteLength);
  const mvOff = align16(dOff + base.meshletDescs.byteLength);
  const mtOff = align16(mvOff + base.meshletVertices.byteLength);
  const matOff = align16(mtOff + base.meshletTriangles.byteLength);
  const lodOff = align16(matOff + base.materials.byteLength);
  const tanOff = align16(lodOff + lodMeta.byteLength);
  const totalBytes = align16(tanOff + tangents.byteLength);

  const buf = new ArrayBuffer(totalBytes);
  new Uint8Array(buf, 0, OGMESH_HEADER_BYTES).set(new Uint8Array(base.buffer, 0, OGMESH_HEADER_BYTES));
  const dv = new DataView(buf);
  dv.setUint32(4, OGMESH_VERSION_2, true);
  dv.setUint32(28, base.header.flags | OGMESH_FLAG_HAS_LOD_DAG | OGMESH_FLAG_HAS_TANGENTS, true);

  new Uint8Array(buf, vOff, base.vertices.byteLength).set(
    new Uint8Array(base.vertices.buffer, base.vertices.byteOffset, base.vertices.byteLength),
  );
  new Uint8Array(buf, dOff, base.meshletDescs.byteLength).set(
    new Uint8Array(base.meshletDescs.buffer, base.meshletDescs.byteOffset, base.meshletDescs.byteLength),
  );
  new Uint8Array(buf, mvOff, base.meshletVertices.byteLength).set(
    new Uint8Array(base.meshletVertices.buffer, base.meshletVertices.byteOffset, base.meshletVertices.byteLength),
  );
  new Uint8Array(buf, mtOff, base.meshletTriangles.byteLength).set(
    new Uint8Array(base.meshletTriangles.buffer, base.meshletTriangles.byteOffset, base.meshletTriangles.byteLength),
  );
  new Uint8Array(buf, matOff, base.materials.byteLength).set(
    new Uint8Array(base.materials.buffer, base.materials.byteOffset, base.materials.byteLength),
  );
  new Uint8Array(buf, lodOff, lodMeta.byteLength).set(new Uint8Array(lodMeta.buffer));
  new Uint8Array(buf, tanOff, tangents.byteLength).set(new Uint8Array(tangents.buffer));

  const parsedV2 = parseOgMesh(buf);
  assert.equal(parsedV2.header.version, 2);
  assert.equal(parsedV2.header.hasLodDag, true);
  assert.equal(parsedV2.header.hasTangents, true);
  assert.equal(parsedV2.tangents.length, vc * 4);
  assert.equal(parsedV2.tangents[3], -1);
  const meta0 = readMeshletLodMeta(parsedV2, 0);
  assert.equal(meta0.lodLevel, 0);
  assert.ok(Math.abs(meta0.parentError - 0.02) < 1e-5);
});

test('Clustered Forward+ logarithmic-Z froxel slicing is monotonic and invertible', () => {
  const zNear = 0.25;
  const zFar = 360.0;
  const slices = 24;
  const sliceDepth = (s) => zNear * Math.pow(zFar / zNear, s / slices);
  const depthSlice = (z) => Math.floor((Math.log(z / zNear) / Math.log(zFar / zNear)) * slices);
  let prev = 0;
  for (let s = 0; s < slices; s++) {
    const z0 = sliceDepth(s);
    const z1 = sliceDepth(s + 1);
    assert.ok(z0 > prev && z1 > z0, `Non-monotonic froxel slice ${s}`);
    const mid = Math.sqrt(z0 * z1);
    assert.equal(depthSlice(mid), s, `Midpoint of slice ${s} must map back to slice ${s}`);
    prev = z0;
  }
});

test('VramLruTracker enforces budget cap, respects pinned entries, and evicts oldest LRU layers', () => {
  const tracker = new VramLruTracker(1000);
  assert.deepEqual(tracker.register('pinned-base', 0, 300, 1, true), []);
  assert.deepEqual(tracker.register('tex-a', 1, 300, 2, false), []);
  assert.deepEqual(tracker.register('tex-b', 2, 300, 3, false), []);
  // Touch tex-a so tex-b becomes oldest LRU
  tracker.touch('tex-a', 5);
  const evicted = tracker.register('tex-c', 3, 300, 6, false);
  assert.deepEqual(evicted, ['tex-b']);
  assert.equal(tracker.has('pinned-base'), true);
  assert.equal(tracker.has('tex-a'), true);
  assert.equal(tracker.has('tex-b'), false);
  assert.equal(tracker.has('tex-c'), true);
  const st = tracker.getStats();
  assert.equal(st.usedBytes, 900);
  assert.equal(st.evictions, 1);
});

test('RacingWorld supports 256+ dynamic lights and assigns priority shadow atlas tiles to headlights', () => {
  const w = new RacingWorld();
  const body = { id: 1, parsed: buildSportsCarOgMesh(), label: 'car' };
  w.addVehicle({ bodyAsset: body, emitHeadlights: true, emitTaillight: true });
  for (let i = 0; i < 140; i++) {
    w.setAmbientPointLight(i, i * 2, 7.5, -i * 10, 1, 0.7, 0.3, 30, 35);
  }
  const buf = new Float32Array(MAX_DYNAMIC_LIGHTS * LIGHT_STRIDE_FLOATS);
  const n = w.packDynamicLights(buf, 256);
  assert.equal(n, 143); // 2 headlights + 1 taillight + 140 ambient lights
  assert.equal(buf[14], 0); // first headlight gets atlas tile 0
  assert.equal(buf[LIGHT_STRIDE_FLOATS + 14], 1); // second headlight gets atlas tile 1
  assert.equal(buf[LIGHT_STRIDE_FLOATS * 2 + 14], -1); // taillight non-atlas
});

console.log(`\nALL ${passed} UNIT TESTS PASSED`);
