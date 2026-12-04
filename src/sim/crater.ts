import { markDirty, type Terrain } from './terrain';

/** Where a meteor has struck: the middle of the crater and its radius (to the top of the rim's inner slope). */
export interface Impact {
  x: number;
  z: number;
  radius: number;
}

/** The crater a meteor with this blast radius digs: a little narrower than the blast, and about an eighth as deep as it is wide. */
export const craterRadius = (blast: number): number => blast * 0.7;
export const craterDepth = (radius: number): number => Math.min(9, radius * 0.24);

/** Everything in the crater and on its rim is gone; trees are flattened or burnt further out (with falling odds), street furniture less far. */
const WIPED = 1.5;
const TREES_TO = 2.4;
const FURNITURE_TO = 1.8;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** A repeatable number in [0, 1) from a position (so the same trees survive every time). */
const roll = (x: number, z: number): number => {
  const v = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

/**
 * Digs a crater into the ground: a bowl (flat at the bottom, easing into the surface at the lip) with a low rim of thrown-up
 * earth round it, and scorches the ground well beyond. `terrain.dirty` and `terrain.version` tell the renderer what changed.
 */
export function carveCrater(t: Terrain, x: number, z: number, radius: number, depth = craterDepth(radius), bare = false): void {
  const n = t.cells + 1;
  const toIndex = (v: number) => v / t.cellSize + t.cells / 2;
  const reach = radius * 2;
  const i0 = Math.max(0, Math.floor(toIndex(x - reach)));
  const i1 = Math.min(t.cells, Math.ceil(toIndex(x + reach)));
  const j0 = Math.max(0, Math.floor(toIndex(z - reach)));
  const j1 = Math.min(t.cells, Math.ceil(toIndex(z + reach)));
  if (i0 > i1 || j0 > j1) return;
  if (!t.char) t.char = new Float32Array(n * n);
  // (a crater in grass is bare earth inside, and the grass round it is burnt)
  if (bare && !t.earth) t.earth = new Float32Array(n * n);
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const q = Math.hypot((i - t.cells / 2) * t.cellSize - x, (j - t.cells / 2) * t.cellSize - z) / radius;
      const k = j * n + i;
      if (q < 1) {
        const u = 1 - q * q;
        t.heights[k] = Math.max(0, t.heights[k] - depth * u * u);
      } else if (q < 1.5) t.heights[k] += depth * 0.2 * Math.sin(((q - 1) / 0.5) * Math.PI);
      t.char[k] = Math.max(t.char[k], 1 - smooth(0.9, 2, q));
      if (bare && t.earth) t.earth[k] = Math.max(t.earth[k], 1 - smooth(0.8, 1.35, q));
    }
  markDirty(t, i0, i1, j0, j1);
}

/** Whether a point lies within a crater (or `scale` times its radius): paving and plots do not go there. */
export const inCrater = (impacts: readonly Impact[], x: number, z: number, scale = 1.15): boolean => impacts.some((m) => Math.hypot(x - m.x, z - m.z) < m.radius * scale);

/** Whether a tree (or, with `tree` false, a piece of street furniture) standing at a point is still there after the strikes. */
export function survives(impacts: readonly Impact[], x: number, z: number, tree: boolean): boolean {
  for (const m of impacts) {
    const q = Math.hypot(x - m.x, z - m.z) / m.radius;
    if (q <= WIPED) return false;
    const to = tree ? TREES_TO : FURNITURE_TO;
    if (q < to && roll(x, z) < 1 - smooth(WIPED, to, q)) return false;
  }
  return true;
}
