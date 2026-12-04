import type { DistrictsConfig, DistrictType, RoadsConfig } from '../themes/schema';
import { districtAt, type District } from './districts';
import { rectCorners, rectsOverlap, segmentRectDist, type Rect } from './geom';
import { makeRng } from './rng';
import { roadWidth, type RoadGraph } from './roads';
import { Grid } from './spatial';
import { heightAt, isLand, type Terrain } from './terrain';

export interface Lot extends Rect {
  id: number;
  /** Average ground height under the lot. */
  y: number;
  /** Which side of its road the lot sits on (+1 left of a->b, -1 right). */
  side: 1 | -1;
  edge: number;
  district: number;
  type: DistrictType;
  /** Set when a later road was built across this lot; it stays in the array so ids remain indices. */
  dead?: boolean;
}

/** Gap between a lot and the road that fronts it, other roads, and neighbouring lots. */
export const LOT_GAP = 0.5;
/** The last lot on a frontage may be squeezed to fill it, down to this fraction of the district's minimum width. */
export const MIN_FILL = 0.75;
/** ...or stretched, up to this multiple of the district's maximum width, when nothing else would fit in what remains. */
export const MAX_FILL = 1.35;

export interface LotPlacer {
  /** All lots ever placed, including dead ones. */
  lots: Lot[];
  /** Places lots along roads (indices into roads.edges) that were just added; kills lots those roads cut through. */
  addEdges(edgeIndices: number[]): { added: Lot[]; killed: Lot[] };
}

/**
 * Packs oriented rectangular lots along both sides of roads, skipping water, slopes and collisions.
 * Incremental: call addEdges again as the road network grows. `districts` may gain seeds between calls.
 */
export function createLotPlacer(
  terrain: Terrain,
  roads: RoadGraph,
  roadsCfg: RoadsConfig,
  districts: District[],
  dcfg: DistrictsConfig,
  seed: string | number,
  /** Sidewalk width: lots keep clear of the road plus its sidewalk. */
  sidewalk = 1.3,
): LotPlacer {
  const rng = makeRng(seed, 'lots');
  const clearance = sidewalk + 0.2;
  const maxHalf = Math.max(roadsCfg.width, roadsCfg.mainWidth) / 2;
  const edgeGrid = new Grid<number>(48);
  const lotGrid = new Grid<Lot>(32);
  const lots: Lot[] = [];

  const fits = (r: Rect): boolean => {
    const corners = rectCorners(r);
    if (![r, ...corners].every((p) => isLand(terrain, p.x, p.z))) return false;
    const hs = [r, ...corners].map((p) => heightAt(terrain, p.x, p.z));
    if ((Math.max(...hs) - Math.min(...hs)) / Math.max(r.w, r.d) > roadsCfg.maxSlope) return false;

    const reach = Math.hypot(r.w, r.d) / 2 + maxHalf + 2;
    for (const i of edgeGrid.query(r.x - reach, r.z - reach, r.x + reach, r.z + reach)) {
      const e = roads.edges[i];
      const A = roads.nodes[e.a];
      const B = roads.nodes[e.b];
      if (segmentRectDist(r, A.x, A.z, B.x, B.z) < roadWidth(roadsCfg, e) / 2 + clearance) return false;
    }
    const lr = Math.hypot(r.w, r.d) / 2 + 1;
    return !lotGrid.query(r.x - lr, r.z - lr, r.x + lr, r.z + lr).some((o) => !o.dead && rectsOverlap(r, o, LOT_GAP));
  };

  const addEdges = (edgeIndices: number[]) => {
    const added: Lot[] = [];
    const killed: Lot[] = [];
    for (const i of edgeIndices) {
      const A = roads.nodes[roads.edges[i].a];
      const B = roads.nodes[roads.edges[i].b];
      edgeGrid.insert(i, Math.min(A.x, B.x), Math.min(A.z, B.z), Math.max(A.x, B.x), Math.max(A.z, B.z));
    }
    // a new road may run through lots that were placed before it existed
    for (const i of edgeIndices) {
      const e = roads.edges[i];
      const A = roads.nodes[e.a];
      const B = roads.nodes[e.b];
      const reach = 60;
      for (const lot of lotGrid.query(Math.min(A.x, B.x) - reach, Math.min(A.z, B.z) - reach, Math.max(A.x, B.x) + reach, Math.max(A.z, B.z) + reach))
        if (!lot.dead && segmentRectDist(lot, A.x, A.z, B.x, B.z) < roadWidth(roadsCfg, e) / 2 + clearance) {
          lot.dead = true;
          killed.push(lot);
        }
    }

    for (const edge of edgeIndices) {
      const e = roads.edges[edge];
      const A = roads.nodes[e.a];
      const B = roads.nodes[e.b];
      const L = Math.hypot(B.x - A.x, B.z - A.z);
      if (L < 1) continue;
      const tx = (B.x - A.x) / L;
      const tz = (B.z - A.z) / L;
      const nx = -tz;
      const nz = tx;
      const half = roadWidth(roadsCfg, e) / 2;

      for (const side of [1, -1] as const) {
        let s = 0; // junction clearance is enforced by fits(), which sees the crossing roads
        while (s < L) {
          // size the lot by the district it will mostly sit in
          const probe = { x: A.x + tx * (s + 5) + nx * side * (half + 8), z: A.z + tz * (s + 5) + nz * side * (half + 8) };
          const district = districtAt(districts, probe.x, probe.z);
          const type = districts[district].type;
          const tc = dcfg.types[type];
          let w = rng.range(...tc.lotWidth);
          const d = rng.range(...tc.lotDepth);
          // fill what is left of the frontage (minus the crossing road at the far end) instead of leaving a gap too small for a normal lot
          const room = L - s - (maxHalf + clearance);
          if (w > room) {
            if (room < tc.lotWidth[0] * MIN_FILL) break;
            w = room;
          } else if (room - w < tc.lotWidth[0] * MIN_FILL && room <= tc.lotWidth[1] * MAX_FILL) w = room; // nothing else would fit after this lot

          const off = half + clearance + d / 2;
          const mid = s + w / 2;
          const rect: Rect = {
            x: A.x + tx * mid + nx * side * off,
            z: A.z + tz * mid + nz * side * off,
            w,
            d,
            angle: Math.atan2(tz, tx),
          };
          if (!fits(rect)) {
            s += 4;
            continue;
          }
          const y = [rect, ...rectCorners(rect)].reduce((sum, p) => sum + heightAt(terrain, p.x, p.z), 0) / 5;
          const lot: Lot = { ...rect, id: lots.length, y, side, edge, district, type };
          lots.push(lot);
          added.push(lot);
          const r = Math.hypot(w, d) / 2 + 1;
          lotGrid.insert(lot, lot.x - r, lot.z - r, lot.x + r, lot.z + r);
          s += w + rng.range(0.5, 1.5);
        }
      }
    }
    return { added, killed };
  };

  return { lots, addEdges };
}

/** One-shot placement along every road. */
export function generateLots(
  terrain: Terrain,
  roads: RoadGraph,
  roadsCfg: RoadsConfig,
  districts: District[],
  dcfg: DistrictsConfig,
  seed: string | number,
): Lot[] {
  if (roads.edges.length === 0 || districts.length === 0) return [];
  const placer = createLotPlacer(terrain, roads, roadsCfg, districts, dcfg, seed);
  placer.addEdges(roads.edges.map((_, i) => i));
  return placer.lots;
}
