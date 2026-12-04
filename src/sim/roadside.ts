import type { Theme } from '../themes/schema';
import type { City } from './city';
import { makeRng } from './rng';
import { roadWidth } from './roads';
import { Router } from './routing';
import { Signals } from './signals';
import { junctionRadius, type Prop } from './streetscape';
import { isLand, type Terrain } from './terrain';

/** Spacing of kerbside parking spaces along a street. */
export const PARKING_SPACE = 6.4;

/**
 * The rest of what lines a street: traffic signals on the corners of every junction where roads meet, and cars (or
 * carts) parked in the kerb lane of side streets. Kept apart from the sidewalk furniture because these stand in
 * junctions and on the roadway. Deterministic per road segment, like the furniture.
 */
export function generateRoadside(terrain: Terrain, city: City, theme: Theme, seed: string | number): Prop[] {
  const cfg = theme.streetscape;
  const { nodes, edges } = city.roads;
  const out: Prop[] = [];

  if (cfg.signals) {
    const half = (e: number) => roadWidth(theme.roads, edges[e]) / 2;
    const router = new Router(city.roads, { half, sidewalk: cfg.sidewalkWidth });
    const phases = new Signals(city.roads, true, half);
    const arms = nodes.map(() => 0);
    for (const e of edges) (arms[e.a]++, arms[e.b]++);
    for (const n of nodes) {
      if (arms[n.id] < 3) continue;
      // a signal on each corner, facing the middle of the junction; poles on opposite corners share a phase
      for (let k = 0; k < arms[n.id]; k++) {
        const c = router.cornerInfo(n.id, k);
        if (!isLand(terrain, c.x, c.z)) continue;
        // the head faces drivers coming in along the road it controls; the pedestrian signal faces along the crossing of that road
        const e = edges[c.arm];
        const far = nodes[e.a === n.id ? e.b : e.a];
        const ul = Math.hypot(far.x - n.x, far.z - n.z) || 1;
        const ux = (far.x - n.x) / ul;
        const uz = (far.z - n.z) / ul;
        const side = (c.x - n.x) * -uz + (c.z - n.z) * ux;
        const cross = Math.atan2(side > 0 ? -ux : ux, side > 0 ? uz : -uz);
        out.push({
          kind: 'signal', x: c.x, z: c.z, angle: Math.atan2(n.z - c.z, n.x - c.x), scale: 1, variant: 0, edge: c.arm,
          signal: { node: n.id, arm: c.arm, group: phases.groupOf(n.id, c.arm), face: Math.atan2(uz, ux), cross },
        });
      }
    }
  }

  if (cfg.parked > 0) {
    const pad = junctionRadius(city, theme);
    edges.forEach((e, i) => {
      if (e.main) return; // avenues keep their kerbs clear
      const A = nodes[e.a];
      const B = nodes[e.b];
      const L = Math.hypot(B.x - A.x, B.z - A.z);
      if (L < 20) return;
      const tx = (B.x - A.x) / L;
      const tz = (B.z - A.z) / L;
      const half = roadWidth(theme.roads, e) / 2;
      const rng = makeRng(seed, `parked-${i}`);
      for (const side of [1, -1] as const) {
        // right-hand traffic: the car on the right of the direction a-to-b points that way, the other side points back
        const angle = Math.atan2(tz * side, tx * side);
        const off = side * (half - 0.95);
        for (let s = pad[e.a] + 5 + rng.range(0, 3); s < L - pad[e.b] - 5; s += PARKING_SPACE) {
          if (rng.next() >= cfg.parked) continue;
          const x = A.x + tx * s - tz * off;
          const z = A.z + tz * s + tx * off;
          if (!isLand(terrain, x, z)) continue;
          out.push({ kind: 'parked', x, z, angle, scale: rng.range(0.95, 1.05), variant: rng.int(0, 7), edge: i });
        }
      }
    });
  }
  return out;
}
