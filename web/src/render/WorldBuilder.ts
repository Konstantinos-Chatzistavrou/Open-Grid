/**
 * WorldBuilder.ts — Phase 4 real 1:1 city geometry, colliders, streetlamps, traffic & pedestrians
 * for Open-Grid's custom WebGPU engine (`@open-grid/webgpu-renderer`).
 *
 * ZERO Three.js imports. All static city geometry (`.ground.glb`, `.bld.glb`, `.far.glb`, streetlamps)
 * is batched into `RacingWorld`'s static tier and uploaded ONCE at session load (0 B/frame CPU).
 * Live `TrafficSim` + `TrafficCollision` and `PedestrianSim` update pre-allocated `RacingWorld`
 * dynamic prop slots in-place with zero per-frame heap allocations.
 */
import {
  MAX_AMBIENT_LIGHTS,
  Matrix4,
  SurfaceKind,
  type MeshAssetHandle,
} from '@open-grid/webgpu-renderer';
import type { CityInfo } from '../cities';
import type { Blip } from '../minimap';
import { buildPerson } from '../pedestrianShape';
import { PedestrianSim } from '../pedestrianSim';
import type { PhysicsWorld } from '../physics/world';
import { RoadGraph, drivesOnLeft, type RawGraph } from '../roadGraph';
import { BASE_LENGTH, BASE_WIDTH, buildCarBody, buildCarLights } from '../trafficCarShape';
import { TrafficCollision } from '../trafficCollision';
import { TrafficSim } from '../trafficSim';
import { buildOgMeshFromShapeArrays } from './AssetBridge';
import type { CustomWorldRuntime } from './CustomGameSession';
import {
  NYC_TREE_SPECIES,
  buildNycBenchMesh,
  buildNycBusMesh,
  buildNycHydrantMesh,
  buildNycKioskMesh,
  buildNycLampMesh,
  buildNycSignalMesh,
  buildNycSubwayMesh,
  buildNycTreeMesh,
  buildNycWasteMesh,
  buildSignQuadMesh,
  nycTreeSpeciesOf,
  type NycTreeSpecies,
} from './NycPropMeshes';
import type { WebGPUGameBackend } from './WebGPUGameBackend';

interface TileIndexEntry {
  files: string[];
  bbox?: number[];
}

interface TileIndexJson {
  tile: number;
  tiles: Record<string, TileIndexEntry>;
}

interface ColBox {
  cx: number;
  cy: number;
  z0: number;
  z1: number;
  hx: number;
  hy: number;
  yaw: number;
}

interface ColJson {
  ground?: number;
  buildings?: ColBox[];
  walls?: ColBox[];
}

interface PropsJson {
  z?: number;
  lamp?: number[][];
  tree?: number[][];
  signal?: number[][];
  hydrant?: number[][];
  bench?: number[][];
  bus_stop?: number[][];
  subway_entrance?: number[][];
  kiosk?: number[][];
  waste?: number[][];
  sign?: number[][];
}

// Realistic linear sRGB car & pedestrian palettes (NYC yellow cabs + modern sedans/SUVs)
const TRAFFIC_COLORS: readonly [number, number, number][] = [
  [0.62, 0.64, 0.68], // silver
  [0.09, 0.10, 0.12], // obsidian
  [0.05, 0.12, 0.34], // midnight blue
  [0.86, 0.56, 0.02], // NYC taxi yellow
  [0.72, 0.74, 0.78], // pearl white
  [0.36, 0.04, 0.04], // crimson
  [0.24, 0.26, 0.28], // slate grey
  [0.04, 0.20, 0.12], // british racing green
];

const PED_COLORS: readonly [number, number, number][] = [
  [0.06, 0.07, 0.09],
  [0.04, 0.08, 0.22],
  [0.24, 0.25, 0.27],
  [0.12, 0.15, 0.06],
  [0.22, 0.04, 0.07],
  [0.36, 0.26, 0.14],
  [0.64, 0.64, 0.64],
  [0.05, 0.18, 0.20],
];

const KERB_HEIGHT = 0.15;

// Colour (rgb 0..1) pooled lights use for big Times Square signs (matches web/src/scene/nyc/signage.ts SIGN_LIGHT)
const SIGN_LIGHT_RGB: Record<number, readonly [number, number, number]> = {
  0: [0.95, 0.75, 0.48], 1: [1.0, 0.38, 0.32], 2: [0.25, 0.85, 0.75], 3: [0.42, 0.75, 1.0],
  4: [1.0, 0.22, 0.25], 5: [0.95, 0.55, 0.28], 6: [0.55, 0.78, 1.0], 7: [0.95, 0.68, 0.38],
};

/** Writes exact legacy signage.ts writeMatrix(x, y, z, yaw, sx, sy, sz) into a Matrix4. */
function setPropMatrix(m: Matrix4, x: number, y: number, z: number, yaw: number, sx = 1, sy = 1, sz = 1): void {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const a = m.elements;
  a[0] = sx * c; a[1] = 0; a[2] = -sx * s; a[3] = 0;
  a[4] = 0; a[5] = sy; a[6] = 0; a[7] = 0;
  a[8] = sz * s; a[9] = 0; a[10] = sz * c; a[11] = 0;
  a[12] = x; a[13] = z; a[14] = -y; a[15] = 1;
}

async function fetchJsonOptional<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function runPool<T>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      await worker(items[idx]);
    }
  });
  await Promise.all(runners);
}

export interface CityWorldBuildContext {
  backend: WebGPUGameBackend;
  pw: PhysicsWorld;
  city: CityInfo;
  asphaltSurface: number;
  wallSurface: number;
  maxTraffic: number;
  maxPedestrians: number;
  spawn: { x: number; y: number; z: number; yaw: number };
}

export interface CityWorldRuntimeWithPhysics extends CustomWorldRuntime {
  physicsTick(dt: number): void;
  roadGraph: RoadGraph | null;
  rawGraph: RawGraph | null;
}

export async function createCityWorldRuntime(ctx: CityWorldBuildContext): Promise<CityWorldRuntimeWithPhysics> {
  const { backend, pw, city, wallSurface, maxTraffic, maxPedestrians, spawn } = ctx;
  const assets = backend.assets;
  const world = backend.world;
  const identity = new Matrix4();

  // 1. Fetch tile index & city road graph in parallel
  const [tileIndex, rawGraph] = await Promise.all([
    fetchJsonOptional<TileIndexJson>(`${city.base}index.json`),
    fetchJsonOptional<RawGraph>(`${city.base}map.json`),
  ]);

  let tileCount = 0;
  let buildingCount = 0;
  const lampList: number[] = []; // flat [x, y, z, r, g, b, intensity, range]

  // Register exact legacy NYC street furniture & Times Square sign meshlets once
  const rdr = backend.renderer;
  const nycLampAsset = rdr ? rdr.registerMeshletAsset(buildNycLampMesh(), 'nyc-lamp') : null;
  const nycSignalRAsset = rdr ? rdr.registerMeshletAsset(buildNycSignalMesh(1), 'nyc-signal-r') : null;
  const nycSignalLAsset = rdr ? rdr.registerMeshletAsset(buildNycSignalMesh(-1), 'nyc-signal-l') : null;
  const nycSubwayAsset = rdr ? rdr.registerMeshletAsset(buildNycSubwayMesh(), 'nyc-subway') : null;
  const nycHydrantAsset = rdr ? rdr.registerMeshletAsset(buildNycHydrantMesh(), 'nyc-hydrant') : null;
  const nycBenchAsset = rdr ? rdr.registerMeshletAsset(buildNycBenchMesh(), 'nyc-bench') : null;
  const nycBusAsset = rdr ? rdr.registerMeshletAsset(buildNycBusMesh(), 'nyc-bus') : null;
  const nycKioskAsset = rdr ? rdr.registerMeshletAsset(buildNycKioskMesh(), 'nyc-kiosk') : null;
  const nycWasteAsset = rdr ? rdr.registerMeshletAsset(buildNycWasteMesh(), 'nyc-waste') : null;
  const nycSignQuadAsset = rdr ? rdr.registerMeshletAsset(buildSignQuadMesh(), 'nyc-sign-quad') : null;
  const nycTreeAssets: Partial<Record<NycTreeSpecies, MeshAssetHandle>> = {};
  if (rdr) {
    for (const sp of NYC_TREE_SPECIES) {
      nycTreeAssets[sp.id] = rdr.registerMeshletAsset(buildNycTreeMesh(sp.id), `nyc-tree-${sp.id}`);
    }
  }

  // 2. Stream real 1:1 city tiles around spawn:
  //    - 3x3 near tiles (.ground.glb + .bld.glb + .col.json + ALL .props.json street trees/signals/signs/lamps)
  //    - 9x9 outer .far.glb skyline ring (~1000 m horizon, matching streamer.ts farLoad = 1000 m!)
  if (tileIndex && assets) {
    const tileSize = tileIndex.tile || 256;
    const spawnIx = Math.floor(spawn.x / tileSize);
    const spawnIy = Math.floor(-spawn.z / tileSize);

    const nearKeys: string[] = [];
    const farKeys: string[] = [];
    for (let dx = -4; dx <= 4; dx++) {
      for (let dy = -4; dy <= 4; dy++) {
        const key = `${spawnIx + dx}_${spawnIy + dy}`;
        if (!tileIndex.tiles[key]) continue;
        if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) nearKeys.push(key);
        else if (Math.hypot(dx, dy) <= 3.65) farKeys.push(key);
      }
    }

    const propMat = new Matrix4();
    const placedLampLightGrid = new Set<string>();
    const spawnCoreX = spawn.x;
    const spawnCoreY = -spawn.z;

    // Load 3x3 near tiles (real Manhattan roads + buildings + colliders + ALL legacy street props)
    await runPool(nearKeys, 4, async (key) => {
      const entry = tileIndex.tiles[key];
      const hasGround = entry.files.includes(`${key}.ground.glb`);
      const hasBld = entry.files.includes(`${key}.bld.glb`);
      const hasCol = entry.files.includes(`${key}.col.json`);
      const hasProps = entry.files.includes(`${key}.props.json`);

      const [groundHandle, bldHandle, colJson, propsJson] = await Promise.all([
        hasGround
          ? assets.loadGlbAsset(`${city.base}${key}.ground.glb`, { label: `city-ground-${key}` }).catch(() => null)
          : Promise.resolve(null),
        hasBld
          ? assets.loadGlbAsset(`${city.base}${key}.bld.glb`, { label: `city-bld-${key}` }).catch(() => null)
          : Promise.resolve(null),
        hasCol ? fetchJsonOptional<ColJson>(`${city.base}${key}.col.json`) : Promise.resolve(null),
        hasProps ? fetchJsonOptional<PropsJson>(`${city.base}${key}.props.json`) : Promise.resolve(null),
      ]);

      if (groundHandle) {
        world.addStaticInstance(groundHandle, identity, [1, 1, 1], SurfaceKind.RoadDeck, false);
      }
      if (bldHandle) {
        world.addStaticInstance(bldHandle, identity, [1, 1, 1], SurfaceKind.CityBuilding, false);
        tileCount++;
      }

      if (colJson?.buildings) {
        for (const b of colJson.buildings) {
          // Guard against concave courtyard OBBs overlapping the player spawn street
          const dSpawn = Math.hypot(b.cx - spawnCoreX, b.cy - spawnCoreY);
          if (dSpawn < Math.max(b.hx, b.hy) + 6.5) continue;
          const hh = Math.max(0.1, (b.z1 - b.z0) * 0.5);
          const halfYaw = b.yaw * 0.5;
          pw.addStaticBox(
            { x: b.cx, y: (b.z0 + b.z1) * 0.5, z: -b.cy },
            { x: b.hx, y: hh, z: b.hy },
            { x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) },
            wallSurface,
          );
          buildingCount++;
        }
      }

      if (propsJson) {
        const gz = propsJson.z ?? 0;

        // 2a. Cobra-head streetlamps + warm sodium avenue point lights
        if (propsJson.lamp && nycLampAsset) {
          for (let i = 0; i < propsJson.lamp.length; i++) {
            const r = propsJson.lamp[i];
            const lx = r[0], ly = r[1], heading = r[2] ?? 0;
            setPropMatrix(propMat, lx, ly, gz, heading, 1, 1, 1);
            world.addStaticInstance(nycLampAsset, propMat, [1, 1, 1], SurfaceKind.LegacyProp, false, i + 1, 7.5);

            const cellKey = `${Math.round(lx / 20)}_${Math.round(ly / 20)}`;
            if (!placedLampLightGrid.has(cellKey)) {
              placedLampLightGrid.add(cellKey);
              const armX = lx + Math.cos(heading) * 2.25;
              const armY = ly + Math.sin(heading) * 2.25;
              lampList.push(armX, gz + 8.6, -armY, 1.0, 0.58, 0.24, 68.0, 26.0);
            }
          }
        }

        // 2b. Real NYC Street Trees (all 5 NYC Street Tree Census species)
        if (propsJson.tree) {
          for (let i = 0; i < propsJson.tree.length; i++) {
            const r = propsJson.tree[i];
            const tx = r[0], ty = r[1], yaw = r[2] ?? 0, sc = r[3] ?? 1;
            const sp = nycTreeSpeciesOf(tx, ty);
            const asset = nycTreeAssets[sp];
            if (!asset) continue;
            const hTree = Math.abs(Math.sin(tx * 12.9898 + ty * 78.233) * 43758.5453) % 1;
            const sy = sc * (0.9 + 0.2 * ((Math.abs(yaw) * 7) % 1));
            setPropMatrix(propMat, tx, ty, gz, yaw, sc, sy, sc);
            world.addStaticInstance(asset, propMat, [hTree, -1.0, 0], SurfaceKind.LegacyProp, false, i + 1, 1.0);
          }
        }

        // 2c. Real Animated NYC Traffic Signals (yellow poles + mast arms + cycling red/amber/green lenses)
        if (propsJson.signal && nycSignalRAsset && nycSignalLAsset) {
          for (let i = 0; i < propsJson.signal.length; i++) {
            const r = propsJson.signal[i];
            const sx = r[0], sy = r[1], heading = r[2] ?? 0;
            const side = (r[3] ?? 1) >= 0 ? 1 : -1;
            const group = r[4] ?? 0;
            const phase = r[5] ?? 0;
            setPropMatrix(propMat, sx, sy, gz, heading, 1, 1, 1);
            world.addStaticInstance(
              side > 0 ? nycSignalRAsset : nycSignalLAsset,
              propMat,
              [-1.0, group, phase],
              SurfaceKind.LegacyProp,
              false,
              i + 1,
              1.0,
            );
          }
        }

        // 2d. Real Times Square LED Megascreens & Street-Level Neon Shop Signs (signAtlasTex!)
        if (propsJson.sign && nycSignQuadAsset) {
          for (let i = 0; i < propsJson.sign.length; i++) {
            const r = propsJson.sign[i];
            const sx = r[0], sy = r[1], sz = (r[2] ?? 6) + gz, yaw = r[3] ?? 0;
            const w = r[4] ?? 4, h = r[5] ?? 2, kind = r[6] ?? 0;
            const seed = (Math.abs(sx) * 0.137 + Math.abs(sy) * 0.291) % 1;
            setPropMatrix(propMat, sx, sy, sz, yaw + Math.PI / 2, w, h, 1);
            world.addStaticInstance(nycSignQuadAsset, propMat, [kind, seed, 0], SurfaceKind.SignAtlas, false, i + 1, 1.0);

            // Big Times Square billboards (kind 0..7) cast subtle colored light onto the street below
            if (kind < 8 && Math.hypot(sx - spawnCoreX, sy - spawnCoreY) < 260 && (i & 1) === 0) {
              const lc = SIGN_LIGHT_RGB[kind] ?? SIGN_LIGHT_RGB[0];
              lampList.push(sx, Math.max(gz + 6, sz - 2), -sy, lc[0], lc[1], lc[2], 24.0, 24.0);
            }
          }
        }

        // 2e. Subway entrances (green iron railings + glowing green globes), kiosks, bus shelters, hydrants, benches, waste
        const placeSimple = (rows: number[][] | undefined, asset: MeshAssetHandle | null, glowGain: number) => {
          if (!rows || !asset) return;
          for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            setPropMatrix(propMat, r[0], r[1], gz, r[2] ?? 0, 1, 1, 1);
            world.addStaticInstance(asset, propMat, [1, 1, 1], SurfaceKind.LegacyProp, false, i + 1, glowGain);
          }
        };
        placeSimple(propsJson.subway_entrance, nycSubwayAsset, 5.0);
        placeSimple(propsJson.bus_stop, nycBusAsset, 3.0);
        placeSimple(propsJson.kiosk, nycKioskAsset, 3.5);
        placeSimple(propsJson.hydrant, nycHydrantAsset, 0.0);
        placeSimple(propsJson.bench, nycBenchAsset, 0.0);
        placeSimple(propsJson.waste, nycWasteAsset, 0.0);
      }
    });

    // Load full 9x9 outer skyline ring (.far.glb, up to ~1000 m matching streamer.ts so horizon NEVER cuts off!)
    await runPool(farKeys, 8, async (key) => {
      const entry = tileIndex.tiles[key];
      if (!entry.files.includes(`${key}.far.glb`)) return;
      const farHandle = await assets
        .loadGlbAsset(`${city.base}${key}.far.glb`, { label: `city-far-${key}` })
        .catch(() => null);
      if (farHandle) {
        world.addStaticInstance(farHandle, identity, [1, 1, 1], SurfaceKind.CityBuilding, false);
        tileCount++;
      }
    });
  }

  const lampCoords = new Float32Array(lampList);
  const lampTotal = lampCoords.length / 8;

  // 3. Build RoadGraph, TrafficSim (+ solid Rapier TrafficCollision), and PedestrianSim
  let roadGraph: RoadGraph | null = null;
  let trafficSim: TrafficSim | null = null;
  let trafficCollision: TrafficCollision | null = null;
  let pedSim: PedestrianSim | null = null;

  const trafficBodySlots: number[] = [];
  const trafficLightSlots: number[] = [];
  const pedSlots: number[] = [];

  if (rawGraph && assets && backend.renderer) {
    roadGraph = new RoadGraph(rawGraph);
    const lht = drivesOnLeft(city.id);

    if (maxTraffic > 0) {
      trafficSim = new TrafficSim(roadGraph, {
        count: maxTraffic,
        seed: 42,
        leftHand: lht,
        spawnMin: 35,
        spawnMax: 240,
        despawnR: 320,
      });
      trafficSim.reset({ x: spawn.x, y: -spawn.z, vx: 0, vy: 0 });
      trafficCollision = new TrafficCollision(pw, trafficSim, () => 0);

      const bodyAsset: MeshAssetHandle = backend.renderer.registerMeshletAsset(
        buildOgMeshFromShapeArrays(buildCarBody(), {
          metallic: 0.45,
          roughness: 0.24,
          clearcoat: 0.85,
        }),
        'og-traffic-body',
      );
      const lightsAsset: MeshAssetHandle = backend.renderer.registerMeshletAsset(
        buildOgMeshFromShapeArrays(buildCarLights(), {
          emissive: true,
        }),
        'og-traffic-lights',
      );

      for (let i = 0; i < maxTraffic; i++) {
        trafficBodySlots.push(
          world.addDynamicProp({
            asset: bodyAsset,
            surfaceKind: SurfaceKind.CarClearcoat,
            castShadow: true,
          }),
        );
        trafficLightSlots.push(
          world.addDynamicProp({
            asset: lightsAsset,
            surfaceKind: SurfaceKind.EmissiveLamp,
            castShadow: false,
            emissiveBoost: 2.2,
          }),
        );
      }
    }

    if (maxPedestrians > 0) {
      pedSim = new PedestrianSim(roadGraph, {
        count: maxPedestrians,
        seed: 99,
        spawnMin: 16,
        spawnMax: 110,
        despawnR: 155,
      });
      pedSim.reset({ x: spawn.x, y: -spawn.z, speed: 0 });

      const pedAsset: MeshAssetHandle = backend.renderer.registerMeshletAsset(
        buildOgMeshFromShapeArrays(buildPerson(), {
          metallic: 0.0,
          roughness: 0.85,
          clearcoat: 0.0,
        }),
        'og-pedestrian',
      );
      for (let i = 0; i < maxPedestrians; i++) {
        pedSlots.push(
          world.addDynamicProp({
            asset: pedAsset,
            surfaceKind: SurfaceKind.StandardPBR,
            castShadow: false,
          }),
        );
      }
    }
  }

  // Pre-allocated scratch for zero-allocation per-frame updates
  const trafficPlayer = { x: spawn.x, y: -spawn.z, vx: 0, vy: 0 };
  const pedPlayer = { x: spawn.x, y: -spawn.z, speed: 0 };
  let prevPx = spawn.x;
  let prevPz = spawn.z;
  let hasPrevPos = false;
  let lastLampUpdateX = 1e9;
  let lastLampUpdateZ = 1e9;
  const MAX_STREETLAMP_LIGHTS = 36;
  const nearestLampIdx = new Int32Array(MAX_STREETLAMP_LIGHTS);
  const nearestLampDist2 = new Float32Array(MAX_STREETLAMP_LIGHTS);
  let nearestLampCount = 0;

  const refreshNearestLamps = (px: number, pz: number) => {
    nearestLampCount = 0;
    if (lampTotal === 0) return;
    const maxD2 = 240 * 240;
    for (let i = 0; i < lampTotal; i++) {
      const o = i * 8;
      const dx = lampCoords[o] - px;
      const dz = lampCoords[o + 2] - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 > maxD2) continue;

      if (nearestLampCount < MAX_STREETLAMP_LIGHTS) {
        nearestLampIdx[nearestLampCount] = i;
        nearestLampDist2[nearestLampCount] = d2;
        nearestLampCount++;
      } else {
        // Replace farthest selected lamp if this one is closer
        let worst = 0;
        let worstD2 = nearestLampDist2[0];
        for (let k = 1; k < MAX_STREETLAMP_LIGHTS; k++) {
          if (nearestLampDist2[k] > worstD2) {
            worstD2 = nearestLampDist2[k];
            worst = k;
          }
        }
        if (d2 < worstD2) {
          nearestLampIdx[worst] = i;
          nearestLampDist2[worst] = d2;
        }
      }
    }
    lastLampUpdateX = px;
    lastLampUpdateZ = pz;
  };

  refreshNearestLamps(spawn.x, spawn.z);
  backend.renderer?.invalidateHiZ();

  return {
    roadGraph,
    rawGraph,

    physicsTick(dt: number) {
      trafficCollision?.tick(dt);
    },

    step(dt: number, playerX: number, _playerY: number, playerZ: number, _playerYaw: number, playerSpeedMs: number) {
      let vx = 0;
      let vy = 0;
      if (hasPrevPos && dt > 1e-4) {
        const dx = playerX - prevPx;
        const dz = playerZ - prevPz;
        if (dx * dx + dz * dz > 55 * 55) {
          trafficSim?.reset({ x: playerX, y: -playerZ, vx: 0, vy: 0 });
          pedSim?.reset({ x: playerX, y: -playerZ, speed: 0 });
        } else {
          vx = dx / dt;
          vy = -dz / dt;
        }
      }
      prevPx = playerX;
      prevPz = playerZ;
      hasPrevPos = true;

      const night = world.atmosphere.nightFactor;

      // 1. Update TrafficSim + TrafficCollision + zero-alloc dynamic prop slots
      if (trafficSim) {
        trafficPlayer.x = playerX;
        trafficPlayer.y = -playerZ;
        trafficPlayer.vx = vx;
        trafficPlayer.vy = vy;
        trafficSim.update(dt, trafficPlayer);
        trafficCollision?.sync(playerX, playerZ);

        const agents = trafficSim.agents;
        const n = Math.min(agents.length, trafficBodySlots.length);
        const lightBoost = 0.65 + night * 2.4;
        for (let i = 0; i < n; i++) {
          const a = agents[i];
          const wx = a.x;
          const wz = -a.y;
          const sx = a.length / BASE_LENGTH;
          const sy = a.kind === 2 ? 1.28 : 1.0;
          const sz = a.width / BASE_WIDTH;
          const c = TRAFFIC_COLORS[a.color % TRAFFIC_COLORS.length];
          world.setDynamicPropPose(trafficBodySlots[i], wx, 0, wz, a.h, sx, sy, sz, true, c[0], c[1], c[2], 1.0);
          world.setDynamicPropPose(trafficLightSlots[i], wx, 0, wz, a.h, sx, sy, sz, true, 1, 1, 1, lightBoost);
        }
        for (let i = n; i < trafficBodySlots.length; i++) {
          world.setDynamicPropPose(trafficBodySlots[i], 0, -1000, 0, 0, 0, 0, 0, false);
          world.setDynamicPropPose(trafficLightSlots[i], 0, -1000, 0, 0, 0, 0, 0, false);
        }
      }

      // 2. Update PedestrianSim + zero-alloc dynamic prop slots
      if (pedSim) {
        pedPlayer.x = playerX;
        pedPlayer.y = -playerZ;
        pedPlayer.speed = Math.abs(playerSpeedMs);
        pedSim.update(dt, pedPlayer);

        const walkers = pedSim.agents;
        const n = Math.min(walkers.length, pedSlots.length);
        for (let i = 0; i < n; i++) {
          const w = walkers[i];
          const bob = Math.abs(Math.sin(w.phase)) * 0.03;
          const c = PED_COLORS[w.color % PED_COLORS.length];
          world.setDynamicPropPose(pedSlots[i], w.x, KERB_HEIGHT + bob, -w.y, w.h, 1, 1, 1, true, c[0], c[1], c[2], 1.0);
        }
        for (let i = n; i < pedSlots.length; i++) {
          world.setDynamicPropPose(pedSlots[i], 0, -1000, 0, 0, 0, 0, 0, false);
        }
      }

      // 3. Feed nearest streetlamps + nearest traffic car lights into 256-light Clustered Forward+ pool
      if (Math.hypot(playerX - lastLampUpdateX, playerZ - lastLampUpdateZ) > 8) {
        refreshNearestLamps(playerX, playerZ);
      }

      let lightSlot = 0;
      const nightScale = Math.max(night, 0.05);
      for (let i = 0; i < nearestLampCount && lightSlot < MAX_AMBIENT_LIGHTS; i++) {
        const o = nearestLampIdx[i] * 8;
        world.setAmbientPointLight(
          lightSlot++,
          lampCoords[o],
          lampCoords[o + 1],
          lampCoords[o + 2],
          lampCoords[o + 3],
          lampCoords[o + 4],
          lampCoords[o + 5],
          lampCoords[o + 6] * nightScale,
          lampCoords[o + 7],
        );
      }

      // Nearest traffic headlights & brake lights illuminate wet streets dynamically!
      if (trafficSim && night > 0.05) {
        const agents = trafficSim.agents;
        const maxTrafficLights = 10;
        let added = 0;
        for (let i = 0; i < agents.length && added < maxTrafficLights && lightSlot + 1 < MAX_AMBIENT_LIGHTS; i++) {
          const a = agents[i];
          const wx = a.x;
          const wz = -a.y;
          const d2 = (wx - playerX) * (wx - playerX) + (wz - playerZ) * (wz - playerZ);
          if (d2 > 130 * 130) continue;
          const fx = Math.cos(a.h);
          const fz = -Math.sin(a.h);
          const halfL = a.length * 0.52;
          // Front warm headlight glow
          world.setAmbientPointLight(
            lightSlot++,
            wx + fx * halfL,
            0.65,
            wz + fz * halfL,
            1.0,
            0.94,
            0.82,
            16.0 * night,
            18,
          );
          // Rear red taillight / brake glow
          const brakeBoost = a.v < 2.2 || a.hold > 0 ? 1.9 : 1.0;
          world.setAmbientPointLight(
            lightSlot++,
            wx - fx * halfL,
            0.72,
            wz - fz * halfL,
            1.0,
            0.06,
            0.02,
            8.5 * brakeBoost * night,
            11,
          );
          added++;
        }
      }
      world.ambientPointLightCount = lightSlot;
    },

    getTrafficBlips(out: Blip[]) {
      if (!trafficSim) return;
      const agents = trafficSim.agents;
      for (let i = 0; i < agents.length; i++) {
        const a = agents[i];
        out.push({ x: a.x, z: -a.y, color: '#94a3b8', v: a.v });
      }
    },

    getStats() {
      return {
        tileCount,
        buildingCount,
        trafficActive: trafficSim ? trafficSim.agents.length : 0,
        pedestriansActive: pedSim ? pedSim.agents.length : 0,
        streetLamps: lampTotal,
      };
    },

    dispose() {
      trafficCollision?.dispose();
    },
  };
}
