import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { MAX_FIRES, SPREAD_GAP } from './hazards';
import type { Simulation } from './simulation';
import { advanceTo, checkNpcs, make } from './testkit';

vi.setConfig({ testTimeout: 120000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;
const run = (sim: Simulation, seconds: number, dt = 0.5) => {
  for (let t = 0; t < seconds; t += dt) sim.hazards.step(dt);
};
const tall = (sim: Simulation, nth = 2) => sim.growth.buildings.filter((x) => x.state === 'complete' && !sim.growth.styleOf(x).landmark).sort((p, q) => q.floors - p.floors)[nth];

describe('fire', () => {
  it('a fire with fuel for long enough burns a building down (killing those inside) unless rain puts it out', () => {
    const sim = make(modern, 'fire');
    advanceTo(sim, 24, 9);
    const b = tall(sim);
    expect(b.floors).toBeGreaterThanOrEqual(16);
    const inside = sim.npcs.npcs.filter((n) => n.phase === 'inside' && n.at === b.id).length;
    const pop = sim.npcs.count;
    sim.hazards.ignite(b.x, b.z, b);
    expect(sim.hazards.fires[0].building).toBe(b.id);
    run(sim, 10);
    expect(sim.growth.building(b.id)).toBeDefined(); // still standing early on
    run(sim, 75);
    expect(sim.growth.building(b.id)).toBeUndefined();
    // (most of those inside die; a few get out into the street in time, as people do)
    expect(sim.npcs.count).toBeLessThanOrEqual(pop - Math.floor(inside * 0.5));
    expect(sim.npcs.count).toBeGreaterThan(pop - inside - 1);
    checkNpcs(sim);

    const wet = make(modern, 'fire-rain');
    advanceTo(wet, 24, 9);
    const c = tall(wet);
    wet.weather.set('storm');
    for (let i = 0; i < 40; i++) wet.weather.step(1);
    expect(wet.weather.rain).toBeGreaterThan(0.9);
    wet.hazards.ignite(c.x, c.z, c);
    run(wet, 45);
    expect(wet.growth.building(c.id)).toBeDefined(); // the rain beat it
    expect(wet.hazards.fires.length).toBe(0);
  });

  it('a small fire burns out by itself: embers, then nothing, and the building is left charred', () => {
    const sim = make(modern, 'embers');
    advanceTo(sim, 24, 9);
    const b = sim.growth.buildings.filter((x) => x.state === 'complete' && x.floors <= 2 && !sim.growth.styleOf(x).role).sort((p, q) => p.floors - q.floors)[0];
    sim.hazards.ignite(b.x, b.z, b);
    const f = sim.hazards.fires[0];
    expect(f.phase).toBe('burning');
    let sawEmbers = false;
    for (let t = 0; t < 80; t += 0.5) {
      sim.hazards.step(0.5);
      if (f.phase === 'embers') sawEmbers = true;
    }
    expect(sawEmbers).toBe(true);
    expect(sim.hazards.fires.length).toBe(0);
    const left = sim.growth.building(b.id);
    expect(left).toBeDefined();
    expect(left!.burnt ?? 0).toBeGreaterThan(0.3); // charred
    expect(left!.condition).toBeLessThan(0.8);
  });

  it('a fire only spreads to a building right beside it, slowly, and never beyond the cap', () => {
    const sim = make(modern, 'spread-fire');
    advanceTo(sim, 24, 9);
    const gap = (p: { x: number; z: number; w: number; d: number }, q: { x: number; z: number; w: number; d: number }) => Math.hypot(p.x - q.x, p.z - q.z) - (Math.hypot(p.w, p.d) + Math.hypot(q.w, q.d)) / 2;
    const all = [...sim.growth.buildings];
    const origin = tall(sim, 1);
    sim.hazards.ignite(origin.x, origin.z, origin);
    const caught = new Set<number>([origin.id]);
    let most = 0;
    let first = -1;
    for (let t = 0; t < 360; t += 0.5) {
      sim.hazards.step(0.5);
      for (const f of sim.hazards.fires)
        if (f.building >= 0 && !caught.has(f.building)) {
          caught.add(f.building);
          if (first < 0) first = t;
        }
      most = Math.max(most, sim.hazards.fires.length);
    }
    expect(most).toBeLessThanOrEqual(MAX_FIRES);
    expect(caught.size).toBeLessThan(10); // six minutes of a fire in a dense town, and it has not taken the district
    if (first >= 0) expect(first).toBeGreaterThan(10); // and not at once
    // every building that caught fire is joined to the first by a chain of buildings with walls almost touching
    const byId = new Map(all.map((x) => [x.id, x]));
    const seen = new Set<number>([origin.id]);
    const queue = [origin.id];
    while (queue.length) {
      const cur = byId.get(queue.pop()!)!;
      for (const id of caught)
        if (!seen.has(id) && gap(cur, byId.get(id)!) <= SPREAD_GAP + 0.01) {
          seen.add(id);
          queue.push(id);
        }
    }
    expect(seen.size).toBe(caught.size);
  });

  it('there is a cap on how many fires burn at once, even if a god sets many', () => {
    const sim = make(modern, 'cap');
    advanceTo(sim, 24, 9);
    for (const b of sim.growth.buildings.slice(0, 40)) sim.hazards.ignite(b.x, b.z, b);
    expect(sim.hazards.fires.length).toBeLessThanOrEqual(MAX_FIRES);
    expect(sim.hazards.fires.length).toBe(MAX_FIRES);
  });

  it('firefighters pouring water shrink a fire and put it out', () => {
    const sim = make(modern, 'douse');
    advanceTo(sim, 24, 9);
    const b = sim.growth.buildings.find((x) => x.state === 'complete' && x.floors >= 6 && !sim.growth.styleOf(x).landmark)!;
    const f = sim.hazards.ignite(b.x, b.z, b);
    run(sim, 8);
    const before = f.heat;
    expect(before).toBeGreaterThan(0.9);
    sim.hazards.douse(f.id, 0.6);
    run(sim, 1);
    expect(f.heat).toBeLessThan(before * 0.5);
    expect(sim.hazards.douse(f.id, 0.5)).toBe(true);
    expect(f.phase).toBe('embers');
    run(sim, 8);
    expect(sim.hazards.fires.length).toBe(0);
    expect(sim.growth.building(b.id)).toBeDefined(); // saved
  });
});
