import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { vehicleHit } from './blast';
import { BLOCKING, MAX_PITS, SMALL_PIT, SMALL_PIT_LIFE } from './hazards';
import type { Building } from './growth';
import type { Simulation } from './simulation';
import { PAVED, surfaceAt, surfaceMix, type Surface } from './surface';
import { advanceTo, make } from './testkit';
import { heightAt } from './terrain';

vi.setConfig({ testTimeout: 300000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;
const town = (seed: string) => {
  const sim = make(modern, seed);
  advanceTo(sim, 30, 9);
  return sim;
};
/** A spot of bare land away from buildings and roads. */
const openGround = (sim: Simulation): { x: number; z: number } => {
  const t = sim.terrain;
  for (let r = 300; r < 700; r += 20)
    for (let a = 0; a < 6.28; a += 0.3) {
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      if (heightAt(t, x, z) > t.waterLevel + 0.05 * t.maxHeight && !sim.growth.buildings.some((b) => Math.hypot(b.x - x, b.z - z) < 40)) return { x, z };
    }
  throw new Error('no open ground');
};
const paved = { onRoad: (x: number) => x > 0, lift: (x: number, z: number) => (z > 0 && x <= 0 ? 0.5 : 0) };

describe('what the ground is made of', () => {
  it('water below the sea, the road is asphalt, the sidewalk is concrete, and bare land is grass, sand, dirt or rock by where it is', () => {
    const sim = make(modern, 'surface');
    const t = sim.terrain;
    const sea = (() => {
      for (let i = 0; i < 500; i++) {
        const x = (i * 37) % 700 - 350;
        const z = (i * 91) % 700 - 350;
        if (heightAt(t, x, z) < t.waterLevel - 0.5) return { x, z };
      }
      return null;
    })();
    if (sea) expect(surfaceAt(t, null, sea.x, sea.z)).toBe('water');
    const land = openGround(sim);
    const seen = new Set<Surface>();
    for (let i = 0; i < 400; i++) seen.add(surfaceAt(t, null, land.x + i * 7, land.z - i * 5));
    expect(seen.has('grass')).toBe(true);
    // paving wins over the ground under it
    expect(surfaceAt(t, paved, 50, -20)).toBe('asphalt');
    expect(surfaceAt(t, paved, -50, 20)).toBe('concrete');
    expect(PAVED.has('asphalt') && PAVED.has('concrete') && !PAVED.has('grass')).toBe(true);
    // worked earth is dirt
    t.earth = new Float32Array((t.cells + 1) ** 2).fill(1);
    expect(surfaceAt(t, null, land.x, land.z)).toBe('dirt');
    // a blast on a kerb covers more than one thing, the one under its middle most of all
    const mix = surfaceMix(t, paved, 0.5, -20, 4);
    expect(mix.length).toBe(8);
    expect(new Set(mix).size).toBeGreaterThan(1);
    expect(mix.filter((s) => s === mix[0]).length).toBeGreaterThanOrEqual(2);
  });
});

describe('what an explosion on the ground throws up', () => {
  it('debris and dust follow the surface (a mix where it covers more than one), water throws spray and nothing solid', () => {
    const sim = town('pits-effects');
    const run = (surfaces: Surface[]) => {
      sim.collapses.surfaces = () => surfaces;
      sim.collapses.effects.length = 0;
      sim.collapses.groundBlast(0, 0, 0, 3.5);
      return sim.collapses.effects.splice(0);
    };
    const road = run(['asphalt', 'asphalt', 'concrete']);
    const kinds = road.map((e) => e.kind);
    expect(kinds).toContain('debris');
    expect(kinds).toContain('dust');
    expect(road.find((e) => e.kind === 'debris')!.surfaces).toEqual(['asphalt', 'asphalt', 'concrete']);
    expect(road.find((e) => e.kind === 'dust')!.surfaces).toBeDefined();
    const sea = run(['water', 'water', 'water']);
    expect(sea.map((e) => e.kind)).toContain('splash');
    expect(sea.some((e) => e.kind === 'debris' || e.kind === 'frags')).toBe(false);
    // a river bank: spray and some solid bits from the dry part only
    const bank = run(['water', 'sand', 'sand']);
    expect(bank.map((e) => e.kind)).toContain('splash');
    expect(bank.find((e) => e.kind === 'debris')!.surfaces).toEqual(['sand', 'sand']);
  });
});

describe('the holes explosions leave', () => {
  it('a bigger blast digs a bigger and deeper hole; in the road it is drawn on the paving (the terrain is left), in grass the terrain itself is dug and burnt', () => {
    const sim = town('pits-dig');
    const g = openGround(sim);
    const small = sim.hazards.addPit(g.x, g.z, 2, 0.4, ['grass']);
    const h1 = heightAt(sim.terrain, g.x + 40, g.z);
    const big = sim.hazards.addPit(g.x + 40, g.z, 7, 1, ['grass']);
    expect(big.radius).toBeGreaterThan(small.radius);
    expect(big.depth).toBeGreaterThan(small.depth);
    // dug: the middle is lower than the edge was; the grass round it is burnt and the hole is bare earth
    expect(heightAt(sim.terrain, big.x, big.z)).toBeLessThan(h1 - 0.25);
    const n = sim.terrain.cells + 1;
    const i = Math.round((big.x) / sim.terrain.cellSize + sim.terrain.cells / 2);
    const j = Math.round((big.z) / sim.terrain.cellSize + sim.terrain.cells / 2);
    expect(sim.terrain.char![j * n + i]).toBeGreaterThan(0.8);
    expect(sim.terrain.earth![j * n + i]).toBeGreaterThan(0.8);
    // on a road: a pit, but the ground under the paving is not touched
    const x = g.x - 60;
    const h0 = heightAt(sim.terrain, x, g.z);
    const road = sim.hazards.addPit(x, g.z, 3.5, 0.9, ['asphalt', 'asphalt', 'concrete']);
    expect(road.paved).toBe(true);
    expect(road.surface).toBe('asphalt');
    expect(heightAt(sim.terrain, x, g.z)).toBeCloseTo(h0, 6);
  });

  it('holes that overlap run together, there is a limit on how many, and small marks fade away while big craters stay', () => {
    const sim = town('pits-limit');
    const hz = sim.hazards;
    const a = hz.addPit(500, 500, 3, 0.8, ['asphalt']);
    const r = a.radius;
    const merged = hz.addPit(500.4, 500.2, 3, 0.8, ['asphalt']);
    expect(merged).toBe(a);
    expect(hz.pits.length).toBe(1);
    expect(a.radius).toBeGreaterThan(r);
    for (let i = 0; i < MAX_PITS + 20; i++) hz.addPit(-500 + i * 12, 600, 2 + (i % 3), 0.7, ['concrete']);
    expect(hz.pits.length).toBeLessThanOrEqual(MAX_PITS);
    // a small mark and a big one: only the small one fades
    const sim2 = town('pits-fade');
    const tiny = sim2.hazards.addPit(300, 300, 1.2, 0.3, ['asphalt']);
    const huge = sim2.hazards.addPit(360, 300, 4.5, 1, ['asphalt']);
    expect(tiny.radius).toBeLessThan(SMALL_PIT);
    for (let t = 0; t < SMALL_PIT_LIFE + 60; t += 30) sim2.hazards.step(30);
    expect(sim2.hazards.pits).not.toContain(tiny);
    expect(sim2.hazards.pits).toContain(huge);
  });

  it('a big hole is in the way for the traffic and a small one is not', () => {
    const sim = town('pits-block');
    sim.hazards.addPit(100, 100, 1.6, 0.4, ['asphalt']);
    expect(sim.hazards.pitBlockers().length).toBe(0);
    const big = sim.hazards.addPit(200, 100, 4, 1, ['asphalt']);
    expect(big.radius).toBeGreaterThanOrEqual(BLOCKING);
    const blockers = sim.hazards.pitBlockers();
    expect(blockers.length).toBe(1);
    expect(blockers[0].hx).toBeGreaterThan(1.3);
    expect(Math.hypot(blockers[0].x - 200, blockers[0].z - 100)).toBeLessThan(0.01);
  });
});

describe('a rocket that hits a high floor', () => {
  const tall = (sim: Simulation): Building => sim.growth.buildings.filter((b) => b.state === 'complete' && b.floors >= 12 && !sim.growth.styleOf(b).landmark && Math.min(b.w, b.d) >= 10).sort((p, q) => p.floors - q.floors)[0];
  const face = (b: Building, h: number) => {
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    return { at: { x: b.x + (b.w / 2) * c, y: b.groundY + h, z: b.z + (b.w / 2) * s }, n: { x: c, y: 0, z: s } };
  };

  it('leaves no hole in the ground and does not hurt the people or cars in the street below; a hit at the foot of the wall scars the ground there', () => {
    const sim = town('pits-high');
    sim.collapses.surfaces = () => ['asphalt', 'asphalt', 'concrete'];
    const b = tall(sim);
    expect(b).toBeDefined();
    const high = face(b, 9 * 3.4);
    sim.collapses.rocket(b, high.at, high.n, 4);
    expect(sim.hazards.pits.length).toBe(0);
    const low = face(b, 1);
    sim.collapses.rocket(b, low.at, low.n, 4);
    expect(sim.hazards.pits.length).toBe(1);
    expect(sim.hazards.pits[0].radius).toBeLessThan(2.4); // (a pothole, not a crater)
    // the distance to a car in the street below a high hit is the true distance, not the distance across the ground
    const near = { radius: 17, power: 1 };
    const groundHit = vehicleHit('sedan', 3, 0, 0.9, near, () => 0.5);
    const highHit = vehicleHit('sedan', 3, 0, 0.9 - 30, near, () => 0.5);
    expect(groundHit.kind).toBe('thrown');
    expect(highHit.kind).toBe('none');
    const midHit = vehicleHit('sedan', 3, 0, 0.9 - 8, near, () => 0.5);
    expect(Math.hypot(midHit.v.x, midHit.v.z)).toBeLessThan(Math.hypot(groundHit.v.x, groundHit.v.z));
  });

  it('people in the street below a hit on a high floor are not flung as if it were at their feet; the same hit at the ground reaches them', () => {
    const sim = town('pits-people');
    const out = sim.npcs.npcs.map((n) => ({ n, w: sim.npcs.whereabouts(n) })).filter((p) => p.w.outdoors);
    expect(out.length).toBeGreaterThan(20);
    const c = out[0].w;
    const g = (x: number, z: number) => sim.collapses.debris.ground(x, z);
    sim.npcs.bodies.length = 0;
    sim.collapses.blastPeople(c.x, g(c.x, c.z) + 28, c.z, 17, 1, 'killed by a rocket');
    expect(sim.npcs.bodies.length).toBe(0);
    sim.collapses.blastPeople(c.x, g(c.x, c.z) + 1.2, c.z, 17, 1, 'killed by a rocket');
    expect(sim.npcs.bodies.length).toBeGreaterThan(0);
  });
});
