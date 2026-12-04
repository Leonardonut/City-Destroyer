import type { Collapses, Litter } from './collapse';
import type { Hazards } from './hazards';
import type { NpcSim } from './npcsim';
import { makeRng, type Rng } from './rng';

/** Citizens in a crew, and crews at work at once: the most people the wreckage takes off their day. */
export const CREW_SIZE = 4;
export const MAX_CREWS = 4;
/** Wreckage that has lain this long (s) is worth sending people for, and people are called from this far (m). */
const WAIT = 10;
const CALL_RADIUS = 260;
/** A crew works the wreckage within this far of the spot it was called to. */
const SITE = 36;
/** How fast a person walks to and about the wreckage (m/s). */
const WALK = 1.9;
/** A person who has not come within this long (s) is let go (the road may be shut, or their way long). */
const ARRIVE_BY = 200;
/** Crews keep this far from a building coming down (plus its height) and from a fire. */
const SAFE = 22;
/** Seconds between calling one crew and the next, and between looking again when nobody could be found. */
const GAP = 4;
const RETRY = 25;

export type WorkerState = 'coming' | 'going' | 'working' | 'leaving';

/** A citizen who has been called out to clear wreckage. */
export interface Worker {
  /** The citizen. */
  id: number;
  state: WorkerState;
  /** The spot they came from (on the road), where they go back to when it is done. */
  hx: number;
  hz: number;
  /** The piece of wreckage they are clearing, or null, and the spot they stand at to work on it. */
  job: Litter | null;
  gx: number;
  gz: number;
  /** Their nearest approach so far to where they are walking to, and seconds since they last got closer (stuck if it goes on). */
  best: number;
  stuck: number;
  /** Game seconds since they were called, and until the next puff of dust off their pile. */
  called: number;
  puff: number;
}

export interface Crew {
  id: number;
  /** Where wreckage lay when they were called (the middle of the pieces they came for). */
  x: number;
  z: number;
  workers: Worker[];
}

/**
 * The people who clear the wreckage that falls leave behind. Wreckage that has lain a few seconds (and is not in the way of a
 * building coming down or a fire) is answered by a crew of citizens, called away from whatever they were doing: the nearest healthy
 * adults, people in the trades first, set off along the streets for the junction nearest it. When they get there they are taken
 * in hand and walk to the pieces one by one, each working at one until it has been cut up and carted off (it shrinks as they go,
 * and stops blocking the road once it is half gone), then on to the next. When there is no more to do, or it is no longer safe,
 * they walk back to where they came from and carry on with their day. They are drawn like anyone else, in hard hats and
 * vests, carrying. The crews run in game seconds, so the work goes at the speed of the clock.
 */
export class CleanupCrews {
  readonly crews: Crew[] = [];
  private nextId = 0;
  private clock = 0;
  private next = 0;
  private readonly claims = new Map<Litter, number>();
  /** Wreckage nobody could get to (on a roof, walled in): left to be cleared by the timer. */
  private readonly bad = new Set<Litter>();
  private pruned = 0;
  private readonly rng: Rng;

  constructor(
    private readonly npcs: NpcSim,
    private readonly hazards: Hazards,
    private readonly collapses: Collapses,
    private readonly walkable: (x: number, z: number) => boolean,
    seed: string | number,
  ) {
    this.rng = makeRng(seed, 'cleanup');
  }

  /** Citizens who are working on the wreckage, or on their way to it. */
  get workers(): Worker[] {
    return this.crews.flatMap((c) => c.workers);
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
    for (const crew of [...this.crews]) {
      this.run(crew, dt);
      if (crew.workers.length === 0) this.crews.splice(this.crews.indexOf(crew), 1);
    }
    this.dispatch();
  }

  /** True when something is coming down or burning near a point: nobody is sent into that. */
  private dangerous(x: number, z: number): boolean {
    return (
      this.collapses.active.some((c) => Math.hypot(c.x - x, c.z - z) < c.reach + c.height * 0.6 + SAFE) ||
      this.hazards.fires.some((f) => f.phase === 'burning' && Math.hypot(f.x - x, f.z - z) < f.radius + SAFE) ||
      this.hazards.meteors.length > 0
    );
  }

  // ------------------------------------------------------------ calling a crew out

  /** Picks the biggest wreckage nobody is clearing and calls a crew out to it (one at a time, a few at most). */
  private dispatch(): void {
    if (this.crews.length >= MAX_CREWS || this.clock < this.next) return;
    this.next = this.clock + GAP;
    this.prune();
    const all = this.collapses.litterNear(0, 0, 1e9, (l) => this.claims.has(l) || this.bad.has(l));
    let seed: Litter | null = null;
    let best = 0;
    for (const l of all) {
      const at = this.collapses.litterSpot(l);
      if (this.crews.some((c) => Math.hypot(c.x - at.x, c.z - at.z) < SITE) || !this.aged(l) || at.reach < best || this.dangerous(at.x, at.z) || !this.stands(l)) continue;
      best = at.reach;
      seed = l;
    }
    if (!seed) return;
    const at = this.collapses.litterSpot(seed);
    const site = this.collapses.litterNear(at.x, at.z, SITE, (l) => this.claims.has(l) || this.bad.has(l)).filter((l) => this.stands(l));
    let x = 0;
    let z = 0;
    for (const l of site) {
      const p = this.collapses.litterSpot(l);
      x += p.x;
      z += p.z;
    }
    x /= site.length;
    z /= site.length;
    const want = Math.min(CREW_SIZE, 1 + Math.ceil(site.length / 2));
    const ids = this.npcs.callOut(x, z, want, CALL_RADIUS);
    if (ids.length === 0) {
      this.next = this.clock + RETRY;
      return;
    }
    this.crews.push({ id: this.nextId++, x, z, workers: ids.map((id) => ({ id, state: 'coming' as const, hx: 0, hz: 0, job: null, gx: 0, gz: 0, best: Infinity, stuck: 0, called: this.clock, puff: this.rng.range(0, 2) })) });
  }

  /** A piece worth sending people for: it has lain a few seconds (a heap has always been lying there). */
  private aged(l: Litter): boolean {
    return 'body' in l ? l.rested > WAIT : l.age > 0;
  }

  // ------------------------------------------------------------ the crew at work

  private run(crew: Crew, dt: number): void {
    const danger = this.dangerous(crew.x, crew.z);
    for (const w of [...crew.workers]) {
      const n = this.npcs.npc(w.id);
      if (!n) {
        this.drop(crew, w); // (killed)
        continue;
      }
      if (w.state === 'coming') {
        if (n.controlled || n.order?.kind !== 'cleanup' || this.clock - w.called > ARRIVE_BY || danger) this.drop(crew, w);
        else if (n.phase === 'outside' && n.activity === 'cleanup') this.take(n, w);
        continue;
      }
      if (!n.controlled || !n.labour) {
        this.drop(crew, w); // (somebody else has taken them: knocked down, or possessed)
        continue;
      }
      if (danger && w.state !== 'leaving') this.leave(w);
      if (w.state === 'leaving') {
        const left = this.walk(n, w.hx, w.hz, dt);
        if (left < 0.6 || this.stalled(w, left, dt, 12)) this.drop(crew, w); // (or cannot get back: they carry on from where they stand)
        continue;
      }
      this.work(crew, n, w, dt);
    }
  }

  /** The citizen has reached the junction: they are taken in hand, to walk to the wreckage. */
  private take(n: { id: number; x: number; z: number; heading: number; labour?: boolean }, w: Worker): void {
    const at = this.npcs.whereabouts(this.npcs.npc(n.id)!);
    if (!this.npcs.possess(n.id)) return;
    n.x = at.x;
    n.z = at.z;
    n.heading = at.heading;
    n.labour = true;
    w.hx = at.x;
    w.hz = at.z;
    w.state = 'going';
  }

  /** Works one piece at a time: walks to a spot beside it and clears it, then picks the next. */
  private work(crew: Crew, n: { id: number; x: number; z: number; heading: number; moving: boolean }, w: Worker, dt: number): void {
    if (!w.job || !this.collapses.litterLeft(w.job)) {
      if (w.job) this.claims.delete(w.job);
      w.job = this.pick(crew, n, w);
      if (!w.job) {
        this.leave(w);
        return;
      }
    }
    const left = this.walk(n, w.gx, w.gz, dt);
    if (left > 0.7) {
      w.state = 'going';
      if (this.stalled(w, left, dt, 8)) {
        // they cannot get to it: leave it (it will be swept up in time) and try another
        this.bad.add(w.job);
        this.claims.delete(w.job);
        w.job = null;
      }
      return;
    }
    const spot = this.collapses.litterSpot(w.job);
    w.state = 'working';
    n.moving = false;
    n.heading = Math.atan2(spot.z - n.z, spot.x - n.x);
    w.puff -= dt;
    if (w.puff <= 0) {
      w.puff = this.rng.range(1.2, 3);
      this.collapses.dustAt(spot.x + this.rng.range(-1, 1), spot.z + this.rng.range(-1, 1), 1 + 0.2 * Math.min(8, spot.reach));
    }
    if (this.collapses.clearing(w.job, dt)) {
      this.claims.delete(w.job);
      w.job = null;
    }
  }

  /** Whether a walker has made no headway (got no nearer, by half a metre) for `limit` seconds. */
  private stalled(w: Worker, left: number, dt: number, limit: number): boolean {
    if (left < w.best - 0.5) {
      w.best = left;
      w.stuck = 0;
    } else w.stuck += dt;
    return w.stuck > limit;
  }

  /** Spots beside a piece of wreckage where a person can stand to work on it (none if it cannot be got at). */
  private stands(l: Litter): { x: number; z: number }[] | null {
    const at = this.collapses.litterSpot(l);
    const spots = [
      { x: at.x + at.reach, z: at.z },
      { x: at.x - at.reach, z: at.z },
      { x: at.x, z: at.z + at.reach },
      { x: at.x, z: at.z - at.reach },
    ].filter((p) => this.walkable(p.x, p.z));
    return spots.length > 0 ? spots : null;
  }

  /** Forgets the pieces that have been cleared some other way. */
  private prune(): void {
    if (this.clock - this.pruned < 30) return;
    this.pruned = this.clock;
    for (const l of [...this.bad]) if (!this.collapses.litterLeft(l)) this.bad.delete(l);
  }

  /** The nearest piece within the crew's site that nobody else is clearing and that a person can get to (and the spot to stand at). */
  private pick(crew: Crew, n: { x: number; z: number }, w: Worker): Litter | null {
    for (const l of this.collapses.litterNear(n.x, n.z, SITE + 24, (k) => this.claims.has(k) || this.bad.has(k))) {
      const at = this.collapses.litterSpot(l);
      if (Math.hypot(at.x - crew.x, at.z - crew.z) > SITE + 10) continue;
      const spots = this.stands(l);
      if (!spots) {
        this.bad.add(l);
        continue;
      }
      const near = spots.reduce((p, q) => (Math.hypot(q.x - n.x, q.z - n.z) < Math.hypot(p.x - n.x, p.z - n.z) ? q : p));
      this.claims.set(l, w.id);
      Object.assign(w, { gx: near.x, gz: near.z, best: Infinity, stuck: 0 });
      return l;
    }
    return null;
  }

  /** Moves a person up to `WALK * dt` towards a point, round whatever they cannot walk through; returns how far from it they are now. */
  private walk(n: { x: number; z: number; heading: number; moving: boolean }, tx: number, tz: number, dt: number): number {
    const dist = Math.hypot(tx - n.x, tz - n.z);
    if (dist < 0.3) {
      n.moving = false;
      return dist;
    }
    const to = Math.atan2(tz - n.z, tx - n.x);
    const step = Math.min(dist, WALK * dt);
    for (const turn of [0, 0.5, -0.5, 1, -1, 1.6, -1.6]) {
      const a = to + turn;
      const nx = n.x + Math.cos(a) * step;
      const nz = n.z + Math.sin(a) * step;
      if (!this.walkable(nx, nz)) continue;
      n.x = nx;
      n.z = nz;
      n.heading = a;
      n.moving = true;
      return Math.hypot(tx - nx, tz - nz);
    }
    n.moving = false;
    return dist;
  }

  /** Done, or it is not safe: back to where they came from. */
  private leave(w: Worker): void {
    if (w.job) this.claims.delete(w.job);
    w.job = null;
    w.state = 'leaving';
    w.best = Infinity;
    w.stuck = 0;
  }

  /** Lets a person go back to their day (or forgets them if they are gone). */
  private drop(crew: Crew, w: Worker): void {
    crew.workers.splice(crew.workers.indexOf(w), 1);
    if (w.job) this.claims.delete(w.job);
    const n = this.npcs.npc(w.id);
    if (!n) return;
    if (n.controlled && n.labour) {
      n.labour = false;
      this.npcs.release(w.id);
    } else if (n.order?.kind === 'cleanup') this.npcs.clearOrder([w.id]);
  }

  /** Sends everyone back to their day and forgets the crews (a new game). */
  clear(): void {
    for (const c of [...this.crews]) for (const w of [...c.workers]) this.drop(c, w);
    this.crews.length = 0;
    this.claims.clear();
  }
}
