import type { Theme } from '../themes/schema';
import { extendDistricts, generateDistricts, type District } from './districts';
import { distToSegment, pointRectDist, type Pt } from './geom';
import { createLotPlacer, type Lot } from './lots';
import { createRoadGrower, roadWidth, type RoadGraph } from './roads';
import { Grid } from './spatial';
import { heightAt, isBuildable, slopeAt, waterDistance, type Terrain, type Tree } from './terrain';

export interface City {
  center: Pt & { y: number };
  /** Current extent of the road network; grows as the city expands. */
  radius: number;
  roads: RoadGraph;
  districts: District[];
  /** Includes dead lots (see Lot.dead); ids are indices. */
  lots: Lot[];
  /** All terrain trees; treeCleared[i] = 1 once tree i was removed for a road or lot. */
  trees: Tree[];
  treeCleared: Uint8Array;
  /** Bumped whenever roads, lots or cleared trees change so views know to rebuild. */
  version: number;
}

export interface Expansion {
  newEdges: number;
  newLots: number;
  killedLots: number;
}

export interface CityBuilder {
  city: City;
  /** Radius at which expansion stops (edge of usable map). */
  maxRadius: number;
  /** Grows the road network outward by one step and fills it with lots; null once maxRadius is reached. */
  extend(): Expansion | null;
  /** Grows roads and plots onto ground that has just become buildable (terraforming) within the current extent. */
  regrow(site: { x: number; z: number; radius: number }): Expansion;
}

/** Picks the founding site: flat, mostly-land surroundings, near water, near the middle of the map. */
export function findCityCenter(terrain: Terrain, theme: Theme): Pt & { y: number } {
  const { radius, maxSlope } = theme.roads;
  const half = terrain.size / 2;
  let best = { x: 0, z: 0 };
  let bestScore = -Infinity;
  for (let x = -half * 0.7; x <= half * 0.7; x += 16) {
    for (let z = -half * 0.7; z <= half * 0.7; z += 16) {
      if (!isBuildable(terrain, x, z, maxSlope)) continue;
      let land = 0;
      let slope = 0;
      let total = 0;
      for (const f of [0.4, 0.8])
        for (let k = 0; k < 8; k++) {
          const px = x + Math.cos((k * Math.PI) / 4) * radius * f;
          const pz = z + Math.sin((k * Math.PI) / 4) * radius * f;
          total++;
          if (isBuildable(terrain, px, pz, maxSlope)) land++;
          slope += slopeAt(terrain, px, pz);
        }
      const score =
        (land / total) * 3 -
        slope / total / maxSlope +
        0.6 * (1 - waterDistance(terrain, x, z, 120) / 120) -
        (0.8 * Math.hypot(x, z)) / half;
      if (score > bestScore) {
        bestScore = score;
        best = { x, z };
      }
    }
  }
  return { ...best, y: heightAt(terrain, best.x, best.z) };
}

export function createCityBuilder(terrain: Terrain, theme: Theme, seed: string | number): CityBuilder {
  const center = findCityCenter(terrain, theme);
  const grower = createRoadGrower(terrain, theme.roads, center, seed);
  const roads = grower.graph;
  // neighbourhood-sized districts: about one seed per 6 nodes (theme count is the cap), so downtown isn't a single block
  const seeds = Math.min(theme.districts.count, Math.max(4, Math.round(roads.nodes.length / 6)));
  const districts = generateDistricts(terrain, roads, center, theme.roads.radius, seeds, seed, theme.districts.coreRadius);
  const placer = createLotPlacer(terrain, roads, theme.roads, districts, theme.districts, seed, theme.streetscape.sidewalkWidth);
  const city: City = {
    center,
    radius: theme.roads.radius,
    roads,
    districts,
    lots: placer.lots,
    trees: terrain.trees,
    treeCleared: new Uint8Array(terrain.trees.length),
    version: 0,
  };

  const treeGrid = new Grid<number>(24);
  terrain.trees.forEach((t, i) => treeGrid.insert(i, t.x, t.z, t.x, t.z));
  const clearTrees = (edgeIdx: number[], lots: Lot[]) => {
    for (const i of edgeIdx) {
      const e = roads.edges[i];
      const A = roads.nodes[e.a];
      const B = roads.nodes[e.b];
      const r = roadWidth(theme.roads, e) / 2 + 1.5;
      for (const ti of treeGrid.query(Math.min(A.x, B.x) - r, Math.min(A.z, B.z) - r, Math.max(A.x, B.x) + r, Math.max(A.z, B.z) + r)) {
        const t = terrain.trees[ti];
        if (distToSegment(t.x, t.z, A.x, A.z, B.x, B.z) < r) city.treeCleared[ti] = 1;
      }
    }
    for (const l of lots) {
      const r = Math.hypot(l.w, l.d) / 2 + 2;
      for (const ti of treeGrid.query(l.x - r, l.z - r, l.x + r, l.z + r)) {
        const t = terrain.trees[ti];
        if (pointRectDist(l, t.x, t.z) < 1.5) city.treeCleared[ti] = 1;
      }
    }
  };

  if (districts.length > 0) {
    const all = roads.edges.map((_, i) => i);
    placer.addEdges(all);
    clearTrees(all, placer.lots);
  }

  const maxRadius = terrain.size / 2 - 24;
  const step = theme.roads.style === 'grid' ? theme.roads.spacing : theme.roads.spacing * 1.5;
  let round = 0;

  /** Districts, plots and cleared trees for roads the grower just added. */
  const absorb = (ext: { nodes: number[]; edges: number[] }, radius: number): Expansion => {
    if (ext.edges.length === 0) return { newEdges: 0, newLots: 0, killedLots: 0 };
    extendDistricts(terrain, roads, ext.nodes, districts, center, radius, Math.max(1, Math.ceil(ext.nodes.length / 8)), seed, round++, theme.districts.coreRadius);
    const { added, killed } = placer.addEdges(ext.edges);
    clearTrees(ext.edges, added);
    city.version++;
    return { newEdges: ext.edges.length, newLots: added.length, killedLots: killed.length };
  };

  return {
    city,
    maxRadius,
    extend() {
      if (city.radius >= maxRadius - 1 || districts.length === 0) return null;
      const target = Math.min(maxRadius, city.radius + step);
      const ext = grower.extend(target);
      city.radius = target;
      return absorb(ext, target);
    },
    regrow(site) {
      if (districts.length === 0) return { newEdges: 0, newLots: 0, killedLots: 0 };
      grower.revive?.(site.x, site.z, site.radius + 50);
      return absorb(grower.extend(city.radius), city.radius);
    },
  };
}

export const generateCity = (terrain: Terrain, theme: Theme, seed: string | number): City =>
  createCityBuilder(terrain, theme, seed).city;
