import type { TerrainConfig } from '../themes/schema';
import { fbm, makeNoise2D } from './noise';
import { makeRng } from './rng';

export interface Tree {
  x: number;
  z: number;
  scale: number;
}

export interface Terrain {
  /** Grid cells per side; heights has (cells+1)^2 samples, row-major: heights[j * (cells + 1) + i]. */
  cells: number;
  cellSize: number;
  /** World width/depth. The map is centred on the origin. */
  size: number;
  heights: Float32Array;
  waterLevel: number;
  maxHeight: number;
  trees: Tree[];
  /** Bumped whenever the ground is reshaped (terraforming). */
  version: number;
  /** The vertex box (inclusive) changed since the renderer last looked, or null. */
  dirty: { i0: number; i1: number; j0: number; j1: number } | null;
  /** Per vertex, 0..1: how much of the ground is bare worked earth (set by terraforming). */
  earth?: Float32Array;
  /** Per vertex, 0..1: how scorched the ground is (set by a meteor strike). */
  char?: Float32Array;
}

/** Records that vertices in a box changed, for the renderer, and bumps the version. */
export function markDirty(t: Terrain, i0: number, i1: number, j0: number, j1: number): void {
  const d = t.dirty;
  t.dirty = d ? { i0: Math.min(d.i0, i0), i1: Math.max(d.i1, i1), j0: Math.min(d.j0, j0), j1: Math.max(d.j1, j1) } : { i0, i1, j0, j1 };
  t.version++;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

export function generateTerrain(cfg: TerrainConfig, seed: string | number, cells = 384, cellSize = 4): Terrain {
  const n = cells + 1;
  const size = cells * cellSize;
  const half = size / 2;
  const heightNoise = makeNoise2D(makeRng(seed, 'height'));
  const forestNoise = makeNoise2D(makeRng(seed, 'forest'));
  const heights = new Float32Array(n * n);
  const toWorld = (i: number) => (i - cells / 2) * cellSize;

  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = toWorld(i);
      const z = toWorld(j);
      const e = fbm(heightNoise, x * cfg.frequency, z * cfg.frequency, cfg.octaves, 2, cfg.gain) * 0.5 + 0.5;
      const falloff = smoothstep(0.4, 1, Math.hypot(x, z) / half) * cfg.islandFalloff;
      heights[j * n + i] = clamp01(e - falloff) * cfg.elevation;
    }
  }

  const waterLevel = cfg.seaLevel * cfg.elevation;
  const treeRng = makeRng(seed, 'trees');
  const terrain: Terrain = { cells, cellSize, size, heights, waterLevel, maxHeight: cfg.elevation, trees: [], version: 0, dirty: null };
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      const h = heights[j * n + i];
      if (h < waterLevel + 0.04 * cfg.elevation || h > 0.8 * cfg.elevation) continue;
      const slope = Math.max(Math.abs(heights[j * n + i + 1] - h), Math.abs(heights[(j + 1) * n + i] - h)) / cellSize;
      if (slope > 0.6) continue;
      const f = fbm(forestNoise, toWorld(i) * 0.02, toWorld(j) * 0.02, 3) * 0.5 + 0.5;
      if (!treeRng.chance(cfg.forestDensity * smoothstep(0.4, 0.6, f))) continue;
      const x = toWorld(i) + treeRng.next() * cellSize;
      const z = toWorld(j) + treeRng.next() * cellSize;
      const scale = treeRng.range(0.8, 1.4);
      // the jittered spot can slope below the cell corner we tested, so re-check it
      if (heightAt(terrain, x, z) > waterLevel + 0.02 * cfg.elevation) terrain.trees.push({ x, z, scale });
    }
  }

  return terrain;
}

/**
 * Ground height at world (x, z); clamps outside the map. Each grid cell is two triangles split along the same diagonal the
 * terrain mesh uses (see terrainView), so this is exactly the height of the surface that is drawn: anything set down at
 * this height sits on the ground, not above or below it.
 */
export function heightAt(t: Terrain, x: number, z: number): number {
  const n = t.cells + 1;
  const gx = Math.min(t.cells, Math.max(0, x / t.cellSize + t.cells / 2));
  const gz = Math.min(t.cells, Math.max(0, z / t.cellSize + t.cells / 2));
  const i = Math.min(t.cells - 1, Math.floor(gx));
  const j = Math.min(t.cells - 1, Math.floor(gz));
  const fx = gx - i;
  const fz = gz - j;
  const h = t.heights;
  const h00 = h[j * n + i];
  const h10 = h[j * n + i + 1];
  const h01 = h[(j + 1) * n + i];
  if (fx + fz <= 1) return h00 + (h10 - h00) * fx + (h01 - h00) * fz;
  const h11 = h[(j + 1) * n + i + 1];
  return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
}

/** The lowest and highest ground under a rotated rectangle (sampled on a grid about every 2 m, edges included). */
export function heightRange(t: Terrain, x: number, z: number, w: number, d: number, angle: number): { min: number; max: number } {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const nu = Math.max(2, Math.ceil(w / 2) + 1);
  const nv = Math.max(2, Math.ceil(d / 2) + 1);
  let min = Infinity;
  let max = -Infinity;
  for (let a = 0; a < nu; a++)
    for (let b = 0; b < nv; b++) {
      const lx = (a / (nu - 1) - 0.5) * w;
      const lz = (b / (nv - 1) - 0.5) * d;
      const y = heightAt(t, x + lx * c - lz * s, z + lx * s + lz * c);
      if (y < min) min = y;
      if (y > max) max = y;
    }
  return { min, max };
}

/** Ground steepness (rise/run) at world (x, z). */
export function slopeAt(t: Terrain, x: number, z: number): number {
  const d = t.cellSize / 2;
  return Math.hypot(
    (heightAt(t, x + d, z) - heightAt(t, x - d, z)) / (2 * d),
    (heightAt(t, x, z + d) - heightAt(t, x, z - d)) / (2 * d),
  );
}

/** Inside the map (with an edge margin) and above the beach line. */
export function isLand(t: Terrain, x: number, z: number): boolean {
  const lim = t.size / 2 - 8;
  return Math.abs(x) < lim && Math.abs(z) < lim && heightAt(t, x, z) >= t.waterLevel + 0.02 * t.maxHeight;
}

export const isBuildable = (t: Terrain, x: number, z: number, maxSlope: number): boolean =>
  isLand(t, x, z) && slopeAt(t, x, z) <= maxSlope;

/** Approximate distance to the nearest water, probing 8 directions in 10-unit steps; returns maxDist if none found. */
export function waterDistance(t: Terrain, x: number, z: number, maxDist = 80): number {
  for (let r = 10; r <= maxDist; r += 10)
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      if (heightAt(t, x + Math.cos(a) * r, z + Math.sin(a) * r) < t.waterLevel) return r;
    }
  return maxDist;
}
