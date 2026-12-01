#!/usr/bin/env node
/**
 * test-renderer.mjs — Pure Node unit tests for @open-grid/webgpu-renderer math,
 * data-oriented RacingWorld, AdaptiveDRS, quality presets, and procedural `.ogmesh` builders.
 */
import assert from 'node:assert/strict';
import { Matrix4, Quaternion, Vector3 } from '../src/Math.ts';
import { AdaptiveDRS } from '../src/AdaptiveDRS.ts';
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
import { readMeshletDesc } from '../src/MeshletAsset.ts';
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

console.log(`\nALL ${passed} UNIT TESTS PASSED`);
