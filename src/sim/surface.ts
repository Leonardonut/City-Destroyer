import type { Ground } from './ground';
import { heightAt, slopeAt, type Terrain } from './terrain';

/** What the ground is made of at a spot, which decides what an explosion throws up there. */
export type Surface = 'asphalt' | 'concrete' | 'grass' | 'dirt' | 'sand' | 'rock' | 'brick' | 'water';

/** Surfaces that are paved over: a crater cannot be dug in the terrain under them (the paving is a mesh of its own). */
export const PAVED: ReadonlySet<Surface> = new Set<Surface>(['asphalt', 'concrete']);

const hash = (x: number, z: number): number => {
  const v = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

/**
 * The surface at (x, z): water below the sea, the road, the sidewalk and paved plots (concrete) from `ground`, then the natural
 * ground by height and slope the way the terrain is painted (sand on the beach, rock on the steep and high, bare earth where it has
 * been worked, grass elsewhere with now and then a patch of dirt in it).
 */
export function surfaceAt(t: Terrain, ground: Pick<Ground, 'onRoad' | 'lift'> | null, x: number, z: number): Surface {
  const h = heightAt(t, x, z);
  if (h < t.waterLevel - 0.05) return 'water';
  if (ground) {
    if (ground.onRoad(x, z)) return 'asphalt';
    if (ground.lift(x, z) > 0.2) return 'concrete';
  }
  if (t.earth) {
    const n = t.cells + 1;
    const i = Math.max(0, Math.min(t.cells, Math.round(x / t.cellSize + t.cells / 2)));
    const j = Math.max(0, Math.min(t.cells, Math.round(z / t.cellSize + t.cells / 2)));
    if ((t.earth[j * n + i] ?? 0) > 0.45) return 'dirt';
  }
  if (h < t.waterLevel + 0.03 * t.maxHeight) return 'sand';
  if (h / t.maxHeight > 0.8 || slopeAt(t, x, z) > 0.62) return 'rock';
  return hash(Math.floor(x / 6), Math.floor(z / 6)) > 0.9 ? 'dirt' : 'grass';
}

/**
 * The surfaces a blast of this `radius` covers: the spot itself and a ring round it, so a blast on a kerb or a river bank throws up a
 * mix of what it covers (more of the surface that is under its middle).
 */
export function surfaceMix(t: Terrain, ground: Pick<Ground, 'onRoad' | 'lift'> | null, x: number, z: number, radius: number): Surface[] {
  const out: Surface[] = [surfaceAt(t, ground, x, z), surfaceAt(t, ground, x, z)];
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + 0.4;
    out.push(surfaceAt(t, ground, x + Math.cos(a) * radius * 0.85, z + Math.sin(a) * radius * 0.85));
  }
  return out;
}
