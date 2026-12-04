import { DISTRICT_TYPES, type BuildingStyle, type DistrictType, type Role, type RoofKind, type Theme } from '../themes/schema';
import { createCityBuilder, type City, type CityBuilder } from './city';
import { carveCrater, craterRadius, survives, type Impact } from './crater';
import type { Dent } from './dents';
import { pointRectDist } from './geom';
import type { Lot } from './lots';
import { makeRng, type Rng } from './rng';
import { applyTerraform, findTerraformSite, startTerraform, type TerraformProject } from './terraform';
import { heightRange, slopeAt, waterDistance, type Terrain } from './terrain';

/** Fixed simulation step in game days, so results don't depend on frame rate or speed. */
export const TICK = 0.25;
/** The most terraforming projects a city takes on over its life. */
const MAX_TERRAFORM = 8;
/** How many flagship towers (well above any ordinary building) a city raises round its centre, besides the landmark. */
const MAX_FLAGSHIPS = 3;
/** Floors from which a building counts as a tall tower that keeps its distance from others. */
const TALL = 12;
/** Tall towers within this distance of a new one make it lower. */
const CROWD = 85;
/**
 * Building starts, construction and upgrades run this many times faster than the calendar (decay, abandonment and
 * repairs stay on calendar time). A game day is long now, so real construction times would leave nothing to watch.
 */
export const PACE = 4;

export type BuildingState = 'building' | 'complete' | 'abandoned';

export interface Building {
  id: number;
  lot: number;
  type: DistrictType;
  /** Index into theme.buildings.styles[type]. */
  style: number;
  x: number;
  z: number;
  angle: number;
  w: number;
  d: number;
  /** Lowest ground under the footprint (foundation) and the lot's average ground (floor 0). */
  baseY: number;
  groundY: number;
  /** Charring from a fire, 0 (clean) to 1 (black): drawn as soot. */
  burnt?: number;
  /** Holes blown in it by rockets, in the world (see `dents.ts`): cut out of its walls and its collider, until it is repaired. */
  dents?: Dent[];
  /** Completed floors: 0 for a building that is still its first construction. */
  floors: number;
  targetFloors: number;
  state: BuildingState;
  /** Construction progress 0..1 (of the current job: first build or an upgrade). */
  progress: number;
  buildDays: number;
  /** True until the first construction finishes (drives foundation + roof-last visuals). */
  fresh: boolean;
  /** 1 = pristine, below ~0.12 = abandoned. */
  condition: number;
  abandonedAt: number;
  abandonDays: number;
  wall: string;
  roof: string;
  roofKind: RoofKind;
}

export interface GrowthCounts {
  complete: number;
  building: number;
  abandoned: number;
  housing: number;
  jobs: number;
  freeLots: number;
}

const HOUSING: ReadonlySet<DistrictType> = new Set(['residential', 'rich', 'slums']);
const WEALTH: Record<DistrictType, number> = { rich: 0.9, commercial: 0.85, civic: 0.7, residential: 0.5, industrial: 0.4, slums: 0.1 };
const SAFETY: Record<DistrictType, number> = { rich: 0.9, civic: 0.9, commercial: 0.6, residential: 0.7, industrial: 0.5, slums: 0.15 };
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Autonomous city growth: buildings are constructed on lots (favouring valuable lots near the centre, and whatever the
 * population currently needs), upgraded with extra floors where land value and demand allow, decay and get abandoned
 * where they are poor and unsafe, and the road network extends outward once free lots run low.
 *
 * `population` is an abstract stand-in that follows housing and job capacity; Phase 4's NPCs replace it.
 */
export class CityGrowth {
  readonly city: City;
  readonly buildings: Building[] = [];
  time = 0;
  population = 0;
  /** Bumped when a building starts, finishes, changes state or is demolished (not on per-tick progress). */
  version = 0;
  demolished = 0;
  expansions = 0;
  expansionDone = false;
  /** When true (an NPC sim is attached) `population` is set from outside instead of following capacity. */
  externalPopulation = false;

  private readonly builder: CityBuilder;
  private readonly rng: Rng;
  private acc = 0;
  private nextId = 0;
  private nextExtend = 0;
  private nextRenew = 0;
  private nextLandmark = 0;
  private landmarkStarted = false;
  private nextTerraform = 0;
  private flagships = 0;
  /** Jobs to level hills and fill in water where the city wants to build (finished ones stay on the list). */
  readonly projects: TerraformProject[] = [];
  /** Where meteors have struck: the ground there is dug out and scorched, and the renderer leaves out the street furniture and trees it destroyed. */
  readonly impacts: Impact[] = [];
  private readonly byLot = new Map<number, Building>();
  private readonly byId = new Map<number, Building>();
  /** Lots the city will not build on yet (fallen debris lies on them): lot id -> game day they are released. */
  private readonly held = new Map<number, number>();
  /** How many of each service role the population currently calls for (expected minus existing); refreshed per build decision. */
  private needs = new Map<Role, number>();
  private readonly services = new Map<Role, { per: number; minPop: number }>();
  private readonly lotBase: number[] = [];
  private readonly wealth: number[] = [];
  private readonly safety: number[] = [];

  constructor(
    private readonly terrain: Terrain,
    private readonly theme: Theme,
    seed: string | number,
  ) {
    for (const type of DISTRICT_TYPES)
      for (const st of theme.buildings.styles[type]) if (st.role && st.serves && !this.services.has(st.role)) this.services.set(st.role, st.serves);
    this.builder = createCityBuilder(terrain, theme, seed);
    this.city = this.builder.city;
    this.rng = makeRng(seed, 'growth');
    this.syncDistricts();

    // Founding settlement: the lots nearest the centre, half homes and half workplaces, with a civic building first.
    const c = this.city.center;
    const dist = (l: Lot) => Math.hypot(l.x - c.x, l.z - c.z);
    const alive = this.city.lots.filter((l) => !l.dead).sort((a, b) => dist(a) - dist(b));
    const civic = alive.find((l) => l.type === 'civic');
    const n = Math.max(8, Math.round(alive.length * 0.12));
    const founders = [
      ...alive.filter((l) => HOUSING.has(l.type)).slice(0, Math.ceil(n / 2)),
      ...alive.filter((l) => !HOUSING.has(l.type)).slice(0, Math.floor(n / 2)),
    ];
    if (civic && !founders.includes(civic)) founders.push(civic);
    for (const lot of founders) this.startBuilding(lot, true);
    if (this.buildings.length === 0) for (const lot of alive) if (this.startBuilding(lot, true) && this.buildings.length >= 6) break;
    this.population = 0.5 * this.counts().housing;
    // and a few more already under construction so growth is visible from the first second
    for (let i = 0; i < 3; i++) this.startNew();
  }

  /** Advances the simulation by `days` of game time in whole ticks; the remainder carries over to the next call. */
  step(days: number): void {
    this.acc += days;
    while (this.acc >= TICK) {
      this.acc -= TICK;
      this.tick();
    }
  }

  counts(): GrowthCounts {
    const out: GrowthCounts = { complete: 0, building: 0, abandoned: 0, housing: 0, jobs: 0, freeLots: 0 };
    for (const b of this.buildings) {
      out[b.state]++;
      if (b.state === 'complete') {
        const style = this.styleOf(b);
        if (this.isHome(b)) out.housing += style.perFloor * b.floors;
        else out.jobs += (style.staff ?? style.perFloor) * b.floors;
      }
    }
    out.freeLots = this.city.lots.filter((l) => !l.dead && this.vacant(l.id)).length;
    return out;
  }

  /** Free, live lot by id (or undefined). */
  freeLot(lotId: number): Lot | undefined {
    const lot = this.city.lots[lotId];
    return lot && !lot.dead && this.vacant(lotId) ? lot : undefined;
  }

  /** No building stands on the lot and nothing is holding it empty. */
  private vacant(lotId: number): boolean {
    return !this.byLot.has(lotId) && (this.held.get(lotId) ?? -1) <= this.time;
  }

  /** The city leaves a lot alone for `days` (game days): the wreck of a collapsed building is being cleared. */
  hold(lotId: number, days: number): void {
    this.held.set(lotId, this.time + days);
  }

  /** The styles a god can build on this lot (its district's styles), for the "build something" menu. */
  styleOptions(lotId: number): { index: number; name: string; role?: Role; floors: [number, number] }[] {
    const lot = this.city.lots[lotId];
    if (!lot) return [];
    return this.theme.buildings.styles[lot.type].flatMap((s, index) => (s.landmark ? [] : [{ index, name: s.name, role: s.role, floors: s.floors }]));
  }

  /**
   * When the city has run out of room and the ground round it is a hill or water, it makes room: a project cuts the hill
   * down and levels it, fills in the bay, and once the work is done the roads and plots grow onto the new land.
   */
  private terraform(): void {
    for (const p of this.projects) {
      if (p.done) continue;
      p.progress = Math.min(1, p.progress + (TICK * PACE) / p.days);
      applyTerraform(this.terrain, p, p.progress);
      if (p.progress >= 1) {
        p.done = true;
        this.builder.regrow({ x: p.x, z: p.z, radius: p.radius });
        this.version++;
      }
    }
    if (this.projects.length >= MAX_TERRAFORM || this.time < this.nextTerraform || this.projects.some((p) => !p.done)) return;
    const alive = this.city.lots.filter((l) => !l.dead).length;
    if (alive - this.buildings.length >= Math.max(10, 0.25 * alive)) return; // still room to build
    this.nextTerraform = this.time + 2;
    const site = findTerraformSite(this.terrain, this.city, this.theme, this.rng, this.projects);
    if (!site) return;
    const p = startTerraform(this.terrain, this.projects.length, site);
    this.projects.push(p);
    // the site is cleared of trees before any earth moves
    this.city.trees.forEach((t, i) => {
      if (Math.hypot(t.x - p.x, t.z - p.z) < p.radius) this.city.treeCleared[i] = 1;
    });
    applyTerraform(this.terrain, p, 0);
    this.city.version++;
    this.version++;
  }

  /**
   * A meteor of blast radius `blast` has struck at (x, z): the ground is dug into a crater and scorched, the trees in and round
   * it are gone, and no building will go up on the lots it dug out. The renderer rebuilds the roads, lots and street
   * furniture from the changed ground (see `city.version`). Call after the buildings the blast destroyed are down.
   */
  meteorStruck(x: number, z: number, blast: number): void {
    const radius = craterRadius(blast);
    this.impacts.push({ x, z, radius });
    carveCrater(this.terrain, x, z, radius);
    const hit = [this.impacts[this.impacts.length - 1]];
    this.city.trees.forEach((t, i) => {
      if (!this.city.treeCleared[i] && !survives(hit, t.x, t.z, true)) this.city.treeCleared[i] = 1;
    });
    for (const lot of this.city.lots) if (!lot.dead && !this.byLot.has(lot.id) && pointRectDist(lot, x, z) < radius * 0.95) lot.dead = true;
    this.city.version++;
    this.version++;
  }

  /** The city's landmark, once it has been started (it may still be going up). */
  landmark(): Building | undefined {
    return this.buildings.find((b) => this.styleOf(b).landmark);
  }

  /**
   * The theme's landmark is built once, when the town is big enough: on the free lot of its district type nearest the
   * centre, or (if all are taken) after clearing a small ordinary building there.
   */
  private maybeLandmark(): void {
    if (this.landmarkStarted || this.time < this.nextLandmark) return;
    this.nextLandmark = this.time + 0.5;
    let found: { type: DistrictType; index: number } | null = null;
    for (const type of DISTRICT_TYPES) this.theme.buildings.styles[type].forEach((s, index) => { if (s.landmark && !found) found = { type, index }; });
    if (!found) {
      this.landmarkStarted = true; // this theme has none
      return;
    }
    const { type, index } = found as { type: DistrictType; index: number };
    if (this.population < this.theme.buildings.styles[type][index].landmark!.minPop) return;
    const c = this.city.center;
    const lots = this.city.lots.filter((l) => !l.dead && l.type === type).sort((a, b) => Math.hypot(a.x - c.x, a.z - c.z) - Math.hypot(b.x - c.x, b.z - c.z));
    // the roomiest free lot in the heart of the city: a landmark should be solid, not a pencil
    let lot: Lot | undefined = lots.slice(0, 14).filter((l) => this.vacant(l.id)).sort((a, b) => b.w * b.d - a.w * a.d)[0];
    if (!lot) lot = lots.slice(0, 20).find((l) => this.vacant(l.id));
    if (!lot) {
      // the centre is built up: the landmark replaces the lowest ordinary building near the middle (a service only if nothing else is left)
      let victim: Building | undefined;
      for (const service of [false, true])
        if (!victim)
          for (const l of lots.slice(0, 25)) {
            const b = this.byLot.get(l.id);
            if (b && b.state === 'complete' && (service || !this.styleOf(b).role) && (!victim || b.floors < victim.floors)) victim = b;
          }
      if (victim) {
        lot = this.city.lots[victim.lot];
        this.demolish([victim]);
      }
    }
    if (lot) this.landmarkStarted = this.startBuilding(lot, false, 1, index);
  }

  /** A god's command: start constructing style `styleIndex` on a free lot. */
  buildOn(lotId: number, styleIndex: number): boolean {
    const lot = this.freeLot(lotId);
    if (!lot || !this.theme.buildings.styles[lot.type][styleIndex]) return false;
    return this.startBuilding(lot, false, 1, styleIndex);
  }

  /** The building standing on a lot, if any. */
  buildingOnLot(lotId: number): Building | undefined {
    return this.byLot.get(lotId);
  }

  /** Live building by id, or undefined once demolished. */
  building(id: number): Building | undefined {
    return this.byId.get(id);
  }

  /** A home: a building in a housing district that is not a service (a school, clinic, church or shop there is not somewhere to live). */
  isHome(b: Building): boolean {
    return HOUSING.has(b.type) && !this.styleOf(b).role;
  }

  /** People can live/work in a finished building, or in one that is only being extended; not in a first build or a ruin. */
  isUsable(b: Building): boolean {
    return !b.fresh && b.state !== 'abandoned';
  }

  districtSafety(district: number): number {
    return this.safety[district] ?? 0.5;
  }

  styleOf(b: Building): BuildingStyle {
    return this.theme.buildings.styles[b.type][b.style];
  }

  /** Land value 0..1: static site quality blended with the district's wealth and safety. */
  landValue(lot: Lot): number {
    return 0.45 * this.siteValue(lot) + 0.3 * this.wealth[lot.district] + 0.25 * this.safety[lot.district];
  }

  private siteValue(lot: Lot): number {
    let v = this.lotBase[lot.id];
    if (v === undefined) {
      const c = this.city.center;
      const prox = clamp01(1 - Math.hypot(lot.x - c.x, lot.z - c.z) / (this.theme.roads.radius * 1.6));
      const wet = 1 - waterDistance(this.terrain, lot.x, lot.z, 80) / 80;
      const main = this.city.roads.edges[lot.edge].main ? 1 : 0;
      const flat = 1 - clamp01(slopeAt(this.terrain, lot.x, lot.z) / this.theme.roads.maxSlope);
      v = this.lotBase[lot.id] = 0.5 * prox + 0.2 * wet + 0.2 * main + 0.1 * flat;
    }
    return v;
  }

  private syncDistricts(): void {
    for (let i = this.wealth.length; i < this.city.districts.length; i++) {
      this.wealth.push(WEALTH[this.city.districts[i].type]);
      this.safety.push(SAFETY[this.city.districts[i].type]);
    }
  }

  /** Buildings that exist or are going up, by role. */
  roleCount(role: Role): number {
    let n = 0;
    for (const b of this.buildings) if (b.state !== 'abandoned' && this.styleOf(b).role === role) n++;
    return n;
  }

  /** expected - existing for every service role: positive means the town is short of that service. */
  private serviceNeeds(): Map<Role, number> {
    const have = new Map<Role, number>();
    for (const b of this.buildings) {
      const role = this.styleOf(b).role;
      if (role && b.state !== 'abandoned') have.set(role, (have.get(role) ?? 0) + 1);
    }
    const out = new Map<Role, number>();
    for (const [role, { per, minPop }] of this.services) {
      const expected = this.population >= minPop ? Math.max(1, Math.round(this.population / per)) : 0;
      out.set(role, expected - (have.get(role) ?? 0));
    }
    return out;
  }

  /** Pick weight multiplier for a style: services are built only when short, and preferentially the more short they are. */
  private serviceFactor(s: BuildingStyle): number {
    if (!s.role || !this.services.has(s.role)) return 1; // a variant of a service (e.g. the postmodern hotel) is capped by the same need
    const need = this.needs.get(s.role) ?? 0;
    return need > 0 ? 1 + 6 * Math.min(need, 3) : 0;
  }

  /** Fraction of a style's floor range that current conditions justify (0..1). */
  private desiredFraction(lv: number, style: BuildingStyle, demand: number): number {
    return clamp01((lv - style.minValue) / 0.3) * clamp01(0.5 + demand);
  }

  /**
   * How many floors a new building gets. Heights vary from lot to lot (a low block beside a tall one), tall towers keep
   * clear of each other instead of bunching into one block, and while there are fewer than a few the tallest styles on
   * the lots nearest the centre may rise well above the ordinary range, as a skyline's flagship towers do.
   */
  private skylineFloors(lot: Lot, s: BuildingStyle, desired: number, forced: boolean): number {
    const [lo, hi] = s.floors;
    if (hi <= lo) return lo;
    let floors = lo + Math.round((0.2 + 0.8 * this.rng.next()) * desired * (hi - lo));
    if (forced) return floors;
    const c = this.city.center;
    const core = this.theme.districts.coreRadius;
    const toCentre = Math.hypot(lot.x - c.x, lot.z - c.z);
    const flag = hi >= 24 && core > 0 && toCentre <= core * 0.6 && this.flagships < MAX_FLAGSHIPS && this.rng.chance(0.4);
    if (flag) {
      this.flagships++;
      return Math.round(hi * this.rng.range(1.3, 1.5));
    }
    if (floors >= TALL) {
      let near = 0;
      for (const b of this.buildings)
        if (b.state !== 'abandoned' && Math.max(b.floors, b.targetFloors) >= TALL && Math.hypot(b.x - lot.x, b.z - lot.z) < CROWD) near++;
      // a tower beside others is cut down (less so in the dense middle)
      floors = lo + Math.round((floors - lo) * Math.pow(toCentre < core * 0.5 ? 0.75 : 0.5, near));
    }
    return floors;
  }

  /** Builds something on the lot that fits its district and the town's needs; false if nothing fits right now. */
  private startBuilding(lot: Lot, instant = false, demand = 1, forced?: number): boolean {
    this.needs = this.serviceNeeds();
    const lv = this.landValue(lot);
    const styles = this.theme.buildings.styles[lot.type];
    const weight = (i: number) => styles[i].weight * this.serviceFactor(styles[i]);
    // landmarks are only ever built deliberately, never picked at random
    let idx = forced !== undefined ? [forced] : styles.map((_, i) => i).filter((i) => !styles[i].landmark && styles[i].minValue <= lv && styles[i].maxValue >= lv && weight(i) > 0);
    if (idx.length === 0) {
      // nothing eligible by land value: take the cheapest style that is still wanted
      const wanted = styles.map((_, i) => i).filter((i) => !styles[i].landmark && weight(i) > 0);
      if (wanted.length === 0) return false;
      idx = [wanted.reduce((best, i) => (styles[i].minValue < styles[best].minValue ? i : best))];
    }
    let roll = this.rng.next() * idx.reduce((sum, i) => sum + (forced !== undefined ? 1 : weight(i)), 0);
    const style = idx.find((i) => (roll -= forced !== undefined ? 1 : weight(i)) < 0) ?? idx[idx.length - 1];
    const s = styles[style];

    const w = lot.w * this.rng.range(...s.coverage);
    const d = lot.d * this.rng.range(...s.coverage);
    const target = this.skylineFloors(lot, s, this.desiredFraction(lv, s, demand), forced !== undefined);
    const ground = heightRange(this.terrain, lot.x, lot.z, w, d, lot.angle);
    const b: Building = {
      id: this.nextId++,
      lot: lot.id,
      type: lot.type,
      style,
      x: lot.x,
      z: lot.z,
      angle: lot.angle,
      w,
      d,
      // the foundation goes down to the lowest ground under the footprint; the ground floor sits partway up the slope
      baseY: ground.min,
      groundY: ground.min + 0.55 * (ground.max - ground.min),
      floors: instant ? target : 0,
      targetFloors: target,
      state: instant ? 'complete' : 'building',
      progress: instant ? 1 : 0,
      buildDays: (1 + 0.25 * target) * this.rng.range(0.8, 1.3) * (s.landmark ? 2 : 1),
      fresh: !instant,
      condition: 1,
      abandonedAt: 0,
      abandonDays: 0,
      wall: this.rng.pick(s.walls),
      roof: this.rng.pick(s.roofs),
      roofKind: s.roof,
    };
    this.buildings.push(b);
    this.byLot.set(lot.id, b);
    this.byId.set(b.id, b);
    this.version++;
    return true;
  }

  /** Tells the renderer a building has changed (charred, damaged) without anything being built or demolished. */
  touch(): void {
    this.version++;
  }

  /**
   * Takes the top off a building (a partial collapse): it keeps `floors` floors, battered, with debris of the rest left by the
   * caller. Returns false if there is nothing to remove.
   */
  truncate(id: number, floors: number): boolean {
    const b = this.byId.get(id);
    if (!b || floors >= b.floors || floors < 1) return false;
    b.floors = floors;
    b.targetFloors = Math.min(b.targetFloors, floors);
    b.condition = Math.min(b.condition, 0.45);
    this.version++;
    return true;
  }

  /**
   * Destroys buildings outright (a fire, a meteor, a god's whim): they vanish, their lots become free and the city will
   * build on them again. A destroyed landmark is rebuilt in time. Returns how many were destroyed.
   */
  destroy(ids: readonly number[]): number {
    const doomed = ids.map((id) => this.byId.get(id)).filter((b): b is Building => !!b);
    if (doomed.length === 0) return 0;
    if (doomed.some((b) => this.styleOf(b).landmark)) {
      this.landmarkStarted = false;
      this.nextLandmark = this.time + 2;
    }
    this.demolish(doomed);
    // a lot that lay in a crater is never built on again (the building was only waiting its turn to fall)
    for (const b of doomed) {
      const lot = this.city.lots[b.lot];
      if (lot && this.impacts.some((m) => pointRectDist(lot, m.x, m.z) < m.radius * 0.95)) lot.dead = true;
    }
    return doomed.length;
  }

  private demolish(doomed: Building[]): void {
    for (const b of doomed) {
      this.byLot.delete(b.lot);
      this.byId.delete(b.id);
    }
    const gone = new Set(doomed);
    this.buildings.splice(0, this.buildings.length, ...this.buildings.filter((b) => !gone.has(b)));
    this.demolished += doomed.length;
    this.version++;
  }

  /**
   * Urban renewal: when the town is built out but short of a service (say a bank or a second hospital), clear a small
   * ordinary building on a lot that can host it. The freed lot is then picked up by the normal build logic.
   */
  private renew(): void {
    this.needs = this.serviceNeeds();
    let role: Role | null = null;
    let worst = 0;
    for (const [r, need] of this.needs)
      if (need >= 1 && need > worst) {
        worst = need;
        role = r;
      }
    if (!role) return;
    const hosts = new Set(DISTRICT_TYPES.filter((t) => this.theme.buildings.styles[t].some((st) => st.role === role)));
    let victim: Building | null = null;
    let victimValue = Infinity;
    for (const b of this.buildings) {
      if (b.state !== 'complete' || !hosts.has(b.type)) continue;
      // ordinary low/mid-rise buildings, or ones of a service that is over-supplied, are expendable
      const r = this.styleOf(b).role;
      if (r ? (this.needs.get(r) ?? 0) > -1 : b.floors > 6) continue;
      const v = this.landValue(this.city.lots[b.lot]) + this.rng.next() * 0.25;
      if (v < victimValue) {
        victimValue = v;
        victim = b;
      }
    }
    if (victim) this.demolish([victim]);
  }

  /** Picks an empty lot (valuable, central, of a type the city currently needs) and starts building on it. */
  private startNew(): boolean {
    const c = this.city.center;
    const cnt = this.counts();
    const housingPressure = this.population / Math.max(20, cnt.housing);
    const jobPressure = this.population / (cnt.jobs * 1.4 + 12);
    const civicCount = this.buildings.filter((b) => b.type === 'civic').length;
    const demand: Record<DistrictType, number> = {
      residential: 0.3 + housingPressure,
      rich: 0.1 + housingPressure * 0.5,
      slums: 0.1 + housingPressure * 0.6,
      commercial: 0.2 + jobPressure,
      industrial: 0.15 + jobPressure * 0.7,
      civic: 0.05 + (civicCount * 350 < this.population ? 0.5 : 0),
    };
    const lots = this.city.lots.filter((l) => !l.dead && this.vacant(l.id));
    if (lots.length === 0) return false;
    // a type whose styles include a service the town is short of gets more attractive; a type with nothing wanted is skipped
    this.needs = this.serviceNeeds();
    const boost = new Map<DistrictType, number>();
    const buildable = new Map<DistrictType, boolean>();
    for (const t of DISTRICT_TYPES) {
      let b = 0;
      let any = false;
      for (const st of this.theme.buildings.styles[t]) {
        if (this.serviceFactor(st) > 0) any = true;
        if (st.role && st.serves) b = Math.max(b, Math.min(3, this.needs.get(st.role) ?? 0));
      }
      boost.set(t, b);
      buildable.set(t, any);
    }
    const weights = lots.map(
      (l) =>
        buildable.get(l.type)
          ? this.landValue(l) ** 1.5 * Math.exp(-Math.hypot(l.x - c.x, l.z - c.z) / (0.6 * this.city.radius)) * (demand[l.type] + 0.5 * boost.get(l.type)!) + 1e-4
          : 0,
    );
    for (let attempt = 0; attempt < 4; attempt++) {
      const total = weights.reduce((a, b) => a + b, 0);
      if (total <= 0) return false;
      let roll = this.rng.next() * total;
      const at = weights.findIndex((w) => (roll -= w) < 0);
      const pick = lots[at < 0 ? lots.length - 1 : at];
      if (this.startBuilding(pick, false, HOUSING.has(pick.type) ? housingPressure : jobPressure)) return true;
      weights[at < 0 ? lots.length - 1 : at] = 0;
    }
    return false;
  }

  /** One growth tick (TICK game days). `step` calls this; a Simulation may call it directly to interleave with NPC ticks. */
  tick(): void {
    this.time += TICK;
    this.syncDistricts();
    const { rng } = this;
    const doomed: Building[] = [];
    let constructing = 0;
    let complete = 0;

    for (const b of this.buildings) {
      const lot = this.city.lots[b.lot];
      if (lot.dead && !this.styleOf(b).landmark) {
        doomed.push(b); // a road was built across it (a landmark is never torn down: the road bends around it)
      } else if (b.state === 'building') {
        b.progress += (TICK * PACE) / b.buildDays;
        if (b.progress >= 1) {
          b.progress = 1;
          b.floors = b.targetFloors;
          b.state = 'complete';
          b.fresh = false;
          this.version++;
        } else constructing++;
      } else if (b.state === 'complete') {
        complete++;
        const lv = this.landValue(lot);
        b.condition -= 0.006 * (1.5 - lv) * TICK; // decays faster where land value is low
        if (rng.chance(0.05 * lv * TICK)) {
          b.condition = Math.min(1, b.condition + 0.3); // owners repair, more so where rich
          if (b.dents?.length) {
            // (and fill in a hole in the wall, the oldest first)
            b.dents.shift();
            if (b.dents.length === 0) b.dents = undefined;
            this.version++;
          }
        }
        if (b.condition < 0.12) {
          b.state = 'abandoned';
          b.abandonedAt = this.time;
          b.abandonDays = rng.range(15, 40);
          this.version++;
        }
      } else if (this.time - b.abandonedAt > b.abandonDays) doomed.push(b);
    }
    if (doomed.length) this.demolish(doomed);

    // population follows capacity: limited by housing and by jobs (unless real NPCs report it)
    const cnt = this.counts();
    if (!this.externalPopulation)
      this.population += (Math.min(0.92 * cnt.housing, 12 + 1.4 * cnt.jobs) - this.population) * (1 - Math.exp(-0.08 * TICK));
    const housingPressure = this.population / Math.max(20, cnt.housing);
    const jobPressure = this.population / (cnt.jobs * 1.4 + 12);

    const cap = Math.min(40, 6 + Math.floor(0.06 * complete));

    // upgrades: add a floor where value and demand justify a taller building than what stands
    for (const b of this.buildings) {
      if (constructing >= cap) break;
      if (b.state !== 'complete' || b.condition < 0.7) continue;
      const style = this.styleOf(b);
      if (b.floors >= style.floors[1]) continue;
      const lv = this.landValue(this.city.lots[b.lot]);
      const want = style.floors[0] + Math.round(this.desiredFraction(lv, style, this.isHome(b) ? housingPressure : jobPressure) * (style.floors[1] - style.floors[0]));
      if (b.floors < want && rng.chance(0.05 * PACE * TICK)) {
        b.state = 'building';
        b.progress = 0;
        b.targetFloors = b.floors + 1;
        b.buildDays = (0.6 + 0.15 * b.targetFloors) * rng.range(0.8, 1.2);
        constructing++;
        this.version++;
      }
    }

    // new construction
    const perTick = (2 + 0.03 * complete) * PACE * TICK;
    let starts = Math.floor(perTick) + (rng.chance(perTick % 1) ? 1 : 0);
    let started = 0;
    while (starts-- > 0 && constructing < cap && this.startNew()) {
      constructing++;
      started++;
    }
    this.maybeLandmark();
    this.terraform();
    if (started === 0 && this.time >= this.nextRenew) {
      this.renew();
      this.nextRenew = this.time + 1;
    }

    // expansion: extend the roads once free lots get scarce
    if (!this.expansionDone && this.time >= this.nextExtend) {
      const alive = this.city.lots.filter((l) => !l.dead).length;
      const free = alive - this.buildings.length;
      if (free < Math.max(6, 0.12 * alive)) {
        const ext = this.builder.extend();
        this.nextExtend = this.time + 4 / PACE;
        if (!ext) this.expansionDone = true;
        else if (ext.newEdges > 0) {
          this.expansions++;
          this.version++;
        }
      }
    }
  }
}
