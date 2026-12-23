// The inside of a car as data: option lists, defaults and the validator. No three.js (the online service checks looks with
// it too); scene/cockpit/ draws them.
export const CABINS = { stock: 'Factory', street: 'Street', gt: 'Grand tourer', race: 'Stripped race' } as const;
export const WHEELS_ST = { stock: 'Factory', 'sw-gt': 'GT flat bottom', 'sw-super': 'Super trofeo', 'sw-tourer': 'Tourer 4-spoke', 'sw-classic': 'Classic drilled', 'sw-ring': 'Thin rim 60s', 'sw-track': 'Track 3-spoke', 'sw-dish': 'Deep dish', 'sw-rally': 'Rally', 'sw-gt3': 'GT3 cockpit', 'sw-formula': 'Formula', 'sw-yoke': 'Yoke' } as const;
export const GAUGE_NAMES = { stock: 'Factory', 'gg-sport': 'Sport rev counter', 'gg-twin': 'Twin dials', 'gg-cream': 'Ivory classic', 'gg-retro': 'Retro digital', 'gg-race': 'Race display', 'gg-modern': 'Modern glass' } as const;
export const SEAT_NAMES = { stock: 'Factory', 'seat-sport': 'Sport', 'seat-bucket': 'Carbon bucket', 'seat-fia': 'Halo race shell', 'seat-comfort': 'Comfort', 'seat-classic': 'Low-back classic', 'seat-drift': 'Drift bucket' } as const;
export const FABRICS = { leather: 'Leather', suede: 'Suede', perforated: 'Perforated', ribbed: 'Ribbed', quilted: 'Quilted', cloth: 'Woven Cloth', houndstooth: 'Houndstooth', tartan: 'Tartan', carbon: 'Carbon' } as const;
export const WRAPS = { leather: 'Leather', suede: 'Suede', perforated: 'Perforated', carbon: 'Carbon', wood: 'Wood' } as const;
export const TRIMS = { carbon: 'Carbon', forged: 'Forged carbon', alu: 'Brushed alu', wood: 'Walnut', piano: 'Piano black', plain: 'Painted' } as const;
export const SHIFTERS = { stock: 'Factory', none: 'None', manual: 'H-pattern', short: 'Short throw', gated: 'Open gate', sequential: 'Sequential', rally: 'Tall sequential' } as const;
export const KNOBS = { ball: 'Ball', tall: 'Tall', drop: 'Teardrop', eight: 'Snooker', barrel: 'Barrel' } as const;
export const PEDALS = { alu: 'Drilled alu', rubber: 'Rubber', race: 'Race billet' } as const;
export const HARNESS = { none: 'None', belt: '3-point belt', six: '6-point harness' } as const;
export const CAGES = { none: 'None', half: 'Half cage', full: 'Full cage' } as const;
export const PODS = { none: 'None', one: 'Boost', two: 'Boost + oil', three: 'Boost, oil, water' } as const;
export const MIRROR_NAMES = { stock: 'Factory', wide: 'Panoramic', none: 'None' } as const;
export const HANGERS = { none: 'None', dice: 'Dice', tree: 'Air freshener', charm: 'Lucky charm', lanyard: 'Lanyard' } as const;
export const DASH_TOYS = { none: 'None', cat: 'Bobble cat', duck: 'Duck', cones: 'Mini cones', phone: 'Phone mount' } as const;

export interface Cabin {
  cabin: string; wheel: string; wheelSize: number; wrap: string; wrapColor: string; stitch: string; mark: string;
  gauges: string; gaugeColor: string; pods: string;
  seats: string; seatMat: string; seatColor: string; insertMat: string; insertColor: string; harness: string; harnessColor: string;
  trim: string; trimColor: string; dashColor: string; carpet: string; lining: string; stars: boolean;
  shifter: string; knob: string; knobColor: string; pedals: string; cage: string; cageColor: string;
  ambient: string; mirror: string; hanger: string; toy: string;
}
type Rule = Record<string, string> | 'hex' | 'hex?' | 'bool' | [number, number];
/** what each field may hold: a list of ids, a colour, a colour or '' (= as built), a switch, a range */
export const CABIN_RULES: Record<keyof Cabin, Rule> = {
  cabin: CABINS, wheel: WHEELS_ST, wheelSize: [0.88, 1.12], wrap: WRAPS, wrapColor: 'hex', stitch: 'hex?', mark: 'hex?', gauges: GAUGE_NAMES, gaugeColor: 'hex?', pods: PODS,
  seats: SEAT_NAMES, seatMat: FABRICS, seatColor: 'hex', insertMat: FABRICS, insertColor: 'hex', harness: HARNESS, harnessColor: 'hex', trim: TRIMS, trimColor: 'hex', dashColor: 'hex?', carpet: 'hex', lining: 'hex', stars: 'bool',
  shifter: SHIFTERS, knob: KNOBS, knobColor: 'hex', pedals: PEDALS, cage: CAGES, cageColor: 'hex', ambient: 'hex?', mirror: MIRROR_NAMES, hanger: HANGERS, toy: DASH_TOYS,
};
export function defaultCabin(): Cabin {
  return { cabin: 'stock', wheel: 'stock', wheelSize: 1, wrap: 'leather', wrapColor: '#141416', stitch: '', mark: '', gauges: 'stock', gaugeColor: '', pods: 'none', seats: 'stock', seatMat: 'leather', seatColor: '#1b1b1e', insertMat: 'suede', insertColor: '#2a2a2f',
    harness: 'none', harnessColor: '#c0160f', trim: 'carbon', trimColor: '#ffffff', dashColor: '', carpet: '#141416', lining: '#1c1c20', stars: false, shifter: 'stock', knob: 'ball', knobColor: '#0d0e10', pedals: 'alu', cage: 'none', cageColor: '#c0160f',
    ambient: '', mirror: 'stock', hanger: 'none', toy: 'none' };
}
const HEX = /^#[0-9a-f]{6}$/i;
/** Anything from storage or the network becomes a valid Cabin. */
export function cleanCabin(v: unknown): Cabin {
  const d = defaultCabin() as unknown as Record<string, unknown>, s = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  for (const [k, r] of Object.entries(CABIN_RULES)) {
    const x = s[k]; let ok = false;
    if (r === 'bool') ok = typeof x === 'boolean'; else if (r === 'hex') ok = typeof x === 'string' && HEX.test(x); else if (r === 'hex?') ok = x === '' || (typeof x === 'string' && HEX.test(x));
    else if (Array.isArray(r)) ok = typeof x === 'number' && x >= r[0] && x <= r[1]; else ok = typeof x === 'string' && Object.hasOwn(r, x);
    if (ok) d[k] = x;
  }
  return d as unknown as Cabin;
}

/** sway / level were called motion / horizon and were on by default: the new names leave the old saved values behind. */
/** Cockpit view settings: the player's own (seat, eyes, screen), not the car's. */
export interface CockpitView {
  fov: number; seatX: number; seatY: number; seatZ: number; tilt: number;
  wheel: boolean; arms: boolean; wheelRange: number; sway: number; look: number; level: number; mph: boolean; hud: boolean;
}
export const VIEW_RANGES = { fov: [35, 100], seatX: [-0.12, 0.12], seatY: [-0.10, 0.10], seatZ: [-0.20, 0.20], tilt: [-15, 15], wheelRange: [180, 1080], sway: [0, 1.5], look: [0, 1], level: [0, 1] } as const;
export const defaultView = (): CockpitView => ({ fov: 68, seatX: 0, seatY: 0, seatZ: 0, tilt: -5, wheel: true, arms: true, wheelRange: 0, sway: 0, look: 0.35, level: 0, mph: false, hud: true });
export function cleanView(v: unknown): CockpitView {
  const d = defaultView() as unknown as Record<string, unknown>, s = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  for (const k of Object.keys(d)) { const x = s[k]; if (typeof x !== typeof d[k]) continue; const r = (VIEW_RANGES as Record<string, readonly [number, number]>)[k]; if (!r) d[k] = x; else if (k === 'wheelRange' && x === 0) d[k] = 0; else if (Number.isFinite(x)) d[k] = Math.min(r[1], Math.max(r[0], x as number)); }
  return d as unknown as CockpitView;
}
