// Photorealistic procedural building facade + roof materials for New York (docs/nyc_buildings.md).
// - True 3D Ray-Box Interior Mapping (PS5 Spider-Man style): exact ray-box intersection in wall-tangent space
//   producing real receding 3D ceilings, floors, side walls, back walls, mid-room furniture depth, and
//   world-space 3D exterior glass reflections with per-pane thermal warp.
// (Wall breaches are geometry + a depth portal, breach.ts: the facade shader never changes.)
import { SHARE } from './facadeLayout';
import { KIT_NEAR, kitOn } from './facadeKit';
import { getRoomAtlas, HOME0, roomAt } from './rooms';
import facadesJson from '../../../../data/cities/facades.json';
import * as THREE from 'three/webgpu';
import {
  Fn, If, dFdx, dFdy,
  attribute, uv, positionView, positionWorld, cameraPosition, normalWorld, frontFacing, uniform, time,
  float, vec2, vec3, select, mix, step, smoothstep, clamp, floor, fract, mod, abs, min, max,
  sin, cos, dot, length, pow, fwidth, texture, bumpMap, normalMap, normalize, reflect,
} from 'three/tsl';
import { getSignAtlasTexture } from './signAtlas';
import { cityNight } from './cityNight';
import { getActiveKitMaterials, type KitMaterialSet } from '../../fx/kitMaterials';

const facadeNight = cityNight;
const WINDOW_EM = uniform(1.35);
const SHOP_EM = uniform(1.25);
const SIGN_EM = uniform(3.6);


const v3 = (r: number, g: number, b: number) => vec3(r, g, b);
const hash11 = (p: any) => fract(sin(p.mul(127.1)).mul(43758.5453));
const hash12 = (p: any) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453));
const pickF = (seed: any, k: number) => fract(seed.mul(k));   // = facadeLayout.pick
const cov = (d: any, w: any) => smoothstep(w.negate(), w, d);

// ---- Per-city architecture (setCityStyle, called by the streamer when a city loads; uniforms: no recompile) -------------------
/** x window-bay width, y window width, z window height, w floor height: scales of the per-kind values */
const styleDims = uniform(new THREE.Vector4(1, 1, 1, 1));
/** x share of buildings with wrought-iron balconies, y with wooden shutters, z plaster (smooth render instead of stone
 *  joints on non-brick walls), w Paris-style balcony bands (continuous along the 2nd and 5th floors only) */
const styleDeco = uniform(new THREE.Vector4(0, 0, 0, 0));
/** x 1 = the walls take their material and colour from the city's own palette (tools/nyc/buildings.py CITY_PALETTES, baked per
 *  building), 0 = New York's original rule (brick by building type and age); y = green/red share under which a dark wall is brick
 *  (London's yellow stock brick is far less red than the rest) */
const styleWall = uniform(new THREE.Vector2(0, 0.8));
/** Brick of the city: walls whose baked tint is reddish are pulled to this colour by w (0 = as baked). Paris' few red utility buildings become
 *  limestone, London's and the others' brick loses its orange cast. Same rule in the near and the far shader. */
/** window frames: colour, w 1 = casements (centre post and a transom) instead of sashes */
const styleFrame = uniform(new THREE.Vector4(0.05, 0.052, 0.055, 0));
const styleBrick = uniform(new THREE.Vector4(0.3, 0.17, 0.125, 0));
const BRICKS: Record<string, [number, number, number, number]> = {
  paris: [0.56, 0.5, 0.4, 0.92], london: [0.25, 0.15, 0.115, 0.75], amsterdam: [0.2, 0.115, 0.09, 0.6], tokyo: [0.4, 0.37, 0.33, 0.6], seoul: [0.33, 0.24, 0.2, 0.6],
  lisbon: [0.55, 0.44, 0.36, 0.5], singapore: [0.5, 0.42, 0.35, 0.6],
};
export function cityTint(c: any) {
  const red = smoothstep(0.74, 0.62, c.g.div(max(c.r, 0.01)));
  const target = styleBrick.xyz.mul(dot(c, vec3(0.3, 0.5, 0.2)).div(0.25).clamp(0.8, 1.25));
  // New York's night look was tuned on the baked brick: there the correction fades out after dark
  // deep blue and teal are the colour of the towers' glass, not of walls and frames: those are grey stone, metal and concrete
  const blue = smoothstep(1.4, 2.4, c.b.div(max(c.r, 0.01))).mul(styleWall.x).mul(0.85), grey = vec3(0.98, 1, 1.03).mul(dot(c, vec3(0.3, 0.5, 0.2)).mul(1.5).add(0.03));
  return mix(mix(c, target, red.mul(styleBrick.w).mul(mix(float(1), styleWall.x, facadeNight))), grey, blue);
}
const shutterCol = uniform(new THREE.Color(0.2, 0.26, 0.2));
type CityStyle = [dims: [number, number, number, number], deco: [number, number, number, number], shutter: [number, number, number]];
/** The city's architecture for every facade (unknown ids, New York: the original look). */
export function setCityStyle(id: string) {
  const known = id in facadesJson.cities && id !== 'nyc', c = facadesJson.cities[(known ? id : 'nyc') as keyof typeof facadesJson.cities];
  styleDims.value.set(c.scale[0], c.scale[1], c.scale[2], c.scale[3]);
  styleDeco.value.set(c.balcony, c.shutters, c.plaster, c.bands);
  shutterCol.value.setRGB(c.shutter_col[0], c.shutter_col[1], c.shutter_col[2]);
  styleFrame.value.set(c.frame[0], c.frame[1], c.frame[2], c.casement);
  styleWall.value.set(known ? 1 : 0, id === 'london' ? 0.87 : id === 'toronto' ? 0.82 : 0.8);
  const brick = BRICKS[id] ?? (known ? [0.28, 0.165, 0.125, 0.45] : [0.25, 0.14, 0.105, 0.75]);
  styleBrick.value.set(brick[0], brick[1], brick[2], brick[3]);
}
const pulse = (x: any, a: any, b: any, w: any) => cov(x.sub(a), w).mul(cov(b.sub(x), w));

/**
 * Exact 3D Ray-Box Interior Mapping in wall-tangent coordinates.
 * Given a window's normalized cell coordinates (uWin in 0..1, vWin in 0..1) and room depth `depth`,
 * intersects the camera-to-fragment ray with the 5 interior planes of the 3D box behind the glass:
 * ceiling (y=1), floor (y=0), left wall (x=0), right wall (x=1), and back wall (z=depth).
 */
function rayBoxRoom(uWin: any, vWin: any, rayX: any, rayY: any, rayZ: any, depth: any) {
  // Architectural double-pane glass refracts grazing street-level rays inward (Snell's law IOR ~1.52),
  // ensuring you always see into the 3D room (side wall + ceiling + floor + back wall) down long avenues.
  const rx = rayX.mul(0.54);
  const ry = rayY.mul(0.64);
  const rz = max(mix(rayZ, float(0.82), 0.58), 0.48);
  const tBack = depth.div(rz);
  const rySafe = select(ry.greaterThanEqual(0), max(ry, 0.001), min(ry, -0.001));
  const tY = select(ry.greaterThanEqual(0), float(1).sub(vWin).div(rySafe), vWin.negate().div(rySafe));
  const rxSafe = select(rx.greaterThanEqual(0), max(rx, 0.001), min(rx, -0.001));
  const tX = select(rx.greaterThanEqual(0), float(1).sub(uWin).div(rxSafe), uWin.negate().div(rxSafe));
  const tHit = min(tBack, min(tY, tX));

  const hitX = clamp(uWin.add(rx.mul(tHit)), 0, 1);
  const hitY = clamp(vWin.add(ry.mul(tHit)), 0, 1);
  const hitZ = clamp(rz.mul(tHit).div(depth), 0, 1); // 0 at window plane -> 1 at back wall

  // Mid-room 3D parallax plane at z = 0.46 * depth (for 3D desks, monitors, partitions, retail counters/racks)
  const tMid = tBack.mul(0.46);
  const midX = uWin.add(rx.mul(tMid));
  const midY = vWin.add(ry.mul(tMid));
  const inMid = step(tMid, tHit).mul(step(0.02, midX)).mul(step(midX, 0.98)).mul(step(0.0, midY)).mul(step(midY, 0.96));

  const onCeil = step(tY.sub(0.002), tHit).mul(step(0, ry));
  const onFloor = step(tY.sub(0.002), tHit).mul(step(ry, 0));
  const onSide = step(tX.sub(0.002), tHit).mul(float(1).sub(onCeil)).mul(float(1).sub(onFloor));
  const onBack = float(1).sub(max(onCeil, max(onFloor, onSide)));

  // 3D crease ambient occlusion in the corners where walls, ceiling, and floor meet
  const edgeX = smoothstep(0.0, 0.16, min(hitX, float(1).sub(hitX)));
  const edgeY = smoothstep(0.0, 0.16, min(hitY, float(1).sub(hitY)));
  const edgeZ = smoothstep(0.0, 0.22, float(1).sub(hitZ).add(0.12));
  const roomAO = mix(0.18, 1.0, min(edgeX, edgeY).mul(edgeZ));

  return { hitX, hitY, hitZ, midX, midY, inMid, onCeil, onFloor, onSide, onBack, roomAO };
}

/**
 * Upper-floor window light: the 3D room behind each lit window (ceiling fixtures, walls, desks, monitors, curtains,
 * blinds). `E` holds only vars materialized before the branch (see facadeGraph): nothing here may use derivatives.
 */
function upperRoomEmissive(E: any) {
  const ceilGridX = fract(E.hitX.mul(mix(1.0, 2.0, E.office)).add(E.h1.mul(0.3)));
  const ceilGridZ = fract(E.hitZ.mul(2.0));
  const officeTroffer = pulse(ceilGridX, float(0.22), float(0.78), float(0.08)).mul(pulse(ceilGridZ, float(0.18), float(0.82), float(0.08)));
  const homePendant = float(1).sub(smoothstep(0.06, 0.34, length(vec2(E.hitX.sub(0.5), E.hitZ.sub(0.45)))));
  const ceilFixture = mix(homePendant, officeTroffer, E.office).mul(E.onCeil);
  const ceilPlenum = E.onCeil.mul(0.32);

  const wallAccent = mix(v3(0.95, 0.88, 0.78), select(E.h3.lessThan(0.35), v3(0.72, 0.82, 0.95), select(E.h3.lessThan(0.7), v3(0.98, 0.76, 0.56), v3(0.85, 0.92, 0.86))), float(0.45));
  const sideShelves = mix(0.76, 1.0, smoothstep(0.12, 0.28, fract(E.hitY.mul(3.0).add(E.h2))));
  const backPanel = pulse(E.hitX, float(0.18), float(0.82), float(0.06)).mul(pulse(E.hitY, float(0.38), float(0.80), float(0.06)));
  const backSurf = E.onBack.mul(mix(0.56, 0.74, backPanel.mul(step(0.35, E.h3)))).mul(E.zAtten);
  const sideSurf = E.onSide.mul(0.48).mul(sideShelves).mul(E.zAtten);

  const deskX0 = E.h1.mul(0.35).add(0.12);
  const midDesk = pulse(E.midX, deskX0, deskX0.add(0.42), float(0.06)).mul(float(1).sub(smoothstep(0.24, 0.36, E.midY))).mul(E.inMid);
  const monitorGlow = pulse(E.midX, deskX0.add(0.08), deskX0.add(0.32), float(0.04))
    .mul(pulse(E.midY, float(0.32), float(0.52), float(0.04))).mul(E.inMid).mul(step(0.45, E.h4));

  const wallSurf = backSurf.add(sideSurf).add(ceilPlenum).add(E.floorBounce).mul(float(1).sub(midDesk.mul(0.42)));

  const warm = mix(v3(1.0, 0.68, 0.38), v3(1.0, 0.86, 0.66), clamp(E.h2.mul(1.8), 0, 1));
  const cool = select(E.h2.greaterThan(0.92), v3(0.45, 0.68, 1.0), v3(0.82, 0.91, 1.0));
  const lightCol = mix(warm, cool, step(float(0.72).sub(E.office.mul(0.28)), E.h2)).mul(wallAccent);

  const curtain = step(0.68, E.h4).mul(float(1).sub(E.office));
  const wlx = select(E.h3.greaterThan(0.5), E.uWin, float(1).sub(E.uWin));
  const curt = mix(1.0, smoothstep(0.08, 0.42, wlx).mul(0.82).add(0.18), curtain);
  const hasBlinds = step(0.64, E.h4).mul(E.office);
  const blindDrop = smoothstep(float(1).sub(E.h2.mul(0.55).add(0.15)), float(1).sub(E.h2.mul(0.55).add(0.11)), E.wl);
  const blindSlats = mix(0.35, 0.92, step(0.35, fract(E.fy.mul(22.0))));
  const blinds = mix(1.0, mix(1.0, blindSlats, blindDrop), hasBlinds.mul(E.dfade));

  const roomLuminance = wallSurf.add(ceilFixture.mul(1.25)).add(monitorGlow.mul(0.85)).mul(E.roomAO);
  const unlitRoom = wallSurf.mul(0.08).add(ceilFixture.mul(0.04)).mul(E.roomAO);
  const lamp = mix(unlitRoom, roomLuminance.mul(E.h3.mul(0.38).add(0.64)), E.litOn).mul(curt).mul(blinds);
  const litAvg = E.litFrac.mul(0.28);
  const lit = mix(litAvg, lamp, E.dfade);
  const emWin = lightCol.mul(E.win).mul(lit).mul(WINDOW_EM);
  return emWin.mul(float(1).sub(E.rail.mul(0.8)).sub(E.munt.mul(0.8)));
}

/**
 * Ground-floor storefront light: the shop interior behind the glass (ceiling spots, shelves, counters, lobby) and the
 * neon sign. Same contract as upperRoomEmissive; the sign atlas is sampled with explicit gradients (textureSampleGrad).
 */
function storefrontEmissive(E: any) {
  const nSpots = floor(E.hs3.mul(3.0)).add(2.0);
  const spX = fract(E.hitX.mul(nSpots).add(E.hs.mul(0.25))).sub(0.5);
  const spZ = fract(E.hitZ.mul(2.0)).sub(0.5);
  const shopCeilLights = float(1).sub(smoothstep(0.05, 0.28, length(vec2(spX, spZ)))).mul(E.onCeil);
  const shopCeilPlenum = E.onCeil.mul(0.30);

  const wallSpotPool = float(1).sub(smoothstep(0.08, 0.52, length(vec2(fract(E.hitX.mul(2.0)).sub(0.5), E.hitY.sub(0.62)))));
  const shelfRows = mix(0.74, 1.0, smoothstep(0.12, 0.32, fract(E.hitY.mul(4.0).add(E.hs3))));
  const shopBackLit = E.onBack.mul(mix(0.52, 0.78, wallSpotPool.mul(0.65).add(0.35)).mul(mix(1.0, shelfRows, step(0.45, E.hs2)))).mul(E.zAtten);
  const shopSideLit = E.onSide.mul(0.46).mul(shelfRows).mul(E.zAtten);

  const cntX0 = E.hs.mul(0.28).add(0.14);
  const midCounter = pulse(E.midX, cntX0, cntX0.add(0.46), float(0.06))
    .mul(float(1).sub(smoothstep(0.20, 0.32, E.midY))).mul(E.inMid);
  const midCaseGlow = pulse(E.midX, cntX0.add(0.06), cntX0.add(0.40), float(0.04))
    .mul(pulse(E.midY, float(0.18), float(0.28), float(0.03))).mul(E.inMid).mul(step(0.4, E.hs3));

  const shopWallLit = shopBackLit.add(shopSideLit).add(shopCeilPlenum).mul(float(1).sub(midCounter.mul(0.38)));
  const shop3D = shopWallLit.add(E.floorBounce).add(shopCeilLights.mul(1.15)).add(midCaseGlow.mul(0.65)).mul(E.roomAO);

  const shopCol = select(E.hs2.lessThan(0.32), v3(1.0, 0.78, 0.50),
    select(E.hs2.lessThan(0.64), v3(0.98, 0.90, 0.78),
      select(E.hs2.lessThan(0.85), v3(0.78, 0.90, 1.0), v3(1.0, 0.64, 0.42))));
  const signTexCol = texture(E.atlas, E.signUV).grad(E.signDx, E.signDy).rgb;

  const lobbyGlow = shop3D.mul(E.lobby).mul(0.78);
  return shopCol.mul(E.shopGlass).mul(E.open.mul(shop3D).add(lobbyGlow)).mul(E.frame).mul(SHOP_EM).add(signTexCol.mul(E.sign).mul(SIGN_EM));
}

function facadeGraph() {
  const U = uv();
  const u = U.x, v = U.y;
  const col = attribute('color', 'vec4');
  const bld = attribute('_bld', 'vec4');
  const tint = cityTint(col.rgb), ao = col.a;
  const seed = bld.x, kind = bld.z, era = bld.w;

  const fw = max(fwidth(U), vec2(1e-4, 1e-4)).toVar();
  const dist = positionView.z.negate();
  const dfade = float(1).sub(smoothstep(90.0, 260.0, dist));
  const mfade = float(1).sub(smoothstep(22.0, 72.0, dist));
  // where the 3D pieces (facadeKit.ts) stand, their painted versions step back
  const painted = mix(float(1), smoothstep(KIT_NEAR * 0.8, KIT_NEAR * 0.95, length(positionWorld.sub(cameraPosition))), kitOn);

  // World-space view vector & wall tangent basis for true 3D interior ray-casting and 3D glass reflections
  const V = positionWorld.sub(cameraPosition).normalize();
  const Nw = normalWorld.normalize();
  const Tw = vec3(Nw.z, float(0.0), Nw.x.negate()).normalize();   // along +u (walls run counter-clockwise round the footprint)
  const rayX = dot(V, Tw);
  const rayY = V.y;
  const rayZ = max(dot(V.negate(), Nw), 0.05);

  const k0 = step(kind, 0.5);
  const k1 = step(0.5, kind).mul(step(kind, 1.5));
  const k2 = step(1.5, kind).mul(step(kind, 2.5));
  const k3 = step(2.5, kind).mul(step(kind, 3.5));
  const k4 = step(3.5, kind).mul(step(kind, 4.5));

  const fh0 = select(kind.lessThan(0.5), float(3.4),
    select(kind.lessThan(1.5), float(3.6),
      select(kind.lessThan(2.5), float(4.0),
        select(kind.lessThan(3.5), float(4.1),
          select(kind.lessThan(4.5), float(4.2), float(4.0))))));
  const bw0 = select(kind.lessThan(0.5), float(1.75),
    select(kind.lessThan(1.5), float(2.2),
      select(kind.lessThan(2.5), float(2.8),
        select(kind.lessThan(3.5), float(1.9),
          select(kind.lessThan(4.5), float(3.4), float(2.6))))));
  const wf0 = select(kind.lessThan(0.5), float(0.46),
    select(kind.lessThan(1.5), float(0.54),
      select(kind.lessThan(2.5), float(0.68),
        select(kind.lessThan(3.5), float(0.88),
          select(kind.lessThan(4.5), float(0.70), float(0.55))))));
  const hf0 = select(kind.lessThan(0.5), float(0.56),
    select(kind.lessThan(1.5), float(0.58),
      select(kind.lessThan(2.5), float(0.66),
        select(kind.lessThan(3.5), float(0.82),
          select(kind.lessThan(4.5), float(0.68), float(0.62))))));

  const gf = select(kind.lessThan(0.5), float(3.8), select(kind.lessThan(1.5), float(4.2), float(4.8)));
  const isMon = step(5.5, kind);   // kind 6: churches, towers, monuments: stone, no window grid, no shopfronts
  const fh = fh0.mul(styleDims.w), bw = bw0.mul(styleDims.x);
  const wf = min(wf0.mul(styleDims.y), float(0.92)), hf = min(hf0.mul(styleDims.z), float(0.8));
  // walls without shops (facadeLayout.assignShops marks them with + 0.5 floors): flats down to the street
  const homes = step(0.25, fract(bld.y.add(0.001))).mul(step(kind, 5.5));
  const xF = u.div(bw), yF = select(v.lessThan(gf).and(homes.greaterThan(0.5)), max(v, 0).sub(gf).div(gf), v.sub(gf).div(fh));   // (v < 0: the base below a sloping street)
  const bid = floor(xF), fidx = floor(yF);
  const fx = fract(xF), fy = fract(yF);
  const wx = fw.x.div(bw), wy = fw.y.div(fh);

  const x0 = float(1).sub(wf).mul(0.5), x1 = float(1).sub(x0);
  const y0 = float(0.18), y1 = y0.add(hf);
  const inX = pulse(fx, x0, x1, wx);
  const inY = pulse(fy, y0, y1, wy);
  const notMon = float(1).sub(isMon);
  const hasSh = step(pickF(seed, SHARE.shutters), styleDeco.y).mul(notMon).mul(float(1).sub(k3)).mul(step(0.0, fidx));
  const closedSh = hasSh.mul(step(fract(bid.mul(0.754877).add(fidx.mul(0.56984)).add(seed.mul(SHARE.closed))), 0.3));
  // The glass sits ~20 cm behind the wall: follow the view ray to that plane. What it leaves on the way is the reveal (jamb, soffit, sill).
  const deep = mix(float(0.2), float(0.05), k3).mul(dfade);
  const gx = fx.add(clamp(rayX.div(rayZ), -4, 4).mul(deep).div(bw)), gy = fy.add(clamp(rayY.div(rayZ), -4, 4).mul(deep).div(fh));
  const opening = inX.mul(inY).mul(notMon).mul(float(1).sub(closedSh));
  const win = opening.mul(pulse(gx, x0, x1, wx)).mul(pulse(gy, y0, y1, wy));
  const reveal = opening.sub(win);
  const revealShade = select(gy.greaterThan(y1), float(0.42), select(gy.lessThan(y0), float(1.05), float(0.66)));

  const hasTrim = float(1).sub(k3);
  const sill = pulse(fx, x0.sub(0.04), x1.add(0.04), wx).mul(pulse(fy, y0.sub(0.055), y0, wy)).mul(k0.add(k1).add(k4));
  const lint = pulse(fx, x0.sub(0.05), x1.add(0.05), wx).mul(pulse(fy, y1, y1.add(0.075), wy)).mul(k0.add(k1));
  const spandrel = cov(y0.sub(fy), wy).mul(k2.add(k4).add(step(4.5, kind)).add(k1.mul(step(0.6, era))));
  const belt = cov(float(0.09).sub(fy), wy).mul(step(abs(mod(fidx, 4.0)), 0.5)).mul(hasTrim);
  const quoin = cov(float(0.38).sub(u), fw.x).mul(step(0.5, fract(v.mul(1.25)))).mul(k0.add(k1));
  const trim = sill.add(lint).add(spandrel.mul(0.6)).add(belt.mul(0.8)).add(quoin.mul(0.5)).mul(dfade);

  const wl = clamp(gy.sub(y0).div(hf), 0, 1);
  const wide = styleFrame.w, mAcross = gx.sub(x0).mul(bw), mUp = gy.sub(y0).mul(fh);   // metres from the opening's edge
  const line = (d: any, half: number, w: any) => float(1).sub(cov(abs(d).sub(half), w));
  const border = float(1).sub(cov(min(min(mAcross, wf.mul(bw).sub(mAcross)), min(mUp, hf.mul(fh).sub(mUp))).sub(0.055), fw.x));
  const centre = line(gx.sub(0.5).mul(bw), 0.035, fw.x), meet = line(mix(wl.sub(0.5), wl.sub(0.74), wide).mul(hf).mul(fh), 0.028, fw.y);
  const sash = clamp(max(border, max(meet, centre.mul(max(wide, k4)))), 0, 1).mul(k0.add(k1).add(k4)).add(border.mul(k2).mul(0.8));
  const munt = float(0);
  const mull = float(1).sub(cov(min(fx, float(1).sub(fx)).sub(0.03), wx)).mul(k2.add(k3));
  const rail = sash.mul(dfade);

  const brickNyc = k0.add(k1.mul(step(era, 0.55))).add(k4.mul(step(era, 0.45)));
  const brickCity = k0.add(k1).add(k4).mul(step(tint.r, 0.505)).mul(step(1.5, tint.r.div(max(tint.b, 0.01)))).mul(step(tint.g.div(max(tint.r, 0.01)), styleWall.y));
  const isBrick = mix(brickNyc, brickCity, styleWall.x);
  const bCourses = fract(v.mul(12.0));
  const bRow = floor(v.mul(12.0));
  const bCols = fract(u.mul(4.2).add(mod(bRow, 2.0).mul(0.5)));
  const brickJ = float(1).sub(smoothstep(0.0, 0.14, bCourses).mul(smoothstep(0.0, 0.1, bCols)));
  const blockV = mix(float(2.2), float(1.1), isMon.mul(styleWall.x)), blockU = mix(float(0.9), float(0.42), isMon.mul(styleWall.x));   // monuments: big blocks
  const sCourses = fract(v.mul(blockV));
  const sRow = floor(v.mul(blockV));
  const sCols = fract(u.mul(blockU).add(mod(sRow, 2.0).mul(0.5)));
  const stoneJ = float(1).sub(smoothstep(0.0, 0.06, sCourses).mul(smoothstep(0.0, 0.05, sCols)));
  const plasterW = styleDeco.z.mul(float(1).sub(isBrick)).mul(notMon);
  const joint = mix(stoneJ, brickJ, isBrick).mul(mfade).mul(float(1).sub(plasterW));
  const courseVar = hash11(mix(sRow, bRow, isBrick).add(seed.mul(37.0))).sub(0.5).mul(0.07).mul(mfade);
  let wallLit: any = tint.mul(float(1).add(courseVar)).mul(float(1).sub(joint.mul(0.22)));
  const kit = getActiveKitMaterials();
  const hasWallKit = Boolean(kit.brick && kit.stone_wall && kit.smooth_plaster && kit.rough_plaster);
  let kitWallRough: any = null;
  let kitWallNor: any = null;
  if (hasWallKit) {
    // Keep total fragment sampled textures <= 10 user slots (+ Three.js IBL/shadows <= 16 WebGPU limit):
    // brick (diff+arm+nor), stone_wall (diff+arm+nor), smooth_plaster (diff), rough_plaster (diff) = 8 wall textures.
    const kUV = (s: KitMaterialSet, scale = 1) => vec2(u.div(s.tileM[0] * scale), v.div(s.tileM[1] * scale));
    const bk = kit.brick!, st = kit.stone_wall!, sp = kit.smooth_plaster!, rp = kit.rough_plaster!;
    const uvB = kUV(bk, 1.35), uvS = kUV(st, 1.4), uvSP = kUV(sp, 1.6), uvRP = kUV(rp, 1.6);
    const bkDiff = texture(bk.diff, uvB).rgb, bkArm = texture(bk.arm, uvB), bkNor = texture(bk.nor, uvB).rgb;
    const stDiff = texture(st.diff, uvS).rgb, stArm = texture(st.arm, uvS), stNor = texture(st.nor, uvS).rgb;
    const spDiff = texture(sp.diff, uvSP).rgb;
    const rpDiff = texture(rp.diff, uvRP).rgb;
    const roughPlast = smoothstep(0.40, 0.72, era);
    const plDiff = mix(spDiff, rpDiff, roughPlast);
    const plAo = mix(float(0.94), float(0.86), roughPlast);
    const plRough = mix(float(0.76), float(0.92), roughPlast);
    // Keep plaster normals flat-neutral here (fine stucco micro-grain is added via close-range detail bump below)
    // instead of leaking coarse stone-wall block joints onto smooth stucco/rendered facades.
    const plNor = vec3(0.5, 0.5, 1.0);
    const nonBrickDiff = mix(stDiff, plDiff, plasterW);
    const nonBrickAo = mix(stArm.r, plAo, plasterW);
    const nonBrickRough = mix(stArm.g, plRough, plasterW);
    const nonBrickNor = mix(stNor, plNor, plasterW);
    const scanDiff = mix(nonBrickDiff, bkDiff, isBrick);
    // (the rubble scan belongs to New York's old walls; cut stone, render and concrete elsewhere are smooth)
    const scanAo = mix(mix(nonBrickAo, plAo, styleWall.x), bkArm.r, isBrick);
    const scanRough = mix(mix(nonBrickRough, plRough, styleWall.x), bkArm.g, isBrick);
    const scanNor = mix(nonBrickNor, bkNor, isBrick);
    // Keep per-building tint diversity while bringing scanned brick, stone and plaster detail + AO.
    const tintedScan = mix(scanDiff, tint.mul(scanDiff.mul(2.1)), 0.55).mul(mix(0.68, 1.0, scanAo));
    // other cities: the colour is the palette's, the scans bring only their relief of light and dark (divided by their mean colour,
    // measured on the shipped textures); smooth cut stone and render share the plaster grain, the joints above mark the stone
    const grain = mix(mix(spDiff.div(v3(0.434, 0.392, 0.352)), rpDiff.div(v3(0.298, 0.229, 0.172)), roughPlast.mul(0.6)), mix(vec3(dot(bkDiff, vec3(0.3, 0.5, 0.2)).div(0.17)), bkDiff.div(v3(0.282, 0.136, 0.089)), 0.2), isBrick);   // mortar stays grey
    const cityScan = tint.mul(mix(vec3(1), grain, 0.85)).mul(mix(0.74, 1.0, scanAo)).mul(float(1).sub(joint.mul(0.2))).mul(0.92);
    wallLit = mix(wallLit, mix(tintedScan, cityScan, max(styleWall.x, float(1).sub(facadeNight))), mfade.mul(0.88).mul(float(1).sub(k3.mul(0.8))));
    kitWallRough = scanRough;
    kitWallNor = mix(scanNor, mix(plNor, bkNor, isBrick), styleWall.x);
  }
  const stoneCol = mix(wallLit, v3(0.56, 0.52, 0.44), 0.55);
  const mullCol = mix(wallLit.mul(0.25), v3(0.035, 0.04, 0.05), k3);
  const wallCol = mix(wallLit, mullCol, mull.mul(dfade));

  // ---- Ground-floor & Upper-floor 3D Ray-Box Interior Mapping (Unified single ray-box trace per pixel for performance) ---------------
  const sd2 = floor(seed.mul(997.0));
  const cell = vec2(bid.add(sd2), fidx.add(sd2.mul(0.73)));
  const h1 = hash12(cell);
  const h2 = hash12(cell.add(vec2(17.3, 41.9)));
  const h3 = hash12(cell.add(vec2(73.1, 19.7)));
  const h4 = hash12(cell.add(vec2(11.7, 83.3)));

  const office = step(1.5, kind).mul(step(kind, 3.5));
  const litFrac = hash11(seed.mul(3.1)).mul(0.22).add(0.28).sub(office.mul(0.06));
  const fullFloor = step(hash12(vec2(fidx.add(sd2), sd2.mul(0.31))), 0.12).mul(office);
  const litOn = max(step(h1, litFrac), fullFloor.mul(step(h3, 0.92)));

  // Ground-floor bay layout & per-bay independent 2D hashes
  const atlas = getSignAtlasTexture();
  const gAA = cov(gf.sub(v), fw.y).mul(notMon).mul(float(1).sub(homes));
  const isGround = step(v, gf).mul(float(1).sub(homes));
  const sbw = bw.mul(facadesJson.shop_bays);   // a shopfront spans whole window bays (facadeLayout.ts starts every wall on one)
  const sxF = u.div(sbw);
  const sid = floor(sxF), sf = fract(sxF), swx = fw.x.div(sbw);
  const pier = select(kind.greaterThan(2.5), float(0.09), pickF(seed, SHARE.pier).mul(0.05).add(0.12));
  const sgx = cov(sf.sub(pier), swx).mul(cov(float(1).sub(pier).sub(sf), swx));
  const sgy = cov(v.sub(0.58), fw.y).mul(cov(gf.sub(1.28).sub(v), fw.y));
  // where the 3D shops stand (facadeKit.ts) the wall behind them is plain; New York keeps its painted shopfronts where the map shows none
  const shopHere = max(painted, float(1).sub(styleWall.x));
  const shopGlass = sgx.mul(sgy).mul(shopHere);

  const hs = hash12(vec2(sid.mul(1.37), sd2.add(11.0)));
  const hs2 = hash12(vec2(sid.mul(3.91).add(19.7), sd2.add(47.3)));
  const hs3 = hash12(vec2(sid.mul(7.13).add(53.1), sd2.add(89.1)));
  const open = step(hs, 0.84);
  const shut = step(0.84, hs).mul(step(hs, 0.91)).mul(float(1).sub(k3));
  const lobby = step(0.91, hs);

  // Unified 3D Ray-Box trace: selects upper-window cell UVs or ground-shop cell UVs and traces ONCE per fragment
  const uWin = clamp(gx.sub(x0).div(wf), 0, 1);
  const vWin = wl;
  const roomDepth = mix(0.36, 0.56, h2);
  const uShop = clamp(sf.sub(pier).div(max(float(1).sub(pier.mul(2.0)), 0.2)), 0, 1);
  const vShop = clamp(v.sub(0.58).div(max(gf.sub(1.86), 1.4)), 0, 1);
  const shopDepth = mix(0.38, 0.62, hs2);

  // its inputs (no derivatives: the trace itself runs inside the glass branch below, see emissiveSplit)
  const rbU = mix(uWin, uShop, isGround), rbV = mix(vWin, vShop, isGround), rbD = mix(roomDepth, shopDepth, isGround);

  const signY = cov(v.sub(gf.sub(1.18)), fw.y).mul(cov(gf.sub(0.36).sub(v), fw.y));
  const signX = cov(sf.sub(0.16), swx).mul(cov(float(0.84).sub(sf), swx));
  const signOn = step(0.28, hs2).mul(float(1).sub(k3)).mul(open);
  const sign = signX.mul(signY).mul(signOn).mul(shopHere);
  const sIdx = clamp(floor(mod(sid.add(sd2), 8.0)), 0, 7);
  const signCol = mod(sIdx, 2.0), signRow = floor(sIdx.div(2.0));
  const su = clamp(sf.sub(0.16).div(0.68), 0.02, 0.98);
  const sv = clamp(v.sub(gf.sub(1.18)).div(0.82), 0.05, 0.95);
  const signAtlasUV = vec2(signCol.mul(0.5).add(su.mul(0.5)), float(0.25).sub(signRow.add(float(1.0).sub(sv)).mul(0.0625)));

  const ribs = step(0.5, fract(v.mul(8.0))).mul(0.22).add(0.78);
  const cornice = cov(v.sub(gf.sub(0.28)), fw.y).mul(cov(gf.sub(v), fw.y));
  const pierCol = mix(wallLit.mul(0.76), stoneCol.mul(0.85), cornice);
  const gCol = mix(pierCol, v3(0.012, 0.015, 0.02), shopGlass);
  let shutterColMetal: any = v3(0.07, 0.075, 0.085).mul(ribs);
  if (kit.painted_metal) {
    const pm = kit.painted_metal;
    const uvPm = vec2(u.div(pm.tileM[0]), v.div(pm.tileM[1]));
    shutterColMetal = texture(pm.diff, uvPm).rgb.mul(0.42).mul(ribs);
  }
  const gCol2 = mix(gCol, shutterColMetal, shopGlass.mul(shut));
  const gAlb = mix(gCol2, v3(0.015, 0.018, 0.022), sign);

  const transom = float(1).sub(cov(abs(v.sub(2.62)).sub(0.035), fw.y)).mul(0.88);
  const mullion = float(1).sub(cov(abs(sf.sub(0.5)).mul(sbw).sub(0.028), fw.x)).mul(0.85);
  const frame = float(1).sub(max(transom, mullion));

  // Window-room light (upper floors) and storefront light (ground floor) are each evaluated only where they show: the
  // emissive used to compute BOTH for every pixel and mix them by gAA (0 above the ground floor, 1 below, a ~1 px ramp
  // at the cornice line). Pixels in that ramp run both branches, so the result is identical everywhere.
  // WGSL rule: no implicit derivatives inside the (per-pixel) branches - every input that uses fwidth (fw: win, rail,
  // munt, shopGlass, sign, frame, gAA) and the sign atlas UV gradients are materialized as vars before them, and the
  // atlas is read with explicit gradients. Inputs shared by both branches are vars too, so they are computed once.
  // The room trace only shows through glass: both emissive terms are multiplied by the window, shop-glass or sign
  // coverage, so where all three are 0 (solid wall) they are exactly 0 and the trace is skipped. Measured 2026-11-21
  // (Paris street, ultra, 4 alternating runs): 18.0 ms GPU either way - window and wall pixels share GPU warps, so the
  // branch saves nothing measurable here; kept because the picture is identical and it cannot cost more.
  const emissiveSplit = Fn(() => {
    const rbu = rbU.toVar(), rbv = rbV.toVar(), rbd = rbD.toVar(), rxv = rayX.toVar(), ryv = rayY.toVar(), rzv = rayZ.toVar();
    const glassHere = max(win, max(shopGlass, sign)).toVar();
    const E0 = {

      // upper floors
      h1: h1.toVar(), h2: h2.toVar(), h3: h3.toVar(), h4, office: office.toVar(), litOn, litFrac,
      uWin: uWin.toVar(), wl: wl.toVar(), fy: fy.toVar(), dfade: dfade.toVar(), win: win.toVar(), rail: rail.toVar(), munt: munt.toVar(),
      // storefronts
      hs: hs.toVar(), hs2: hs2.toVar(), hs3, lobby, open: open.toVar(), shopGlass: shopGlass.toVar(), sign: sign.toVar(), frame: frame.toVar(),
      atlas, signUV: signAtlasUV.toVar(), signDx: dFdx(signAtlasUV).toVar(), signDy: dFdy(signAtlasUV).toVar(),
    };
    const g = gAA.toVar();
    const paneUV = vec2(rbu, rbv), gradX = dFdx(paneUV).toVar(), gradY = dFdy(paneUV).toVar();
    const eU = vec3(0).toVar(), eG = vec3(0).toVar();
    If(glassHere.greaterThan(0), () => {
    const rm = rayBoxRoom(rbu, rbv, rxv, ryv, rzv, rbd);
    const E = {
      ...E0,
      hitX: rm.hitX, hitY: rm.hitY, hitZ: rm.hitZ, midX: rm.midX, midY: rm.midY,
      inMid: rm.inMid, onCeil: rm.onCeil, onSide: rm.onSide, onBack: rm.onBack, roomAO: rm.roomAO,
      zAtten: float(1.04).sub(rm.hitZ.mul(0.36)), floorBounce: rm.onFloor.mul(mix(0.22, 0.44, float(1).sub(rm.hitZ))),
    };
    const drawn = () => {
      If(g.lessThan(1), () => { eU.assign(upperRoomEmissive(E)); });
      If(g.greaterThan(0), () => { eG.assign(storefrontEmissive(E)); });
    };
    if (!getRoomAtlas()) drawn();
    else {
      // the furnished rooms of rooms.ts; New York keeps its approved night windows
      If(styleWall.x.greaterThan(0.5).or(facadeNight.lessThan(0.5)), () => {
        const flat = floor(E0.h2.mul(5.99)), work = select(E0.h2.greaterThan(0.8), float(7), float(6));
        const kindAt = select(g.greaterThan(0.5), floor(E0.hs.mul(15.99)), select(E0.office.greaterThan(0.5), work, flat).add(HOME0));
        const turn = step(0.5, fract(E0.h1.mul(7.0).add(E0.h2.mul(3.0)))), across = mix(E.hitX, float(1).sub(E.hitX), turn);   // half of the rooms mirrored
        const room = roomAt(kindAt, across, E.hitY, E.hitZ, gradX, gradY).toVar();
        const lamp = mix(E0.litFrac, mix(float(0.1), float(1), E0.litOn), E0.dfade);
        eU.assign(room.mul(E0.win).mul(mix(float(0.42), lamp.mul(WINDOW_EM).mul(0.6), facadeNight)).mul(float(1).sub(E0.rail.mul(0.9))));
        eG.assign(room.mul(E0.shopGlass).mul(E0.frame).mul(mix(float(0.42), SHOP_EM.mul(0.68), facadeNight))
          .add(texture(E0.atlas, E0.signUV).grad(E0.signDx, E0.signDy).rgb.mul(E0.sign).mul(mix(float(0.35), float(1), facadeNight))));
      }).Else(drawn);
    }
    });
    return mix(eU, eG, g);
  })();

  // ---- 3D World-Space Exterior Architectural Glass Reflections (Time-of-Day Aware: Day Sky + Golden Hour + Night Neon) --------------
  const paneWarp = sin(fx.mul(3.14159)).mul(sin(wl.mul(3.14159))).mul(h2.sub(0.5)).mul(0.06);
  const Nglass = Nw.add(Tw.mul(paneWarp.mul(0.12))).normalize();
  const R = reflect(V, Nglass);
  const fres = clamp(float(0.06).add(pow(float(1).sub(clamp(dot(V.negate(), Nglass), 0, 1)), 4.0).mul(0.68)), 0, 1);
  const nightW = facadeNight;
  const dayW = float(1).sub(nightW);
  const horizonBand = smoothstep(-0.22, 0.04, R.y).mul(float(1).sub(smoothstep(0.02, 0.38, R.y)));
  const neonBand = sin(R.x.mul(5.5).add(R.z.mul(6.5))).mul(0.5).add(0.5);
  const nightHorizon = mix(v3(0.42, 0.24, 0.12), v3(0.18, 0.34, 0.55), neonBand);
  const nightSkyEnv = mix(v3(0.04, 0.05, 0.08), v3(0.015, 0.025, 0.055), clamp(R.y.mul(2.0).add(0.2), 0, 1))
    .add(nightHorizon.mul(horizonBand).mul(0.55));
  // Crisp daytime sky & sunlit cloud band reflection on glass towers and shopfronts
  const daySkyEnv = mix(v3(0.55, 0.68, 0.84), v3(0.18, 0.38, 0.72), clamp(R.y.mul(1.8).add(0.15), 0, 1))
    .add(v3(0.75, 0.72, 0.66).mul(horizonBand).mul(0.42));
  const envReflCol = mix(daySkyEnv, nightSkyEnv, nightW);
  const glassMask = mix(win, shopGlass.mul(float(1).sub(shut)), gAA);
  const refl = envReflCol.mul(fres).mul(mix(0.38, 1.18, k3)).mul(glassMask).mul(mix(0.55, 1.0, nightW).add(dayW.mul(0.28)));

  // ---- Compose + Physical Normal Map Relief ------------------------------------------------------------------------------------------
  const glassKind = mix(v3(0.012, 0.016, 0.024), tint.mul(0.85), k3);
  const stoneMix = clamp(trim, 0, 1);
  const upperWall = mix(wallCol, stoneCol, stoneMix);
  const upperAlb = mix(mix(mix(upperWall, wallLit.mul(revealShade), reveal), glassKind, win), styleFrame.xyz, win.mul(rail));
  // the city's balconies (iron rail and balusters across the lower window; Paris: continuous bands) and shutters
  const hasBal = step(pickF(seed, SHARE.balcony), styleDeco.x).mul(notMon).mul(float(1).sub(k3)).mul(step(0.0, fidx));
  const bandFloors = step(abs(fidx.sub(1.0)), 0.5).add(step(abs(fidx.sub(4.0)), 0.5));
  const balRow = mix(float(1), bandFloors, styleDeco.w);
  const balXs = max(pulse(fx, x0.sub(0.07), x1.add(0.07), wx), styleDeco.w.mul(bandFloors));
  const balY = pulse(fy, y0.sub(0.005), y0.add(hf.mul(0.3)), wy);
  const bars = float(1).sub(smoothstep(0.22, 0.38, abs(fract(u.div(0.11)).sub(0.5)))).mul(0.8);
  const railTop = pulse(fy, y0.add(hf.mul(0.26)), y0.add(hf.mul(0.31)), wy);
  const balcony = hasBal.mul(balRow).mul(balXs).mul(balY).mul(max(railTop, bars)).mul(dfade).mul(painted);
  const shOpen = hasSh.mul(float(1).sub(closedSh)).mul(max(pulse(fx, x0.sub(wf.mul(0.48)), x0.sub(0.01), wx), pulse(fx, x1.add(0.01), x1.add(wf.mul(0.48)), wx))).mul(inY);
  const shutter = clamp(shOpen.mul(painted).add(closedSh.mul(inX).mul(inY)), 0, 1).mul(dfade);
  const slats = float(0.8).add(smoothstep(0.25, 0.45, abs(fract(fy.mul(fh).div(0.06)).sub(0.5))).mul(0.2));
  const upperDeco = mix(mix(upperAlb, shutterCol.mul(slats), shutter), v3(0.018, 0.018, 0.02), balcony);
  const albedo = mix(upperDeco, gAlb, gAA);
  const aoG = mix(0.62, 1.0, smoothstep(0.0, 5.0, v));
  const winMask = mix(win, clamp(shopGlass.add(sign), 0, 1), gAA);
  const night = facadeNight;
  const glow = upperWall.mul(float(1).sub(smoothstep(0.0, 28.0, v)).mul(0.14).add(0.055)).mul(float(1).sub(winMask)).mul(float(1).sub(k3.mul(0.5)));
  const isLandmark = step(4.5, kind);
  const topFrac = clamp(v.div(max(bld.y.mul(fh), 40.0)), 0, 1);
  const crownBand = smoothstep(0.68, 0.96, topFrac).mul(isLandmark.add(step(120.0, v).mul(0.35)));
  const crownCol = mix(v3(1.0, 0.76, 0.44), v3(0.55, 0.78, 1.0), step(0.55, fract(seed.mul(19.3))));
  const crownGlow = crownCol.mul(crownBand).mul(float(1).sub(win.mul(0.5))).mul(0.38);
  // 1:1 Midtown FAA rooftop red aviation obstruction beacons on towers > 95 m
  const faaPulse = smoothstep(0.35, 0.95, sin(time.mul(2.4).add(seed.mul(19.0))).mul(0.5).add(0.5));
  const faaPos = step(95.0, v).mul(smoothstep(0.955, 0.992, topFrac)).mul(step(0.88, fract(u.mul(0.11).add(seed))));
  const faaBeacon = v3(2.8, 0.08, 0.04).mul(faaPos).mul(faaPulse);
  const flood = v3(1.0, 0.74, 0.46).mul(isMon).mul(mix(float(0.16), float(0.05), smoothstep(0.0, 90.0, v))).mul(tint.add(0.15));
  const extEmissive = emissiveSplit.mul(mix(0.1, 1, night)).mul(float(1).sub(balcony.mul(0.75))).add(flood.mul(night))
    .add(glow.mul(night)).add(crownGlow.mul(night)).add(faaBeacon.mul(night)).add(refl.mul(mix(0.8, 1.1, night)));
  const extColor = albedo.mul(ao.mul(aoG)).mul(mix(0.84, 1.0, smoothstep(0.0, 1.35, v)));
  const wallRoughBase = kitWallRough ? mix(mix(0.88, 0.68, float(1).sub(isBrick)), kitWallRough, mfade.mul(0.85)) : mix(0.88, 0.68, float(1).sub(isBrick));
  const extRough = mix(wallRoughBase, mix(0.09, 0.035, k3), winMask);
  const extMetal = mix(float(0.0), mix(0.22, 0.45, k3), winMask);

  // Close-range masonry/plaster micro-grain detail normal (<28 m, zero extra polygons)
  const detailFade = float(1).sub(smoothstep(10.0, 28.0, dist)).mul(float(1).sub(winMask));
  const microGrain = hash12(floor(U.mul(22.0))).mul(0.55).add(hash12(floor(U.mul(48.0))).mul(0.45));
  const hUpper = stoneMix.mul(0.38).sub(joint.mul(0.26)).sub(win.mul(0.48)).add(rail.add(munt).mul(0.24)).add(paneWarp.mul(win)).add(microGrain.mul(detailFade).mul(0.16));
  const hGround = cornice.mul(0.42).sub(shopGlass.mul(0.46)).add(shut.mul(ribs).mul(0.28)).add(sign.mul(0.18)).add(microGrain.mul(detailFade).mul(0.14));
  const heightField = mix(hUpper, hGround, gAA);
  const procNormal: any = bumpMap(heightField, dfade.mul(0.56));
  const scanNormal: any = kitWallNor ? normalMap(kitWallNor, vec2(mfade.mul(0.75), mfade.mul(0.75))) : null;
  const wallBlend = float(1).sub(winMask).mul(mfade).mul(float(1).sub(k3.mul(0.8))).mul(float(1).sub(plasterW.mul(0.72)));
  const normal = scanNormal ? normalize(mix(procNormal, scanNormal, wallBlend) as any) : procNormal;

  return { color: extColor, emissive: extEmissive, rough: extRough, metal: extMetal, normal };
}

/** Fast LOD1 shader for distant `far.glb` skyscraper tiles (>380 m away where 3D room parallax has faded out). */
function farFacadeGraph() {
  const U = uv();
  const u = U.x, v = U.y;
  const col = attribute('color', 'vec4');
  const bld = attribute('_bld', 'vec4');
  const tint = cityTint(col.rgb), ao = col.a;
  const seed = bld.x, kind = bld.z;
  const fw = max(fwidth(U), vec2(1e-4, 1e-4)).toVar();

  const k3 = step(2.5, kind).mul(step(kind, 3.5));
  const fh0 = select(kind.lessThan(0.5), float(3.4),
    select(kind.lessThan(1.5), float(3.6),
      select(kind.lessThan(2.5), float(4.0),
        select(kind.lessThan(3.5), float(4.1),
          select(kind.lessThan(4.5), float(4.2), float(4.0))))));
  const bw0 = select(kind.lessThan(0.5), float(1.75),
    select(kind.lessThan(1.5), float(2.2),
      select(kind.lessThan(2.5), float(2.8),
        select(kind.lessThan(3.5), float(1.9),
          select(kind.lessThan(4.5), float(3.4), float(2.6))))));
  const wf0 = select(kind.lessThan(0.5), float(0.46),
    select(kind.lessThan(1.5), float(0.54),
      select(kind.lessThan(2.5), float(0.68),
        select(kind.lessThan(3.5), float(0.88),
          select(kind.lessThan(4.5), float(0.70), float(0.55))))));
  const hf0 = select(kind.lessThan(0.5), float(0.56),
    select(kind.lessThan(1.5), float(0.58),
      select(kind.lessThan(2.5), float(0.66),
        select(kind.lessThan(3.5), float(0.82),
          select(kind.lessThan(4.5), float(0.68), float(0.62))))));

  const gf = select(kind.lessThan(0.5), float(3.8), select(kind.lessThan(1.5), float(4.2), float(4.8)));
  const isMon = step(5.5, kind);   // kind 6: churches, towers, monuments: stone, no window grid, no shopfronts
  const fh = fh0.mul(styleDims.w), bw = bw0.mul(styleDims.x);
  const wf = min(wf0.mul(styleDims.y), float(0.92)), hf = min(hf0.mul(styleDims.z), float(0.8));
  // walls without shops (facadeLayout.assignShops marks them with + 0.5 floors): flats down to the street
  const homes = step(0.25, fract(bld.y.add(0.001))).mul(step(kind, 5.5));
  const xF = u.div(bw), yF = select(v.lessThan(gf).and(homes.greaterThan(0.5)), max(v, 0).sub(gf).div(gf), v.sub(gf).div(fh));   // (v < 0: the base below a sloping street)
  const bid = floor(xF), fidx = floor(yF);
  const fx = fract(xF), fy = fract(yF);
  const wx = fw.x.div(bw), wy = fw.y.div(fh);

  const x0 = float(1).sub(wf).mul(0.5), x1 = float(1).sub(x0);
  const y0 = float(0.18), y1 = y0.add(hf);
  const win = pulse(fx, x0, x1, wx).mul(pulse(fy, y0, y1, wy)).mul(max(step(gf, v), homes)).mul(float(1).sub(isMon));

  const sd2 = floor(seed.mul(997.0));
  const cell = vec2(bid.add(sd2), fidx.add(sd2.mul(0.73)));
  const h1 = hash12(cell);
  const h2 = hash12(cell.add(vec2(17.3, 41.9)));
  const h3 = hash12(cell.add(vec2(73.1, 19.7)));
  const office = step(1.5, kind).mul(step(kind, 3.5));
  const litFrac = hash11(seed.mul(3.1)).mul(0.22).add(0.28).sub(office.mul(0.06));
  const fullFloor = step(hash12(vec2(fidx.add(sd2), sd2.mul(0.31))), 0.12).mul(office);
  const litOn = max(step(h1, litFrac), fullFloor.mul(step(h3, 0.92)));

  const warm = mix(v3(1.0, 0.68, 0.38), v3(1.0, 0.86, 0.66), clamp(h2.mul(1.8), 0, 1));
  const cool = select(h2.greaterThan(0.92), v3(0.45, 0.68, 1.0), v3(0.82, 0.91, 1.0));
  const lightCol = mix(warm, cool, step(float(0.72).sub(office.mul(0.28)), h2));
  const emWin = lightCol.mul(win).mul(mix(0.06, 0.42, litOn)).mul(WINDOW_EM);

  const V = positionWorld.sub(cameraPosition).normalize();
  const Nw = normalWorld.normalize();
  const R = reflect(V, Nw);
  const fres = clamp(float(0.06).add(pow(float(1).sub(clamp(dot(V.negate(), Nw), 0, 1)), 4.0).mul(0.65)), 0, 1);
  const skyEnv = mix(v3(0.04, 0.05, 0.08), v3(0.015, 0.025, 0.055), clamp(R.y.mul(2.0).add(0.2), 0, 1));
  const dayEnv = mix(v3(0.55, 0.68, 0.84), v3(0.18, 0.38, 0.72), clamp(R.y.mul(1.8).add(0.15), 0, 1));
  const refl = mix(dayEnv, skyEnv, facadeNight).mul(fres).mul(mix(0.35, 1.15, k3)).mul(win);

  const glassKind = mix(v3(0.012, 0.016, 0.024), tint.mul(0.85), k3);
  const albedo = mix(tint, glassKind, win);
  const night = facadeNight;
  const glow = tint.mul(float(1).sub(smoothstep(0.0, 28.0, v)).mul(0.14).add(0.055)).mul(float(1).sub(win)).mul(float(1).sub(k3.mul(0.5)));
  const isLandmark = step(4.5, kind);
  const topFrac = clamp(v.div(max(bld.y.mul(fh), 40.0)), 0, 1);
  const crownBand = smoothstep(0.68, 0.96, topFrac).mul(isLandmark.add(step(120.0, v).mul(0.35)));
  const crownCol = mix(v3(1.0, 0.76, 0.44), v3(0.55, 0.78, 1.0), step(0.55, fract(seed.mul(19.3))));
  const crownGlow = crownCol.mul(crownBand).mul(float(1).sub(win.mul(0.5))).mul(0.38);
  const faaPulse = smoothstep(0.35, 0.95, sin(time.mul(2.4).add(seed.mul(19.0))).mul(0.5).add(0.5));
  const faaPos = step(95.0, v).mul(smoothstep(0.955, 0.992, topFrac)).mul(step(0.88, fract(u.mul(0.11).add(seed))));
  const faaBeacon = v3(2.8, 0.08, 0.04).mul(faaPos).mul(faaPulse);

  const flood = v3(1.0, 0.74, 0.46).mul(isMon).mul(mix(float(0.16), float(0.05), smoothstep(0.0, 90.0, v))).mul(tint.add(0.15));
  const emissive = emWin.mul(mix(0.1, 1, night)).add(glow.mul(night)).add(crownGlow.mul(night)).add(faaBeacon.mul(night)).add(refl.mul(mix(0.8, 1.1, night))).add(flood.mul(night));
  const color = albedo.mul(ao);
  const rough = mix(float(0.78), mix(0.09, 0.035, k3), win);
  const metal = mix(float(0.0), mix(0.22, 0.45, k3), win);
  return { color, emissive, rough, metal };
}

/** Mobile/potato phone optimization: swaps per-pixel 3D ray-box facade for the 5x faster LOD1 facade shader. */
let mobileFacadeLite = false;
export function setMobileFacadeMode(lite: boolean) { mobileFacadeLite = lite; }

/** Standard opaque `FrontSide` facade material for near tiles (full GPU backface culling + Early-Z occlusion). */
export function createFacadeMaterial(): THREE.Material {
  if (mobileFacadeLite) return createFarFacadeMaterial();
  const g = facadeGraph();
  const m = new THREE.MeshStandardNodeMaterial();
  m.name = 'nyc-facade';
  m.colorNode = g.color;
  m.emissiveNode = g.emissive;
  m.roughnessNode = g.rough;
  m.metalnessNode = g.metal;
  m.normalNode = g.normal;
  return m;
}

/** Lightweight opaque `FrontSide` facade material for distant `far.glb` tiles (>380 m). */
export function createFarFacadeMaterial(): THREE.Material {
  const g = farFacadeGraph();
  const m = new THREE.MeshStandardNodeMaterial();
  m.name = 'nyc-facade-far';
  m.colorNode = g.color;
  m.emissiveNode = g.emissive;
  m.roughnessNode = g.rough;
  m.metalnessNode = g.metal;
  return m;
}

/** distance-aware line: 1 on the lines x = k * period (width w metres), antialiased, faded out once a pixel spans the period */
const lines = (x: any, period: number, w: number, fwx: any) => {
  const d = abs(fract(x.div(period).add(0.5)).sub(0.5)).mul(period);
  return float(1).sub(smoothstep(w * 0.5, fwx.add(w * 0.5), d)).mul(float(1).sub(smoothstep(period * 0.25, period * 0.6, fwx)));
};

/**
 * Roofs. The pipeline (tools/nyc/s3d.py) puts the roof's MATERIAL on its UV: u + code * 16384 (U_OFF), u along the eave and
 * v up the slope in metres. 0 flat (tar and gravel on top, seamed sides), 1 clay tiles, 2 slate, 3 standing-seam metal
 * (zinc), 4 glass, 5 copper, 6 floodlit metal (lattice towers, wheels: tools/nyc/landmarks3d.py; glows at night).
 * Colour = COLOR_0 (roof:colour or the material's own), alpha = AO.
 */
function roofGraph() {
  const U0 = uv();
  const col = attribute('color', 'vec4');
  const code = floor(U0.x.add(8192.0).div(16384.0));   // s3d.U_OFF = 16384, u centred on each roof
  const U = vec2(U0.x.sub(code.mul(16384.0)), U0.y);
  const fw = fwidth(U).toVar();
  const up = step(0.7, normalWorld.y);
  // 0: flat roof (the old look)
  const g1 = hash12(floor(U.mul(3.5))).sub(0.5).mul(0.12);
  const g2 = hash12(floor(U.mul(19.0))).sub(0.5).mul(0.08);
  const tar = col.rgb.mul(float(1).add(g1).add(g2));
  const seam = float(1).sub(cov(abs(fract(U.y.mul(0.9)).sub(0.5)).sub(0.03), fw.y.mul(0.9))).mul(0.18);
  const granite = float(1).add(hash12(floor(U.mul(90.0))).sub(0.5).mul(0.22).mul(float(1).sub(smoothstep(0.004, 0.02, max(fw.x, fw.y)))));   // speckle, no joints: monoliths, plinths
  const flatCol = mix(col.rgb.mul(mix(float(1).sub(seam), granite, styleWall.x)), tar, up);
  const kit = getActiveKitMaterials();
  // 1: clay tiles: courses every 0.34 m up the slope, rounded tiles every 0.21 m along it, half-offset per course
  const tv = U.y.div(0.34);
  const tu = U.x.div(0.21).add(floor(tv).mul(0.5));
  const near = float(1).sub(smoothstep(0.05, 0.16, max(fw.x, fw.y)));
  const barrel = sin(fract(tu).mul(3.14159));
  const lap = smoothstep(0.0, 0.16, fract(tv));
  const tileVar = hash12(floor(vec2(tu, tv))).sub(0.5).mul(0.3).add(1.0);
  let tiles: any = col.rgb.mul(mix(float(0.86), mix(float(0.5), float(1.1), barrel).mul(mix(float(0.55), float(1.0), lap)).mul(tileVar), near));
  let tileRough: any = float(0.72);
  if (kit.roof_tiles) {
    const rt = kit.roof_tiles;
    const uvRt = vec2(U.x.div(rt.tileM[0] * 1.4), U.y.div(rt.tileM[1] * 1.4));
    const rtDiff = texture(rt.diff, uvRt).rgb;
    const rtArm = texture(rt.arm, uvRt);
    tiles = mix(tiles, mix(rtDiff, col.rgb.mul(rtDiff.mul(2.1)), 0.35).mul(mix(0.68, 1.0, rtArm.r)), near.mul(0.9));
    tileRough = mix(float(0.72), rtArm.g, near.mul(0.85));
  }
  // 2: slate: 0.22 m courses, 0.3 m slates, staggered, dark joints
  const sv = U.y.div(0.22);
  const su = U.x.div(0.3).add(floor(sv).mul(0.5));
  const sj = max(lines(U.y, 0.22, 0.012, fw.y), lines(su.mul(0.3), 0.3, 0.008, fw.x));
  const slateVar = hash12(floor(vec2(su, sv))).sub(0.5).mul(0.22).add(1.0);
  const slate = col.rgb.mul(slateVar).mul(float(1).sub(sj.mul(0.55)));
  // 3 / 5: standing-seam metal: raised seams every 0.5 m running up the slope, a faint sheet-to-sheet variation
  const ms = lines(U.x, 0.5, 0.03, fw.x);
  const sheet = hash12(vec2(floor(U.x.div(0.5)), code)).sub(0.5).mul(0.08).add(1.0);
  let metalCol: any = col.rgb.mul(sheet).mul(float(1).add(ms.mul(0.35)));
  if (kit.painted_metal && kit.rusty_metal) {
    const pm = kit.painted_metal, rm = kit.rusty_metal;
    const pmCol = texture(pm.diff, vec2(U.x.div(pm.tileM[0] * 1.5), U.y.div(pm.tileM[1] * 1.5))).rgb;
    const rmCol = texture(rm.diff, vec2(U.x.div(rm.tileM[0] * 1.5), U.y.div(rm.tileM[1] * 1.5))).rgb;
    const scanMet = select(code.lessThan(4.5), pmCol, rmCol);
    metalCol = mix(metalCol, mix(scanMet, col.rgb.mul(scanMet.mul(2.0)), 0.45).mul(float(1).add(ms.mul(0.25))), near.mul(0.75));
  }
  // 4: glass roof: dark panes between mullions every 1.2 m by 2 m
  const mull = max(lines(U.x, 1.2, 0.06, fw.x), lines(U.y, 2.0, 0.06, fw.y));
  const glass = mix(col.rgb, v3(0.32, 0.33, 0.35), mull);
  const lit = step(5.5, code);
  const color = select(code.lessThan(0.5), flatCol,
    select(code.lessThan(1.5), tiles,
      select(code.lessThan(2.5), slate,
        select(code.lessThan(3.5), metalCol,
          select(code.lessThan(4.5), glass, select(code.lessThan(5.5), metalCol, col.rgb.mul(0.7)))))));
  // floodlit iron / steel: lit from below, brighter towards the light (lower on the structure)
  const emissive = col.rgb.mul(lit).mul(mix(float(2.4), float(1.1), smoothstep(0.0, 250.0, positionWorld.y))).mul(facadeNight);
  const rough = select(code.lessThan(0.5), float(0.9),
    select(code.lessThan(1.5), tileRough,
      select(code.lessThan(2.5), float(0.55),
        select(code.lessThan(3.5), float(0.38),
          select(code.lessThan(4.5), float(0.08), float(0.45))))));
  const metal = select(code.lessThan(2.5), float(0.06),
    select(code.lessThan(3.5), float(0.6),
      select(code.lessThan(4.5), float(0.25), float(0.45))));
  return { color: color.mul(col.a), rough, metal, emissive };
}

export function createRoofMaterial(): THREE.Material {
  const g = roofGraph();
  const m = new THREE.MeshStandardNodeMaterial();
  m.name = 'nyc-roof';
  m.colorNode = g.color;
  m.roughnessNode = g.rough;
  m.metalnessNode = g.metal;
  m.emissiveNode = g.emissive;
  return m;
}
