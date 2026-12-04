import type { Blocker } from './collapse';
import type { VehicleKind, VehicleLook } from './vehicles';
import { VEHICLES } from './vehicles';

/** A vehicle thrown by a blast: it flies and tumbles, bounces, slides and comes to rest as a wreck. */
export interface Wreck {
  id: number;
  look: VehicleLook;
  /** The middle of the body (metres), its velocity (m/s), its turning (radians a second, about each world axis) and its orientation. */
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  q: { x: number; y: number; z: number; w: number };
  /** Half sizes of its body (length along x, height, width), metres. */
  hx: number;
  hy: number;
  hz: number;
  age: number;
  /** Seconds it has lain still, and 1 -> 0 as it shrinks away at last. */
  still: number;
  fade: number;
  /** Seconds it will go on burning (0 = it is not on fire). */
  burn: number;
  /** Seconds before it blows up (0 = it will not, or already has), and whether it has: a burnt-out hulk is black and stays much longer. */
  fuse: number;
  burnt: boolean;
  /** The parts torn off it (see `PART`). */
  parts: number;
}

/** What goes with a thrown vehicle beyond its flight: the fuse to its explosion and the parts it has lost. */
export interface WreckExtra {
  fuse?: number;
  parts?: number;
}

const GRAVITY = 17;
/** Wrecks kept at once (the oldest go first), and how long one lies before it is cleared away. */
export const MAX_WRECKS = 80;
export const WRECK_LIFE = 90;
/** How long a burnt-out hulk lies in the road (s) before it is towed away. */
export const BURNT_LIFE = 300;
/** Where the middle of a car is above the ground it stands on (the models stand on their wheels, the origin at the road). */
export const CENTRE = 0.75;

const norm = (q: Wreck['q']): void => {
  const l = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  q.x /= l;
  q.y /= l;
  q.z /= l;
  q.w /= l;
};

/** The quaternion for a turn of `angle` about a unit axis. */
const turn = (ax: number, ay: number, az: number, angle: number): Wreck['q'] => {
  const s = Math.sin(angle / 2);
  return { x: ax * s, y: ay * s, z: az * s, w: Math.cos(angle / 2) };
};
const mul = (a: Wreck['q'], b: Wreck['q']): Wreck['q'] => ({
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
});
/** The rotation matrix rows of a quaternion that matter: where the body's own axes point in the world. */
const axes = (q: Wreck['q']) => ({
  // columns of the rotation matrix: the body's x, y and z axes in the world
  x: [1 - 2 * (q.y * q.y + q.z * q.z), 2 * (q.x * q.y + q.w * q.z), 2 * (q.x * q.z - q.w * q.y)],
  y: [2 * (q.x * q.y - q.w * q.z), 1 - 2 * (q.x * q.x + q.z * q.z), 2 * (q.y * q.z + q.w * q.x)],
  z: [2 * (q.x * q.z + q.w * q.y), 2 * (q.y * q.z - q.w * q.x), 1 - 2 * (q.x * q.x + q.y * q.y)],
});

/**
 * Cars, vans and buses that a blast has picked up. They are not on the road any more: this is plain ballistics (gravity, a bounce
 * and some friction at the ground, a tumble that dies away, and a settling onto whichever face is nearest to down), cheap enough
 * for a hundred. A wreck lies where it came down for `WRECK_LIFE` seconds, then shrinks away.
 */
export class Wrecks {
  readonly list: Wreck[] = [];
  /** Wrecks that have just blown up (the caller makes the fireball and the blast; see `Hazards.blast`). */
  readonly explosions: { x: number; y: number; z: number; kind: VehicleKind }[] = [];
  /** Whether a wreck at a spot may be cleared away without anyone seeing it go (set by the game; unset: always). While the player can see or is near a wreck it stays. */
  canVanish: ((x: number, y: number, z: number) => boolean) | null = null;
  private nextId = 0;

  private vanishable(w: Wreck): boolean {
    return !this.canVanish || this.canVanish(w.x, w.y, w.z);
  }

  /** Throws a vehicle that stood at (x, z) on ground at height `y`, facing `heading`, with a velocity and a spin. */
  launch(look: VehicleLook, x: number, y: number, z: number, heading: number, v: { x: number; y: number; z: number }, spin: { x: number; y: number; z: number }, burn = 0, extra: WreckExtra = {}): Wreck {
    const spec = VEHICLES[look.kind as VehicleKind];
    if (this.list.length >= MAX_WRECKS) {
      // room is made by taking the oldest that nobody can see go; if every one is in view they all stay (up to a hard limit)
      const i = this.list.findIndex((o) => this.vanishable(o));
      if (i >= 0) this.list.splice(i, 1);
      else if (this.list.length >= MAX_WRECKS + 40) this.list.shift();
    }
    const w: Wreck = {
      id: this.nextId++, look, x, y: y + CENTRE, z, vx: v.x, vy: v.y, vz: v.z, wx: spin.x, wy: spin.y, wz: spin.z,
      q: turn(0, 1, 0, -heading), hx: spec.len / 2, hy: 0.75, hz: spec.width / 2, age: 0, still: 0, fade: 1, burn, fuse: extra.fuse ?? 0, burnt: false, parts: extra.parts ?? 0,
    };
    this.list.push(w);
    return w;
  }

  /** The fuel lets go: the wreck hops, burns on as a black shell, and the explosion is noted for the caller to carry out. */
  private detonate(w: Wreck): void {
    w.fuse = 0;
    w.burnt = true;
    w.burn = Math.max(w.burn, 14);
    w.still = 0;
    w.vy += 5 + Math.random() * 3;
    w.wx += (Math.random() - 0.5) * 5;
    w.wz += (Math.random() - 0.5) * 5;
    w.parts |= 0b111111;
    this.explosions.push({ x: w.x, y: w.y, z: w.z, kind: w.look.kind as VehicleKind });
  }

  /**
   * The boxes the wrecks lying still fill in the road (world-aligned, from the body's own extent), for traffic and walkers to go round
   * and the police to treat as debris.
   */
  blockers(): Blocker[] {
    const out: Blocker[] = [];
    for (const w of this.list) {
      if (w.still <= 0.5 || w.fade < 1) continue;
      const a = axes(w.q);
      out.push({ x: w.x, z: w.z, hx: Math.abs(a.x[0]) * w.hx + Math.abs(a.y[0]) * w.hy + Math.abs(a.z[0]) * w.hz, hz: Math.abs(a.x[2]) * w.hx + Math.abs(a.y[2]) * w.hy + Math.abs(a.z[2]) * w.hz, c: 1, s: 0 });
    }
    return out;
  }

  /** How far the lowest point of the body hangs below its middle. */
  static low(w: Wreck): number {
    const a = axes(w.q);
    return Math.abs(a.x[1]) * w.hx + Math.abs(a.y[1]) * w.hy + Math.abs(a.z[1]) * w.hz;
  }

  /**
   * Advances `dt` seconds; `ground(x, z)` is the height of the surface they land on, and `wall(x, y, z)` (if given) says whether a
   * point is inside a building and which way is out of it (a wreck that runs into a building bounces off it, losing most of its speed).
   */
  step(dt: number, ground: (x: number, z: number) => number, wall?: (x: number, y: number, z: number) => { nx: number; nz: number } | null): void {
    if (dt <= 0) return;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const w = this.list[i];
      w.age += dt;
      if (w.burn > 0) w.burn = Math.max(0, w.burn - dt);
      if (w.fuse > 0) {
        w.fuse -= dt;
        if (w.fuse <= 0) this.detonate(w);
      }
      if (w.still > (w.burnt ? BURNT_LIFE : WRECK_LIFE) && this.vanishable(w)) w.fade -= dt / 3;
      if (w.fade <= 0) {
        this.list.splice(i, 1);
        continue;
      }
      const rest = w.still > 0.5;
      if (rest) {
        w.still += dt;
        continue;
      }
      w.vy -= GRAVITY * dt;
      const ox = w.x;
      const oz = w.z;
      w.x += w.vx * dt;
      w.y += w.vy * dt;
      w.z += w.vz * dt;
      const hit = wall?.(w.x, w.y, w.z);
      if (hit) {
        // into a building: back out the way it came, and send it away from the wall, with most of the speed gone
        w.x = ox;
        w.z = oz;
        const into = w.vx * hit.nx + w.vz * hit.nz;
        if (into < 0) {
          w.vx -= 1.3 * into * hit.nx;
          w.vz -= 1.3 * into * hit.nz;
        }
        w.vx *= 0.55;
        w.vz *= 0.55;
        w.wx += (Math.random() - 0.5) * 3;
        w.wz += (Math.random() - 0.5) * 3;
      }
      const spin = Math.hypot(w.wx, w.wy, w.wz);
      if (spin > 1e-4) {
        w.q = mul(turn(w.wx / spin, w.wy / spin, w.wz / spin, spin * dt), w.q);
        norm(w.q);
      }
      const g = ground(w.x, w.z);
      const low = Wrecks.low(w);
      if (w.y - low <= g) {
        w.y = g + low;
        if (w.vy < -2) {
          // a bounce: most of the speed is lost, it skips on, and the tumble slows
          w.vy *= -0.26;
          w.vx *= 0.72;
          w.vz *= 0.72;
          const k = 0.62;
          w.wx *= k;
          w.wy *= k;
          w.wz *= k;
        } else {
          // sliding along the ground
          w.vy = 0;
          const slide = Math.exp(-2.4 * dt);
          w.vx *= slide;
          w.vz *= slide;
          const roll = Math.exp(-3 * dt);
          w.wx *= roll;
          w.wy *= roll;
          w.wz *= roll;
          this.settle(w, dt);
          if (Math.hypot(w.vx, w.vz) < 0.4 && spin < 0.5) {
            w.still += dt;
            if (w.still > 0.5) w.still = 0.5 + 1e-6;
          } else w.still = 0;
        }
      } else w.still = 0;
    }
  }

  /** Lying on the ground it turns onto whichever of its faces is nearest to down (wheels, roof or a side), keeping the way it points. */
  private settle(w: Wreck, dt: number): void {
    const a = axes(w.q);
    // the body's axis most nearly vertical, and the way it points (up or down)
    const cands = [a.x, a.y, a.z].map((v) => ({ v, up: v[1] }));
    const best = cands.reduce((p, q) => (Math.abs(q.up) > Math.abs(p.up) ? q : p));
    const s = Math.sign(best.up) || 1;
    // rotate that axis to vertical: about the axis (ax, ay, az) x (0, 1, 0)
    const ax = best.v[0] * s;
    const ay = best.v[1] * s;
    const az = best.v[2] * s;
    const cx = az;
    const cz = -ax; // (a, b, c) x (0, 1, 0) = (-c, 0, a)... taken in the horizontal plane
    const sin = Math.hypot(cx, cz);
    if (sin < 1e-5) return;
    const angle = Math.atan2(sin, ay) * Math.min(1, 5 * dt);
    w.q = mul(turn(-cx / sin, 0, -cz / sin, angle), w.q);
    norm(w.q);
  }

  clear(): void {
    this.list.length = 0;
  }
}
