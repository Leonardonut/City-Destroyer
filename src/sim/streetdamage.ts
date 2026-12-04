import type { Blast } from './blast';
import type { Prop, StreetKind } from './streetscape';
import type { Tree } from './terrain';

/** What a broken street object or tree leaves lying about. */
export type PieceKind = 'glass' | 'metal' | 'wood' | 'branch' | 'leaf';

interface Spec {
  /** Weight (kg), whether it is fixed in the ground (then it bends or snaps at the base instead of flying), height (m) and half width (m). */
  mass: number;
  anchored: boolean;
  height: number;
  half: number;
  pieces: PieceKind[];
}

/** Street objects that a blast can hurt, by kind: the heavy and anchored ones lean, bend or snap; the light ones are knocked over, thrown or smashed. */
export const OBJECTS: Partial<Record<StreetKind, Spec>> = {
  light: { mass: 140, anchored: true, height: 8, half: 0.15, pieces: ['metal', 'glass'] },
  signal: { mass: 170, anchored: true, height: 6.5, half: 0.2, pieces: ['metal', 'glass'] },
  sign: { mass: 25, anchored: true, height: 3, half: 0.1, pieces: ['metal'] },
  hydrant: { mass: 90, anchored: true, height: 0.9, half: 0.2, pieces: ['metal'] },
  mailbox: { mass: 45, anchored: true, height: 1.3, half: 0.3, pieces: ['metal'] },
  busstop: { mass: 320, anchored: true, height: 2.8, half: 1.6, pieces: ['metal', 'glass'] },
  kiosk: { mass: 700, anchored: true, height: 2.6, half: 1.2, pieces: ['wood', 'metal', 'glass'] },
  bench: { mass: 70, anchored: false, height: 0.9, half: 0.9, pieces: ['wood', 'metal'] },
  bin: { mass: 15, anchored: false, height: 0.9, half: 0.3, pieces: ['metal'] },
  barrel: { mass: 25, anchored: false, height: 0.9, half: 0.3, pieces: ['metal'] },
  crate: { mass: 20, anchored: false, height: 0.7, half: 0.4, pieces: ['wood'] },
  planter: { mass: 90, anchored: false, height: 0.8, half: 0.6, pieces: ['wood', 'leaf'] },
  cafe: { mass: 35, anchored: false, height: 0.9, half: 0.8, pieces: ['wood', 'metal'] },
  bikerack: { mass: 30, anchored: false, height: 0.9, half: 0.6, pieces: ['metal'] },
  umbrella: { mass: 6, anchored: false, height: 2, half: 1, pieces: ['wood'] },
};
/** A tree (street or forest: a trunk and a crown, rooted). */
export const TREE: Spec = { mass: 500, anchored: true, height: 5.5, half: 1.6, pieces: ['branch', 'leaf'] };

export type Fate = 'bent' | 'down' | 'moved' | 'gone';
export type TreeFate = 'shed' | 'burnt' | 'felled' | 'snapped';

/** The pose of something that has been moved: where it is, how it is turned, and (while it flies) how fast. */
export interface Body {
  x: number;
  y: number;
  z: number;
  q: { x: number; y: number; z: number; w: number };
  vx: number;
  vy: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  /** 'fly': thrown through the air; 'fall': a pole toppling about its foot; 'rest': lying (or leaning) where it ended, no longer simulated. */
  mode: 'fly' | 'fall' | 'rest';
  /** For a fall: which way it topples, how far over it is (rad) and how fast it is going over. */
  dir: number;
  angle: number;
  omega: number;
  still: number;
}

/** Something a blast has done to: where it turns about, where it is now, and a number that changes whenever it needs drawing again. */
interface Moved {
  key: string;
  spec: Spec;
  /** The point the thing turns about when it is moved: the foot of something rooted, the middle of something loose. */
  origin: { x: number; y: number; z: number };
  /** Null once it is destroyed outright. */
  body: Body | null;
  rev: number;
}
export interface Damaged extends Moved {
  prop: Prop;
  fate: Fate;
}
export interface TreeRec extends Moved {
  where: 'street' | 'forest';
  /** The index in the street's props or the forest's trees. */
  index: number;
  x: number;
  z: number;
  scale: number;
  /** The tree's own look number (a street tree's turn and shade). */
  variant: number;
  fate: TreeFate;
  /** It has been set alight (the fire itself is the fire service's business). */
  burning: boolean;
}

/** What one blast did to one thing. */
export interface PropHit {
  index: number;
  key: string;
  fate: Fate;
  x: number;
  y: number;
  z: number;
  /** Pieces left behind where it stood. */
  pieces: { kind: PieceKind; n: number }[];
  /** A hydrant was broken and sprays. */
  spray: boolean;
  /** A signal was destroyed: this junction stops working. */
  dead?: number;
}
export interface TreeHit {
  rec: TreeRec;
  pieces: { kind: PieceKind; n: number }[];
  ignite: boolean;
}

const GRAVITY = 17;
/** The most things in the air at once; the oldest are put down where they are. */
export const MAX_MOVING = 48;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
export const keyOf = (p: { kind: string; x: number; z: number }): string => `${p.kind}:${Math.round(p.x * 10)},${Math.round(p.z * 10)}`;

/**
 * What a blast does to a street object `dist` metres from it (in three dimensions): the load grows with the blast's strength nearer to it
 * and with how light the object is. Anchored objects (lamp posts, signals, hydrants) lean a little, snap at the foot and topple, and only
 * very close are destroyed; loose ones (benches, bins, tables) are knocked over, thrown and, close up, smashed.
 */
export function propFate(kind: StreetKind, dist: number, blast: Pick<Blast, 'radius' | 'power'>, rnd: () => number): { fate: Fate | null; load: number } {
  const spec = OBJECTS[kind];
  if (!spec) return { fate: null, load: 0 };
  const f = dist / blast.radius;
  if (f >= 1) return { fate: null, load: 0 };
  const near = Math.pow(1 - f, 1.6);
  const light = clamp(Math.pow(60 / spec.mass, 0.75), 0.05, 4);
  // (a tall thing takes the blast on a longer lever)
  const load = 40 * blast.power * near * light * (1 + 0.1 * spec.height) * (0.85 + 0.3 * rnd());
  if (spec.anchored) return { fate: load < 1.8 ? null : load < 6 ? 'bent' : load < 30 ? 'down' : 'gone', load };
  return { fate: load < 0.8 ? null : load < 2.5 ? 'down' : load < 14 ? 'moved' : 'gone', load };
}

/**
 * What a blast does to a tree: leaves stripped (`shed`), charred and set alight close in (`burnt`), thrown down (`felled`) or snapped
 * through (`snapped`). A small tree goes more easily than a big one.
 */
export function treeFate(dist: number, blast: Pick<Blast, 'radius' | 'power'>, scale: number, rnd: () => number): TreeFate | null {
  const f = dist / blast.radius;
  if (f >= 1) return null;
  const load = (blast.power * Math.pow(1 - f, 1.4) * (0.85 + 0.3 * rnd())) / (0.55 + 0.45 * clamp(scale, 0.5, 2));
  return load < 0.1 ? null : load < 0.2 ? 'shed' : load < 0.34 ? 'burnt' : load < 0.62 ? 'felled' : 'snapped';
}

type Q = Body['q'];
const mul = (a: Q, b: Q): Q => ({
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
});
const turn = (ax: number, ay: number, az: number, angle: number): Q => {
  const s = Math.sin(angle / 2);
  return { x: ax * s, y: ay * s, z: az * s, w: Math.cos(angle / 2) };
};
const norm = (q: Q): void => {
  const l = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  q.x /= l;
  q.y /= l;
  q.z /= l;
  q.w /= l;
};
/** The body's own x, y and z axes in the world (the columns of its rotation matrix). */
export const axesOf = (q: Q) => ({
  x: [1 - 2 * (q.y * q.y + q.z * q.z), 2 * (q.x * q.y + q.w * q.z), 2 * (q.x * q.z - q.w * q.y)],
  y: [2 * (q.x * q.y - q.w * q.z), 1 - 2 * (q.x * q.x + q.z * q.z), 2 * (q.y * q.z + q.w * q.x)],
  z: [2 * (q.x * q.z + q.w * q.y), 2 * (q.y * q.z - q.w * q.x), 1 - 2 * (q.x * q.x + q.y * q.y)],
});
const body = (x: number, y: number, z: number, q: Q, mode: Body['mode'], more: Partial<Body> = {}): Body => ({ x, y, z, q, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0, mode, dir: 0, angle: 0, omega: 0, still: 0, ...more });
/** The rotation that tips something upright over towards direction `dir` on the ground, by `angle`. */
const tip = (dir: number, angle: number): Q => turn(Math.sin(dir), 0, -Math.cos(dir), angle);

/**
 * Street furniture and trees under blasts. Everything that stands in the street (and every tree) is looked up by where it is; a blast
 * works out what happens to each one in reach (`propFate`, `treeFate`): it leans, topples about its foot, is knocked over, thrown, or
 * smashed and left as pieces. Things that move are simulated until they come to rest and are then frozen where they lie; only so many
 * are in the air at once. A hydrant that is broken sprays water for a while; a signal that is destroyed puts its junction out of order.
 * What has been damaged is remembered by place, so it is still so when the street is rebuilt.
 */
export class StreetDamage {
  private props: readonly Prop[] = [];
  private grid = new Map<number, number[]>();
  private forest: readonly Tree[] = [];
  private forestGrid = new Map<number, number[]>();
  private readonly cell = 24;
  private ground: (x: number, z: number) => number = () => 0;
  private cleared: Uint8Array | null = null;
  /** Every street object that has been damaged, by place. */
  readonly damaged = new Map<string, Damaged>();
  /** Every tree that has been damaged, by place (street trees) or number (forest). */
  readonly trees = new Map<string, TreeRec>();
  /** Hydrants spraying: where, and for how many more seconds. */
  readonly sprays: { x: number; y: number; z: number; left: number }[] = [];
  /** Junctions whose signals have been put out of order. */
  readonly dead = new Set<number>();
  /** The things moving now (flying or toppling). */
  private moving: (Damaged | TreeRec)[] = [];

  private spot(x: number, z: number): number {
    return Math.floor(x / this.cell) * 100003 + Math.floor(z / this.cell);
  }

  /** Tells it where the street objects and trees are (call when the street is built or rebuilt; what was damaged stays damaged). */
  setProps(props: readonly Prop[]): void {
    this.props = props;
    this.grid = new Map();
    props.forEach((p, i) => {
      if (p.kind !== 'tree' && !OBJECTS[p.kind]) return;
      const k = this.spot(p.x, p.z);
      const list = this.grid.get(k);
      if (list) list.push(i);
      else this.grid.set(k, [i]);
    });
  }

  /** Tells it where the trees of the forest are, and which have already been cleared away (a mask that may grow). */
  setForest(trees: readonly Tree[], cleared?: Uint8Array): void {
    this.forest = trees;
    this.cleared = cleared ?? null;
    this.forestGrid = new Map();
    trees.forEach((t, i) => {
      const k = this.spot(t.x, t.z);
      const list = this.forestGrid.get(k);
      if (list) list.push(i);
      else this.forestGrid.set(k, [i]);
    });
  }

  private near(grid: Map<number, number[]>, x: number, z: number, r: number): number[] {
    const out: number[] = [];
    for (let gx = Math.floor((x - r) / this.cell); gx <= Math.floor((x + r) / this.cell); gx++)
      for (let gz = Math.floor((z - r) / this.cell); gz <= Math.floor((z + r) / this.cell); gz++) {
        const list = grid.get(gx * 100003 + gz);
        if (list) out.push(...list);
      }
    return out;
  }

  /** How many things are in the air or toppling. */
  get inMotion(): number {
    return this.moving.length;
  }

  /** Whether this object has been destroyed (so it is not drawn again when the street is rebuilt). */
  isGone(p: Prop): boolean {
    return this.damaged.get(keyOf(p))?.fate === 'gone';
  }

  /** Works a blast out on everything in its reach. `ground(x, z)` is the height of the ground. Returns what happened to each object and tree. */
  blast(b: Blast, ground: (x: number, z: number) => number, rnd: () => number): { props: PropHit[]; trees: TreeHit[] } {
    this.ground = ground;
    const props: PropHit[] = [];
    const trees: TreeHit[] = [];
    for (const i of this.near(this.grid, b.x, b.z, b.radius)) {
      const p = this.props[i];
      const key = keyOf(p);
      if (p.kind === 'tree') {
        const hit = this.hurtTree(`street:${key}`, 'street', i, p.x, p.z, p.scale, p.variant, b, rnd);
        if (hit) trees.push(hit);
        continue;
      }
      const spec = OBJECTS[p.kind];
      const cur = this.damaged.get(key);
      if (!spec || cur?.fate === 'gone') continue;
      const gy = ground(p.x, p.z);
      const dist = Math.hypot(p.x - b.x, p.z - b.z, gy + spec.height * 0.5 - b.y);
      const { fate, load } = propFate(p.kind, dist, b, rnd);
      if (!fate) continue;
      // an object already knocked about is only hurt further (never put back up)
      const rank = { bent: 1, down: 2, moved: 2, gone: 3 };
      if (cur && rank[fate] <= rank[cur.fate]) continue;
      props.push(this.hurtProp(i, p, spec, fate, load, gy, b, rnd));
    }
    for (const i of this.near(this.forestGrid, b.x, b.z, b.radius)) {
      const t = this.forest[i];
      if (this.cleared?.[i] && !this.trees.has(`forest:${i}`)) continue; // (already gone: for a road or a lot)
      const hit = this.hurtTree(`forest:${i}`, 'forest', i, t.x, t.z, t.scale, 0, b, rnd);
      if (hit) trees.push(hit);
    }
    return { props, trees };
  }

  private hurtTree(key: string, where: 'street' | 'forest', index: number, x: number, z: number, scale: number, variant: number, b: Blast, rnd: () => number): TreeHit | null {
    const cur = this.trees.get(key);
    if (cur && (cur.fate === 'felled' || cur.fate === 'snapped')) return null;
    const gy = this.ground(x, z);
    const fate = treeFate(Math.hypot(x - b.x, z - b.z, gy + 3 - b.y), b, scale, rnd);
    // (a tree already stripped or burnt can only be hurt worse)
    const order = ['shed', 'burnt', 'felled', 'snapped'];
    if (!fate || (cur && order.indexOf(fate) <= order.indexOf(cur.fate))) return null;
    const away = Math.atan2(z - b.z, x - b.x);
    const rec: TreeRec = cur ?? { key, spec: TREE, origin: { x, y: gy, z }, body: null, rev: 0, where, index, x, z, scale, variant, fate, burning: false };
    rec.fate = fate;
    rec.rev++;
    const pieces: TreeHit['pieces'] = [];
    if (fate === 'shed') pieces.push({ kind: 'leaf', n: 6 });
    else if (fate === 'burnt') pieces.push({ kind: 'leaf', n: 4 }, { kind: 'branch', n: 1 });
    else if (fate === 'felled') {
      // it topples about its foot, away from the blast
      rec.body = body(x, gy, z, tip(away, 0.05), 'fall', { dir: away + (rnd() - 0.5) * 0.4, angle: 0.05, omega: 0.15 + 0.25 * rnd() });
      this.setMoving(rec);
      pieces.push({ kind: 'leaf', n: 8 }, { kind: 'branch', n: 3 });
    } else {
      // snapped through and thrown: the stump stays and the rest tumbles away
      rec.origin = { x, y: gy + TREE.height * 0.5, z };
      const speed = Math.min(14, 5 + 14 * b.power * (1 - Math.hypot(x - b.x, z - b.z) / b.radius)) * (0.7 + 0.6 * rnd());
      rec.body = body(x, gy + TREE.height * 0.5, z, turn(0, 1, 0, rnd() * 6.28), 'fly', {
        vx: Math.cos(away) * speed, vy: 3 + rnd() * 4, vz: Math.sin(away) * speed, wx: (rnd() - 0.5) * 3, wy: (rnd() - 0.5) * 2, wz: (rnd() - 0.5) * 3,
      });
      this.setMoving(rec);
      pieces.push({ kind: 'branch', n: 6 }, { kind: 'leaf', n: 10 });
    }
    // close in, a burnt tree is alight (and so, now and then, is one that was thrown down)
    const ignite = (fate === 'burnt' || fate === 'felled') && !rec.burning && rnd() < (fate === 'burnt' ? 0.6 : 0.25);
    if (ignite) rec.burning = true;
    this.trees.set(key, rec);
    return { rec, pieces, ignite };
  }

  private hurtProp(index: number, p: Prop, spec: Spec, fate: Fate, load: number, gy: number, b: Blast, rnd: () => number): PropHit {
    const key = keyOf(p);
    const away = Math.atan2(p.z - b.z, p.x - b.x);
    const rec: Damaged = this.damaged.get(key) ?? { key, spec, prop: p, fate, origin: { x: p.x, y: gy, z: p.z }, body: null, rev: 0 };
    rec.fate = fate;
    rec.rev++;
    const mid = gy + spec.height * 0.5;
    const hit: PropHit = { index, key, fate, x: p.x, y: gy, z: p.z, pieces: [], spray: false };
    if (fate === 'bent') {
      // leaning away from the blast: more the harder it was hit
      rec.origin = { x: p.x, y: gy, z: p.z };
      rec.body = body(p.x, gy, p.z, tip(away, clamp(0.06 + 0.07 * load, 0.08, 0.7)), 'rest');
    } else if (fate === 'down' && spec.anchored) {
      // snapped at the foot: it topples about its foot, away from the blast, a little off line
      rec.origin = { x: p.x, y: gy, z: p.z };
      rec.body = body(p.x, gy, p.z, tip(away, 0.1), 'fall', { dir: away + (rnd() - 0.5) * 0.6, angle: 0.1, omega: 0.15 + 0.2 * rnd() });
      this.setMoving(rec);
      hit.pieces.push({ kind: spec.pieces[0], n: 2 + Math.floor(load / 8) });
    } else if (fate === 'down') {
      // knocked over where it stood
      rec.origin = { x: p.x, y: mid, z: p.z };
      rec.body = body(p.x + Math.cos(away) * 0.6, mid, p.z + Math.sin(away) * 0.6, mul(turn(0, 1, 0, rnd() * 6.28), turn(Math.cos(away + Math.PI / 2), 0, Math.sin(away + Math.PI / 2), 1.2 + rnd() * 0.4)), 'fly', {
        vx: Math.cos(away) * 1.5, vy: 1.2, vz: Math.sin(away) * 1.5,
      });
      this.setMoving(rec);
    } else if (fate === 'moved') {
      const speed = Math.min(26, load * 0.9) * (0.7 + 0.6 * rnd());
      const spin = Math.min(14, 1 + load * 0.5);
      rec.origin = { x: p.x, y: mid, z: p.z };
      rec.body = body(p.x, mid, p.z, turn(0, 1, 0, rnd() * 6.28), 'fly', {
        vx: Math.cos(away) * speed + (rnd() - 0.5) * 3, vy: 2 + load * 0.35 * (0.7 + 0.6 * rnd()), vz: Math.sin(away) * speed + (rnd() - 0.5) * 3,
        wx: (rnd() - 0.5) * spin * 2, wy: (rnd() - 0.5) * spin, wz: (rnd() - 0.5) * spin * 2,
      });
      this.setMoving(rec);
    } else {
      // destroyed outright: pieces where it stood
      rec.body = null;
      this.unmove(rec);
      for (const k of spec.pieces) hit.pieces.push({ kind: k, n: 2 + Math.floor(rnd() * 3) + (k === spec.pieces[0] ? 2 : 0) });
    }
    // a broken hydrant sprays; a destroyed signal puts its junction out of order
    if (p.kind === 'hydrant' && (fate === 'down' || fate === 'gone')) {
      hit.spray = true;
      this.sprays.push({ x: p.x, y: gy, z: p.z, left: 40 + 20 * rnd() });
    }
    if (p.kind === 'signal' && p.signal && (fate === 'down' || fate === 'gone')) {
      hit.dead = p.signal.node;
      this.dead.add(p.signal.node);
    }
    this.damaged.set(key, rec);
    return hit;
  }

  private unmove(r: Damaged | TreeRec): void {
    const i = this.moving.indexOf(r);
    if (i >= 0) this.moving.splice(i, 1);
  }

  private setMoving(r: Damaged | TreeRec): void {
    if (!this.moving.includes(r)) this.moving.push(r);
    // only so many at once: the oldest are put down where they are
    while (this.moving.length > MAX_MOVING) {
      const old = this.moving.shift()!;
      if (!old.body) continue;
      if (old.body.mode === 'fly') this.freeze(old.body, old.spec, this.ground(old.body.x, old.body.z));
      else if (old.body.mode === 'fall') {
        old.body.angle = Math.PI / 2 - 0.03;
        old.body.q = tip(old.body.dir, old.body.angle);
        old.body.mode = 'rest';
      }
      old.rev++;
    }
  }

  /** Advances the things that are moving by `dt` seconds. */
  step(dt: number, ground: (x: number, z: number) => number): void {
    this.ground = ground;
    if (this.sprays.length) {
      for (const s of this.sprays) s.left -= dt;
      this.sprays.splice(0, this.sprays.length, ...this.sprays.filter((s) => s.left > 0));
    }
    for (let k = this.moving.length - 1; k >= 0; k--) {
      const r = this.moving[k];
      const b = r.body;
      if (!b || b.mode === 'rest') {
        this.moving.splice(k, 1);
        continue;
      }
      const spec = r.spec;
      r.rev++;
      if (b.mode === 'fall') {
        // an upright rod falling about its foot: the further over, the faster
        b.omega += ((3 * GRAVITY) / (2 * spec.height)) * Math.sin(b.angle + 0.05) * dt;
        b.angle += b.omega * dt;
        if (b.angle >= Math.PI / 2 - 0.04) {
          b.angle = Math.PI / 2 - 0.03;
          b.mode = 'rest';
          this.moving.splice(k, 1);
        }
        b.q = tip(b.dir, b.angle);
        // (a wide crown holds the trunk off the ground as it comes down)
        b.y = ground(b.x, b.z) + spec.half * 0.6 * Math.sin(b.angle);
        continue;
      }
      // flying: gravity, a bounce and friction at the ground, a tumble that dies away
      b.vy -= GRAVITY * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;
      const spin = Math.hypot(b.wx, b.wy, b.wz);
      if (spin > 1e-4) {
        b.q = mul(turn(b.wx / spin, b.wy / spin, b.wz / spin, spin * dt), b.q);
        norm(b.q);
      }
      const a = axesOf(b.q);
      const low = Math.abs(a.y[1]) * spec.height * 0.5 + Math.abs(a.x[1]) * spec.half + Math.abs(a.z[1]) * spec.half;
      const g = ground(b.x, b.z);
      if (b.y - low <= g) {
        b.y = g + low;
        if (b.vy < -2.5) {
          b.vy *= -0.3;
          b.vx *= 0.7;
          b.vz *= 0.7;
          b.wx *= 0.6;
          b.wy *= 0.6;
          b.wz *= 0.6;
        } else {
          b.vy = 0;
          const slide = Math.exp(-3 * dt);
          b.vx *= slide;
          b.vz *= slide;
          const roll = Math.exp(-4 * dt);
          b.wx *= roll;
          b.wy *= roll;
          b.wz *= roll;
          if (Math.hypot(b.vx, b.vz) < 0.3 && spin < 0.6) {
            b.still += dt;
            if (b.still > 0.4) {
              this.freeze(b, spec, g);
              this.moving.splice(k, 1);
            }
          } else b.still = 0;
        }
      } else b.still = 0;
    }
  }

  /** It has come to rest: turn it onto its nearest flat face where it lies, and stop simulating it. */
  private freeze(b: Body, spec: Spec, g: number): void {
    const a = axesOf(b.q);
    const best = [a.x, a.y, a.z].reduce((p, q) => (Math.abs(q[1]) > Math.abs(p[1]) ? q : p));
    const s = Math.sign(best[1]) || 1;
    const sin = Math.hypot(best[0], best[2]);
    if (sin > 1e-5) {
      const angle = Math.atan2(sin, Math.abs(best[1]));
      b.q = mul(turn(-(best[2] * s) / sin, 0, (best[0] * s) / sin, angle), b.q);
      norm(b.q);
    }
    const f = axesOf(b.q);
    b.y = g + Math.abs(f.y[1]) * spec.height * 0.5 + Math.abs(f.x[1]) * spec.half + Math.abs(f.z[1]) * spec.half;
    b.mode = 'rest';
    b.vx = b.vy = b.vz = b.wx = b.wy = b.wz = 0;
  }

  clear(): void {
    this.damaged.clear();
    this.trees.clear();
    this.sprays.length = 0;
    this.dead.clear();
    this.moving = [];
  }
}
