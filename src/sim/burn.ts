import type { Collapses } from './collapse';
import type { Chunk } from './debris';
import { pointRectDist } from './geom';
import type { CityGrowth } from './growth';
import type { Hazards } from './hazards';
import { makeRng, type Rng } from './rng';
import type { Wrecks } from './wrecks';

/** Something burning that is not a building or a fire on the ground: a wrecked car or a piece of furniture from a broken room. */
export interface Torch {
  x: number;
  y: number;
  z: number;
  /** 0..1: how fiercely (it dies down at the end). */
  heat: number;
  /** About how big a fire it is (metres across). */
  size: number;
  kind: 'car' | 'furniture';
}

/** Seconds a piece of furniture burns, and a wrecked car. */
const FURNITURE_BURN: [number, number] = [14, 26];
const CAR_BURN: [number, number] = [30, 60];
/** How near (metres, beyond a fire's own edge) something must be to a fire to be in danger from it, and from a burning car or chair. */
const FIRE_REACH = 2.5;
const CAR_REACH = 5;
const CHAIR_REACH = 1.8;
/** Chance per second of catching, for something right beside a fire (it does not happen all at once: it spreads slowly). */
const CATCH_RATE = 0.07;
/** Chance per second that a burning thing right against a building sets it alight. */
const BUILDING_RATE = 0.025;
/** The spread is worked out this often (seconds). */
const EVERY = 0.25;
const SOOT = 0x1d1a18;

const darken = (c: number, k: number): number => {
  const ch = (sh: number) => Math.round(((c >> sh) & 255) * (1 - k) + ((SOOT >> sh) & 255) * k);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
};

/**
 * What a fire does to the loose things round it. A fire on a building or on the ground (see `Hazards`) lights the furniture thrown out
 * of broken rooms and the wrecked cars that lie within a couple of metres of it, slowly and by chance; a burning car or chair
 * lights its neighbours in turn, and can light a building it is up against. Furniture burns for 15-25 seconds and is left charred,
 * a car for 30-60; rain slows the spread and puts things out sooner. It runs in real seconds, like the wreckage it burns.
 */
export class Burn {
  /** Furniture on fire, and the seconds it has left. */
  readonly furniture = new Map<Chunk, { left: number; total: number; color: number }>();
  /** Cars wrecked in the road by falling debris that are on fire where they stand, and the seconds they have left. */
  readonly crashed: { x: number; y: number; z: number; left: number }[] = [];
  private readonly charred = new WeakSet<Chunk>();
  private readonly rng: Rng;
  private clock = 0;

  constructor(
    private readonly hazards: Hazards,
    private readonly wrecks: Wrecks,
    private readonly collapses: Collapses,
    private readonly growth: CityGrowth,
    seed: string | number,
  ) {
    this.rng = makeRng(seed, 'burn');
  }

  /** Sets a wrecked car alight. */
  igniteCar(w: Wrecks['list'][number]): void {
    if (w.burn <= 0) w.burn = this.rng.range(...CAR_BURN);
  }

  /** Sets a piece of furniture alight (it is left charred, and not lit again). */
  igniteFurniture(c: Chunk): void {
    if (c.kind !== 'furniture' || this.furniture.has(c) || this.charred.has(c)) return;
    const total = this.rng.range(...FURNITURE_BURN);
    this.furniture.set(c, { left: total, total, color: c.color });
  }

  /** A car that falling debris has just wrecked in the road: it catches fire about half the time. */
  igniteCrashed(x: number, y: number, z: number): void {
    if (this.crashed.length < 12 && this.rng.chance(0.5)) this.crashed.push({ x, y, z, left: this.rng.range(...CAR_BURN) });
  }

  /** How many things are burning that are not fires of the hazards (cars and furniture). */
  get burning(): number {
    return this.furniture.size + this.crashed.length + this.wrecks.list.filter((w) => w.burn > 0).length;
  }

  /** Advances `dt` real seconds; `rain` is 0..1. */
  step(dt: number, rain = 0): void {
    if (dt <= 0) return;
    // furniture burns down, charring as it goes; rain and a spray of water cut it short
    for (const [c, f] of this.furniture) {
      f.left -= dt * (1 + 2 * rain);
      const gone = !this.collapses.debris.chunks.includes(c);
      c.color = darken(f.color, Math.min(1, 1 - f.left / f.total) * 0.85);
      if (f.left <= 0 || gone) {
        this.furniture.delete(c);
        this.charred.add(c);
      }
    }
    for (let i = this.crashed.length - 1; i >= 0; i--) {
      this.crashed[i].left -= dt * (1 + 3 * rain);
      if (this.crashed[i].left <= 0) this.crashed.splice(i, 1);
    }
    for (const w of this.wrecks.list) if (w.burn > 0 && rain > 0.3) w.burn = Math.max(0, w.burn - dt * rain * 2);
    this.clock += dt;
    if (this.clock < EVERY) return;
    const span = this.clock;
    this.clock = 0;
    this.spread(span, rain);
  }

  private spread(dt: number, rain: number): void {
    const p = (k: number) => 1 - Math.exp(-CATCH_RATE * k * dt * (1 - 0.85 * rain));
    // things that can burn, and what is burning
    const cars = this.wrecks.list.filter((w) => w.fade >= 1);
    const burningCars: { x: number; z: number }[] = [...cars.filter((w) => w.burn > 0), ...this.crashed];
    const chairs = [...this.furniture.keys()];
    const fires = this.hazards.fires.filter((f) => f.phase === 'burning' && f.heat >= 0.5);
    if (fires.length + burningCars.length + chairs.length === 0) return;
    const near = (x: number, z: number): number => {
      // the fiercest thing within reach of a point
      let k = 0;
      for (const f of fires) if (Math.hypot(f.x - x, f.z - z) < f.radius + FIRE_REACH) k = Math.max(k, f.heat);
      for (const w of burningCars) if (Math.hypot(w.x - x, w.z - z) < CAR_REACH) k = Math.max(k, 0.8);
      for (const c of chairs) if (Math.hypot(c.body.position.x - x, c.body.position.z - z) < CHAIR_REACH) k = Math.max(k, 0.6);
      return k;
    };
    for (const w of cars) if (w.burn <= 0 && w.age > 1.5) {
      const k = near(w.x, w.z);
      if (k > 0 && this.rng.chance(p(k))) this.igniteCar(w);
    }
    for (const c of this.collapses.debris.chunks) {
      if (c.kind !== 'furniture' || c.state === 'held' || this.furniture.has(c) || this.charred.has(c)) continue;
      const k = near(c.body.position.x, c.body.position.z);
      if (k > 0 && this.rng.chance(p(k))) this.igniteFurniture(c);
    }
    // a burning car or chair right against a building can set it alight
    if (burningCars.length + chairs.length > 0 && rain < 0.7) {
      const spots = [...burningCars.map((w) => ({ x: w.x, z: w.z })), ...chairs.map((c) => ({ x: c.body.position.x, z: c.body.position.z }))];
      for (const s of spots) {
        if (!this.rng.chance(1 - Math.exp(-BUILDING_RATE * dt * (1 - rain)))) continue;
        const b = this.growth.buildings.find((o) => pointRectDist(o, s.x, s.z) < 2.2 && this.growth.styleOf(o).shape !== 'park' && (o.burnt ?? 0) < 0.5);
        if (b) this.hazards.ignite(b.x, b.z, b);
      }
    }
  }

  /** What is burning now (cars and furniture), appended to `out`. */
  torches(out: Torch[]): Torch[] {
    for (const w of this.wrecks.list) if (w.burn > 0) out.push({ x: w.x, y: w.y - 0.3, z: w.z, heat: Math.min(1, w.burn / 6) * Math.max(0.1, w.fade), size: 1.4, kind: 'car' });
    for (const o of this.crashed) out.push({ x: o.x, y: o.y, z: o.z, heat: Math.min(1, o.left / 6), size: 1.4, kind: 'car' });
    for (const [c, f] of this.furniture) {
      const b = c.body.position;
      out.push({ x: b.x, y: b.y - c.h * 0.3, z: b.z, heat: Math.min(1, f.left / 4) * 0.8, size: Math.max(0.5, Math.min(1.2, Math.cbrt(c.w * c.h * c.d))), kind: 'furniture' });
    }
    return out;
  }
}
