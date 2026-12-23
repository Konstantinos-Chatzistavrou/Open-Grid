// One day/night level for everything in the city that is switched on after dark: windows, shop fronts, street lamps with
// their cones, ground pools and real lights. 0 = full daylight, 1 = night. Driven once per frame from the sky's mood
// (goldenLine/atmosphere.ts nightFactor: 0.05 noon, 0.24 golden hour, 0.46 sunset, 0.66 dusk, 0.84 blue hour, 1 night).
import { uniform } from 'three/tsl';
import { Color } from 'three/webgpu';

export const cityNight = uniform(1);
/** Street lamps come on together at dusk, earlier and faster than the windows. */
export const lampNight = uniform(1);

const ease = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function setCityNight(mood: number, rain = false) {
  // rain clouds: shops and lamps come on earlier
  const m = mood + (rain ? 0.14 : 0);
  cityNight.value = ease(0.2, 0.8, m);
  lampNight.value = ease(0.42, 0.62, m);
}

const BEAM = new Color(0xfff3e0);
/** Headlight beams next to daylight: the sun is far brighter, so the pool on the road all but disappears (the lenses stay lit). Only the
 *  light's colour is scaled; its intensity belongs to the car (switch, damage flicker, high beam). */
export function dimBeam(light: { color: Color } | null) {
  light?.color.copy(BEAM).multiplyScalar(0.06 + 0.94 * cityNight.value);
}
