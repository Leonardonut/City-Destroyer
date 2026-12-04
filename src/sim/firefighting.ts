import { vehicleHit, type Blast } from './blast';
import { reactionTo } from './reaction';
import { DAY_SECONDS } from './clock';
import { BlockerGrid, type Collapses } from './collapse';
import type { Building, CityGrowth } from './growth';
import type { Fire, Hazards } from './hazards';
import type { NpcSim } from './npcsim';
import { makeRng, type Rng } from './rng';
import { pointAlong, type Path } from './routing';
import { curveLimit } from './vehicle';
import { fixedVehicle } from './vehicles';
import type { Wrecks } from './wrecks';

/** Trucks a station keeps, firefighters on each truck, trucks that may be out at once, and the wait between one leaving and the next. */
export const STATION_TRUCKS = 2;
export const CREW = 3;
export const MAX_OUT = 3;
const DISPATCH_GAP = 5;
/** Seconds a fire burns before the alarm is raised and the crew is out of the door. */
export const REACTION = 7;
/** Truck speeds (m/s): on an open road, and through a junction against the light; how hard it may brake and accelerate. */
const CRUISE = 17;
const CAREFUL = 4.5;
const BRAKE = 6;
const ACCEL = 3.2;
/** A truck stops this far short of the building's door, and the crew stands this far from the fire (plus its radius). */
const STAND_OFF = 9;
const POST = 7;
/** Running speed of a firefighter in gear (m/s), and how much of a fire one of them puts out per second with a hose. */
const RUN = 3.6;
export const DOUSE_RATE = 0.03;
/** A truck held up by debris for this long (s) goes home if the fire is far, and sends its crew ahead on foot if it is near. */
const BLOCKED = 10;
const NEAR = 25;
/** Crews keep this far from a building coming down (plus its height). */
const SAFE = 20;

export type TruckState = 'waiting' | 'out' | 'working' | 'back';
export type FighterState = 'riding' | 'running' | 'spraying' | 'retreating' | 'boarding';

export interface Truck {
  id: number;
  station: number;
  state: TruckState;
  /** The fire it is going to or fighting, or -1. */
  fire: number;
  path: Path | null;
  /** Distance along the path, speed, and where it is (the middle of the truck, and which way it faces). */
  s: number;
  v: number;
  x: number;
  z: number;
  heading: number;
  /** Flashing lights (out, working and on the way back) and siren (only on the way out). */
  lights: boolean;
  siren: boolean;
  /** How far short of the building it stops (a second truck at the same fire stops further back), and which truck at that fire it is (0, 1). */
  standOff: number;
  slot: number;
  /** Seconds it has been held up by debris, and the next signal and curve on its route. */
  stuck: number;
  gate: number;
  corner: number;
  crew: Fighter[];
  /** How battered it is by blasts (0..1; at 0.85 it is a wreck) and the parts torn off it. */
  damage: number;
  parts: number;
}

/** Seconds before a station gets a new truck in place of one that was destroyed. */
export const RESTOCK = 240;

export interface Fighter {
  id: number;
  truck: number;
  state: FighterState;
  x: number;
  z: number;
  heading: number;
  /** Where they are heading, and where their hose is pointed (a point in the fire, with its height above the ground). */
  tx: number;
  tz: number;
  aim: { x: number; y: number; z: number };
  speed: number;
}

/**
 * The fire service. Each fire station keeps a couple of trucks. A fire that has been burning a few seconds is answered by the
 * nearest free truck (the biggest, closest fires first, never more than a few trucks out at once, one leaving every few seconds):
 * it drives out along the roads with its lights and siren on, slowing for corners and feeling its way through junctions against
 * the light, stops short of the building, and its crew climbs down, runs to the fire and sprays it until it is out, keeping well
 * clear of a building that is coming down and of debris in the road. Then everyone climbs back on and it drives home.
 * The trucks run here, in game seconds, so the service works at any speed of the clock; the renderer draws them and the traffic
 * makes way for them (see `Fleet.setEmergency`).
 */
export class FireService {
  readonly trucks: Truck[] = [];
  private nextId = 0;
  private sinceDispatch = DISPATCH_GAP;
  private readonly rng: Rng;
  private readonly blocks = new BlockerGrid();
  private blockVersion = -1;
  private readonly giveUp = new Map<number, number>();
  private clock = 0;
  private known = -1;
  /** Trucks lost to blasts: the station and when, so it gets a new one after a while. */
  private readonly lost: { station: number; at: number }[] = [];

  constructor(
    private readonly growth: CityGrowth,
    private readonly npcs: NpcSim,
    private readonly hazards: Hazards,
    private readonly collapses: Collapses,
    seed: string | number,
  ) {
    this.rng = makeRng(seed, 'fire-service');
  }

  /** Stations: finished, usable buildings whose role is the fire service. */
  get stations(): Building[] {
    return this.growth.buildings.filter((b) => this.growth.styleOf(b).role === 'fire' && b.state === 'complete' && this.growth.isUsable(b));
  }

  /** Trucks that are out of their stations. */
  get out(): Truck[] {
    return this.trucks.filter((t) => t.state !== 'waiting');
  }

  /** Every firefighter who is not on a truck. */
  get fighters(): Fighter[] {
    return this.trucks.flatMap((t) => t.crew.filter((f) => f.state !== 'riding'));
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
    if (this.blockVersion !== this.collapses.version) {
      this.blockVersion = this.collapses.version;
      this.blocks.set(this.collapses.blockers);
    }
    if (this.lost.length && this.lost.some((l) => this.clock - l.at > RESTOCK)) {
      this.lost.splice(0, this.lost.length, ...this.lost.filter((l) => this.clock - l.at <= RESTOCK));
      this.known = -1;
    }
    this.sync();
    this.dispatch();
    for (const t of this.trucks) {
      this.drive(t, dt);
      this.work(t, dt);
    }
  }

  /** Gives each station its trucks, and takes them away with the station. */
  private sync(): void {
    if (this.known === this.growth.version) return;
    this.known = this.growth.version;
    const stations = this.stations;
    const ids = new Set(stations.map((b) => b.id));
    for (let i = this.trucks.length - 1; i >= 0; i--) if (!ids.has(this.trucks[i].station) && this.trucks[i].state === 'waiting') this.trucks.splice(i, 1);
    for (const b of stations)
      for (let k = this.trucks.filter((t) => t.station === b.id).length + this.lost.filter((l) => l.station === b.id).length; k < STATION_TRUCKS; k++)
        this.trucks.push({ id: this.nextId++, station: b.id, state: 'waiting', fire: -1, path: null, s: 0, v: 0, x: b.x, z: b.z, heading: 0, lights: false, siren: false, standOff: STAND_OFF, slot: 0, stuck: 0, gate: 0, corner: 0, crew: [], damage: 0, parts: 0 });
  }

  // ------------------------------------------------------------ sending trucks out

  /** How much a fire calls for help: bigger and fiercer is worse, and a nearer station is better. */
  private priority(f: Fire, from: Building): number {
    const b = f.building >= 0 ? this.growth.building(f.building) : undefined;
    return (f.radius + 12 * f.heat + (b ? Math.max(b.floors, 1) * 0.6 : 0)) / (40 + Math.hypot(f.x - from.x, f.z - from.z));
  }

  private nearestFree(x: number, z: number): { truck: Truck; station: Building } | null {
    let best: { truck: Truck; station: Building } | null = null;
    let bestD = Infinity;
    for (const t of this.trucks) {
      const st = t.state === 'waiting' ? this.growth.building(t.station) : undefined;
      if (!st) continue;
      const d = Math.hypot(st.x - x, st.z - z);
      if (d < bestD) {
        bestD = d;
        best = { truck: t, station: st };
      }
    }
    return best;
  }

  private responders(fire: number): number {
    return this.trucks.filter((t) => t.fire === fire && (t.state === 'out' || t.state === 'working')).length;
  }

  /** True when something is coming down beside the fire: no truck is sent into that. */
  private dangerous(f: Fire): boolean {
    return this.collapses.active.some((c) => Math.hypot(c.x - f.x, c.z - f.z) < c.reach + c.height * 0.6 + SAFE);
  }

  /** Picks the biggest, closest fire nobody is fighting yet and sends the nearest free truck (one at a time, a few at most). */
  private dispatch(): void {
    if (this.sinceDispatch < DISPATCH_GAP || this.out.length >= MAX_OUT) return;
    const calls = this.hazards.fires
      .filter((f) => f.phase === 'burning' && f.age >= REACTION && this.responders(f.id) < (f.radius >= 10 ? 2 : 1) && (this.giveUp.get(f.id) ?? -1) < this.clock && !this.dangerous(f))
      .map((f) => ({ f, near: this.nearestFree(f.x, f.z) }))
      .filter((c): c is { f: Fire; near: { truck: Truck; station: Building } } => c.near !== null)
      .sort((p, q) => this.priority(q.f, q.near.station) - this.priority(p.f, p.near.station));
    for (const { f, near } of calls) {
      const path = this.npcs.driveRoute({ building: near.station.id }, f.building >= 0 ? { building: f.building } : { x: f.x, z: f.z });
      if (!path || path.len < 1) continue;
      this.leave(near.truck, f, path);
      return;
    }
  }

  private leave(t: Truck, f: Fire, path: Path): void {
    const slot = this.responders(f.id);
    Object.assign(t, { state: 'out', fire: f.id, path, s: 0, v: 0, gate: 0, corner: 0, stuck: 0, lights: true, siren: true, slot, standOff: STAND_OFF + 11 * slot });
    pointAlong(path, 0, t);
    t.crew = Array.from({ length: CREW }, () => ({
      id: this.nextId++, truck: t.id, state: 'riding' as const, x: t.x, z: t.z, heading: t.heading, tx: t.x, tz: t.z, aim: { x: f.x, y: 4, z: f.z }, speed: RUN * (0.9 + 0.2 * this.rng.next()),
    }));
    this.sinceDispatch = 0;
  }

  // ------------------------------------------------------------ driving

  /** Moves a truck along its route: up to speed, slow at corners and through junctions, stopping short of the building or for debris. */
  private drive(t: Truck, dt: number): void {
    const path = t.path;
    if (!path || (t.state !== 'out' && t.state !== 'back')) return;
    const end = t.state === 'out' ? Math.max(0, path.len - t.standOff) : path.len;
    let target = CRUISE;
    if (path.corners) {
      while (t.corner < path.corners.length && path.corners[t.corner].s1 < t.s) t.corner++;
      target = Math.min(target, curveLimit(path, t.s, CRUISE, t.corner));
    }
    // a junction against the light: slow and careful (the rest of the traffic is making way)
    const gates = path.gates ?? [];
    while (t.gate < gates.length && gates[t.gate].clear < t.s) t.gate++;
    const sig = this.npcs.signals;
    const now = Math.max(this.npcs.smooth, this.npcs.time);
    for (let i = t.gate; i < gates.length && gates[i].stop - t.s < 40; i++) {
      const g = gates[i];
      if (g.kind !== 'car') continue;
      const dist = Math.max(0, g.stop - t.s);
      const arrive = now + dist / Math.max(t.v, CAREFUL) / DAY_SECONDS;
      if (sig?.enabled && sig.nextGreen(g.node, g.group, arrive) <= arrive + 1e-9) continue; // green by the time it gets there
      target = Math.min(target, Math.sqrt(CAREFUL * CAREFUL + 2 * BRAKE * 0.6 * dist));
    }
    // debris in the road ahead: stop short of it
    let room = end - t.s;
    if (this.blocks.count > 0 && this.blocks.near(t.x, t.z)) {
      const p = { x: 0, z: 0, heading: 0 };
      for (let k = 4; k <= 30; k += 2) {
        pointAlong(path, t.s + k, p);
        if (this.blocks.at(p.x, p.z, 1.6)) {
          room = Math.min(room, k - 5);
          break;
        }
      }
    }
    const blocked = room < end - t.s - 0.5;
    // to stop where it must: v^2 = 2 a d
    target = Math.min(target, Math.sqrt(2 * BRAKE * 0.7 * Math.max(0, room)));
    t.v += Math.max(-BRAKE * dt, Math.min(ACCEL * dt, target - t.v));
    if (room <= 0.3 && t.v < 0.3) t.v = 0;
    t.s = Math.min(end, t.s + t.v * dt);
    pointAlong(path, t.s, t);
    t.stuck = blocked && t.v < 0.3 ? t.stuck + dt : 0;
    const there = t.s >= end - 0.3 && t.v < 0.5;
    if (t.state === 'out' && (there || (t.stuck > BLOCKED && end - t.s <= NEAR))) this.arrive(t);
    else if (t.state === 'out' && t.stuck > BLOCKED) {
      // the way is shut and the fire is far: give the job up (another truck may find a way) and go home
      this.giveUp.set(t.fire, this.clock + 60);
      this.recall(t);
    } else if (t.state === 'back' && (there || t.stuck > BLOCKED)) {
      Object.assign(t, { state: 'waiting', path: null, lights: false, siren: false, crew: [], fire: -1 });
    }
  }

  /** The truck has stopped as near as it can get: the crew climbs down and runs to a post facing the fire. */
  private arrive(t: Truck): void {
    t.state = 'working';
    t.siren = false;
    const f = this.hazards.fires.find((x) => x.id === t.fire);
    const fx = f?.x ?? t.x;
    const fz = f?.z ?? t.z;
    const d = Math.hypot(t.x - fx, t.z - fz) || 1;
    const ux = (t.x - fx) / d;
    const uz = (t.z - fz) / d;
    const reach = Math.min(d, (f?.radius ?? 4) + POST);
    t.crew.forEach((m, i) => {
      const side = (i - (t.crew.length - 1) / 2) * 2.2 + t.slot * 7;
      Object.assign(m, { state: 'running', x: t.x, z: t.z, tx: fx + ux * reach - uz * side, tz: fz + uz * reach + ux * side });
      m.aim = { x: fx + this.rng.range(-2, 2), y: 3 + this.rng.next() * 6, z: fz + this.rng.range(-2, 2) };
    });
  }

  /** Sends a truck home: its crew boards where they are and it drives back the other way. */
  private recall(t: Truck): void {
    const station = this.growth.building(t.station);
    const path = station ? this.npcs.driveRoute({ x: t.x, z: t.z }, { building: station.id }) : null;
    if (!path) {
      Object.assign(t, { state: 'waiting', path: null, lights: false, siren: false, crew: [], fire: -1 });
      return;
    }
    Object.assign(t, { state: 'back', path, s: 0, v: 0, gate: 0, corner: 0, stuck: 0, fire: -1, siren: false });
    for (const m of t.crew) Object.assign(m, { state: 'riding', x: t.x, z: t.z });
  }

  // ------------------------------------------------------------ the crew

  /** The crew at work: run to their posts, spray until the fire is out, back off from anything coming down, then board. */
  private work(t: Truck, dt: number): void {
    if (t.state !== 'working') return;
    const f = this.hazards.fires.find((x) => x.id === t.fire);
    const burning = !!f && f.phase === 'burning';
    const danger = !!f && this.dangerous(f);
    let spraying = 0;
    for (const m of t.crew) {
      if (!burning) m.state = m.state === 'riding' ? 'riding' : 'boarding';
      else if (danger && m.state !== 'riding') m.state = 'retreating';
      else if (!danger && m.state === 'retreating') m.state = 'running';
      if (m.state === 'riding') continue;
      const home = m.state === 'boarding' || m.state === 'retreating';
      const dx = (home ? t.x : m.tx) - m.x;
      const dz = (home ? t.z : m.tz) - m.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.4) {
        const step = Math.min(d, m.speed * dt);
        m.x += (dx / d) * step;
        m.z += (dz / d) * step;
        m.heading = Math.atan2(dz, dx);
      } else if (m.state === 'running') m.state = 'spraying';
      else if (m.state === 'boarding') m.state = 'riding';
      if (m.state === 'spraying' && f) {
        m.heading = Math.atan2(f.z - m.z, f.x - m.x);
        spraying++;
      }
    }
    if (f && spraying > 0) this.hazards.douse(f.id, DOUSE_RATE * spraying * dt);
    if (!burning && t.crew.every((m) => m.state === 'riding')) this.recall(t);
  }

  /**
   * A blast reaches the trucks that are out (one in its station is safe in the garage): the nearer, the harder it is hit, but a fire
   * engine is so heavy that only a blast right on it throws it (see `vehicleHit`); a near one is dented and scorched and drives on.
   * A truck thrown, or battered past saving, becomes a burning wreck and its crew is lost; another truck is then sent to the fire
   * and the station is given a new one in time. Firefighters on foot near the middle of the blast are killed. Returns how many trucks were destroyed.
   */
  blast(b: Blast, wrecks: Wrecks, ground: (x: number, z: number) => number): number {
    let destroyed = 0;
    for (const t of [...this.trucks]) {
      if (t.state === 'waiting') continue;
      // firefighters on foot near the middle of the blast are killed: their bodies are thrown like anyone's
      const killed = t.crew.filter((m) => m.state !== 'riding' && Math.hypot(m.x - b.x, m.z - b.z, ground(m.x, m.z) + 1.2 - b.y) <= b.radius * 0.35 * b.power);
      if (killed.length) {
        t.crew = t.crew.filter((m) => !killed.includes(m));
        for (const m of killed) {
          const dx = m.x - b.x;
          const dz = m.z - b.z;
          const rea = reactionTo(Math.hypot(dx, dz) / b.radius, b.power, dx, dz, 85, () => this.rng.next());
          this.npcs.leaveBody({
            id: -3_000_000 - m.id, name: 'Firefighter', x: m.x, z: m.z, heading: m.heading, push: rea.push, cause: 'killed by a rocket',
            look: { shirt: '#1e2430', pants: '#222831', hat: '#f2c230', skin: m.id % 5 }, spin: rea.spin, flail: rea.flail, wound: Math.max(0.5, rea.hurt), mass: 85, sever: rea.sever,
          });
        }
      }
      const h = vehicleHit('firetruck', t.x - b.x, t.z - b.z, ground(t.x, t.z) + 1.2 - b.y, b, () => this.rng.next());
      if (h.kind !== 'none' || h.damage > 0) {
        t.damage = Math.min(1, t.damage + h.damage);
        t.parts |= h.parts;
      }
      if (h.kind === 'thrown' || t.damage >= 0.85) {
        const thrown = h.kind === 'thrown';
        wrecks.launch(fixedVehicle('firetruck'), t.x, ground(t.x, t.z), t.z, t.heading, thrown ? h.v : { x: 0, y: 0, z: 0 }, thrown ? h.spin : { x: 0, y: 0, z: 0 }, h.burn || 45, { fuse: thrown ? h.fuse : 0, parts: t.parts });
        this.trucks.splice(this.trucks.indexOf(t), 1);
        this.lost.push({ station: t.station, at: this.clock });
        // (another truck is sent to the fire at once)
        this.sinceDispatch = DISPATCH_GAP;
        destroyed++;
      } else if (h.kind === 'shove') t.v = 0;
      else if (t.state === 'working' && t.crew.length === 0) this.recall(t);
    }
    return destroyed;
  }

  /** Puts every truck back in its station (a new game). */
  clear(): void {
    this.trucks.length = 0;
    this.lost.length = 0;
    this.known = -1;
  }
}
