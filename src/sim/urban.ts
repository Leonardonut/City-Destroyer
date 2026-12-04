import { pointRectDist } from './geom';
import type { CityGrowth } from './growth';
import type { Lot } from './lots';
import type { Terrain } from './terrain';

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * How built-up the ground is around every terrain vertex, 0..1 (same row-major layout as `Terrain.heights`).
 * The downtown core (the theme's `coreRadius`) is paved throughout, dense districts (tall buildings, industry,
 * unbuilt commercial lots) are paved from lot to lot, and parks and low-rise suburbs outside the core keep their grass.
 */
export function urbanMask(terrain: Terrain, growth: CityGrowth, core: number): Float32Array {
  const n = terrain.cells + 1;
  const half = terrain.cells / 2;
  const cs = terrain.cellSize;
  const mask = new Float32Array(n * n);
  const parks = new Float32Array(n * n);
  // the downtown core is paved throughout, but only near actual plots: an empty stretch of country inside the core radius
  // (the city is still small, or a hill or bay is in the way) stays as it is instead of becoming a grey wasteland
  const near = new Float32Array(n * n);
  for (const lot of growth.city.lots) if (!lot.dead) splat(near, lot, 1, 70, 0.3);
  if (core > 0) {
    const c = growth.city.center;
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        if (near[k] <= 0) continue;
        mask[k] = 0.9 * near[k] * (1 - smoothstep(core * 0.75, core * 1.1, Math.hypot((i - half) * cs - c.x, (j - half) * cs - c.z)));
      }
  }
  for (const lot of growth.city.lots) {
    if (lot.dead) continue;
    const b = growth.buildingOnLot(lot.id);
    let density: number;
    if (b) {
      const style = growth.styleOf(b);
      if (style.shape === 'park') {
        splat(parks, lot, 1, 1, 0);
        continue;
      }
      density = smoothstep(1.5, 7, Math.max(b.floors, b.targetFloors));
      if (style.facade === 'industrial') density = Math.max(density, 0.6);
    } else density = lot.type === 'commercial' || lot.type === 'civic' ? 0.4 : 0;
    if (density > 0) splat(mask, lot, density, 6 + 14 * density, 0.5);
  }
  // parks stay green even inside the core
  for (let k = 0; k < mask.length; k++) mask[k] *= 1 - parks[k];
  return mask;

  function splat(into: Float32Array, lot: Lot, strength: number, margin: number, plateau: number): void {
    const r = Math.hypot(lot.w, lot.d) / 2 + margin;
    const i0 = Math.max(0, Math.floor((lot.x - r) / cs + half));
    const i1 = Math.min(n - 1, Math.ceil((lot.x + r) / cs + half));
    const j0 = Math.max(0, Math.floor((lot.z - r) / cs + half));
    const j1 = Math.min(n - 1, Math.ceil((lot.z + r) / cs + half));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const d = pointRectDist(lot, (i - half) * cs, (j - half) * cs);
        if (d >= margin) continue;
        const m = strength * (1 - smoothstep(margin * plateau, margin, d));
        const k = j * n + i;
        if (m > into[k]) into[k] = m;
      }
  }
}

/** Bilinear sample of a vertex mask at world (x, z). */
export function maskAt(terrain: Terrain, mask: Float32Array, x: number, z: number): number {
  const n = terrain.cells + 1;
  const gx = Math.min(terrain.cells - 1e-6, Math.max(0, x / terrain.cellSize + terrain.cells / 2));
  const gz = Math.min(terrain.cells - 1e-6, Math.max(0, z / terrain.cellSize + terrain.cells / 2));
  const i = Math.floor(gx);
  const j = Math.floor(gz);
  const fx = gx - i;
  const fz = gz - j;
  const top = mask[j * n + i] * (1 - fx) + mask[j * n + i + 1] * fx;
  const bot = mask[(j + 1) * n + i] * (1 - fx) + mask[(j + 1) * n + i + 1] * fx;
  return top * (1 - fz) + bot * fz;
}
