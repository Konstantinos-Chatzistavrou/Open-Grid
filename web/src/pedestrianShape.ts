// Apache-2.0 - the shape of a pedestrian (cityPeople.ts): six boxes (two legs, torso, two arms, head), 72 triangles, as plain arrays so it can be tested without three.js.
// One mesh: the instance colour is the person's clothes AND (a little) skin, because the head's vertex colour is multiplied by it: a darker tint is a darker skin tone.
// Units: metres; +x forward, +y up, +z the person's right-hand side; 1.65 m tall.
import { Builder, type ShapeArrays } from './trafficCarShape';

export const PERSON_HEIGHT = 1.65;
const CLOTHES: [number, number, number] = [1, 1, 1];
const TROUSERS: [number, number, number] = [0.07, 0.07, 0.09];
const SKIN: [number, number, number] = [0.92, 0.72, 0.6];

function box(b: Builder, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, col: [number, number, number]) {
  const hx = sx / 2, hy = sy / 2, hz = sz / 2, c = [cx, cy, cz];
  const v = (x: number, y: number, z: number) => [cx + x * hx, cy + y * hy, cz + z * hz];
  const faces: number[][][] = [
    [v(1, -1, -1), v(1, 1, -1), v(1, 1, 1), v(1, -1, 1)], [v(-1, -1, -1), v(-1, -1, 1), v(-1, 1, 1), v(-1, 1, -1)],
    [v(-1, 1, -1), v(-1, 1, 1), v(1, 1, 1), v(1, 1, -1)], [v(-1, -1, -1), v(1, -1, -1), v(1, -1, 1), v(-1, -1, 1)],
    [v(-1, -1, 1), v(1, -1, 1), v(1, 1, 1), v(-1, 1, 1)], [v(-1, -1, -1), v(-1, 1, -1), v(1, 1, -1), v(1, -1, -1)],
  ];
  for (const f of faces) b.quad(f[0], f[1], f[2], f[3], col, c);
}

export function buildPerson(): ShapeArrays {
  const b = new Builder();
  box(b, 0, 0.41, 0.10, 0.16, 0.82, 0.17, TROUSERS);   // right leg
  box(b, 0, 0.41, -0.10, 0.16, 0.82, 0.17, TROUSERS);  // left leg
  box(b, 0, 1.12, 0, 0.26, 0.58, 0.42, CLOTHES);       // torso
  box(b, 0, 1.10, 0.27, 0.11, 0.56, 0.11, CLOTHES);    // right arm
  box(b, 0, 1.10, -0.27, 0.11, 0.56, 0.11, CLOTHES);   // left arm
  box(b, 0.01, 1.54, 0, 0.20, 0.22, 0.17, SKIN);       // head
  return b.out();
}
