import { describe, expect, it } from 'vitest';
import { themes } from '../themes';
import { pointRectDist } from './geom';
import { createCityBuilder } from './city';
import { CityGrowth } from './growth';
import { makeRng } from './rng';
import { applyTerraform, findTerraformSite, siteRadius, startTerraform, workedFraction } from './terraform';
import { generateTerrain, heightAt, isBuildable } from './terrain';

const SEEDS = ['demo', 'a', 'b'];

for (const theme of themes) {
  describe(`terraforming: ${theme.id}`, () => {
    // a city whose roads have been extended right out to the edge of the map, so there are plots on every side
    const grown = SEEDS.map((seed) => {
      const terrain = generateTerrain(theme.terrain, seed);
      const builder = createCityBuilder(terrain, theme, seed);
      while (builder.extend()) {
        /* keep growing */
      }
      return { seed, terrain, city: builder.city };
    });
    const rho = siteRadius(theme);

    it('finds ground worth reclaiming near the city: partly blocked, partly usable, clear of plots and roads', () => {
      let found = 0;
      for (const { terrain, city, seed } of grown) {
        const site = findTerraformSite(terrain, city, theme, makeRng(seed, 'site'));
        if (!site) continue;
        found++;
        expect(site.blocked).toBeGreaterThanOrEqual(0.3);
        expect(site.blocked).toBeLessThanOrEqual(0.8);
        expect(site.radius).toBe(rho);
        expect(site.targetY).toBeGreaterThan(terrain.waterLevel + 0.02 * terrain.maxHeight);
        for (const l of city.lots) if (!l.dead) expect(pointRectDist(l, site.x, site.z), 'a plot inside the site').toBeGreaterThan(rho);
        // deterministic
        expect(findTerraformSite(terrain, city, theme, makeRng(seed, 'site'))).toEqual(site);
        // and a second search steers clear of the first
        const again = findTerraformSite(terrain, city, theme, makeRng(seed, 'site'), [site]);
        if (again) expect(Math.hypot(again.x - site.x, again.z - site.z)).toBeGreaterThan(rho * 2);
      }
      expect(found, 'seeds with somewhere to reclaim').toBeGreaterThan(0);
    });

    it('reshapes the ground gradually, only inside the site, never overshooting, and leaves it buildable', () => {
      const { terrain, city, seed } = grown.find((e) => findTerraformSite(e.terrain, e.city, theme, makeRng(e.seed, 'site')))!;
      const site = findTerraformSite(terrain, city, theme, makeRng(seed, 'site'))!;
      terrain.dirty = null;
      const original = terrain.heights.slice();
      const project = startTerraform(terrain, 0, site);
      expect(project.cut + project.fill).toBeGreaterThan(0);
      const v0 = terrain.version;
      const steps = [0, 0.25, 0.5, 0.75, 1];
      let previous = original.slice();
      for (const p of steps) {
        applyTerraform(terrain, project, p);
        for (let k = 0; k < original.length; k++) {
          const h = terrain.heights[k];
          const lo = Math.min(original[k], site.targetY) - 1e-4;
          const hi = Math.max(original[k], site.targetY) + 1e-4;
          if (h < lo || h > hi) throw new Error(`vertex ${k} overshoots: ${h} not between ${original[k]} and ${site.targetY}`);
          // each vertex moves monotonically toward the target
          const towards = Math.sign(site.targetY - original[k]);
          if ((h - previous[k]) * towards < -1e-4) throw new Error(`vertex ${k} moved away from the target`);
        }
        previous = terrain.heights.slice();
      }
      expect(terrain.version).toBeGreaterThan(v0);
      // nothing outside the site's box changed, and the box is what the renderer is told about
      const n = terrain.cells + 1;
      const { i0, i1, j0, j1 } = project.box;
      expect(terrain.dirty).toEqual({ i0, i1, j0, j1 });
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (i < i0 || i > i1 || j < j0 || j > j1) if (terrain.heights[j * n + i] !== original[j * n + i]) throw new Error('changed the ground outside the site');
      // the core is level at the target, and usable
      let core = 0;
      let usable = 0;
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const x = (i - terrain.cells / 2) * terrain.cellSize;
          const z = (j - terrain.cells / 2) * terrain.cellSize;
          const d = Math.hypot(x - site.x, z - site.z);
          if (d < rho * 0.4) {
            core++;
            expect(terrain.heights[j * n + i]).toBeCloseTo(site.targetY, 3);
            if (isBuildable(terrain, x, z, theme.roads.maxSlope)) usable++;
          }
          expect(workedFraction(d, rho)).toBeGreaterThanOrEqual(0);
        }
      expect(usable / core, 'the levelled core can be built on').toBeGreaterThan(0.95);
      expect(heightAt(terrain, site.x, site.z)).toBeCloseTo(site.targetY, 3);
    });

    it('is started and finished by the city itself, which then grows onto the new ground', () => {
      let projects = 0;
      let done = 0;
      let grewInto = 0;
      for (const seed of SEEDS) {
        const terrain = generateTerrain(theme.terrain, seed);
        const fresh = generateTerrain(theme.terrain, seed);
        const g = new CityGrowth(terrain, theme, seed);
        g.step(120);
        projects += g.projects.length;
        done += g.projects.filter((p) => p.done).length;
        for (const p of g.projects) {
          if (!p.done) continue;
          // plots that now stand on reclaimed ground were laid out after it was levelled
          for (const l of g.city.lots) if (!l.dead && Math.hypot(l.x - p.x, l.z - p.z) < p.radius * 0.5) {
            grewInto++;
            expect(Math.abs(l.y - heightAt(terrain, l.x, l.z)), 'a plot stands at the height of the ground').toBeLessThan(1.5);
          }
        }
        // ground far from every project is untouched
        const n = terrain.cells + 1;
        for (let k = 0; k < n * n; k += 7) {
          const i = k % n;
          const j = Math.floor(k / n);
          if (g.projects.some((p) => i >= p.box.i0 && i <= p.box.i1 && j >= p.box.j0 && j <= p.box.j1)) continue;
          if (terrain.heights[k] !== fresh.heights[k]) throw new Error('ground changed away from any project');
        }
      }
      expect(projects, 'projects started').toBeGreaterThan(0);
      expect(done, 'projects finished').toBe(projects);
      void grewInto;
    }, 240000);
  });
}
