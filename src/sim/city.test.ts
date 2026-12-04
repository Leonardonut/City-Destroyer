import { describe, expect, it } from 'vitest';
import { themes } from '../themes';
import { DISTRICT_TYPES } from '../themes/schema';
import { generateCity, type City } from './city';
import { districtAt } from './districts';
import { distToSegment, pointRectDist, rectCorners, rectsOverlap, segmentsCross } from './geom';
import { MAX_FILL, MIN_FILL } from './lots';
import { roadWidth } from './roads';
import { generateTerrain, isBuildable, isLand } from './terrain';

const SEEDS = ['a', 'b', 'c', 'd'];

for (const theme of themes) {
  describe(`city: ${theme.id}`, () => {
    const cases = SEEDS.map((seed) => {
      const terrain = generateTerrain(theme.terrain, seed);
      return { seed, terrain, city: generateCity(terrain, theme, seed) };
    });
    const each = (fn: (c: City, terrain: (typeof cases)[number]['terrain'], seed: string) => void) =>
      cases.forEach(({ city, terrain, seed }) => fn(city, terrain, seed));

    it('is deterministic per seed', () => {
      const again = generateCity(cases[0].terrain, theme, 'a');
      expect(again).toEqual(cases[0].city);
      expect(cases[0].city.roads).not.toEqual(cases[1].city.roads);
    });

    it('founds the city on buildable land', () => {
      each((c, t) => expect(isBuildable(t, c.center.x, c.center.z, theme.roads.maxSlope)).toBe(true));
    });

    describe('roads', () => {
      it('form a sizeable, valid, connected graph on buildable land within the radius', () => {
        each(({ roads, center }, t, seed) => {
          expect(roads.nodes.length, seed).toBeGreaterThanOrEqual(12);
          roads.nodes.forEach((n, i) => {
            expect(n.id).toBe(i);
            expect(isBuildable(t, n.x, n.z, theme.roads.maxSlope)).toBe(true);
            expect(Math.hypot(n.x - center.x, n.z - center.z)).toBeLessThanOrEqual(theme.roads.radius + 1e-6);
          });
          const seen = new Set<string>();
          for (const e of roads.edges) {
            expect(e.a).not.toBe(e.b);
            expect(roads.nodes[e.a]).toBeDefined();
            expect(roads.nodes[e.b]).toBeDefined();
            const key = `${Math.min(e.a, e.b)}-${Math.max(e.a, e.b)}`;
            expect(seen.has(key), `duplicate edge ${key}`).toBe(false);
            seen.add(key);
          }
          // connected
          const adj = roads.nodes.map(() => [] as number[]);
          roads.edges.forEach((e) => (adj[e.a].push(e.b), adj[e.b].push(e.a)));
          const visited = new Set([0]);
          for (const stack = [0]; stack.length; ) for (const v of adj[stack.pop()!]) if (!visited.has(v)) (visited.add(v), stack.push(v));
          expect(visited.size, seed).toBe(roads.nodes.length);
        });
      });

      it('never cross each other', () => {
        each(({ roads }, _t, seed) => {
          const E = roads.edges.map((e) => [roads.nodes[e.a], roads.nodes[e.b]]);
          for (let i = 0; i < E.length; i++)
            for (let j = i + 1; j < E.length; j++) {
              const [a, b] = E[i];
              const [c, d] = E[j];
              expect(segmentsCross(a.x, a.z, b.x, b.z, c.x, c.z, d.x, d.z), `${seed}: edges ${i},${j}`).toBe(false);
            }
        });
      });

      it(theme.roads.style === 'grid' ? 'include avenues and streets' : 'form loops (blocks), not just a tree', () => {
        each(({ roads }) => {
          if (theme.roads.style === 'grid') {
            expect(roads.edges.some((e) => e.main)).toBe(true);
            expect(roads.edges.some((e) => !e.main)).toBe(true);
          } else {
            expect(roads.edges.length).toBeGreaterThanOrEqual(roads.nodes.length);
          }
        });
      });
    });

    describe('districts', () => {
      it('have one downtown at the centre, one civic, valid types, and own their seed point', () => {
        each(({ districts, roads, center }) => {
          expect(districts.length).toBeGreaterThan(3);
          // the count caps ordinary seeds; the downtown core is additionally seeded block by block
          const outside = districts.filter((d) => Math.hypot(d.x - center.x, d.z - center.z) >= theme.districts.coreRadius);
          expect(outside.length).toBeLessThanOrEqual(theme.districts.count);
          expect(districts.filter((d) => d.type === 'civic')).toHaveLength(1);
          expect(districts[0].type).toBe('commercial');
          const nearest = Math.min(...roads.nodes.map((n) => Math.hypot(n.x - center.x, n.z - center.z)));
          expect(Math.hypot(districts[0].x - center.x, districts[0].z - center.z)).toBeCloseTo(nearest, 6);
          districts.forEach((d, i) => {
            expect(d.id).toBe(i);
            expect(DISTRICT_TYPES).toContain(d.type);
            expect(districtAt(districts, d.x, d.z)).toBe(i);
          });
        });
      });

      it('include housing, so the starting town can have residents', () => {
        each(({ districts }, _t, seed) => {
          const housing = districts.filter((d) => ['residential', 'rich', 'slums'].includes(d.type)).length;
          expect(housing, seed).toBeGreaterThanOrEqual(Math.ceil(districts.length / 3));
        });
      });

      it('vary across the city (residential plus at least two other types over the sample seeds)', () => {
        const types = new Set(cases.flatMap(({ city }) => city.districts.map((d) => d.type)));
        expect(types.has('residential')).toBe(true);
        expect(types.size).toBeGreaterThanOrEqual(3);
      });
    });

    describe('lots', () => {
      it('exist in quantity, match their district sizes, and sit on land', () => {
        each(({ lots, districts }, t, seed) => {
          expect(lots.length, seed).toBeGreaterThanOrEqual(12);
          lots.forEach((l, i) => {
            expect(l.id).toBe(i);
            expect(l.type).toBe(districts[l.district].type);
            const tc = theme.districts.types[l.type];
            expect(l.w).toBeGreaterThanOrEqual(tc.lotWidth[0] * MIN_FILL - 1e-9);
            expect(l.w).toBeLessThanOrEqual(tc.lotWidth[1] * MAX_FILL + 1e-9);
            expect(l.d).toBeGreaterThanOrEqual(tc.lotDepth[0]);
            expect(l.d).toBeLessThanOrEqual(tc.lotDepth[1]);
            for (const c of rectCorners(l)) expect(isLand(t, c.x, c.z)).toBe(true);
          });
        });
      });

      it('never overlap each other', () => {
        each(({ lots }, _t, seed) => {
          for (let i = 0; i < lots.length; i++)
            for (let j = i + 1; j < lots.length; j++)
              if (Math.hypot(lots[i].x - lots[j].x, lots[i].z - lots[j].z) < 80)
                expect(rectsOverlap(lots[i], lots[j]), `${seed}: lots ${i},${j}`).toBe(false);
        });
      });

      it('keep clear of every road (checked by fine sampling, independent of the generator)', () => {
        each(({ lots, roads }, _t, seed) => {
          const violations: string[] = [];
          for (const l of lots)
            for (const e of roads.edges) {
              const A = roads.nodes[e.a];
              const B = roads.nodes[e.b];
              if (Math.hypot(l.x - A.x, l.z - A.z) > 120) continue;
              const need = roadWidth(theme.roads, e) / 2;
              for (let k = 0; k <= 200; k++) {
                const t = k / 200;
                if (pointRectDist(l, A.x + (B.x - A.x) * t, A.z + (B.z - A.z) * t) <= need) {
                  violations.push(`${seed}: lot ${l.id} vs edge ${e.a}-${e.b}`);
                  break;
                }
              }
            }
          expect(violations).toEqual([]);
        });
      }, 30000);
    });

    it('clears trees from roads and lots but keeps the rest', () => {
      each((city, t) => {
        const { lots, roads } = city;
        const trees = city.trees.filter((_, i) => !city.treeCleared[i]);
        expect(trees.length).toBeLessThan(t.trees.length);
        expect(trees.length).toBeGreaterThan(t.trees.length * 0.2);
        for (const tr of trees) {
          for (const l of lots) if (Math.abs(l.x - tr.x) < 40 && Math.abs(l.z - tr.z) < 40) expect(pointRectDist(l, tr.x, tr.z)).toBeGreaterThanOrEqual(1.5);
          for (const e of roads.edges) {
            const A = roads.nodes[e.a];
            const B = roads.nodes[e.b];
            if (Math.abs(A.x - tr.x) > 80 && Math.abs(B.x - tr.x) > 80) continue; // far away: cannot be within road width
            expect(distToSegment(tr.x, tr.z, A.x, A.z, B.x, B.z)).toBeGreaterThanOrEqual(roadWidth(theme.roads, e) / 2 + 1.5);
          }
        }
      });
    }, 30000);
  });
}
