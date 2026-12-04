import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { carveCrater, craterDepth, craterRadius, survives, type Impact } from './crater';
import { generateTerrain, heightAt } from './terrain';
import { advanceTo, make } from './testkit';

vi.setConfig({ testTimeout: 120000, hookTimeout: 120000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

describe('a meteor crater in the ground', () => {
  it('digs a bowl with a low rim, scorches beyond it, leaves faraway ground alone, and tells the renderer what changed', () => {
    const t = generateTerrain(modern.terrain, 'crater', 128, 4);
    const x = 20;
    const z = -10;
    const radius = craterRadius(30);
    const depth = craterDepth(radius);
    const before = Float32Array.from(t.heights);
    const was = heightAt(t, x, z);
    const v0 = t.version;
    carveCrater(t, x, z, radius);
    expect(t.version).toBeGreaterThan(v0);
    expect(t.dirty).not.toBeNull();
    // the middle is dug down by about the depth (never below the sea floor)
    const mid = heightAt(t, x, z);
    expect(was - mid).toBeGreaterThan(depth * 0.5);
    expect(was - mid).toBeLessThanOrEqual(depth + 1e-3);
    // a rim of thrown-up earth stands above where the ground was, at about 1.25 radii
    let rim = 0;
    const n = t.cells + 1;
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const d = Math.hypot((i - t.cells / 2) * t.cellSize - x, (j - t.cells / 2) * t.cellSize - z);
        const k = j * n + i;
        if (d > radius * 2.05) expect(t.heights[k]).toBe(before[k]); // untouched beyond the scorch
        if (d > radius * 1.02 && d < radius * 1.5) rim = Math.max(rim, t.heights[k] - before[k]);
        expect(t.heights[k]).toBeGreaterThanOrEqual(0);
      }
    expect(rim).toBeGreaterThan(0);
    expect(rim).toBeLessThan(depth * 0.25);
    // scorched at the middle and through the rim, fading out beyond
    const char = t.char!;
    const at = (px: number, pz: number) => char[Math.round(pz / t.cellSize + t.cells / 2) * n + Math.round(px / t.cellSize + t.cells / 2)];
    expect(at(x, z)).toBeGreaterThan(0.95);
    expect(at(x + radius * 1.2, z)).toBeGreaterThan(0.3);
    expect(at(x + radius * 2.5, z)).toBe(0);
  });

  it('flattens everything in the crater and on its rim, thins trees out beyond it (more than the street furniture), and spares the far', () => {
    const hit: Impact[] = [{ x: 0, z: 0, radius: 20 }];
    let trees = 0;
    let furniture = 0;
    let nearTrees = 0;
    const total = 400;
    for (let k = 0; k < total; k++) {
      const a = k * 2.399;
      const r = 20 * (1.5 + 0.9 * (k / total)); // out from the edge of the rim to well past the trees' reach
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      if (survives(hit, x, z, true)) trees++;
      if (survives(hit, x, z, false)) furniture++;
      if (r < 20 * 1.9 && survives(hit, x, z, true)) nearTrees++;
    }
    for (let k = 0; k < 60; k++) expect(survives(hit, Math.cos(k) * 29, Math.sin(k) * 29, k % 2 === 0)).toBe(false); // within 1.5 radii
    expect(trees).toBeLessThan(total); // some are gone
    expect(trees).toBeGreaterThan(total * 0.3); // and some are left
    expect(furniture).toBeGreaterThan(trees); // street furniture is spared further in
    expect(nearTrees).toBeLessThan(trees * 0.5); // the nearer ones go first
    expect(survives(hit, 300, 0, true)).toBe(true);
    expect(survives([], 0, 0, true)).toBe(true);
    // the same trees survive every time
    expect(survives(hit, 33.3, 21.7, true)).toBe(survives(hit, 33.3, 21.7, true));
  });

  it('a meteor digs out the real ground, clears the trees and the lots in the crater, and tells the renderer to rebuild', () => {
    const sim = make(modern, 'crater-sim');
    advanceTo(sim, 24, 9);
    const g = sim.growth;
    const target = g.buildings[Math.floor(g.buildings.length / 2)];
    const radius = craterRadius(30);
    const before = heightAt(sim.terrain, target.x, target.z);
    const treesBefore = g.city.treeCleared.reduce((s, v) => s + v, 0);
    const lotsBefore = g.city.lots.filter((l) => l.dead).length;
    const version = g.city.version;
    const terrainVersion = sim.terrain.version;
    sim.hazards.meteor(target.x, target.z);
    for (let t = 0; t < 4; t += 0.5) sim.step(0.5 / 720);
    expect(sim.hazards.meteors.length).toBe(0);
    expect(g.impacts.length).toBe(1);
    expect(g.impacts[0].radius).toBeCloseTo(radius, 6);
    expect(heightAt(sim.terrain, target.x, target.z)).toBeLessThan(before - 0.5);
    expect(sim.terrain.version).toBeGreaterThan(terrainVersion);
    expect(g.city.version).toBeGreaterThan(version); // the renderer rebuilds the roads, lots and street from it
    expect(g.city.treeCleared.reduce((s, v) => s + v, 0)).toBeGreaterThanOrEqual(treesBefore);
    // no terrain tree is left standing in the crater, and every lot dug out is dead for good
    g.city.trees.forEach((tr, i) => {
      if (Math.hypot(tr.x - target.x, tr.z - target.z) <= radius * 1.5) expect(g.city.treeCleared[i]).toBe(1);
    });
    const dug = g.city.lots.filter((l) => l.dead).length - lotsBefore;
    expect(dug).toBeGreaterThan(0);
    // the town carries on, and nothing is built in the crater
    advanceTo(sim, 40, 9);
    for (const b of g.buildings) expect(g.city.lots[b.lot].dead).toBeFalsy();
  });
});
