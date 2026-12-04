import { describe, expect, it } from 'vitest';
import { themes } from '../themes';
import { distToSegment, pointRectDist } from './geom';
import { CityGrowth } from './growth';
import { generateBeach } from './beach';
import { roadWidth } from './roads';
import { generateTerrain, heightAt } from './terrain';

for (const theme of themes) {
  describe(`beaches: ${theme.id}`, () => {
    const seed = 'demo';
    const terrain = generateTerrain(theme.terrain, seed);
    const growth = new CityGrowth(terrain, theme, seed);
    growth.step(30);
    const city = growth.city;
    const beach = generateBeach(terrain, city, theme, seed);
    const by = (kind: string) => beach.props.filter((p) => p.kind === kind);

    it('is deterministic', () => {
      expect(generateBeach(terrain, city, theme, seed)).toEqual(beach);
    });

    it('makes beaches out of the sand by the water, with palms, umbrellas, towels, sunbathers and waders', () => {
      expect(beach.zones).toBeGreaterThan(0);
      expect(beach.cells).toBeGreaterThan(50);
      for (const kind of ['palm', 'umbrella', 'towel', 'sunbather', 'bather']) expect(by(kind).length, kind).toBeGreaterThan(0);
      expect(by('lifeguard').length).toBeGreaterThan(0);
      // a towel for (nearly) every sunbather
      expect(by('towel').length).toBeGreaterThanOrEqual(by('sunbather').length);
    });

    it('keeps everything on sand near the sea (waders in the shallows), and off roads and plots', () => {
      const lots = city.lots.filter((l) => !l.dead);
      const { nodes, edges } = city.roads;
      const bad: string[] = [];
      for (const p of beach.props) {
        const h = heightAt(terrain, p.x, p.z);
        if (p.kind === 'bather') {
          const depth = terrain.waterLevel - h;
          if (depth < 0 || depth > 1) bad.push(`bather in water ${depth.toFixed(2)} deep`);
        } else if (h < terrain.waterLevel - 0.05 || h > terrain.waterLevel + 0.06 * terrain.maxHeight) bad.push(`${p.kind} on ground ${(h - terrain.waterLevel).toFixed(2)} above the sea`);
        for (const l of lots) if (Math.abs(l.x - p.x) < 50 && Math.abs(l.z - p.z) < 50 && pointRectDist(l, p.x, p.z) < 2) bad.push(`${p.kind} on a plot`);
        for (const e of edges) {
          if (Math.abs(p.x - nodes[e.a].x) > 150 && Math.abs(p.x - nodes[e.b].x) > 150) continue;
          if (distToSegment(p.x, p.z, nodes[e.a].x, nodes[e.a].z, nodes[e.b].x, nodes[e.b].z) < roadWidth(theme.roads, e) / 2) bad.push(`${p.kind} on a road`);
        }
      }
      expect(bad.slice(0, 5)).toEqual([]);
    }, 60000);

    it('spaces things out: lifeguard towers well apart, palms and umbrellas not on top of each other', () => {
      const apart = (kind: string, gap: number) => {
        const list = by(kind);
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) expect(Math.hypot(list[i].x - list[j].x, list[i].z - list[j].z), kind).toBeGreaterThanOrEqual(gap - 1e-6);
      };
      apart('lifeguard', 45);
      apart('palm', 5);
      apart('umbrella', 8);
    }, 60000);
  });
}
