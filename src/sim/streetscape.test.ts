import { describe, expect, it } from 'vitest';
import { themes } from '../themes';
import { distToSegment, pointRectDist } from './geom';
import { CityGrowth } from './growth';
import { roadWidth } from './roads';
import { generateStreetscape, junctionRadius } from './streetscape';
import { generateTerrain, isLand } from './terrain';

for (const theme of themes) {
  describe(`streetscape: ${theme.id}`, () => {
    const seed = 'street';
    const terrain = generateTerrain(theme.terrain, seed);
    const growth = new CityGrowth(terrain, theme, seed);
    growth.step(40); // a grown city: expansion has added roads, lots have been killed
    const city = growth.city;
    const props = generateStreetscape(terrain, city, theme, seed);
    const cfg = theme.streetscape;

    it('is deterministic', () => {
      expect(generateStreetscape(terrain, city, theme, seed)).toEqual(props);
      expect(generateStreetscape(terrain, city, theme, 'other')).not.toEqual(props);
    });

    it('places lights, trees (when configured) and the configured props, in plausible quantity', () => {
      const kinds = new Map<string, number>();
      for (const p of props) kinds.set(p.kind, (kinds.get(p.kind) ?? 0) + 1);
      let length = 0;
      for (const e of city.roads.edges) length += Math.hypot(city.roads.nodes[e.a].x - city.roads.nodes[e.b].x, city.roads.nodes[e.a].z - city.roads.nodes[e.b].z);
      expect(kinds.get('light') ?? 0).toBeGreaterThan((length / cfg.lightSpacing) * 0.3);
      expect(kinds.get('light') ?? 0).toBeLessThan((length / cfg.lightSpacing) * 1.2);
      if (cfg.treeSpacing > 0) expect(kinds.get('tree') ?? 0).toBeGreaterThan(20);
      else expect(kinds.has('tree')).toBe(false);
      const allowed = new Set<string>(['light', 'tree', ...cfg.props.map((p) => p.kind)]);
      for (const k of kinds.keys()) expect(allowed.has(k), `unexpected prop kind ${k}`).toBe(true);
      expect(kinds.size).toBeGreaterThanOrEqual(3);
    });

    it('never puts anything on a roadway, inside a lot, in the water, or at a junction', () => {
      const { nodes, edges } = city.roads;
      const pad = junctionRadius(city, theme);
      const live = city.lots.filter((l) => !l.dead);
      const bad: string[] = [];
      for (const p of props) {
        if (!isLand(terrain, p.x, p.z)) bad.push(`${p.kind}@${p.x.toFixed(0)},${p.z.toFixed(0)} in water`);
        for (const e of edges) {
          const A = nodes[e.a];
          const B = nodes[e.b];
          if (Math.abs(p.x - A.x) > 200 && Math.abs(p.x - B.x) > 200) continue;
          if (distToSegment(p.x, p.z, A.x, A.z, B.x, B.z) < roadWidth(theme.roads, e) / 2 + 0.2) bad.push(`${p.kind}#${p.edge} on road`);
        }
        for (const l of live) if (Math.abs(l.x - p.x) < 40 && Math.abs(l.z - p.z) < 40 && pointRectDist(l, p.x, p.z) < 0.2) bad.push(`${p.kind}#${p.edge} in lot ${l.id}`);
        nodes.forEach((n, ni) => {
          if (Math.hypot(n.x - p.x, n.z - p.z) < pad[ni] + 0.9) bad.push(`${p.kind}#${p.edge} at junction ${ni}`);
        });
      }
      expect(bad.slice(0, 10)).toEqual([]);
    }, 60000);

    it('spaces lights along each side of a road', () => {
      const bySide = new Map<string, { x: number; z: number }[]>();
      for (const p of props) {
        if (p.kind !== 'light') continue;
        const e = city.roads.edges[p.edge];
        const A = city.roads.nodes[e.a];
        const side = Math.sign((p.x - A.x) * -(city.roads.nodes[e.b].z - A.z) + (p.z - A.z) * (city.roads.nodes[e.b].x - A.x));
        const key = `${p.edge}:${side}`;
        if (!bySide.has(key)) bySide.set(key, []);
        bySide.get(key)!.push(p);
      }
      for (const [key, list] of bySide)
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++)
          expect(Math.hypot(list[i].x - list[j].x, list[i].z - list[j].z), key).toBeGreaterThanOrEqual(cfg.lightSpacing * 1.7);
    });

    it('faces props towards the road', () => {
      for (const p of props.slice(0, 200)) {
        const e = city.roads.edges[p.edge];
        const A = city.roads.nodes[e.a];
        const B = city.roads.nodes[e.b];
        const dx = Math.cos(p.angle);
        const dz = Math.sin(p.angle);
        // stepping in the facing direction gets closer to the road centre line
        const d0 = distToSegment(p.x, p.z, A.x, A.z, B.x, B.z);
        const d1 = distToSegment(p.x + dx, p.z + dz, A.x, A.z, B.x, B.z);
        expect(d1).toBeLessThan(d0);
      }
    });
  });
}
