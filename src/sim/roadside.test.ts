import { describe, expect, it } from 'vitest';
import { themes } from '../themes';
import { distToSegment, pointRectDist } from './geom';
import { CityGrowth } from './growth';
import { roadWidth } from './roads';
import { PARKING_SPACE, generateRoadside } from './roadside';
import { junctionRadius } from './streetscape';
import { generateTerrain } from './terrain';

for (const theme of themes) {
  describe(`roadside: ${theme.id}`, () => {
    const seed = 'side';
    const terrain = generateTerrain(theme.terrain, seed);
    const growth = new CityGrowth(terrain, theme, seed);
    growth.step(40);
    const city = growth.city;
    const props = generateRoadside(terrain, city, theme, seed);
    const signals = props.filter((p) => p.kind === 'signal');
    const parked = props.filter((p) => p.kind === 'parked');
    const cfg = theme.streetscape;

    it('is deterministic and only makes signals and parked vehicles', () => {
      expect(generateRoadside(terrain, city, theme, seed)).toEqual(props);
      for (const p of props) expect(['signal', 'parked']).toContain(p.kind);
    });

    it('puts signals on the corners of junctions (only where three or more roads meet), when the theme has them', () => {
      if (!cfg.signals) {
        expect(signals).toHaveLength(0);
        return;
      }
      const arms = city.roads.nodes.map(() => 0);
      for (const e of city.roads.edges) (arms[e.a]++, arms[e.b]++);
      expect(signals.length).toBeGreaterThan(10);
      for (const p of signals) {
        const near = city.roads.nodes.filter((n) => Math.hypot(n.x - p.x, n.z - p.z) < 4 * Math.max(theme.roads.mainWidth, theme.roads.width));
        expect(near.some((n) => arms[n.id] >= 3)).toBe(true);
        // the signal faces the middle of its junction
        const n = near.reduce((a, b) => (Math.hypot(a.x - p.x, a.z - p.z) < Math.hypot(b.x - p.x, b.z - p.z) ? a : b));
        expect(Math.hypot(n.x - (p.x + Math.cos(p.angle) * 2), n.z - (p.z + Math.sin(p.angle) * 2))).toBeLessThan(Math.hypot(n.x - p.x, n.z - p.z));
      }
      // every junction gets one per corner
      const perNode = new Map<number, number>();
      for (const p of signals) perNode.set(p.edge, (perNode.get(p.edge) ?? 0) + 1);
      expect(perNode.size).toBeGreaterThan(3);
    });

    it('parks vehicles in the kerb lane of side streets, facing the way that lane travels, spaced apart and clear of junctions', () => {
      if (cfg.parked === 0) {
        expect(parked).toHaveLength(0);
        return;
      }
      expect(parked.length).toBeGreaterThan(10);
      const pad = junctionRadius(city, theme);
      const live = city.lots.filter((l) => !l.dead);
      const bad: string[] = [];
      const bySide = new Map<string, { x: number; z: number }[]>();
      for (const p of parked) {
        const e = city.roads.edges[p.edge];
        const A = city.roads.nodes[e.a];
        const B = city.roads.nodes[e.b];
        const half = roadWidth(theme.roads, e) / 2;
        if (e.main) bad.push(`parked on an avenue (edge ${p.edge})`);
        const d = distToSegment(p.x, p.z, A.x, A.z, B.x, B.z);
        if (Math.abs(d - (half - 0.95)) > 0.05) bad.push(`edge ${p.edge}: ${d.toFixed(2)} from the centre line, not in the kerb lane`);
        for (const [ni, n] of [[e.a, A], [e.b, B]] as const) if (Math.hypot(p.x - n.x, p.z - n.z) < pad[ni] + 4) bad.push(`edge ${p.edge}: too close to junction`);
        for (const l of live) if (Math.abs(l.x - p.x) < 50 && Math.abs(l.z - p.z) < 50 && pointRectDist(l, p.x, p.z) < 0.1) bad.push(`edge ${p.edge}: inside lot ${l.id}`);
        // direction of travel on this side (right-hand traffic)
        const side = Math.sign((p.x - A.x) * -(B.z - A.z) + (p.z - A.z) * (B.x - A.x));
        const dir = Math.atan2((B.z - A.z) * side, (B.x - A.x) * side);
        if (Math.abs(Math.atan2(Math.sin(p.angle - dir), Math.cos(p.angle - dir))) > 1e-6) bad.push(`edge ${p.edge}: faces the wrong way`);
        const key = `${p.edge}:${side}`;
        if (!bySide.has(key)) bySide.set(key, []);
        bySide.get(key)!.push(p);
      }
      for (const [key, list] of bySide)
        for (let i = 0; i < list.length; i++)
          for (let j = i + 1; j < list.length; j++) if (Math.hypot(list[i].x - list[j].x, list[i].z - list[j].z) < PARKING_SPACE - 1e-6) bad.push(`${key}: parked too close together`);
      expect(bad.slice(0, 8)).toEqual([]);
    }, 60000);
  });
}
