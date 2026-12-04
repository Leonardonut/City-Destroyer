import { vehicleHit, type Blast } from './blast';
import { reactionTo } from './reaction';
import { DAY_SECONDS } from './clock';
import { BlockerGrid, type Blocker, type Collapses } from './collapse';
import type { FireService } from './firefighting';
import type { CityGrowth } from './growth';
import type { Hazards } from './hazards';
import type { NpcSim } from './npcsim';
import { makeRng, type Rng } from './rng';
import { pointAlong, type Path } from './routing';
import { curveLimit, KERB } from './vehicle';
import { fixedVehicle } from './vehicles';
import type { Wrecks } from './wrecks';

/** Cars a police station keeps, officers in each, cars that may answer calls at once (patrols not counted), and cars sent to one incident at most. */
export const STATION_CARS = 2;
export const OFFICERS = 2;
export const MAX_OUT = 3;
export const PER_INCIDENT = 2;
const DISPATCH_GAP = 4;
/** Seconds an incident has gone on before the call goes out, and how often the city is looked over for incidents. */
export const REACTION = 4;
const SCAN = 1;
/** Seconds after the trouble has gone before the police take their cordon down. */
export const CLEAR_DELAY = 6;
/** Speeds (m/s): answering a call, going home, on patrol; a careful junction against the light; braking and pulling away. */
const CRUISE = 16;
const HOME = 12;
const PATROL = 9;
const CAREFUL = 4.5;
const BRAKE = 6;
const ACCEL = 3.4;
/** An officer on foot (m/s), and the seconds each cone or barrier takes to put down or pick up. */
const WALK = 1.8;
export const PLACE_GAP = 0.8;
/** A car held up by debris for this long (s) near its post gets out and walks the rest of the way, and far from it gives up. */
const BLOCKED = 12;
const NEAR = 25;
/** How far short of the debris the roadblock stands (m), and how far from a fire truck it must be. */
const STAND = 16;
const TRUCK_CLEAR = 14;
/** How often the people inside a cordon are turned back (s). */
const KEEP = 2.5;
/** Pause between patrols (s), and how long a patrol car stops to watch a place. */
const PATROL_WAIT: [number, number] = [20, 55];
const WATCH: [number, number] = [8, 14];

export type CarState = 'waiting' | 'patrol' | 'watch' | 'out' | 'posted' | 'back';
export type OfficerState = 'riding' | 'walking' | 'placing' | 'directing' | 'waving';

export interface Officer {
  id: number;
  car: number;
  state: OfficerState;
  /** What they do when they get where they are going. */
  after: OfficerState;
  x: number;
  z: number;
  heading: number;
  tx: number;
  tz: number;
  /** The way they face once there. */
  face: number;
}

export interface PoliceCar {
  id: number;
  station: number;
  state: CarState;
  /** The incident it is answering (see `Incident.key`), or ''. */
  incident: string;
  path: Path | null;
  s: number;
  v: number;
  /** Where along its path it stops. */
  stopAt: number;
  x: number;
  z: number;
  heading: number;
  /** Where a car at a cordon stopped in its lane (it pulls in to the kerb from there, and further when a fire engine needs the lane). */
  lane: { x: number; z: number; heading: number } | null;
  /** For a car sent to a roadblock: where on the road it goes. */
  spot: { x: number; z: number; heading: number; half: number; travel: number } | null;
  /** Where it pulls to once it has stopped (across the road for a roadblock, in to the kerb at a cordon). */
  park: { x: number; z: number; heading: number } | null;
  /** Flashing lights (answering a call, posted at an incident) and siren (only on the way out). */
  lights: boolean;
  siren: boolean;
  stuck: number;
  gate: number;
  corner: number;
  /** Seconds before it goes on patrol (waiting) or stops watching (watch). */
  wait: number;
  officers: Officer[];
  /** How battered it is by blasts (0..1; at 0.85 it is a wreck) and the parts torn off it. */
  damage: number;
  parts: number;
}

/** Seconds before a station gets a new car in place of one that was destroyed. */
export const RESTOCK = 240;

export type IncidentKind = 'collapse' | 'fire' | 'debris';

/** Trouble the police go to: a building coming down, a fire, or debris lying in a road. */
export interface Incident {
  key: string;
  kind: IncidentKind;
  x: number;
  z: number;
  /** The danger zone: how far from (x, z) people are kept. */
  radius: number;
  /** For debris, the road it lies on. */
  edge: number;
  since: number;
  /** When the trouble was last seen to be over, or -1 while it goes on. */
  gone: number;
  cars: number[];
}

export interface Prop {
  kind: 'cone' | 'barrier';
  x: number;
  z: number;
  heading: number;
}

/** Police across a road that debris has blocked: a car, a line of barriers and cones, and an officer waving traffic back. */
export interface Roadblock {
  key: string;
  edge: number;
  /** The middle of the road there, which way the road runs, and half its width. */
  x: number;
  z: number;
  heading: number;
  half: number;
  car: number;
  props: Prop[];
  /** How many of the props are down, and the seconds towards the next. */
  placed: number;
  clock: number;
  phase: 'setting' | 'holding' | 'clearing';
}

const unit = (a: number, b: number): [number, number] => {
  const l = Math.hypot(a, b) || 1;
  return [a / l, b / l];
};

/**
 * The police. Each police station keeps a couple of cars. They patrol now and then (drive to a place, watch it a while, go home) and
 * answer trouble: a building coming down, a fire, or debris lying in a road. A call goes out a few seconds after the trouble starts
 * to the nearest free car (a few cars at most are out on calls at once, one or two to an incident). The car drives out with its
 * lights and siren on (the traffic pulls over for it, see `Fleet.setEmergency`) and
 *  - at a fall or a fire, stops at the edge of the danger zone, away from the fire engines, and its officers wave people back out of it
 *    (see `Collapses.keepBack`);
 *  - at debris in a road, parks across the road short of the debris, puts out barriers and cones and has an officer direct traffic away.
 *    The road counts as shut to cars planning a route (see `NpcSim.setClosed`) and cars already on it that cannot get on turn round.
 * When the trouble is over (a few seconds with nothing to see) the cones and barriers are taken in, the officers climb back in and the car
 * drives home. It runs here, in game seconds, so it works at any speed of the clock; the renderer draws it.
 */
export class PoliceService {
  readonly cars: PoliceCar[] = [];
  readonly incidents = new Map<string, Incident>();
  readonly roadblocks: Roadblock[] = [];
  private nextId = 0;
  private sinceDispatch = DISPATCH_GAP;
  private sinceScan = SCAN;
  private sinceKeep = 0;
  private clock = 0;
  private known = -1;
  private readonly rng: Rng;
  private readonly blocks = new BlockerGrid();
  private blockVersion = -1;
  private readonly giveUp = new Map<string, number>();
  private debrisCache = new Map<number, { x: number; z: number; n: number }>();
  private debrisFor = -2;
  /** Cars lost to blasts: the station and when, so it gets a new one after a while. */
  private readonly lost: { station: number; at: number }[] = [];

  constructor(
    private readonly growth: CityGrowth,
    private readonly npcs: NpcSim,
    private readonly hazards: Hazards,
    private readonly collapses: Collapses,
    private readonly fire: FireService,
    private readonly wrecks: Wrecks,
    seed: string | number,
  ) {
    this.rng = makeRng(seed, 'police');
  }

  /** Stations: finished, usable buildings whose role is the police. */
  get stations() {
    return this.growth.buildings.filter((b) => this.growth.styleOf(b).role === 'police' && b.state === 'complete' && this.growth.isUsable(b));
  }

  /** Cars that are out of their stations. */
  get out(): PoliceCar[] {
    return this.cars.filter((c) => c.state !== 'waiting');
  }

  /** Cars on a call (driving to it or posted there). */
  get responders(): PoliceCar[] {
    return this.cars.filter((c) => c.state === 'out' || c.state === 'posted');
  }

  /** Every officer who is not in a car. */
  get officers(): Officer[] {
    return this.cars.flatMap((c) => c.officers.filter((o) => o.state !== 'riding'));
  }

  /** Cars with their sirens on (where the sound comes from). */
  get sirens(): PoliceCar[] {
    return this.cars.filter((c) => c.siren);
  }

  /** The boxes police cars and roadblocks fill in the road, for the traffic to go round (or, across a whole road, to wait at). */
  get parked(): Blocker[] {
    const out: Blocker[] = [];
    for (const r of this.roadblocks) out.push({ x: r.x, z: r.z, hx: 0.6, hz: r.half + 0.5, c: Math.cos(r.heading), s: Math.sin(r.heading) });
    for (const c of this.cars) if (c.state === 'posted' && !this.roadblocks.some((r) => r.car === c.id)) out.push({ x: c.x, z: c.z, hx: 2.35, hz: 1, c: Math.cos(c.heading), s: Math.sin(c.heading) });
    return out;
  }

  /** Advances `dt` game seconds. */
  step(dt: number): void {
    let left = Math.min(dt, 30);
    while (left > 1e-9) {
      const h = Math.min(left, 0.5);
      this.tick(h);
      left -= h;
    }
  }

  private tick(dt: number): void {
    this.clock += dt;
    this.sinceDispatch += dt;
    this.sinceScan += dt;
    this.sinceKeep += dt;
    if (this.blockVersion !== this.collapses.version) {
      this.blockVersion = this.collapses.version;
      this.blocks.set(this.collapses.blockers);
      this.sinceScan = SCAN;
    }
    if (this.lost.length && this.lost.some((l) => this.clock - l.at > RESTOCK)) {
      this.lost.splice(0, this.lost.length, ...this.lost.filter((l) => this.clock - l.at <= RESTOCK));
      this.known = -1;
    }
    this.sync();
    if (this.sinceScan >= SCAN) {
      this.sinceScan = 0;
      this.scan();
    }
    this.dispatch();
    for (const c of this.cars) {
      this.leaveOnPatrol(c, dt);
      this.drive(c, dt);
      this.work(c, dt);
    }
    if (this.sinceKeep >= KEEP) this.sinceKeep = 0;
  }

  /** Gives each station its cars, and takes them away with the station. */
  private sync(): void {
    if (this.known === this.growth.version) return;
    this.known = this.growth.version;
    const stations = this.stations;
    const ids = new Set(stations.map((b) => b.id));
    for (let i = this.cars.length - 1; i >= 0; i--) if (!ids.has(this.cars[i].station) && this.cars[i].state === 'waiting') this.cars.splice(i, 1);
    for (const b of stations)
      for (let k = this.cars.filter((c) => c.station === b.id).length + this.lost.filter((l) => l.station === b.id).length; k < STATION_CARS; k++)
        this.cars.push({ id: this.nextId++, station: b.id, state: 'waiting', incident: '', path: null, s: 0, v: 0, stopAt: 0, x: b.x, z: b.z, heading: 0, lane: null, spot: null, park: null, lights: false, siren: false, stuck: 0, gate: 0, corner: 0, wait: this.rng.range(...PATROL_WAIT), officers: [], damage: 0, parts: 0 });
  }

  // ------------------------------------------------------------ looking for trouble

  /** Notes the trouble there is now, and when it is over. Runs whether or not there is a police station: the closed roads matter anyway. */
  private scan(): void {
    const seen = new Set<string>();
    const note = (key: string, kind: IncidentKind, x: number, z: number, radius: number, edge = -1): void => {
      seen.add(key);
      const inc = this.incidents.get(key);
      if (inc) Object.assign(inc, { x, z, radius, gone: -1 });
      else this.incidents.set(key, { key, kind, x, z, radius, edge, since: this.clock, gone: -1, cars: [] });
    };
    for (const c of this.collapses.active) note(`col:${c.id}`, 'collapse', c.x, c.z, Math.min(70, c.reach + c.height * 0.6 + 14));
    for (const f of this.hazards.fires) if (f.phase === 'burning' && (f.building >= 0 || f.radius >= 6)) note(`fire:${f.id}`, 'fire', f.x, f.z, Math.min(64, f.radius + 28));
    for (const [edge, d] of this.debrisOnRoads()) note(`deb:${edge}`, 'debris', d.x, d.z, 16, edge);
    for (const [key, inc] of this.incidents) {
      if (seen.has(key)) continue;
      if (inc.gone < 0) inc.gone = this.clock;
      else if (this.clock - inc.gone > CLEAR_DELAY + 30 && inc.cars.length === 0) this.incidents.delete(key);
    }
    this.shut();
  }

  /** Debris that blocks a good part of a road, by the road: where the heaps lie (their middle). */
  private debrisOnRoads(): Map<number, { x: number; z: number; n: number }> {
    // (fallen pieces and heaps are worked out when they change; wrecked vehicles lying in the road count the same way, every time)
    if (this.debrisFor !== this.blockVersion) {
      this.debrisFor = this.blockVersion;
      this.debrisCache = this.intrusions(this.collapses.blockers);
    }
    const wrecks = this.wrecks.blockers();
    if (wrecks.length === 0) return this.debrisCache;
    const out = new Map([...this.debrisCache].map(([k, v]) => [k, { ...v }]));
    for (const [edge, w] of this.intrusions(wrecks)) {
      const e = out.get(edge);
      if (e) Object.assign(e, { x: (e.x * e.n + w.x * w.n) / (e.n + w.n), z: (e.z * e.n + w.z * w.n) / (e.n + w.n), n: e.n + w.n });
      else out.set(edge, w);
    }
    return out;
  }

  /** The roads that these boxes on the ground block a good part of, by road: where they lie (their middle). */
  private intrusions(blockers: readonly Blocker[]): Map<number, { x: number; z: number; n: number }> {
    const out = new Map<number, { x: number; z: number; n: number }>();
    for (const b of blockers) {
      if (Math.max(b.hx, b.hz) < 1) continue;
      const r = this.npcs.roadAt(b.x, b.z);
      if (!r || r.off > r.half + Math.hypot(b.hx, b.hz)) continue;
      // how far it reaches into the road across it: the box's extent along the road's normal
      const run = this.npcs.roadRun(r.edge);
      const [ux, uz] = unit(run.bx - run.ax, run.bz - run.az);
      const nx = -uz;
      const nz = ux;
      const extent = Math.abs(nx * b.c + nz * b.s) * b.hx + Math.abs(-nx * b.s + nz * b.c) * b.hz;
      const intrusion = r.half - (r.off - extent);
      if (intrusion < r.half * 0.6) continue;
      const e = out.get(r.edge) ?? { x: 0, z: 0, n: 0 };
      e.x += b.x;
      e.z += b.z;
      e.n++;
      out.set(r.edge, e);
    }
    for (const e of out.values()) {
      e.x /= e.n;
      e.z /= e.n;
    }
    return out;
  }

  /** Tells the routing which roads are shut: those with debris in them and those the police have put a roadblock across. */
  private shut(): void {
    const edges = new Set<number>();
    for (const i of this.incidents.values()) if (i.kind === 'debris' && i.gone < 0) edges.add(i.edge);
    for (const r of this.roadblocks) edges.add(r.edge);
    this.npcs.setClosed(edges);
  }

  // ------------------------------------------------------------ sending cars out

  private wants(i: Incident): number {
    return i.kind === 'debris' ? 1 : i.kind === 'collapse' || i.radius > 38 ? PER_INCIDENT : 1;
  }

  private weight(i: Incident): number {
    return i.kind === 'collapse' ? 3 : i.kind === 'fire' ? 2 : 1;
  }

  private nearestFree(x: number, z: number): PoliceCar | null {
    let best: PoliceCar | null = null;
    let bestD = Infinity;
    for (const c of this.cars) {
      if (c.state !== 'waiting' && c.state !== 'patrol' && c.state !== 'watch') continue;
      const d = Math.hypot(c.x - x, c.z - z);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }

  /** Sends the nearest free car to the worst trouble nobody is dealing with yet (one at a time, a few at most). */
  private dispatch(): void {
    if (this.sinceDispatch < DISPATCH_GAP || this.responders.length >= MAX_OUT) return;
    const calls = [...this.incidents.values()]
      .filter((i) => i.gone < 0 && this.clock - i.since >= REACTION && i.cars.length < this.wants(i) && (this.giveUp.get(i.key) ?? -1) < this.clock)
      .sort((p, q) => this.weight(q) - this.weight(p) || p.since - q.since);
    for (const inc of calls) {
      const car = this.nearestFree(inc.x, inc.z);
      if (car && this.send(car, inc)) return;
    }
  }

  /** Whether a fire engine is out or at work within `r` metres of a point. */
  private truckNear(x: number, z: number, r: number): boolean {
    return this.fire.trucks.some((t) => t.state !== 'waiting' && Math.hypot(t.x - x, t.z - z) < r);
  }

  /** The place on a road where a roadblock goes: short of the debris, at whichever end the car comes from, away from fire engines. */
  private blockSpot(inc: Incident, from: { x: number; z: number }): { x: number; z: number; heading: number; half: number; travel: number } {
    const run = this.npcs.roadRun(inc.edge);
    const [ux, uz] = unit(run.bx - run.ax, run.bz - run.az);
    const half = this.npcs.roadAt(inc.x, inc.z)?.half ?? 6;
    const at = Math.max(0, Math.min(run.len, (inc.x - run.ax) * ux + (inc.z - run.az) * uz));
    let best: { x: number; z: number; heading: number; half: number; travel: number } | null = null;
    let bestScore = Infinity;
    for (const dir of [1, -1]) {
      // coming from the a end the traffic travels along +u (dir 1); from the b end along -u
      const s = dir > 0 ? Math.max(3, at - STAND) : Math.min(run.len - 3, at + STAND);
      const x = run.ax + ux * s;
      const z = run.az + uz * s;
      const score = Math.hypot(from.x - x, from.z - z) + (this.truckNear(x, z, TRUCK_CLEAR + 8) ? 1000 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = { x, z, heading: Math.atan2(uz, ux), half, travel: dir > 0 ? Math.atan2(uz, ux) : Math.atan2(-uz, -ux) };
      }
    }
    return best!;
  }

  private send(car: PoliceCar, inc: Incident): boolean {
    const here = { x: car.x, z: car.z };
    let target: { x: number; z: number };
    if (inc.kind === 'debris') target = this.blockSpot(inc, here);
    else {
      // the edge of the danger zone on the side the car comes from (a second car takes a point further round)
      const a = Math.atan2(here.z - inc.z, here.x - inc.x) + (inc.cars.length > 0 ? 1.15 : 0);
      target = { x: inc.x + Math.cos(a) * inc.radius, z: inc.z + Math.sin(a) * inc.radius };
    }
    const path = this.npcs.driveRoute(car.state === 'waiting' ? { building: car.station } : here, target);
    if (!path || path.len < 1) return false;
    car.spot = inc.kind === 'debris' ? (target as ReturnType<PoliceService['blockSpot']>) : null;
    let stop = path.len;
    if (inc.kind !== 'debris') {
      // the car stays out of the danger zone and clear of the fire engines
      const p = { x: 0, z: 0, heading: 0 };
      for (let tries = 0; stop > 8 && tries < 14; tries++) {
        pointAlong(path, stop, p);
        if (Math.hypot(p.x - inc.x, p.z - inc.z) >= inc.radius * 0.92 && !this.truckNear(p.x, p.z, TRUCK_CLEAR)) break;
        stop -= 5;
      }
    }
    Object.assign(car, { state: 'out', incident: inc.key, path, s: 0, v: 0, stopAt: stop, gate: 0, corner: 0, stuck: 0, lights: true, siren: true, park: null });
    pointAlong(path, 0, car);
    car.officers = Array.from({ length: OFFICERS }, () => ({ id: this.nextId++, car: car.id, state: 'riding' as const, after: 'riding' as const, x: car.x, z: car.z, heading: car.heading, tx: car.x, tz: car.z, face: car.heading }));
    inc.cars.push(car.id);
    this.sinceDispatch = 0;
    return true;
  }

  // ------------------------------------------------------------ patrols

  /** A car that has waited long enough drives to a place across town, watches it a while and comes back. */
  private leaveOnPatrol(c: PoliceCar, dt: number): void {
    if (c.state !== 'waiting') return;
    c.wait -= dt;
    if (c.wait > 0) return;
    c.wait = 10;
    const st = this.growth.building(c.station);
    if (!st || this.cars.some((o) => o.station === c.station && (o.state === 'patrol' || o.state === 'watch'))) return;
    const places = this.growth.buildings.filter((b) => b.state === 'complete' && b.id !== st.id && Math.hypot(b.x - st.x, b.z - st.z) > 120 && Math.hypot(b.x - st.x, b.z - st.z) < 700);
    if (places.length === 0) return;
    const to = places[Math.floor(this.rng.next() * places.length)];
    const path = this.npcs.driveRoute({ building: st.id }, { building: to.id });
    if (!path || path.len < 60) return;
    Object.assign(c, { state: 'patrol', incident: '', path, s: 0, v: 0, stopAt: Math.max(0, path.len - 10), gate: 0, corner: 0, stuck: 0, lights: false, siren: false, park: null });
    pointAlong(path, 0, c);
  }

  // ------------------------------------------------------------ driving

  /** Moves a car along its route: up to speed, slow at corners and through junctions, stopping short of debris and at its stop. */
  private drive(c: PoliceCar, dt: number): void {
    const path = c.path;
    if (!path || (c.state !== 'out' && c.state !== 'back' && c.state !== 'patrol')) return;
    const end = c.state === 'back' ? path.len : Math.min(path.len, c.stopAt);
    let target = c.state === 'out' ? CRUISE : c.state === 'back' ? HOME : PATROL;
    const cruise = target;
    if (path.corners) {
      while (c.corner < path.corners.length && path.corners[c.corner].s1 < c.s) c.corner++;
      target = Math.min(target, curveLimit(path, c.s, cruise, c.corner));
    }
    const gates = path.gates ?? [];
    while (c.gate < gates.length && gates[c.gate].clear < c.s) c.gate++;
    const sig = this.npcs.signals;
    const now = Math.max(this.npcs.smooth, this.npcs.time);
    for (let i = c.gate; i < gates.length && gates[i].stop - c.s < 40; i++) {
      const g = gates[i];
      if (g.kind !== 'car') continue;
      const dist = Math.max(0, g.stop - c.s);
      const arrive = now + dist / Math.max(c.v, CAREFUL) / DAY_SECONDS;
      if (sig?.enabled && sig.nextGreen(g.node, g.group, arrive) <= arrive + 1e-9) continue;
      // (a car on a call feels its way through against the light; the others wait for it)
      target = Math.min(target, c.state === 'out' ? Math.sqrt(CAREFUL * CAREFUL + 2 * BRAKE * 0.6 * dist) : Math.sqrt(2 * BRAKE * 0.7 * dist));
    }
    let room = end - c.s;
    if (this.blocks.count > 0 && this.blocks.near(c.x, c.z)) {
      const p = { x: 0, z: 0, heading: 0 };
      for (let k = 4; k <= 30; k += 2) {
        pointAlong(path, c.s + k, p);
        if (this.blocks.at(p.x, p.z, 1.6)) {
          room = Math.min(room, k - 5);
          break;
        }
      }
    }
    const blocked = room < end - c.s - 0.5;
    target = Math.min(target, Math.sqrt(2 * BRAKE * 0.7 * Math.max(0, room)));
    c.v += Math.max(-BRAKE * dt, Math.min(ACCEL * dt, target - c.v));
    if (room <= 0.3 && c.v < 0.3) c.v = 0;
    c.s = Math.min(end, c.s + c.v * dt);
    pointAlong(path, c.s, c);
    c.stuck = blocked && c.v < 0.3 ? c.stuck + dt : 0;
    const there = c.s >= end - 0.3 && c.v < 0.5;
    if (c.state === 'out') {
      if (there || (c.stuck > BLOCKED && end - c.s <= NEAR)) this.arrive(c);
      else if (c.stuck > BLOCKED) {
        // the way is shut and the call is far: give it up (another car may find a way) and go home
        this.giveUp.set(c.incident, this.clock + 60);
        this.recall(c);
      }
    } else if (c.state === 'back' && (there || c.stuck > BLOCKED)) {
      Object.assign(c, { state: 'waiting', path: null, lights: false, siren: false, wait: this.rng.range(...PATROL_WAIT), officers: [] });
    } else if (c.state === 'patrol' && (there || c.stuck > BLOCKED)) {
      Object.assign(c, { state: 'watch', path: null, wait: this.rng.range(...WATCH) });
    }
  }

  /** Sends a car home. */
  private recall(c: PoliceCar): void {
    const inc = this.incidents.get(c.incident);
    if (inc) inc.cars = inc.cars.filter((id) => id !== c.id);
    const station = this.growth.building(c.station);
    const path = station ? this.npcs.driveRoute({ x: c.x, z: c.z }, { building: station.id }) : null;
    for (const o of c.officers) Object.assign(o, { state: 'riding', after: 'riding', x: c.x, z: c.z });
    if (!path) {
      Object.assign(c, { state: 'waiting', path: null, lights: false, siren: false, incident: '', park: null, wait: this.rng.range(...PATROL_WAIT), officers: [] });
      return;
    }
    Object.assign(c, { state: 'back', path, s: 0, v: 0, gate: 0, corner: 0, stuck: 0, incident: '', lights: false, siren: false, park: null });
  }

  // ------------------------------------------------------------ at the scene

  /** The car has got as near as it can: its officers get out, and it sets up whatever the trouble needs. */
  private arrive(c: PoliceCar): void {
    const inc = this.incidents.get(c.incident);
    c.state = 'posted';
    c.siren = false;
    c.v = 0;
    for (const o of c.officers) Object.assign(o, { x: c.x, z: c.z }); // (they get out where the car stopped)
    if (!inc) return;
    if (inc.kind === 'debris') {
      const spot = c.spot ?? this.blockSpot(inc, c);
      const [ux, uz] = [Math.cos(spot.heading), Math.sin(spot.heading)];
      const nx = -uz;
      const nz = ux;
      const props: Prop[] = [];
      // a line across the road, from kerb to kerb with the car in the middle: barriers and cones, a barrier every third
      for (const side of [-1, 1])
        for (let o = 2.9, i = 0; o <= spot.half - 0.4; o += 1.4, i++) props.push({ kind: i === 0 ? 'barrier' : 'cone', x: spot.x + nx * o * side, z: spot.z + nz * o * side, heading: spot.heading });
      // and a few cones back along the road to slow the traffic down
      const back = [Math.cos(spot.travel + Math.PI), Math.sin(spot.travel + Math.PI)];
      for (const d of [4, 7, 10, 13, 16]) props.push({ kind: 'cone', x: spot.x + back[0] * d, z: spot.z + back[1] * d, heading: spot.heading });
      props.sort((p, q) => (p.x - spot.x) * nx + (p.z - spot.z) * nz - ((q.x - spot.x) * nx + (q.z - spot.z) * nz));
      this.roadblocks.push({ key: inc.key, edge: inc.edge, x: spot.x, z: spot.z, heading: spot.heading, half: spot.half, car: c.id, props, placed: 0, clock: 0, phase: 'setting' });
      c.park = { x: spot.x, z: spot.z, heading: spot.heading + Math.PI / 2 };
      const facing = spot.travel + Math.PI; // facing the traffic that comes up to it
      const [o0, o1] = c.officers;
      Object.assign(o0, { state: 'placing', after: 'directing', tx: props[0].x, tz: props[0].z, face: facing });
      Object.assign(o1, { state: 'walking', after: 'waving', tx: spot.x + nx * (spot.half + 1.4) + back[0] * 2, tz: spot.z + nz * (spot.half + 1.4) + back[1] * 2, face: Math.atan2(nz, nx) });
      this.shut();
    } else {
      // pulls in to the kerb (the fire engines can still get by); the officers stand either side of it, facing the people coming
      c.lane = { x: c.x, z: c.z, heading: c.heading };
      c.park = this.kerb(c.lane, KERB);
      const away = Math.atan2(c.z - inc.z, c.x - inc.x);
      const [o0, o1] = c.officers;
      const side = [Math.cos(away + Math.PI / 2), Math.sin(away + Math.PI / 2)];
      Object.assign(o0, { state: 'walking', after: 'waving', tx: c.x + side[0] * 3.2 + Math.cos(away) * 1.5, tz: c.z + side[1] * 3.2 + Math.sin(away) * 1.5, face: away });
      Object.assign(o1, { state: 'walking', after: 'waving', tx: c.x - side[0] * 3.2 + Math.cos(away) * 1.5, tz: c.z - side[1] * 3.2 + Math.sin(away) * 1.5, face: away });
    }
  }

  private kerb(lane: { x: number; z: number; heading: number }, off: number): { x: number; z: number; heading: number } {
    return { x: lane.x - Math.sin(lane.heading) * off, z: lane.z + Math.cos(lane.heading) * off, heading: lane.heading };
  }

  /** Whether a fire engine on a call has a route that passes close to a point in the next stretch of its way. */
  private engineComing(p: { x: number; z: number }): boolean {
    const at = { x: 0, z: 0, heading: 0 };
    for (const t of this.fire.trucks) {
      if (t.state !== 'out' || !t.path) continue;
      for (let k = 0; k <= 70; k += 3) {
        pointAlong(t.path, Math.min(t.path.len, t.s + k), at);
        if (Math.hypot(at.x - p.x, at.z - p.z) < 4.2) return true;
      }
    }
    return false;
  }

  /** A posted car at work: officers on their feet, the cordon or roadblock kept, and taken down when the trouble is over. */
  private work(c: PoliceCar, dt: number): void {
    if (c.state === 'watch') {
      c.wait -= dt;
      if (c.wait <= 0) this.recall(c);
      return;
    }
    if (c.state !== 'posted') return;
    // at a cordon the car pulls in to the kerb, and right up onto the pavement while a fire engine on a call needs the lane it stands in
    if (c.lane && this.roadblocks.every((r) => r.car !== c.id)) c.park = this.kerb(c.lane, this.engineComing(c.lane) ? KERB + 3.4 : KERB);
    // the car eases to where it parks
    if (c.park) {
      const dx = c.park.x - c.x;
      const dz = c.park.z - c.z;
      const d = Math.hypot(dx, dz);
      const step = Math.min(d, 2.2 * dt);
      if (d > 1e-4) {
        c.x += (dx / d) * step;
        c.z += (dz / d) * step;
      }
      const turn = Math.atan2(Math.sin(c.park.heading - c.heading), Math.cos(c.park.heading - c.heading));
      c.heading += Math.max(-1.1 * dt, Math.min(1.1 * dt, turn));
    }
    this.walk(c, dt);
    const inc = this.incidents.get(c.incident);
    const rb = this.roadblocks.find((r) => r.car === c.id);
    const over = !inc || inc.gone >= 0 && this.clock - inc.gone > CLEAR_DELAY;
    if (!over && inc) {
      if (rb) this.hold(c, rb, dt);
      else if (this.sinceKeep >= KEEP) this.collapses.keepBack(inc.x, inc.z, inc.radius);
      return;
    }
    // the trouble is over: the cones and barriers come in, then the officers get back in and the car goes home
    if (rb) {
      this.takeDown(c, rb, dt);
      return;
    }
    for (const o of c.officers) if (o.state !== 'riding' && o.after !== 'riding') Object.assign(o, { state: 'walking', after: 'riding', tx: c.x, tz: c.z });
    if (c.officers.every((o) => o.state === 'riding')) this.recall(c);
  }

  /** Puts the cones and barriers down one by one, with an officer going along the line, then holds the road. */
  private hold(c: PoliceCar, rb: Roadblock, dt: number): void {
    const [o0] = c.officers;
    if (rb.phase === 'clearing') rb.phase = 'setting';
    if (rb.phase === 'setting') {
      rb.clock += dt;
      while (rb.clock >= PLACE_GAP && rb.placed < rb.props.length) {
        rb.clock -= PLACE_GAP;
        rb.placed++;
      }
      const next = rb.props[Math.min(rb.placed, rb.props.length - 1)];
      if (rb.placed < rb.props.length) Object.assign(o0, { state: 'placing', tx: next.x, tz: next.z });
      else {
        rb.phase = 'holding';
        const post = this.directingPost(rb);
        Object.assign(o0, { state: 'walking', after: 'directing', tx: post.x, tz: post.z, face: post.face });
      }
    }
    if (this.sinceKeep >= KEEP) this.collapses.keepBack(rb.x, rb.z, 14);
  }

  /** Where the officer who waves traffic back stands: in the road, a few metres short of the barrier on the side the cones trail back to, facing the cars. */
  private directingPost(rb: Roadblock): { x: number; z: number; face: number } {
    const last = rb.props[rb.props.length - 1];
    const [bx, bz] = unit(last.x - rb.x, last.z - rb.z);
    return { x: rb.x + bx * 4.5 - bz * 0.9, z: rb.z + bz * 4.5 + bx * 0.9, face: Math.atan2(bz, bx) };
  }

  /** Takes the props in, last first, with an officer going along the line; when they are all in the road is open. */
  private takeDown(c: PoliceCar, rb: Roadblock, dt: number): void {
    rb.phase = 'clearing';
    rb.clock += dt;
    const [o0] = c.officers;
    while (rb.clock >= PLACE_GAP && rb.placed > 0) {
      rb.clock -= PLACE_GAP;
      rb.placed--;
    }
    if (rb.placed > 0) {
      const p = rb.props[rb.placed - 1];
      Object.assign(o0, { state: 'placing', tx: p.x, tz: p.z });
      return;
    }
    this.roadblocks.splice(this.roadblocks.indexOf(rb), 1);
    this.shut();
    for (const o of c.officers) Object.assign(o, { state: 'walking', after: 'riding', tx: c.x, tz: c.z });
    c.park = null;
  }

  /** Officers on foot: walk to where they are going, then do what they came for (and face the way they should). */
  private walk(c: PoliceCar, dt: number): void {
    for (const o of c.officers) {
      if (o.state === 'riding') continue;
      const dx = o.tx - o.x;
      const dz = o.tz - o.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.4) {
        const step = Math.min(d, WALK * dt * (o.state === 'placing' ? 1.4 : 1));
        o.x += (dx / d) * step;
        o.z += (dz / d) * step;
        o.heading = Math.atan2(dz, dx);
      } else if (o.state === 'walking') {
        o.state = o.after;
        if (o.state !== 'riding') o.heading = o.face;
      } else if (o.state === 'placing') o.heading = Math.atan2(dz, dx) || o.heading;
    }
  }

  /**
   * A blast reaches the cars that are out (one in its station is safe in the garage): the nearer and the lighter, the harder it is hit
   * (see `vehicleHit`). A car thrown, or battered past saving, becomes a wreck that burns and perhaps blows up; its officers beside it
   * are killed; and the station sends another car to the call (and in time replaces the lost one). Returns how many cars were destroyed.
   */
  blast(b: Blast, ground: (x: number, z: number) => number): number {
    let destroyed = 0;
    for (const c of [...this.cars]) {
      if (c.state === 'waiting') continue;
      // officers on foot near the middle of the blast are killed: their bodies are thrown like anyone's
      const killed = c.officers.filter((o) => o.state !== 'riding' && Math.hypot(o.x - b.x, o.z - b.z, ground(o.x, o.z) + 1.2 - b.y) <= b.radius * 0.35 * b.power);
      if (killed.length) {
        c.officers = c.officers.filter((o) => !killed.includes(o));
        for (const o of killed) this.fall(o, b);
      }
      const h = vehicleHit('police', c.x - b.x, c.z - b.z, ground(c.x, c.z) + 0.9 - b.y, b, () => this.rng.next());
      if (h.kind === 'none' && h.damage === 0) continue;
      c.damage = Math.min(1, c.damage + h.damage);
      c.parts |= h.parts;
      if (h.kind === 'thrown' || c.damage >= 0.85) {
        this.destroy(c, h, ground);
        destroyed++;
      } else if (h.kind === 'shove') c.v = 0;
    }
    return destroyed;
  }

  /** An officer killed by a blast: a body is left, thrown by the blast like any other. */
  private fall(o: Officer, b: Blast): void {
    const dx = o.x - b.x;
    const dz = o.z - b.z;
    const rea = reactionTo(Math.hypot(dx, dz) / b.radius, b.power, dx, dz, 80, () => this.rng.next());
    this.npcs.leaveBody({
      id: -2_000_000 - o.id, name: 'Police officer', x: o.x, z: o.z, heading: o.heading, push: rea.push, cause: 'killed by a rocket',
      look: { shirt: '#27395c', pants: '#171d2b', hat: '#141a28', skin: o.id % 5 }, spin: rea.spin, flail: rea.flail, wound: Math.max(0.5, rea.hurt), mass: 80, sever: rea.sever,
    });
  }

  private destroy(c: PoliceCar, h: ReturnType<typeof vehicleHit>, ground: (x: number, z: number) => number): void {
    const thrown = h.kind === 'thrown';
    this.wrecks.launch(fixedVehicle('police'), c.x, ground(c.x, c.z), c.z, c.heading, thrown ? h.v : { x: 0, y: 0, z: 0 }, thrown ? h.spin : { x: 0, y: 0, z: 0 }, h.burn || 40, { fuse: thrown ? h.fuse : 0, parts: c.parts });
    this.cars.splice(this.cars.indexOf(c), 1);
    const inc = this.incidents.get(c.incident);
    if (inc) inc.cars = inc.cars.filter((id) => id !== c.id);
    for (let i = this.roadblocks.length - 1; i >= 0; i--) if (this.roadblocks[i].car === c.id) this.roadblocks.splice(i, 1);
    this.shut();
    this.lost.push({ station: c.station, at: this.clock });
    // (another car is sent to the call at once)
    this.sinceDispatch = DISPATCH_GAP;
  }

  /** Puts every car back in its station (a new game). */
  clear(): void {
    this.cars.length = 0;
    this.lost.length = 0;
    this.incidents.clear();
    this.roadblocks.length = 0;
    this.known = -1;
    this.npcs.setClosed([]);
  }
}
