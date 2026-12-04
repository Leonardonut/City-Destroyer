import { describe, expect, it } from 'vitest';
import { DAY_SECONDS } from './clock';
import type { Gate, Path } from './routing';
import type { Signals } from './signals';
import { VEHICLES } from './vehicles';
import { FRIGHT_JAM, Fleet, type Plan, type Pose } from './vehicle';

const STOP = 200;
const gate: Gate = { stop: STOP, clear: STOP + 14, node: 0, group: 0, kind: 'car', lanes: 1 };
const straight = (gates: Gate[] = []): Path => ({ pts: [0, 0, 5000, 0], len: 5000, gates });
/** A signal that is red for the first `redUntil` seconds. */
const lights = (redUntil: number) => {
  const red = (t: number) => t * DAY_SECONDS < redUntil;
  return {
    enabled: true,
    light: (_n: number, _g: number, t: number) => (red(t) ? 'red' : 'green'),
    nextGreen: (_n: number, _g: number, t: number) => (red(t) ? redUntil / DAY_SECONDS : t),
  } as unknown as Signals;
};
const plan = (from: number, cruise = 15, spec = VEHICLES.sedan): Plan => ({ from, cruise, color: 0, ends: false, spec });

/** Steps the fleet in 1/20 s frames. */
function run(fleet: Fleet, from: number, seconds: number, each: (t: number, pose: Pose) => void, dt = 0.05): void {
  const pose: Pose = { x: 0, z: 0, heading: 0 };
  for (let t = from; t < from + seconds; t += dt) {
    fleet.begin(dt, t / DAY_SECONDS);
    each(t, pose);
    fleet.end();
  }
}

describe('drivers in a disaster', () => {
  it('a car whose road leads into it brakes hard and stops short, leans on the horn, backs away, and asks its owner for another way', () => {
    const fleet = new Fleet(() => null);
    const path = straight();
    run(fleet, 0, 5, (_t, pose) => void fleet.drive(1, path, plan(0), pose));
    const d = fleet.get(1)!;
    expect(d.v).toBeGreaterThan(12);
    const x0 = d.s;
    expect(fleet.frighten({ x: x0 + 70, z: 0, radius: 80, power: 1 })).toBe(1);
    let decel = 0;
    let last = d.v;
    let farthest = 0;
    run(fleet, 5, 14, (_t, pose) => {
      fleet.drive(1, path, plan(0), pose);
      decel = Math.max(decel, (last - d.v) / 0.05);
      last = d.v;
      farthest = Math.max(farthest, d.s);
    });
    expect(decel).toBeGreaterThan(5.5); // hard braking, not the gentle stop of a queue
    expect(farthest).toBeLessThan(x0 + 70 - 40); // short of the zone (half the radius from the danger)
    expect(d.turning).toBe(true);
    expect(d.jam).toBeGreaterThanOrEqual(FRIGHT_JAM); // the owner finds it another way
    expect(fleet.honks.length).toBeGreaterThan(0);
    expect(d.backed).toBeGreaterThan(1); // and it backed away from it
    expect(d.s).toBeLessThan(farthest - 1);
  });

  it('a car clear of it drives faster than usual, mostly ignores a red light, weaves in its lane, and calms down afterwards', () => {
    const passed: number[] = [];
    let fastest = 0;
    let offs: number[] = [];
    for (let key = 1; key <= 24; key++) {
      const fleet = new Fleet(() => lights(100));
      const path = straight([gate]);
      const pose: Pose = { x: 0, z: 0, heading: 0 };
      run(fleet, 0, 1, () => void fleet.drive(key, path, plan(20), pose));
      fleet.frighten({ x: -60, z: 0, radius: 120, power: 1 }); // behind it: it is going away from it
      let top = 0;
      run(fleet, 1, 30, () => {
        fleet.drive(key, path, plan(20), pose);
        const d = fleet.get(key)!;
        top = Math.max(top, d.v);
        if (key === 1) offs.push(d.off);
      });
      passed.push(fleet.get(key)!.s > STOP + 5 ? 1 : 0);
      fastest = Math.max(fastest, top);
    }
    const ran = passed.reduce((t, v) => t + v, 0);
    expect(ran).toBeGreaterThan(24 * 0.45); // most ran the light...
    expect(ran).toBeLessThan(24); // ...not every one
    expect(fastest).toBeGreaterThan(17);
    expect(Math.max(...offs) - Math.min(...offs)).toBeGreaterThan(0.4); // it weaved

    // a driver who is not frightened stops at the red light, and a frightened one goes back to normal once it is over
    const calm = new Fleet(() => lights(100));
    const path = straight([gate]);
    run(calm, 0, 40, (_t, pose) => void calm.drive(1, path, plan(20), pose));
    expect(calm.get(1)!.s).toBeLessThanOrEqual(STOP);
    const f = new Fleet(() => null);
    run(f, 0, 1, (_t, pose) => void f.drive(1, path, plan(20), pose));
    f.frighten({ x: -60, z: 0, radius: 120, power: 0.2 });
    run(f, 1, 60, (_t, pose) => void f.drive(1, path, { ...plan(0), from: 20 }, pose), 0.1);
    expect(f.get(1)?.threat ?? null).toBeNull();
    expect(f.get(1)?.fright ?? 0).toBe(0);
  });

  it('a driver stuck in front of it a while, close to it, may get out and run, leaving the car where it stood; police cars and fire engines are not frightened', () => {
    let left = 0;
    let stayed = 0;
    for (let key = 1; key <= 30; key++) {
      const fleet = new Fleet(() => null);
      const path = straight();
      const pose: Pose = { x: 0, z: 0, heading: 0 };
      run(fleet, 0, 2, () => void fleet.drive(key, path, plan(30), pose));
      fleet.frighten({ x: 90, z: 0, radius: 60, power: 1 });
      // (the owner stops driving a car whose driver has got out)
      run(fleet, 2, 20, () => void (fleet.abandoned.length === 0 && fleet.drive(key, path, plan(30), pose)));
      if (fleet.abandoned.length) {
        left++;
        const a = fleet.abandoned[0];
        expect(a.key).toBe(key);
        expect(fleet.get(key)).toBeUndefined(); // it is no longer driven
        expect(Math.hypot(a.x - 90, a.z)).toBeLessThan(60);
        expect(a.threat.radius).toBe(60);
      } else stayed++;
    }
    expect(left).toBeGreaterThan(2);
    expect(stayed).toBeGreaterThan(2);

    const fleet = new Fleet(() => null);
    const path = straight();
    const pose: Pose = { x: 0, z: 0, heading: 0 };
    run(fleet, 0, 3, () => {
      fleet.drive(1, path, plan(20, 15, VEHICLES.police), pose);
      fleet.drive(2, path, plan(60, 15, VEHICLES.firetruck), pose);
      fleet.drive(3, path, plan(100, 15, VEHICLES.sedan), pose);
    });
    expect(fleet.frighten({ x: 90, z: 0, radius: 200, power: 1 })).toBe(1);
    expect(fleet.get(1)!.fright).toBe(0);
    expect(fleet.get(2)!.fright).toBe(0);
    expect(fleet.get(3)!.fright).toBeGreaterThan(0);
  });
});
