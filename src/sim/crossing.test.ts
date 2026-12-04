import { describe, expect, it } from 'vitest';
import { themes } from '../themes';
import { CityGrowth } from './growth';
import { roadWidth } from './roads';
import { Router, type Door } from './routing';
import { Signals } from './signals';
import { generateTerrain } from './terrain';

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

describe('walking across a street', () => {
  const terrain = generateTerrain(modern.terrain, 'crossing');
  const growth = new CityGrowth(terrain, modern, 'crossing');
  growth.step(20);
  const { roads, lots } = growth.city;
  const half = (e: number) => roadWidth(modern.roads, roads.edges[e]) / 2;
  const sig = new Signals(roads, true, half);
  const router = new Router(roads, { half, sidewalk: modern.streetscape.sidewalkWidth, signals: sig });
  const doorOfLot = (id: number): Door => {
    const l = lots[id];
    const e = roads.edges[l.edge];
    const A = roads.nodes[e.a];
    const B = roads.nodes[e.b];
    const L2 = (B.x - A.x) ** 2 + (B.z - A.z) ** 2;
    const t = Math.min(1, Math.max(0, ((l.x - A.x) * (B.x - A.x) + (l.z - A.z) * (B.z - A.z)) / L2));
    return router.doorAt(l.edge, t, `l${id}`, l.side);
  };
  // pairs of lots facing each other across one street
  const pairs: [number, number][] = [];
  const byEdge = new Map<number, number[]>();
  for (const l of lots) if (!l.dead) byEdge.set(l.edge, [...(byEdge.get(l.edge) ?? []), l.id]);
  for (const ids of byEdge.values()) {
    const a = ids.find((i) => lots[i].side === 1);
    const b = ids.find((i) => lots[i].side === -1);
    if (a !== undefined && b !== undefined) pairs.push([a, b]);
  }

  it('crosses on the crosswalk at a junction, not in the middle of the block', () => {
    expect(pairs.length).toBeGreaterThan(15);
    let checked = 0;
    for (const [ia, ib] of pairs) {
      const a = doorOfLot(ia);
      const b = doorOfLot(ib);
      const Le = router.edgeLength(a.edge);
      const viaA = (a.t + b.t) * Le;
      const viaB = (2 - a.t - b.t) * Le;
      const detour = Math.min(viaA, viaB) - Math.abs(a.t - b.t) * Le;
      if (detour > 55 || Le < 30) continue; // (a long detour is not taken: they cross where they are)
      const path = router.followPath(router.route(a, b), a, b, 'walk');
      const e = roads.edges[a.edge];
      const A = roads.nodes[e.a];
      const B = roads.nodes[e.b];
      const tx = (B.x - A.x) / Le;
      const tz = (B.z - A.z) / Le;
      const side = (x: number, z: number) => -(x - A.x) * tz + (z - A.z) * tx; // signed distance from the centre line
      const { pts } = path;
      let crossings = 0;
      let crossNode = -1;
      for (let i = 0; i + 3 < pts.length; i += 2) {
        const s0 = side(pts[i], pts[i + 1]);
        const s1 = side(pts[i + 2], pts[i + 3]);
        if (Math.abs(s0) < 1.5 || Math.abs(s1) < 1.5 || Math.sign(s0) === Math.sign(s1)) continue;
        crossings++;
        // where along the street it crosses: on the crosswalk, just outside a junction
        const mx = (pts[i] + pts[i + 2]) / 2;
        const mz = (pts[i + 1] + pts[i + 3]) / 2;
        const along = (mx - A.x) * tx + (mz - A.z) * tz;
        crossNode = along < Le / 2 ? e.a : e.b;
        const nearest = Math.min(along, Le - along);
        const pad = Math.max(...sig.armsOf(crossNode).map(half));
        expect(nearest, 'crossing distance from its junction').toBeLessThan(pad + 4);
        expect(nearest).toBeGreaterThan(pad);
      }
      expect(crossings).toBe(1);
      // at a signalled junction the crossing is a signal gate: they wait for the walk sign
      if (sig.isSignalled(crossNode)) expect(path.gates?.some((g) => g.kind === 'ped' && g.node === crossNode)).toBe(true);
      checked++;
    }
    expect(checked).toBeGreaterThan(8);
  });

});
