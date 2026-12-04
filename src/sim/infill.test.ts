import { describe, expect, it } from 'vitest';
import { themes } from '../themes';
import { distToSegment, pointRectDist } from './geom';
import { CityGrowth } from './growth';
import { CELL, generateInfill } from './infill';
import { roadWidth } from './roads';
import { generateTerrain, isLand } from './terrain';

for (const theme of themes) {
  describe(`infill: ${theme.id}`, () => {
    const seed = 'fill';
    const terrain = generateTerrain(theme.terrain, seed);
    const growth = new CityGrowth(terrain, theme, seed);
    growth.step(40);
    const city = growth.city;
    const infill = generateInfill(terrain, city, theme, seed);
    const lots = city.lots.filter((l) => !l.dead);

    it('is deterministic', () => {
      expect(generateInfill(terrain, city, theme, seed)).toEqual(infill);
    });

    it('fills gaps in the city, with all three kinds of ground where the city is dense', () => {
      expect(infill.cells.length).toBeGreaterThan(20);
      expect(infill.props.length).toBeGreaterThan(10);
      if (theme.roads.style === 'grid') for (const kind of ['park', 'plaza', 'parking'] as const) expect(infill.gaps[kind], kind).toBeGreaterThan(0);
    });

    it('never covers a road, its sidewalk, a plot or the water', () => {
      const { nodes, edges } = city.roads;
      const bad: string[] = [];
      for (const c of infill.cells) {
        if (!isLand(terrain, c.x, c.z)) bad.push('in water');
        for (const l of lots) if (Math.abs(l.x - c.x) < 60 && Math.abs(l.z - c.z) < 60 && pointRectDist(l, c.x, c.z) < 0.5) bad.push(`on lot ${l.id}`);
        for (const e of edges) {
          const A = nodes[e.a];
          const B = nodes[e.b];
          if (Math.abs(c.x - A.x) > 200 && Math.abs(c.x - B.x) > 200) continue;
          // the cell's centre is at least a sidewalk clear of the road edge (allowing for the cell's own size)
          if (distToSegment(c.x, c.z, A.x, A.z, B.x, B.z) < roadWidth(theme.roads, e) / 2 + theme.streetscape.sidewalkWidth - CELL * 0.35) bad.push(`on road edge`);
        }
      }
      expect(bad.slice(0, 5)).toEqual([]);
    }, 60000);

    it('puts every prop on the ground it decorates, and parks cars in bays that do not overlap', () => {
      // the lattice is turned with the street grid, so look for a cell centre nearby
      const bucket = (x: number, z: number) => `${Math.floor(x / 16)},${Math.floor(z / 16)}`;
      const filled = new Map<string, { x: number; z: number }[]>();
      for (const c of infill.cells) {
        const k = bucket(c.x, c.z);
        (filled.get(k) ?? filled.set(k, []).get(k)!).push(c);
      }
      const near = (x: number, z: number) => {
        for (let dx = -1; dx <= 1; dx++)
          for (let dz = -1; dz <= 1; dz++) if ((filled.get(bucket(x + dx * 16, z + dz * 16)) ?? []).some((c) => Math.hypot(c.x - x, c.z - z) <= CELL * 0.75)) return true;
        return false;
      };
      for (const p of infill.props) expect(near(p.x, p.z), `${p.kind} at ${p.x.toFixed(0)},${p.z.toFixed(0)} is off the filled ground`).toBe(true);
      const cars = infill.props.filter((p) => p.kind === 'parked');
      for (let i = 0; i < cars.length; i++)
        for (let j = i + 1; j < cars.length; j++) if (Math.abs(cars[i].x - cars[j].x) < 5 && Math.abs(cars[i].z - cars[j].z) < 5) expect(Math.hypot(cars[i].x - cars[j].x, cars[i].z - cars[j].z)).toBeGreaterThan(2.6);
      if (theme.roads.style === 'grid') expect(cars.length).toBeGreaterThan(0);
    });

    it('leaves open countryside alone: no gap larger than the limit is filled', () => {
      // group the cells into contiguous gaps; none is bigger than a city block's worth
      const key = (x: number, z: number) => `${Math.round(x / CELL)},${Math.round(z / CELL)}`;
      const byKey = new Map(infill.cells.map((c, i) => [key(c.x, c.z), i]));
      const seen = new Set<number>();
      for (let s = 0; s < infill.cells.length; s++) {
        if (seen.has(s)) continue;
        let n = 0;
        for (const stack = [s]; stack.length; ) {
          const i = stack.pop()!;
          if (seen.has(i)) continue;
          seen.add(i);
          n++;
          const c = infill.cells[i];
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const j = byKey.get(key(c.x + dx * CELL, c.z + dz * CELL));
            if (j !== undefined) stack.push(j);
          }
        }
        expect(n).toBeLessThan(2500); // adjacent gaps may touch corner to corner, but nothing like a whole district
      }
    });
  });
}
