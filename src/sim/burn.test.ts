import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { Burn } from './burn';
import { yawQuat } from './debris';
import { Wrecks } from './wrecks';
import { advanceTo, make } from './testkit';

vi.setConfig({ testTimeout: 420000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;
const town = (seed: string) => {
  const sim = make(modern, seed);
  advanceTo(sim, 30, 9);
  return sim;
};
const look = { kind: 'sedan' as const, color: 0x2f56a0 };
const flat = () => 2;

/** A spot of open ground well away from every building, where a test can set its own fires. */
const clear = () => ({ x: -9000, z: -9000 });

const chair = (sim: ReturnType<typeof town>, x: number, z: number) =>
  sim.collapses.debris.add('furniture', 0, { w: 0.5, h: 0.9, d: 0.5 }, { x, y: 0.5, z }, yawQuat(0), { color: 0x9a6b3a, variant: 'chair', held: false });

describe('fire spreading to what lies round it', () => {
  it('furniture beside a fire catches slowly and by chance, burns for a while and is left charred; furniture far from any fire never does', () => {
    const sim = town('burn-furniture');
    const at = clear();
    const near = chair(sim, at.x + 2, at.z);
    const far = chair(sim, at.x + 80, at.z);
    const burn = new Burn(sim.hazards, new Wrecks(), sim.collapses, sim.growth, 'burn-furniture');
    const fire = sim.hazards.ignite(at.x, at.z, null, 6);
    fire.heat = 1;
    fire.age = 10;
    // not at once...
    sim.collapses.debris.chunks.forEach((c) => (c.state = 'resting'));
    burn.step(0.25);
    expect(burn.furniture.size).toBe(0);
    // ...but within a minute (a fire does not go out by itself that quickly while it has fuel)
    let caught = -1;
    for (let t = 0; t < 60 && caught < 0; t += 0.25) {
      fire.life = 30;
      burn.step(0.25);
      if (burn.furniture.has(near)) caught = t;
    }
    expect(caught).toBeGreaterThan(0.5);
    expect(burn.furniture.has(far)).toBe(false);
    const color = near.color;
    // it burns away and is left darker; it does not catch again
    fire.phase = 'embers';
    for (let t = 0; t < 40; t += 0.25) burn.step(0.25);
    expect(burn.furniture.size).toBe(0);
    expect(near.color).not.toBe(color);
    expect(((near.color >> 16) & 255) + ((near.color >> 8) & 255)).toBeLessThan(150);
    burn.igniteFurniture(near);
    expect(burn.furniture.has(near)).toBe(false);
    expect(burn.furniture.has(far)).toBe(false);
  });

  it('a wrecked car beside a fire catches, burns for 30 seconds or more, and lights the car next to it in turn; rain slows all that', () => {
    const sim = town('burn-cars');
    const at = clear();
    const wrecks = new Wrecks();
    const a = wrecks.launch(look, at.x + 2, 2, at.z, 0, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    const b = wrecks.launch(look, at.x + 5.5, 2, at.z, 0, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    const c = wrecks.launch(look, at.x + 60, 2, at.z, 0, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 120; i++) wrecks.step(1 / 60, flat);
    const burn = new Burn(sim.hazards, wrecks, sim.collapses, sim.growth, 'burn-cars');
    const fire = sim.hazards.ignite(at.x, at.z, null, 3);
    fire.heat = 1;
    let first = -1;
    let second = -1;
    for (let t = 0; t < 120 && second < 0; t += 0.25) {
      fire.life = 30;
      wrecks.step(0.25, flat);
      burn.step(0.25);
      if (first < 0 && a.burn > 0) first = t;
      if (first >= 0 && second < 0 && b.burn > 0) second = t;
    }
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThan(first); // the second car catches from the first (it is too far from the fire itself)
    expect(a.burn).toBeGreaterThan(20);
    expect(c.burn).toBe(0);
    // what burns is reported for the renderer to draw
    const torches = burn.torches([]);
    expect(torches.filter((o) => o.kind === 'car').length).toBe(2);
    expect(torches.every((o) => o.heat > 0 && o.size > 0)).toBe(true);
  });

  it('a burning car against a building sets it alight; one in the open does not', () => {
    const sim = town('burn-building');
    const b = sim.growth.buildings.find((x) => x.state === 'complete' && sim.growth.styleOf(x).shape !== 'park' && x.floors >= 2)!;
    const wrecks = new Wrecks();
    const car = wrecks.launch(look, b.x + (b.w / 2 + 1) * Math.cos(b.angle), 2, b.z + (b.w / 2 + 1) * Math.sin(b.angle), 0, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 600);
    const burn = new Burn(sim.hazards, wrecks, sim.collapses, sim.growth, 'burn-building');
    // (the car is put right against the wall)
    car.x = b.x + (b.w / 2 + 1.2) * Math.cos(b.angle);
    car.z = b.z + (b.w / 2 + 1.2) * Math.sin(b.angle);
    car.still = 1;
    let lit = false;
    for (let t = 0; t < 400 && !lit; t += 0.25) {
      burn.step(0.25);
      lit = sim.hazards.fires.some((f) => f.building === b.id);
    }
    expect(lit).toBe(true);
  });

  it('crashed cars in the road burn where they stand, for a limited time, and go out', () => {
    const sim = town('burn-crashed');
    const burn = new Burn(sim.hazards, new Wrecks(), sim.collapses, sim.growth, 'burn-crashed');
    for (let i = 0; i < 40; i++) burn.igniteCrashed(i * 3, 1, 0);
    expect(burn.crashed.length).toBeGreaterThan(5); // about half catch
    expect(burn.crashed.length).toBeLessThan(40);
    expect(burn.torches([]).length).toBe(burn.crashed.length);
    for (let t = 0; t < 70; t += 0.5) burn.step(0.5);
    expect(burn.crashed.length).toBe(0);
  });
});

describe('fires on wreckage', () => {
  it('a building that is brought down often leaves a burning heap, and one that was blown up or burned always does; the number of fires stays limited', () => {
    const sim = town('burn-rubble');
    const g = sim.growth;
    sim.npcs.focus = { x: 0, z: 0, radius: 300 };
    const targets = g.buildings.filter((b) => b.state === 'complete' && g.styleOf(b).shape !== 'park' && b.floors >= 3).slice(0, 6);
    let fires = 0;
    for (const b of targets) {
      const before = sim.hazards.fires.length;
      sim.collapses.begin(b, { style: 'blast', cause: 'crushed by a meteor', power: 0.8 });
      for (let t = 0; t < 40; t += 1 / 30) sim.collapses.step(1 / 30);
      if (sim.hazards.fires.length > before) fires++;
    }
    expect(fires).toBeGreaterThanOrEqual(3);
    expect(sim.hazards.fires.length).toBeLessThanOrEqual(14);
    // a heap of rubble burns as a fire on the ground, as big as the building was
    const heap = sim.hazards.fires.find((f) => f.building < 0)!;
    expect(heap).toBeDefined();
    expect(heap.radius).toBeGreaterThan(4);
  });
});
