// Golden Line ambient flocking birds for Open Grid (daytime / golden hour / dusk).
// Adapted from StarKnightt/golden-line (MIT) — zero compute shaders, placed on PROP_DETAIL_LAYER
// so PlanarRoadReflector and CarProbe skip them cleanly.
import * as THREE from 'three/webgpu';
import {
  vec3,
  vec4,
  float,
  attribute,
  positionGeometry,
  cameraPosition,
  varying,
  sin,
  cos,
  abs,
  sign,
  select,
  min,
  max,
  normalize,
  smoothstep,
  length,
  mix,
} from 'three/tsl';
import { PROP_DETAIL_LAYER } from '../../fx/roadReflections';
import { getGoldenAtmosphere } from './atmosphere';
import { globalUniform } from './materials';

const MAX_BIRDS = 30;
const SHOULDER = 0.045;
const ELBOW = 0.21;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildSilhouette(): THREE.InstancedBufferGeometry {
  const p: number[] = [];
  const rim: number[] = [];
  const tri = (a: number[], b: number[], c: number[]) => {
    for (const v of [a, b, c]) {
      p.push(v[0], v[1], v[2]);
      rim.push(v[3] ?? 0);
    }
  };
  const nose = [0, 0.004, 0.2];
  const crown = [0, 0.022, 0.135];
  const neckL = [0.017, 0, 0.13];
  const neckR = [-0.017, 0, 0.13];
  const back = [0, 0.028, 0.01];
  const belly = [0, -0.027, 0.015];
  const sideL = [0.034, 0, 0.01];
  const sideR = [-0.034, 0, 0.01];
  const rump = [0, 0.004, -0.15];

  tri(nose, neckL, crown); tri(nose, crown, neckR);
  tri(crown, neckL, back); tri(crown, back, neckR);
  tri(neckL, sideL, back); tri(neckR, back, sideR);
  tri(back, sideL, rump); tri(back, rump, sideR);
  tri(nose, belly, neckL); tri(nose, neckR, belly);
  tri(neckL, belly, sideL); tri(neckR, sideR, belly);
  tri(belly, rump, sideL); tri(belly, sideR, rump);
  tri(rump, [0.044, 0, -0.272], [0.016, 0, -0.295]);
  tri(rump, [0.016, 0, -0.295], [-0.016, 0, -0.295]);
  tri(rump, [-0.016, 0, -0.295], [-0.044, 0, -0.272]);

  for (const s of [1, -1]) {
    const v = (x: number, z: number, edge: number) => [x * s, 0.004, z, edge];
    const A = v(SHOULDER, 0.082, 1);
    const B = v(SHOULDER, -0.082, -1);
    const C = v(ELBOW, 0.104, 1);
    const D = v(ELBOW, -0.092, -1);
    const E = v(0.35, 0.064, 1);
    const F = v(0.34, -0.074, -1);
    const G = v(0.5, -0.034, 0);
    const H = v(0.43, -0.086, -0.6);
    const I = v(0.475, -0.074, -0.4);
    const quad = (a: number[], b: number[], c: number[], d: number[]) => {
      if (s > 0) { tri(a, c, b); tri(b, c, d); }
      else { tri(a, b, c); tri(b, d, c); }
    };
    quad(A, B, C, D);
    quad(C, D, E, F);
    quad(E, F, G, I);
    tri(F, I, H);
  }

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(p), 3));
  geo.setAttribute('rim', new THREE.BufferAttribute(new Float32Array(rim), 1));
  return geo;
}

export interface GoldenBirdsHandle {
  update(dt: number, camera: THREE.PerspectiveCamera, nightFactor: number, isRain: boolean): void;
  dispose(): void;
}

export function createGoldenBirds(scene: THREE.Scene, seed = 2718): GoldenBirdsHandle {
  const geometry = buildSilhouette();
  const makeAttr = (name: string) => {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BIRDS * 4), 4);
    geometry.setAttribute(name, a);
    return a;
  };
  const aPos = makeAttr('bPos');
  const aDir = makeAttr('bDir');
  const aWing = makeAttr('bWing');
  geometry.instanceCount = 0;

  const iPos = attribute('bPos', 'vec4');
  const iDir = attribute('bDir', 'vec4');
  const iWing = attribute('bWing', 'vec4');
  const local = positionGeometry;
  const ax = abs(local.x);
  const side = sign(local.x);
  const t1 = iWing.x;
  const t2 = iWing.x.add(iWing.y);
  const inner = min(ax.sub(SHOULDER), float(ELBOW - SHOULDER));
  const outer = max(ax.sub(ELBOW), 0);
  const isWing = ax.greaterThan(SHOULDER + 0.001);
  const wx = select(isWing, side.mul(float(SHOULDER).add(inner.mul(cos(t1))).add(outer.mul(cos(t2)))), local.x);
  const wy = select(isWing, local.y.add(inner.mul(sin(t1))).add(outer.mul(sin(t2))), local.y);
  const wz = local.z.sub(outer.mul(iWing.z));
  const flapped = vec3(wx, wy, wz).mul(iPos.w);

  const cb = cos(iDir.z);
  const sb = sin(iDir.z);
  const b = vec3(flapped.x.mul(cb).sub(flapped.y.mul(sb)), flapped.x.mul(sb).add(flapped.y.mul(cb)), flapped.z);
  const cp = cos(iDir.y);
  const sp = sin(iDir.y);
  const q = vec3(b.x, b.y.mul(cp).add(b.z.mul(sp)), b.z.mul(cp).sub(b.y.mul(sp)));
  const cyaw = cos(iDir.x);
  const syaw = sin(iDir.x);
  const turned = vec3(q.x.mul(cyaw).add(q.z.mul(syaw)), q.y, q.z.mul(cyaw).sub(q.x.mul(syaw)));

  const tone = globalUniform(new THREE.Color(0.036, 0.030, 0.027));
  const skyTone = globalUniform(new THREE.Color(0.025, 0.032, 0.045));
  const camUp = globalUniform(new THREE.Vector3(0, 1, 0));
  const pixel = globalUniform(0.001);

  const toBird = iPos.xyz.sub(cameraPosition);
  const away = max(length(toBird), 1);
  const onePixel = away.mul(pixel);
  const across = iPos.w.div(onePixel);
  const stroke = camUp.mul(attribute('rim', 'float').mul(onePixel.mul(0.55)));

  const material = new THREE.MeshBasicNodeMaterial({
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
  });
  material.positionNode = turned.add(iPos.xyz).add(stroke);

  const atm = getGoldenAtmosphere();
  const fromAbove = varying(smoothstep(-0.05, 0.4, normalize(toBird.negate()).y), 'vOGBirdAbove');
  const plumage = varying(iDir.w, 'vOGBirdTint');
  const hazeCol = atm ? atm.hazeColor(toBird.div(away)) : vec3(0.72, 0.68, 0.64);
  const veil = varying(vec4(hazeCol, smoothstep(80, 450, away).mul(0.24).add(0.03)), 'vOGBirdVeil');
  const shows = varying(
    smoothstep(2.0, 4.2, across).mul(mix(float(0.84), float(0.96), smoothstep(4, 12, across))).mul(iWing.w),
    'vOGBirdShows',
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const birdCol: any = mix(tone.mul(plumage).add(skyTone.mul(fromAbove)), veil.rgb, veil.a);
  material.colorNode = vec4(birdCol, shows);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'golden_line_birds';
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 14;
  mesh.layers.set(PROP_DETAIL_LAYER);
  scene.add(mesh);

  const rand = mulberry32(seed);
  const range = (a: number, b2: number) => a + (b2 - a) * rand();
  const kinds = [
    { count: 11, span: 1.3, speed: 12.0, beat: 3.1, glide: 0.34, spread: [22, 6, 30], vee: false },
    { count: 9, span: 1.8, speed: 15.5, beat: 2.35, glide: 0.08, spread: [1.5, 0.5, 1.3], vee: true },
    { count: 8, span: 0.92, speed: 14.0, beat: 4.5, glide: 0.24, spread: [10, 3.5, 16], vee: false },
  ];

  const flocks = kinds.map((kind, idx) => {
    const ang = (idx / kinds.length) * Math.PI * 2 + range(0, 1.2);
    return {
      speed: kind.speed,
      beat: kind.beat,
      glide: kind.glide,
      x: Math.cos(ang) * (130 + idx * 65),
      y: 48 + idx * 18,
      z: Math.sin(ang) * (130 + idx * 65),
      heading: ang + Math.PI * 0.55,
      turn: (idx % 2 === 0 ? 1 : -1) * (0.04 + rand() * 0.03),
      wander: range(0, 100),
      initialized: false,
      birds: Array.from({ length: kind.count }, (_, i) => {
        let ox: number;
        let oy: number;
        let oz: number;
        if (kind.vee) {
          const rank = Math.ceil(i / 2);
          const arm = i % 2 === 0 ? 1 : -1;
          ox = arm * rank * 2.2 * range(0.85, 1.15) + range(-0.4, 0.4);
          oz = -rank * 2.0 * range(0.85, 1.2) + range(-0.5, 0.5);
          oy = range(-0.45, 0.45) - rank * 0.08;
        } else {
          ox = range(-1, 1) * kind.spread[0];
          oy = range(-1, 1) * kind.spread[1];
          oz = range(-1, 1) * kind.spread[2];
        }
        return {
          ox, oy, oz,
          phase: range(0, 6.28),
          rate: range(0.9, 1.12),
          span: kind.span * range(0.78, 1.22),
          sway: range(0, 100),
          glidePhase: range(0, 100),
          tint: range(0.72, 1.32),
          flap: range(0, 6.28),
          amp: 1,
        };
      }),
    };
  });

  let elapsedS = 0;

  return {
    update(dt, camera, nightFactor, isRain) {
      const clampedDt = Math.max(0, Math.min(0.1, dt));
      elapsedS += clampedDt;
      const activeFactor = Math.max(0, Math.min(1, (0.82 - nightFactor) / 0.25)) * (isRain ? 0.15 : 1.0);
      if (activeFactor <= 0.02) {
        mesh.visible = false;
        geometry.instanceCount = 0;
        return;
      }
      mesh.visible = true;

      const h = typeof window !== 'undefined' ? Math.max(480, window.innerHeight) : 900;
      pixel.value = (Math.tan((camera.fov * Math.PI) / 360) * 2) / h;
      const e = camera.matrixWorld.elements;
      camUp.value.set(e[4], e[5], e[6]).normalize();

      const cx = camera.position.x;
      const cy = camera.position.y;
      const cz = camera.position.z;
      let count = 0;

      for (let fi = 0; fi < flocks.length; fi++) {
        const fl = flocks[fi];
        if (!fl.initialized || Math.hypot(cx - fl.x, cz - fl.z) > 650) {
          const ang = fi * 2.1 + elapsedS * 0.1;
          fl.x = cx + Math.cos(ang) * (130 + fi * 55);
          fl.z = cz + Math.sin(ang) * (130 + fi * 55);
          fl.y = cy + 44 + fi * 18;
          fl.initialized = true;
        }
        const toHomeX = cx - fl.x;
        const toHomeZ = cz - fl.z;
        const homeDist = Math.hypot(toHomeX, toHomeZ);
        let desiredTurn = Math.sin(elapsedS * 0.14 + fl.wander) * 0.07 + fl.turn * 0.35;
        if (homeDist > 300) {
          const homeAng = Math.atan2(toHomeX, toHomeZ);
          let diff = homeAng - fl.heading;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          desiredTurn += Math.max(-0.28, Math.min(0.28, diff * 0.4));
        }
        fl.heading += desiredTurn * clampedDt;
        const ch = Math.cos(fl.heading);
        const sh = Math.sin(fl.heading);
        fl.x += sh * fl.speed * clampedDt;
        fl.z += ch * fl.speed * clampedDt;
        const targetY = cy + 42 + fi * 15 + Math.sin(elapsedS * 0.19 + fl.wander) * 12;
        fl.y += (targetY - fl.y) * Math.min(1, clampedDt * 0.6);

        const bank = Math.max(-0.45, Math.min(0.45, -desiredTurn * 2.2));
        for (const bd of fl.birds) {
          if (count >= MAX_BIRDS) break;
          const driftX = Math.sin(elapsedS * 0.45 + bd.sway) * 1.4;
          const driftY = Math.cos(elapsedS * 0.62 + bd.sway) * 0.65;
          const bx = fl.x + (bd.ox + driftX) * ch + bd.oz * sh;
          const by = fl.y + bd.oy + driftY;
          const bz = fl.z - (bd.ox + driftX) * sh + bd.oz * ch;

          const glideWave = Math.sin(elapsedS * 0.55 + bd.glidePhase) * 0.5 + 0.5;
          const targetAmp = glideWave < fl.glide ? 0.08 : 1.0;
          bd.amp += (targetAmp - bd.amp) * Math.min(1, clampedDt * 3.5);
          bd.flap += clampedDt * fl.beat * bd.rate * Math.PI * 2 * (0.35 + 0.65 * bd.amp);

          const shoulder = Math.sin(bd.flap + bd.phase) * 0.54 * bd.amp + (1 - bd.amp) * 0.08;
          const elbow = Math.sin(bd.flap + bd.phase - 1.15) * 0.46 * bd.amp - (1 - bd.amp) * 0.05;
          const sweep = 0.06 + (1 - bd.amp) * 0.09;

          aPos.setXYZW(count, bx, by, bz, bd.span);
          aDir.setXYZW(count, fl.heading, Math.sin(elapsedS * 0.7 + bd.sway) * 0.05, bank, bd.tint);
          aWing.setXYZW(count, shoulder, elbow, sweep, activeFactor);
          count++;
        }
      }

      geometry.instanceCount = count;
      aPos.needsUpdate = true;
      aDir.needsUpdate = true;
      aWing.needsUpdate = true;
    },
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
}
