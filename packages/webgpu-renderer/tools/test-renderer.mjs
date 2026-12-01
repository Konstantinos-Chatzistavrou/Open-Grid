#!/usr/bin/env node
/**
 * test-renderer.mjs — Pure Node unit tests for @open-grid/webgpu-renderer math, scene graph,
 * quality presets, and procedural `.ogmesh` builders.
 */
import assert from 'node:assert/strict';
import { Matrix4, Quaternion, Vector3, Euler, Color } from '../src/Math.ts';
import {
  Group,
  InstancedMesh,
  Mesh,
  PerspectiveCamera,
  Scene,
  SpotLight,
  SurfaceKind,
} from '../src/SceneGraph.ts';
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

  // Orthonormal upper-left 3x3
  const r0 = Math.hypot(m.elements[0], m.elements[4], m.elements[8]);
  const r1 = Math.hypot(m.elements[1], m.elements[5], m.elements[9]);
  const r2 = Math.hypot(m.elements[2], m.elements[6], m.elements[10]);
  assert.ok(Math.abs(r0 - 1) < 1e-5 && Math.abs(r1 - 1) < 1e-5 && Math.abs(r2 - 1) < 1e-5);

  // Degenerate: up parallel to forward (+Y, -Y, +Z) and eye == target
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
  // Clip z = p[14] = 0.1, w = -z_view
  const zNear = p.elements[14] / 0.1;
  const zMid = p.elements[14] / 10.0;
  const zFar = p.elements[14] / 1e6;
  assert.ok(Math.abs(zNear - 1.0) < 1e-5);
  assert.ok(zMid > 0 && zMid < 1);
  assert.ok(zFar < 1e-4 && zFar > 0);
});

test('PerspectiveCamera frustum planes classify inside vs behind-camera spheres', () => {
  const cam = new PerspectiveCamera(60, 16 / 9, 0.1);
  cam.position.set(0, 2, 10);
  cam.lookAt(0, 2, 0);
  cam.updateCameraMatrices();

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
  assert.equal(inside(0, 2, 0, 1), true, 'point in front must be visible');
  assert.equal(inside(0, 2, 25, 1), false, 'point behind camera must be culled');
  assert.equal(inside(100, 2, 0, 1), false, 'point far right must be culled');
});

test('SceneGraph hierarchical matrixWorld propagates Car -> WheelPivot -> WheelMesh', () => {
  const scene = new Scene();
  const car = new Group();
  car.position.set(10, 0, -20);
  car.rotation.set(0, Math.PI / 2, 0); // rotated +90 deg around Y: local -Z maps to -X

  const wheelPivot = new Group();
  wheelPivot.position.set(0, 0.34, -1.5);
  const wheelMesh = new Mesh({ id: 1, parsed: buildWheelOgMesh(), label: 'wheel' });
  wheelPivot.add(wheelMesh);
  car.add(wheelPivot);
  scene.add(car);
  scene.updateMatrixWorld();

  const e = wheelMesh.matrixWorld.elements;
  // Local (0, 0.34, -1.5) rotated +90 deg around Y -> (-1.5, 0.34, 0) + (10, 0, -20) = (8.5, 0.34, -20)
  assert.ok(Math.abs(e[12] - 8.5) < 1e-4, `expected x ~ 8.5, got ${e[12]}`);
  assert.ok(Math.abs(e[13] - 0.34) < 1e-4, `expected y ~ 0.34, got ${e[13]}`);
  assert.ok(Math.abs(e[14] - -20.0) < 1e-4, `expected z ~ -20, got ${e[14]}`);
});

test('SceneGraph InstancedMesh, SpotLight, Color hex->linear, and TimeOfDay presets work', () => {
  const scene = new Scene();
  scene.setTimeOfDay('dusk');
  assert.equal(scene.atmosphere.name, 'dusk');
  assert.ok(scene.fog && scene.fog.density === ATMOSPHERE_PRESETS.dusk.fogDensity);

  const im = new InstancedMesh({ id: 2, parsed: buildUnitCubeOgMesh(), label: 'cube' }, 4);
  im.count = 2;
  im.setMatrixAt(0, new Matrix4().compose(new Vector3(1, 2, 3), new Quaternion(), new Vector3(2, 2, 2)));
  im.setColorAt(0, new Color(0xff8000));
  im.setSurfaceKindAt(0, SurfaceKind.CityBuilding);
  assert.equal(im.instanceMatrices[12], 1);
  assert.equal(im.instanceColorKinds[3], SurfaceKind.CityBuilding);
  assert.ok(im.instanceColorKinds[0] > 0.99 && im.instanceColorKinds[1] > 0.2 && im.instanceColorKinds[1] < 0.25);

  const spot = new SpotLight(0xffffff, 50, 70, 0.5, 0.4);
  assert.equal(spot.isSpotLight, true);
  assert.equal(QUALITY_ORDER.length, 5);
  assert.ok(QUALITY_PRESETS.low.shadowCascades === 0 && QUALITY_PRESETS.ultra.shadowCascades === 2);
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
    assert.ok(parsed.header.materialCount > 0);
    let totalTris = 0;
    for (let i = 0; i < parsed.header.meshletCount; i++) {
      const d = readMeshletDesc(parsed, i);
      assert.ok(d.vertexCount > 0 && d.vertexCount <= 64);
      assert.ok(d.triangleCount > 0 && d.triangleCount <= 124);
      assert.equal(d.triangleByteOffset % 4, 0);
      assert.ok(d.materialIndex < parsed.header.materialCount);
      totalTris += d.triangleCount;

      // Every vertex in the meshlet must lie within boundsSphere
      for (let v = 0; v < d.vertexCount; v++) {
        const g = parsed.meshletVertices[d.vertexOffset + v];
        const px = parsed.vertices[g * 8];
        const py = parsed.vertices[g * 8 + 1];
        const pz = parsed.vertices[g * 8 + 2];
        const dist = Math.hypot(px - d.center[0], py - d.center[1], pz - d.center[2]);
        assert.ok(dist <= d.radius + 1e-4, `vertex outside boundsSphere in ${name} meshlet ${i}`);
      }
    }
    assert.ok(totalTris > 0);
  });
}

console.log(`\nALL ${passed} UNIT TESTS PASSED`);
