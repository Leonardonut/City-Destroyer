import type { Theme } from '../themes/schema';
import type { City } from './city';
import { distToSegment, pointRectDist } from './geom';
import type { Rng } from './rng';
import { Grid } from './spatial';
import { heightAt, isBuildable, markDirty, type Terrain } from './terrain';

/**
 * A job to make ground the city can build on: a hill is cut down and levelled, a bay or lake is filled in, or both.
 * Machines work the site for a few game days (the terrain changes gradually, from the middle outward), then the
 * road network grows onto the new land.
 */
export interface TerraformProject {
  id: number;
  x: number;
  z: number;
  radius: number;
  kind: 'level' | 'fill' | 'both';
  /** The height the ground is worked to. */
  targetY: number;
  /** 0 (untouched) to 1 (finished). */
  progress: number;
  /** Game days of work, at the pace of construction. */
  days: number;
  done: boolean;
  /** Ground heights in the site's bounding box (vertex indices, inclusive) before any work: row-major. */
  box: { i0: number; i1: number; j0: number; j1: number };
  before: Float32Array;
  /** How much ground is cut and how much is filled, in cubic metres (for the record). */
  cut: number;
  fill: number;
}

/** Where a project is worth starting, before it is set up. */
export interface TerraformSite {
  x: number;
  z: number;
  radius: number;
  targetY: number;
  blocked: number;
  kind: TerraformProject['kind'];
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** How far the ground is changed at distance `d` from the middle of a site of radius `r`: fully within the core, tapering to nothing at the rim. */
export const workedFraction = (d: number, r: number): number => 1 - smoothstep(0.45 * r, r, d);

/** The radius of site a theme's road spacing calls for: about a block. */
export const siteRadius = (theme: Theme): number => Math.min(105, Math.max(45, theme.roads.spacing * 1.1));

// a fixed pattern of sample points over a disc: the centre and concentric rings
const PATTERN: [number, number][] = [[0, 0]];
for (const [r, n] of [[0.3, 6], [0.55, 10], [0.8, 14], [0.97, 18]] as const)
  for (let k = 0; k < n; k++) PATTERN.push([Math.cos((k / n) * Math.PI * 2 + r) * r, Math.sin((k / n) * Math.PI * 2 + r) * r]);

/**
 * Looks round the edge of the built-up area for ground the city wants but cannot use, a hill or water, close enough to
 * the roads to be worth it: partly blocked (so there is something to gain) but partly usable (so there is somewhere
 * to anchor it), with no plot or road in the way and not so extreme that the work is absurd. Null if there is none.
 */
export function findTerraformSite(terrain: Terrain, city: City, theme: Theme, rng: Rng, earlier: readonly { x: number; z: number; radius: number }[] = []): TerraformSite | null {
  const rho = siteRadius(theme);
  const R = city.radius;
  const half = terrain.size / 2 - rho - 16;
  const lots = city.lots.filter((l) => !l.dead);
  const lotGrid = new Grid<number>(64);
  lots.forEach((l, i) => lotGrid.insert(i, l.x - 40, l.z - 40, l.x + 40, l.z + 40));
  const { nodes, edges } = city.roads;
  const edgeGrid = new Grid<number>(96);
  edges.forEach((e, i) => {
    const A = nodes[e.a];
    const B = nodes[e.b];
    edgeGrid.insert(i, Math.min(A.x, B.x) - 20, Math.min(A.z, B.z) - 20, Math.max(A.x, B.x) + 20, Math.max(A.z, B.z) + 20);
  });
  const clear = (x: number, z: number): boolean => {
    for (const i of lotGrid.query(x - rho, z - rho, x + rho, z + rho)) if (pointRectDist(lots[i], x, z) < rho + 6) return false;
    for (const i of edgeGrid.query(x - rho, z - rho, x + rho, z + rho)) {
      const e = edges[i];
      if (distToSegment(x, z, nodes[e.a].x, nodes[e.a].z, nodes[e.b].x, nodes[e.b].z) < rho + 6) return false;
    }
    return true;
  };
  const nearestNode = (x: number, z: number) => nodes.reduce((d, n) => Math.min(d, Math.hypot(n.x - x, n.z - z)), Infinity);
  const landLine = terrain.waterLevel + 0.02 * terrain.maxHeight;

  let best: TerraformSite | null = null;
  let bestScore = -Infinity;
  const turn = rng.range(0, Math.PI * 2);
  for (let k = 0; k < 24; k++)
    for (const f of [0.55, 0.8, 1]) {
      const a = turn + (k / 24) * Math.PI * 2;
      const x = city.center.x + Math.cos(a) * R * f;
      const z = city.center.z + Math.sin(a) * R * f;
      if (Math.abs(x) > half || Math.abs(z) > half) continue;
      if (nearestNode(x, z) > rho + 80) continue; // too far for the roads to reach
      if (earlier.some((p) => Math.hypot(p.x - x, p.z - z) < 1.3 * (rho + p.radius))) continue; // not on top of an earlier job
      if (!clear(x, z)) continue;
      let blocked = 0;
      const usable: number[] = [];
      let lowest = Infinity;
      let highest = -Infinity;
      for (const [px, pz] of PATTERN) {
        const sx = x + px * rho;
        const sz = z + pz * rho;
        const h = heightAt(terrain, sx, sz);
        lowest = Math.min(lowest, h);
        highest = Math.max(highest, h);
        if (isBuildable(terrain, sx, sz, theme.roads.maxSlope)) usable.push(h);
        else blocked++;
      }
      const frac = blocked / PATTERN.length;
      if (frac < 0.3 || frac > 0.8 || usable.length < 6) continue;
      usable.sort((p, q) => p - q);
      const targetY = Math.max(usable[usable.length >> 1], landLine + 0.9);
      const cut = highest - targetY;
      const fill = targetY - lowest;
      if (cut > 18 || fill > 10) continue;
      const kind: TerraformProject['kind'] = cut > 1.5 && fill > 1.5 ? 'both' : fill > cut ? 'fill' : 'level';
      const score =
        frac - 0.02 * (Math.max(0, cut) + Math.max(0, fill)) + 0.3 * (1 - nearestNode(x, z) / (rho + 80)) - 0.35 * (Math.hypot(x - city.center.x, z - city.center.z) / Math.max(R, 1)) + rng.next() * 0.05;
      if (score > bestScore) {
        bestScore = score;
        best = { x, z, radius: rho, targetY, blocked: frac, kind };
      }
    }
  return best;
}

/** Sets a project up: remembers the ground as it is, and works out how much earth moves. */
export function startTerraform(terrain: Terrain, id: number, site: TerraformSite): TerraformProject {
  const n = terrain.cells + 1;
  const toIndex = (v: number) => v / terrain.cellSize + terrain.cells / 2;
  const i0 = Math.max(0, Math.floor(toIndex(site.x - site.radius)));
  const i1 = Math.min(terrain.cells, Math.ceil(toIndex(site.x + site.radius)));
  const j0 = Math.max(0, Math.floor(toIndex(site.z - site.radius)));
  const j1 = Math.min(terrain.cells, Math.ceil(toIndex(site.z + site.radius)));
  const before = new Float32Array((i1 - i0 + 1) * (j1 - j0 + 1));
  let cut = 0;
  let fill = 0;
  const cell = terrain.cellSize * terrain.cellSize;
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const h = terrain.heights[j * n + i];
      before[(j - j0) * (i1 - i0 + 1) + (i - i0)] = h;
      const d = Math.hypot((i - terrain.cells / 2) * terrain.cellSize - site.x, (j - terrain.cells / 2) * terrain.cellSize - site.z);
      const change = (site.targetY - h) * workedFraction(d, site.radius);
      if (change > 0) fill += change * cell;
      else cut -= change * cell;
    }
  return {
    id, x: site.x, z: site.z, radius: site.radius, kind: site.kind, targetY: site.targetY, progress: 0,
    days: 7 + 5 * site.blocked, done: false, box: { i0, i1, j0, j1 }, before, cut, fill,
  };
}

/**
 * Works the ground to `progress` (0..1). The middle is finished first and the work spreads out to the rim, so a
 * hill is seen to shrink and a bay to fill in. `terrain.dirty` and `terrain.version` tell the renderer what changed.
 */
export function applyTerraform(terrain: Terrain, p: TerraformProject, progress: number): void {
  const n = terrain.cells + 1;
  const { i0, i1, j0, j1 } = p.box;
  const w = i1 - i0 + 1;
  if (!terrain.earth) terrain.earth = new Float32Array(n * n);
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const d = Math.hypot((i - terrain.cells / 2) * terrain.cellSize - p.x, (j - terrain.cells / 2) * terrain.cellSize - p.z);
      const worked = workedFraction(d, p.radius);
      if (worked <= 0) continue;
      // the work front sweeps outward: the core is done by progress ~0.65, the rim by 1
      const local = smoothstep(0, 1, Math.min(1, Math.max(0, progress * 1.5 - (d / p.radius) * 0.5)));
      const h0 = p.before[(j - j0) * w + (i - i0)];
      terrain.heights[j * n + i] = h0 + (p.targetY - h0) * worked * local;
      // bare earth while it is being worked, a little less once the work is over
      terrain.earth[j * n + i] = Math.min(1, worked * 1.6) * (progress >= 1 ? 0.45 : 0.9);
    }
  markDirty(terrain, i0, i1, j0, j1);
}
