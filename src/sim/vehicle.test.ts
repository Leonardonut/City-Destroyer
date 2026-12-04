import { describe, expect, it } from 'vitest';
import { themes } from '../themes';
import { DAY_SECONDS } from './clock';
import { CityGrowth } from './growth';
import { makeRng } from './rng';
import { roadWidth } from './roads';
import { Router, type Door, type Gate, type Path } from './routing';
import { Signals } from './signals';
import { generateTerrain } from './terrain';
import { CAR_LEN, Fleet, type Plan, type Pose } from './vehicle';

const modern = themes.find((t) => t.id === 'modern-metropolis')!;
const STOP = 200;
const gate: Gate = { stop: STOP, clear: STOP + 14, node: 0, group: 0, kind: 'car', lanes: 1 };
const straight = (gates: Gate[] = [gate]): Path => ({ pts: [0, 0, 500, 0], len: 500, gates });

/** A signal that is red until `redUntil` seconds (and, if `redFrom` is set, red again from then). */
const lights = (redUntil: number, redFrom = Infinity) => {
  const red = (t: number) => t * DAY_SECONDS < redUntil || t * DAY_SECONDS >= redFrom;
  return {
    enabled: true,
    light: (_n: number, _g: number, t: number) => (red(t) ? 'red' : 'green'),
    nextGreen: (_n: number, _g: number, t: number) => (red(t) ? (t * DAY_SECONDS < redUntil ? redUntil / DAY_SECONDS : Infinity) : t),
  } as unknown as Signals;
};

const plan = (from: number, cruise = 15, ends = false): Plan => ({ from, cruise, color: 0, ends });

/** Steps the fleet in 1/20 s frames, calling `cars` with the game time before every frame's end. */
function simulate(fleet: Fleet, seconds: number, cars: (t: number, pose: Pose) => void, dt = 0.05): void {
  const pose: Pose = { x: 0, z: 0, heading: 0 };
  for (let t = 0; t < seconds; t += dt) {
    fleet.begin(dt, t / DAY_SECONDS);
    cars(t, pose);
    fleet.end();
  }
}

describe('cars at signals', () => {
  it('brakes smoothly to the stop line for a red light and never enters the junction while it is red', () => {
    const fleet = new Fleet(() => lights(45));
    const path = straight();
    let maxDecel = 0;
    let last = 0;
    let crossedAt = -1;
    simulate(fleet, 60, (t, pose) => {
      fleet.drive(1, path, plan(0), pose);
      const d = fleet.get(1)!;
      maxDecel = Math.max(maxDecel, (last - d.v) / 0.05);
      last = d.v;
      if (t < 44) expect(d.s).toBeLessThanOrEqual(STOP + 1e-6);
      if (crossedAt < 0 && d.s > STOP + 1) crossedAt = t;
      if (t > 35 && t < 44) expect(d.v).toBeLessThan(0.05); // waiting at the line
    });
    expect(maxDecel).toBeLessThan(7.6);
    expect(crossedAt).toBeGreaterThan(44); // it went when the light turned green
    expect(fleet.get(1)!.s).toBeGreaterThan(STOP + 14); // and drove on through
  });

  it('a car that is already past the stop line when the light turns red keeps going and clears the junction', () => {
    let lowest = Infinity;
    for (const redFrom of [11, 12, 13, 14, 15]) {
      const fleet = new Fleet(() => lights(0, redFrom));
      const path = straight();
      simulate(fleet, 40, (_t, pose) => {
        fleet.drive(1, path, plan(0), pose);
        const d = fleet.get(1)!;
        if (d.s > STOP && d.s < STOP + 14) lowest = Math.min(lowest, d.v);
      });
    }
    expect(lowest).toBeGreaterThan(3); // never stood in the junction
  });

  it('queues behind the car in front, keeping a gap, without ever overlapping it', () => {
    const fleet = new Fleet(() => lights(60));
    const path = straight();
    let minGap = Infinity;
    simulate(fleet, 58, (t, pose) => {
      fleet.drive(1, path, plan(60), pose);
      if (t > 6) fleet.drive(2, path, plan(0), pose);
      if (t > 14) fleet.drive(3, path, plan(0), pose);
      const a = fleet.get(1)!;
      const b = fleet.get(2);
      const c = fleet.get(3);
      if (b) minGap = Math.min(minGap, a.s - b.s - CAR_LEN);
      if (b && c) minGap = Math.min(minGap, b.s - c.s - CAR_LEN);
    });
    expect(minGap).toBeGreaterThan(0.8);
    const [a, b, c] = [1, 2, 3].map((k) => fleet.get(k)!);
    expect(a.s).toBeLessThanOrEqual(STOP);
    expect(a.s - b.s - CAR_LEN).toBeLessThan(4); // a tight queue
    expect(b.s - c.s - CAR_LEN).toBeLessThan(4);
    expect(c.v).toBeLessThan(0.1);
  });

  it('follows a slow car at a safe distance and does not spawn on top of another car', () => {
    const fleet = new Fleet(() => null);
    const path = straight([]);
    let minGap = Infinity;
    simulate(fleet, 40, (_t, pose) => {
      fleet.drive(1, path, plan(100, 6), pose);
      fleet.drive(2, path, plan(0, 17), pose);
      const a = fleet.get(1)!;
      const b = fleet.get(2)!;
      minGap = Math.min(minGap, a.s - b.s - CAR_LEN);
    });
    expect(minGap).toBeGreaterThan(1);
    const pose: Pose = { x: 0, z: 0, heading: 0 };
    fleet.begin(0.05, 0);
    // a new car wanting the place where car 1 is now has to wait
    const a = fleet.get(1)!;
    expect(fleet.drive(9, path, plan(a.s + 1), pose)).toBe(false);
    expect(fleet.drive(9, path, plan(a.s + 60), pose)).toBe(true);
  });
});

describe('a busy road', () => {
  it('handles hundreds of cars on many lanes at once, none overlapping', () => {
    const fleet = new Fleet(() => null);
    const paths: Path[] = [];
    for (let k = 0; k < 40; k++) paths.push({ pts: [0, k * 6, 600, k * 6], len: 600 });
    let min = Infinity;
    simulate(fleet, 30, (_t, pose) => {
      paths.forEach((p, k) => {
        for (let c = 0; c < 9; c++) fleet.drive(k * 10 + c, p, plan(c * 50, 12 + (k % 5)), pose);
      });
      const cars = paths.flatMap((_p, k) => Array.from({ length: 9 }, (_, c) => fleet.get(k * 10 + c)).filter((d) => d));
      for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) {
        const a = cars[i]!;
        const b = cars[j]!;
        if (Math.abs(a.z - b.z) < 1) min = Math.min(min, Math.abs(a.x - b.x));
      }
    });
    expect(fleet.count).toBe(360);
    expect(min).toBeGreaterThan(CAR_LEN);
  });
});

describe('cars in curves', () => {
  // a right-angle turn cut as a bezier, like the router's
  const pts: number[] = [0, 0, 100, 0];
  for (let i = 1; i <= 9; i++) {
    const u = i / 10;
    pts.push((1 - u) * (1 - u) * 100 + 2 * (1 - u) * u * 110 + u * u * 110, u * u * 10);
  }
  pts.push(110, 10, 110, 300);
  let len = 0;
  for (let i = 0; i + 3 < pts.length; i += 2) len += Math.hypot(pts[i + 2] - pts[i], pts[i + 3] - pts[i + 1]);
  const path: Path = { pts, len, corners: [{ s0: 100, s1: 115, speed: 5 }] };

  it('slows before a turn, takes it slowly, speeds up after, and turns gradually', () => {
    const fleet = new Fleet(() => null);
    let before = 0;
    let inside = Infinity;
    let after = 0;
    let lastHeading: number | null = null;
    let worst = 0;
    simulate(fleet, 18, (_t, pose) => {
      fleet.drive(1, path, plan(0, 15), pose);
      const d = fleet.get(1)!;
      if (d.s > 40 && d.s < 60) before = Math.max(before, d.v);
      if (d.s > 100 && d.s < 115) inside = Math.min(inside, d.v);
      if (d.s > 150) after = Math.max(after, d.v);
      if (lastHeading !== null) worst = Math.max(worst, Math.abs(Math.atan2(Math.sin(pose.heading - lastHeading), Math.cos(pose.heading - lastHeading))));
      lastHeading = pose.heading;
    });
    expect(before).toBeGreaterThan(9);
    expect(inside).toBeLessThan(6);
    expect(after).toBeGreaterThan(12);
    expect(worst).toBeLessThan(0.14); // per 1/20 s: no snapping round
  });
});

describe('routes through real junctions', () => {
  const terrain = generateTerrain(modern.terrain, 'curves');
  const growth = new CityGrowth(terrain, modern, 'curves');
  growth.step(20);
  const { roads, lots } = growth.city;
  const half = (e: number) => roadWidth(modern.roads, roads.edges[e]) / 2;
  const sig = new Signals(roads, true, half);
  const router = new Router(roads, { half, sidewalk: modern.streetscape.sidewalkWidth, signals: sig });
  const live = lots.filter((l) => !l.dead);
  const rng = makeRng('curved');
  const doorOfLot = (id: number): Door => {
    const l = lots[id];
    const e = roads.edges[l.edge];
    const A = roads.nodes[e.a];
    const B = roads.nodes[e.b];
    const L2 = (B.x - A.x) ** 2 + (B.z - A.z) ** 2;
    const t = Math.min(1, Math.max(0, ((l.x - A.x) * (B.x - A.x) + (l.z - A.z) * (B.z - A.z)) / L2));
    return router.doorAt(l.edge, t, `l${id}`, l.side);
  };

  it('turns are curves: no sharp corner on a driven path, and each curve has a speed and sits clear of its stop line', () => {
    let turns = 0;
    let sharp = 0;
    for (let i = 0; i < 80; i++) {
      const a = doorOfLot(rng.pick(live).id);
      const b = doorOfLot(rng.pick(live).id);
      if (a.edge === b.edge) continue;
      const path = router.followPath(router.route(a, b), a, b, 'drive');
      const { pts } = path;
      for (let k = 2; k + 3 < pts.length; k += 2) {
        const h0 = Math.atan2(pts[k + 1] - pts[k - 1], pts[k] - pts[k - 2]);
        const h1 = Math.atan2(pts[k + 3] - pts[k + 1], pts[k + 2] - pts[k]);
        const turn = Math.abs(Math.atan2(Math.sin(h1 - h0), Math.cos(h1 - h0)));
        if (turn > 0.05) turns++;
        if (turn > 0.5) sharp++;
      }
      for (const c of path.corners ?? []) {
        expect(c.s1).toBeGreaterThan(c.s0);
        expect(c.speed).toBeLessThan(10);
        // a stop line for that junction is before the curve starts
        const before = (path.gates ?? []).filter((g) => g.clear > c.s0 && g.stop < c.s1);
        for (const g of before) expect(g.stop).toBeLessThan(c.s0 - 1);
      }
    }
    expect(turns).toBeGreaterThan(40);
    expect(sharp).toBeLessThan(turns * 0.05);
  });
});

describe('cars and people on the road', () => {
  it('a car stops for someone standing in its path, and sets off again when they have gone', () => {
    const fleet = new Fleet(() => null);
    const path = straight([]);
    const pose: Pose = { x: 0, z: 0, heading: 0 };
    let closest = Infinity;
    let stoppedAt = -1;
    for (let t = 0; t < 45; t += 0.05) {
      fleet.begin(0.05, t / DAY_SECONDS);
      fleet.setWalkers();
      if (t < 28) fleet.addWalker(200, 0.4); // someone on the road ahead, a little off the lane's middle
      fleet.drive(1, path, plan(0, 15), pose);
      const d = fleet.get(1)!;
      if (t < 28) closest = Math.min(closest, 200 - d.x);
      if (stoppedAt < 0 && t > 5 && d.v < 0.3) stoppedAt = d.x;
      fleet.end();
    }
    expect(closest).toBeGreaterThan(2.2 + 0.4); // never reaches them
    expect(stoppedAt).toBeGreaterThan(150); // it stopped short, not far back
    expect(stoppedAt).toBeLessThan(198);
    expect(fleet.get(1)!.x).toBeGreaterThan(215); // and drove on once they had gone
  });

  it('people on the pavement beside the road are not in the way', () => {
    const fleet = new Fleet(() => null);
    const path = straight([]);
    const pose: Pose = { x: 0, z: 0, heading: 0 };
    let minSpeed = Infinity;
    for (let t = 0; t < 20; t += 0.05) {
      fleet.begin(0.05, t / DAY_SECONDS);
      fleet.setWalkers();
      fleet.addWalker(120, 4.5); // well to the side of the lane
      fleet.drive(1, path, plan(0, 15), pose);
      if (t > 6) minSpeed = Math.min(minSpeed, fleet.get(1)!.v);
      fleet.end();
    }
    expect(minSpeed).toBeGreaterThan(10);
  });

  it('a person inside a moving car is hit by it: its speed and direction are reported; a parked car hits nobody', () => {
    const fleet = new Fleet(() => null);
    const path = straight([]);
    const pose: Pose = { x: 0, z: 0, heading: 0 };
    for (let t = 0; t < 6; t += 0.05) {
      fleet.begin(0.05, t / DAY_SECONDS);
      fleet.drive(1, path, plan(0, 15), pose);
      fleet.end();
    }
    const car = fleet.get(1)!;
    expect(car.v).toBeGreaterThan(5);
    const hit = fleet.hit(car.x + 0.5, car.z + 0.3);
    expect(hit).not.toBeNull();
    expect(hit!.speed).toBeGreaterThan(5);
    expect(hit!.dx).toBeCloseTo(1, 1);
    expect(fleet.hit(car.x + 20, car.z)).toBeNull(); // not near it
    expect(fleet.hit(car.x, car.z + 2.5)).toBeNull(); // beside it
    const still = new Fleet(() => null);
    still.begin(0.05, 0);
    still.drive(2, straight([]), plan(100, 0.1), pose);
    still.end();
    expect(still.hit(100, 0)).toBeNull(); // (a car that is not moving)
  });
});
