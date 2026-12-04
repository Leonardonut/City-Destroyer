import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { floorBand, floorHeat } from './hazards';
import type { Building } from './growth';
import { girth, perimeterAt, perimeterOf } from './perimeter';
import { advanceTo, make } from './testkit';

vi.setConfig({ testTimeout: 120000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

describe('walking round a wall', () => {
  it('a distance round the wall is a point on it facing outward, and the way back gives the same distance', () => {
    const w = 24;
    const d = 14;
    for (let s = 0; s < girth(w, d); s += 1.7) {
      const e = perimeterAt(w, d, s);
      // on the wall, and the wall faces away from the middle
      expect(Math.max(Math.abs(e.x) - w / 2, Math.abs(e.z) - d / 2)).toBeCloseTo(0, 6);
      expect(e.x * e.nx + e.z * e.nz).toBeGreaterThan(0);
      const back = perimeterOf(w, d, e.x, e.z);
      const apart = Math.min(Math.abs(back - s), girth(w, d) - Math.abs(back - s));
      expect(apart).toBeLessThan(1e-6);
    }
    // it starts in the middle of the +x face, and goes round
    expect(perimeterAt(w, d, 0)).toMatchObject({ x: w / 2, z: 0, nx: 1, nz: 0 });
    expect(perimeterAt(w, d, girth(w, d) + 3)).toEqual(perimeterAt(w, d, 3));
    expect(perimeterAt(w, d, -3)).toEqual(perimeterAt(w, d, girth(w, d) - 3));
  });

  it('a point out in the street belongs to the wall nearest to it', () => {
    expect(perimeterAt(20, 10, perimeterOf(20, 10, 40, 2))).toMatchObject({ x: 10, z: 2, nx: 1 });
    expect(perimeterAt(20, 10, perimeterOf(20, 10, -3, -30))).toMatchObject({ x: -3, z: -5, nz: -1 });
  });
});

describe('a fire climbing a building', () => {
  const fire = (floor: number, age: number, rise = 1 / 5.5) => ({ floor, age, rise });

  it('begins on the floor it was started on and nowhere else, climbs quickly and works down slowly', () => {
    const f = fire(8, 0);
    const start = floorBand(f, 30);
    expect(start.lo).toBeCloseTo(8, 6);
    expect(start.hi).toBeCloseTo(9, 6);
    f.age = 22;
    const later = floorBand(f, 30);
    expect(later.hi - 9).toBeGreaterThan(8 - later.lo); // up faster than down
    expect(later.hi - 9).toBeCloseTo(4, 6);
    // it never goes beyond the building
    f.age = 500;
    expect(floorBand(f, 30)).toEqual({ lo: 0, hi: 30 });
  });

  it('a floor is cold until the fire gets to it, takes hold, roars, then dies back; the ground floor of a fire up high is not alight', () => {
    const f = fire(10, 0);
    expect(floorHeat(f, 10)).toBe(0); // the instant it is started
    f.age = 2;
    expect(floorHeat(f, 10)).toBeGreaterThan(0);
    expect(floorHeat(f, 10)).toBeLessThan(1);
    expect(floorHeat(f, 0)).toBe(0);
    expect(floorHeat(f, 25)).toBe(0);
    f.age = 20;
    expect(floorHeat(f, 10)).toBe(1);
    expect(floorHeat(f, 12)).toBe(1);
    expect(floorHeat(f, 11)).toBeGreaterThan(0);
    expect(floorHeat(f, 40)).toBe(0);
    f.age = 34 + 14 + 1; // the first floor has burned itself out
    expect(floorHeat(f, 10)).toBe(0);
    expect(floorHeat(f, 14)).toBeGreaterThan(0);
  });
});

describe('where a fire in a building starts', () => {
  const pick = (sim: ReturnType<typeof make>): Building => sim.growth.buildings.filter((x) => x.state === 'complete' && !sim.growth.styleOf(x).landmark && x.floors >= 12).sort((p, q) => p.floors - q.floors)[0];

  it('on the floor and the spot that was hit, not at the bottom; with no spot given it starts at the bottom', () => {
    const sim = make(modern, 'fire-place');
    advanceTo(sim, 30, 9);
    const b = pick(sim);
    expect(b).toBeDefined();
    const fh = modern.buildings.floorHeight;
    const hit = { x: b.x + b.w / 2, y: b.groundY + fh * 7 + 1, z: b.z };
    const f = sim.hazards.ignite(b.x, b.z, b, 4, hit);
    expect(f.floor).toBe(7);
    expect(f.oy).toBeCloseTo(hit.y, 6);
    expect(f.ox).toBeCloseTo(hit.x, 6);
    // a floor that is up there climbs a tall building to the top in a couple of minutes, not never
    expect(f.life).toBeGreaterThanOrEqual((Math.max(b.floors, b.targetFloors) - 7) / f.rise);
    // a second hit on a building already burning feeds the same fire; it does not start another, or move where it began
    const again = sim.hazards.ignite(b.x, b.z, b, 4, { x: hit.x, y: b.groundY + 2, z: hit.z });
    expect(again).toBe(f);
    expect(f.floor).toBe(7);

    const low = make(modern, 'fire-place-2');
    advanceTo(low, 30, 9);
    const c = pick(low);
    const g = low.hazards.ignite(c.x, c.z, c);
    expect(g.floor).toBe(0);
    // a spot above the roof is the top floor, one below the ground the first
    const roof = low.hazards.ignite(c.x, c.z, c, 4, { x: c.x, y: c.groundY + 900, z: c.z });
    expect(roof).toBe(g);
  });

  it('a rocket that hits a high floor lights the fire on that floor', () => {
    const sim = make(modern, 'fire-rocket');
    advanceTo(sim, 30, 9);
    sim.npcs.focus = null;
    const b = sim.growth.buildings.filter((x) => x.state === 'complete' && x.floors >= 10 && x.floors <= 40 && !sim.growth.styleOf(x).landmark && Math.min(x.w, x.d) >= 10).sort((p, q) => p.floors - q.floors)[0];
    expect(b).toBeDefined();
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    const fh = modern.buildings.floorHeight;
    const y = b.groundY + fh * 7 + 1.2;
    // (a hit starts a fire only now and then, so a few rockets go in, a few metres apart)
    for (let i = 0; i < 8 && !sim.hazards.fires.some((x) => x.building === b.id); i++) {
      const along = (i % 2 ? 1 : -1) * 2.5 * Math.ceil(i / 2);
      sim.collapses.rocket(b, { x: b.x + (b.w / 2) * c - along * s, y, z: b.z + (b.w / 2) * s + along * c }, { x: c, y: 0, z: s }, 3);
    }
    const f = sim.hazards.fires.find((x) => x.building === b.id);
    expect(f).toBeDefined();
    expect(Math.abs(f!.floor - 7)).toBeLessThanOrEqual(1);
    expect(f!.oy).toBeGreaterThan(b.groundY + fh * 5);
  });
});
