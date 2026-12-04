import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { formatClock, gameClock } from './clock';
import { pointRectDist, rectCorners, rectsOverlap, segmentsCross } from './geom';
import { CityGrowth, PACE, TICK } from './growth';
import { roadWidth } from './roads';
import { generateTerrain, isBuildable, isLand } from './terrain';
import { advanceTo, make } from './testkit';

vi.setConfig({ testTimeout: 300000, hookTimeout: 300000 });

/** Geometry rules that must hold for the city at any moment, including after it has expanded. */
function checkCity(g: CityGrowth, theme: (typeof themes)[number], terrain: ReturnType<typeof generateTerrain>) {
  const { roads, lots } = g.city;
  const alive = lots.filter((l) => !l.dead);

  expect(new Set(roads.edges.map((e) => `${Math.min(e.a, e.b)}-${Math.max(e.a, e.b)}`)).size).toBe(roads.edges.length);
  roads.nodes.forEach((n, i) => {
    expect(n.id).toBe(i);
    expect(isBuildable(terrain, n.x, n.z, theme.roads.maxSlope)).toBe(true);
  });
  const adj = roads.nodes.map(() => [] as number[]);
  roads.edges.forEach((e) => (adj[e.a].push(e.b), adj[e.b].push(e.a)));
  const seen = new Set([0]);
  for (const stack = [0]; stack.length; ) for (const v of adj[stack.pop()!]) if (!seen.has(v)) (seen.add(v), stack.push(v));
  expect(seen.size, 'road graph connected').toBe(roads.nodes.length);

  const E = roads.edges.map((e) => [roads.nodes[e.a], roads.nodes[e.b]]);
  const crossings: string[] = [];
  for (let i = 0; i < E.length; i++)
    for (let j = i + 1; j < E.length; j++) {
      const [a, b] = E[i];
      const [c, d] = E[j];
      if (segmentsCross(a.x, a.z, b.x, b.z, c.x, c.z, d.x, d.z)) crossings.push(`${i},${j}`);
    }
  expect(crossings, 'crossing roads').toEqual([]);

  const overlaps: string[] = [];
  for (let i = 0; i < alive.length; i++)
    for (let j = i + 1; j < alive.length; j++)
      if (Math.hypot(alive[i].x - alive[j].x, alive[i].z - alive[j].z) < 80 && rectsOverlap(alive[i], alive[j])) overlaps.push(`${alive[i].id},${alive[j].id}`);
  expect(overlaps, 'overlapping lots').toEqual([]);

  const onRoad: string[] = [];
  for (const l of alive) {
    for (const c of rectCorners(l)) expect(isLand(terrain, c.x, c.z)).toBe(true);
    for (const e of roads.edges) {
      const A = roads.nodes[e.a];
      const B = roads.nodes[e.b];
      if (Math.hypot(l.x - A.x, l.z - A.z) > 120) continue;
      const need = roadWidth(theme.roads, e) / 2;
      for (let k = 0; k <= 100; k++) {
        const t = k / 100;
        if (pointRectDist(l, A.x + (B.x - A.x) * t, A.z + (B.z - A.z) * t) <= need) {
          onRoad.push(`lot ${l.id} edge ${e.a}-${e.b}`);
          break;
        }
      }
    }
  }
  expect(onRoad, 'lots on roads').toEqual([]);

  // one building per live lot, footprint inside its lot
  const lotIds = new Set<number>();
  for (const b of g.buildings) {
    expect(lotIds.has(b.lot), `two buildings on lot ${b.lot}`).toBe(false);
    lotIds.add(b.lot);
    expect(lots[b.lot].dead).toBeFalsy();
    for (const c of rectCorners(b)) expect(pointRectDist(lots[b.lot], c.x, c.z)).toBeLessThan(1e-6);
    expect(b.targetFloors).toBeGreaterThanOrEqual(b.floors);
    expect(b.progress).toBeGreaterThanOrEqual(0);
    expect(b.progress).toBeLessThanOrEqual(1);
  }
}

describe('clock', () => {
  it('starts at 08:00 day 1 and rolls over days and years', () => {
    expect(formatClock(0)).toBe('Year 1, Day 1, 08:00');
    expect(gameClock(0.5)).toEqual({ year: 1, day: 1, hour: 20, minute: 0 });
    expect(gameClock(1)).toMatchObject({ day: 2, hour: 8 });
    expect(gameClock(365)).toMatchObject({ year: 2, day: 1 });
  });
});

for (const theme of themes) {
  describe(`growth: ${theme.id}`, () => {
    const seed = 'grow';
    // each city gets its own ground: terraforming reshapes the terrain a city is built on
    const grounds = new WeakMap<CityGrowth, ReturnType<typeof generateTerrain>>();
    const fresh = () => {
      const terrain = generateTerrain(theme.terrain, seed);
      const g = new CityGrowth(terrain, theme, seed);
      grounds.set(g, terrain);
      return g;
    };

    it('starts with a founding settlement (civic included) plus some construction under way', () => {
      const g = fresh();
      const c = g.counts();
      expect(c.complete).toBeGreaterThanOrEqual(8);
      expect(c.building).toBe(3);
      // a civic building is founded first whenever the city has a civic lot at all
      expect(g.buildings.some((b) => b.type === 'civic' && b.state === 'complete')).toBe(g.city.lots.some((l) => l.type === 'civic'));
      expect(g.population).toBeGreaterThan(0);
      checkCity(g, theme, grounds.get(g)!);
    });

    it('starts with homes and residents for every sample seed', () => {
      for (const s of ['demo', 'a', 'b', 'c', 'd']) {
        const g = new CityGrowth(generateTerrain(theme.terrain, s), theme, s);
        expect(g.counts().housing, s).toBeGreaterThan(0);
        expect(g.population, s).toBeGreaterThan(0);
      }
    });

    it('is deterministic and independent of how time is chunked', () => {
      const a = fresh();
      const b = fresh();
      a.step(60);
      for (let i = 0; i < 480; i++) b.step(0.125);
      expect(a.time).toBe(b.time);
      expect(JSON.stringify(a.buildings)).toBe(JSON.stringify(b.buildings));
      expect(a.city.lots.length).toBe(b.city.lots.length);
      expect(a.city.roads.edges.length).toBe(b.city.roads.edges.length);
      expect(a.population).toBe(b.population);
    });

    it('constructs buildings progressively and finishes them at their target height', () => {
      const g = fresh();
      const b = g.buildings.find((x) => x.state === 'building')!;
      const p0 = b.progress;
      g.step(TICK);
      expect(b.progress).toBeGreaterThan(p0);
      expect(b.progress).toBeCloseTo(p0 + (TICK * PACE) / b.buildDays, 9);
      expect(b.floors).toBe(0); // first build: nothing standing until it finishes
      g.step(b.buildDays + 1);
      expect(b.state).toBe('complete');
      expect(b.fresh).toBe(false);
      expect(b.floors).toBe(b.targetFloors);
    });

    it('grows: more buildings, taller buildings, expanded roads, and stays geometrically valid', () => {
      const g = fresh();
      const start = g.counts();
      const startRadius = g.city.radius;
      const startEdges = g.city.roads.edges.length;
      g.step(40);
      const floorsAt40 = new Map(g.buildings.map((b) => [b.id, b.floors]));
      g.step(160);
      const end = g.counts();

      expect(end.complete + end.building).toBeGreaterThan(start.complete + start.building + 15);
      expect(g.expansions).toBeGreaterThanOrEqual(1);
      expect(g.city.radius).toBeGreaterThan(startRadius);
      expect(g.city.roads.edges.length).toBeGreaterThan(startEdges);
      expect(g.city.version).toBeGreaterThan(0);
      expect(g.buildings.some((b) => floorsAt40.has(b.id) && b.floors > floorsAt40.get(b.id)!), 'some building was upgraded').toBe(true);
      expect(g.population).toBeGreaterThan(0);
      expect(g.population).toBeLessThanOrEqual(end.housing);
      checkCity(g, theme, grounds.get(g)!);
    }, 300000);

    it('clears trees for roads built during expansion', () => {
      const g = fresh();
      const before = g.city.treeCleared.reduce((s, v) => s + v, 0);
      g.step(120);
      expect(g.city.treeCleared.reduce((s, v) => s + v, 0)).toBeGreaterThan(before);
    }, 300000);

    it('lets poor buildings decay to abandoned and then be demolished, freeing the lot', () => {
      const g = fresh();
      const b = g.buildings.find((x) => x.state === 'complete')!;
      b.condition = 0.05;
      g.step(TICK);
      expect(b.state).toBe('abandoned');
      const lot = b.lot;
      g.step(45);
      expect(g.buildings.includes(b)).toBe(false);
      expect(g.buildings.some((x) => x.lot === lot && x.id === b.id)).toBe(false);
      expect(g.demolished).toBeGreaterThanOrEqual(1);
    });

    it('demolishes a building whose lot a new road cut through', () => {
      const g = fresh();
      const b = g.buildings[0];
      g.city.lots[b.lot].dead = true;
      g.step(TICK);
      expect(g.buildings.includes(b)).toBe(false);
    });

    it('keeps wealthy districts in better repair than poor ones over a long run', () => {
      const g = fresh();
      g.step(300);
      const avg = (types: string[]) => {
        const bs = g.buildings.filter((b) => types.includes(b.type) && b.state === 'complete');
        return bs.length ? bs.reduce((s, b) => s + b.condition, 0) / bs.length : NaN;
      };
      const rich = avg(['rich', 'commercial', 'civic']);
      const poor = avg(['slums', 'industrial']);
      if (!Number.isNaN(rich) && !Number.isNaN(poor)) expect(rich).toBeGreaterThanOrEqual(poor);
    }, 300000);
  });
}

describe('landmarks', () => {
  for (const theme of themes) {
    describe(theme.id, () => {
      const entries = Object.entries(theme.buildings.styles).flatMap(([type, list]) => list.flatMap((s, index) => (s.landmark ? [{ type, index, style: s }] : [])));

      it('has exactly one landmark style, with a real design', () => {
        expect(entries).toHaveLength(1);
        expect(theme.designs[entries[0].style.design!]).toBeDefined();
        expect(entries[0].style.floors[0]).toBe(entries[0].style.floors[1]);
      });

      it('builds one only once the town has enough people, in the heart of the city, and never a second', () => {
        const sim = make(theme, 'landmark');
        const { style } = entries[0];
        const all = () => sim.growth.buildings.filter((b) => sim.growth.styleOf(b).landmark);
        advanceTo(sim, 1, 12);
        if (sim.npcs.count < style.landmark!.minPop) expect(all()).toHaveLength(0);
        for (let day = 4; day <= 70 && all().length === 0; day += 0.5) advanceTo(sim, day, 12);
        expect(all(), 'the landmark goes up once the town is big enough').toHaveLength(1);
        expect(sim.npcs.count).toBeGreaterThanOrEqual(style.landmark!.minPop);
        const b = all()[0];
        expect(sim.growth.landmark()).toBe(b);
        // among the lots of its district type nearest the centre
        const c = sim.growth.city.center;
        const nearer = sim.growth.city.lots.filter((l) => !l.dead && l.type === b.type && Math.hypot(l.x - c.x, l.z - c.z) < Math.hypot(b.x - c.x, b.z - c.z)).length;
        expect(nearer).toBeLessThanOrEqual(25);
        expect(b.targetFloors).toBe(style.floors[1]);
        // a tower this size takes a good while
        expect(b.state).toBe('building');
        expect(b.buildDays).toBeGreaterThan(5);
        advanceTo(sim, sim.time + 80, 12);
        expect(all(), 'still just one').toHaveLength(1);
        expect(b.state).toBe('complete');
        expect(b.floors).toBe(style.floors[1]);
        expect(sim.growth.building(b.id)).toBe(b);
        // it is never offered for building elsewhere
        const lot = sim.growth.city.lots.find((l) => !l.dead && l.type === b.type)!;
        expect(sim.growth.styleOptions(lot.id).some((o) => o.name === style.name)).toBe(false);
      }, 300000);
    });
  }

  it('the modern landmark is a supertall: far above every other building', () => {
    const modern = themes.find((t) => t.id === 'modern-metropolis')!;
    const landmark = modern.buildings.styles.commercial.find((s) => s.landmark)!;
    const others = Object.values(modern.buildings.styles).flatMap((l) => l.filter((s) => !s.landmark).map((s) => s.floors[1]));
    expect(landmark.floors[1] * modern.buildings.floorHeight).toBeGreaterThan(280);
    expect(landmark.floors[1]).toBeGreaterThan(Math.max(...others) * 1.7);
  });
});
