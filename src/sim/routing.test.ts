import { describe, expect, it } from 'vitest';
import { themes } from '../themes';
import { CityGrowth } from './growth';
import { roadWidth, } from './roads';
import { distToSegment } from './geom';
import { makeRng } from './rng';
import { Router, pointAlong, type Door } from './routing';
import { generateTerrain } from './terrain';

/** Independent oracle: Floyd-Warshall over the node graph. */
function allPairs(nodes: { x: number; z: number }[], edges: { a: number; b: number }[]): number[][] {
  const n = nodes.length;
  const d = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : Infinity)));
  for (const e of edges) {
    const len = Math.hypot(nodes[e.a].x - nodes[e.b].x, nodes[e.a].z - nodes[e.b].z);
    d[e.a][e.b] = d[e.b][e.a] = Math.min(d[e.a][e.b], len);
  }
  for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (d[i][k] + d[k][j] < d[i][j]) d[i][j] = d[i][k] + d[k][j];
  return d;
}

for (const theme of themes) {
  describe(`router: ${theme.id}`, () => {
    const seed = 'route';
    const terrain = generateTerrain(theme.terrain, seed);
    const growth = new CityGrowth(terrain, theme, seed);
    const { roads, lots } = growth.city;
    const sidewalk = theme.streetscape.sidewalkWidth;
    const half = (edge: number) => roadWidth(theme.roads, roads.edges[edge]) / 2;
    const router = new Router(roads, { half, sidewalk });
    const rng = makeRng('pairs');

    const doorOfLot = (id: number): Door => {
      const l = lots[id];
      const e = roads.edges[l.edge];
      const A = roads.nodes[e.a];
      const B = roads.nodes[e.b];
      const L2 = (B.x - A.x) ** 2 + (B.z - A.z) ** 2;
      const t = Math.min(1, Math.max(0, ((l.x - A.x) * (B.x - A.x) + (l.z - A.z) * (B.z - A.z)) / L2));
      return router.doorAt(l.edge, t, `l${id}`, l.side);
    };
    const live = lots.filter((l) => !l.dead);

    it('finds shortest routes (matches Floyd-Warshall) that start and end at the doors', () => {
      const d = allPairs(roads.nodes, roads.edges);
      for (let i = 0; i < 150; i++) {
        const a = doorOfLot(rng.pick(live).id);
        const b = doorOfLot(rng.pick(live).id);
        const p = router.route(a, b);
        expect(p.pts.slice(0, 2)).toEqual([a.cx, a.cz]);
        expect(p.pts.slice(-2)).toEqual([b.cx, b.cz]);
        if (a.edge === b.edge) {
          expect(p.pts.length).toBe(4);
          continue;
        }
        const ea = roads.edges[a.edge];
        const eb = roads.edges[b.edge];
        const la = router.edgeLength(a.edge);
        const lb = router.edgeLength(b.edge);
        let best = Infinity;
        for (const [sn, so] of [[ea.a, a.t * la], [ea.b, (1 - a.t) * la]])
          for (const [gn, go] of [[eb.a, b.t * lb], [eb.b, (1 - b.t) * lb]]) best = Math.min(best, so + d[sn][gn] + go);
        expect(p.len).toBeCloseTo(best, 6);
      }
    });

    it('follows the road graph: interior points are nodes joined by real edges, and length matches the polyline', () => {
      const linked = new Set(roads.edges.flatMap((e) => [`${e.a}-${e.b}`, `${e.b}-${e.a}`]));
      const nodeAt = new Map(roads.nodes.map((n) => [`${n.x},${n.z}`, n.id]));
      for (let i = 0; i < 60; i++) {
        const a = doorOfLot(rng.pick(live).id);
        const b = doorOfLot(rng.pick(live).id);
        if (a.edge === b.edge) continue;
        const p = router.route(a, b);
        const ids: number[] = [];
        for (let k = 2; k < p.pts.length - 2; k += 2) ids.push(nodeAt.get(`${p.pts[k]},${p.pts[k + 1]}`)!);
        expect(ids.every((x) => x !== undefined)).toBe(true);
        for (let k = 0; k + 1 < ids.length; k++) expect(linked.has(`${ids[k]}-${ids[k + 1]}`)).toBe(true);
        let len = 0;
        for (let k = 0; k + 3 < p.pts.length; k += 2) len += Math.hypot(p.pts[k + 2] - p.pts[k], p.pts[k + 3] - p.pts[k + 1]);
        // the polyline may double back along the start/goal edge, so it can only be as long or longer than the cost
        expect(len).toBeGreaterThanOrEqual(p.len - 1e-6);
        expect(len).toBeLessThan(p.len + la(router, a) + la(router, b));
      }
    });

    it('walkers follow the sidewalks: doorstep to doorstep, never on the roadway, cars keep to a lane', () => {
      const bad: string[] = [];
      for (let i = 0; i < 80; i++) {
        const a = doorOfLot(rng.pick(live).id);
        const b = doorOfLot(rng.pick(live).id);
        if (a.key === b.key) continue;
        const base = router.route(a, b);
        const walk = router.followPath(base, a, b, 'walk');
        if (Math.hypot(walk.pts[0] - a.x, walk.pts[1] - a.z) > 1e-6) bad.push(`walk starts off the doorstep (${i})`);
        if (Math.hypot(walk.pts.at(-2)! - b.x, walk.pts.at(-1)! - b.z) > 1e-6) bad.push(`walk ends off the doorstep (${i})`);
        // sampled every 1.5 m: on a roadway only where roads meet (crossing at a junction), never mid-block
        const reach = 2 * Math.max(theme.roads.width, theme.roads.mainWidth) + sidewalk + 2;
        const crossesMidBlock = a.edge === b.edge && a.side !== b.side; // across the street to the shop opposite
        for (let d = 0; d <= walk.len && !crossesMidBlock; d += 1.5) {
          const o = { x: 0, z: 0, heading: 0 };
          pointAlong(walk, d, o);
          const onRoad = roads.edges.some((e, ei) => distToSegment(o.x, o.z, roads.nodes[e.a].x, roads.nodes[e.a].z, roads.nodes[e.b].x, roads.nodes[e.b].z) < half(ei) - 0.05);
          const atJunction = roads.nodes.some((n) => Math.hypot(n.x - o.x, n.z - o.z) < reach);
          if (onRoad && !atJunction) bad.push(`walker is mid-block on the roadway at ${d.toFixed(0)} m of walk ${i}`);
        }
        const drive = router.followPath(base, a, b, 'drive');
        for (let k = 0; k < drive.pts.length; k += 2) {
          let nearest = Infinity;
          for (const e of roads.edges) nearest = Math.min(nearest, distToSegment(drive.pts[k], drive.pts[k + 1], roads.nodes[e.a].x, roads.nodes[e.a].z, roads.nodes[e.b].x, roads.nodes[e.b].z));
          if (nearest > 8) bad.push(`drive point ${k / 2} strays ${nearest.toFixed(1)} from the road (${i})`);
        }
      }
      expect(bad.slice(0, 5)).toEqual([]);
    });

    it('cars prefer avenues: weighted routes use more main road, and never cost more than their weight allows', () => {
      const w = (e: number) => (roads.edges[e].main ? 0.65 : 1);
      const mainShare = (p: { pts: number[]; edges?: number[] }) => {
        let main = 0;
        let all = 0;
        p.edges!.forEach((e, i) => {
          const d = Math.hypot(p.pts[2 * i + 2] - p.pts[2 * i], p.pts[2 * i + 3] - p.pts[2 * i + 1]);
          all += d;
          if (roads.edges[e].main) main += d;
        });
        return all > 0 ? main / all : 0;
      };
      let plain = 0;
      let avenue = 0;
      let n = 0;
      for (let i = 0; i < 80; i++) {
        const a = doorOfLot(rng.pick(live).id);
        const b = doorOfLot(rng.pick(live).id);
        if (a.edge === b.edge) continue;
        const p = router.route(a, b);
        const q = router.route(a, b, w, 0.65);
        expect(q.len).toBeLessThanOrEqual(p.len / 0.65 + 1e-6);
        expect(q.len).toBeGreaterThanOrEqual(p.len - 1e-6);
        plain += mainShare(p);
        avenue += mainShare(q);
        n++;
      }
      expect(avenue / n).toBeGreaterThanOrEqual(plain / n);
    });

    it('avenues (double yellow) carry two lanes each way, side streets one, all on the right-hand side', () => {
      const seen = { main: 0, side: 0 };
      for (const [i, e] of roads.edges.entries()) {
        if (seen[e.main && half(i) >= 6 ? 'main' : 'side'] >= 6) continue;
        const A = roads.nodes[e.a];
        const B = roads.nodes[e.b];
        const L = Math.hypot(B.x - A.x, B.z - A.z);
        const n = { x: -(B.z - A.z) / L, z: (B.x - A.x) / L }; // right of a to b
        const a = router.doorAt(i, 0.25, '');
        const b = router.doorAt(i, 0.75, '');
        const lateral = (lane: number) => {
          const p = router.followPath(router.route(a, b), a, b, 'drive', lane);
          return (p.pts[0] - a.cx) * n.x + (p.pts[1] - a.cz) * n.z; // signed: positive = right-hand side
        };
        const inner = lateral(0);
        const outer = lateral(1);
        const halfWidth = half(i);
        expect(inner, 'right-hand traffic').toBeGreaterThan(0);
        if (e.main && halfWidth >= 6) {
          expect(outer - inner, 'two distinct lanes a car width or more apart').toBeGreaterThan(3);
          expect(inner, 'inner lane clear of the double yellow line').toBeGreaterThan(1);
          expect(outer + 0.9, 'outer lane inside the kerb').toBeLessThan(halfWidth);
          seen.main++;
        } else {
          expect(outer).toBeCloseTo(inner, 6); // one lane: both choices are the same lane
          expect(inner + 0.9).toBeLessThan(halfWidth);
          seen.side++;
        }
      }
      if (theme.roads.mainWidth / 2 >= 6) expect(seen.main).toBeGreaterThan(0); // (a village track is too narrow for two lanes each way)
      expect(seen.side).toBeGreaterThan(0);
    });

    it('junction corners are on the sidewalk, off the roadway', () => {
      for (const n of roads.nodes.slice(0, 40)) {
        for (let k = 0; k < 4; k++) {
          const c = router.nodeCorner(n.id, k);
          for (const e of roads.edges) {
            if (e.a !== n.id && e.b !== n.id) continue;
            const w = roadWidth(theme.roads, e) / 2;
            expect(distToSegment(c.x, c.z, roads.nodes[e.a].x, roads.nodes[e.a].z, roads.nodes[e.b].x, roads.nodes[e.b].z)).toBeGreaterThanOrEqual(w * 0.7); // acute junctions squeeze the corner a little
          }
        }
      }
    });

    it('is symmetric and gives zero-length trips for identical doors', () => {
      const a = doorOfLot(live[0].id);
      const b = doorOfLot(live[live.length - 1].id);
      expect(router.route(a, b).len).toBeCloseTo(router.route(b, a).len, 6);
      expect(router.route(a, a).len).toBe(0);
    });

    it('routes to buildings on roads built after the router was created', () => {
      const g = new CityGrowth(terrain, theme, seed);
      const r = new Router(g.city.roads);
      const before = g.city.roads.edges.length;
      g.step(120);
      expect(g.city.roads.edges.length).toBeGreaterThan(before);
      const newEdge = g.city.roads.edges.length - 1;
      const from = r.doorAt(0, 0.5, 'start');
      const to = r.doorAt(newEdge, 0.5, 'end');
      const p = r.route(from, to);
      expect(p.len).toBeGreaterThan(0);
      expect(p.pts.slice(-2)).toEqual([to.x, to.z]);
      const nodeDoor = r.nodeDoor(g.city.roads.nodes.length - 1);
      expect(nodeDoor).not.toBeNull();
    });
  });
}

const la = (r: Router, d: Door) => r.edgeLength(d.edge);

describe('pointAlong', () => {
  const path = { pts: [0, 0, 10, 0, 10, 10], len: 20 };
  it('interpolates along segments with the right heading and clamps at the ends', () => {
    const o = { x: 0, z: 0, heading: 0 };
    pointAlong(path, 5, o);
    expect(o).toEqual({ x: 5, z: 0, heading: 0 });
    pointAlong(path, 15, o);
    expect(o.x).toBeCloseTo(10);
    expect(o.z).toBeCloseTo(5);
    expect(o.heading).toBeCloseTo(Math.PI / 2);
    pointAlong(path, 99, o);
    expect(o.x).toBeCloseTo(10);
    expect(o.z).toBeCloseTo(10);
    pointAlong(path, -5, o);
    expect(o.x).toBeCloseTo(0);
  });
});
