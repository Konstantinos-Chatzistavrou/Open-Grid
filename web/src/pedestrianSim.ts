// Apache-2.0 - pedestrians for Free Roam: people who walk on the pavement of the city's real streets (roadGraph.ts). Pure: no three.js, no DOM; cityPeople.ts draws them.
//
// What a walker does: it is born on a road 15 to 110 m from the player, on one of the two pavements (half the road's width plus ~1.2 m from its centre line, where the ground builder puts the kerb),
// walks along its block at 1.0 to 1.6 m/s, turns round at either end and walks back. It never crosses a road, so no car ever meets one (the traffic knows nothing of people). Motorways and trunk roads have no pavement
// and no walkers. A walker disappears when the player's car comes within 3.5 m of it at speed, and when it is more than 160 m away.
// What it does not do: cross streets, go round corners, react to cars, sit, stop, or talk.
import { RoadGraph, type Arc, type Pose } from './roadGraph';

export interface PedestrianOptions {
  count: number;
  seed?: number;
  spawnMin?: number;
  spawnMax?: number;
  despawnR?: number;
}
export interface PedPlayer { x: number; y: number; speed: number }

export interface Walker {
  id: number;
  arc: Arc;
  /** distance along the arc (m) */
  s: number;
  /** +1 walking the arc's way, -1 back */
  dir: number;
  /** which pavement: +1 the arc's right-hand side, -1 its left */
  side: number;
  speed: number;
  /** index into the clothes palette of the renderer */
  color: number;
  /** walking phase (rad), advances with distance walked: the renderer bobs the walker with it */
  phase: number;
  /** world pose in the core frame (x east, y north), heading of travel */
  x: number; y: number; h: number;
  remove: boolean;
}

/** distance from the road's edge to a walker (m) */
export const KERB_OFFSET = 1.2;
export const PEDESTRIAN_COLORS = 8;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export class PedestrianSim {
  readonly agents: Walker[] = [];
  readonly stats = { spawned: 0, removed: 0, scared: 0, turns: 0 };
  private rng: () => number;
  private nextId = 1;
  private target: number;
  private readonly spawnMin: number;
  private readonly spawnMax: number;
  private readonly despawnR: number;
  private readonly pose: Pose = { x: 0, y: 0, h: 0 };

  constructor(readonly graph: RoadGraph, opt: PedestrianOptions) {
    this.rng = mulberry32(opt.seed ?? 1);
    this.target = opt.count;
    this.spawnMin = opt.spawnMin ?? 15;
    this.spawnMax = opt.spawnMax ?? 110;
    this.despawnR = opt.despawnR ?? 160;
  }

  get count(): number { return this.target; }
  setCount(n: number) { this.target = Math.max(0, Math.floor(n)); }

  reset(player: PedPlayer) {
    this.agents.length = 0;
    this.spawn(player, this.target);
  }

  /** lateral distance of a walker's pavement from the road's centre line (m) */
  static offsetOf(arc: Arc): number { return arc.w / 2 + KERB_OFFSET; }

  /** every point of every pavement in the spawn ring, sampled along the roads every ~8 m (a long road crosses the ring over only a short stretch) */
  private ringPoints(player: PedPlayer): { arc: Arc; s: number }[] {
    const out: { arc: Arc; s: number }[] = [];
    for (const id of this.graph.arcsNear(player.x, player.y, this.spawnMax + 40)) {
      const arc = this.graph.arcs[id];
      // a two-way road has two arcs on the same pavement: only one of them hosts walkers; motorways and trunk roads have none; a short block is no place to walk
      if (arc.cls >= 3 || arc.len < 20 || (arc.rev >= 0 && arc.rev < arc.id)) continue;
      const K = Math.max(2, Math.ceil(arc.len / 8));
      for (let k = 0; k < K; k++) {
        const s = arc.len * (0.05 + (0.9 * (k + 0.5)) / K);
        const q = this.graph.poseAt(arc, s, this.pose);
        const d = Math.hypot(q.x - player.x, q.y - player.y);
        if (d >= this.spawnMin + 3 && d <= this.spawnMax - 3) out.push({ arc, s });
      }
    }
    return out;
  }

  /** put up to `n` walkers on the pavements in the ring; returns how many */
  private spawn(player: PedPlayer, n: number): number {
    const pts = this.ringPoints(player);
    let made = 0;
    for (let i = 0; i < n && pts.length; i++) {
      const pick = Math.floor(this.rng() * pts.length), { arc, s } = pts[pick];
      pts.splice(pick, 1);
      const side = this.rng() < 0.5 ? 1 : -1;
      const q = this.graph.poseAt(arc, s, this.pose);
      const off = PedestrianSim.offsetOf(arc) * side;
      const x = q.x + Math.sin(q.h) * off, y = q.y - Math.cos(q.h) * off;
      const d = Math.hypot(x - player.x, y - player.y);
      if (d < this.spawnMin || d > this.spawnMax) { i--; continue; }
      const w: Walker = { id: this.nextId++, arc, s, dir: this.rng() < 0.5 ? 1 : -1, side, speed: 1.0 + 0.6 * this.rng(), color: Math.floor(this.rng() * PEDESTRIAN_COLORS), phase: this.rng() * 6.28, x, y, h: q.h, remove: false };
      this.place(w);
      this.agents.push(w);
      this.stats.spawned++;
      made++;
    }
    return made;
  }

  update(dt: number, player: PedPlayer) {
    if (dt <= 0) return;
    const step = Math.min(dt, 0.25);
    for (const w of this.agents) {
      w.s += w.dir * w.speed * step;
      w.phase += w.speed * step * 4.2;   // about two steps a second at walking pace
      if (w.s >= w.arc.len) { w.s = w.arc.len; w.dir = -1; this.stats.turns++; }
      else if (w.s <= 0) { w.s = 0; w.dir = 1; this.stats.turns++; }
      this.place(w);
      const d = Math.hypot(w.x - player.x, w.y - player.y);
      if (d > this.despawnR) w.remove = true;
      else if (d < 3.5 && player.speed > 3) { w.remove = true; this.stats.scared++; }
    }
    if (this.agents.some((w) => w.remove)) {
      this.stats.removed += this.agents.filter((w) => w.remove).length;
      const keep = this.agents.filter((w) => !w.remove);
      this.agents.length = 0;
      this.agents.push(...keep);
    }
    if (this.agents.length > this.target) {
      // too many (a lower tier): the farthest go first
      this.agents.sort((p, q) => Math.hypot(p.x - player.x, p.y - player.y) - Math.hypot(q.x - player.x, q.y - player.y));
      this.stats.removed += this.agents.length - this.target;
      this.agents.length = this.target;
    }
    if (this.agents.length < this.target) this.spawn(player, Math.min(6, this.target - this.agents.length));   // a few a step: people do not pop up all at once
  }

  private place(w: Walker) {
    const q = this.graph.poseAt(w.arc, w.s, this.pose);
    const off = PedestrianSim.offsetOf(w.arc) * w.side;
    w.x = q.x + Math.sin(q.h) * off;
    w.y = q.y - Math.cos(q.h) * off;
    w.h = w.dir > 0 ? q.h : q.h + Math.PI;
  }
}
