// Golden Line 3D meadow & verge grass ring for Open Grid rural/mountain terrain worlds (e.g. Crete Imbros Pass).
// Adapted from StarKnightt/golden-line (MIT) — uses BladeMaterial (skips PBR specular & PMREM lookups)
// + multi-scale rolling gust wind, world-snapped cell hashing (zero swimming), road clearance, and
// PROP_DETAIL_LAYER so PlanarRoadReflector and CarProbe skip it cleanly.
import * as THREE from 'three/webgpu';
import { clamp, float, positionLocal, positionWorld, vec3 } from 'three/tsl';
import { PROP_DETAIL_LAYER } from '../../fx/roadReflections';
import { BladeMaterial, goldenGustAt, goldenSwellAt, goldenWind } from './materials';

const TUFT_COUNT = 1600;
const CELL_M = 1.85;
const RING_RADIUS = 54;
const ROAD_CLEARANCE_SQ = 15.5 * 15.5;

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
    const r0 = 0.045 + dry * 0.02, g0 = 0.068 + dry * 0.015, b0 = 0.028;
    const r1 = 0.095 + dry * 0.035, g1 = 0.14 + dry * 0.02, b1 = 0.052 + dry * 0.01;
    const r2 = 0.155 + dry * 0.05, g2 = 0.205 + dry * 0.03, b2 = 0.078 + dry * 0.015;
    colors.push(r0, g0, b0, r0, g0, b0, r1, g1, b1, r1, g1, b1, r2, g2, b2);
    indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2, base + 2, base + 3, base + 4);
  };

  addBlade(0, 0, 0, 0.06, 0.34, 0.10, 0.20);
  addBlade(0.05, -0.04, 2.09, 0.055, 0.28, 0.09, 0.42);
  addBlade(-0.05, 0.05, 4.19, 0.058, 0.36, 0.11, 0.55);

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
    roadArcs?: readonly { pts: Float64Array; w: number }[] | null,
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
      transmit: vec3(0.12, 0.16, 0.06).mul(heightFrac.mul(0.60).add(0.25)),
      wrap: 0.16,
      rim: vec3(0.06, 0.07, 0.03).mul(heightFrac.mul(heightFrac)),
      depth: heightFrac.mul(0.72).add(0.28),
      sky: vec3(0.05, 0.07, 0.09),
      fill: float(0.38),
    },
    { vertexColors: true, roughness: 0.92, metalness: 0, side: THREE.DoubleSide },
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
  let lastArcCount = -1;

  return {
    update(camX, camZ, heightAt, roadSamples, enabled, roadArcs) {
      if (!enabled || !heightAt) {
        if (mesh.visible) {
          mesh.visible = false;
          mesh.count = 0;
        }
        return;
      }
      const snapX = Math.round(camX / 16) * 16;
      const snapZ = Math.round(camZ / 16) * 16;
      const arcCount = roadArcs ? roadArcs.length : 0;
      if (snapX === lastSnapX && snapZ === lastSnapZ && arcCount === lastArcCount && mesh.visible) return;
      lastSnapX = snapX;
      lastSnapZ = snapZ;
      lastArcCount = arcCount;

      // Collect ALL nearby consecutive road segments (route + full OSM RoadGraph arcs for junctions & side roads)
      const segAx: number[] = [];
      const segAz: number[] = [];
      const segBx: number[] = [];
      const segBz: number[] = [];
      const segR2: number[] = [];
      const maxCheck = (RING_RADIUS + 42) * (RING_RADIUS + 42);
      for (let i = 0; i + 1 < roadSamples.length; i++) {
        const ax = roadSamples[i].x;
        const az = -roadSamples[i].y;
        const bx = roadSamples[i + 1].x;
        const bz = -roadSamples[i + 1].y;
        const mx = (ax + bx) * 0.5 - snapX;
        const mz = (az + bz) * 0.5 - snapZ;
        if (mx * mx + mz * mz <= maxCheck) {
          segAx.push(ax); segAz.push(az); segBx.push(bx); segBz.push(bz); segR2.push(ROAD_CLEARANCE_SQ);
        }
      }
      if (roadArcs) {
        for (let ai = 0; ai < roadArcs.length; ai++) {
          const arc = roadArcs[ai];
          const pts = arc.pts;
          const clear = Math.max(12.5, (arc.w || 10) * 0.6 + 6.0);
          const c2 = clear * clear;
          for (let j = 0; j + 3 < pts.length; j += 2) {
            const ax = pts[j], az = -pts[j + 1];
            const bx = pts[j + 2], bz = -pts[j + 3];
            const mx = (ax + bx) * 0.5 - snapX;
            const mz = (az + bz) * 0.5 - snapZ;
            if (mx * mx + mz * mz <= maxCheck) {
              segAx.push(ax); segAz.push(az); segBx.push(bx); segBz.push(bz); segR2.push(c2);
            }
          }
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
          if (h0 < 0.48) continue;

          const wx = (ix + hash2(ix + 17, iz - 31)) * CELL_M;
          const wz = (iz + hash2(ix - 43, iz + 29)) * CELL_M;
          const r2 = (wx - snapX) * (wx - snapX) + (wz - snapZ) * (wz - snapZ);
          if (r2 > RING_RADIUS * RING_RADIUS) continue;

          // Keep asphalt roadway & shoulders clear using exact point-to-segment distance
          let onRoad = false;
          for (let ri = 0; ri < segAx.length; ri++) {
            const abx = segBx[ri] - segAx[ri];
            const abz = segBz[ri] - segAz[ri];
            const len2 = abx * abx + abz * abz;
            let t = 0;
            if (len2 > 1e-4) {
              t = ((wx - segAx[ri]) * abx + (wz - segAz[ri]) * abz) / len2;
              if (t < 0) t = 0;
              else if (t > 1) t = 1;
            }
            const px = segAx[ri] + abx * t;
            const pz = segAz[ri] + abz * t;
            const rdx = wx - px;
            const rdz = wz - pz;
            if (rdx * rdx + rdz * rdz < segR2[ri]) {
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
          const scaleW = 0.72 + h1 * 0.55;
          const scaleH = 0.55 + h2 * 0.75;
          dummy.scale.set(scaleW, scaleH, scaleW);
          dummy.updateMatrix();
          mesh.setMatrixAt(placed, dummy.matrix);

          const dry = h1;
          col.setRGB(0.56 + dry * 0.16, 0.64 + (1 - dry) * 0.14, 0.44 + dry * 0.08);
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
