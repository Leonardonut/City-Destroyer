import type { DisasterKind, Theme } from '../themes/schema';
import { rocketReach, type Blast } from './blast';
import type { Blocker } from './collapse';
import { carveCrater } from './crater';
import { PAVED, type Surface } from './surface';
import type { Collapses } from './collapse';
import { pointRectDist } from './geom';
import type { Building, CityGrowth } from './growth';
import type { NpcSim } from './npcsim';
import type { Vec3 } from './npc';
import { makeRng, type Rng } from './rng';
import { heightAt, type Terrain } from './terrain';
import type { Weather } from './weather';

/**
 * A fire: on a building or on open ground. It burns while it has fuel (`life`, seconds; rain and water shorten it), then smoulders
 * as embers for a while and goes out, leaving a charred building if the building survived.
 */
export interface Fire {
  id: number;
  x: number;
  z: number;
  radius: number;
  /** 0..1, how fierce (grows as it takes hold, dies back as it is doused or burns out). */
  heat: number;
  /** Building it burns, or -1. */
  building: number;
  /** Seconds it has burned and seconds of fuel left (rain shortens it). */
  age: number;
  life: number;
  /** Seconds until it tries to spread. */
  spread: number;
  /** 'embers' once the fuel is gone: a glow and smoke, no longer dangerous. */
  phase: 'burning' | 'embers';
  /** Seconds of smouldering left. */
  embers: number;
  /** 0..1: how much of it has been put out with water (firefighters). */
  wet: number;
  /**
   * For a fire in a building: the floor it started on (0 is the ground floor), the point on the wall where it started (world
   * coordinates), and how fast it climbs (floors a second; it works down a third as fast). It burns in the windows of the floors
   * it has reached, not from the ground up: see `floorBand` and `floorHeat`.
   */
  floor: number;
  ox: number;
  oy: number;
  oz: number;
  rise: number;
}

/** How fast a fire climbs a building at least (floors a second): a tall building is on fire to the top within about a minute and a half. */
const CLIMB = 1 / 5.5;
/** Seconds a floor burns fiercely once it has caught, and the time it takes to die down after that. */
const FLOOR_BURN = 34;
const FLOOR_FADE = 14;

/** The floors a fire has reached `age` seconds after it began: from `lo` up to `hi` (in floors, fractions allowed), in a building of `floors`. */
export function floorBand(f: Pick<Fire, 'floor' | 'age' | 'rise'>, floors: number): { lo: number; hi: number } {
  return { lo: Math.max(0, Math.min(floors, f.floor - f.age * (f.rise / 3))), hi: Math.max(0, Math.min(floors, f.floor + 1 + f.age * f.rise)) };
}

/** How fiercely floor `k` of a burning building is alight now, 0..1: it catches when the fire reaches it, takes hold, roars, and dies back. */
export function floorHeat(f: Pick<Fire, 'floor' | 'age' | 'rise'>, k: number): number {
  const lag = k >= f.floor ? (k - f.floor) / f.rise : (f.floor - k) / (f.rise / 3);
  const t = f.age - lag;
  if (t <= 0) return 0;
  const catching = Math.min(1, t / 4);
  const dying = t < FLOOR_BURN ? 1 : Math.max(0, 1 - (t - FLOOR_BURN) / FLOOR_FADE);
  return catching * dying;
}

/** Water over low ground: rises, stands, then drains away. */
export interface Flood {
  id: number;
  x: number;
  z: number;
  radius: number;
  /** The height the water starts from: the lowest ground in the area. */
  base: number;
  age: number;
  /** Depth of water over the lowest ground now (metres). */
  depth: number;
}

/** A bolt of lightning (only to be drawn). */
export interface Bolt {
  id: number;
  x: number;
  z: number;
  age: number;
}

/** A meteor on its way down. */
export interface Meteor {
  id: number;
  x: number;
  z: number;
  age: number;
  fall: number;
  radius: number;
}

/**
 * A hole an explosion on (or right at) the ground leaves, with the scorching and cracks round it: a small blast a shallow pothole, a
 * big one a deep crater. In bare ground (turf, dirt, sand) the terrain itself is dug and burnt; in paving (road, sidewalk) it is drawn
 * on the paving, which is a surface of its own and cannot be dug. A big one is in the way: cars go round it or find another road.
 */
export interface Pit {
  id: number;
  x: number;
  z: number;
  /** Radius of the hole (m) and how deep (m). */
  radius: number;
  depth: number;
  /** What is under it (the commonest of the surfaces), and whether that is paving. */
  surface: Surface;
  paved: boolean;
  /** Game seconds old, and a number that makes each one different. */
  age: number;
  seed: number;
}

/** Most pits kept at once (the oldest and smallest go first), the radius from which one blocks the way, and how long a small one stays (game seconds). */
export const MAX_PITS = 48;
export const BLOCKING = 1.6;
export const SMALL_PIT = 1.3;
export const SMALL_PIT_LIFE = 900;
/** The radius from which a hole is dug in bare terrain (below it, it is drawn on the ground). */
export const DIG = 2.4;

/** The scorched mark a meteor leaves. */
export interface Crater {
  id: number;
  x: number;
  z: number;
  radius: number;
  age: number;
}

/** A disaster crossing the city: the sweep of an orbital laser. */
export interface Sweep {
  id: number;
  kind: DisasterKind;
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  age: number;
  dur: number;
  radius: number;
  /** Where its head is now. */
  x: number;
  z: number;
}

/**
 * A nuclear strike. It runs in real seconds (not game seconds, so a fast game does not turn it into a blink): `warning` seconds of
 * countdown, then the flash and fireball (radius `fireball`), and a shock front that runs out at `wave` m/s to `radius`, flattening
 * what it reaches, nearer things harder. `cooldown` seconds after the countdown ends (and the whole time it counts down) no other can
 * be called. The mushroom cloud lingers for `linger` seconds. Up to `physical` buildings (the ones nearest where the player is looking)
 * come down as pieces of physics; the rest of those in the blast are flattened at once, so a whole city can go in a moment. At most
 * `ragdolls` of the people killed and flung are shown as bodies (the nearest the view; the rest are simply gone).
 */
export const NUKE = { warning: 6, radius: 420, fireball: 60, wave: 170, cooldown: 45, linger: 110, crater: 42, physical: 9, ragdolls: 70 };

/** A nuclear strike, from the countdown to the end of its cloud (the renderer draws it from this). */
export interface Nuke {
  id: number;
  x: number;
  z: number;
  /** Ground height at the centre. */
  y: number;
  /** Seconds of warning left. */
  warning: number;
  detonated: boolean;
  /** Seconds since it went off. */
  age: number;
  radius: number;
  /** How far the shock front has run, metres from the centre. */
  front: number;
}

/** A rocket in flight: it runs in real seconds (like the nuke), and lands after `dur` of them. */
export interface Rocket {
  id: number;
  from: Vec3;
  to: Vec3;
  /** The way the wall it will hit faces (zero for the ground), and the building it is aimed at (-1 for none). */
  n: Vec3;
  building: number;
  age: number;
  dur: number;
  /** Blast radius (metres). */
  radius: number;
}

/** Rockets fly at this speed (m/s). */
export const ROCKET_SPEED = 190;

const FLOOD = { rise: 25, hold: 35, drain: 45, max: 1.8 };
/** Fire: it only jumps to a building whose wall is this close to its own (a road wider than this is a firebreak), slowly and seldom. */
export const SPREAD_GAP = 6.5;
const SPREAD_CHANCE = 0.22;
const SPREAD_DELAY: [number, number] = [14, 26];
/** The most fires burning at once (spread stops sooner), so a blaze cannot take over the map. */
export const MAX_FIRES = 14;
const MAX_SPREAD_FIRES = 8;
/** Seconds of fire a building needs to burn down, at the damage rate below. */
const BURN_DOWN = 55;
const EMBERS = 14;
const METEOR = { fall: 2.2, radius: 30 };
const SWEEP = { dur: 6.5, radius: 10, length: 190 };
/** Fires and floods with no game time left to run are removed at most this long after ending. */
const MAX_STEP = 10;

/**
 * The things a god can do to the land: strike with lightning, drop a meteor, send the theme's disaster across the town, set
 * things alight and flood a district. They run in game seconds (`step`), kill and burn through the normal simulation (citizens
 * are eliminated, buildings destroyed) and leave the rest to the renderer, which draws what is listed here.
 */
export class Hazards {
  readonly fires: Fire[] = [];
  readonly floods: Flood[] = [];
  readonly bolts: Bolt[] = [];
  readonly meteors: Meteor[] = [];
  readonly craters: Crater[] = [];
  /** Holes left by rockets and exploding vehicles (see `Pit`). */
  readonly pits: Pit[] = [];
  readonly sweeps: Sweep[] = [];
  /** Rockets on their way, and where they have just gone off (the renderer blows them up and empties this). */
  readonly rockets: Rocket[] = [];
  readonly rocketBlasts: { x: number; y: number; z: number; size: number }[] = [];
  /** Blasts that have just gone off (a rocket, an exploding vehicle) and are still to be carried out on the vehicles round them. */
  readonly shocks: Blast[] = [];
  /** Bumped whenever a list gains or loses an item. */
  version = 0;
  /** Extra flavour for the renderer: a blast that has just gone off (x, z, radius), drained by the renderer. */
  readonly blasts: { x: number; z: number; radius: number }[] = [];
  /** Meteors that have just landed, for whoever flings the cars about (they are drained by the game's loop). */
  readonly strikes: { x: number; z: number; radius: number }[] = [];
  /** Nuclear strikes counting down or burning, and the seconds before another can be called. */
  readonly nukes: Nuke[] = [];
  nukeCooldown = 0;
  /** What the shock front is yet to reach, nearest first (built when the bomb goes off). */
  private strike: { nuke: Nuke; buildings: { id: number; d: number; physical: boolean }[]; people: { id: number; d: number; body: boolean }[]; dug: boolean } | null = null;

  private nextId = 0;
  private readonly rng: Rng;
  private readonly drowning = new Map<number, number>();
  private burnClock = 0;

  constructor(
    private readonly terrain: Terrain,
    private readonly growth: CityGrowth,
    private readonly npcs: NpcSim,
    private readonly theme: Theme,
    private readonly weather: Weather,
    private readonly collapses: Collapses,
    seed: string | number,
  ) {
    this.rng = makeRng(seed, 'hazards');
    // wreckage that catches fire (a heap of rubble after a fall, a building cracked by a knock) is lit through here
    this.collapses.craterHook = (x, z, radius, power, surfaces) => void this.addPit(x, z, radius, power, surfaces);
    this.collapses.fireHook = (x, z, reach, building, at) => {
      if (building !== undefined) {
        const b = this.growth.building(building);
        if (b && (b.burnt ?? 0) < 0.5) this.ignite(b.x, b.z, b, undefined, at);
      } else this.ignite(x, z, null, Math.min(16, Math.max(4, reach * 0.6)));
    };
  }

  // ------------------------------------------------------------ the powers

  /** A bolt from the sky at a point: anyone within a few metres is killed, and a building there may catch fire. */
  lightning(x: number, z: number): number {
    this.bolts.push({ id: this.nextId++, x, z, age: 0 });
    this.version++;
    const victims = this.npcs.outdoorsNear(x, z, 3.2);
    const killed = this.npcs.eliminate(
      victims.map((v) => v.npc.id),
      'struck by lightning',
      () => ({ x: (this.rng.next() - 0.5) * 5, y: 7 + this.rng.next() * 3, z: (this.rng.next() - 0.5) * 5 }),
    );
    const b = this.buildingAt(x, z);
    if (b && this.rng.chance(0.35)) this.ignite(b.x, b.z, b);
    return killed;
  }

  /** Smites one citizen. */
  smite(id: number): boolean {
    const n = this.npcs.npc(id);
    if (!n) return false;
    const w = this.npcs.whereabouts(n);
    this.bolts.push({ id: this.nextId++, x: w.x, z: w.z, age: 0 });
    this.version++;
    return this.npcs.eliminate([id], 'struck by lightning', () => ({ x: (this.rng.next() - 0.5) * 4, y: 8 + this.rng.next() * 3, z: (this.rng.next() - 0.5) * 4 })) > 0;
  }

  /** Drops a meteor; it lands after its fall. */
  meteor(x: number, z: number, radius = METEOR.radius): void {
    this.meteors.push({ id: this.nextId++, x, z, age: 0, fall: METEOR.fall, radius });
    this.version++;
  }

  /**
   * Calls down a nuclear bomb on a point: a countdown (`NUKE.warning` seconds) and then it goes off. Returns it, or null if one was
   * called too recently (see `NUKE.cooldown`). Advance it with `stepNukes`.
   */
  nuke(x: number, z: number): Nuke | null {
    if (this.nukeCooldown > 0) return null;
    this.nukeCooldown = NUKE.warning + NUKE.cooldown;
    const n: Nuke = { id: this.nextId++, x, z, y: heightAt(this.terrain, x, z), warning: NUKE.warning, detonated: false, age: 0, radius: NUKE.radius, front: 0 };
    this.nukes.push(n);
    this.version++;
    return n;
  }

  /**
   * Fires a rocket from `from` at `to`: aimed at a building (`n` is the way its wall faces there) it takes a ball about `radius` metres
   * wide out of it (see `Collapses.rocket`), otherwise it bursts on the ground. Advance it with `stepRockets`.
   */
  rocket(from: Vec3, to: Vec3, building = -1, n: Vec3 = { x: 0, y: 0, z: 0 }, radius = 4): Rocket {
    const dist = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    const r: Rocket = { id: this.nextId++, from: { ...from }, to: { ...to }, n: { ...n }, building, age: 0, dur: Math.max(0.3, dist / ROCKET_SPEED), radius };
    this.rockets.push(r);
    this.version++;
    return r;
  }

  /** Flies the rockets on by `dt` real seconds; the ones that arrive go off. */
  stepRockets(dt: number): void {
    for (const r of [...this.rockets]) {
      r.age += dt;
      if (r.age < r.dur) continue;
      this.rockets.splice(this.rockets.indexOf(r), 1);
      const b = r.building >= 0 ? this.growth.building(r.building) : undefined;
      if (b) this.collapses.rocket(b, r.to, r.n, r.radius);
      else this.collapses.groundBlast(r.to.x, r.to.y, r.to.z, r.radius);
      this.rocketBlasts.push({ x: r.to.x, y: r.to.y, z: r.to.z, size: 1.4 + r.radius * 0.45 });
      this.shock({ x: r.to.x, y: r.to.y, z: r.to.z, radius: rocketReach(r.radius), power: 1, kind: 'rocket' });
      this.version++;
    }
  }

  /**
   * Digs the hole a blast of this `radius` and `power` (1 is a rocket) leaves at (x, z), on ground made of `surfaces`. Holes that
   * overlap run together into a bigger one; in bare ground the terrain is dug and the grass burnt (see `Pit`).
   */
  addPit(x: number, z: number, radius: number, power: number, surfaces: readonly Surface[]): Pit {
    const r = Math.max(0.7, Math.min(4.5, radius * 0.55 * (0.6 + 0.4 * power)));
    const depth = Math.max(0.08, Math.min(1.6, r * 0.22 * (0.5 + power)));
    // the commonest surface under it
    const counts = new Map<Surface, number>();
    for (const s of surfaces) counts.set(s, (counts.get(s) ?? 0) + 1);
    const surface = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'grass';
    const paved = surfaces.some((s) => PAVED.has(s));
    const near = this.pits.find((p) => Math.hypot(p.x - x, p.z - z) < 0.6 * Math.max(p.radius, r));
    if (near) {
      near.radius = Math.min(4.5, Math.hypot(near.radius, r * 0.8));
      near.depth = Math.min(2.2, near.depth + depth * 0.5);
      near.age = 0;
      this.version++;
      if (!near.paved && near.radius >= DIG) carveCrater(this.terrain, near.x, near.z, near.radius, depth * 0.5, true);
      return near;
    }
    const pit: Pit = { id: this.nextId++, x, z, radius: r, depth, surface, paved, age: 0, seed: this.rng.next() };
    if (this.pits.length >= MAX_PITS) {
      // the smallest of the oldest goes
      const i = this.pits.reduce((best, p, k) => (p.radius * 1e3 - p.age < this.pits[best].radius * 1e3 - this.pits[best].age ? k : best), 0);
      this.pits.splice(i, 1);
    }
    this.pits.push(pit);
    this.version++;
    // (the terrain is a grid of four metre squares: a hole smaller than that cannot be dug in it, and is drawn on the ground instead)
    if (!paved && r >= DIG) carveCrater(this.terrain, x, z, r, depth, true);
    return pit;
  }

  /** The pits big enough to be in the way, as boxes on the ground for cars to go round or turn back from. */
  pitBlockers(): Blocker[] {
    return this.pits.filter((p) => p.radius >= BLOCKING).map((p) => ({ x: p.x, z: p.z, hx: p.radius * 0.85, hz: p.radius * 0.85, c: 1, s: 0 }));
  }

  /** Called when something goes off that frightens everyone near it: what, where, how far it carries, how hard (see `PanicService.alarm`). */
  alarmHook: ((a: { kind: 'blast' | 'collapse' | 'fire' | 'crash'; x: number; y: number; z: number; radius: number; power: number }) => void) | null = null;

  /** Queues a blast (see `Blast`): whatever the game has near it is hit when the queue is carried out. A bigger blast frightens people further off. */
  shock(b: Omit<Blast, 'id'>): void {
    if (this.shocks.length < 24) this.shocks.push({ ...b, id: this.nextId++ });
    this.alarmHook?.({ kind: 'blast', x: b.x, y: b.y, z: b.z, radius: 26 + 3.2 * b.radius * (0.6 + 0.4 * b.power), power: b.power });
  }

  /** Sends the orbital laser across the town, through the point, along `angle`. */
  disaster(x: number, z: number, angle = this.rng.range(0, Math.PI * 2)): Sweep {
    const half = SWEEP.length / 2;
    const s: Sweep = {
      id: this.nextId++,
      kind: this.theme.powers.disaster.kind,
      x0: x - Math.cos(angle) * half,
      z0: z - Math.sin(angle) * half,
      x1: x + Math.cos(angle) * half,
      z1: z + Math.sin(angle) * half,
      age: 0,
      dur: SWEEP.dur,
      radius: SWEEP.radius,
      x: x - Math.cos(angle) * half,
      z: z - Math.sin(angle) * half,
    };
    this.sweeps.push(s);
    this.version++;
    return s;
  }

  /**
   * Sets a fire at a point (or on a building, which burns). Fires close together merge, and past `MAX_FIRES` a new one is not
   * started (the nearest existing fire is fed instead). A fire on open ground is `radius` metres across (rubble, a scorched crater)
   * and has fuel for longer the bigger it is.
   */
  ignite(x: number, z: number, building?: Building | null, radius = 4, at?: { x: number; y: number; z: number }): Fire {
    const b = building === undefined ? this.buildingAt(x, z) : building;
    const existing = this.fires.find((f) => (b ? f.building === b.id : f.building < 0 && Math.hypot(f.x - x, f.z - z) < Math.max(5, 0.6 * Math.max(f.radius, radius))));
    if (existing) {
      if (existing.phase === 'burning') existing.life = Math.max(existing.life, existing.age + 12);
      else this.rekindle(existing);
      return existing;
    }
    if (this.fires.length >= MAX_FIRES) {
      const near = this.fires.reduce((a, f) => (Math.hypot(f.x - x, f.z - z) < Math.hypot(a.x - x, a.z - z) ? f : a));
      if (near.phase === 'burning') near.life += 6;
      return near;
    }
    // fuel: a bigger building burns longer (a house is out in under half a minute, a tower has fuel for a minute or more)
    const fuel = b ? Math.min(75, 20 + 2.2 * Math.max(b.floors, b.targetFloors, 1)) * (0.85 + 0.3 * this.rng.next()) : Math.min(70, 22 + 1.8 * (radius - 4)) * (0.85 + 0.3 * this.rng.next());
    const floors = b ? Math.max(b.floors, b.targetFloors, 1) : 0;
    // a fire in a building starts where it was caused (the floor and the spot on the wall that was hit), not at the bottom
    const floor = b && at ? Math.max(0, Math.min(floors - 1, Math.floor((at.y - b.groundY) / this.theme.buildings.floorHeight))) : 0;
    const rise = b ? Math.max(CLIMB, (floors - floor) / 90) : CLIMB;
    const f: Fire = b
      ? {
          id: this.nextId++, x: b.x, z: b.z, radius: Math.max(5, Math.hypot(b.w, b.d) / 2 + 2), heat: 0, building: b.id, age: 0, life: Math.max(fuel, (floors - floor) / rise + 32), spread: this.rng.range(...SPREAD_DELAY), phase: 'burning', embers: 0, wet: 0,
          floor, ox: at?.x ?? b.x, oy: at?.y ?? b.groundY + 1, oz: at?.z ?? b.z, rise,
        }
      : { id: this.nextId++, x, z, radius, heat: 0, building: -1, age: 0, life: fuel, spread: 1e9, phase: 'burning', embers: 0, wet: 0, floor: 0, ox: x, oy: 0, oz: z, rise: CLIMB };
    this.fires.push(f);
    this.version++;
    return f;
  }

  private rekindle(f: Fire): void {
    f.phase = 'burning';
    f.life = 10;
    f.wet = Math.max(0, f.wet - 0.4);
  }

  /** Firefighters pour water on a fire: `amount` of it is put out (0..1 of the whole fire). Returns true once it is out. */
  douse(id: number, amount: number): boolean {
    const f = this.fires.find((x) => x.id === id);
    if (!f) return true;
    f.wet = Math.min(1, f.wet + amount);
    if (f.wet >= 1 && f.phase === 'burning') {
      f.phase = 'embers';
      f.embers = 4;
    }
    return f.wet >= 1;
  }

  /** Floods the ground round a point: the water rises over the low parts, stands a while, then drains. */
  flood(x: number, z: number, radius = 110): Flood {
    let base = Infinity;
    for (let k = 0; k < 24; k++)
      for (const f of [0.3, 0.65, 1]) base = Math.min(base, heightAt(this.terrain, x + Math.cos((k / 24) * Math.PI * 2) * radius * f, z + Math.sin((k / 24) * Math.PI * 2) * radius * f));
    base = Math.max(Math.min(base, heightAt(this.terrain, x, z)), this.terrain.waterLevel);
    const f: Flood = { id: this.nextId++, x, z, radius, base, age: 0, depth: 0 };
    this.floods.push(f);
    this.version++;
    return f;
  }

  /** Puts every fire out. */
  extinguish(): void {
    if (this.fires.length === 0) return;
    this.fires.length = 0;
    this.version++;
  }

  /** Drains every flood. */
  drain(): void {
    if (this.floods.length === 0) return;
    for (const f of this.floods) f.age = Math.max(f.age, FLOOD.rise + FLOOD.hold);
  }

  /** The depth of flood water over the ground at (x, z), 0 when dry. */
  waterDepthAt(x: number, z: number): number {
    let d = 0;
    for (const f of this.floods) {
      if (Math.hypot(x - f.x, z - f.z) > f.radius) continue;
      d = Math.max(d, f.base + f.depth - Math.max(heightAt(this.terrain, x, z), f.base)); // (water already in the sea is not flood)
    }
    return Math.max(0, d);
  }

  // -------------------------------------------------------------- nuclear strikes

  /** Advances the countdowns, the shock fronts and the clouds by `dt` real seconds. */
  stepNukes(dt: number): void {
    if (dt <= 0) return;
    this.nukeCooldown = Math.max(0, this.nukeCooldown - dt);
    for (const n of [...this.nukes]) {
      if (!n.detonated) {
        n.warning -= dt;
        if (n.warning <= 0) this.detonate(n);
        continue;
      }
      n.age += dt;
      n.front = Math.min(n.radius, NUKE.fireball + n.age * NUKE.wave);
      this.reach(n);
      if (n.age > NUKE.linger) {
        this.nukes.splice(this.nukes.indexOf(n), 1);
        if (this.strike?.nuke === n) this.strike = null;
        this.version++;
      }
    }
  }

  /** The bomb goes off: the people and buildings in range are listed for the shock front to reach, and the ground at the centre is dug out. */
  private detonate(n: Nuke): void {
    n.detonated = true;
    this.alarmHook?.({ kind: 'blast', x: n.x, y: n.y, z: n.z, radius: Math.max(600, n.radius * 1.6), power: 1 });
    n.warning = 0;
    n.age = 0;
    n.front = NUKE.fireball;
    this.craters.push({ id: this.nextId++, x: n.x, z: n.z, radius: NUKE.crater * 1.3, age: 0 });
    // the buildings in range, and which of them come down as physics: the ones the player is looking at, as many as can fall at once
    const around = this.growth.buildings
      .map((b) => ({ b, d: pointRectDist(b, n.x, n.z) }))
      .filter((e) => e.d <= n.radius)
      .sort((p, q) => p.d - q.d);
    const look = this.npcs.focus ?? n;
    const seen = around
      .filter((e) => e.d > NUKE.fireball && e.d < n.radius * 0.7)
      .sort((p, q) => Math.hypot(p.b.x - look.x, p.b.z - look.z) - Math.hypot(q.b.x - look.x, q.b.z - look.z))
      .slice(0, NUKE.physical)
      .map((e) => e.b.id);
    // the people in the open, and which of them are shown as bodies: the ones nearest the view
    const people = this.npcs
      .outdoorsNear(n.x, n.z, n.radius)
      .map((v) => ({ id: v.npc.id, d: Math.hypot(v.x - n.x, v.z - n.z), near: Math.hypot(v.x - look.x, v.z - look.z) }))
      .sort((p, q) => p.near - q.near);
    const shown = new Set(people.filter((p) => p.d > NUKE.fireball).slice(0, NUKE.ragdolls).map((p) => p.id));
    this.strike = {
      nuke: n,
      buildings: around.map((e) => ({ id: e.b.id, d: e.d, physical: seen.includes(e.b.id) })),
      people: people.map((p) => ({ id: p.id, d: p.d, body: shown.has(p.id) })).sort((p, q) => p.d - q.d),
      dug: false,
    };
    this.version++;
  }

  /** The shock front has run to `n.front`: everything it has reached since last time is hit. */
  private reach(n: Nuke): void {
    const st = this.strike;
    if (!st || st.nuke !== n) return;
    const R = n.radius;
    const from = { x: n.x, z: n.z };
    // people first, so the buildings falling on them do not hide who the blast took (all in one go: each death costs a pass over the town)
    const vapour: number[] = [];
    const killed: number[] = [];
    const goneQuiet: number[] = [];
    while (st.people.length && st.people[0].d <= n.front) {
      const p = st.people.shift()!;
      const f = p.d / R;
      if (f < NUKE.fireball / R) vapour.push(p.id);
      else if (f < 0.85) (p.body ? killed : goneQuiet).push(p.id);
      else if (p.body) {
        // at the edge: knocked off their feet and thrown, perhaps to survive
        const who = this.npcs.npc(p.id);
        if (who) {
          const w = this.npcs.whereabouts(who);
          this.npcs.knockDown(p.id, Hazards.away(n.x, n.z, w.x, w.z, 14, 6));
        }
      }
    }
    const thrown = (x: number, z: number): Vec3 => {
      const f = Math.min(1, Math.hypot(x - n.x, z - n.z) / R);
      return Hazards.away(n.x, n.z, x, z, 20 + 42 * (1 - f), 10 + 12 * (1 - f));
    };
    if (vapour.length) this.npcs.eliminate(vapour, 'vaporised in a nuclear blast', undefined, true);
    if (killed.length) this.npcs.eliminate(killed, 'killed by a nuclear blast', thrown);
    if (goneQuiet.length) this.npcs.eliminate(goneQuiet, 'killed by a nuclear blast', thrown, true);
    while (st.buildings.length && st.buildings[0].d <= n.front) {
      const e = st.buildings.shift()!;
      const b = this.growth.building(e.id);
      if (!b) continue;
      const f = e.d / R;
      const power = Math.max(0.35, 1 - f * 0.8);
      // the edge of the blast spares some, charred and cracked
      if (f > 0.78 && this.rng.next() < 0.75 * ((f - 0.78) / 0.22)) {
        b.condition = Math.min(b.condition, 0.3);
        b.burnt = Math.max(b.burnt ?? 0, 0.6);
        this.growth.touch();
        if (this.rng.chance(0.5)) this.ignite(b.x, b.z, b);
        continue;
      }
      const vapour = e.d <= NUKE.fireball;
      const style = f < 0.35 ? 'blast' : (['blast', 'implosion', 'pancake', 'topple'] as const)[this.rng.int(0, 3)];
      this.collapses.begin(b, { style, from, power, cause: vapour ? 'vaporised in a nuclear blast' : 'crushed by a nuclear blast', crumble: vapour || !e.physical, scare: false, rescue: false, spilled: 4, last: true });
    }
    // the ground at the centre is dug out and scorched once the fireball has gone through it, and the ring beyond burns
    if (!st.dug) {
      st.dug = true;
      this.growth.meteorStruck(n.x, n.z, NUKE.crater);
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2 + this.rng.next();
        this.ignite(n.x + Math.cos(a) * NUKE.crater * 1.4, n.z + Math.sin(a) * NUKE.crater * 1.4, null, NUKE.crater * 0.4);
      }
    }
  }

  /** How hard the nukes shake the ground at a point, 0..1: a blow as the shock front arrives, dying away over a few seconds. */
  nukeShakeAt(x: number, y: number, z: number): number {
    let s = 0;
    for (const n of this.nukes) {
      if (!n.detonated) continue;
      const d = Math.hypot(x - n.x, y - n.y, z - n.z);
      const since = n.age - Math.max(0, d - NUKE.fireball) / NUKE.wave;
      if (since < 0) continue;
      s += (1 / (1 + (d / 380) ** 2)) * Math.exp(-since / 2.2) * Math.min(1, since / 0.08);
    }
    return Math.min(1, s * 1.4);
  }

  /** The flash that fills the screen for someone at a point, 0..1: a white-out at the moment of the blast, gone in a couple of seconds. */
  nukeFlashAt(x: number, y: number, z: number): number {
    let f = 0;
    for (const n of this.nukes) {
      if (!n.detonated) continue;
      const d = Math.hypot(x - n.x, y - n.y, z - n.z);
      f = Math.max(f, Math.exp(-n.age / 0.9) * Math.min(1, 0.45 + 900 / (d + 300)));
    }
    return Math.min(1, f);
  }

  // -------------------------------------------------------------- the clock

  /** Advances `dt` game seconds. */
  step(dt: number): void {
    if (dt <= 0) return;
    let left = Math.min(dt, 30);
    while (left > 1e-9) {
      const h = Math.min(left, MAX_STEP / 4);
      this.tick(h);
      left -= h;
    }
  }

  private tick(dt: number): void {
    const rain = this.weather.rain;
    // bolts and craters are only to be drawn
    for (const b of this.bolts) b.age += dt;
    if (this.bolts.some((b) => b.age > 0.9)) {
      this.bolts.splice(0, this.bolts.length, ...this.bolts.filter((b) => b.age <= 0.9));
      this.version++;
    }
    // small marks in the paving fade in the end; big craters stay
    for (const p of this.pits) p.age += dt;
    if (this.pits.some((p) => p.radius < SMALL_PIT && p.age > SMALL_PIT_LIFE)) {
      this.pits.splice(0, this.pits.length, ...this.pits.filter((p) => p.radius >= SMALL_PIT || p.age <= SMALL_PIT_LIFE));
      this.version++;
    }
    for (const c of this.craters) c.age += dt;
    if (this.craters.some((c) => c.age > 240)) {
      this.craters.splice(0, this.craters.length, ...this.craters.filter((c) => c.age <= 240));
      this.version++;
    }

    // meteors
    for (const m of [...this.meteors]) {
      m.age += dt;
      if (m.age >= m.fall) {
        this.meteors.splice(this.meteors.indexOf(m), 1);
        this.impact(m);
      }
    }

    // the themed disaster's head moves along its line, killing and burning as it goes
    for (const s of [...this.sweeps]) {
      s.age += dt;
      const u = Math.min(1, s.age / s.dur);
      s.x = s.x0 + (s.x1 - s.x0) * u;
      s.z = s.z0 + (s.z1 - s.z0) * u;
      const cause = 'vaporised by an orbital laser';
      const hit = this.npcs.outdoorsNear(s.x, s.z, s.radius).map((v) => v.npc.id);
      if (hit.length) {
        const dx = s.x1 - s.x0;
        const dz = s.z1 - s.z0;
        const L = Math.hypot(dx, dz) || 1;
        this.npcs.eliminate(hit, cause, () => ({ x: (dx / L) * 6 + (this.rng.next() - 0.5) * 6, y: 6 + this.rng.next() * 4, z: (dz / L) * 6 + (this.rng.next() - 0.5) * 6 }));
      }
      for (const b of this.growth.buildings) if (pointRectDist(b, s.x, s.z) < s.radius && this.rng.chance(1 - Math.exp(-dt * 1.2))) this.ignite(b.x, b.z, b);
      if (s.age >= s.dur + 1.5) {
        this.sweeps.splice(this.sweeps.indexOf(s), 1);
        this.version++;
      }
    }

    // fires
    this.burnClock += dt;
    for (const f of [...this.fires]) {
      f.age += dt;
      const b = f.building >= 0 ? this.growth.building(f.building) : undefined;
      if (f.building >= 0 && !b) {
        // the building is gone: a few more seconds of flames over the ruin
        f.building = -1;
        f.life = Math.min(f.life, 10);
      }
      if (f.phase === 'embers') {
        // smouldering: a glow and smoke, nothing dangerous; then it is out
        f.embers -= dt * (1 + 4 * rain);
        f.heat = Math.max(0.12, f.heat - dt * 0.15);
        if (f.embers <= 0) {
          this.fires.splice(this.fires.indexOf(f), 1);
          this.version++;
        }
        continue;
      }
      f.heat = Math.min(1, f.age / 6) * (1 - 0.85 * f.wet);
      f.life -= dt * (1 + 5 * rain + 3 * f.wet);
      if (b) {
        // the building chars as it burns, and is lost if the fire has enough fuel to burn for BURN_DOWN seconds
        b.condition -= dt * (0.9 / BURN_DOWN) * (1 - 0.8 * f.wet);
        const soot = Math.min(1, f.age / BURN_DOWN + (1 - b.condition) * 0.4);
        if ((b.burnt ?? 0) < soot - 0.25) {
          b.burnt = soot;
          this.growth.touch(); // (the renderer redraws it darker)
        }
        if (b.condition <= 0.1) {
          this.burnDown(b);
          continue;
        }
        f.spread -= dt;
        if (f.spread <= 0 && f.heat >= 0.8) {
          f.spread = this.rng.range(...SPREAD_DELAY);
          // only a building right beside it can catch (a street, a park or open ground in between is a firebreak), and only now and then
          if (this.fires.length < MAX_SPREAD_FIRES && this.rng.chance(SPREAD_CHANCE * (1 - rain))) {
            let next: Building | undefined;
            let nextD = SPREAD_GAP;
            for (const o of this.growth.buildings) {
              if (o === b || this.fires.some((g) => g.building === o.id) || this.growth.styleOf(o).shape === 'park' || (o.burnt ?? 0) > 0.5) continue; // (what has burned has nothing left to burn)
              const d = Math.hypot(o.x - b.x, o.z - b.z) - (Math.hypot(o.w, o.d) + Math.hypot(b.w, b.d)) / 2;
              if (d < nextD) {
                nextD = d;
                next = o;
              }
            }
            if (next) {
              // it jumps across the gap at the height of a floor that is burning, and starts on the wall that faces the fire
              const band = floorBand(f, Math.max(b.floors, b.targetFloors, 1));
              const dx = b.x - next.x;
              const dz = b.z - next.z;
              const d = Math.hypot(dx, dz) || 1;
              const reach = Math.hypot(next.w, next.d) / 2;
              this.ignite(next.x, next.z, next, undefined, {
                x: next.x + (dx / d) * reach * 0.8,
                y: b.groundY + (band.lo + this.rng.next() * Math.max(0.5, band.hi - band.lo)) * this.theme.buildings.floorHeight + 1,
                z: next.z + (dz / d) * reach * 0.8,
              });
            }
          }
        }
      }
      if (f.heat > 0.5) {
        const burning = this.npcs.outdoorsNear(f.x, f.z, f.radius).filter(() => this.rng.chance(1 - Math.exp(-dt * 0.5)));
        if (burning.length) this.npcs.eliminate(burning.map((v) => v.npc.id), 'burned to death', () => ({ x: (this.rng.next() - 0.5) * 2, y: 2, z: (this.rng.next() - 0.5) * 2 }));
      }
      if (f.life <= 0) {
        // the fuel is gone: what is left smoulders
        f.phase = 'embers';
        f.embers = EMBERS;
      }
    }

    // floods
    for (const f of [...this.floods]) {
      f.age += dt;
      const total = FLOOD.rise + FLOOD.hold + FLOOD.drain;
      f.depth = f.age < FLOOD.rise ? FLOOD.max * smooth(f.age / FLOOD.rise) : f.age < FLOOD.rise + FLOOD.hold ? FLOOD.max : FLOOD.max * (1 - smooth((f.age - FLOOD.rise - FLOOD.hold) / FLOOD.drain));
      if (f.age >= total) {
        this.floods.splice(this.floods.indexOf(f), 1);
        this.version++;
        continue;
      }
      // people caught out in water deeper than their waist for a few seconds drown
      if (f.depth > 0.9)
        for (const v of this.npcs.outdoorsNear(f.x, f.z, f.radius)) {
          if (this.waterDepthAt(v.x, v.z) < 1.0) {
            this.drowning.delete(v.npc.id);
            continue;
          }
          const t = (this.drowning.get(v.npc.id) ?? 0) + dt;
          if (t >= 4) {
            this.drowning.delete(v.npc.id);
            this.npcs.eliminate([v.npc.id], 'drowned in the flood');
          } else this.drowning.set(v.npc.id, t);
        }
    }
    if (this.floods.length === 0 && this.drowning.size) this.drowning.clear();
  }

  // -------------------------------------------------------------- effects

  private impact(m: Meteor): void {
    const { x, z, radius } = m;
    this.blasts.push({ x, z, radius });
    this.strikes.push({ x, z, radius });
    this.alarmHook?.({ kind: 'blast', x, y: heightAt(this.terrain, x, z), z, radius: 120 + 9 * radius, power: 1 });
    this.craters.push({ id: this.nextId++, x, z, radius: radius * 0.55, age: 0 });
    // everyone caught in the open is thrown outward
    const victims = this.npcs.outdoorsNear(x, z, radius * 1.15);
    this.npcs.eliminate(
      victims.map((v) => v.npc.id),
      'killed by a meteor',
      (nx, nz) => {
        const dx = nx - x;
        const dz = nz - z;
        const d = Math.max(0.5, Math.hypot(dx, dz));
        const power = 8 + 26 * Math.max(0, 1 - d / (radius * 1.15));
        return { x: (dx / d) * power, y: 9 + power * 0.35, z: (dz / d) * power };
      },
    );
    // buildings in the crater are flattened (and everyone inside dies); the ring beyond is set alight
    const flat: Building[] = [];
    for (const b of [...this.growth.buildings]) {
      const d = pointRectDist(b, x, z);
      if (d <= radius * 0.8) flat.push(b);
      else if (d <= radius * 1.6) this.ignite(b.x, b.z, b);
    }
    // the ones nearest the blast get full physics (the rest crumble if the world has no room for more pieces)
    flat.sort((p, q) => pointRectDist(p, x, z) - pointRectDist(q, x, z));
    for (const b of flat) this.collapses.begin(b, { style: 'blast', from: { x, z }, cause: 'crushed by a meteor' });
    // the ground itself is dug out and scorched, and the trees and street furniture round the crater are destroyed
    this.growth.meteorStruck(x, z, radius);
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2 + this.rng.next();
      this.ignite(x + Math.cos(a) * radius * 0.6, z + Math.sin(a) * radius * 0.6, null, radius * 0.22);
    }
    this.version++;
  }

  /** A fire has eaten the building: it comes down, in whatever way it falls (a partial collapse leaves the rest standing, and burning). */
  private burnDown(b: Building): void {
    this.collapses.begin(b, { cause: 'burned in a fire' });
    if (!this.growth.building(b.id))
      for (const f of this.fires) {
        if (f.building === b.id) {
          f.building = -1;
          f.life = Math.min(f.life, 10);
        }
      }
    this.version++;
  }

  private buildingAt(x: number, z: number): Building | undefined {
    return this.growth.buildings.find((b) => pointRectDist(b, x, z) < 0.5);
  }

  /** A velocity pointing from a blast out to a citizen (exposed for the tools that send people flying). */
  static away(fromX: number, fromZ: number, x: number, z: number, speed: number, lift: number): Vec3 {
    const dx = x - fromX;
    const dz = z - fromZ;
    const d = Math.max(0.3, Math.hypot(dx, dz));
    return { x: (dx / d) * speed, y: lift, z: (dz / d) * speed };
  }
}

const smooth = (t: number) => {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
};
