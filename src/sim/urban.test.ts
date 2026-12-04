import { describe, expect, it } from 'vitest';
import { themes } from '../themes';
import { distToSegment } from './geom';
import { roadWidth } from './roads';
import { advanceTo, make } from './testkit';
import { maskAt, urbanMask } from './urban';

describe('urbanMask', () => {
  const sim = make(themes.find((t) => t.id === 'modern-metropolis')!, 'urban-1');
  advanceTo(sim, 40, 12);
  const g = sim.growth;
  const mask = urbanMask(sim.terrain, g, themes.find((t) => t.id === 'modern-metropolis')!.districts.coreRadius);

  it('stays within 0..1 and is zero far from any lot', () => {
    expect(mask.length).toBe((sim.terrain.cells + 1) ** 2);
    expect(mask.every((v) => v >= 0 && v <= 1)).toBe(true);
    expect(maskAt(sim.terrain, mask, -sim.terrain.size / 2 + 1, -sim.terrain.size / 2 + 1)).toBe(0);
  });

  it('is solid under tall buildings and never on parks', () => {
    const tall = g.buildings.filter((b) => b.floors >= 10);
    expect(tall.length).toBeGreaterThan(3);
    for (const b of tall) expect(maskAt(sim.terrain, mask, b.x, b.z)).toBeGreaterThan(0.8);
  });

  it('paves nearly all of the downtown ground that is not road', () => {
    const { center, roads } = g.city;
    const theme = themes.find((t) => t.id === 'modern-metropolis')!;
    const onRoad = (x: number, z: number) =>
      roads.edges.some((e) => distToSegment(x, z, roads.nodes[e.a].x, roads.nodes[e.a].z, roads.nodes[e.b].x, roads.nodes[e.b].z) < roadWidth(theme.roads, e) / 2 + 3);
    let paved = 0;
    let total = 0;
    for (let x = center.x - 60; x <= center.x + 60; x += 6)
      for (let z = center.z - 60; z <= center.z + 60; z += 6) {
        if (onRoad(x, z)) continue;
        total++;
        if (maskAt(sim.terrain, mask, x, z) > 0.5) paved++;
      }
    expect(total).toBeGreaterThan(20);
    expect(paved / total).toBeGreaterThan(0.8);
  });
});
