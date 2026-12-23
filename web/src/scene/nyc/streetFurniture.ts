// Street furniture by city: lamps, traffic lights, hydrants, metro entrances and litter bins. Own simple models in each city's manner;
// no real operator's logo or lettering. The luminaire is always at x 2.25, y ~9.2 (light pools, cones and real lights in props.ts sit there)
// and a signal's lenses carry glow 1 / 2 / 3 = red / amber / green (signalMaterial).
// Sourced: Toronto's yellow heads (City of Toronto spec TTS 808.210), the UK's black board with a white border (TSRGD). Black is the usual
// housing elsewhere; heads of cities without a source here are approximate.
import * as THREE from 'three/webgpu';
import { DARK, GREEN_MET, GREY, Kit, type RGB } from './propKit';

const BLACK: RGB = [0.012, 0.012, 0.014], IRON: RGB = [0.018, 0.026, 0.024], STEEL: RGB = [0.30, 0.31, 0.32], PALE: RGB = [0.46, 0.47, 0.47];
const CONCRETE: RGB = [0.36, 0.35, 0.32], WHITE: RGB = [0.72, 0.72, 0.70], FED_YELLOW: RGB = [0.62, 0.36, 0.02], RED: RGB = [0.42, 0.022, 0.016];

interface SignalStyle {
  /** arm: heads on a mast arm over the road; post: a head on the kerb post; both: post and arm; across: horizontal heads on an arm */
  form: 'arm' | 'post' | 'both' | 'across';
  pole: RGB; head: RGB; board?: RGB; border?: RGB; blade?: RGB;
  /** horizontal heads: which side red is on, for the driver */
  redRight?: boolean;
}
export interface Furniture {
  lamp: { kind: 'cobra' | 'lantern' | 'curved' | 'flat'; col: RGB; blade?: RGB };
  signal: SignalStyle;
  /** null: hydrants are under covers in the pavement, none stand on the street */
  hydrant: { body: RGB; cap: RGB; pillar?: boolean } | null;
  metro: { rail: RGB; sign: RGB; globe?: boolean; diamond?: boolean };
  bin: RGB;
}

const NYC: Furniture = {
  lamp: { kind: 'cobra', col: GREY, blade: [0.05, 0.22, 0.55] },
  signal: { form: 'arm', pole: [0.24, 0.18, 0.04], head: [0.18, 0.13, 0.02], board: [0.03, 0.03, 0.03], blade: [0.03, 0.24, 0.11] },
  hydrant: { body: [0.04, 0.04, 0.045], cap: [0.68, 0.7, 0.74] }, metro: { rail: GREEN_MET, sign: [0.25, 1.0, 0.4], globe: true }, bin: GREEN_MET,
};
const post = (pole: RGB, extra: Partial<SignalStyle> = {}): SignalStyle => ({ form: 'post', pole, head: BLACK, ...extra });
const CITY: Record<string, Furniture> = {
  nyc: NYC,
  paris: { lamp: { kind: 'lantern', col: IRON }, signal: post([0.10, 0.11, 0.11]), hydrant: null, metro: { rail: [0.02, 0.07, 0.045], sign: [0.8, 0.06, 0.04] }, bin: [0.10, 0.13, 0.11] },
  london: { lamp: { kind: 'lantern', col: BLACK }, signal: post(STEEL, { board: BLACK, border: WHITE }), hydrant: null, metro: { rail: BLACK, sign: [0.03, 0.09, 0.62] }, bin: BLACK },
  amsterdam: { lamp: { kind: 'lantern', col: [0.015, 0.045, 0.03] }, signal: { form: 'both', pole: STEEL, head: BLACK, board: BLACK, border: WHITE }, hydrant: null, metro: { rail: STEEL, sign: [0.03, 0.2, 0.62] }, bin: [0.05, 0.06, 0.06] },
  berlin: { lamp: { kind: 'curved', col: [0.14, 0.16, 0.15] }, signal: { form: 'both', pole: STEEL, head: BLACK }, hydrant: null, metro: { rail: STEEL, sign: [0.02, 0.14, 0.62] }, bin: [0.75, 0.30, 0.02] },
  barcelona: { lamp: { kind: 'lantern', col: [0.05, 0.055, 0.05] }, signal: { form: 'both', pole: [0.12, 0.13, 0.13], head: BLACK }, hydrant: null, metro: { rail: STEEL, sign: [0.75, 0.03, 0.04], diamond: true }, bin: [0.09, 0.11, 0.10] },
  madrid: { lamp: { kind: 'lantern', col: BLACK }, signal: { form: 'both', pole: [0.10, 0.11, 0.11], head: BLACK }, hydrant: null, metro: { rail: BLACK, sign: [0.72, 0.05, 0.06], diamond: true }, bin: [0.02, 0.09, 0.05] },
  lisbon: { lamp: { kind: 'lantern', col: [0.02, 0.05, 0.035] }, signal: { form: 'both', pole: STEEL, head: BLACK }, hydrant: { body: RED, cap: RED, pillar: true }, metro: { rail: STEEL, sign: [0.75, 0.04, 0.04] }, bin: [0.02, 0.09, 0.05] },
  tokyo: { lamp: { kind: 'flat', col: PALE }, signal: { form: 'across', pole: PALE, head: PALE, redRight: true }, hydrant: null, metro: { rail: STEEL, sign: [0.04, 0.24, 0.72] }, bin: STEEL },
  seoul: { lamp: { kind: 'flat', col: STEEL }, signal: { form: 'across', pole: STEEL, head: BLACK }, hydrant: { body: RED, cap: RED }, metro: { rail: STEEL, sign: [0.05, 0.28, 0.16] }, bin: STEEL },
  singapore: { lamp: { kind: 'curved', col: PALE }, signal: { form: 'both', pole: STEEL, head: BLACK, board: BLACK }, hydrant: { body: RED, cap: RED, pillar: true }, metro: { rail: STEEL, sign: [0.75, 0.10, 0.04] }, bin: [0.02, 0.16, 0.08] },
  melbourne: { lamp: { kind: 'curved', col: STEEL }, signal: { form: 'both', pole: STEEL, head: BLACK, board: BLACK, border: WHITE }, hydrant: null, metro: { rail: STEEL, sign: [0.03, 0.2, 0.55] }, bin: [0.02, 0.10, 0.06] },
  toronto: { lamp: { kind: 'cobra', col: CONCRETE }, signal: { form: 'arm', pole: CONCRETE, head: FED_YELLOW, board: FED_YELLOW, blade: [0.03, 0.10, 0.42] }, hydrant: { body: FED_YELLOW, cap: FED_YELLOW }, metro: { rail: STEEL, sign: [0.7, 0.04, 0.03] }, bin: [0.06, 0.07, 0.08] },
  chicago: { lamp: { kind: 'cobra', col: STEEL }, signal: { form: 'arm', pole: STEEL, head: BLACK, blade: [0.03, 0.24, 0.11] }, hydrant: { body: RED, cap: RED }, metro: { rail: [0.05, 0.07, 0.10], sign: [0.03, 0.2, 0.6] }, bin: BLACK },
  losangeles: { lamp: { kind: 'cobra', col: CONCRETE }, signal: { form: 'arm', pole: STEEL, head: BLACK, board: BLACK, blade: [0.03, 0.10, 0.42] }, hydrant: { body: FED_YELLOW, cap: FED_YELLOW }, metro: { rail: STEEL, sign: [0.05, 0.05, 0.06] }, bin: [0.12, 0.12, 0.12] },
  sanfrancisco: { lamp: { kind: 'cobra', col: [0.12, 0.16, 0.14] }, signal: { form: 'both', pole: [0.12, 0.16, 0.14], head: BLACK }, hydrant: { body: WHITE, cap: WHITE }, metro: { rail: STEEL, sign: [0.02, 0.16, 0.5] }, bin: [0.05, 0.10, 0.08] },
  miami: { lamp: { kind: 'cobra', col: CONCRETE }, signal: { form: 'arm', pole: CONCRETE, head: BLACK, board: BLACK, blade: [0.03, 0.24, 0.11] }, hydrant: { body: FED_YELLOW, cap: FED_YELLOW }, metro: { rail: STEEL, sign: [0.04, 0.25, 0.5] }, bin: [0.10, 0.12, 0.12] },
};
CITY.crete = { ...CITY.barcelona, lamp: { kind: 'lantern', col: BLACK } };
export const furnitureFor = (city: string): Furniture => CITY[city] ?? NYC;

const WARM: RGB = [1.0, 0.72, 0.40], NEUTRAL: RGB = [1.0, 0.88, 0.70];
export function lampGeo({ lamp: { kind, col, blade } }: Furniture) {
  const k = new Kit();
  if (kind === 'cobra') {
    k.cyl(0.16, 0.14, 0.95, 0, 0, 0, col, 0, 8); k.cyl(0.10, 0.065, 8.5, 0, 0.95, 0, col, 0, 8);
    k.box(2.35, 0.09, 0.09, 1.15, 9.35, 0, col); k.box(0.95, 0.14, 0.38, 2.25, 9.3, 0, [0.11, 0.11, 0.12]);
    k.box(0.84, 0.11, 0.34, 2.25, 9.18, 0, WARM, 1);   // thick diffuser: no sub-pixel HDR strobing
  } else if (kind === 'lantern') {
    // cast-iron column: stepped plinth, collars, slim shaft, scrolled bracket, a glazed lantern hanging from it
    k.cyl(0.27, 0.25, 0.22, 0, 0, 0, col, 0, 8); k.cyl(0.21, 0.15, 0.85, 0, 0.22, 0, col, 0, 8); k.cyl(0.18, 0.18, 0.08, 0, 1.07, 0, col, 0, 10);
    k.cyl(0.105, 0.09, 1.7, 0, 1.15, 0, col, 0, 10); k.cyl(0.14, 0.14, 0.09, 0, 2.85, 0, col, 0, 10);
    k.cyl(0.08, 0.05, 6.5, 0, 2.94, 0, col, 0, 8); k.sphere(0.11, 0, 9.5, 0, col);
    const arc: [number, number][] = [[0, 8.7], [0.35, 9.35], [0.95, 9.82], [1.65, 9.92], [2.25, 9.72]];
    for (let i = 1; i < arc.length; i++) k.limb(0.036, 0.034, arc[i - 1][0], arc[i - 1][1], 0, arc[i][0], arc[i][1], 0, col, 0, 6);
    const curl: [number, number][] = [[0, 9.3], [0.5, 9.25], [0.85, 9.42], [0.78, 9.66], [0.55, 9.6]];
    for (let i = 1; i < curl.length; i++) k.limb(0.02, 0.018, curl[i - 1][0], curl[i - 1][1], 0, curl[i][0], curl[i][1], 0, col, 0, 5);
    k.cyl(0.03, 0.03, 0.2, 2.25, 9.52, 0, col, 0, 6); k.cyl(0.30, 0.06, 0.2, 2.25, 9.34, 0, col, 0, 8);
    k.cyl(0.13, 0.25, 0.46, 2.25, 8.88, 0, WARM, 1, 8); k.cyl(0.05, 0.15, 0.09, 2.25, 8.8, 0, col, 0, 8);
  } else if (kind === 'curved') {
    k.cyl(0.13, 0.12, 0.6, 0, 0, 0, col, 0, 10); k.cyl(0.095, 0.06, 7.6, 0, 0.6, 0, col, 0, 10);
    const arc: [number, number][] = [[0, 8.2], [0.22, 8.85], [0.75, 9.25], [1.5, 9.36], [1.95, 9.33]];
    for (let i = 1; i < arc.length; i++) k.limb(0.05, 0.045, arc[i - 1][0], arc[i - 1][1], 0, arc[i][0], arc[i][1], 0, col, 0, 7);
    k.box(0.8, 0.09, 0.3, 2.25, 9.31, 0, col); k.box(0.66, 0.07, 0.24, 2.25, 9.24, 0, NEUTRAL, 1);
  } else {
    k.cyl(0.12, 0.11, 0.5, 0, 0, 0, col, 0, 10); k.cyl(0.085, 0.06, 8.9, 0, 0.5, 0, col, 0, 10);
    k.limb(0.042, 0.036, 0, 9.05, 0, 1.9, 9.34, 0, col, 0, 7);
    k.box(0.95, 0.06, 0.32, 2.25, 9.32, 0, col); k.box(0.72, 0.06, 0.25, 2.25, 9.26, 0, NEUTRAL, 1);
  }
  if (blade) k.box(0.12, 0.22, 0.85, 0, 4.2, 0.38, blade, 0.15);   // street-name blade on the pole
  return k.build();
}

const LENS: [RGB, number][] = [[[1, 0.1, 0.06], 1], [[1, 0.72, 0.06], 2], [[0.1, 1, 0.45], 3]];
/** One three-lens head centred on (x, y), facing z * f, with round lenses under hoods. */
function head(k: Kit, x: number, y: number, f: number, s: SignalStyle, across = false) {
  const w = across ? 1.2 : 0.38, h = across ? 0.42 : 1.14;
  k.box(w, h, 0.26, x, y, 0, s.head);
  if (s.board) k.box(w + 0.24, h + 0.24, 0.03, x, y, -f * 0.04, s.board);
  if (s.border) for (const [bw, bh, bx, by] of [[w + 0.32, 0.045, 0, h / 2 + 0.14], [w + 0.32, 0.045, 0, -h / 2 - 0.14], [0.045, h + 0.32, w / 2 + 0.14, 0], [0.045, h + 0.32, -w / 2 - 0.14, 0]]) k.box(bw, bh, 0.036, x + bx, y + by, -f * 0.038, s.border);
  LENS.forEach(([col, g], i) => {
    const o = (1 - i) * 0.355, lx = across ? x + o * (s.redRight ? f : -f) : x, ly = across ? y : y + o;
    k.add(new THREE.CylinderGeometry(0.135, 0.135, 0.05, 14).rotateX(Math.PI / 2).translate(lx, ly, f * 0.14), col, g);
    const hood = new THREE.CylinderGeometry(0.155, 0.155, 0.2, 10, 1, true, Math.PI / 2 - 0.35, Math.PI + 0.7).rotateX(Math.PI / 2);   // open below
    k.add(hood.translate(lx, ly, f * 0.23), s.head, 0);
  });
}
export function signalGeo(side: 1 | -1, { signal: s }: Furniture) {
  const k = new Kit(), f = -side, arm = s.form !== 'post';
  k.cyl(0.14, 0.14, 0.75, 0, 0, 0, s.pole, 0, 10);
  k.cyl(arm ? 0.095 : 0.06, arm ? 0.075 : 0.055, arm ? 5.55 : 2.75, 0, 0.75, 0, s.pole, 0, 10);
  if (s.form === 'arm') {
    k.box(7.0, 0.1, 0.1, 3.5, 6.1, 0, s.pole);
    if (s.blade) k.box(1.4, 0.32, 0.06, 2.1, 6.1, f * 0.08, s.blade, 0.18);
    for (const x of [6.2, 3.6]) head(k, x, 5.45, f, s);
  } else if (s.form === 'across') {
    k.limb(0.055, 0.045, 0, 5.7, 0, 5.6, 6.05, 0, s.pole, 0, 7); head(k, 4.7, 5.55, f, s, true);
  } else {
    head(k, 0, 2.95, f, s);
    if (s.form === 'both') { k.limb(0.06, 0.05, 0, 6.0, 0, 4.3, 6.2, 0, s.pole, 0, 7); head(k, 4.0, 5.5, f, s); }
  }
  return k.build();
}

export function hydrantGeo({ hydrant }: Furniture) {
  const k = new Kit(), { body, cap, pillar } = hydrant ?? NYC.hydrant!;
  if (pillar) {
    k.cyl(0.13, 0.12, 0.82, 0, 0, 0, body, 0, 10); k.cyl(0.15, 0.13, 0.1, 0, 0.82, 0, cap, 0, 10); k.sphere(0.12, 0, 0.92, 0, cap);
    for (const z of [-0.14, 0.14]) k.box(0.13, 0.13, 0.1, 0, 0.55, z, cap);
    return k.build();
  }
  k.cyl(0.14, 0.12, 0.55, 0, 0, 0, body, 0, 8); k.cyl(0.16, 0.16, 0.08, 0, 0.55, 0, cap, 0, 8); k.sphere(0.12, 0, 0.7, 0, cap);
  k.box(0.32, 0.1, 0.1, 0, 0.38, 0, cap); k.box(0.1, 0.1, 0.12, 0.17, 0.28, 0, cap);
  return k.build();
}

export function subwayGeo({ metro: { rail, sign, globe, diamond } }: Furniture) {
  const k = new Kit();
  k.box(3.4, 0.03, 1.8, 0, 0.02, 0, [0.005, 0.005, 0.006]);
  for (const z of [-0.95, 0.95]) {
    k.box(3.4, 0.07, 0.07, 0, 1.05, z, rail); k.box(3.4, 0.07, 0.07, 0, 0.55, z, rail);
    for (const x of [-1.6, -0.8, 0, 0.8, 1.6]) k.cyl(0.035, 0.035, 1.05, x, 0, z, rail, 0, 6);
  }
  if (globe) for (const x of [-1.75, 1.75]) { k.cyl(0.07, 0.07, 2.5, x, 0, 0.95, rail, 0, 6); k.sphere(0.24, x, 2.75, 0.95, sign, 1); }
  else {
    k.cyl(0.07, 0.06, 3.1, 1.75, 0, 0.95, rail, 0, 8);
    k.add(new THREE.BoxGeometry(0.12, 0.72, 0.72).rotateX(diamond ? Math.PI / 4 : 0).translate(1.75, 3.35, 0.95), sign, 0.5);
    k.add(new THREE.BoxGeometry(0.13, 0.42, 0.42).rotateX(diamond ? Math.PI / 4 : 0).translate(1.75, 3.35, 0.95), [0.85, 0.86, 0.88], 0.5);
  }
  return k.build();
}

export function wasteGeo({ bin }: Furniture) {
  const k = new Kit();
  k.cyl(0.26, 0.24, 0.85, 0, 0, 0, bin, 0, 10); k.cyl(0.28, 0.28, 0.06, 0, 0.85, 0, DARK, 0, 10);
  return k.build();
}
