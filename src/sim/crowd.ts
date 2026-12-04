/** A person on foot for one frame: where their route puts them now (x, z), which way they face, and whether they can be nudged. */
export interface Person {
  key: number;
  x: number;
  z: number;
  heading: number;
  /** A person who is being steered by the player stays put; the others walk round them. */
  fixed?: boolean;
}

/** Closest two bodies may be: about one body width (shoulder to shoulder). */
export const BODY = 0.6;
/** Neighbours further than this are ignored. */
const REACH = 1.4;
/** The most a walker is pushed off their route: sideways (so they stay on the sidewalk they were on), and forward or back along it (in single file). */
const MAX_SIDE = 1.1;
const MAX_BACK = 3.2;
const MAX_FORWARD = 0.8;
/** Fastest sideways drift, metres per second. */
const DRIFT = 1.5;
const BUCKETS = 8192;

/**
 * Keeps walkers from merging into each other. Routes are fixed lines, so this works as a soft layer over them: every frame
 * each walker is given a small offset from their route, pushed away from anyone closer than a body width, steered round
 * (towards their right) anyone about to be walked into, and held back by a step behind someone slow directly ahead; when
 * nobody is near, the offset eases back to zero and they rejoin their route. The offset is capped, and `blocked` (true
 * where people may not stand, e.g. on the roadway) stops it carrying anyone off the sidewalk.
 */
export class Crowd {
  private readonly off = new Map<number, { x: number; z: number; seen: number }>();
  private readonly head = new Int32Array(BUCKETS);
  private next = new Int32Array(1024);
  private rawX = new Float64Array(1024);
  private rawZ = new Float64Array(1024);
  private frame = 0;

  constructor(private readonly blocked: (x: number, z: number) => boolean = () => false) {}

  private bucket(cx: number, cz: number): number {
    return ((cx * 73856093) ^ (cz * 19349663)) & (BUCKETS - 1);
  }

  /** Moves the people in `people` (x and z, in place) to where they really stand. `dt` is real seconds. */
  resolve(dt: number, people: readonly Person[]): void {
    const n = people.length;
    this.frame++;
    if (n > this.next.length) {
      this.next = new Int32Array(n * 2);
      this.rawX = new Float64Array(n * 2);
      this.rawZ = new Float64Array(n * 2);
    }
    const step = Math.min(dt, 0.1);
    const cell = REACH;
    // where everyone stands now: their route point plus last frame's offset
    this.head.fill(-1);
    const offs: { x: number; z: number; seen: number }[] = [];
    for (let i = 0; i < n; i++) {
      const p = people[i];
      let o = this.off.get(p.key);
      if (!o) this.off.set(p.key, (o = { x: 0, z: 0, seen: 0 }));
      o.seen = this.frame;
      offs.push(o);
      this.rawX[i] = p.x;
      this.rawZ[i] = p.z;
      p.x += o.x;
      p.z += o.z;
      const b = this.bucket(Math.floor(p.x / cell), Math.floor(p.z / cell));
      this.next[i] = this.head[b];
      this.head[b] = i;
    }
    for (let i = 0; i < n; i++) {
      const p = people[i];
      if (p.fixed) {
        offs[i].x = 0;
        offs[i].z = 0;
        continue;
      }
      const hx = Math.cos(p.heading);
      const hz = Math.sin(p.heading);
      const rx = -hz; // to their right
      const rz = hx;
      let fx = 0;
      let fz = 0;
      const cx = Math.floor(p.x / cell);
      const cz = Math.floor(p.z / cell);
      for (let a = -1; a <= 1; a++)
        for (let c = -1; c <= 1; c++)
          for (let j = this.head[this.bucket(cx + a, cz + c)]; j >= 0; j = this.next[j]) {
            if (j === i) continue;
            const q = people[j];
            let dx = p.x - q.x;
            let dz = p.z - q.z;
            let d = Math.hypot(dx, dz);
            if (d >= REACH) continue;
            if (d < 1e-3) {
              // exactly on top of each other: split sideways, the lower key to the left
              dx = rx * (p.key < q.key ? -1 : 1);
              dz = rz * (p.key < q.key ? -1 : 1);
              d = 1;
            } else {
              dx /= d;
              dz /= d;
            }
            const gap = Math.hypot(p.x - q.x, p.z - q.z);
            if (gap < BODY) {
              const push = ((BODY - gap) / BODY) * 3;
              fx += dx * push;
              fz += dz * push;
              // two heading the same way on the same line fall into single file: the higher number drops in behind
              if (Math.cos(p.heading - q.heading) > 0.3 && Math.abs(dx * rx + dz * rz) * gap < BODY * 0.7) {
                const k = p.key > q.key ? -1 : 1;
                fx += hx * k * push * 1.3;
                fz += hz * k * push * 1.3;
              }
            }
            // someone in the way ahead: step aside (to the right by default), or hold back behind a slow walker
            const ahead = -(dx * hx + dz * hz) * gap; // distance of q in front of p along p's heading
            const side = -(dx * rx + dz * rz) * gap; // q's position to p's right (+) or left (-)
            if (ahead > 0 && ahead < REACH && Math.abs(side) < BODY) {
              const s = Math.abs(side) < 0.12 ? 1 : side > 0 ? -1 : 1;
              const w = (1 - ahead / REACH) * 1.2;
              fx += rx * s * w;
              fz += rz * s * w;
              const same = Math.cos(p.heading - q.heading);
              if (ahead < BODY * 1.15 && same > 0.3 && Math.abs(side) < 0.4) {
                fx -= hx * (BODY * 1.15 - ahead) * 2.5;
                fz -= hz * (BODY * 1.15 - ahead) * 2.5;
              }
            }
          }
      const o = offs[i];
      const fl = Math.hypot(fx, fz);
      const vmax = Math.min(DRIFT, fl);
      let nx = o.x;
      let nz = o.z;
      if (fl > 1e-6) {
        nx += (fx / fl) * vmax * step;
        nz += (fz / fl) * vmax * step;
      }
      const relax = 1 - Math.exp(-step * (fl > 0.05 ? 0.25 : 1.2)); // drift back to the route once it is clear
      nx -= nx * relax;
      nz -= nz * relax;
      const lon = Math.min(MAX_FORWARD, Math.max(-MAX_BACK, nx * hx + nz * hz));
      const lat = Math.min(MAX_SIDE, Math.max(-MAX_SIDE, nx * rx + nz * rz));
      nx = hx * lon + rx * lat;
      nz = hz * lon + rz * lat;
      // never off the walkable ground: if the pushed spot is forbidden (and the route point is not), ease back
      const bx = this.rawX[i];
      const bz = this.rawZ[i];
      if ((nx !== 0 || nz !== 0) && this.blocked(bx + nx, bz + nz) && !this.blocked(bx, bz)) {
        nx *= 0.4;
        nz *= 0.4;
        if (this.blocked(bx + nx, bz + nz)) nx = nz = 0;
      }
      o.x = nx;
      o.z = nz;
    }
    // the result: positions already include the old offset; replace it with the new one
    for (let i = 0; i < n; i++) {
      people[i].x = this.rawX[i] + offs[i].x;
      people[i].z = this.rawZ[i] + offs[i].z;
    }
    if (this.frame % 240 === 0) for (const [k, o] of this.off) if (this.frame - o.seen > 120) this.off.delete(k);
  }
}
