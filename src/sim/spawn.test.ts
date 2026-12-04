import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { pointRectDist } from './geom';
import { STAND_AREA, STAND_APART, STAND_CROWD } from './npcsim';
import { advanceTo, checkNpcs, make } from './testkit';

vi.setConfig({ testTimeout: 240000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

describe('people put on the street spread out', () => {
  const sim = make(modern, 'spawn-spread');
  advanceTo(sim, 20, 12);
  const c = sim.growth.city.center;
  const where = (id: number) => {
    const n = sim.npcs.npc(id)!;
    const out = { x: 0, z: 0, heading: 0 };
    expect(sim.npcs.locate(n, sim.npcs.smooth, out)).toBe(true);
    return out;
  };

  it('sixty citizens made at one click stand clear of each other and of buildings, and no stretch of street is crowded', () => {
    const made = [];
    for (let i = 0; i < 60; i++) {
      const n = sim.npcs.spawnNpc({ age: 30 }, c.x + 3, c.z + 3);
      if (!n) break;
      made.push(n.id);
    }
    expect(made.length).toBe(60);
    const spots = made.map(where);
    let closest = Infinity;
    for (let i = 0; i < spots.length; i++) {
      for (let j = i + 1; j < spots.length; j++) closest = Math.min(closest, Math.hypot(spots[i].x - spots[j].x, spots[i].z - spots[j].z));
      // not inside a building, nor on a spot nobody could stand
      expect(sim.walkable(spots[i].x, spots[i].z)).toBe(true);
      for (const b of sim.growth.buildings) expect(pointRectDist(b, spots[i].x, spots[i].z)).toBeGreaterThan(0.3);
    }
    expect(closest).toBeGreaterThanOrEqual(STAND_APART - 1e-6);
    // however many are made, a stretch of street takes only so many: the rest stand further along
    const squares = new Map<string, number>();
    for (const s of spots) squares.set(`${Math.floor(s.x / STAND_AREA)},${Math.floor(s.z / STAND_AREA)}`, (squares.get(`${Math.floor(s.x / STAND_AREA)},${Math.floor(s.z / STAND_AREA)}`) ?? 0) + 1);
    expect(Math.max(...squares.values())).toBeLessThanOrEqual(STAND_CROWD);
    expect(Math.max(...spots.map((s) => Math.hypot(s.x - c.x, s.z - c.z)))).toBeGreaterThan(20); // (they did spread out)
    checkNpcs(sim);
  });

  it('a possessed citizen who is let go stands on a free spot, not on top of the others', () => {
    const [a, b, d] = sim.npcs.npcs.filter((n) => n.phase === 'outside' && !n.controlled && n.stand).slice(0, 3);
    const spot = { x: a.stand!.x, z: a.stand!.z };
    for (const n of [b, d]) {
      expect(sim.npcs.possess(n.id)).toBe(true);
      sim.npcs.steer(n.id, spot.x, spot.z, 0, false); // (both put right where somebody is already standing)
    }
    expect(sim.npcs.release(b.id)).toBe(true);
    expect(sim.npcs.release(d.id)).toBe(true);
    const spots = [a.id, b.id, d.id].map(where);
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) expect(Math.hypot(spots[i].x - spots[j].x, spots[i].z - spots[j].z)).toBeGreaterThanOrEqual(STAND_APART - 1e-6);
  });
});
