import type { PropKind, Theme } from '../themes/schema';
import type { City } from './city';
import { distToSegment, pointRectDist } from './geom';
import type { Lot } from './lots';
import { makeRng, type Rng } from './rng';
import { roadWidth } from './roads';
import { Grid } from './spatial';
import { isLand, type Terrain } from './terrain';

export type StreetKind = 'light' | 'tree' | 'signal' | 'parked' | 'fountain' | 'palm' | 'umbrella' | 'towel' | 'sunbather' | 'bather' | 'lifeguard' | 'volleyball' | PropKind;

export interface Prop {
  kind: StreetKind;
  x: number;
  z: number;
  /** Direction the prop faces (towards the road), radians. */
  angle: number;
  scale: number;
  /** Small integer for visual variety (tree shape, bench orientation quirks). */
  variant: number;
  edge: number;
  /** Traffic signals: the junction, the road they control, and which way the head and the pedestrian signal face. */
  signal?: { node: number; arm: number; group: 0 | 1; face: number; cross: number };
}

/** Half-width of the widest road at each node: furniture and sidewalks keep this far from junctions. */
export function junctionRadius(city: City, theme: Theme): number[] {
  const r = city.roads.nodes.map(() => 0);
  for (const e of city.roads.edges) {
    const h = roadWidth(theme.roads, e) / 2;
    r[e.a] = Math.max(r[e.a], h);
    r[e.b] = Math.max(r[e.b], h);
  }
  return r;
}

/**
 * Street lights, benches, bins, hydrants, bus stops, planters, barrels, crates, wells and street trees along the
 * sidewalks. Placement uses one random stream per road segment, so a segment's furniture does not depend on the others.
 */
export function generateStreetscape(terrain: Terrain, city: City, theme: Theme, seed: string | number): Prop[] {
  const cfg = theme.streetscape;
  const { nodes, edges } = city.roads;
  const pad = junctionRadius(city, theme);
  const edgeGrid = new Grid<number>(48);
  edges.forEach((e, i) => {
    const A = nodes[e.a];
    const B = nodes[e.b];
    edgeGrid.insert(i, Math.min(A.x, B.x), Math.min(A.z, B.z), Math.max(A.x, B.x), Math.max(A.z, B.z));
  });
  const lotGrid = new Grid<Lot>(32);
  for (const l of city.lots) {
    if (l.dead) continue;
    const r = Math.hypot(l.w, l.d) / 2 + 1;
    lotGrid.insert(l, l.x - r, l.z - r, l.x + r, l.z + r);
  }

  const clear = (x: number, z: number): boolean => {
    if (!isLand(terrain, x, z)) return false;
    for (const i of edgeGrid.query(x - 14, z - 14, x + 14, z + 14)) {
      const e = edges[i];
      const A = nodes[e.a];
      const B = nodes[e.b];
      if (distToSegment(x, z, A.x, A.z, B.x, B.z) < roadWidth(theme.roads, e) / 2 + 0.3) return false;
    }
    return !lotGrid.query(x - 1, z - 1, x + 1, z + 1).some((l) => pointRectDist(l, x, z) < 0.3);
  };

  const busy = (x: number, z: number): boolean =>
    lotGrid.query(x - 12, z - 12, x + 12, z + 12).some((l) => (l.type === 'commercial' || l.type === 'civic') && pointRectDist(l, x, z) < 12);

  const pickProp = (rng: Rng, nearShops: boolean): PropKind => {
    const w = cfg.props.map((p) => {
      if (p.kind === 'cafe' || p.kind === 'kiosk') return nearShops ? p.weight * 3 : 0; // outdoor seating and kiosks only where the shops are
      return p.weight * (nearShops && (p.kind === 'bench' || p.kind === 'bin' || p.kind === 'busstop') ? 3 : 1);
    });
    let roll = rng.next() * w.reduce((a, b) => a + b, 0);
    const idx = w.findIndex((x) => (roll -= x) < 0);
    return cfg.props[idx < 0 ? w.length - 1 : idx].kind;
  };

  const out: Prop[] = [];
  edges.forEach((e, i) => {
    const A = nodes[e.a];
    const B = nodes[e.b];
    const L = Math.hypot(B.x - A.x, B.z - A.z);
    const tA = pad[e.a] + 1.5;
    const tB = pad[e.b] + 1.5;
    if (L - tA - tB < 4) return;
    const tx = (B.x - A.x) / L;
    const tz = (B.z - A.z) / L;
    const nx = -tz;
    const nz = tx;
    const half = roadWidth(theme.roads, e) / 2;
    const sw = cfg.sidewalkWidth;
    const rng = makeRng(seed, `street-${i}`);
    const phase = rng.range(0, cfg.lightSpacing);

    for (const side of [1, -1] as const) {
      const taken: number[] = []; // positions along this side already used, to keep furniture apart
      const free = (s: number, gap: number) => taken.every((t) => Math.abs(t - s) >= gap);
      const at = (s: number, offset: number) => ({ x: A.x + tx * s + nx * side * offset, z: A.z + tz * s + nz * side * offset });
      const facing = Math.atan2(-nz * side, -nx * side);
      const place = (kind: StreetKind, s: number, offset: number, scale = 1): boolean => {
        const p = at(s, offset);
        if (!clear(p.x, p.z)) return false;
        out.push({ kind, x: p.x, z: p.z, angle: facing, scale, variant: rng.int(0, 3), edge: i });
        taken.push(s);
        return true;
      };

      // lights alternate sides so the road is lit evenly
      for (let k = 0, s = tA + phase; s < L - tB; k++, s += cfg.lightSpacing) if ((k + (side === 1 ? 0 : 1)) % 2 === 0) place('light', s, half + sw * 0.5);

      // benches, bins, hydrants, bus stops... clustered near shops and civic buildings
      for (let s = tA + rng.range(2, cfg.propSpacing); s < L - tB; s += cfg.propSpacing * rng.range(0.8, 1.3)) {
        if (!free(s, 3)) continue;
        const p = at(s, half + sw * 0.4);
        place(pickProp(rng, busy(p.x, p.z)), s, half + sw * 0.4, rng.range(0.9, 1.1));
      }

      // street trees
      if (cfg.treeSpacing > 0)
        for (let s = tA + rng.range(1, cfg.treeSpacing); s < L - tB; s += cfg.treeSpacing * rng.range(0.85, 1.2))
          if (free(s, 3)) {
            const p = at(s, half + sw * 0.6);
            // downtown is paved: keep only the odd tree between the towers
            if (busy(p.x, p.z) && rng.next() < 0.8) continue;
            place('tree', s, half + sw * 0.6, rng.range(0.8, 1.2));
          }
    }
  });
  return out;
}
