import { DAY_SECONDS } from './clock';
import { BlockerGrid, type Blocker, type Strike } from './collapse';
import { VEHICLES, type VehicleSpec } from './vehicles';
import type { Path } from './routing';
import type { Signals } from './signals';

/** Car length (m): the gap to the car ahead is measured from bumper to bumper. */
export const CAR_LEN = 4.4;
/** The vehicle a car is driven as when nothing says what it is. */
export const DEFAULT_SPEC: VehicleSpec = VEHICLES.sedan;
/** The car's axles are this far either side of its middle: it points along the line between them, so it swings round a curve. */
const HALF_BASE = 1.4;
/** m/s^2 */
const ACCEL = 2.8;
const COMFORT = 3.4;
const MAX_BRAKE = 7.5;
/** Seconds of following distance. */
const HEADWAY = 1.15;
/** The margin to a stop line (the gap a queue settles at and how fast a car swings round depend on the vehicle: see `VehicleSpec`). */
const LINE_GAP = 0.4;
/** Cars are filed in a hash of square cells this size (metres). */
const CELL = 8;
/** How far ahead a car looks for the car in front. */
const LOOK = 42;
/** Distances ahead along its route at which a car looks for people on the road. */
const AHEAD = [3, 6, 9, 12, 16, 21, 27, 34, 42];
/** How far a car pulls over (m) for a bus stop or a fare, and for an emergency vehicle, and how slowly it goes while one is near. */
export const KERB = 1.7;
const YIELD_OFF = 2.4;
const YIELD_SPEED = 3.5;
/** Samples along its route (metres from the car; negative is behind it) where a car looks for debris to go round, and how far it may swerve to do it. */
const SWERVE_AT = [-5, -2, 0, 3, 6, 9, 12, 16, 21, 27, 34];
const MAX_SWERVE = 2.2;
const BUCKETS = 8192;
/** The `jam` a frightened car shows when the road ahead leads into a disaster: more than the seconds after which the car's owner finds it another way. */
export const FRIGHT_JAM = 6;
/** How much faster than it cruises a frightened driver goes when fleeing, and how far (m/s) they will weave in the lane. */
const FLEE_SPEED = 1.45;
const WEAVE = 0.7;
/** The fastest a frightened car backs away, and the farthest. */
const REVERSE_SPEED = 2.6;
const REVERSE_MAX = 14;

const hash = (a: number, b: number): number => {
  const v = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

const cums = new WeakMap<Path, Float64Array>();
/** Distance along the path to each of its points (built once per path). */
function cumOf(path: Path): Float64Array {
  let c = cums.get(path);
  if (!c) {
    const n = path.pts.length / 2;
    c = new Float64Array(n);
    for (let i = 1; i < n; i++) c[i] = c[i - 1] + Math.hypot(path.pts[2 * i] - path.pts[2 * i - 2], path.pts[2 * i + 1] - path.pts[2 * i - 1]);
    cums.set(path, c);
  }
  return c;
}

/** Point `dist` along the path (clamped) and the heading of the segment there: pointAlong with a binary search, for paths of hundreds of points. */
function pointAt(path: Path, dist: number, out: Pose): void {
  const { pts } = path;
  const c = cumOf(path);
  const last = c.length - 1;
  if (last < 1) {
    out.x = pts[0];
    out.z = pts[1];
    return;
  }
  const d = Math.max(0, dist);
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (c[mid] <= d) lo = mid;
    else hi = mid;
  }
  const seg = c[lo + 1] - c[lo];
  const t = seg > 0 ? Math.min(1, (d - c[lo]) / seg) : 0;
  const dx = pts[2 * lo + 2] - pts[2 * lo];
  const dz = pts[2 * lo + 3] - pts[2 * lo + 1];
  out.x = pts[2 * lo] + dx * t;
  out.z = pts[2 * lo + 1] + dz * t;
  out.heading = Math.atan2(dz, dx);
}

/** Where a car is and which way it faces (centre of the car, heading as atan2(dz, dx)). */
export interface Pose {
  x: number;
  z: number;
  heading: number;
}

/** One car being driven: its place on its route, speed and the pose it was last drawn in. */
export interface Drive extends Pose {
  key: number;
  path: Path;
  /** Distance along the route and speed (m/s). */
  s: number;
  v: number;
  color: number;
  seen: number;
  /** True while it is standing still (at a light or in a queue). */
  stopped: boolean;
  /** The next signal and the next curve on its route (so each frame looks only at what is ahead). */
  gate: number;
  corner: number;
  /** What kind of vehicle it is (size and handling), the next stop point it has to serve, and seconds left of waiting at one. */
  spec: VehicleSpec;
  stopIdx: number;
  dwell: number;
  /** True while it stands at a stop point (a bus loading, a taxi taking a fare, a lorry delivering). */
  dwelling: boolean;
  /** True while an emergency vehicle is coming and the car is pulling over for it. */
  yielding: boolean;
  /** Sideways offset from its lane (it eases round debris), where it wants to be, and how far debris has shoved it. */
  off: number;
  want: number;
  sx: number;
  sz: number;
  /** 0..1 how battered it is by falling debris; a wreck (past 0.85) never moves again. */
  damage: number;
  /** The parts a blast has torn off it (see `PART`) and how scorched it is, 0..1. */
  parts: number;
  scorch: number;
  /** Where along its route it stops, if it is a car whose route ends (short of the end when the kerb at the end is taken). */
  stopAt: number;
  /** Seconds it has stood in front of debris or a roadblock it cannot get round (back to 0 once it is moving again): a car that has waited long enough finds another way. */
  jam: number;
  /** Held up for a reason that will pass (a red light, a stop, a queue behind a car that is held, someone crossing)? */
  held: boolean;
  /** Seconds of fright left (it is within a disaster's reach: it goes faster, ignores the lights, honks and swerves), seconds it keeps clear of the place, and the place. */
  fright: number;
  avoid: number;
  threat: { x: number; z: number; radius: number } | null;
  /** True while the road ahead leads into the danger: it brakes hard and wants another way. */
  turning: boolean;
  /** Seconds it has stood still in a fright with nowhere to go, how far it has backed up, and when it may next sound its horn (seconds on the fleet's clock). */
  still: number;
  backed: number;
  honkAt: number;
  /** Where along its route it holds, short of the danger (-1: nowhere in particular). */
  stopShort: number;
  /** Seconds it has stood still for no reason it can give (not held, not blocked): a vehicle that does so for long is stuck, and finds another way or is taken out of sight. */
  stall: number;
}

/** A car whose driver has had enough: got out and left it where it stood, with the door open. */
export interface Abandoned extends Pose {
  key: number;
  spec: VehicleSpec;
  color: number;
  /** What the driver ran from. */
  threat: { x: number; z: number; radius: number };
}

/** A car that has finished its trip: where it stopped (at the kerb), which way it faces, and what it is. The caller parks it. */
export interface Arrival extends Pose {
  key: number;
  spec: VehicleSpec;
  color: number;
}

/** What a car wants to do this frame. */
export interface Plan {
  /** Where on the route to start if this car is new. */
  from: number;
  /** Speed it cruises at on an open road (m/s). */
  cruise: number;
  color: number;
  /** A route that ends: the car stops at its end (otherwise the caller wraps it). */
  ends: boolean;
  /** The kind of vehicle: its length, how fast it goes, how hard it brakes and how much room it keeps (a standard car if left out). */
  spec?: VehicleSpec;
  /** Places to stop along the route, in order: distance along it and seconds to wait there (a bus stop, a fare, a delivery). */
  stops?: readonly { s: number; dwell: number }[];
  /** For a route that ends: the distance along it at which the car stops and parks (the end of the route if left out). */
  stopAt?: number;
  /** For a car leaving a parking place: where it stands. It starts there and eases across to its lane, instead of appearing in it. */
  start?: Pose;
}

/** What the car-following model needs to know about a vehicle. */
interface Handling {
  accel: number;
  comfort: number;
  brake: number;
  headway: number;
}

/** The speed a car may have at distance `s` along a path, given the curves ahead: slow at each one, braking early enough to be comfortable. */
export function curveLimit(path: Path, s: number, cruise: number, from = 0, comfort = COMFORT): number {
  let limit = cruise;
  const corners = path.corners ?? [];
  for (let i = from; i < corners.length; i++) {
    const c = corners[i];
    if (s > c.s1) continue;
    const gap = Math.max(0, c.s0 - s);
    limit = Math.min(limit, Math.sqrt(c.speed * c.speed + 2 * comfort * gap));
    if (c.s0 - s > 80) break;
  }
  return limit;
}

/** Intelligent-driver-model acceleration: free road up to `v0`, and braking for something `gap` metres ahead moving at `v - dv`. */
export function idm(v: number, v0: number, gap: number, dv: number, minGap: number, h: Handling = { accel: ACCEL, comfort: COMFORT, brake: MAX_BRAKE, headway: HEADWAY }): number {
  let a = h.accel * (1 - Math.pow(v / Math.max(v0, 0.1), 4));
  if (gap < 400) {
    const star = minGap + Math.max(0, v * h.headway + (v * dv) / (2 * Math.sqrt(h.accel * h.comfort)));
    a -= h.accel * (star / Math.max(gap, 0.05)) ** 2;
  }
  return Math.max(a, -h.brake);
}

const angleDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

/**
 * Every car on the road, driven with a car-following model: each car accelerates smoothly to its cruising speed, slows
 * for the curve ahead and takes it on a curved path, keeps a safe gap to the car in front in its lane (also when queuing),
 * brakes early enough to stop at the line for a red or yellow light it can stop for, and carries on through a junction it
 * is already in. Two sets of cars share it (the citizens' own and the through traffic), so they keep clear of each other too.
 * Call `begin` once a frame, `drive` for each car, then `end`.
 */
export class Fleet {
  /** Called with the place of a car that falling debris has just wrecked (it stays where it is, battered, for good). */
  wreckHook: ((x: number, z: number) => void) | null = null;
  /** Cars that have arrived since the caller last emptied this (it parks them). */
  readonly arrivals: Arrival[] = [];
  /** Where frightened drivers have sounded their horns, and the cars whose drivers got out and ran (the caller empties both). */
  readonly honks: { x: number; z: number }[] = [];
  readonly abandoned: Abandoned[] = [];
  private clock = 0;
  private readonly cars = new Map<number, Drive>();
  // last frame's poses (structure of arrays) in a hash of cells, for finding the car ahead
  private readonly head = new Int32Array(BUCKETS).fill(-1);
  private next = new Int32Array(1024);
  private sKey = new Int32Array(1024);
  private sX = new Float32Array(1024);
  private sZ = new Float32Array(1024);
  private sHeading = new Float32Array(1024);
  private sV = new Float32Array(1024);
  private sLen = new Float32Array(1024);
  private sWide = new Float32Array(1024);
  private sCount = 0;
  private leadGap = 0;
  private leadV = 0;
  private shut = false;
  /** Why the car being driven is held, as worked out for it: by a red light, by a queue that is itself held. */
  private lightStop = false;
  private leadHeld = false;
  private sHold = new Uint8Array(1024);
  // people on the roadway (last frame's), in the same kind of hash, for cars to stop for
  private readonly whead = new Int32Array(BUCKETS).fill(-1);
  private wnext = new Int32Array(256);
  private wX = new Float32Array(256);
  private wZ = new Float32Array(256);
  private wCount = 0;
  /** People per 64 m square, so a car far from anyone does not look for them. */
  private readonly wCoarse = new Int32Array(BUCKETS);
  private readonly look: Pose = { x: 0, z: 0, heading: 0 };
  /** Rubble and fallen pieces on the ground (set when they change), and things parked in the road for now (set every frame). */
  private readonly blocks = new BlockerGrid();
  private readonly parked = new BlockerGrid();
  /** Emergency vehicles with their sirens on: where they are, which way they face. */
  private emergency: { x: number; z: number; heading: number }[] = [];
  private dt = 0;
  private time = 0;
  private frame = 0;

  constructor(private readonly signals: () => Signals | null = () => null) {}

  /** `dt` game seconds since the last frame, `time` the game time in days (the signals run on it). */
  begin(dt: number, time: number): void {
    this.dt = dt;
    this.time = time;
    this.clock += dt;
    this.frame++;
  }

  /**
   * A disaster at (x, z): the drivers within its radius are frightened (for as long as `seconds`), and those within twice that keep clear of
   * it. A frightened driver brakes hard if the road ahead leads into it, then backs away or takes another road; one that is already clear
   * of it, or going away, drives faster, ignores the lights, honks and weaves, and still stops for anyone on the road. Emergency vehicles
   * are not frightened: they are not driven by the fleet, and they drive towards trouble. Returns how many cars were frightened.
   */
  frighten(a: { x: number; z: number; radius: number; power: number }): number {
    let n = 0;
    for (const d of this.cars.values()) {
      if (d.spec.kind === 'police' || d.spec.kind === 'firetruck' || d.damage > 0.85) continue;
      const dist = Math.hypot(d.x - a.x, d.z - a.z);
      if (dist > a.radius * 2) continue;
      // (the nearer of two disasters is the one it flees)
      if (!d.threat || dist < Math.hypot(d.x - d.threat.x, d.z - d.threat.z)) d.threat = { x: a.x, z: a.z, radius: a.radius };
      d.avoid = Math.max(d.avoid, 30 + 20 * a.power);
      if (dist < a.radius) {
        d.fright = Math.max(d.fright, 14 + 14 * a.power);
        n++;
      }
    }
    return n;
  }

  private bucket(cx: number, cz: number): number {
    return ((cx * 73856093) ^ (cz * 19349663)) & (BUCKETS - 1);
  }

  /** True when no car stands within `radius` (at most one cell) of the spot (for putting a new car on the road). */
  free(x: number, z: number, radius = 6.5, except = -1): boolean {
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    for (let a = -1; a <= 1; a++)
      for (let c = -1; c <= 1; c++)
        for (let j = this.head[this.bucket(cx + a, cz + c)]; j >= 0; j = this.next[j])
          if (this.sKey[j] !== except && Math.hypot(this.sX[j] - x, this.sZ[j] - z) < radius) return false;
    return true;
  }

  /** Tells the fleet where people are standing on the roadway (and lying, after a knock-down): cars stop for them. */
  setWalkers(): void {
    this.whead.fill(-1);
    this.wCoarse.fill(0);
    this.wCount = 0;
  }

  addWalker(x: number, z: number): void {
    const j = this.wCount++;
    if (j >= this.wnext.length) {
      const n = this.wnext.length * 2;
      const wn = new Int32Array(n);
      wn.set(this.wnext);
      this.wnext = wn;
      const wx = new Float32Array(n);
      wx.set(this.wX);
      this.wX = wx;
      const wz = new Float32Array(n);
      wz.set(this.wZ);
      this.wZ = wz;
    }
    this.wX[j] = x;
    this.wZ[j] = z;
    const b = this.bucket(Math.floor(x / CELL), Math.floor(z / CELL));
    this.wnext[j] = this.whead[b];
    this.whead[b] = j;
    this.wCoarse[this.bucket(Math.floor(x / 64), Math.floor(z / 64))]++;
  }

  /** Tells the fleet where debris lies on the ground: cars go round what is narrow, and stop for what they cannot get round. */
  setBlockers(list: readonly Blocker[]): void {
    this.blocks.set(list);
  }

  /** Vehicles standing in the road for a while (a fire engine at a fire): other cars go round them or wait. Call every frame they are there. */
  setParked(list: readonly Blocker[]): void {
    if (list.length === 0 && this.parked.count === 0) return;
    this.parked.set(list);
  }

  /** Emergency vehicles on the move with their sirens on: the cars near them pull over and slow down. */
  setEmergency(list: readonly { x: number; z: number; heading: number }[]): void {
    this.emergency = list.slice();
  }

  private blockerAt(x: number, z: number, margin: number): Blocker | null {
    return (this.blocks.count > 0 && this.blocks.near(x, z) ? this.blocks.at(x, z, margin) : null) ?? (this.parked.count > 0 ? this.parked.at(x, z, margin) : null);
  }

  /**
   * Falling debris hits cars: they are dented (and wrecked by something heavy), shoved the way it was going, and stopped. `ground`
   * is the height of the road, so a piece passing overhead does not count.
   */
  strike(s: Strike, ground: (x: number, z: number) => number): void {
    const c0x = Math.floor((s.x0 - 2.5) / CELL);
    const c1x = Math.floor((s.x1 + 2.5) / CELL);
    const c0z = Math.floor((s.z0 - 2.5) / CELL);
    const c1z = Math.floor((s.z1 + 2.5) / CELL);
    if ((c1x - c0x + 1) * (c1z - c0z + 1) > 400) return;
    const speed = Math.hypot(s.vx, s.vz) || 1;
    const hit = Math.min(1, s.energy / 4e5);
    for (let cx = c0x; cx <= c1x; cx++)
      for (let cz = c0z; cz <= c1z; cz++)
        for (let j = this.head[this.bucket(cx, cz)]; j >= 0; j = this.next[j]) {
          const d = this.cars.get(this.sKey[j]);
          if (!d || d.x < s.x0 - 2.2 || d.x > s.x1 + 2.2 || d.z < s.z0 - 2.2 || d.z > s.z1 + 2.2 || s.y0 > ground(d.x, d.z) + 2.1) continue;
          const was = d.damage;
          d.damage = Math.min(1, d.damage + hit);
          if (was <= 0.85 && d.damage > 0.85) this.wreckHook?.(d.x, d.z);
          d.sx = Math.max(-3, Math.min(3, d.sx + (s.vx / speed) * hit * 1.2));
          d.sz = Math.max(-3, Math.min(3, d.sz + (s.vz / speed) * hit * 1.2));
          d.v = hit > 0.15 ? 0 : d.v * 0.5;
        }
  }

  private peopleNear(x: number, z: number): boolean {
    const cx = Math.floor(x / 64);
    const cz = Math.floor(z / 64);
    for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) if (this.wCoarse[this.bucket(cx + a, cz + c)] > 0) return true;
    return false;
  }

  private personWithin(x: number, z: number, r: number): boolean {
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    for (let a = -1; a <= 1; a++)
      for (let c = -1; c <= 1; c++)
        for (let j = this.whead[this.bucket(cx + a, cz + c)]; j >= 0; j = this.wnext[j]) if ((this.wX[j] - x) ** 2 + (this.wZ[j] - z) ** 2 < r * r) return true;
    return false;
  }

  /** The moving car (if any) that a person at (x, z) is standing in: its speed and direction of travel. */
  hit(x: number, z: number): { speed: number; dx: number; dz: number } | null {
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    for (let a = -1; a <= 1; a++)
      for (let c = -1; c <= 1; c++)
        for (let j = this.head[this.bucket(cx + a, cz + c)]; j >= 0; j = this.next[j]) {
          if (this.sV[j] < 1.5) continue;
          const h = this.sHeading[j];
          const dx = x - this.sX[j];
          const dz = z - this.sZ[j];
          const fwd = dx * Math.cos(h) + dz * Math.sin(h);
          const lat = -dx * Math.sin(h) + dz * Math.cos(h);
          if (Math.abs(fwd) < this.sLen[j] / 2 + 0.15 && Math.abs(lat) < this.sWide[j] / 2 + 0.12) return { speed: this.sV[j], dx: Math.cos(h), dz: Math.sin(h) };
        }
    return null;
  }

  /** Finds the nearest car ahead in this car's lane (into leadGap: bumper gap, leadV: its speed); false if there is none. */
  private leader(d: Drive): boolean {
    const hx = Math.cos(d.heading);
    const hz = Math.sin(d.heading);
    // only the cells along a strip ahead of the car are looked at
    const x1 = d.x + hx * LOOK;
    const z1 = d.z + hz * LOOK;
    const c0x = Math.floor((Math.min(d.x, x1) - 2) / CELL);
    const c1x = Math.floor((Math.max(d.x, x1) + 2) / CELL);
    const c0z = Math.floor((Math.min(d.z, z1) - 2) / CELL);
    const c1z = Math.floor((Math.max(d.z, z1) + 2) / CELL);
    const mine = d.spec;
    const half = mine.len / 2;
    let found = false;
    let gap = Infinity;
    for (let cx = c0x; cx <= c1x; cx++)
      for (let cz = c0z; cz <= c1z; cz++)
        for (let j = this.head[this.bucket(cx, cz)]; j >= 0; j = this.next[j]) {
          if (this.sKey[j] === d.key) continue;
          const dx = this.sX[j] - d.x;
          const dz = this.sZ[j] - d.z;
          const ahead = dx * hx + dz * hz;
          if (ahead <= 0.2 || ahead > LOOK) continue;
          if (Math.abs(-dx * hz + dz * hx) > 0.85 + (mine.width + this.sWide[j]) / 4) continue; // another lane
          if (Math.abs(angleDiff(this.sHeading[j], d.heading)) > 0.9) continue; // going another way
          const bumper = ahead - half - this.sLen[j] / 2;
          if (bumper < gap) {
            gap = bumper;
            this.leadV = this.sV[j];
            this.leadHeld = this.sHold[j] === 1;
            found = true;
          }
        }
    // and people on the road ahead: a car stops for them (they are a point, and standing still). The road ahead is the route it
    // will follow, so a car about to turn across a crosswalk sees the people on it, not just whoever is straight in front.
    if (this.wCount > 0 && this.peopleNear(d.x, d.z)) {
      const p = this.look;
      for (const k of AHEAD) {
        if (k - half - 0.4 >= gap) break;
        pointAt(d.path, Math.min(d.path.len, d.s + k), p);
        if (this.personWithin(p.x, p.z, 1.75)) {
          gap = k - half - 0.4;
          this.leadV = 0;
          this.leadHeld = true; // (people cross, and move on)
          found = true;
          break;
        }
      }
    }
    // and debris on the road: a car swerves round what is narrow and stops for what is in the way for good
    d.want = 0;
    this.shut = false;
    this.leadHeld = false;
    if ((this.blocks.count > 0 && this.blocks.near(d.x, d.z)) || (this.parked.count > 0 && this.parked.near(d.x, d.z))) {
      const nx = -hz;
      const nz = hx;
      const p = this.look;
      const clear = mine.width / 2 + 0.1;
      for (const k of SWERVE_AT) {
        const at = d.s + k;
        if (at < 0 || at > d.path.len) continue;
        pointAt(d.path, at, p);
        const b = this.blockerAt(p.x, p.z, clear + 0.2);
        if (!b) continue;
        const side = (b.x - p.x) * nx + (b.z - p.z) * nz;
        const reach = Math.abs(nx * b.c + nz * b.s) * b.hx + Math.abs(-nx * b.s + nz * b.c) * b.hz;
        const o1 = side + reach + clear + 0.3;
        const o2 = side - reach - clear - 0.3;
        const o = Math.abs(o1) < Math.abs(o2) ? o1 : o2;
        if (Math.abs(o) <= MAX_SWERVE) {
          if (Math.abs(o) > Math.abs(d.want)) d.want = o;
        } else if (k > 0 && k - half - 0.6 < gap) {
          gap = k - half - 0.6;
          this.leadV = 0;
          found = true;
          this.shut = true;
        }
      }
    }
    // and an emergency vehicle coming up behind (or close by at a junction): pull over to the kerb and slow down
    d.yielding = false;
    for (const e of this.emergency) {
      const ex = e.x - d.x;
      const ez = e.z - d.z;
      const dist = Math.hypot(ex, ez);
      if (dist < 20 || (dist < 45 && Math.abs(angleDiff(e.heading, d.heading)) < 1.0 && ex * hx + ez * hz < 6)) d.yielding = true;
    }
    if (d.yielding) d.want = Math.max(d.want, YIELD_OFF);
    this.leadGap = gap;
    return found;
  }

  /** The stop line or the end of the route ahead that this car has to stop at, as a distance along the route, or null. */
  private obstacle(d: Drive, plan: Plan, ignoreSignals = false): number | null {
    let stop: number | null = plan.ends ? d.stopAt : null;
    const sig = this.signals();
    if (!sig || !sig.enabled || ignoreSignals) return stop;
    const gates = d.path.gates ?? [];
    while (d.gate < gates.length && gates[d.gate].stop < d.s - 0.3) d.gate++;
    for (let gi = d.gate; gi < gates.length; gi++) {
      const g = gates[gi];
      if (g.kind !== 'car') continue;
      const dist = g.stop - d.s;
      if (dist > d.v * d.v / (2 * d.spec.comfort) + 60) break;
      // the light as it will be when the car gets there (a car far back is not held for a red that will be green by then)
      const arrive = this.time + Math.max(0, dist) / Math.max(d.v, 4) / DAY_SECONDS;
      if (sig.nextGreen(g.node, g.group, arrive) <= arrive + 1e-9) break; // green on arrival: go (the next gate is further on)
      const canStop = dist >= (d.v * d.v) / (2 * d.spec.brake) - 0.5;
      const comfortably = dist >= (d.v * d.v) / (2 * d.spec.comfort);
      // too close to stop: already past the point of no return, so clear the junction instead of stopping in it
      if (!canStop || (!comfortably && sig.light(g.node, g.group, this.time) === 'yellow')) continue;
      stop = stop === null ? g.stop : Math.min(stop, g.stop);
      this.lightStop = true;
      break;
    }
    return stop;
  }

  /**
   * Drives a car one frame and writes where it is into `out`. A car new to the fleet is put at `plan.from` on the route, and
   * if there is no room for it there it waits (false: do not draw it). False too once a car that `plan.ends` has arrived.
   */
  drive(key: number, path: Path, plan: Plan, out: Pose): boolean {
    let d = this.cars.get(key);
    const was = d;
    if (!d || d.path !== path) {
      let at = Math.max(0, Math.min(path.len, plan.from));
      const kind = plan.spec ?? DEFAULT_SPEC;
      if (plan.start) {
        // pulling out of a parking place: it joins its route at the point nearest to where it stands
        let best = Infinity;
        for (let k = 0; k <= Math.min(path.len, 40); k += 2) {
          pointAt(path, k, out);
          const gap = Math.hypot(out.x - plan.start.x, out.z - plan.start.z);
          if (gap < best) {
            best = gap;
            at = k;
          }
        }
      }
      pointAt(path, at, out);
      // (a car pulling out of a parking place or turning round only needs its own lane clear, not a whole car length of road either side)
      if (!this.free(out.x, out.z, plan.start ? kind.len / 2 + 1.2 : kind.len + kind.gap, key)) return false;
      // a car first seen mid-route is already up to speed; one leaving its start (or its parking place) pulls away
      d = { key, path, s: at, v: plan.start ? (was ? was.v : 0) : at > 1 ? plan.cruise * kind.pace : 0, color: plan.color, seen: this.frame, stopped: false, gate: 0, corner: 0, spec: kind, stopIdx: 0, dwell: 0, dwelling: false, yielding: false, off: 0, want: 0, sx: 0, sz: 0, damage: was?.damage ?? 0, parts: was?.parts ?? 0, scorch: was?.scorch ?? 0, jam: 0, held: false, stall: 0, fright: was?.fright ?? 0, avoid: was?.avoid ?? 0, threat: was?.threat ?? null, turning: false, still: 0, backed: 0, honkAt: was?.honkAt ?? 0, stopShort: -1, x: out.x, z: out.z, heading: out.heading, stopAt: Math.max(1, Math.min(path.len, plan.stopAt ?? path.len)) };
      this.cars.set(key, d);
      this.pose(d, out);
      d.heading = out.heading;
      if (plan.start) {
        // (it starts where it stood, pointing the way it was parked, and swings round and across to its lane as it pulls away)
        d.off = Math.max(-9, Math.min(9, -(plan.start.x - out.x) * Math.sin(out.heading) + (plan.start.z - out.z) * Math.cos(out.heading)));
        d.heading = plan.start.heading;
        out.x = plan.start.x;
        out.z = plan.start.z;
      }
      d.x = out.x;
      d.z = out.z;
      this.file(d); // the next car to appear this frame sees this one there
    }
    d.seen = this.frame;
    d.color = plan.color;
    d.spec = plan.spec ?? DEFAULT_SPEC;
    const spec = d.spec;
    const total = this.dt;
    // a disaster near: the road ahead may lead into it (brake and find another way), or the car may be clear of it (go flat out away from it)
    let flee = false;
    let ignoreLights = false;
    d.turning = false;
    if (d.threat && (d.fright > 0 || d.avoid > 0)) {
      const T = d.threat;
      const dist = Math.hypot(d.x - T.x, d.z - T.z);
      // (once it is well clear of it the fright wears off quickly)
      d.fright = Math.max(0, d.fright - total * (dist > T.radius * 1.5 ? 3 : 1));
      d.avoid = Math.max(0, d.avoid - total);
      const zone = T.radius * 0.5;
      const p = this.look;
      for (let k = 6; k <= 140; k += 12) {
        pointAt(path, Math.min(path.len, d.s + k), p);
        const there = Math.hypot(p.x - T.x, p.z - T.z);
        if (there < zone && there < dist - 1) {
          d.turning = true;
          break;
        }
      }
      if (d.fright > 0) {
        ignoreLights = hash(d.key, 3) < 0.7;
        flee = !d.turning;
      }
      if (d.fright <= 0 && d.avoid <= 0) d.threat = null;
    } else d.threat = null;
    const cruise = plan.cruise * spec.pace * (flee ? FLEE_SPEED : 1);
    const handling: Handling = d.turning && d.fright > 0 ? { ...spec, comfort: spec.brake * 0.95 } : spec;
    const steps = Math.max(1, Math.ceil(total / 0.1));
    const dt = total / steps;
    const lead = this.leader(d);
    const leadGap = this.leadGap;
    const leadV = this.leadV;
    const leadHeld = this.leadHeld;
    this.lightStop = false;
    let stop = this.obstacle(d, plan, ignoreLights);
    if (d.turning) {
      // it will not drive into it: it stops short, well before the zone, and holds there (backing away moves the place back with it)
      const T = d.threat!;
      if (d.stopShort < 0)
        for (let k = 6; k <= 140; k += 6) {
          pointAt(path, Math.min(path.len, d.s + k), this.look);
          if (Math.hypot(this.look.x - T.x, this.look.z - T.z) < T.radius * 0.5) {
            d.stopShort = d.s + Math.max(0, k - 16);
            break;
          }
        }
      if (d.stopShort >= 0) stop = stop === null ? d.stopShort : Math.min(stop, d.stopShort);
    } else d.stopShort = -1;
    // weaving in the lane, as a frightened driver does
    if (flee) d.want = Math.max(-MAX_SWERVE, Math.min(MAX_SWERVE, d.want + WEAVE * Math.sin(this.clock * 2.3 + d.key)));
    // the next place it has to stop (a bus stop, a fare, a delivery): it pulls over to the kerb for it, and waits there a while
    const stops = plan.stops;
    while (stops && d.stopIdx < stops.length && stops[d.stopIdx].s < d.s - 1 && !d.dwelling) d.stopIdx++;
    const point = stops && d.stopIdx < stops.length ? stops[d.stopIdx] : null;
    if (point) {
      stop = stop === null ? point.s : Math.min(stop, point.s);
      if (d.dwelling || point.s - d.s < 18) d.want = Math.max(d.want, KERB);
    }
    // a car coming to the end of its trip pulls over to the kerb to park
    if (plan.ends && d.stopAt - d.s < 22 && d.damage <= 0.85) d.want = Math.max(d.want, KERB);
    const lineGap = LINE_GAP + (spec.len - CAR_LEN) / 2; // (the front bumper is what stops at the line)
    for (let i = 0; i < steps; i++) {
      const corners = path.corners;
      while (corners && d.corner < corners.length && corners[d.corner].s1 < d.s) d.corner++;
      let v0 = corners ? Math.min(cruise, curveLimit(path, d.s, cruise, d.corner, spec.comfort) * spec.corner) : cruise;
      if (d.yielding) v0 = Math.min(v0, YIELD_SPEED);
      let a = idm(d.v, v0, lead ? leadGap : Infinity, lead ? d.v - leadV : 0, spec.gap, handling);
      if (stop !== null) a = Math.min(a, idm(d.v, v0, Math.max(0.05, stop - d.s - lineGap), d.v, 0.3, handling));
      if (d.damage > 0.85 || d.dwelling) a = -spec.brake; // a wreck stays where it is, and so does a bus at its stop
      const v = Math.max(0, d.v + a * dt);
      d.s += ((d.v + v) / 2) * dt;
      d.v = v;
      if (stop !== null && d.s > stop) {
        d.s = stop;
        d.v = 0;
      }
      if (point && !d.dwelling && d.v < 0.3 && d.s >= point.s - lineGap - 0.8) {
        d.dwelling = true;
        d.dwell = point.dwell;
        d.v = 0;
      }
      if (d.dwelling) {
        d.dwell -= dt;
        if (d.dwell <= 0) {
          d.dwelling = false;
          d.stopIdx++;
        }
      }
    }
    if (!plan.ends && d.s >= path.len) {
      // the end of a looping route: back to its start when there is room, else wait at the end
      pointAt(path, 0, out);
      if (this.free(out.x, out.z, spec.len + spec.gap, key)) {
        d.s = 0;
        d.gate = 0;
        d.corner = 0;
        d.stopIdx = 0;
        d.v = 0;
        d.x = out.x;
        d.z = out.z;
        d.heading = out.heading;
      } else {
        d.s = path.len - 0.3;
        d.v = 0;
      }
    }
    d.stopped = d.v < 0.3;
    d.jam = this.shut && d.v < 0.5 ? d.jam + total : d.v > 1 ? 0 : d.jam;
    if (d.turning) {
      // the road ahead leads into the danger: its owner is told to find it another way (it goes round by another road, or turns round)
      if (d.v < 6) d.jam = Math.max(d.jam, FRIGHT_JAM);
    }
    if (d.turning && d.fright > 0) {
      d.still = d.v < 0.5 ? d.still + total : 0;
      // and meanwhile it leans on the horn, and (if there is room behind) backs away from it
      if (this.clock >= d.honkAt && this.honks.length < 30) {
        this.honks.push({ x: d.x, z: d.z });
        d.honkAt = this.clock + 1.2 + 2.4 * hash(d.key, Math.floor(this.clock));
      }
      if (d.still > 1.2 && d.backed < REVERSE_MAX && d.s > 2 && this.free(d.x - Math.cos(d.heading) * (spec.len / 2 + 3.5), d.z - Math.sin(d.heading) * (spec.len / 2 + 3.5), 3.2, d.key)) {
        const back = Math.min(d.s, REVERSE_SPEED * total);
        d.s -= back;
        d.stopShort = d.s;
        d.backed += back;
        d.gate = 0;
        d.corner = 0;
      }
      // a driver who has been stuck in front of it a while, close to it, gets out and runs (a citizen: the through traffic's drivers are nobody in particular, and stay in their cars)
      const T = d.threat!;
      if (d.key < 1_000_000 && d.still > 3 && Math.hypot(d.x - T.x, d.z - T.z) < 0.85 * T.radius && hash(d.key, 7) < 0.4) {
        this.abandoned.push({ key, x: d.x, z: d.z, heading: d.heading, spec: d.spec, color: d.color, threat: { ...T } });
        if (this.abandoned.length > 24) this.abandoned.shift();
        this.cars.delete(key);
        return false;
      }
    } else {
      d.still = 0;
      d.backed = 0;
      // a frightened driver at the wheel leans on the horn now and then even when the way is open, when something is in the way
      if (d.fright > 0 && this.clock >= d.honkAt && (d.held || (lead && leadGap < 12)) && this.honks.length < 30) {
        this.honks.push({ x: d.x, z: d.z });
        d.honkAt = this.clock + 1.5 + 2.5 * hash(d.key, Math.floor(this.clock));
      }
    }
    // held for a reason that will pass, or stuck for none: a vehicle that stands still unexplained for long needs another way
    d.held = d.v < 0.5 && (this.lightStop || (lead && leadHeld) || d.dwelling);
    d.stall = d.v < 0.3 && !d.held && !this.shut && d.damage <= 0.85 ? d.stall + total : 0;
    if (plan.ends && d.s >= d.stopAt - lineGap - 1.2 && d.v < 0.6) {
      // it has arrived: it stands where it stopped, at the kerb, and the caller parks it (it does not vanish)
      this.pose(d, out);
      this.arrivals.push({ key, x: out.x - Math.sin(out.heading) * d.off + d.sx, z: out.z + Math.cos(out.heading) * d.off + d.sz, heading: d.heading, spec: d.spec, color: d.color });
      if (this.arrivals.length > 64) this.arrivals.shift();
      this.cars.delete(key);
      return false;
    }
    this.pose(d, out);
    const along = out.heading; // (offsets to the side are measured across the route, whichever way the car is swinging)
    // swing round at a limited rate instead of snapping to the new direction
    const turn = angleDiff(out.heading, d.heading);
    const maxTurn = spec.turn * total;
    d.heading += Math.abs(turn) > maxTurn ? Math.sign(turn) * maxTurn : turn;
    out.heading = d.heading;
    // swerve round debris, and lie where it shoved the car (easing back, a little at a time)
    d.off += Math.max(-1.6 * total, Math.min(1.6 * total, d.want - d.off));
    for (const k of ['sx', 'sz'] as const) d[k] -= Math.sign(d[k]) * Math.min(Math.abs(d[k]), 0.25 * total);
    out.x += -Math.sin(along) * d.off + d.sx;
    out.z += Math.cos(along) * d.off + d.sz;
    d.x = out.x;
    d.z = out.z;
    return true;
  }

  /** The car's middle and the line between its axles, from its distance along the route. */
  private pose(d: Drive, out: Pose): void {
    const p = d.path;
    const base = d.spec.len * (HALF_BASE / CAR_LEN); // (the axles are about a third of the length either side of the middle)
    const a = Math.max(0, d.s - base);
    const b = Math.min(p.len, Math.max(d.s + base, a + 0.5));
    pointAt(p, a, out);
    const rx = out.x;
    const rz = out.z;
    pointAt(p, b, out);
    const hx = out.x - rx;
    const hz = out.z - rz;
    out.x = (out.x + rx) / 2;
    out.z = (out.z + rz) / 2;
    if (hx * hx + hz * hz > 1e-6) out.heading = Math.atan2(hz, hx);
  }

  /** Cars that were not driven this frame (their owner has finished the trip), so the caller can see them to the end of the road. */
  leftovers(): Drive[] {
    const out: Drive[] = [];
    for (const d of this.cars.values()) if (d.seen !== this.frame) out.push(d);
    return out;
  }

  /** A car in the fleet, for its distance along the route. */
  get(key: number): Drive | undefined {
    return this.cars.get(key);
  }

  drop(key: number): void {
    this.cars.delete(key);
  }

  /** Gives a car in the fleet another key: it goes on driving where it is, on the route it is on. */
  rekey(from: number, to: number): void {
    const d = this.cars.get(from);
    if (!d) return;
    this.cars.delete(from);
    d.key = to;
    this.cars.set(to, d);
  }

  /** The cars the fleet is driving now within `r` metres of a point (a blast picks them up). */
  near(x: number, z: number, r: number): Drive[] {
    const out: Drive[] = [];
    for (const d of this.cars.values()) if (Math.hypot(d.x - x, d.z - z) <= r) out.push(d);
    return out;
  }

  get count(): number {
    return this.cars.size;
  }

  /** Files this frame's poses for the next frame's following checks. */
  end(): void {
    this.head.fill(-1);
    this.sCount = 0;
    for (const d of this.cars.values()) {
      if (this.frame - d.seen > 240) {
        this.cars.delete(d.key); // gone (out of view for a long time)
        continue;
      }
      if (d.seen === this.frame) this.file(d);
    }
  }

  private file(d: Drive): void {
    const j = this.sCount++;
    if (j >= this.next.length) this.grow();
    this.sKey[j] = d.key;
    this.sX[j] = d.x;
    this.sZ[j] = d.z;
    this.sHeading[j] = d.heading;
    this.sV[j] = d.v;
    this.sLen[j] = d.spec.len;
    this.sWide[j] = d.spec.width;
    this.sHold[j] = d.held ? 1 : 0;
    const b = this.bucket(Math.floor(d.x / CELL), Math.floor(d.z / CELL));
    this.next[j] = this.head[b];
    this.head[b] = j;
  }

  private grow(): void {
    const n = this.next.length * 2;
    const widen = <T extends Int32Array | Float32Array>(a: T): T => {
      const b = new (a.constructor as new (n: number) => T)(n);
      b.set(a);
      return b;
    };
    this.next = widen(this.next);
    this.sKey = widen(this.sKey);
    this.sX = widen(this.sX);
    this.sZ = widen(this.sZ);
    this.sHeading = widen(this.sHeading);
    this.sV = widen(this.sV);
    this.sLen = widen(this.sLen);
    this.sWide = widen(this.sWide);
    const hold = new Uint8Array(n);
    hold.set(this.sHold);
    this.sHold = hold;
  }
}
