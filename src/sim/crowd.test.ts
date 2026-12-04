import { describe, expect, it } from 'vitest';
import { BODY, Crowd, type Person } from './crowd';

const person = (key: number, x: number, z: number, heading: number): Person => ({ key, x, z, heading });

/** Runs a scene where each person has a route point that moves at constant velocity; returns the smallest distance seen between any two. */
function run(crowd: Crowd, routes: { key: number; x: number; z: number; vx: number; vz: number }[], seconds: number, settle = 0, blockedAt?: (x: number, z: number) => boolean) {
  const dt = 1 / 60;
  let min = Infinity;
  let off = 0;
  for (let f = 0; f < seconds * 60; f++) {
    const ps = routes.map((r) => person(r.key, r.x + r.vx * f * dt, r.z + r.vz * f * dt, Math.atan2(r.vz, r.vx)));
    crowd.resolve(dt, ps);
    if (f < settle * 60) continue;
    for (let i = 0; i < ps.length; i++) {
      if (blockedAt && blockedAt(ps[i].x, ps[i].z)) off++;
      for (let j = i + 1; j < ps.length; j++) min = Math.min(min, Math.hypot(ps[i].x - ps[j].x, ps[i].z - ps[j].z));
    }
  }
  return { min, off };
}

describe('crowd separation', () => {
  it('walkers meeting head-on on the same line pass each other without merging', () => {
    const r = run(new Crowd(), [
      { key: 1, x: -8, z: 0, vx: 1.4, vz: 0 },
      { key: 2, x: 8, z: 0, vx: -1.4, vz: 0 },
    ], 12);
    expect(r.min).toBeGreaterThan(BODY * 0.8);
  });

  it('people starting on top of each other are moved a body width apart', () => {
    const routes = [1, 2, 3, 4, 5].map((key) => ({ key, x: 0, z: 0, vx: 0, vz: 0 }));
    const r = run(new Crowd(), routes, 4, 2);
    expect(r.min).toBeGreaterThan(BODY * 0.75);
  });

  it('a walker catching up with a slower one holds back instead of walking through them', () => {
    const r = run(new Crowd(), [
      { key: 1, x: 0, z: 0, vx: 0.6, vz: 0 },
      { key: 2, x: -6, z: 0.05, vx: 1.6, vz: 0 },
    ], 12);
    expect(r.min).toBeGreaterThan(BODY * 0.7);
  });

  it('never pushes anyone onto ground they may not stand on', () => {
    // the roadway is z > 0.5: two walkers on the sidewalk (z = 0) crossing paths must squeeze past on the sidewalk side
    const blocked = (_x: number, z: number) => z > 0.5;
    const r = run(new Crowd(blocked), [
      { key: 1, x: -6, z: 0, vx: 1.4, vz: 0 },
      { key: 2, x: 6, z: 0, vx: -1.4, vz: 0 },
      { key: 3, x: -5, z: 0, vx: 1.4, vz: 0 },
    ], 10, 0, blocked);
    expect(r.off).toBe(0);
  });

  it('leaves a lone walker exactly on their route, and someone being steered by the player where they are', () => {
    const crowd = new Crowd();
    const a = person(1, 3, 4, 0);
    const b = person(2, 3.2, 4, 0);
    b.fixed = true;
    for (let i = 0; i < 120; i++) {
      const lone = person(9, 10, 10, 1);
      crowd.resolve(1 / 60, [lone]);
      expect(lone.x).toBe(10);
      expect(lone.z).toBe(10);
      const pair = [person(1, a.x, a.z, 0), person(2, 3.2, 4, 0)];
      pair[1].fixed = true;
      crowd.resolve(1 / 60, pair);
      expect(pair[1].x).toBe(3.2);
    }
  });
});

describe('crowd separation in a crush', () => {
  it('a dozen people leaving one door at the same moment form a file and a spread, not a pile', () => {
    const routes = Array.from({ length: 12 }, (_, k) => ({ key: k + 1, x: 0, z: 0, vx: 1.4, vz: 0 }));
    const r = run(new Crowd(), routes, 8, 3);
    expect(r.min).toBeGreaterThan(BODY * 0.7);
  });
});
