import type { Strike } from './collapse';
import { VEHICLES, type VehicleLook } from './vehicles';

/** A car standing at the kerb or in a lot: part of the scenery, or a citizen's own car that has been driven there. */
export interface ParkedCar {
  id: number;
  /** The citizen whose car it is, or -1 for one that was always there. */
  owner: number;
  x: number;
  z: number;
  /** Which way it faces: atan2(dz, dx) like every heading. */
  heading: number;
  look: VehicleLook;
  /** 0..1: how battered (dented and darkened; a wreck past `WRECK`). */
  damage: number;
  /** Seconds it has stood in a fire. */
  heat: number;
  /** The parts a blast has torn off it (see `PART`). */
  parts?: number;
  /** Its driver left it in a hurry and the door stands open. */
  doorOpen?: boolean;
  /** Where a scenery car stands (so one that is destroyed is not put back when the street is rebuilt), or ''. */
  spot: string;
}

/** Damage past which a car is a wreck. */
export const WRECK = 0.85;
/** Cars of citizens kept parked at once (past it the oldest, then the farthest from the camera, are given up). */
export const MAX_OWNED = 600;
const CELL = 12;
/** Seconds in a fire after which a car is burnt out. */
const BURN_OUT = 5;

const cellOf = (x: number, z: number): number => Math.floor(x / CELL) * 100003 + Math.floor(z / CELL);

/** Whether two cars (rectangles `len` by `width` metres, centred at (x, z), facing `h`) overlap, with `margin` to spare. */
export function overlaps(ax: number, az: number, ah: number, al: number, aw: number, bx: number, bz: number, bh: number, bl: number, bw: number, margin = 0.15): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const axes = [ah, bh, ah + Math.PI / 2, bh + Math.PI / 2];
  for (const t of axes) {
    const ux = Math.cos(t);
    const uz = Math.sin(t);
    const reach = (len: number, wid: number, h: number) => (len / 2) * Math.abs(Math.cos(h) * ux + Math.sin(h) * uz) + (wid / 2) * Math.abs(-Math.sin(h) * ux + Math.cos(h) * uz);
    if (Math.abs(dx * ux + dz * uz) > reach(al, aw, ah) + reach(bl, bw, bh) + margin) return false;
  }
  return true;
}

/**
 * Every car standing still outside: the scenery cars along the kerbs and in the lots, and the cars citizens have driven there
 * (a driver's car parks where the trip ended, and pulls out when its owner next drives). They are real: falling debris dents and
 * wrecks them, a fire burns them out, and a blast picks them up (see `main.ts`), where they used to be painted-on props.
 */
export class ParkedCars {
  /** Whether a car at a spot may be given up without anyone seeing it go (set by the game; unset: always). */
  canVanish: ((x: number, y: number, z: number) => boolean) | null = null;

  private readonly cars = new Map<number, ParkedCar>();
  private readonly cells = new Map<number, Set<ParkedCar>>();
  private readonly ofOwner = new Map<number, ParkedCar>();
  private readonly owned: ParkedCar[] = [];
  private readonly scenery = new Map<string, ParkedCar>();
  /** Scenery spots whose car was destroyed or taken away: not put back. */
  private readonly gone = new Set<string>();
  private nextId = 0;
  /** Called when a car has been wrecked by debris or fire (it stands there, battered, and may burn). */
  wreckHook: ((car: ParkedCar) => void) | null = null;

  get count(): number {
    return this.cars.size;
  }

  /** All the cars (for drawing). */
  all(): IterableIterator<ParkedCar> {
    return this.cars.values();
  }

  get(id: number): ParkedCar | undefined {
    return this.cars.get(id);
  }

  /** The parked car of a citizen, if they have left one somewhere. */
  carOf(owner: number): ParkedCar | undefined {
    return this.ofOwner.get(owner);
  }

  /** The cars within `r` metres of a point. */
  near(x: number, z: number, r: number): ParkedCar[] {
    const out: ParkedCar[] = [];
    const c0 = Math.floor((x - r) / CELL);
    const c1 = Math.floor((x + r) / CELL);
    const d0 = Math.floor((z - r) / CELL);
    const d1 = Math.floor((z + r) / CELL);
    for (let cx = c0; cx <= c1; cx++)
      for (let cz = d0; cz <= d1; cz++) {
        const cell = this.cells.get(cx * 100003 + cz);
        if (cell) for (const c of cell) if (Math.hypot(c.x - x, c.z - z) <= r) out.push(c);
      }
    return out;
  }

  /** True when a car of this size could stand at the spot without touching a parked one (`except` is a car to ignore). */
  free(x: number, z: number, heading: number, len: number, width: number, except = -1): boolean {
    for (const c of this.near(x, z, len + 6)) {
      if (c.id === except) continue;
      const spec = VEHICLES[c.look.kind] ?? VEHICLES.sedan;
      if (overlaps(x, z, heading, len, width, c.x, c.z, c.heading, spec.len, spec.width)) return false;
    }
    return true;
  }

  /**
   * Parks a car. A citizen's car replaces the one that citizen had parked before. Returns null (and parks nothing) when the spot is
   * taken, unless `force` is set.
   */
  add(car: { owner?: number; x: number; z: number; heading: number; look: VehicleLook; spot?: string; damage?: number }, force = false): ParkedCar | null {
    const spec = VEHICLES[car.look.kind] ?? VEHICLES.sedan;
    const owner = car.owner ?? -1;
    const old = owner >= 0 ? this.ofOwner.get(owner) : undefined;
    if (!force && !this.free(car.x, car.z, car.heading, spec.len, spec.width, old?.id)) return null;
    if (old) this.remove(old.id);
    const p: ParkedCar = { id: this.nextId++, owner, x: car.x, z: car.z, heading: car.heading, look: car.look, damage: car.damage ?? 0, heat: 0, spot: car.spot ?? '' };
    this.cars.set(p.id, p);
    const key = cellOf(p.x, p.z);
    let cell = this.cells.get(key);
    if (!cell) this.cells.set(key, (cell = new Set()));
    cell.add(p);
    if (owner >= 0) {
      this.ofOwner.set(owner, p);
      this.owned.push(p);
      if (this.owned.length > MAX_OWNED) {
        // the oldest that nobody can see go; if every one is in view they stay for now (up to a hard limit)
        const gone = this.owned.find((o) => !this.canVanish || this.canVanish(o.x, 0, o.z));
        if (gone) this.remove(gone.id);
        else if (this.owned.length > MAX_OWNED + 100) this.remove(this.owned[0].id);
      }
    }
    if (p.spot) this.scenery.set(p.spot, p);
    return p;
  }

  /** Takes a car away (driven off, flung by a blast, or destroyed): a scenery car is not put back. */
  remove(id: number): void {
    const p = this.cars.get(id);
    if (!p) return;
    this.cars.delete(id);
    this.cells.get(cellOf(p.x, p.z))?.delete(p);
    if (p.owner >= 0) {
      if (this.ofOwner.get(p.owner) === p) this.ofOwner.delete(p.owner);
      const i = this.owned.indexOf(p);
      if (i >= 0) this.owned.splice(i, 1);
    }
    if (p.spot) {
      this.scenery.delete(p.spot);
      this.gone.add(p.spot);
    }
  }

  /** Moves a car a little (a shove from falling debris), keeping it filed in the right cell. */
  private shove(p: ParkedCar, dx: number, dz: number): void {
    const before = cellOf(p.x, p.z);
    p.x += dx;
    p.z += dz;
    const after = cellOf(p.x, p.z);
    if (before === after) return;
    this.cells.get(before)?.delete(p);
    let cell = this.cells.get(after);
    if (!cell) this.cells.set(after, (cell = new Set()));
    cell.add(p);
  }

  /**
   * The scenery cars of the street (`spots`: where each stands, which way it faces, what it is, and a key for the place): the ones not
   * there yet are put out, the ones whose place is no longer part of the street (a road was moved, a crater dug) are taken away, and
   * those that were destroyed stay destroyed. Citizens' cars are not touched.
   */
  syncScenery(spots: readonly { key: string; x: number; z: number; heading: number; look: VehicleLook }[]): void {
    const keep = new Set<string>();
    for (const s of spots) {
      keep.add(s.key);
      if (this.scenery.has(s.key) || this.gone.has(s.key)) continue;
      this.add({ x: s.x, z: s.z, heading: s.heading, look: s.look, spot: s.key }, true);
    }
    // (one whose place is gone is taken away when no one is looking; if they are, it is left until the next time)
    for (const [key, car] of [...this.scenery]) if (!keep.has(key) && (!this.canVanish || this.canVanish(car.x, 0, car.z))) this.removeQuietly(car);
  }

  /** Takes a scenery car away without remembering it as destroyed (its place is no longer in the street). */
  private removeQuietly(p: ParkedCar): void {
    this.remove(p.id);
    this.gone.delete(p.spot);
  }

  /**
   * Falling debris hits the cars it passes over: they are dented, shoved the way it was going, and wrecked by something heavy.
   * `ground` is the height of the road under a car (a piece high above does not count).
   */
  strike(s: Strike, ground: (x: number, z: number) => number): void {
    const cx = (s.x0 + s.x1) / 2;
    const cz = (s.z0 + s.z1) / 2;
    const r = Math.hypot(s.x1 - s.x0, s.z1 - s.z0) / 2 + 4;
    if (r > 160) return;
    const speed = Math.hypot(s.vx, s.vz) || 1;
    const hit = Math.min(1, s.energy / 4e5);
    for (const c of this.near(cx, cz, r)) {
      if (c.x < s.x0 - 2.4 || c.x > s.x1 + 2.4 || c.z < s.z0 - 2.4 || c.z > s.z1 + 2.4 || s.y0 > ground(c.x, c.z) + 2.1) continue;
      const was = c.damage;
      c.damage = Math.min(1, c.damage + hit);
      this.shove(c, (s.vx / speed) * hit * 1.2, (s.vz / speed) * hit * 1.2);
      if (was <= WRECK && c.damage > WRECK) this.wreckHook?.(c);
    }
  }

  /** Cars standing in a burning fire (`fires`: where, how wide, how fierce) cook, and are burnt out after a few seconds. `dt` in seconds. */
  scorch(fires: readonly { x: number; z: number; radius: number; heat: number }[], dt: number): void {
    for (const f of fires) {
      if (f.heat < 0.5) continue;
      for (const c of this.near(f.x, f.z, f.radius + 3)) {
        c.heat += dt * f.heat;
        if (c.heat > BURN_OUT && c.damage <= WRECK) {
          c.damage = 1;
          this.wreckHook?.(c);
        }
      }
    }
  }

  /** Gives up the parked cars of citizens beyond the limit, farthest from (x, z) first. */
  trim(x: number, z: number, keep = MAX_OWNED): void {
    if (this.owned.length <= keep) return;
    const far = [...this.owned].sort((a, b) => Math.hypot(b.x - x, b.z - z) - Math.hypot(a.x - x, a.z - z));
    for (const c of far.slice(0, this.owned.length - keep)) this.remove(c.id);
  }

  clear(): void {
    this.cars.clear();
    this.cells.clear();
    this.ofOwner.clear();
    this.owned.length = 0;
    this.scenery.clear();
    this.gone.clear();
  }
}
