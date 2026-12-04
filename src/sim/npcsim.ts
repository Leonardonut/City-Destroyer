import type { DistrictType, NpcClass, ProfessionConfig, Role, Shift, Theme } from '../themes/schema';
import { DAY_SECONDS, START_HOUR, dayIndexOf, dayOfWeek } from './clock';
import type { Building, CityGrowth } from './growth';
import { moodOf, traitTags, ageOf, fullName, type Activity, type BodyEvent, type BodyExtra, type Grave, type Npc, type OrderKind, type SpawnSpec, type Vec3 } from './npc';
import { makeRng, type Rng } from './rng';
import { roadWidth } from './roads';
import { habitOf, paceFactor, personaOf, unit } from './personas';
import { isWaiting, pointAlong, progress, Router, type Door, type Gate, type Path, type Timeline } from './routing';
import { SIGNAL_CYCLE, Signals } from './signals';

export const TICKS_PER_DAY = 96; // one NPC tick = 15 game minutes
export const MAX_NPCS = 8000;
/** NPCs walk this far per game day (4 world units per real second at 1x: a brisk stroll; cars are 4.5x that). */
const WALK_PER_DAY = 4 * DAY_SECONDS;
/** Vehicles move this much faster than walkers; car owners use them beyond DRIVE_MIN_DIST, everyone (taxi, bus) beyond TAXI_DIST. */
const DRIVE_SPEEDUP = 4.5;
const DRIVE_MIN_DIST = 90;
const TAXI_DIST = 150;
/** Cars prefer avenues: their cost per metre on a main road. */
const AVENUE_WEIGHT = 0.65;
/** Opening hours of places customers visit (hours; past 24 = after midnight). Anything not listed is always open. */
const OPEN: Partial<Record<Role, [number, number]>> = {
  store: [8, 21], mall: [10, 21], market: [6, 18], restaurant: [11, 23], cafe: [7, 20], tavern: [15, 26],
  cinema: [12, 24], museum: [10, 18], library: [9, 19], bank: [9, 17],
};
/** Businesses that run seven days a week: their staff work five days in seven, on a rotating rota. */
const SEVEN_DAY: ReadonlySet<Role> = new Set<Role>(['hospital', 'police', 'fire', 'utility', 'restaurant', 'cafe', 'tavern', 'store', 'market', 'mall', 'cinema', 'hotel']);
/** Where friends arrange to meet. */
const MEET_PLACES: readonly Role[] = ['cafe', 'restaurant', 'tavern', 'park', 'cinema', 'museum'];
const LUNCH: [number, number] = [11.5, 14];
/** Lunch is staggered so a workplace doesn't empty at once, and eaten nearby. */
const lunchStart = (n: Npc): number => LUNCH[0] + (n.id % 8) * 0.2;
const LUNCH_RADIUS = 100;
const SCHOOL_START = 7.5;
const SCHOOL_END = 15;
const LEISURE: readonly Role[] = ['cinema', 'museum', 'library', 'cafe', 'tavern', 'restaurant'];
const LEISURE_COST: Partial<Record<Role, number>> = { cinema: 12, museum: 6, cafe: 6, tavern: 8, restaurant: 14 };
const TREATMENT_FEE: Record<NpcClass, number> = { poor: 5, middle: 30, rich: 90 };
const STUDENT_AGES: [number, number] = [5, 18];
const HOUR = 1 / 24;
/** Most people a junction corner (a plaza) takes before newcomers pick somewhere else. */
const PLAZA_CAP = 8;
/** Residents a block (a 100 m square) is settled to, softly, and the most it takes while anywhere else has room. */
const BLOCK_POP = 450;
/** People put on the street together stand at least this far apart (m), and no more than `STAND_CROWD` stand about within `STAND_AREA` m of one spot. */
export const STAND_APART = 1.3;
export const STAND_AREA = 20;
export const STAND_CROWD = 28;
const BLOCK_MAX = 900;
const BLOCK = 100;
/** People walk at slightly different paces: this factor on the standard pace, by person. */
export const walkPace = (id: number): number => 0.88 + 0.24 * (((Math.sin(id * 12.9898) * 43758.5453) % 1 + 1) % 1);
const UNEMPLOYED = 'Unemployed';
const CHILD = 'Child';
const MEAL_PRICE: Record<NpcClass, number> = { poor: 4, middle: 9, rich: 24 };
const RENT: Record<NpcClass, number> = { poor: 10, middle: 30, rich: 90 };
const START_CASH: Record<NpcClass, [number, number]> = { poor: [30, 80], middle: [100, 300], rich: [400, 1200] };
const SHIFT: Record<Shift, { start: number; end: number }> = { day: { start: 8, end: 16 }, evening: { start: 14, end: 22 }, night: { start: 22, end: 30 } };
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export const hourOf = (days: number): number => (((days * 24 + START_HOUR) % 24) + 24) % 24;

/** Within the shift plus the hour before it, when people head to work. */
export function inShiftWindow(h: number, shift: Shift): boolean {
  const { start, end } = SHIFT[shift];
  const x = h < start - 1 ? h + 24 : h;
  return x >= start - 1 && x < end;
}

function hoursUntilShiftEnd(h: number, shift: Shift): number {
  const { start, end } = SHIFT[shift];
  const x = h < start - 1 ? h + 24 : h;
  return Math.max(0.25, end - x);
}

/** A party or riot a god started; drawn as a beacon. */
export interface WorldEvent {
  id: number;
  kind: 'party' | 'riot';
  x: number;
  z: number;
  /** Building it is held in, or -1 outdoors. */
  building: number;
  start: number;
  until: number;
}

export interface CommandResult {
  /** How many citizens took the order. */
  ok: number;
  failed: number;
  /** Why the failures failed (first reason). */
  reason?: string;
  /** For parties: extra citizens who came along. */
  guests?: number;
}

export interface Occupants {
  residents: number[];
  workers: number[];
  students: number[];
  /** Citizens physically inside right now. */
  inside: number[];
}

export interface NpcSummary {
  count: number;
  adults: number;
  children: number;
  students: number;
  sick: number;
  employed: number;
  unemployed: number;
  homeless: number;
  mood: number;
}

/**
 * The citizens. Households immigrate into finished housing, take jobs in finished workplaces, and live out daily
 * schedules chosen by utility AI over their needs. Travel is analytic (position is a function of time along the
 * route), so NPCs cost almost nothing while walking. Level of detail (only when `focus` is set): NPCs near it decide
 * every tick, distant ones hourly, and everyone is aggregated during fast-forward.
 */
/**
 * The dead are not replaced at once. A death starts a wait (a third of a game day to nearly a whole one, a little different for each
 * person) before the city takes in someone in their place; the replacements then come a few at a time, not all at once; and a new
 * household never moves into a home near where people have died lately (`REPLACE_AWAY` metres, for `DEATH_MEMORY` days), or into one
 * whose door the player can see.
 */
export const REPLACE_WAIT: [number, number] = [0.3, 0.8];
export const REFILL_PER_TICK = 6;
export const REPLACE_AWAY = 140;
const DEATH_MEMORY = 1.5;

/** What a person in the open is doing with their body, when it is not just walking: the renderer draws each as a pose (see `POSE` in human.ts). */
export type Stance = 'cover' | 'stagger' | 'crawl' | 'flinch' | 'look' | 'run' | 'sprint' | 'scramble' | 'phone' | 'photo';

/** How much longer a car counts a shut road to be (so it takes any other way that is not many times longer). */
const CLOSED_WEIGHT = 60;

export class NpcSim {
  readonly npcs: Npc[] = [];
  readonly stats = { evals: 0, paths: 0, treatments: 0, illnesses: 0 };
  /** Active parties and riots. */
  readonly events: WorldEvent[] = [];
  /** Bodies to show (a ragdoll, or a puff of smoke), queued by whatever kills or knocks people down; the renderer drains it. */
  readonly bodies: BodyEvent[] = [];
  /** People in the open who are reacting with their body (ducking, staggering, crawling, flinching, running in fright, on the phone...): the renderer draws them in that pose. */
  readonly stance = new Map<number, Stance>();
  /** Where and when people died lately, and when the city will take someone in to replace each (see `REPLACE_WAIT`). */
  readonly deaths: { x: number; z: number; at: number; ready: number; replaced: boolean }[] = [];
  /** The most recent dead (newest first), who can be revived. */
  readonly graveyard: Grave[] = [];
  /** The traffic signals: cars and pedestrians obey them, and the renderer draws their state from here. */
  readonly signals: Signals;
  private nextEventId = 0;
  /** Where the camera is looking; enables AI level of detail. */
  focus: { x: number; z: number; radius: number } | null = null;
  /** Set by the Simulation during fast-forward: skip near-NPC precision (only honoured while `focus` is set). */
  forceAggregate = false;
  /**
   * Asks whether a spot is in the player's sight (the game sets it from the camera: what the camera sees, and the ground close to it).
   * Nobody is taken out of the world while they stand where they can be seen; they go when they are out of sight. Without it (a
   * simulation with no camera) there is no such rule.
   */
  watched: ((x: number, z: number) => boolean) | null = null;
  /** Can a person stand here (not in water, off the map, or inside a building)? Set by the Simulation; without it anywhere will do. */
  walkable: ((x: number, z: number) => boolean) | null = null;
  ticks = 0;
  /** Sub-tick time for smooth motion (game days); the Simulation refreshes it after each step. */
  smooth = 0;
  /** Max lazily computed routes per frame; the renderer resets it. */
  pathBudget = 0;

  private readonly rng: Rng;
  private readonly router: Router;
  private readonly profs = new Map<string, ProfessionConfig>();
  private readonly byId = new Map<number, Npc>();
  private readonly doors = new Map<string, Door | null>();
  private readonly pathCache = new Map<string, Path>();
  /** Standing spots on junction corners, cleared when the road network changes. */
  private readonly spots = new Map<number, { x: number; z: number }>();
  private spotsVersion = -1;
  /** How many cars have taken a place in the queue at each red light (junction, phase, and the moment it turns green). */
  private readonly queues = new Map<string, number>();
  private readonly residents = new Map<number, number>();
  private readonly workers = new Map<number, number>();
  private readonly students = new Map<number, number>();
  private readonly byType = new Map<DistrictType, Building[]>();
  private readonly byRole = new Map<Role, Building[]>();
  private plazas: number[] = [];
  private presence = new Map<number, Npc[]>();
  /** How many people are at, or on their way to, each plaza and each leisure venue (kept up to date as people choose). */
  private readonly plazaLoad = new Map<number, number>();
  private readonly visitors = new Map<number, number>();
  /** Residents per 100 m block, so new households settle where it is not crowded. */
  private readonly blockPop = new Map<number, number>();
  private nextId = 0;
  private lastDayIndex = 0;
  private indexedVersion = -1;
  /** Roads that are shut to cars planning a route: the police have closed them (debris, a roadblock), or a disaster has frightened the traffic off them. */
  private closed: ReadonlySet<number> = new Set();
  private shutByPolice: ReadonlySet<number> = new Set();
  private shutByAlarm: ReadonlySet<number> = new Set();
  private readonly halfOf: (edge: number) => number;

  constructor(
    private readonly growth: CityGrowth,
    private readonly theme: Theme,
    seed: string | number,
  ) {
    this.rng = makeRng(seed, 'npcs');
    const half = (edge: number) => roadWidth(theme.roads, growth.city.roads.edges[edge]) / 2;
    this.halfOf = half;
    this.signals = new Signals(growth.city.roads, theme.streetscape.signals, half);
    this.router = new Router(growth.city.roads, { half, sidewalk: theme.streetscape.sidewalkWidth, signals: this.signals });
    for (const p of theme.npcs.professions) this.profs.set(p.name, p);
  }

  get time(): number {
    return this.ticks / TICKS_PER_DAY;
  }

  get count(): number {
    return this.npcs.length;
  }

  npc(id: number): Npc | undefined {
    return this.byId.get(id);
  }

  summary(): NpcSummary {
    const now = this.time;
    const s: NpcSummary = { count: this.npcs.length, adults: 0, children: 0, students: 0, sick: 0, employed: 0, unemployed: 0, homeless: 0, mood: 0 };
    let mood = 0;
    for (const n of this.npcs) {
      mood += moodOf(n.needs, n.health);
      if (n.home < 0) s.homeless++;
      if (n.health < 0.8) s.sick++;
      if (n.school >= 0) s.students++;
      if (ageOf(n, now) < 18) s.children++;
      else {
        s.adults++;
        if (n.job >= 0) s.employed++;
        else s.unemployed++;
      }
    }
    s.mood = this.npcs.length ? mood / this.npcs.length : 0;
    return s;
  }

  // ------------------------------------------------- god commands and queries

  private nearestNode(x: number, z: number): number {
    let best = -1;
    let bestD = Infinity;
    for (const n of this.growth.city.roads.nodes) {
      const d = Math.hypot(n.x - x, n.z - z);
      if (d < bestD) {
        bestD = d;
        best = n.id;
      }
    }
    return best;
  }

  private free(ids: number[]): Npc[] {
    return ids.map((id) => this.byId.get(id)).filter((n): n is Npc => !!n && !n.controlled);
  }

  private setOrder(n: Npc, kind: OrderKind, x: number, z: number, building: number, until: number): void {
    n.order = { kind, x, z, building, until };
    n.until = this.time; // re-decide on the next tick
  }

  /** "Go here": citizens walk to the spot and wait there. */
  orderGoto(ids: number[], x: number, z: number, hours = 3): CommandResult {
    const list = this.free(ids);
    for (const n of list) this.setOrder(n, 'goto', x, z, -1, this.time + hours * HOUR);
    return { ok: list.length, failed: ids.length - list.length, reason: list.length < ids.length ? 'possessed or missing' : undefined };
  }

  /**
   * Calls citizens out to clear wreckage at a point: the nearest free, healthy, working-age adults within `maxDist` (people in
   * the trades first, then whoever is closest) are ordered to the road junction nearest it, as if a god had sent them. Returns who
   * was called. (The order is lifted by `clearOrder`, or by taking charge of them with `possess`.)
   */
  callOut(x: number, z: number, count: number, maxDist: number, hours = 12): number[] {
    const now = this.time;
    const reach2 = (maxDist + 150) ** 2;
    const pool: { n: Npc; score: number }[] = [];
    for (const n of this.npcs) {
      if (n.controlled || n.order || n.plan || n.health < 0.8 || n.escort >= 0 || n.escortee >= 0 || n.activity === 'sleep' || n.activity === 'treatment') continue;
      if ((n.x - x) ** 2 + (n.z - z) ** 2 > reach2) continue; // (last known position: a rough screen first)
      const age = ageOf(n, now);
      if (age < 18 || age >= 65 || (n.phase === 'travel' && n.drive)) continue;
      const p = n.phase === 'inside' ? (this.currentDoor(n) ?? n) : this.positionOf(n);
      const d = Math.hypot(p.x - x, p.z - z);
      if (d > maxDist) continue;
      pool.push({ n, score: d - (personaOf(n, now).duty === 'construction' ? 90 : 0) });
    }
    pool.sort((a, b) => a.score - b.score);
    const chosen = pool.slice(0, count);
    for (const { n } of chosen) this.setOrder(n, 'cleanup', x, z, -1, now + hours * HOUR);
    return chosen.map((c) => c.n.id);
  }

  /** Whip up a riot: they gather at the spot, angry and unsafe, for a few hours. */
  orderRiot(ids: number[], x: number, z: number, hours = 3): CommandResult {
    const list = this.free(ids);
    for (const n of list) this.setOrder(n, 'riot', x, z, -1, this.time + hours * HOUR);
    if (list.length > 0) this.events.push({ id: this.nextEventId++, kind: 'riot', x, z, building: -1, start: this.time, until: this.time + hours * HOUR });
    return { ok: list.length, failed: ids.length - list.length };
  }

  /** Throw a party at a spot or building: the chosen citizens go, and sociable neighbours join in. */
  orderParty(ids: number[], x: number, z: number, building = -1, hours = 4): CommandResult {
    const list = this.free(ids);
    const until = this.time + hours * HOUR;
    const inside = building >= 0 && this.usable(building) ? building : -1;
    for (const n of list) this.setOrder(n, 'party', x, z, inside, until);
    let guests = 0;
    if (list.length > 0) {
      const chosen = new Set(list);
      const h = hourOf(this.time);
      for (const n of this.npcs) {
        if (guests >= 60) break;
        if (chosen.has(n) || n.controlled || n.order || n.health < 0.8 || ageOf(n, this.time) < 12) continue;
        if (n.activity === 'sleep' && (h >= 22 || h < 6)) continue;
        if (Math.hypot(n.x - x, n.z - z) > 300 || !this.rng.chance(0.25 + 0.5 * n.traits.sociability)) continue;
        this.setOrder(n, 'party', x, z, inside, until);
        guests++;
      }
      this.events.push({ id: this.nextEventId++, kind: 'party', x, z, building: inside, start: this.time, until });
    }
    return { ok: list.length, failed: ids.length - list.length, guests };
  }

  /** Give adults jobs at a building; each is retrained into a profession that works there. */
  orderWork(ids: number[], buildingId: number): CommandResult {
    const b = this.growth.building(buildingId);
    if (!b || !this.growth.isUsable(b)) return { ok: 0, failed: ids.length, reason: 'that building is not usable' };
    const style = this.growth.styleOf(b);
    const fits = this.theme.npcs.professions.filter((p) => (p.role ? p.role === style.role : b.type === p.workplace && !style.role));
    if (fits.length === 0) return { ok: 0, failed: ids.length, reason: `nobody works in a ${style.name.toLowerCase()}` };
    this.recount();
    let ok = 0;
    let reason: string | undefined;
    for (const n of this.free(ids)) {
      if (ageOf(n, this.time) < 18 || ageOf(n, this.time) >= 68) {
        reason ??= 'only working-age adults can be given jobs';
        continue;
      }
      if (this.jobCapacity(b) <= (this.workers.get(b.id) ?? 0)) {
        reason ??= `the ${style.name.toLowerCase()} has no free positions`;
        break;
      }
      const suited = fits.filter((p) => p.classes.includes(n.class));
      const p = suited.length ? suited[Math.floor(this.rng.next() * suited.length)] : fits[Math.floor(this.rng.next() * fits.length)];
      if (n.job >= 0) this.workers.set(n.job, Math.max(0, (this.workers.get(n.job) ?? 1) - 1));
      n.job = b.id;
      n.profession = p.name;
      this.applyOutfit(n, p);
      this.workers.set(b.id, (this.workers.get(b.id) ?? 0) + 1);
      this.note(n, `Was ordered to work as a ${p.name.toLowerCase()} at a ${style.name.toLowerCase()}`, true);
      n.until = this.time;
      ok++;
    }
    return { ok, failed: ids.length - ok, reason };
  }

  /** Move citizens into a house (as many as it has room for). */
  orderMoveIn(ids: number[], buildingId: number): CommandResult {
    const b = this.growth.building(buildingId);
    if (!b || !this.growth.isUsable(b) || !this.growth.isHome(b)) return { ok: 0, failed: ids.length, reason: 'that is not a home' };
    this.recount();
    let ok = 0;
    let reason: string | undefined;
    for (const n of this.free(ids)) {
      if (n.home === b.id) continue;
      if (this.freeHousing(b) <= 0) {
        reason ??= `the ${this.growth.styleOf(b).name.toLowerCase()} is full`;
        break;
      }
      if (n.home >= 0) this.residents.set(n.home, Math.max(0, (this.residents.get(n.home) ?? 1) - 1));
      this.moveIn(n, b, this.time);
      ok++;
    }
    return { ok, failed: ids.length - ok, reason };
  }

  /** Cancels standing orders. */
  clearOrder(ids: number[]): void {
    for (const n of this.free(ids)) {
      n.order = null;
      n.until = this.time;
    }
  }

  /** Everyone tied to a building: who lives, works and studies there, and who is inside right now. */
  occupants(buildingId: number): Occupants {
    const o: Occupants = { residents: [], workers: [], students: [], inside: [] };
    for (const n of this.npcs) {
      if (n.home === buildingId) o.residents.push(n.id);
      if (n.job === buildingId) o.workers.push(n.id);
      if (n.school === buildingId) o.students.push(n.id);
      if (n.phase === 'inside' && n.at === buildingId) o.inside.push(n.id);
    }
    return o;
  }

  // -------------------------------------------------- killing, reviving, making

  /** Where a citizen is now, which way they face, and whether they are out in the open (not in a building or a car). */
  whereabouts(n: Npc): { x: number; z: number; heading: number; outdoors: boolean } {
    if (n.phase === 'inside') {
      const door = this.currentDoor(n);
      return { x: door?.x ?? n.x, z: door?.z ?? n.z, heading: n.heading, outdoors: false };
    }
    const now = Math.max(this.smooth, this.time);
    const out = { x: 0, z: 0, heading: n.heading, vehicle: false, moving: false };
    if (n.controlled || n.phase === 'outside') {
      this.locate(n, now, out);
      return { x: out.x, z: out.z, heading: out.heading, outdoors: true };
    }
    // on the route they really walk (along the sidewalks), not the straight line between its ends, which crosses buildings
    if (!n.path && n.fromDoor && n.toDoor) n.path = this.follow(n);
    const p = this.positionOf(n);
    if (n.path) pointAlong(n.path, progress(n.path, now, clamp01((now - n.depart) / Math.max(1e-9, n.arrive - n.depart))), out);
    return { x: p.x, z: p.z, heading: out.heading, outdoors: !(n.drive && !n.hasCar) }; // (someone on a bus is out of reach)
  }

  /**
   * Citizens out in the open within `radius` of a point (walkers, people standing about, and the car owners driving by, but
   * not those indoors or riding a bus). Cheap enough to call every frame: travellers are first screened by their route's ends.
   */
  outdoorsNear(x: number, z: number, radius: number): { npc: Npc; x: number; z: number; heading: number }[] {
    const out: { npc: Npc; x: number; z: number; heading: number }[] = [];
    const r2 = radius * radius;
    for (const n of this.npcs) {
      if (n.phase === 'inside') continue;
      if (n.phase === 'travel' && n.fromDoor && n.toDoor) {
        const ax = n.fromDoor.x;
        const az = n.fromDoor.z;
        const dx = n.toDoor.x - ax;
        const dz = n.toDoor.z - az;
        const L2 = dx * dx + dz * dz || 1;
        const t = clamp01(((x - ax) * dx + (z - az) * dz) / L2);
        // routes bend, so the screen is generous
        if ((ax + dx * t - x) ** 2 + (az + dz * t - z) ** 2 > (radius + 0.6 * Math.sqrt(L2) + 40) ** 2) continue;
      }
      const w = this.whereabouts(n);
      if (!w.outdoors || (w.x - x) ** 2 + (w.z - z) ** 2 > r2) continue;
      out.push({ npc: n, x: w.x, z: w.z, heading: w.heading });
    }
    return out;
  }

  /**
   * Kills citizens. They are taken out of the simulation (home, job and relationships are cleaned up; the living forget
   * them), listed in the graveyard so they can be revived, and a body event is queued. `push(x, z)` gives the shove each
   * one is sent flying with. `quiet` leaves no body to show (someone vaporised, or one of too many to draw). `spot` gives somebody
   * indoors a place to be seen falling from (inside the building as it comes down, at some height) instead of dying out of sight.
   * Returns how many died.
   */
  eliminate(ids: readonly number[], cause: string, push?: (x: number, z: number) => Vec3, quiet = false, spot?: (n: Npc) => { x: number; y: number; z: number } | null, extra?: (n: Npc) => BodyExtra | undefined): number {
    const doomed: Npc[] = [];
    for (const id of ids) {
      const n = this.byId.get(id);
      if (n && !doomed.includes(n)) doomed.push(n);
    }
    if (doomed.length === 0) return 0;
    const now = this.time;
    for (const n of doomed) {
      const w = this.whereabouts(n);
      const seen = quiet ? null : spot?.(n) ?? null;
      const x = seen?.x ?? w.x;
      const z = seen?.z ?? w.z;
      const shove = push?.(x, z) ?? { x: 0, y: 0, z: 0 };
      n.controlled = false;
      n.labour = false;
      this.note(n, `Died: ${cause}`, true, now);
      this.bodies.push({ kind: 'dead', id: n.id, name: fullName(n), x, z, heading: w.heading, push: shove, hidden: (!w.outdoors && !seen) || quiet, cause, look: { ...n.outfit }, at: now, ...(seen ? { lift: seen.y } : {}), ...(extra?.(n) ?? {}) });
      this.graveyard.unshift({ npc: n, x: w.x, z: w.z, cause, at: now });
      // (their place is filled by someone else, but not at once and not here)
      const u = (n.id * 0.6180339887) % 1;
      this.deaths.push({ x: w.x, z: w.z, at: now, ready: now + REPLACE_WAIT[0] + (REPLACE_WAIT[1] - REPLACE_WAIT[0]) * u, replaced: false });
      if (this.deaths.length > 600) this.deaths.splice(0, this.deaths.length - 600);
      this.byId.delete(n.id);
      n.alive = false;
    }
    if (this.graveyard.length > 300) this.graveyard.length = 300;
    const gone = new Set(doomed);
    this.npcs.splice(0, this.npcs.length, ...this.npcs.filter((n) => !gone.has(n)));
    const goneIds = new Set(doomed.map((n) => n.id));
    for (const n of this.npcs) {
      n.family = n.family.filter((id) => !goneIds.has(id));
      n.friends = n.friends.filter((id) => !goneIds.has(id));
      n.enemies = n.enemies.filter((id) => !goneIds.has(id));
      if (n.plan && goneIds.has(n.plan.with)) n.plan = null;
    }
    for (const [node, list] of this.presence) this.presence.set(node, list.filter((n) => !gone.has(n)));
    this.recount();
    return doomed.length;
  }

  /**
   * Knocks a citizen off their feet, to be shown as a ragdoll: they are taken out of the AI's hands (as when possessed) until
   * `standUp`. Returns the body event (queued only if `queue`), or null if they cannot be reached (indoors, or in a car).
   */
  knockDown(id: number, push: Vec3, queue = true, extra?: BodyExtra): BodyEvent | null {
    const n = this.byId.get(id);
    if (!n || n.controlled) return null;
    const w = this.whereabouts(n);
    if (!w.outdoors) return null;
    this.possess(id);
    n.x = w.x;
    n.z = w.z;
    n.heading = w.heading;
    const e: BodyEvent = { kind: 'knocked', id, name: fullName(n), x: w.x, z: w.z, heading: w.heading, push, hidden: false, cause: 'knocked down', look: { ...n.outfit }, at: this.time, ...(extra ?? {}) };
    if (queue) this.bodies.push(e);
    return e;
  }

  /**
   * Leaves the body of someone who is not a citizen (a police officer, a firefighter) where they fell, to be shown as a ragdoll: they
   * are not taken out of anything, there is only the body. `id` must be one no citizen has (negative).
   */
  leaveBody(e: Omit<BodyEvent, 'at' | 'hidden' | 'kind'>): void {
    this.bodies.push({ ...e, kind: 'dead', hidden: false, at: this.time });
  }

  /** Blood on a citizen's clothes: their shirt and trousers are stained dark red, more with `amount` (0..1), and stay so. */
  stain(id: number, amount: number): void {
    const n = this.byId.get(id);
    if (!n || amount <= 0) return;
    const mix = (hex: string, k: number): string => {
      const c = parseInt(hex.replace('#', ''), 16);
      const ch = (sh: number, to: number) => Math.round(((c >> sh) & 255) * (1 - k) + to * k);
      return '#' + ((ch(16, 120) << 16) | (ch(8, 12) << 8) | ch(0, 14)).toString(16).padStart(6, '0');
    };
    n.outfit.shirt = mix(n.outfit.shirt, Math.min(0.75, 0.25 + 0.55 * amount));
    n.outfit.pants = mix(n.outfit.pants, Math.min(0.5, 0.12 + 0.4 * amount));
  }

  /** A knocked-down citizen gets up where they lie, and carries on with their day. */
  standUp(id: number, x: number, z: number): boolean {
    const n = this.byId.get(id);
    if (!n?.controlled) return false;
    n.x = x;
    n.z = z;
    return this.release(id);
  }

  /** Brings a dead citizen back to life where they fell, with their home, job and relationships restored as far as they still exist. */
  revive(id: number): Npc | null {
    const i = this.graveyard.findIndex((g) => g.npc.id === id);
    if (i < 0 || this.npcs.length >= MAX_NPCS) return null;
    const [g] = this.graveyard.splice(i, 1);
    const n = g.npc;
    const now = this.time;
    n.alive = true;
    n.health = 1;
    n.controlled = false;
    n.order = null;
    n.plan = null;
    n.path = null;
    n.drive = false;
    n.moving = false;
    n.at = -1;
    n.node = -1;
    n.phase = 'outside';
    n.activity = 'idle';
    n.x = g.x;
    n.z = g.z;
    const door = this.router.nearestDoor(g.x, g.z);
    n.fromDoor = door;
    n.toDoor = door;
    n.until = now;
    n.lastTick = this.ticks;
    n.needs.hunger = Math.max(n.needs.hunger, 0.6);
    n.needs.sleep = Math.max(n.needs.sleep, 0.6);
    n.needs.safety = Math.min(n.needs.safety, 0.4);
    this.recount();
    // their home, work and school are theirs again only if still standing and with room
    const home = this.growth.building(n.home);
    if (!home || !this.growth.isUsable(home) || this.freeHousing(home) <= 0) {
      n.home = -1;
      n.homelessSince = now;
    }
    const job = this.growth.building(n.job);
    if (!job || !this.growth.isUsable(job) || this.jobCapacity(job) <= (this.workers.get(job.id) ?? 0)) {
      if (n.job >= 0) n.profession = ageOf(n, now) < 18 ? CHILD : UNEMPLOYED;
      n.job = -1;
    }
    const school = this.growth.building(n.school);
    if (!school || !this.growth.isUsable(school) || this.seatCapacity(school) <= (this.students.get(school.id) ?? 0)) n.school = -1;
    for (const key of ['family', 'friends', 'enemies'] as const) {
      n[key] = n[key].filter((other) => this.byId.has(other));
      for (const other of n[key]) {
        const o = this.byId.get(other)!;
        if (!o[key].includes(n.id)) o[key].push(n.id);
      }
    }
    this.npcs.push(n);
    this.byId.set(n.id, n);
    this.recount();
    this.note(n, 'Was brought back to life', true, now);
    return n;
  }

  /**
   * Makes a new citizen at (x, z) to the god's specification. They stand on the nearest sidewalk, take a home with room if
   * there is one (else they are homeless, and leave town if that goes on), and a job of their profession if there is an opening.
   * Null if the town is full.
   */
  spawnNpc(spec: SpawnSpec, x: number, z: number): Npc | null {
    if (this.npcs.length >= MAX_NPCS) return null;
    const rng = this.rng;
    const now = this.time;
    let near: Building | undefined;
    let nearD = Infinity;
    for (const b of this.growth.buildings) {
      const d = Math.hypot(b.x - x, b.z - z);
      if (d < nearD) {
        nearD = d;
        near = b;
      }
    }
    if (!near) return null;
    const age = Math.max(0, Math.min(90, spec.age ?? rng.int(19, 50)));
    const prof = spec.profession ? this.profs.get(spec.profession) : undefined;
    const cls: NpcClass = prof ? prof.classes[0] : this.classOfHome(near);
    const n = this.makeNpc(spec.surname || rng.pick(this.theme.npcs.names.last), age, cls, near, now);
    if (spec.name) n.name = spec.name;
    if (spec.traits) {
      for (const k of ['sociability', 'diligence', 'thrift', 'courage'] as const) if (spec.traits[k] !== undefined) n.traits[k] = clamp01(spec.traits[k]!);
      n.tags = traitTags(n.traits);
    }
    if (spec.hasCar !== undefined) n.hasCar = spec.hasCar && age >= 18;
    // out on the street, homeless until housed
    n.home = -1;
    n.homelessSince = now;
    const spot = this.standNear(x, z);
    n.phase = 'outside';
    n.at = -1;
    n.node = -1;
    n.fromDoor = spot.door;
    n.toDoor = spot.door;
    n.x = spot.x;
    n.z = spot.z;
    n.stand = { x: spot.x, z: spot.z };
    this.npcs.push(n);
    this.byId.set(n.id, n);
    this.note(n, 'Appeared out of nowhere', true, now);
    const home = this.findHome(n);
    if (home) this.moveIn(n, home, now);
    if (age >= 18 && age < 68) {
      const b = prof ? this.pickWorkplace(prof, home ?? undefined) : null;
      if (prof && b) {
        n.job = b.id;
        n.profession = prof.name;
        this.applyOutfit(n, prof);
        this.workers.set(b.id, (this.workers.get(b.id) ?? 0) + 1);
        this.note(n, `Started work as a ${prof.name.toLowerCase()} at a ${this.growth.styleOf(b).name.toLowerCase()}`, true, now);
      } else if (!prof && home) this.assignJob(n, now);
    }
    if (spec.shirt) n.outfit.shirt = spec.shirt;
    if (spec.pants) n.outfit.pants = spec.pants;
    if (spec.hat !== undefined) n.outfit.hat = spec.hat;
    if (spec.skin !== undefined) n.outfit.skin = Math.max(0, Math.min(4, Math.round(spec.skin)));
    n.until = now;
    return n;
  }

  /** Takes direct control of a citizen; they are put out on the street if they were indoors or travelling. */
  possess(id: number): boolean {
    const n = this.byId.get(id);
    if (!n || n.controlled) return false;
    const door = n.phase === 'travel' ? null : this.currentDoor(n);
    if (n.phase === 'inside' && door) {
      n.x = door.x;
      n.z = door.z;
    } else if (n.phase === 'travel') {
      const p = this.positionOf(n);
      n.x = p.x;
      n.z = p.z;
    }
    n.order = null;
    n.plan = null;
    n.controlled = true;
    n.phase = 'outside';
    n.at = -1;
    n.node = -1;
    n.drive = false;
    n.path = null;
    n.moving = false;
    return true;
  }

  /** Player input for a possessed citizen. */
  steer(id: number, x: number, z: number, heading: number, moving: boolean): void {
    const n = this.byId.get(id);
    if (!n || !n.controlled) return;
    n.x = x;
    n.z = z;
    n.heading = heading;
    n.moving = moving;
  }

  /** Hands a possessed citizen back to the AI, wherever they were left. */
  release(id: number): boolean {
    const n = this.byId.get(id);
    if (!n || !n.controlled) return false;
    const spot = this.standNear(n.x, n.z, true, n);
    n.controlled = false;
    n.moving = false;
    n.phase = 'outside';
    n.at = -1;
    n.node = -1;
    n.activity = 'idle';
    n.fromDoor = spot.door;
    n.toDoor = spot.door;
    n.stand = { x: spot.x, z: spot.z };
    n.until = this.time;
    n.lastTick = this.ticks;
    return true;
  }

  // ---------------------------------------------------------------- ticking

  tick(): void {
    const tk = this.ticks++;
    const now = this.time;
    this.indexPresence();
    this.refreshLoad();

    const dayIndex = Math.floor(now + START_HOUR / 24);
    if (dayIndex > this.lastDayIndex) {
      this.lastDayIndex = dayIndex;
      for (const n of this.npcs) if (n.home >= 0 && ageOf(n, now) >= 18) n.cash -= RENT[n.class] / 2;
    }

    const f = this.focus;
    const lod = f !== null;
    for (let i = 0; i < this.npcs.length; i++) {
      const n = this.npcs[i];
      const near = !lod || (!this.forceAggregate && Math.hypot(n.x - f!.x, n.z - f!.z) < f!.radius);
      if (near || ((tk + i) & 3) === 0) {
        const k = Math.min(24, this.ticks - n.lastTick);
        n.lastTick = this.ticks;
        this.update(n, k, now);
      }
    }
  }

  /** Counts who is where, so the choosers can steer people away from crowded plazas and venues. */
  private refreshLoad(): void {
    this.plazaLoad.clear();
    this.visitors.clear();
    const add = (m: Map<number, number>, k: number) => m.set(k, (m.get(k) ?? 0) + 1);
    for (const n of this.npcs) {
      if (n.phase === 'outside' && n.node >= 0) add(this.plazaLoad, n.node);
      else if (n.phase === 'travel') {
        if (n.destKind === 'plaza') add(this.plazaLoad, n.dest);
        else if (n.dest !== n.home && n.dest !== n.job && n.dest !== n.school) add(this.visitors, n.dest);
      } else if (n.phase === 'inside' && n.at >= 0 && n.at !== n.home && n.at !== n.job && n.at !== n.school) add(this.visitors, n.at);
    }
  }

  private indexPresence(): void {
    this.presence.clear();
    for (const n of this.npcs)
      if (n.phase === 'outside' && n.activity === 'socialize') {
        const list = this.presence.get(n.node);
        if (list) list.push(n);
        else this.presence.set(n.node, [n]);
      }
  }

  private update(n: Npc, k: number, now: number): void {
    this.stats.evals++;
    const hrs = (k / TICKS_PER_DAY) * 24;
    const nd = n.needs;
    const asleep = n.activity === 'sleep' && n.phase !== 'travel';
    nd.hunger -= (asleep ? 0.02 : 0.05) * hrs;
    nd.sleep += (asleep ? 0.14 : -0.04) * hrs;
    const mixing = n.activity === 'socialize' && n.phase !== 'travel';
    const crowd = mixing && n.phase === 'outside' ? (this.presence.get(n.node)?.length ?? 0) : 0;
    nd.social += mixing ? (crowd > 1 || n.phase === 'inside' ? 0.28 : 0.06) * hrs : n.activity === 'school' && n.phase === 'inside' ? 0.1 * hrs : -0.025 * hrs;
    nd.safety += ((n.home >= 0 ? this.homeSafety(n) : 0.25) - nd.safety) * Math.min(1, 0.4 * hrs);
    if (n.activity === 'work' && n.phase === 'inside') n.cash += (this.profs.get(n.profession)?.wage ?? 0) * hrs;
    if (n.activity === 'party' && n.phase !== 'travel') nd.social += 0.45 * hrs;
    else if (n.activity === 'riot' && n.phase !== 'travel') {
      nd.social += 0.12 * hrs;
      nd.safety -= 0.25 * hrs; // rioting is dangerous
    }
    nd.hunger = clamp01(nd.hunger);
    nd.sleep = clamp01(nd.sleep);
    nd.social = clamp01(nd.social);
    nd.safety = clamp01(nd.safety);
    nd.money = clamp01(n.cash / 150);

    if (n.controlled) return; // a player is steering this citizen
    if (n.escort >= 0 && !this.byId.has(n.escort)) this.unescort(n); // (their parent is gone)
    if (crowd > 1 && this.rng.chance(0.05 * k)) this.meet(n, now);

    // illness: the odds are higher in unsafe places; rest helps, hospitals cure
    if (n.health >= 1) {
      if (this.rng.chance(0.0003 * hrs * (1.6 - nd.safety))) {
        n.health = 0.4;
        this.stats.illnesses++;
        this.note(n, 'Fell ill', true, now);
      }
    } else n.health = Math.min(1, n.health + (asleep ? 0.4 : 0.2) * (hrs / 24));

    if (n.phase === 'travel') {
      // a god's order cuts a trip short: the citizen stops where they are and sets off for the new place
      if (n.order && n.activity !== n.order.kind && now < n.order.until) this.interrupt(n, now);
      else if (now >= n.arrive) this.arrive(n, now); // and check straight away whether anything urgent came up on the way
      else {
        this.estimatePosition(n, now);
        return;
      }
    }
    if (now >= n.until || this.urgent(n)) this.decide(n, now);
  }

  /** Where a citizen is right now, following the route they were seen on if there is one. */
  private positionOf(n: Npc): { x: number; z: number } {
    const a = n.fromDoor;
    const b = n.toDoor;
    if (n.phase !== 'travel' || !a || !b) return { x: n.x, z: n.z };
    const now = Math.max(this.smooth, this.time);
    const frac = clamp01((now - n.depart) / Math.max(1e-9, n.arrive - n.depart));
    if (n.path) {
      const o = { x: 0, z: 0, heading: 0 };
      pointAlong(n.path, progress(n.path, now, frac), o);
      return o;
    }
    return { x: a.x + (b.x - a.x) * frac, z: a.z + (b.z - a.z) * frac };
  }

  /** Stops a trip: the citizen stands on the nearest sidewalk and decides again. */
  private interrupt(n: Npc, now: number): void {
    const p = this.positionOf(n);
    const spot = this.standNear(p.x, p.z, true, n);
    n.phase = 'outside';
    n.at = -1;
    n.node = -1;
    n.path = null;
    n.drive = false;
    n.x = p.x;
    n.z = p.z;
    n.fromDoor = spot.door;
    n.toDoor = spot.door;
    n.stand = { x: spot.x, z: spot.z };
    n.until = now;
  }

  private homeSafety(n: Npc): number {
    const b = this.growth.building(n.home);
    return b ? this.growth.districtSafety(this.growth.city.lots[b.lot].district) : 0.25;
  }

  private urgent(n: Npc): boolean {
    const nd = n.needs;
    if (nd.hunger < 0.1 && n.activity !== 'eat' && !(n.activity === 'sleep' && n.phase === 'inside' && nd.sleep < 0.5)) return true;
    if (n.health < 0.8 && (n.activity === 'work' || n.activity === 'school')) return true;
    if (n.activity === 'work' && n.phase === 'inside' && nd.hunger < 0.8 && n.lunchDay !== dayIndexOf(this.time)) {
      const h = hourOf(this.time);
      if (h >= lunchStart(n) && h < LUNCH[1]) return true;
    }
    return nd.sleep < 0.05 && n.activity !== 'sleep';
  }

  /** Whether this citizen's shift falls on the given day: weekdays for most, a five-in-seven rota for round-the-clock services. */
  private worksToday(n: Npc, shift: Shift, now: number): boolean {
    const day = shift === 'night' ? now - 8 * HOUR : now; // a night shift belongs to the day it started
    const dow = dayOfWeek(day);
    const role = n.job >= 0 ? this.roleOf(n.job) : undefined;
    return role && SEVEN_DAY.has(role) ? (dow + n.id) % 7 < 5 : dow < 5;
  }

  /** Time to leave: the trip takes as long as it takes, so those who live far away set out earlier than those next door. */
  private timeToWork(n: Npc, shift: Shift, h: number): boolean {
    const { start, end } = SHIFT[shift];
    const lead = Math.min(3, this.commuteHours(n, n.job) + 0.25);
    const x = h < start - lead ? h + 24 : h;
    return x >= start - lead && x < end;
  }

  private commuteHours(n: Npc, building: number): number {
    const from = this.currentDoor(n);
    const to = this.doorOfBuilding(building);
    if (!from || !to) return 1;
    const dist = Math.hypot(from.x - to.x, from.z - to.z);
    const drive = this.usesVehicle(n, dist);
    return this.tripDays(dist, drive, n) * 24;
  }

  /** How long a trip of this straight-line distance takes, with an allowance for waiting at signals. */
  private tripDays(dist: number, drive: boolean, n?: Npc, leisure = false): number {
    const pace = n ? walkPace(n.id) * paceFactor(personaOf(n, this.time), leisure, n.bags) : 1;
    const move = (dist * 1.25) / (drive ? WALK_PER_DAY * DRIVE_SPEEDUP : WALK_PER_DAY * pace);
    if (!this.signals.enabled) return move;
    // junctions crossed x the average wait at one (a car meets a red about half the time; a walker crosses only some roads)
    return move + ((dist * 1.25) / this.theme.roads.spacing) * (drive ? 0.11 : 0.06) * SIGNAL_CYCLE;
  }

  private usesVehicle(n: Npc, dist: number): boolean {
    return (n.hasCar && dist > DRIVE_MIN_DIST) || dist > TAXI_DIST;
  }

  /** Whether customers can go there at this hour. */
  private isOpen(b: Building, h: number): boolean {
    const role = this.growth.styleOf(b).role;
    const w = role ? OPEN[role] : undefined;
    if (!w) return true;
    const x = h < w[0] && w[1] > 24 ? h + 24 : h;
    return x >= w[0] && x < w[1];
  }

  // ------------------------------------------------------------- decisions

  private choose(n: Npc, h: number, now: number): Activity {
    const nd = n.needs;
    const rng = this.rng;
    const prof = n.job >= 0 ? this.profs.get(n.profession) : undefined;
    const sick = n.health < 0.8;
    const sleepWindow = prof?.shift === 'night' ? h >= 10 && h < 18 : h >= 22 || h < 6;
    let best: Activity = 'idle';
    let bestU = 0.12 + rng.next() * 0.06;
    const consider = (a: Activity, u: number) => {
      u += rng.next() * 0.06;
      if (u > bestU) {
        bestU = u;
        best = a;
      }
    };
    const weekend = dayOfWeek(now) >= 5;
    // tired people nap by day only when worn out; the night's sleep is what the sleep window is for
    consider('sleep', (1 - nd.sleep) ** 1.6 * 1.5 * (sleepWindow || nd.sleep < 0.3 ? 1 : 0.4) + (sleepWindow ? 0.9 : 0));
    if (!sick && prof && ageOf(n, now) >= 18 && this.worksToday(n, prof.shift, now) && this.timeToWork(n, prof.shift, h)) consider('work', 1.2 + 0.3 * n.traits.diligence);
    if (!sick && n.school >= 0 && !weekend && h >= SCHOOL_START - Math.min(2, this.commuteHours(n, n.school) + 0.2) && h < SCHOOL_END) consider('school', 1.3);
    if (n.plan && now < n.plan.until && this.usable(n.plan.building) && !sick) consider('socialize', 1.7);
    // a lunch break: workers step out to eat mid-shift, once a day
    if (!sick && n.activity === 'work' && n.phase === 'inside' && h >= lunchStart(n) && h < LUNCH[1] && n.lunchDay !== dayIndexOf(now) && nd.hunger < 0.8) consider('eat', 1.9);
    if (sick) {
      if ((this.byRole.get('hospital')?.length ?? 0) > 0) consider('treatment', 1.7);
      else consider('sleep', 1.0); // no hospital: stay in bed
    }
    consider('eat', (1 - nd.hunger) ** 2 * 1.8);
    consider('socialize', (1 - nd.social) ** 1.5 * (0.5 + 0.8 * n.traits.sociability) + (h >= 17 && h < 22 ? 0.25 : 0) + (weekend && h >= 10 && h < 23 ? 0.3 : 0));
    if (n.cash > 60 && ((h >= 16 && h < 21) || (weekend && h >= 10 && h < 20))) consider('shop', (weekend ? 0.45 : 0.3) * (1.2 - n.traits.thrift));
    return best;
  }

  /** A citizen decides what to do next; a child out with them is brought along or let go. */
  private decide(n: Npc, now: number): void {
    if (n.escort >= 0) this.unescort(n); // (a child who decides for themselves is on their own)
    const at = n.at;
    const node = n.node;
    this.decideAlone(n, now);
    if (n.escortee >= 0) this.bring(n, at, node);
  }

  /** Ends the arrangement by which a child was out with a parent. */
  private unescort(kid: Npc): void {
    const parent = this.byId.get(kid.escort);
    if (parent && parent.escortee === kid.id) parent.escortee = -1;
    kid.escort = -1;
    if (kid.until === Infinity) kid.until = this.time;
  }

  /** A parent who has just set off takes the child who is with them along (walking together, the same route and timing); otherwise the child is let go. */
  private bring(n: Npc, at: number, node: number): void {
    const kid = this.byId.get(n.escortee);
    if (!kid || kid.escort !== n.id) {
      n.escortee = -1;
      return;
    }
    if (kid.phase === 'travel' && kid.depart === n.depart) return; // setting out together just now
    if (n.phase === 'travel' && !n.drive && kid.phase !== 'travel' && kid.at === at && kid.node === node && n.activity !== 'work' && n.activity !== 'school') this.mirror(kid, n);
    else this.unescort(kid);
  }

  /** Puts a child on the same trip as the adult leading them: same doors, same departure and arrival, walking just beside them. */
  private mirror(kid: Npc, lead: Npc): void {
    Object.assign(kid, {
      activity: lead.activity, destKind: lead.destKind, dest: lead.dest, fromDoor: lead.fromDoor, toDoor: lead.toDoor, drive: false, phase: 'travel' as const,
      at: -1, node: -1, depart: lead.depart, arrive: lead.arrive, path: null, x: lead.x, z: lead.z, escort: lead.id, until: Infinity,
    });
    kid.lane = Math.max(-1, Math.min(1, lead.lane + 0.25));
    lead.escortee = kid.id;
  }

  /** A child of the household who is at home with this adult and free to go out. */
  private freeChild(n: Npc, now: number): Npc | null {
    if (n.phase !== 'inside' || n.at !== n.home || n.escortee >= 0) return null;
    const h = hourOf(now);
    if (h < 8 || h >= 20) return null;
    for (const id of n.family) {
      const k = this.byId.get(id);
      if (!k || k.home !== n.home || k.escort >= 0 || k.controlled || k.order || k.health < 0.8 || k.phase !== 'inside' || k.at !== n.home) continue;
      const age = ageOf(k, now);
      if (age >= 13 || age < 3 || k.activity === 'sleep' || (k.school >= 0 && dayOfWeek(now) < 5 && h < SCHOOL_END)) continue;
      return k;
    }
    return null;
  }

  private decideAlone(n: Npc, now: number): void {
    this.finish(n);
    const o = n.order;
    if (o) {
      if (now >= o.until) n.order = null;
      else {
        n.activity = o.kind;
        if (o.building >= 0 && this.usable(o.building)) this.go(n, 'building', o.building, now);
        else {
          const node = this.nearestNode(o.x, o.z);
          if (node >= 0) this.go(n, 'plaza', node, now);
          else n.until = now + HOUR;
        }
        return;
      }
    }
    const a = this.choose(n, hourOf(now), now);
    n.activity = a;
    switch (a) {
      case 'work':
        this.go(n, 'building', n.job, now);
        break;
      case 'school':
        this.go(n, 'building', n.school, now);
        break;
      case 'treatment': {
        const hospital = this.pickRole(n, ['hospital']);
        if (hospital >= 0) this.go(n, 'building', hospital, now);
        else this.goHome(n, now);
        break;
      }
      case 'eat': {
        const price = MEAL_PRICE[n.class];
        const atWork = n.phase === 'inside' && n.job >= 0 && n.at === n.job;
        // thrifty and poor people cook at home; anyone at work eats out nearby
        const cook = !atWork && n.home >= 0 && this.rng.chance(0.2 + 0.55 * n.traits.thrift + (n.class === 'poor' ? 0.2 : n.class === 'rich' ? -0.2 : 0));
        const eateries: readonly Role[] = ['restaurant', 'cafe', 'tavern', 'market', 'store'];
        const shop = cook || n.cash < price ? -1 : atWork ? this.pickNear(n, eateries, hourOf(now), LUNCH_RADIUS) : this.pickRole(n, eateries);
        if (shop >= 0) this.go(n, 'building', shop, now);
        else if (atWork && n.health >= 0.8) {
          // nowhere close to eat: a packed lunch at the desk, and carry on
          n.lunchDay = dayIndexOf(now);
          n.needs.hunger = clamp01(n.needs.hunger + 0.35);
          n.activity = 'work';
          const prof = this.profs.get(n.profession);
          n.until = now + (prof ? hoursUntilShiftEnd(hourOf(now), prof.shift) : 1) * HOUR;
        } else this.goHome(n, now);
        break;
      }
      case 'shop': {
        const shop = this.pickRole(n, ['store', 'mall', 'market']);
        if (shop >= 0) this.go(n, 'building', shop, now);
        else this.goHome(n, now);
        break;
      }
      case 'socialize': {
        const h = hourOf(now);
        const plan = n.plan && now < n.plan.until && this.usable(n.plan.building) ? n.plan : null;
        if (plan) {
          this.go(n, 'building', plan.building, now);
          break;
        }
        n.plan = null;
        // a parent at home with a child takes them out (the park, a cafe, a square), the two walking there together
        const kid = ageOf(n, now) >= 18 ? this.freeChild(n, now) : null;
        if (kid && this.rng.chance(0.5)) {
          const venue = this.pickRole(n, LEISURE, h);
          const plaza = venue < 0 ? this.pickPlaza(n) : -1;
          if (venue >= 0 || (plaza >= 0 && (this.plazaLoad.get(plaza) ?? 0) < PLAZA_CAP * 1.6)) {
            if (venue >= 0) this.go(n, 'building', venue, now);
            else this.go(n, 'plaza', plaza, now);
            if (n.phase === 'travel' && !n.drive) {
              this.mirror(kid, n);
              this.note(n, `Took ${kid.name} out`, false, now);
            }
            break;
          }
        }
        const roll = this.rng.next();
        const worship = dayOfWeek(now) === 6 && h >= 9 && h < 12 && roll < 0.4 ? this.pickRole(n, ['church'], h) : -1;
        if (worship >= 0) {
          this.go(n, 'building', worship, now);
          break;
        }
        if (roll >= 0.4 && roll < 0.7 && this.arrangeMeetup(n, now)) break;
        const friendHome = roll < 0.25 ? this.friendHome(n) : -1;
        const outing = roll >= 0.25 && roll < 0.7 ? this.pickRole(n, LEISURE, h) : -1;
        const plaza = this.pickPlaza(n);
        if (friendHome >= 0) this.go(n, 'building', friendHome, now);
        else if (outing >= 0) this.go(n, 'building', outing, now);
        else if (plaza >= 0 && (this.plazaLoad.get(plaza) ?? 0) < PLAZA_CAP * 1.6) this.go(n, 'plaza', plaza, now);
        else this.goHome(n, now); // (no room on any corner: spend the evening at home)
        break;
      }
      default: // sleep, idle
        this.goHome(n, now);
    }
  }

  /** Applies the effect of the activity that just ended. */
  private finish(n: Npc): void {
    if (n.phase === 'travel') return;
    const nd = n.needs;
    if (n.activity === 'eat') {
      const h = hourOf(this.time);
      if (h >= LUNCH[0] && h < LUNCH[1] + 1) n.lunchDay = dayIndexOf(this.time);
      if (n.at >= 0 && n.at !== n.home) {
        n.cash -= MEAL_PRICE[n.class];
        nd.hunger = clamp01(nd.hunger + 0.85);
      } else if (n.at >= 0) {
        n.cash -= 2;
        nd.hunger = clamp01(nd.hunger + 0.7);
      } else nd.hunger = clamp01(nd.hunger + 0.5); // scavenging outdoors
    } else if (n.activity === 'shop' && n.at >= 0) {
      n.cash -= 15 + 40 * (1 - n.traits.thrift);
      nd.social = clamp01(nd.social + 0.08);
      n.bags = true; // (carried home)
    } else if (n.activity === 'treatment' && n.at >= 0) {
      n.cash -= Math.min(Math.max(n.cash, 0), TREATMENT_FEE[n.class]);
      n.health = 1;
      this.stats.treatments++;
      this.note(n, 'Was treated at the hospital and recovered', true, this.time);
    } else if (n.activity === 'socialize' && n.at >= 0 && n.at !== n.home) {
      const role = this.roleOf(n.at);
      if (role) n.cash -= Math.min(Math.max(n.cash, 0), LEISURE_COST[role] ?? 0);
    }
    if (n.activity === 'socialize' && n.at >= 0 && n.plan?.building === n.at) n.plan = null; // the meeting happened
  }

  /** Agrees a time and place with a friend: both head for the same venue. False if no friend is free or nothing is open. */
  private arrangeMeetup(n: Npc, now: number): boolean {
    if (n.friends.length === 0) return false;
    const f = this.byId.get(n.friends[Math.floor(this.rng.next() * n.friends.length)]);
    if (!f || f.controlled || f.order || f.plan || f.health < 0.8 || f.phase === 'travel' || ageOf(f, now) < 12) return false;
    if (f.activity === 'sleep' || f.activity === 'work' || f.activity === 'school' || f.activity === 'treatment') return false;
    const venue = this.pickRole(n, MEET_PLACES, hourOf(now));
    if (venue < 0) return false;
    const until = now + 3 * HOUR;
    n.plan = { building: venue, until, with: f.id };
    f.plan = { building: venue, until, with: n.id };
    f.until = now; // decides again on its next tick, and now wants to go
    const what = this.growth.styleOf(this.growth.building(venue)!).name.toLowerCase();
    this.note(n, `Arranged to meet ${fullName(f)} at a ${what}`, false, now);
    this.note(f, `Arranged to meet ${fullName(n)} at a ${what}`, false, now);
    this.go(n, 'building', venue, now);
    return true;
  }

  private goHome(n: Npc, now: number): void {
    if (n.home >= 0) this.go(n, 'building', n.home, now);
    else {
      const plaza = this.pickPlaza(n);
      if (plaza >= 0) this.go(n, 'plaza', plaza, now);
      else n.until = now + HOUR;
    }
  }

  private go(n: Npc, kind: 'building' | 'plaza', dest: number, now: number): void {
    const to = kind === 'building' ? this.doorOfBuilding(dest) : this.plazaDoor(dest);
    if (!to) {
      n.until = now + HOUR;
      return;
    }
    const from = this.currentDoor(n);
    n.destKind = kind;
    n.dest = dest;
    n.toDoor = to;
    if (!from || from.key === to.key) {
      this.arrive(n, now);
      return;
    }
    n.fromDoor = from;
    if (kind === 'plaza') this.plazaLoad.set(dest, (this.plazaLoad.get(dest) ?? 0) + 1);
    else if (dest !== n.home && dest !== n.job && dest !== n.school) this.visitors.set(dest, (this.visitors.get(dest) ?? 0) + 1);
    const dist = Math.hypot(from.x - to.x, from.z - to.z);
    n.stand = null;
    n.drive = this.usesVehicle(n, dist);
    // free time is spent at a person's own pace: a jogger runs, a dog walker or a tourist ambles
    const leisure = n.activity === 'socialize' || n.activity === 'idle';
    n.jog = !n.drive && leisure && dist > 30 && habitOf(n.id, ageOf(n, now)) === 'jogger';
    n.phase = 'travel';
    n.at = -1;
    n.node = -1;
    // people set off at some moment within the tick, so a rush hour is a stream and not a column of cars in one spot
    n.depart = now + this.rng.next() / TICKS_PER_DAY;
    n.path = null;
    n.x = from.x;
    n.z = from.z;
    n.arrive = n.depart + Math.max(this.tripDays(dist, n.drive, n, leisure), 0.5 / TICKS_PER_DAY);
  }

  private arrive(n: Npc, now: number): void {
    const to = n.toDoor!;
    n.phase = n.destKind === 'building' ? 'inside' : 'outside';
    n.at = n.destKind === 'building' ? n.dest : -1;
    n.node = n.destKind === 'plaza' ? n.dest : -1;
    n.fromDoor = to;
    n.path = null;
    n.x = to.x;
    n.z = to.z;
    n.jog = false;
    // home at last: the shopping is put down, and a child who came with a parent is on their own again
    if (n.destKind === 'building' && n.dest === n.home) {
      n.bags = false;
      if (n.escort >= 0) this.unescort(n);
      const kid = n.escortee >= 0 ? this.byId.get(n.escortee) : undefined;
      if (kid) this.unescort(kid);
      n.escortee = -1;
    }
    n.until = n.escort >= 0 ? Infinity : now + this.duration(n, now);
  }

  /** When someone who works today must set out to be on time (an alarm clock, half an hour earlier for sleepers); Infinity if not. */
  private departureBy(n: Npc, now: number): number {
    if (n.health < 0.8) return Infinity;
    let best = Infinity;
    const prof = n.job >= 0 ? this.profs.get(n.profession) : undefined;
    if (prof && ageOf(n, now) >= 18) {
      const lead = Math.min(3, this.commuteHours(n, n.job) + 0.25);
      let dh = SHIFT[prof.shift].start - lead - hourOf(now);
      if (dh < 0) dh += 24;
      const t = now + dh * HOUR;
      if (this.worksToday(n, prof.shift, t + lead * HOUR)) best = t;
    }
    if (n.school >= 0) {
      const lead = Math.min(2, this.commuteHours(n, n.school) + 0.2);
      let dh = SCHOOL_START - lead - hourOf(now);
      if (dh < 0) dh += 24;
      const t = now + dh * HOUR;
      if (dayOfWeek(t) < 5) best = Math.min(best, t);
    }
    return best;
  }

  private duration(n: Npc, now: number): number {
    const d = this.baseDuration(n, now);
    if (n.activity !== 'sleep' && n.activity !== 'idle' && n.activity !== 'eat' && n.activity !== 'shop' && n.activity !== 'socialize') return d;
    // the alarm goes off in time for the commute
    const wake = this.departureBy(n, now) - (n.activity === 'sleep' ? 0.5 * HOUR : 0) - now;
    return wake > 0 ? Math.min(d, Math.max(wake, 1 / TICKS_PER_DAY)) : d;
  }

  private baseDuration(n: Npc, now: number): number {
    const rng = this.rng;
    switch (n.activity) {
      case 'sleep':
        return Math.min(10, Math.max(1, (0.97 - n.needs.sleep) / 0.14)) * HOUR;
      case 'work': {
        const prof = this.profs.get(n.profession);
        return (prof ? hoursUntilShiftEnd(hourOf(now), prof.shift) : 1) * HOUR;
      }
      case 'goto':
      case 'riot':
      case 'party':
      case 'cleanup':
        return Math.max(0.25 * HOUR, (n.order?.until ?? now) - now);
      case 'school':
        return Math.max(0.25, SCHOOL_END - hourOf(now)) * HOUR;
      case 'treatment':
        return 3 * HOUR;
      case 'eat':
        return 0.75 * HOUR;
      case 'shop':
        return HOUR;
      case 'socialize':
        return rng.range(1.5, 3) * HOUR;
      default:
        return rng.range(0.5, 1.5) * HOUR;
    }
  }

  // ------------------------------------------------------ places and doors

  private doorOfBuilding(id: number): Door | null {
    const key = `b${id}`;
    let d = this.doors.get(key);
    if (d === undefined) {
      const b = this.growth.building(id);
      d = null;
      if (b) {
        const lot = this.growth.city.lots[b.lot];
        const { nodes, edges } = this.growth.city.roads;
        const A = nodes[edges[lot.edge].a];
        const B = nodes[edges[lot.edge].b];
        const t = clamp01(((lot.x - A.x) * (B.x - A.x) + (lot.z - A.z) * (B.z - A.z)) / ((B.x - A.x) ** 2 + (B.z - A.z) ** 2));
        d = this.router.doorAt(lot.edge, t, key, lot.side);
      }
      this.doors.set(key, d);
    }
    return d;
  }

  /**
   * A route for a vehicle that is not a citizen (a fire truck): along the roads, the right-hand lane, with the signals it passes
   * and the curves it takes. The ends are a building's door or the road nearest a point. Null if either end has no road.
   */
  driveRoute(a: { building: number } | { x: number; z: number } | { door: Door }, b: { building: number } | { x: number; z: number } | { door: Door }): Path | null {
    const door = (p: typeof a) => ('door' in p ? p.door : 'building' in p ? this.doorOfBuilding(p.building) : this.router.nearestDoor(p.x, p.z));
    const from = door(a);
    const to = door(b);
    if (!from || !to) return null;
    const base = this.pathBetween(from, to, true);
    const path = this.router.followPath(base, from, to, 'drive', 0);
    if (base.edges) path.via = base.edges;
    return path;
  }

  /** Shuts these roads (edge numbers) to cars that plan a route from now on; routes already planned are not changed. */
  setClosed(edges: Iterable<number>): void {
    this.shutByPolice = new Set(edges);
    this.merge();
  }

  /** Shuts the roads round a disaster (edge numbers) the same way, for as long as the alarm lasts: traffic plans its routes round them. */
  setAlarmZone(edges: Iterable<number>): void {
    this.shutByAlarm = new Set(edges);
    this.merge();
  }

  private merge(): void {
    const next = new Set([...this.shutByPolice, ...this.shutByAlarm]);
    if (next.size === this.closed.size && [...next].every((e) => this.closed.has(e))) return;
    this.closed = next;
    this.pathCache.clear();
  }

  /** Whether a route runs along a road that is shut (`own`: not counting the road it starts on, where a stuck car already is). */
  routeClosed(path: Path, own = false): boolean {
    return !!path.via?.some((e, i) => (!own || i > 0) && this.closed.has(e));
  }

  /**
   * A new route for a car that is stuck at (x, z), facing `heading`, on its way to `to`: by another road if there is one, otherwise
   * null (the caller turns the car round some other way). A route that still runs along a shut road is no use, and neither is one
   * that goes on the way the car faces along the shut road it is stuck on (that is into the barrier): it has to turn round.
   */
  detour(x: number, z: number, to: { door: Door } | { x: number; z: number }, heading?: number): Path | null {
    const p = this.driveRoute({ x, z }, to);
    if (!p || this.routeClosed(p, true)) return null;
    const here = heading === undefined ? null : this.router.nearestDoor(x, z);
    if (here && this.closed.has(here.edge)) {
      const out = { x: 0, z: 0, heading: 0 };
      pointAlong(p, Math.min(8, p.len), out);
      if (Math.cos(out.heading - heading!) > 0.3) return null;
    }
    return p;
  }

  /** The road nearest a point: its edge, how far along it (0..1), the centreline point there, how far the point is from the centreline, and half the paved width. */
  roadAt(x: number, z: number): { edge: number; t: number; cx: number; cz: number; off: number; half: number } | null {
    const d = this.router.nearestDoor(x, z);
    return d ? { edge: d.edge, t: d.t, cx: d.cx, cz: d.cz, off: Math.hypot(x - d.cx, z - d.cz), half: this.halfOf(d.edge) } : null;
  }

  /** Length of a road (m) and the way it runs, from node a to node b. */
  roadRun(edge: number): { ax: number; az: number; bx: number; bz: number; len: number } {
    const r = this.growth.city.roads;
    const e = r.edges[edge];
    const A = r.nodes[e.a];
    const B = r.nodes[e.b];
    return { ax: A.x, az: A.z, bx: B.x, bz: B.z, len: Math.hypot(B.x - A.x, B.z - A.z) };
  }

  /** The door of a building (where its people come out and go in). */
  doorOf(building: number): Door | null {
    return this.doorOfBuilding(building);
  }

  private plazaDoor(node: number): Door | null {
    const key = `n${node}`;
    let d = this.doors.get(key);
    if (d === undefined) this.doors.set(key, (d = this.router.nodeDoor(node)));
    return d;
  }

  private currentDoor(n: Npc): Door | null {
    if (n.at >= 0) return this.doorOfBuilding(n.at);
    if (n.node >= 0) return this.plazaDoor(n.node);
    return n.toDoor;
  }

  /** The nearest of a few random usable buildings that have one of the roles; -1 if there are none. */
  private pickRole(n: Npc, roles: readonly Role[], h = hourOf(this.time)): number {
    const pool: Building[] = [];
    for (const r of roles) {
      const list = this.byRole.get(r);
      if (list) pool.push(...list);
    }
    if (pool.length === 0) return -1;
    // a few candidates: the nearest that is open wins, but people on foot mind distance more, and tastes vary a little
    const reach = n.hasCar ? 1 : 1.8;
    let best = -1;
    let bestScore = Infinity;
    for (let i = 0; i < 14; i++) {
      const b = pool[Math.floor(this.rng.next() * pool.length)];
      if (!this.isOpen(b, h)) continue;
      // a busy place is less attractive, and a full one is avoided: custom spreads over the town, not onto the nearest door
      const crowd = this.visitors.get(b.id) ?? 0;
      const room = Math.max(8, 0.6 * this.seatCapacity(b));
      const score = Math.hypot(b.x - n.x, b.z - n.z) * reach + this.rng.next() * 70 + crowd * 14 + (crowd >= room ? 600 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = b.id;
      }
    }
    return best;
  }

  /** The nearest open building with one of the roles within `radius`, or -1. */
  private pickNear(n: Npc, roles: readonly Role[], h: number, radius: number): number {
    let best = -1;
    let bestScore = Infinity;
    for (const r of roles)
      for (const b of this.byRole.get(r) ?? []) {
        const d = Math.hypot(b.x - n.x, b.z - n.z);
        if (d >= radius || !this.isOpen(b, h)) continue;
        const crowd = this.visitors.get(b.id) ?? 0;
        const score = d + crowd * 14 + this.rng.next() * 30 + (crowd >= Math.max(8, 0.6 * this.seatCapacity(b)) ? 600 : 0);
        if (score < bestScore) {
          bestScore = score;
          best = b.id;
        }
      }
    return best;
  }

  private roleOf(id: number): Role | undefined {
    const b = this.growth.building(id);
    return b ? this.growth.styleOf(b).role : undefined;
  }

  private pickPlaza(n: Npc): number {
    if (this.plazas.length === 0) return -1;
    const { nodes } = this.growth.city.roads;
    let best = -1;
    let bestScore = Infinity;
    // a handful of candidates: the nearer and emptier the better, and a plaza that is full is only a last resort
    for (let i = 0; i < 8; i++) {
      const p = this.plazas[Math.floor(this.rng.next() * this.plazas.length)];
      const load = this.plazaLoad.get(p) ?? 0;
      const score = Math.hypot(nodes[p].x - n.x, nodes[p].z - n.z) + load * 45 + this.rng.next() * 60 + (load >= PLAZA_CAP ? 5000 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = p;
      }
    }
    if (bestScore >= 5000) {
      // everywhere tried is full: take the emptiest plaza in town
      let least = Infinity;
      for (const p of this.plazas) {
        const load = this.plazaLoad.get(p) ?? 0;
        if (load < least) {
          least = load;
          best = p;
        }
      }
    }
    return best;
  }

  private friendHome(n: Npc): number {
    if (n.friends.length === 0) return -1;
    const f = this.byId.get(n.friends[Math.floor(this.rng.next() * n.friends.length)]);
    return f && f.home >= 0 && f.home !== n.home ? f.home : -1;
  }

  // ------------------------------------------------------------ movement

  private estimatePosition(n: Npc, now: number): void {
    const a = n.fromDoor!;
    const b = n.toDoor!;
    const f = clamp01((now - n.depart) / (n.arrive - n.depart));
    n.x = a.x + (b.x - a.x) * f;
    n.z = a.z + (b.z - a.z) * f;
  }

  private pathBetween(from: Door, to: Door, drive = false): Path {
    const key = `${from.key}>${to.key}${drive ? 'd' : ''}`;
    let p = this.pathCache.get(key);
    if (!p) {
      if (this.pathCache.size > 20000) this.pathCache.clear();
      this.stats.paths++;
      const edges = this.growth.city.roads.edges;
      p = drive ? this.router.route(from, to, (e) => (edges[e].main ? AVENUE_WEIGHT : 1) * (this.closed.has(e) ? CLOSED_WEIGHT : 1), AVENUE_WEIGHT) : this.router.route(from, to);
      this.pathCache.set(key, p);
    }
    return p;
  }

  /** The line a citizen follows for the current trip: sidewalks for walkers (ending on a junction corner for plazas), the right lane for cars. */
  private follow(n: Npc): Path {
    const base = this.pathBetween(n.fromDoor!, n.toDoor!, n.drive);
    const spot = !n.drive && n.destKind === 'plaza' ? this.plazaSpot(n, n.dest) : null;
    const path = this.router.followPath(base, n.fromDoor!, n.toDoor!, n.drive ? 'drive' : 'walk', n.drive ? n.id % 2 : n.lane, spot);
    if (!n.drive && path.len > 60 && habitOf(n.id, ageOf(n, this.time)) === 'tourist') path.looks = this.lookStops(path, n);
    if (path.gates?.length || path.looks?.length) path.timeline = this.timeline(path, n);
    return path;
  }

  /** Where a tourist stops on a walk to look about and take photos: a few places, well apart and clear of the signals. */
  private lookStops(path: Path, n: Npc): { s: number; dur: number }[] {
    const count = path.len > 200 ? 3 : path.len > 110 ? 2 : 1;
    const out: { s: number; dur: number }[] = [];
    for (let k = 0; k < count; k++) {
      const s = (0.12 + (0.76 * (k + unit(n.id + Math.round(path.len), 31 + k) * 0.8)) / count) * path.len;
      if ((path.gates ?? []).some((g) => s > g.stop - 14 && s < g.clear + 4)) continue;
      out.push({ s, dur: (3 + 3 * unit(n.id, 41 + k)) / DAY_SECONDS });
    }
    return out;
  }

  /**
   * When a traveller is where along their route, given that they stop at every signal that says wait. The trip's overall
   * duration is fixed by the simulation, so they move a little faster between signals to make up for the waits.
   */
  private timeline(path: Path, n: Npc): Timeline {
    const L = path.len;
    // the signals on the route and (for a tourist) the places to stop and look, in order along it
    const events: { s: number; gate?: Gate; dur?: number }[] = [...(path.gates ?? []).map((g) => ({ s: g.stop, gate: g })), ...(path.looks ?? []).map((l) => ({ s: l.s, dur: l.dur }))].sort((a, b) => a.s - b.s);
    const t0 = n.depart;
    const T = Math.max(n.arrive - n.depart, 1e-9);
    const sig = this.signals;
    let v = L / T;
    let waited = 0;
    let ts: number[] = [];
    let ss: number[] = [];
    const places = new Map<Gate, number>(); // a car keeps its place in each queue across the passes below
    if (this.queues.size > 4000) this.queues.clear();
    for (let pass = 0; pass < 5; pass++) {
      ts = [t0];
      ss = [0];
      let t = t0;
      let s = 0;
      let wait = 0;
      let clearOfLast = 0; // a queue never backs up through the junction before it
      for (const e of events) {
        if (e.s <= s + 1e-6) continue;
        if (!e.gate) {
          // a stop to look about: stand still for a few seconds
          const at = t + (e.s - s) / v;
          ts.push(at, at + e.dur!);
          ss.push(e.s, e.s);
          t = at + e.dur!;
          s = e.s;
          wait += e.dur!;
          continue;
        }
        const g = e.gate;
        const arrive = t + (g.stop - s) / v;
        const go = g.kind === 'car' ? sig.nextGreen(g.node, g.group, arrive) : sig.nextWalk(g.node, g.group, arrive);
        if (go <= arrive) {
          t = arrive;
          s = g.stop;
          clearOfLast = g.clear;
          ts.push(t);
          ss.push(s);
          continue;
        }
        // cars queue at the line, each behind the one before it, so a red light makes a line of cars and not a pile; people
        // waiting at a kerb queue back along the sidewalk the same way, not all on one spot
        let place = places.get(g);
        if (place === undefined) {
          const key = g.kind === 'car' ? `${g.node}:${g.group}:${Math.round(go * 1e5)}:${g.lanes === 2 ? n.id % 2 : 0}` : `p${g.node}:${g.group}:${Math.round(go * 1e5)}:${n.lane < -0.33 ? 0 : n.lane < 0.33 ? 1 : 2}`; // one queue per lane, and per band across the sidewalk
          place = Math.min(g.kind === 'car' ? 13 : 26, this.queues.get(key) ?? 0);
          this.queues.set(key, place + 1);
          places.set(g, place);
        }
        const hold = g.kind === 'car' ? Math.min(g.stop, Math.max(s, clearOfLast + 1, g.stop - place * 6.6)) : Math.min(g.stop, Math.max(s, clearOfLast + 0.4, g.stop - place * 0.7)); // (a queue never backs up across the crossing before it)
        clearOfLast = g.clear;
        ts.push(arrive - (g.stop - hold) / v, go);
        ss.push(hold, hold);
        t = go + (g.stop - hold) / v;
        s = g.stop;
        ts.push(t);
        ss.push(s);
        if (g.kind === 'ped') {
          // someone at the back of the queue reaches the kerb after the walk sign has gone: they wait there for the next one
          const again = sig.nextWalk(g.node, g.group, t);
          if (again > t + 1e-9) {
            t = again;
            ts.push(t);
            ss.push(s);
          }
        }
        wait += t - arrive;
      }
      t += (L - s) / v;
      ts.push(t);
      ss.push(L);
      if (Math.abs(wait - waited) <= 0.02 * T) break;
      waited = wait;
      v = L / Math.max(T - wait, 0.4 * T);
    }
    return { t: ts, s: ss };
  }

  /** Where a citizen stands when gathering at a junction: one of its sidewalk corners, spread out by id. */
  private plazaSpot(n: Npc, node = n.node): { x: number; z: number } {
    if (this.spotsVersion !== this.growth.city.version) {
      this.spots.clear();
      this.spotsVersion = this.growth.city.version;
    }
    const key = node * 10000 + n.id;
    let s = this.spots.get(key);
    if (!s) {
      // people sharing a corner stand on a sunflower spiral round it (ids 8 apart share one), so no two share a spot
      const c = this.router.nodeCorner(node, n.id % 8);
      const k = n.id >> 3;
      const a = k * 2.399;
      const r = 0.3 + 0.62 * Math.sqrt(k % 14);
      this.spots.set(key, (s = { x: c.x + Math.cos(a) * r, z: c.z + Math.sin(a) * r }));
    }
    return s;
  }

  /**
   * Where to draw an NPC at (smooth) time `t`. False if it's indoors, has just walked into a building, or its route
   * hasn't been computed and this frame's path budget is spent.
   */
  locate(n: Npc, t: number, out: { x: number; z: number; heading: number; vehicle?: boolean; moving?: boolean; s?: number; path?: Path | null }): boolean {
    out.path = null;
    out.vehicle = false;
    out.moving = false;
    if (n.controlled) {
      out.x = n.x;
      out.z = n.z;
      out.heading = n.heading;
      out.moving = n.moving;
      return true;
    }
    if (n.phase === 'inside') return false;
    if (n.phase === 'outside' && n.stand) {
      out.x = n.stand.x;
      out.z = n.stand.z;
      out.heading = n.heading;
      return true;
    }
    if (n.phase === 'outside') {
      const a = n.id * 2.399;
      const r = n.id % 9 === 0 ? 0 : 0.35 + 0.5 * Math.sqrt(n.id % 9); // waiting at a door: spread out, not stacked
      const spot = n.node >= 0 ? this.plazaSpot(n) : { x: n.toDoor!.x + Math.cos(a) * r, z: n.toDoor!.z + Math.sin(a) * r };
      out.x = spot.x;
      out.z = spot.z;
      out.heading = a + t * 0.3 * (n.id % 3);
      return true;
    }
    const frac = (t - n.depart) / (n.arrive - n.depart);
    if (frac < 0 || (frac >= 1 && n.destKind === 'building')) return false; // still inside, or already gone in
    if (!n.path) {
      if (this.pathBudget <= 0) return false;
      this.pathBudget--;
      n.path = this.follow(n);
    }
    const along = progress(n.path, t, frac);
    pointAlong(n.path, along, out);
    out.s = along;
    out.path = n.path;
    if (n.drive && !n.hasCar) return false; // on the bus: out of sight until they get off
    out.vehicle = n.drive;
    out.moving = !isWaiting(n.path, t);
    return true;
  }

  // ---------------------------------------------------------- relationships

  private meet(n: Npc, now: number): void {
    const others = this.presence.get(n.node);
    if (!others || others.length < 2) return;
    const other = others[Math.floor(this.rng.next() * others.length)];
    if (other === n || n.friends.includes(other.id) || n.enemies.includes(other.id)) return;
    const sociable = (n.traits.sociability + other.traits.sociability) / 2;
    if (this.rng.chance(0.3 + 0.5 * sociable) && n.friends.length < 8 && other.friends.length < 8) {
      n.friends.push(other.id);
      other.friends.push(n.id);
      this.note(n, `Made friends with ${fullName(other)}`, true, now);
      this.note(other, `Made friends with ${fullName(n)}`, true, now);
    } else if (this.rng.chance(0.04) && n.enemies.length < 4 && other.enemies.length < 4) {
      n.enemies.push(other.id);
      other.enemies.push(n.id);
      this.note(n, `Had a bitter argument with ${fullName(other)}`, true, now);
      this.note(other, `Had a bitter argument with ${fullName(n)}`, true, now);
    }
  }

  private note(n: Npc, text: string, major: boolean, now = this.time): void {
    const e = { t: now, text };
    n.memory.push(e);
    if (n.memory.length > 8) n.memory.shift();
    if (major) {
      n.log.push(e);
      if (n.log.length > 40) n.log.shift();
    }
  }

  // --------------------------------------------- housing, jobs, immigration

  /** Reconciles NPCs with the buildings that exist now, then lets new households move in. Call after each growth tick. */
  syncHousing(initial = false): void {
    this.reconcile();
    const now = this.time;

    // evict / lay off
    for (const n of this.npcs) {
      if (n.home >= 0 && !this.usable(n.home)) {
        const lost = n.home;
        n.home = -1;
        n.homelessSince = now;
        this.note(n, 'Lost their home', true, now);
        if (n.at === lost) this.expel(n);
      }
      if (n.job >= 0 && !this.usable(n.job)) {
        const lost = n.job;
        n.job = -1;
        n.profession = UNEMPLOYED;
        this.note(n, 'Lost their job', true, now);
        if (n.at === lost) this.expel(n);
      }
    }
    for (const n of this.npcs)
      if (n.school >= 0 && !this.usable(n.school)) {
        n.school = -1;
        if (n.at >= 0 && !this.usable(n.at)) this.expel(n);
      }
    this.recount();
    this.rehouse(initial);
  }

  /**
   * Evicts and lays off the people whose building is gone or unusable (and puts those who were inside it out on the street);
   * a building destroyed by a god calls this at once.
   */
  reconcile(): void {
    const now = this.time;
    if (this.indexedVersion !== this.growth.version) this.indexBuildings();
    // evict / lay off
    for (const n of this.npcs) {
      if (n.home >= 0 && !this.usable(n.home)) {
        const lost = n.home;
        n.home = -1;
        n.homelessSince = now;
        this.note(n, 'Lost their home', true, now);
        if (n.at === lost) this.expel(n);
      }
      if (n.job >= 0 && !this.usable(n.job)) {
        const lost = n.job;
        n.job = -1;
        n.profession = UNEMPLOYED;
        this.note(n, 'Lost their job', true, now);
        if (n.at === lost) this.expel(n);
      }
    }
    for (const n of this.npcs)
      if (n.school >= 0 && !this.usable(n.school)) {
        n.school = -1;
        if (n.at >= 0 && !this.usable(n.at)) this.expel(n);
      }
    this.recount();
  }

  /**
   * A building has lost its upper floors (a partial collapse): `fraction` of the people inside it are killed, and whoever no longer
   * fits in what is left loses their home, job or school place. Returns how many died.
   */
  shed(id: number, fraction: number, cause: string): number {
    if (!this.growth.building(id)) return 0;
    const inside = this.npcs.filter((n) => n.phase === 'inside' && n.at === id);
    const dead = this.eliminate(inside.slice(0, Math.ceil(inside.length * fraction)).map((n) => n.id), cause);
    const now = this.time;
    const b = this.growth.building(id)!;
    const over = (who: (n: Npc) => boolean, cap: number): Npc[] => this.npcs.filter(who).slice(cap);
    for (const n of over((x) => x.home === id, this.homeCapacity(b))) {
      n.home = -1;
      n.homelessSince = now;
      this.note(n, 'Lost their home', true, now);
      if (n.at === id) this.expel(n);
    }
    for (const n of over((x) => x.job === id, this.jobCapacity(b))) {
      n.job = -1;
      n.profession = UNEMPLOYED;
      this.note(n, 'Lost their job', true, now);
      if (n.at === id) this.expel(n);
    }
    for (const n of over((x) => x.school === id, this.seatCapacity(b))) {
      n.school = -1;
      if (n.at === id) this.expel(n);
    }
    this.recount();
    return dead;
  }

  private rehouse(initial: boolean): void {
    const now = this.time;
    // re-house the homeless, employ the jobless, and enrol the children
    for (const n of this.npcs) {
      if (n.home < 0) {
        const home = this.findHome(n);
        if (home) this.moveIn(n, home, now);
      }
      const age = ageOf(n, now);
      if (n.job < 0 && n.home >= 0 && age >= 18 && age < 68) this.assignJob(n, now);
      if (n.school < 0 && n.home >= 0 && age >= STUDENT_AGES[0] && age < STUDENT_AGES[1]) this.enrol(n);
      else if (n.school >= 0 && age >= STUDENT_AGES[1]) {
        this.students.set(n.school, Math.max(0, (this.students.get(n.school) ?? 1) - 1));
        n.school = -1;
      }
    }

    // people who cannot find a home leave the city (out of sight: a citizen is never made to vanish in front of the player)
    const leaving = new Set(this.npcs.filter((n) => n.home < 0 && now - n.homelessSince > 6 && !n.controlled && !this.seen(n)));
    const expired = this.events.filter((e) => e.until <= now);
    if (expired.length) this.events.splice(0, this.events.length, ...this.events.filter((e) => e.until > now));
    if (leaving.size > 0) {
      for (const n of leaving) {
        this.byId.delete(n.id);
        n.alive = false;
      }
      this.npcs.splice(0, this.npcs.length, ...this.npcs.filter((n) => !leaving.has(n)));
      const gone = new Set([...leaving].map((n) => n.id));
      for (const n of this.npcs) {
        n.family = n.family.filter((id) => !gone.has(id));
        n.friends = n.friends.filter((id) => !gone.has(id));
        n.enemies = n.enemies.filter((id) => !gone.has(id));
      }
      this.recount();
    }

    // immigration: households arrive while there is housing and work for them
    const cnt = this.growth.counts();
    const target = Math.min(0.9 * cnt.housing, 12 + 1.4 * cnt.jobs, MAX_NPCS);
    // the dead whose time has come are replaced a few at a time; the places of the others are kept empty a while longer
    // (where people died is remembered for a while whether or not they have been replaced, so nobody moves in near the spot)
    for (let i = this.deaths.length - 1; i >= 0; i--) if (now > this.deaths[i].at + DEATH_MEMORY) this.deaths.splice(i, 1);
    const due = this.deaths.filter((d) => d.ready <= now && !d.replaced).length;
    const waiting = this.deaths.filter((d) => d.ready > now).length;
    const gap = Math.max(0, target - this.npcs.length - (initial ? 0 : waiting));
    const refill = Math.min(due, gap, REFILL_PER_TICK);
    let want = initial ? gap : Math.ceil(Math.max(0, gap - due) * 0.25) + refill;
    let spawned = 0;
    const apart = (b: Building): boolean => {
      if (this.deaths.some((d) => Math.hypot(d.x - b.x, d.z - b.z) < REPLACE_AWAY)) return false;
      const door = this.doorOfBuilding(b.id);
      return !(door && this.watched?.(door.x, door.z));
    };
    for (let guard = 0; want > 0 && guard < 60 && this.npcs.length < MAX_NPCS; guard++) {
      const home = this.pickVacantHome(initial ? undefined : apart);
      if (!home) break;
      const n = this.spawnHousehold(home, now, this.freeHousing(home));
      want -= n;
      spawned += n;
    }
    // each person who came in took the place of one of the dead whose time had come
    for (let k = 0; k < spawned && !initial; k++) {
      const d = this.deaths.find((o) => o.ready <= now && !o.replaced);
      if (!d) break;
      d.replaced = true;
    }
  }

  /** True if the player could see this citizen right now (outdoors, where the camera looks or close to it). */
  private seen(n: Npc): boolean {
    if (!this.watched || n.phase === 'inside') return false;
    const w = this.whereabouts(n);
    return w.outdoors && this.watched(w.x, w.z);
  }

  /**
   * Where a person put on the street at (x, z) (a new citizen, one let go, one stopped on a trip) is to stand: on the sidewalk nearest
   * the spot, clear of buildings and of everybody else already waiting there (at least `STAND_APART` away), in a row along the street
   * to either side; and if that square of the town is already full (`STAND_CROWD` people within one `STAND_AREA` m square) at the nearest
   * quiet stretch instead. With `keep`, the spot itself is used if it is free (someone who is already standing somewhere does not jump).
   */
  standNear(x: number, z: number, keep = false, self?: Npc): { x: number; z: number; door: Door | null } {
    const standing = this.npcs.filter((n) => n !== self && (n.controlled || (n.phase === 'outside' && n.stand)));
    const at = (n: Npc): { x: number; z: number } => (n.stand ? n.stand : { x: n.x, z: n.z });
    const free = (px: number, pz: number, apart = STAND_APART) => (!this.walkable || this.walkable(px, pz)) && standing.every((n) => Math.hypot(at(n).x - px, at(n).z - pz) >= apart);
    if (keep && free(x, z)) return { x, z, door: this.router.nearestDoor(x, z) };
    const roads = this.growth.city.roads;
    // (the town is divided into squares STAND_AREA metres across, and a square holds only so many people standing about)
    const cell = (px: number, pz: number) => `${Math.floor(px / STAND_AREA)},${Math.floor(pz / STAND_AREA)}`;
    const counts = new Map<string, number>();
    for (const n of standing) counts.set(cell(at(n).x, at(n).z), (counts.get(cell(at(n).x, at(n).z)) ?? 0) + 1);
    const crowded = (px: number, pz: number) => (counts.get(cell(px, pz)) ?? 0) >= STAND_CROWD;
    // the clicked place, then quieter stretches of street round it
    const anchors: { x: number; z: number }[] = [{ x, z }];
    for (const r of [28, 56, 84]) for (let k = 0; k < 8; k++) anchors.push({ x: x + Math.cos(k * 0.785 + r) * r, z: z + Math.sin(k * 0.785 + r) * r });
    for (const a of anchors) {
      const door = this.router.nearestDoor(a.x, a.z);
      if (!door || crowded(door.x, door.z)) continue;
      const edge = roads.edges[door.edge];
      const A = roads.nodes[edge.a];
      const B = roads.nodes[edge.b];
      const L = Math.hypot(B.x - A.x, B.z - A.z) || 1;
      const dx = (B.x - A.x) / L;
      const dz = (B.z - A.z) / L;
      for (let k = 0; k < 90; k++) {
        const along = k === 0 ? 0 : Math.ceil(k / 2) * STAND_APART * (k % 2 ? 1 : -1);
        const across = ((k % 3) - 1) * 0.5;
        const px = door.x + dx * along - dz * across;
        const pz = door.z + dz * along + dx * across;
        if (!crowded(px, pz) && free(px, pz)) return { x: px, z: pz, door };
      }
    }
    return { x, z, door: this.router.nearestDoor(x, z) };
  }

  private usable(id: number): boolean {
    const b = this.growth.building(id);
    return !!b && this.growth.isUsable(b);
  }

  /** Gets people out of the building they are in, on to the street (the ones who made it out of a building that is coming down). Returns how many. */
  rescue(ids: readonly number[]): number {
    let out = 0;
    for (const id of ids) {
      const n = this.byId.get(id);
      if (!n || n.controlled || n.phase !== 'inside') continue;
      this.expel(n);
      out++;
    }
    return out;
  }

  /** Puts an NPC who was inside a building that just became unusable out on the street. */
  private expel(n: Npc): void {
    const door = this.doorOfBuilding(n.at) ?? n.toDoor;
    const plaza = this.pickPlaza(n);
    if (plaza >= 0) this.plazaLoad.set(plaza, (this.plazaLoad.get(plaza) ?? 0) + 1); // (everyone put out of one building should not pick the same corner)
    n.at = -1;
    n.node = plaza;
    n.phase = 'outside';
    n.activity = 'idle';
    n.toDoor = plaza >= 0 ? this.plazaDoor(plaza) : door;
    n.until = this.time;
    if (door) {
      n.x = door.x;
      n.z = door.z;
    }
  }

  private indexBuildings(): void {
    this.indexedVersion = this.growth.version;
    this.byType.clear();
    this.byRole.clear();
    // where people gather: a junction beside any building (parks most, then shops and civic buildings, then housing), so
    // there are plenty of places and the crowds spread over the town
    const spots = new Map<number, number>();
    const { roads, lots } = this.growth.city;
    for (const b of this.growth.buildings) {
      if (!this.growth.isUsable(b)) continue;
      const list = this.byType.get(b.type);
      if (list) list.push(b);
      else this.byType.set(b.type, [b]);
      const role = this.growth.styleOf(b).role;
      if (role) {
        const rl = this.byRole.get(role);
        if (rl) rl.push(b);
        else this.byRole.set(role, [b]);
      }
      const e = roads.edges[lots[b.lot].edge];
      const t = this.doorOfBuilding(b.id)?.t ?? 0;
      const node = t < 0.5 ? e.a : e.b;
      const weight = role === 'park' || b.type === 'commercial' || b.type === 'civic' ? 2 : 1;
      if (weight > (spots.get(node) ?? 0)) spots.set(node, weight);
    }
    this.plazas = [...spots].sort((a, b) => a[0] - b[0]).flatMap(([node, weight]) => Array<number>(weight).fill(node));
  }

  private recount(): void {
    this.residents.clear();
    this.workers.clear();
    this.students.clear();
    this.blockPop.clear();
    for (const n of this.npcs) {
      if (n.home >= 0) {
        this.residents.set(n.home, (this.residents.get(n.home) ?? 0) + 1);
        const home = this.growth.building(n.home);
        if (home) this.blockPop.set(this.blockOf(home), (this.blockPop.get(this.blockOf(home)) ?? 0) + 1);
      }
      if (n.job >= 0) this.workers.set(n.job, (this.workers.get(n.job) ?? 0) + 1);
      if (n.school >= 0) this.students.set(n.school, (this.students.get(n.school) ?? 0) + 1);
    }
  }

  private jobCapacity(b: Building): number {
    const s = this.growth.styleOf(b);
    return (s.staff ?? s.perFloor) * b.floors;
  }

  private seatCapacity(b: Building): number {
    return this.growth.styleOf(b).perFloor * b.floors;
  }

  /** Enrols a child in the nearest school with a free seat (if any). */
  private enrol(n: Npc): void {
    let best: Building | null = null;
    let bestD = Infinity;
    for (const b of this.byRole.get('school') ?? []) {
      if (this.seatCapacity(b) <= (this.students.get(b.id) ?? 0)) continue;
      const d = Math.hypot(b.x - n.x, b.z - n.z);
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    if (best) {
      n.school = best.id;
      this.students.set(best.id, (this.students.get(best.id) ?? 0) + 1);
    }
  }

  private homeCapacity(b: Building): number {
    return Math.floor(this.growth.styleOf(b).perFloor * b.floors * 0.92);
  }

  private freeHousing(b: Building): number {
    return this.homeCapacity(b) - (this.residents.get(b.id) ?? 0);
  }

  private housingList(): Building[] {
    return (['residential', 'rich', 'slums'] as const).flatMap((t) => this.byType.get(t) ?? []).filter((b) => this.growth.isHome(b));
  }

  private pickVacantHome(ok?: (b: Building) => boolean): Building | null {
    let open = this.housingList().filter((b) => this.freeHousing(b) > 0 && (!ok || ok(b)));
    if (open.length === 0) return null;
    // blocks that are already full of people take no more while anywhere else has room
    const roomy = open.filter((b) => (this.blockPop.get(this.blockOf(b)) ?? 0) < BLOCK_MAX);
    if (roomy.length > 0) open = roomy;
    // favour roomy buildings, but not so strongly that towers absorb everyone, and steer new households to quieter blocks
    const weight = (b: Building) => Math.sqrt(this.freeHousing(b)) / (1 + ((this.blockPop.get(this.blockOf(b)) ?? 0) / BLOCK_POP) ** 2);
    let roll = this.rng.next() * open.reduce((s, b) => s + weight(b), 0);
    return open.find((b) => (roll -= weight(b)) < 0) ?? open[open.length - 1];
  }

  private blockOf(b: Building): number {
    return Math.floor(b.x / BLOCK) * 10007 + Math.floor(b.z / BLOCK);
  }

  private findHome(n: Npc): Building | null {
    let best: Building | null = null;
    let bestD = Infinity;
    for (const b of this.housingList()) {
      if (this.freeHousing(b) <= 0) continue;
      const d = Math.hypot(b.x - n.x, b.z - n.z);
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    return best;
  }

  private moveIn(n: Npc, b: Building, now: number): void {
    n.home = b.id;
    this.residents.set(b.id, (this.residents.get(b.id) ?? 0) + 1);
    this.blockPop.set(this.blockOf(b), (this.blockPop.get(this.blockOf(b)) ?? 0) + 1);
    this.note(n, `Moved into a ${this.growth.styleOf(b).name.toLowerCase()}`, true, now);
    if (n.phase !== 'travel') n.until = now;
  }

  private classOfHome(b: Building): NpcClass {
    if (b.type === 'rich') return 'rich';
    if (b.type === 'slums') return 'poor';
    return this.rng.chance(0.25) ? 'poor' : 'middle';
  }

  /** Usable buildings a profession can work in: its role, or (without a role) role-less buildings of its district type. */
  private workplaces(p: ProfessionConfig): Building[] {
    if (p.role) return this.byRole.get(p.role) ?? [];
    return (this.byType.get(p.workplace) ?? []).filter((b) => !this.growth.styleOf(b).role);
  }

  private hasOpening(p: ProfessionConfig): boolean {
    return this.workplaces(p).some((b) => this.jobCapacity(b) > (this.workers.get(b.id) ?? 0));
  }

  private pickProfession(cls: NpcClass, exclude?: Set<string>): ProfessionConfig | null {
    const list = this.theme.npcs.professions.filter((p) => p.classes.includes(cls) && !exclude?.has(p.name) && this.hasOpening(p));
    if (list.length === 0) return null;
    let roll = this.rng.next() * list.reduce((s, p) => s + p.weight, 0);
    return list.find((p) => (roll -= p.weight) < 0) ?? list[list.length - 1];
  }

  /** Nearest to home of a few random workplaces for the profession that still have free slots, or null. */
  private pickWorkplace(p: ProfessionConfig, home: Building | undefined): Building | null {
    const open = this.workplaces(p).filter((b) => this.jobCapacity(b) > (this.workers.get(b.id) ?? 0));
    if (open.length === 0) return null;
    let best: Building | null = null;
    let bestD = Infinity;
    for (let i = 0; i < 12; i++) {
      const b = open[Math.floor(this.rng.next() * open.length)];
      const d = home ? Math.hypot(b.x - home.x, b.z - home.z) : 0;
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    return best;
  }

  private assignJob(n: Npc, now: number): boolean {
    const home = this.growth.building(n.home);
    const tried = new Set<string>();
    for (let i = 0; i < 4; i++) {
      const p = this.pickProfession(n.class, tried);
      if (!p) break;
      tried.add(p.name);
      const b = this.pickWorkplace(p, home);
      if (!b) continue;
      n.job = b.id;
      n.profession = p.name;
      this.applyOutfit(n, p);
      this.workers.set(b.id, (this.workers.get(b.id) ?? 0) + 1);
      this.note(n, `Started work as a ${p.name.toLowerCase()} at a ${this.growth.styleOf(b).name.toLowerCase()}`, true, now);
      return true;
    }
    return false;
  }

  private applyOutfit(n: Npc, p: ProfessionConfig): void {
    n.outfit.shirt = this.rng.pick(p.shirt);
    n.outfit.pants = this.rng.pick(p.pants);
    n.outfit.hat = p.hat ?? null;
  }

  /** Moves a household into `home`; returns how many people arrived. */
  private spawnHousehold(home: Building, now: number, free: number): number {
    const rng = this.rng;
    const cls = this.classOfHome(home);
    const size = Math.min(free, rng.int(1, 4));
    const surname = rng.pick(this.theme.npcs.names.last);
    const firstAge = rng.int(20, 62);
    const members = [this.makeNpc(surname, firstAge, cls, home, now)];
    let partner = false;
    for (let i = 1; i < size; i++) {
      let age: number;
      if (!partner && rng.chance(0.65)) {
        partner = true;
        age = Math.max(18, firstAge + rng.int(-8, 8));
      } else if (partner && firstAge >= 24) age = rng.int(0, Math.min(17, firstAge - 19)); // child
      else age = rng.int(19, 50); // flatmate
      members.push(this.makeNpc(surname, age, cls, home, now));
    }
    // a couple and/or children are family; flatmates are just flatmates
    if (partner || members.some((m) => ageOf(m, now) < 18)) for (const a of members) a.family = members.filter((m) => m !== a).map((m) => m.id);
    this.residents.set(home.id, (this.residents.get(home.id) ?? 0) + members.length);
    this.blockPop.set(this.blockOf(home), (this.blockPop.get(this.blockOf(home)) ?? 0) + members.length);
    for (const n of members) {
      this.npcs.push(n);
      this.byId.set(n.id, n);
      this.note(n, `Moved into a ${this.growth.styleOf(home).name.toLowerCase()}`, true, now);
      if (ageOf(n, now) >= 18 && ageOf(n, now) < 68) this.assignJob(n, now);
    }
    return members.length;
  }

  private makeNpc(surname: string, age: number, cls: NpcClass, home: Building, now: number): Npc {
    const rng = this.rng;
    const trait = () => (rng.next() + rng.next()) / 2;
    const traits = { sociability: trait(), diligence: trait(), thrift: trait(), courage: trait() };
    const door = this.doorOfBuilding(home.id);
    const [lo, hi] = START_CASH[cls];
    const child = age < 18;
    const id = this.nextId++;
    return {
      id,
      name: rng.pick(this.theme.npcs.names.first),
      surname,
      born: now - age * 365,
      profession: child ? CHILD : UNEMPLOYED,
      class: cls,
      home: home.id,
      job: -1,
      school: -1,
      health: 1,
      // a quarter of the people who would own a car do without, so the roads are less crowded
      hasCar: !child && rng.chance(this.theme.npcs.vehicle.chance[cls]) && id % 4 !== 0,
      drive: false,
      jog: false,
      bags: false,
      escort: -1,
      escortee: -1,
      order: null,
      plan: null,
      lunchDay: -1,
      controlled: false,
      heading: 0,
      moving: false,
      cash: child ? 0 : rng.range(lo, hi),
      traits,
      tags: traitTags(traits),
      outfit: {
        shirt: rng.pick(child ? this.theme.npcs.childColors : this.theme.npcs.professions[0].shirt),
        pants: rng.pick(child ? this.theme.npcs.childColors : this.theme.npcs.professions[0].pants),
        hat: null,
        skin: rng.int(0, 4),
      },
      needs: { hunger: rng.range(0.6, 1), sleep: rng.range(0.6, 1), social: rng.range(0.5, 1), safety: 0.5, money: 0.5 },
      family: [],
      friends: [],
      enemies: [],
      memory: [],
      log: [],
      activity: 'idle',
      phase: 'inside',
      at: home.id,
      node: -1,
      destKind: 'building',
      dest: home.id,
      fromDoor: door,
      toDoor: door,
      depart: now,
      arrive: now,
      until: now,
      path: null,
      x: door?.x ?? home.x,
      z: door?.z ?? home.z,
      lane: rng.range(-1, 1) * Math.max(0.2, this.theme.streetscape.sidewalkWidth / 2 - 0.45), // spread across the sidewalk
      lastTick: this.ticks,
      homelessSince: 0,
      alive: true,
    };
  }
}
