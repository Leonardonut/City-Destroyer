import { distToSegment } from './geom';
import type { CityGrowth } from './growth';
import { ageOf, type Npc } from './npc';
import type { NpcSim, Stance } from './npcsim';

/** What set the alarm off. */
export type AlarmKind = 'blast' | 'collapse' | 'fire' | 'crash';

/** A disaster that people and cars within `radius` metres hear and react to. */
export interface Alarm {
  id: number;
  kind: AlarmKind;
  x: number;
  y: number;
  z: number;
  /** The panic radius: bigger for a building coming down than for a small explosion. */
  radius: number;
  /** 0..1, how violent. */
  power: number;
  at: number;
  /** The clock (s) after which the alarm no longer frightens anyone new. */
  until: number;
  /** Only worth a stare, not a flight: a dead body on the street. People nearby stop, look, phone for help or watch; nobody runs, and the traffic is not bothered. */
  mild?: boolean;
}

type Mode = 'pending' | 'startle' | 'freeze' | 'run' | 'hide' | 'phone' | 'watch' | 'help' | 'stumble';

/** One person in a fright. */
export interface Panicker {
  id: number;
  mode: Mode;
  /** The thing they are afraid of: where it is, its panic radius, the alarm that gave it. */
  threat: { x: number; z: number; radius: number; alarm: number; mild?: boolean };
  since: number;
  until: number;
  /** When a person behind a wall begins to react (a pending person is still going about their day). */
  react: number;
  speed: number;
  gait: 'run' | 'sprint' | 'scramble';
  /** Where they are heading (cover, a vantage point, someone hurt). */
  target: { x: number; z: number } | null;
  /** What they do next when this part is over. */
  then: Mode | 'calm';
  /** When a runner who is going to trip does so. */
  tripAt: number;
  /** Seconds they have been unable to get anywhere. */
  stuck: number;
  heading: number;
  /** They caught it from another runner rather than from the event. */
  caught: boolean;
}

/** What the service needs to know about the world; set by the game. */
export interface PanicWorld {
  walkable(x: number, z: number): boolean;
  /** Whether something tall stands between a point in the air and a person on the ground (they cannot see it, only hear it). */
  blocked(ax: number, ay: number, az: number, bx: number, bz: number): boolean;
  /** Whether a person should keep out of a spot: fire, a falling building, a crater. */
  danger(x: number, z: number): boolean;
  /** Fires burning now (a new one is an alarm). */
  fires(): readonly { id: number; x: number; z: number; radius: number; phase: string; building: number }[];
  /** People already running from a blast by the older rules (they are left alone until they are done). */
  busy(id: number): boolean;
}

/** The most people in a fright at once, the most alarms kept, and how long a runner runs at the most (s). */
export const MAX_PANIC = 110;
const MAX_ALARMS = 10;
const RUN_LIMIT = 30;
/** A turn to try, in order, when the way straight ahead is not open (rad). */
const TURNS = [0, 0.35, -0.35, 0.7, -0.7, 1.1, -1.1, 1.5, -1.5];
const WALK_PACE = 2.4;

const unit = (id: number, salt: number): number => {
  const v = Math.sin(id * 12.9898 + salt * 78.233) * 43758.5453;
  return v - Math.floor(v);
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const angleDiff = (a: number, b: number): number => {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
};

/**
 * Disasters frighten the people and the drivers near them. An alarm (a building coming down, a rocket, a car exploding, a new fire) has a
 * panic radius, bigger for the big events; everyone out in the open inside it reacts, a person behind a building later and not so surely
 * (they hear it, they do not see it).
 *
 * Each person first startles for a moment (flinches, ducks with their arms over their head, or turns to look), then does their own thing:
 * most run from it, some freeze a moment, some trip and get up again, some run to hide behind a wall, some stop to phone, a few back off and
 * watch. Runners go faster than anyone walks, each in their own style, round fire, falling walls, craters and traffic, never towards the thing
 * they fear. Fright spreads: someone who sees a runner close by may run too. Once clear, most calm down and go on with their day; some gather
 * at a safe distance to watch and film, or go to help whoever is hurt. The roads round a disaster count as shut while it lasts, so that
 * drivers plan their way round (the cars themselves react in `Fleet`).
 */
export class PanicService {
  readonly alarms: Alarm[] = [];
  readonly people = new Map<number, Panicker>();
  /** Set by the game: is a moving car about to run someone down at a spot? Where could they take cover (a car, a wall) from a danger at (tx, tz)? Cars near an alarm are frightened. */
  traffic: ((x: number, z: number) => boolean) | null = null;
  cover: ((x: number, z: number, tx: number, tz: number) => { x: number; z: number } | null) | null = null;
  carAlarm: ((a: Alarm) => void) | null = null;
  private clock = 0;
  private nextId = 1;
  private zoneDirty = false;
  private zone = new Set<number>();
  private readonly seenFires = new Set<number>();
  private spreadAt = 0;
  private cursor = 0;
  /** The graves that have been looked at (so each death is reacted to once). */
  private readonly seenGraves = new WeakSet<object>();

  constructor(
    private readonly npcs: NpcSim,
    private readonly growth: CityGrowth,
    private readonly world: PanicWorld,
  ) {
    for (const g of npcs.graveyard) this.seenGraves.add(g);
  }

  /** How many people are in a fright now. */
  get count(): number {
    return this.people.size;
  }

  has(id: number): boolean {
    return this.people.has(id);
  }

  /** Lets a person go calm where they are (the game does so when a blast or a fall takes them off their feet). */
  drop(id: number): void {
    const p = this.people.get(id);
    if (!p) return;
    this.people.delete(id);
    this.npcs.stance.delete(id);
    const n = this.npcs.npc(id);
    if (n?.controlled && p.mode !== 'pending' && p.mode !== 'stumble') this.npcs.release(id);
  }

  /** A disaster: everyone and every car in reach is frightened by it. Returns the alarm (an earlier one at the same place is made bigger). */
  alarm(a: { kind: AlarmKind; x: number; y: number; z: number; radius: number; power: number; mild?: boolean }): Alarm {
    const last = this.alarms.find((o) => o.kind === a.kind && Math.hypot(o.x - a.x, o.z - a.z) < 14 && this.clock - o.at < 4);
    const lasts = a.kind === 'collapse' ? 45 : a.kind === 'fire' ? 30 : 22 + 20 * a.power;
    let alarm: Alarm;
    if (last) {
      alarm = Object.assign(last, { radius: Math.max(last.radius, a.radius), power: Math.max(last.power, a.power), until: Math.max(last.until, this.clock + lasts) });
    } else {
      alarm = { id: this.nextId++, kind: a.kind, x: a.x, y: a.y, z: a.z, radius: a.radius, power: a.power, at: this.clock, until: this.clock + lasts, ...(a.mild ? { mild: true } : {}) };
      this.alarms.push(alarm);
      if (this.alarms.length > MAX_ALARMS) this.alarms.shift();
    }
    if (!alarm.mild) {
      this.zoneDirty = true;
      this.carAlarm?.(alarm);
    }
    this.frighten(alarm);
    return alarm;
  }

  /** Sets everyone out in the open inside the alarm's radius up to react. */
  private frighten(a: Alarm): void {
    const list = this.npcs
      .outdoorsNear(a.x, a.z, a.radius)
      .filter((v) => !v.npc.controlled && !v.npc.drive && !this.people.has(v.npc.id) && !this.world.busy(v.npc.id))
      .sort((p, q) => Math.hypot(p.x - a.x, p.z - a.z) - Math.hypot(q.x - a.x, q.z - a.z));
    for (const v of list) {
      if (this.people.size >= MAX_PANIC) break;
      const id = v.npc.id;
      const d = Math.hypot(v.x - a.x, v.z - a.z);
      // the further off, the less sure to be bothered; behind a building, less again, and later
      const hidden = this.world.blocked(a.x, a.y, a.z, v.x, v.z);
      const chance = clamp(1.1 - 0.75 * (d / a.radius), 0.35, 1) * (hidden ? 0.55 : 1);
      if (unit(id, a.id) > chance) continue;
      const delay = 0.08 + 0.3 * unit(id, 2) + d / 340 + (hidden ? 1.2 + 2.8 * unit(id, 3) : 0);
      this.people.set(id, this.person(id, a, delay, false));
    }
  }

  private person(id: number, a: { x: number; z: number; radius: number; id: number; mild?: boolean }, delay: number, caught: boolean): Panicker {
    return { id, mode: 'pending', threat: { x: a.x, z: a.z, radius: a.radius, alarm: a.id, ...(a.mild ? { mild: true } : {}) }, since: this.clock, until: this.clock + delay, react: this.clock + delay, speed: 5, gait: 'run', target: null, then: 'run', tripAt: 0, stuck: 0, heading: 0, caught };
  }

  /** Starts a person running at once, with no startle (a driver who has got out of a car). */
  adopt(id: number, from: { x: number; z: number }, radius: number): void {
    const n = this.npcs.npc(id);
    if (!n || n.controlled || this.people.has(id)) return;
    const p = this.person(id, { ...from, radius, id: 0 }, 0, false);
    p.react = this.clock;
    p.then = 'run';
    this.people.set(id, p);
    this.begin(p, n, true);
  }

  // ------------------------------------------------------------ the people

  /** Takes a pending person in hand and starts their startle (or, with `skip`, their run). */
  private begin(p: Panicker, n: Npc, skip = false): void {
    const w = this.npcs.whereabouts(n);
    if (!w.outdoors || !this.npcs.possess(n.id)) {
      this.people.delete(p.id);
      return;
    }
    n.x = w.x;
    n.z = w.z;
    n.heading = w.heading;
    p.heading = w.heading;
    p.since = this.clock;
    const d = Math.hypot(n.x - p.threat.x, n.z - p.threat.z);
    const toward = Math.atan2(p.threat.z - n.z, p.threat.x - n.x);
    if (skip) {
      this.choose(p, n, 'run');
      return;
    }
    const roll = unit(p.id, 5 + p.threat.alarm);
    p.mode = 'startle';
    p.until = this.clock + (0.45 + 0.6 * unit(p.id, 6)) * (0.6 + 0.4 * clamp(d / p.threat.radius, 0, 1));
    // a flinch, a duck with the arms over the head, or turning to look at it
    const stance: Stance = p.threat.mild ? 'look' : roll < 0.55 ? 'flinch' : roll < 0.8 ? 'cover' : 'look';
    this.npcs.stance.set(p.id, stance);
    if (stance !== 'cover') n.heading = p.heading = toward;
    n.moving = false;
  }

  /** What a person does after the startle: most run, some freeze, trip, hide, phone, or watch. */
  private decide(p: Panicker, n: Npc): void {
    const d = Math.hypot(n.x - p.threat.x, n.z - p.threat.z);
    const near = d < 0.35 * p.threat.radius;
    const age = ageOf(n, this.npcs.time);
    const old = age >= 65;
    const kid = age < 13;
    // (a body in the street: they stop and stare, ring for help, or keep their distance and watch)
    const weights: [Mode | 'trip', number][] = p.threat.mild
      ? [['run', 0.04], ['freeze', 0.3], ['phone', 0.3], ['watch', 0.36]]
      : [
          ['run', near ? 0.8 : 0.55],
          ['freeze', (near ? 0.06 : 0.12) * (old ? 2 : 1)],
          ['trip', 0.09 * (old ? 1.6 : 1)],
          ['hide', (near ? 0.14 : 0.11) * (kid ? 1.4 : 1)],
          ['phone', near ? 0.03 : 0.07],
          ['watch', near ? 0.02 : 0.06],
        ];
    const total = weights.reduce((t, w) => t + w[1], 0);
    let roll = unit(p.id, 20 + p.threat.alarm) * total;
    let pick: Mode | 'trip' = 'run';
    for (const [m, w] of weights) {
      if ((roll -= w) <= 0) {
        pick = m;
        break;
      }
    }
    this.choose(p, n, pick);
  }

  /** Puts a person into a mode, with what they need for it. */
  private choose(p: Panicker, n: Npc, pick: Mode | 'trip'): void {
    const age = ageOf(n, this.npcs.time);
    const pace = age < 13 ? 0.85 : age >= 65 ? 0.62 : age >= 50 ? 0.85 : 1;
    const u = unit(p.id, 30);
    p.speed = (4.6 + 2.2 * u) * pace;
    const g = unit(p.id, 31);
    const near = Math.hypot(n.x - p.threat.x, n.z - p.threat.z) < 0.3 * p.threat.radius;
    p.gait = near && g > 0.55 ? 'scramble' : g < 0.45 ? 'sprint' : 'run';
    p.stuck = 0;
    p.target = null;
    p.tripAt = 0;
    p.since = this.clock;
    const facing = Math.atan2(p.threat.z - n.z, p.threat.x - n.x);
    if (pick === 'run' || pick === 'trip') {
      p.mode = 'run';
      p.until = this.clock + RUN_LIMIT;
      if (pick === 'trip') p.tripAt = this.clock + 0.9 + 1.4 * unit(p.id, 32);
      this.npcs.stance.set(p.id, p.gait);
    } else if (pick === 'freeze') {
      p.mode = 'freeze';
      p.until = this.clock + 1.5 + 2.5 * unit(p.id, 33);
      p.then = p.threat.mild ? 'calm' : unit(p.id, 34) < 0.7 ? 'run' : 'watch';
      this.npcs.stance.set(p.id, unit(p.id, 35) < 0.5 ? 'flinch' : 'look');
      n.heading = p.heading = facing;
    } else if (pick === 'hide') {
      const spot = this.coverFor(n, p);
      if (!spot) return this.choose(p, n, 'run');
      p.mode = 'hide';
      p.target = spot;
      p.until = this.clock + 12;
      this.npcs.stance.set(p.id, p.gait);
    } else if (pick === 'phone') {
      p.mode = 'phone';
      p.until = this.clock + 5 + 7 * unit(p.id, 36);
      p.then = !p.threat.mild && Math.hypot(n.x - p.threat.x, n.z - p.threat.z) < 0.6 * p.threat.radius ? 'run' : 'calm';
      this.npcs.stance.set(p.id, 'phone');
      n.heading = p.heading = facing;
    } else if (pick === 'watch') {
      p.mode = 'watch';
      p.until = this.clock + 30;
      this.npcs.stance.delete(p.id);
      p.then = 'calm';
    } else if (pick === 'help') {
      p.mode = 'help';
      p.until = this.clock + 40;
      this.npcs.stance.delete(p.id);
    } else {
      p.mode = pick;
    }
    n.moving = false;
  }

  /** A place to hide: behind a parked car, or the far side of a building from the danger. */
  private coverFor(n: Npc, p: Panicker): { x: number; z: number } | null {
    const t = p.threat;
    const car = this.cover?.(n.x, n.z, t.x, t.z);
    if (car && this.world.walkable(car.x, car.z)) return car;
    let best: { x: number; z: number } | null = null;
    let bestD = 30;
    for (const b of this.growth.buildings) {
      if (b.state !== 'complete') continue;
      const d = Math.hypot(b.x - n.x, b.z - n.z);
      if (d > bestD || Math.hypot(b.x - t.x, b.z - t.z) < Math.hypot(n.x - t.x, n.z - t.z) - 2) continue;
      const out = Math.hypot(b.x - t.x, b.z - t.z) || 1;
      const reach = Math.hypot(b.w, b.d) / 2 + 1.8;
      const spot = { x: b.x + ((b.x - t.x) / out) * reach, z: b.z + ((b.z - t.z) / out) * reach };
      if (!this.world.walkable(spot.x, spot.z)) continue;
      best = spot;
      bestD = d;
    }
    return best;
  }

  /** A body near a spot that someone could go to help (the nearest within `r`). */
  private hurtNear(x: number, z: number, r: number): { x: number; z: number } | null {
    let best: { x: number; z: number } | null = null;
    let bestD = r;
    for (const g of this.npcs.graveyard) {
      if (this.npcs.time - g.at > 0.3) break;
      const d = Math.hypot(g.x - x, g.z - z);
      if (d < bestD) {
        bestD = d;
        best = { x: g.x, z: g.z };
      }
    }
    return best;
  }

  /** The end of a run, or a hiding, or a freeze: most calm down; some stay to watch, phone, or help. */
  private settle(p: Panicker, n: Npc): void {
    const roll = unit(p.id, 40 + p.threat.alarm);
    const hurt = this.hurtNear(n.x, n.z, 70);
    if (roll < 0.5) return this.calm(p);
    if (roll < 0.78) return this.watching(p, n);
    if (roll < 0.9 && hurt) {
      p.target = hurt;
      return this.choose(p, n, 'help');
    }
    if (roll < 0.97) {
      p.mode = 'phone';
      p.until = this.clock + 6 + 8 * unit(p.id, 41);
      p.then = 'calm';
      this.npcs.stance.set(p.id, 'phone');
      n.moving = false;
      n.heading = p.heading = Math.atan2(p.threat.z - n.z, p.threat.x - n.x);
      return;
    }
    this.watching(p, n);
  }

  /** Gathers to watch from a safe distance: standing, filming on a phone or just looking, facing the thing. */
  private watching(p: Panicker, n: Npc): void {
    p.mode = 'watch';
    p.target = null;
    p.since = this.clock;
    p.until = this.clock + 30;
    this.npcs.stance.delete(p.id);
    n.moving = false;
  }

  private calm(p: Panicker): void {
    this.drop(p.id);
  }

  /** Moves a person one step towards an angle at `speed`, round whatever is in the way; false if they could not move at all. */
  private go(p: Panicker, n: Npc, angle: number, speed: number, dt: number, careful = true): boolean {
    const step = speed * dt;
    const ok = (a: number, safe: boolean): boolean => {
      const nx = n.x + Math.cos(a) * step;
      const nz = n.z + Math.sin(a) * step;
      if (!this.world.walkable(nx, nz)) return false;
      if (safe && (this.world.danger(n.x + Math.cos(a) * 4, n.z + Math.sin(a) * 4) || this.traffic?.(n.x + Math.cos(a) * 3, n.z + Math.sin(a) * 3))) return false;
      return true;
    };
    for (const safe of careful ? [true, false] : [false])
      for (const turn of TURNS) {
        const a = angle + turn;
        if (!ok(a, safe)) continue;
        // (they turn at a limited rate, so the run is a curve and not a flicker)
        p.heading += clamp(angleDiff(a, p.heading), -9 * dt, 9 * dt);
        this.npcs.steer(p.id, n.x + Math.cos(a) * step, n.z + Math.sin(a) * step, p.heading, true);
        return true;
      }
    this.npcs.steer(p.id, n.x, n.z, p.heading, false);
    return false;
  }

  step(dt: number): void {
    if (dt <= 0) return;
    dt = Math.min(dt, 0.1);
    this.clock += dt;
    this.watchFires();
    this.watchBodies();
    this.expire();
    for (const [id, p] of [...this.people]) {
      const n = this.npcs.npc(id);
      if (!n) {
        this.people.delete(id);
        this.npcs.stance.delete(id);
        continue;
      }
      this.tend(p, n, dt);
    }
    if (this.clock >= this.spreadAt) {
      this.spreadAt = this.clock + 0.4;
      this.spread();
    }
  }

  /** New fires are alarms too (a small one is only worth a look; a building on fire has people running). */
  private watchFires(): void {
    for (const f of this.world.fires()) {
      if (f.phase !== 'burning' || this.seenFires.has(f.id) || (f.building < 0 && f.radius < 4)) continue;
      this.seenFires.add(f.id);
      this.alarm({ kind: 'fire', x: f.x, y: 0, z: f.z, radius: 26 + 2 * f.radius, power: clamp(0.2 + f.radius / 25, 0.2, 0.8) });
    }
    if (this.seenFires.size > 400) this.seenFires.clear();
  }

  /** Someone has been killed in the street, away from any disaster that is going on: the people near stop and stare, phone for help or watch. */
  private watchBodies(): void {
    let fresh = 0;
    for (const g of this.npcs.graveyard) {
      if (this.seenGraves.has(g)) break;
      this.seenGraves.add(g);
      if (fresh++ >= 3 || g.cause.includes('vaporised')) continue;
      if (this.alarms.some((a) => this.clock <= a.until && Math.hypot(a.x - g.x, a.z - g.z) < a.radius)) continue; // (part of a bigger event)
      this.alarm({ kind: 'crash', x: g.x, y: 0, z: g.z, radius: 24, power: 0.1, mild: true });
    }
  }

  /** Alarms that have run their course are dropped, and the roads round the live ones shut to the traffic that plans a route. */
  private expire(): void {
    for (let i = this.alarms.length - 1; i >= 0; i--) if (this.clock > this.alarms[i].until + 8) this.alarms.splice(i, 1), (this.zoneDirty = true);
    if (!this.zoneDirty) return;
    this.zoneDirty = false;
    const edges = new Set<number>();
    const { nodes, edges: roads } = this.growth.city.roads;
    for (const a of this.alarms) {
      if (this.clock > a.until) continue;
      const r = a.radius * 0.5;
      roads.forEach((e, i) => {
        const A = nodes[e.a];
        const B = nodes[e.b];
        if (distToSegment(a.x, a.z, A.x, A.z, B.x, B.z) < r) edges.add(i);
      });
    }
    if (edges.size !== this.zone.size || [...edges].some((e) => !this.zone.has(e))) {
      this.zone = edges;
      this.npcs.setAlarmZone(edges);
    }
  }

  /** Fright spreads: a few runners at a time frighten the people round them who have not been bothered yet. */
  private spread(): void {
    // (it spreads while the disaster is going on, not for ever)
    const runners = [...this.people.values()].filter((p) => p.mode === 'run' && this.clock < this.untilOf(p) + 6);
    if (runners.length === 0 || this.people.size >= MAX_PANIC) return;
    // (the people out in the open near each alarm are looked up once, and the runners' neighbours picked from them)
    const crowds = new Map<number, ReturnType<NpcSim['outdoorsNear']>>();
    for (let k = 0; k < Math.min(6, runners.length); k++) {
      const p = runners[(this.cursor++) % runners.length];
      const n = this.npcs.npc(p.id);
      if (!n) continue;
      let crowd = crowds.get(p.threat.alarm);
      if (!crowd) {
        crowd = this.npcs.outdoorsNear(p.threat.x, p.threat.z, p.threat.radius + 14);
        crowds.set(p.threat.alarm, crowd);
      }
      for (const v of crowd) {
        if ((v.x - n.x) ** 2 + (v.z - n.z) ** 2 > 14 * 14) continue;
        const o = v.npc;
        if (o.controlled || o.drive || this.people.has(o.id) || this.world.busy(o.id) || this.people.size >= MAX_PANIC) continue;
        if (unit(o.id, 50 + Math.floor(this.clock * 2.5)) > 0.35) continue;
        this.people.set(o.id, this.person(o.id, { x: p.threat.x, z: p.threat.z, radius: p.threat.radius, id: p.threat.alarm }, 0.3 + 0.6 * unit(o.id, 51), true));
      }
    }
  }

  /** Runs one person's fright a step. */
  private tend(p: Panicker, n: Npc, dt: number): void {
    if (p.mode === 'pending') {
      if (this.clock < p.react) return;
      if (n.controlled || n.drive) return this.void(p);
      return this.begin(p, n);
    }
    if (p.mode === 'stumble') {
      // down on the ground: the body director has them as a ragdoll; once they are back on their feet they run on
      if (n.controlled) {
        if (this.clock - p.since > 15) this.people.delete(p.id);
        return;
      }
      if (this.clock - p.since < 0.8) return;
      if (!this.npcs.possess(p.id)) return this.void(p);
      const w = this.npcs.whereabouts(n);
      n.x = w.x;
      n.z = w.z;
      p.mode = 'run';
      p.since = this.clock;
      p.until = this.clock + 14;
      this.npcs.stance.set(p.id, p.gait);
      return;
    }
    if (!n.controlled) return this.void(p); // (someone else has them: a blast took them off their feet)
    const t = p.threat;
    const dist = Math.hypot(n.x - t.x, n.z - t.z);
    const away = Math.atan2(n.z - t.z, n.x - t.x);
    const toward = Math.atan2(t.z - n.z, t.x - n.x);
    switch (p.mode) {
      case 'startle':
        n.moving = false;
        if (this.clock >= p.until) this.decide(p, n);
        return;
      case 'freeze':
      case 'phone':
        n.moving = false;
        if (this.clock >= p.until) {
          if (p.then === 'run') this.choose(p, n, 'run');
          else if (p.then === 'watch') this.watching(p, n);
          else this.calm(p);
        }
        return;
      case 'run': {
        // a runner who is going to trip goes down once, then gets up and runs on
        if (p.tripAt && this.clock >= p.tripAt) {
          p.tripAt = 0;
          this.npcs.release(p.id);
          const push = { x: Math.cos(p.heading) * 2.2, y: 1.2, z: Math.sin(p.heading) * 2.2 };
          if (this.npcs.knockDown(p.id, push, true, { wound: 0.03, flail: 0.5 })) {
            p.mode = 'stumble';
            p.since = this.clock;
            this.npcs.stance.delete(p.id);
            return;
          }
          if (!this.npcs.possess(p.id)) return this.void(p);
        }
        // clear of it, worn out, or long after the alarm has died down: they stop
        const safe = Math.max(0.8 * t.radius, 45);
        const quiet = this.clock - p.since > 4 && this.clock > this.untilOf(p) + 3;
        if (dist >= safe || this.clock >= p.until || quiet) return this.settle(p, n);
        // away from it, never towards it
        const moved = this.go(p, n, away, p.speed, dt);
        p.stuck = moved ? 0 : p.stuck + dt;
        if (p.stuck > 1.4) {
          // nowhere to go: down on the ground with their arms over their head
          p.mode = 'freeze';
          p.until = this.clock + 4;
          p.then = 'calm';
          this.npcs.stance.set(p.id, 'cover');
        }
        return;
      }
      case 'hide': {
        const to = p.target!;
        const d = Math.hypot(to.x - n.x, to.z - n.z);
        if (d < 1.1 || this.clock >= p.until) {
          // behind it: crouched with the arms over the head until it is quiet
          p.mode = 'freeze';
          p.until = this.clock + 7 + 9 * unit(p.id, 37);
          p.then = 'calm';
          this.npcs.stance.set(p.id, 'cover');
          n.moving = false;
          return;
        }
        if (!this.go(p, n, Math.atan2(to.z - n.z, to.x - n.x), p.speed, dt)) p.stuck += dt;
        if (p.stuck > 1.4) this.choose(p, n, 'run');
        return;
      }
      case 'watch': {
        // back off to a vantage point, then stand and look (and film)
        const want = t.mild ? 7 : clamp(0.55 * t.radius, 34, 75);
        if (dist < want && this.clock < p.since + 12) {
          this.go(p, n, away, WALK_PACE + 0.6 * unit(p.id, 42), dt);
          return;
        }
        if (!this.npcs.stance.has(p.id)) {
          this.npcs.stance.set(p.id, unit(p.id, 43) < 0.6 ? 'photo' : 'look');
          p.until = this.clock + 10 + 18 * unit(p.id, 44);
          n.heading = p.heading = toward;
        }
        n.moving = false;
        this.npcs.steer(p.id, n.x, n.z, toward, false);
        if (this.clock >= p.until) this.calm(p);
        return;
      }
      case 'help': {
        const to = p.target;
        if (!to) return this.calm(p);
        const d = Math.hypot(to.x - n.x, to.z - n.z);
        if (d > 1.8 && this.clock < p.until) {
          if (!this.go(p, n, Math.atan2(to.z - n.z, to.x - n.x), 2.8, dt)) p.stuck += dt;
          if (p.stuck > 2) this.calm(p);
          return;
        }
        // by the injured, calling for help
        if (this.npcs.stance.get(p.id) !== 'phone') {
          this.npcs.stance.set(p.id, 'phone');
          p.until = this.clock + 14 + 10 * unit(p.id, 45);
          n.heading = p.heading = Math.atan2(to.z - n.z, to.x - n.x);
        }
        n.moving = false;
        if (this.clock >= p.until) this.calm(p);
        return;
      }
    }
  }

  /** When the alarm that frightened this person stops frightening anyone new. */
  private untilOf(p: Panicker): number {
    return this.alarms.find((a) => a.id === p.threat.alarm)?.until ?? 0;
  }

  /** A person who is no longer ours to handle. */
  private void(p: Panicker): void {
    this.people.delete(p.id);
    this.npcs.stance.delete(p.id);
  }
}
