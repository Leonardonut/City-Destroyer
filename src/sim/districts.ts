import type { DistrictType } from '../themes/schema';
import type { Pt } from './geom';
import { makeRng, type Rng } from './rng';
import type { RoadGraph, RoadNode } from './roads';
import { heightAt, waterDistance, type Terrain } from './terrain';

export interface District {
  id: number;
  type: DistrictType;
  x: number;
  z: number;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Picks well-spread seed nodes (farthest-point sampling) and types them by land value:
 * centre = downtown commercial, nearest other seed = civic, then rich/industrial/slums/residential by
 * distance from centre, water proximity and elevation. A location belongs to its nearest seed.
 */
export function generateDistricts(
  terrain: Terrain,
  roads: RoadGraph,
  center: Pt,
  radius: number,
  count: number,
  seed: string | number,
  coreRadius = 0,
): District[] {
  const districts: District[] = [];
  addSeeds(terrain, roads.nodes, roads.nodes.map((n) => n.id), districts, center, radius, count, makeRng(seed, 'districts'), true, coreRadius);
  return districts;
}

/** Adds up to `count` new seeds among `nodeIds` (freshly built roads), spread away from the existing seeds. */
export function extendDistricts(
  terrain: Terrain,
  roads: RoadGraph,
  nodeIds: number[],
  districts: District[],
  center: Pt,
  radius: number,
  count: number,
  seed: string | number,
  round: number,
  coreRadius = 0,
): void {
  addSeeds(terrain, roads.nodes, nodeIds, districts, center, radius, count, makeRng(seed, `districts-${round}`), false, coreRadius);
}

function addSeeds(
  terrain: Terrain,
  nodes: RoadNode[],
  candidates: number[],
  districts: District[],
  center: Pt,
  radius: number,
  count: number,
  rng: Rng,
  initial: boolean,
  coreRadius: number,
): void {
  if (candidates.length === 0) return;
  const dist = (i: number, j: number) => Math.hypot(nodes[i].x - nodes[j].x, nodes[i].z - nodes[j].z);
  const minD = candidates.map((i) =>
    districts.reduce((m, d) => Math.min(m, Math.hypot(nodes[i].x - d.x, nodes[i].z - d.z)), Infinity),
  );
  const chosen: number[] = [];
  const choose = (k: number) => {
    chosen.push(candidates[k]);
    for (let j = 0; j < candidates.length; j++) minD[j] = Math.min(minD[j], dist(candidates[j], candidates[k]));
  };
  if (initial) {
    let first = 0;
    const dc = (k: number) => Math.hypot(nodes[candidates[k]].x - center.x, nodes[candidates[k]].z - center.z);
    for (let k = 1; k < candidates.length; k++) if (dc(k) < dc(first)) first = k;
    choose(first);
  }
  while (chosen.length < Math.min(count, candidates.length)) {
    const top = [...minD.keys()].sort((i, j) => minD[j] - minD[i]).slice(0, 3);
    const pick = rng.pick(top);
    if (minD[pick] < 1) break;
    choose(pick);
  }

  const centerH = heightAt(terrain, center.x, center.z);
  const dCenter = (i: number) => Math.hypot(nodes[i].x - center.x, nodes[i].z - center.z) / radius;
  const first = initial ? chosen[0] : -1;
  const others = chosen.slice(1);
  const civic = initial && others.length ? others.reduce((a, b) => (dCenter(b) < dCenter(a) ? b : a)) : -1;

  const typeOf = (i: number): DistrictType => {
    if (i === first) return 'commercial';
    if (i === civic) return 'civic';
    const n = nodes[i];
    if (coreRadius > 0 && Math.hypot(n.x - center.x, n.z - center.z) < coreRadius) return coreType(rng);
    const d = dCenter(i);
    const wet = 1 - waterDistance(terrain, n.x, n.z, 80) / 80;
    const high = clamp01((heightAt(terrain, n.x, n.z) - centerH) / (0.25 * terrain.maxHeight));
    const scores: [DistrictType, number][] = [
      ['residential', 0.75],
      ['commercial', 1.9 - 3 * d],
      ['rich', 0.9 * wet + 0.8 * high - 0.35],
      ['industrial', 1.2 * (d - 0.4) + 0.3 * wet],
      ['slums', 1.4 * (d - 0.6) - 0.4 * wet],
    ];
    const noisy = scores.map(([type, v]): [DistrictType, number] => [type, v + rng.range(0, 0.5)]);
    return noisy.reduce((best, s) => (s[1] > best[1] ? s : best))[0];
  };

  /** Downtown is dense mixed use: mostly offices and shops, a lot of residential towers, some luxury. */
  const coreType = (r: Rng): DistrictType => {
    const roll = r.next();
    return roll < 0.5 ? 'commercial' : roll < 0.9 ? 'residential' : 'rich';
  };
  const types = chosen.map(typeOf);
  if (initial) {
    // a starting town must be able to house people: at least a third of the seeds are housing, converted nearest the centre first
    const isHousing = (t: DistrictType) => t === 'residential' || t === 'rich' || t === 'slums';
    const convertible = [...chosen.keys()]
      .filter((k) => chosen[k] !== first && chosen[k] !== civic && !isHousing(types[k]))
      .sort((a, b) => dCenter(chosen[a]) - dCenter(chosen[b]));
    let housing = types.filter(isHousing).length;
    while (housing < Math.ceil(types.length / 3) && convertible.length) {
      types[convertible.shift()!] = 'residential';
      housing++;
    }
  }
  chosen.forEach((i, k) => districts.push({ id: districts.length, type: types[k], x: nodes[i].x, z: nodes[i].z }));

  // seed every part of the core so no block falls into a far-off neighbourhood's cell (which would make it suburban)
  if (coreRadius > 0) {
    const inCore = candidates
      .filter((i) => Math.hypot(nodes[i].x - center.x, nodes[i].z - center.z) < coreRadius)
      .sort((a, b) => Math.hypot(nodes[a].x - center.x, nodes[a].z - center.z) - Math.hypot(nodes[b].x - center.x, nodes[b].z - center.z));
    for (const i of inCore) {
      const covered = districts.some((d) => Math.hypot(d.x - nodes[i].x, d.z - nodes[i].z) < 45 && d.type !== 'industrial' && d.type !== 'slums');
      if (!covered) districts.push({ id: districts.length, type: coreType(rng), x: nodes[i].x, z: nodes[i].z });
    }
  }
}

/** Index of the district seed nearest to (x, z). */
export function districtAt(districts: District[], x: number, z: number): number {
  let best = 0;
  let bestD = Infinity;
  for (const d of districts) {
    const dd = (d.x - x) ** 2 + (d.z - z) ** 2;
    if (dd < bestD) {
      bestD = dd;
      best = d.id;
    }
  }
  return best;
}
