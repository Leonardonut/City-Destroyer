import * as THREE from 'three';
import type { City } from '../sim/city';
import { makeRng } from '../sim/rng';
import { roadWidth } from '../sim/roads';
import type { Ground } from '../sim/ground';
import { pointAlong, Router, type Path } from '../sim/routing';
import { Signals } from '../sim/signals';
import type { Fleet, Pose } from '../sim/vehicle';
import { trafficVehicle, VEHICLES, type VehicleKind, type VehicleLook } from '../sim/vehicles';
import type { Theme } from '../themes/schema';
import { carMatrix } from './carPose';
import type { VehicleSet } from './vehicleSet';
import type { ViewGuard } from './viewGuard';

/** A quarter fewer than before, so the roads feel less crowded. */
const ROUTES = 12;
const CARS_PER_ROUTE = 6;
/** Through traffic is only drawn this close to the camera (a car is still easy to see far out, so this is generous). */
const DRAW_RADIUS = 650;
/** Steps of the outward leg of a route; the way back is the cheapest road home, so a route is a loop. */
const OUT_STEPS = 12;
/** Cruising speed, metres per (game) second. */
const SPEED = [10, 17] as const;

interface Car {
  /** The fleet's key for this car. */
  key: number;
  /** Whether it is on the road. A car on a new route waits (out of sight) until there is a spot on it where nobody can see it appear. */
  ready: boolean;
  /** Where on the route it first appears. */
  from: number;
  speed: number;
  look: VehicleLook;
  /** Where it stops along the route, and for how long (bus stops, fares, deliveries, a patrol car's checks). */
  stops: { s: number; dwell: number }[];
}

/** Places on the map the traffic has business with. */
export interface TrafficHints {
  busStops: readonly { x: number; z: number }[];
  shops: readonly { x: number; z: number }[];
}

/**
 * The cheapest way over the roads from node `a` to node `b`, as the edges in order (null if there is none). Roads in `used` cost six
 * times as much, so the way back from the far end of a loop keeps off the way out where it can.
 */
function cheapest(nodes: { x: number; z: number }[], edges: { a: number; b: number }[], adj: number[][], a: number, b: number, used: ReadonlySet<number>): number[] | null {
  const dist = new Map<number, number>([[a, 0]]);
  const via = new Map<number, number>();
  const open = [a];
  const done = new Set<number>();
  while (open.length > 0) {
    let k = 0;
    for (let i = 1; i < open.length; i++) if (dist.get(open[i])! < dist.get(open[k])!) k = i;
    const n = open.splice(k, 1)[0];
    if (done.has(n)) continue;
    done.add(n);
    if (n === b) break;
    for (const e of adj[n]) {
      const m = edges[e].a === n ? edges[e].b : edges[e].a;
      if (done.has(m)) continue;
      const cost = dist.get(n)! + Math.hypot(nodes[m].x - nodes[n].x, nodes[m].z - nodes[n].z) * (used.has(e) ? 6 : 1);
      if (cost < (dist.get(m) ?? Infinity)) {
        dist.set(m, cost);
        via.set(m, e);
        open.push(m);
      }
    }
  }
  if (a !== b && !via.has(b)) return null;
  const out: number[] = [];
  for (let n = b; n !== a; ) {
    const e = via.get(n)!;
    out.push(e);
    n = edges[e].a === n ? edges[e].b : edges[e].a;
  }
  return out.reverse();
}

/** Distances along a path at which it passes within `reach` metres of each of the points (at most one per point), in order, no two closer than `apart`. */
function passes(path: Path, points: readonly { x: number; z: number }[], reach: number, apart: number): number[] {
  const found: number[] = [];
  const { pts } = path;
  for (const p of points) {
    let best = reach;
    let at = -1;
    let along = 0;
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const dx = pts[i + 2] - pts[i];
      const dz = pts[i + 3] - pts[i + 1];
      const len = Math.hypot(dx, dz);
      if (len > 0.01) {
        const t = Math.min(1, Math.max(0, ((p.x - pts[i]) * dx + (p.z - pts[i + 1]) * dz) / (len * len)));
        const d = Math.hypot(p.x - (pts[i] + dx * t), p.z - (pts[i + 1] + dz * t));
        if (d < best) {
          best = d;
          at = along + t * len;
        }
      }
      along += len;
    }
    if (at >= 0) found.push(at);
  }
  found.sort((a, b) => a - b);
  return found.filter((s, i) => i === 0 || s - found[i - 1] >= apart);
}

/**
 * Traffic that is just passing through: a few dozen vehicles (carts) looping along long random routes in the right-hand lane,
 * so the streets are never empty between the citizens' own trips. They stop at red lights like everyone else, and queue
 * behind the vehicle in front. Each has a part to play: a bus stops at the bus stops on its route, a taxi stops now and then
 * for a fare, a delivery truck pulls up at the shops it passes, a patrol car pauses to check on things, and the rest just drive.
 * Purely visual (no simulation state); routes are rebuilt whenever the road network changes.
 */
/** Seconds a car stands in front of debris or a roadblock before it looks for another way. */
const JAM = 5;
/** Seconds a car stands still for no reason before it looks for another way. */
const STALL = 14;

export class AmbientTraffic {
  readonly group = new THREE.Group();
  private routes: Path[] = [];
  private cars: Car[][] = [];
  private signals: Signals | null = null;
  /** Vehicles a blast has thrown off the road: they do not come back to their route. */
  private readonly wrecked = new Set<number>();
  /** Cars that found their road shut and are on their way back to the start of their loop by another road (key -> route), and when they may look again. */
  private readonly detours = new Map<number, Path>();
  private readonly retry = new Map<number, number>();
  private readonly pick = { x: 0, z: 0, heading: 0 };
  /** Where a car was when it set off on a detour (it eases from there onto the new road). */
  private readonly starts = new Map<number, { x: number; z: number; heading: number }>();
  /** What may appear or vanish unseen (set by the game; unset: anywhere). */
  guard: ViewGuard | null = null;
  private fleet: Fleet | null = null;
  /** Cars of the roads before the last change, finishing their loops until they are out of sight. */
  private readonly legacy: { key: number; path: Path; car: Car }[] = [];
  private legacySeq = 3_000_000;
  private frame = 0;
  private readonly m = new THREE.Matrix4();
  private readonly pose: Pose = { x: 0, z: 0, heading: 0 };

  constructor(
    private readonly theme: Theme,
    private readonly vehicles: VehicleSet,
  ) {}

  /** How the through-traffic vehicle with this fleet key looks (null if it is not one of ours). */
  lookOf(key: number): VehicleLook | null {
    for (const cars of this.cars) for (const c of cars) if (c.key === key) return c.look;
    return this.legacy.find((l) => l.key === key)?.car.look ?? null;
  }

  /** A blast has taken this vehicle off the road for good. */
  destroy(key: number): void {
    this.wrecked.add(key);
  }

  /** Builds routes over the current roads: random walks that keep going straight when they can and favour avenues. */
  rebuild(city: City, seed: string | number, hints: TrafficHints = { busStops: [], shops: [] }): void {
    const { nodes, edges } = city.roads;
    // when the roads change, the cars on the road keep driving their old loops until nobody can see them, and the new ones are put on the road out of sight
    const keep = this.guard !== null && this.fleet !== null && this.routes.length > 0;
    if (keep)
      this.routes.forEach((path, r) => {
        for (const car of this.cars[r])
          if (car.ready && !this.wrecked.has(car.key) && this.fleet!.get(car.key)) {
            const key = this.legacySeq++;
            this.fleet!.rekey(car.key, key);
            const around = this.detours.get(car.key);
            if (around) this.detours.set(key, around);
            this.legacy.push({ key, path, car: { ...car, key } });
          }
      });
    else for (const l of this.legacy) this.fleet?.drop(l.key);
    if (!keep) this.legacy.length = 0;
    this.wrecked.clear();
    this.detours.clear();
    this.starts.clear();
    this.retry.clear();
    const half = (e: number) => roadWidth(this.theme.roads, edges[e]) / 2;
    this.signals = new Signals(city.roads, this.theme.streetscape.signals, half);
    const router = new Router(city.roads, { half, sidewalk: this.theme.streetscape.sidewalkWidth, signals: this.signals });
    const adj: number[][] = nodes.map(() => []);
    edges.forEach((e, i) => (adj[e.a].push(i), adj[e.b].push(i)));
    const rng = makeRng(seed, 'ambient-traffic');
    this.routes = [];
    this.cars = [];
    if (edges.length < 4) return;

    for (let r = 0; r < ROUTES; r++) {
      let edge = rng.int(0, edges.length - 1);
      const first = edge;
      const start = rng.chance(0.5) ? edges[edge].a : edges[edge].b;
      let from = start;
      let node = edges[edge].a === from ? edges[edge].b : edges[edge].a;
      const es: number[] = [edge];
      const ns: number[] = [start, node];
      for (let step = 0; step < OUT_STEPS; step++) {
        const hx = nodes[node].x - nodes[from].x;
        const hz = nodes[node].z - nodes[from].z;
        const hl = Math.hypot(hx, hz) || 1;
        const options = adj[node].filter((e) => e !== edge);
        if (options.length === 0) break;
        // straight on is best, avenues are favoured, and a little randomness makes the routes wander
        let best = options[0];
        let bestScore = -Infinity;
        for (const e of options) {
          const other = edges[e].a === node ? edges[e].b : edges[e].a;
          const dx = nodes[other].x - nodes[node].x;
          const dz = nodes[other].z - nodes[node].z;
          const score = (dx * hx + dz * hz) / (Math.hypot(dx, dz) * hl) + (edges[e].main ? 0.35 : 0) + rng.next() * 0.8;
          if (score > bestScore) {
            bestScore = score;
            best = e;
          }
        }
        const next = edges[best].a === node ? edges[best].b : edges[best].a;
        es.push(best);
        ns.push(next);
        edge = best;
        from = node;
        node = next;
      }
      // ...and home again by the cheapest road, so the route is a loop and a car never has to jump from its end to its start
      const home = cheapest(nodes, edges, adj, node, start, new Set(es));
      if (!home || es.length + home.length < 6 || home[0] === edge) continue;
      for (const e of home) {
        node = edges[e].a === node ? edges[e].b : edges[e].a;
        es.push(e);
        ns.push(node);
      }
      // it starts (and ends) half way along its first road, already in its lane, heading the way it will carry on
      const a = nodes[ns[0]];
      const b = nodes[ns[1]];
      const mid = [(a.x + b.x) / 2, (a.z + b.z) / 2];
      const pts: number[] = [mid[0], mid[1], ...ns.slice(1).flatMap((n) => [nodes[n].x, nodes[n].z]), mid[0], mid[1]];
      es.push(first);
      let len = 0;
      for (let i = 0; i + 3 < pts.length; i += 2) len += Math.hypot(pts[i + 2] - pts[i], pts[i + 3] - pts[i + 1]);
      const door = router.doorAt(first, 0.5, '');
      const path = router.followPath({ pts, len, edges: es }, door, door, 'drive', r % 2);
      const index = this.routes.push(path) - 1;
      const cars: Car[] = [];
      const busS = passes(path, hints.busStops, 10, 45);
      const shopS = passes(path, hints.shops, 30, 40);
      for (let c = 0; c < CARS_PER_ROUTE; c++) {
        const key = 1_000_000 + index * 100 + c;
        // a bus needs bus stops to serve, and a delivery truck shops to deliver to
        const look = trafficVehicle(key, (k) => (k !== 'bus' || busS.length > 0) && (k !== 'truck' || shopS.length > 0));
        cars.push({ key, ready: !keep, from: (path.len * (c + rng.next() * 0.8)) / CARS_PER_ROUTE, speed: rng.range(SPEED[0], SPEED[1]), look, stops: this.stopsFor(look.kind, path.len, busS, shopS, rng) });
      }
      this.cars.push(cars);
    }
  }

  /** Where a vehicle of this kind stops along a route of length `len`. */
  private stopsFor(kind: VehicleKind, len: number, busS: number[], shopS: number[], rng: ReturnType<typeof makeRng>): { s: number; dwell: number }[] {
    const some = (list: number[], n: number) => [...list].sort(() => rng.next() - 0.5).slice(0, n).sort((a, b) => a - b);
    switch (kind) {
      case 'bus':
        return busS.map((s) => ({ s, dwell: rng.range(6, 10) }));
      case 'taxi':
        return Array.from({ length: 2 }, () => rng.range(0.15, 0.9) * len).sort((a, b) => a - b).map((s) => ({ s, dwell: rng.range(4, 7) }));
      case 'truck':
        return some(shopS, 2).map((s) => ({ s, dwell: rng.range(18, 30) }));
      case 'police':
        return [{ s: rng.range(0.2, 0.85) * len, dwell: rng.range(9, 14) }];
      default:
        return [];
    }
  }

  /** A spot on a route where a car can be put on the road without anyone seeing it appear, and room for it. Returns whether there was one. */
  private seat(car: Car, path: Path, fleet: Fleet, ground: Ground): boolean {
    const guard = this.guard;
    if (!guard) return true;
    for (let k = 0; k < 8; k++) {
      const s = ((((this.frame * 0.6180339887 + car.key * 0.37 + k * 0.1031) % 1) + 1) % 1) * path.len;
      pointAlong(path, s, this.pick);
      if (guard.canChange(this.pick.x, ground.y(this.pick.x, this.pick.z), this.pick.z) && fleet.free(this.pick.x, this.pick.z, 9, car.key)) {
        car.from = s;
        return true;
      }
    }
    return false;
  }

  /**
   * Drives one car a frame and draws it. A car held up by debris or a roadblock, or standing still for no reason it can give, takes
   * another road back to the start of its loop; if there is none and nobody can see it, it is put back on the road somewhere else.
   * Returns false if the car is not on the road now.
   */
  private drive(car: Car, key: number, path: Path, fleet: Fleet, ground: Ground, cam: THREE.Vector3, detour: ((x: number, z: number, to: { x: number; z: number }, heading: number) => Path | null) | undefined, nowMs: number): boolean {
    const around = this.detours.get(key);
    const plan: Parameters<Fleet['drive']>[2] = around
      ? { from: 0, cruise: car.speed, color: car.look.color, ends: false, spec: VEHICLES[car.look.kind], start: this.starts.get(key) }
      : { from: car.from, cruise: car.speed, color: car.look.color, ends: false, spec: VEHICLES[car.look.kind], stops: car.stops };
    if (!fleet.drive(key, around ?? path, plan, this.pose)) return false;
    const live = fleet.get(key);
    if (live && around && live.s >= around.len - 8 && fleet.free(path.pts[0], path.pts[1], 8, key)) {
      // (it is back on its loop, and there is room at the start of it: from here it follows it again; if not it waits at the end of the detour)
      this.detours.delete(key);
      this.starts.delete(key);
      car.from = 0;
    } else if (live && !around && (live.jam > JAM || live.stall > STALL)) {
      let way: Path | null = null;
      if (detour && nowMs >= (this.retry.get(key) ?? 0)) {
        way = detour(live.x, live.z, { x: path.pts[0], z: path.pts[1] }, live.heading);
        if (way && way.len > 20) {
          this.detours.set(key, way);
          this.starts.set(key, { x: live.x, z: live.z, heading: live.heading });
        } else {
          way = null;
          this.retry.set(key, nowMs + 6000);
        }
      }
      // no way round, and stuck a good while: taken off the road out of sight and put back somewhere else on its loop
      if (!way && live.stall > 2 * STALL && this.guard?.canChange(live.x, ground.y(live.x, live.z), live.z)) {
        fleet.drop(key);
        this.detours.delete(key);
        car.ready = false;
        return false;
      }
    }
    const { x, z, heading } = this.pose;
    if ((x - cam.x) ** 2 + (z - cam.z) ** 2 > DRAW_RADIUS ** 2) return true;
    const d = fleet.get(key);
    carMatrix(this.m, ground, x, z, heading);
    this.vehicles.add(car.look, this.m, { damage: d?.damage, dwelling: d?.dwelling, lights: car.look.kind === 'police' && !!d?.dwelling, parts: d?.parts, scorch: d?.scorch, seed: car.key * 0.13 });
    return true;
  }

  /**
   * Drives the cars a frame (the fleet does the driving: signals, following distance, curves) and draws those near the
   * camera, resting on the ground under them.
   */
  update(camera: THREE.PerspectiveCamera, fleet: Fleet, ground: Ground, detour?: (x: number, z: number, to: { x: number; z: number }, heading: number) => Path | null, nowMs = 0): void {
    this.fleet = fleet;
    this.frame++;
    const cam = camera.position;
    // the cars of the old roads finish their loops, and are taken off the moment nobody could see them go
    for (let i = this.legacy.length - 1; i >= 0; i--) {
      const l = this.legacy[i];
      let gone = this.wrecked.has(l.key);
      if (!gone) {
        gone = !this.drive(l.car, l.key, l.path, fleet, ground, cam, detour, nowMs) || !l.car.ready;
        if (!gone && this.guard?.canChange(this.pose.x, ground.y(this.pose.x, this.pose.z), this.pose.z)) gone = true;
      }
      if (gone) {
        fleet.drop(l.key);
        this.detours.delete(l.key);
        this.legacy.splice(i, 1);
      }
    }
    this.routes.forEach((path, r) => {
      for (const car of this.cars[r]) {
        if (this.wrecked.has(car.key)) continue;
        if (!car.ready) {
          if (!this.seat(car, path, fleet, ground)) continue;
          car.ready = true;
        }
        this.drive(car, car.key, path, fleet, ground, cam, detour, nowMs);
      }
    });
  }
}
