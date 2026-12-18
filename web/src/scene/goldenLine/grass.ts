// Golden Line 3D meadow & verge grass ring for Open Grid rural/mountain terrain worlds (e.g. Crete Imbros Pass).
// Adapted from StarKnightt/golden-line (MIT) — uses BladeMaterial (skips PBR specular & PMREM lookups)
// + multi-scale rolling gust wind, world-snapped cell hashing (zero swimming), road clearance, and
// PROP_DETAIL_LAYER so PlanarRoadReflector and CarProbe skip it cleanly.
import * as THREE from 'three/webgpu';
import { clamp, float, positionLocal, positionWorld, vec3 } from 'three/tsl';
import { PROP_DETAIL_LAYER } from '../../fx/roadReflections';
import { BladeMaterial, goldenGustAt, goldenSwellAt, goldenWind } from './materials';

const TUFT_COUNT = 2200;
const CELL_M = 1.6;
const RING_RADIUS = 56;
const ROAD_CLEARANCE_SQ = 11.5 * 11.5;

function hash2(ix: number, iz: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function buildTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const addBlade = (ox: number, oz: number, ang: number, w: number, h: number, lean: number, dry: number) => {
    const base = positions.length / 3;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const px = (lx: number, lz: number) => ox + lx * ca - lz * sa;
    const pz = (lx: number, lz: number) => oz + lx * sa + lz * ca;
    const w0 = w * 0.52;
    const w1 = w * 0.28;
    const h1 = h * 0.48;
    const l1 = lean * 0.38;

    positions.push(
      px(-w0, 0), 0, pz(-w0, 0),
      px(w0, 0), 0, pz(w0, 0),
      px(-w1, l1), h1, pz(-w1, l1),
      px(w1, l1), h1, pz(w1, l1),
      px(0, lean), h, pz(0, lean),
    );
    const r0 = 0.06 + dry * 0.03, g0 = 0.08 + dry * 0.01, b0 = 0.03;
    const r1 = 0.16 + dry * 0.09, g1 = 0.21 + dry * 0.02, b1 = 0.07 + dry * 0.01;
    const r2 = 0.34 + dry * 0.14, g2 = 0.35 + dry * 0.05, b2 = 0.14 + dry * 0.04;
    colors.push(r0, g0, b0, r0, g0, b0, r1, g1, b1, r1, g1, b1, r2, g2, b2);
    indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2, base + 2, base + 3, base + 4);
  };

  addBlade(0, 0, 0, 0.10, 0.55, 0.16, 0.22);
  addBlade(0.06, -0.05, 2.09, 0.09, 0.48, 0.15, 0.48);
  addBlade(-0.06, 0.06, 4.19, 0.095, 0.60, 0.18, 0.65);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export interface GoldenGrassHandle {
  update(
    camX: number,
    camZ: number,
    heightAt: ((x: number, z: number) => number) | null,
    roadSamples: readonly { x: number; y: number }[],
    enabled: boolean,
  ): void;
  dispose(): void;
}

export function createGoldenGrass(scene: THREE.Scene): GoldenGrassHandle {
  const geo = buildTuftGeometry();
  const heightFrac = clamp(positionLocal.y.div(0.60), 0.0, 1.0);
  const gust = goldenGustAt(positionWorld.xz);
  const swell = goldenSwellAt(positionWorld.xz).mul(0.24).add(0.76);
  const tipWeight = heightFrac.mul(heightFrac).mul(0.38).mul(goldenWind.strength);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const bend: any = gust.mul(0.85).add(0.25).mul(swell).mul(tipWeight);

  const mat = new BladeMaterial(
    {
      transmit: vec3(0.46, 0.42, 0.18).mul(heightFrac.mul(0.75).add(0.25)),
      wrap: 0.24,
      rim: vec3(0.28, 0.22, 0.09).mul(heightFrac.mul(heightFrac)),
      depth: heightFrac.mul(0.74).add(0.26),
      sky: vec3(0.07, 0.09, 0.12),
      fill: float(0.68),
    },
    { vertexColors: true, roughness: 0.9, metalness: 0, side: THREE.DoubleSide },
  );
  mat.positionNode = positionLocal.add(
    vec3(goldenWind.dir.x.mul(bend), bend.mul(float(-0.22)), goldenWind.dir.y.mul(bend)),
  );

  const mesh = new THREE.InstancedMesh(geo, mat, TUFT_COUNT);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.visible = false;
  mesh.count = 0;
  mesh.name = 'golden_line_grass';
  mesh.layers.set(PROP_DETAIL_LAYER);
  scene.add(mesh);

  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  let lastSnapX = 1e9;
  let lastSnapZ = 1e9;

  return {
    update(camX, camZ, heightAt, roadSamples, enabled) {
      if (!enabled || !heightAt) {
        if (mesh.visible) {
          mesh.visible = false;
          mesh.count = 0;
        }
        return;
      }
      const snapX = Math.round(camX / 16) * 16;
      const snapZ = Math.round(camZ / 16) * 16;
      if (snapX === lastSnapX && snapZ === lastSnapZ && mesh.visible) return;
      lastSnapX = snapX;
      lastSnapZ = snapZ;

      // Filter nearby route points once for fast road-clearance test (note: route uses x, y -> Three x, -y)
      const nearRoadX: number[] = [];
      const nearRoadZ: number[] = [];
      const maxCheck = (RING_RADIUS + 20) * (RING_RADIUS + 20);
      const stride = Math.max(1, Math.floor(roadSamples.length / 450));
      for (let i = 0; i < roadSamples.length; i += stride) {
        const rx = roadSamples[i].x;
        const rz = -roadSamples[i].y;
        const dx = rx - snapX;
        const dz = rz - snapZ;
        if (dx * dx + dz * dz <= maxCheck) {
          nearRoadX.push(rx);
          nearRoadZ.push(rz);
        }
      }

      const halfCells = Math.floor(RING_RADIUS / CELL_M);
      const cx0 = Math.floor(snapX / CELL_M);
      const cz0 = Math.floor(snapZ / CELL_M);
      let placed = 0;

      for (let dz = -halfCells; dz <= halfCells && placed < TUFT_COUNT; dz++) {
        for (let dx = -halfCells; dx <= halfCells && placed < TUFT_COUNT; dx++) {
          const ix = cx0 + dx;
          const iz = cz0 + dz;
          const h0 = hash2(ix, iz);
          if (h0 < 0.42) continue;

          const wx = (ix + hash2(ix + 17, iz - 31)) * CELL_M;
          const wz = (iz + hash2(ix - 43, iz + 29)) * CELL_M;
          const r2 = (wx - snapX) * (wx - snapX) + (wz - snapZ) * (wz - snapZ);
          if (r2 > RING_RADIUS * RING_RADIUS) continue;

          // Keep asphalt roadway & shoulders clear
          let onRoad = false;
          for (let ri = 0; ri < nearRoadX.length; ri++) {
            const rdx = wx - nearRoadX[ri];
            const rdz = wz - nearRoadZ[ri];
            if (rdx * rdx + rdz * rdz < ROAD_CLEARANCE_SQ) {
              onRoad = true;
              break;
            }
          }
          if (onRoad) continue;

          // Skip steep limestone cliffs by finite-difference slope check
          const wy = heightAt(wx, wz);
          const sy = Math.abs(heightAt(wx + 1.2, wz) - wy) + Math.abs(heightAt(wx, wz + 1.2) - wy);
          if (sy > 1.1) continue;

          const h1 = hash2(ix + 91, iz + 53);
          const h2 = hash2(ix - 71, iz - 19);
          dummy.position.set(wx, wy - 0.04, wz);
          dummy.rotation.set((h1 - 0.5) * 0.14, h2 * Math.PI * 2, (h0 - 0.5) * 0.14);
          const scaleW = 0.85 + h1 * 0.85;
          const scaleH = 0.65 + h2 * 1.15;
          dummy.scale.set(scaleW, scaleH, scaleW);
          dummy.updateMatrix();
          mesh.setMatrixAt(placed, dummy.matrix);

          const dry = h1;
          col.setRGB(0.84 + dry * 0.30, 0.86 + (1 - dry) * 0.16, 0.70 + dry * 0.14);
          mesh.setColorAt(placed, col);
          placed++;
        }
      }

      mesh.count = placed;
      mesh.visible = placed > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    },
    dispose() {
      mesh.removeFromParent();
      geo.dispose();
      mat.dispose();
    },
  };
}
