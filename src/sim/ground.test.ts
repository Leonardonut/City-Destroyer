import { describe, expect, it } from 'vitest';
import { themes } from '../themes';
import { CityGrowth } from './growth';
import { Ground, SURFACE } from './ground';
import { makeRng } from './rng';
import { generateTerrain, heightAt, heightRange } from './terrain';

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

describe('terrain height', () => {
  const terrain = generateTerrain(modern.terrain, 'ground');
  const n = terrain.cells + 1;
  const h = (i: number, j: number) => terrain.heights[j * n + i];

  it('is exactly the height of the drawn surface: the same triangles as the mesh, so objects sit on it', () => {
    const rng = makeRng('tri');
    for (let k = 0; k < 500; k++) {
      const i = rng.int(0, terrain.cells - 1);
      const j = rng.int(0, terrain.cells - 1);
      const x = (i - terrain.cells / 2) * terrain.cellSize;
      const z = (j - terrain.cells / 2) * terrain.cellSize;
      // the mesh's two triangles per cell are (i,j) (i,j+1) (i+1,j) and (i+1,j) (i,j+1) (i+1,j+1)
      const fx = rng.next();
      const fz = rng.next();
      const want =
        fx + fz <= 1
          ? h(i, j) + (h(i + 1, j) - h(i, j)) * fx + (h(i, j + 1) - h(i, j)) * fz
          : h(i + 1, j + 1) + (h(i, j + 1) - h(i + 1, j + 1)) * (1 - fx) + (h(i + 1, j) - h(i + 1, j + 1)) * (1 - fz);
      expect(heightAt(terrain, x + fx * terrain.cellSize, z + fz * terrain.cellSize)).toBeCloseTo(want, 4);
    }
    // and it is exact at the vertices and continuous across cell edges
    expect(heightAt(terrain, (10 - terrain.cells / 2) * terrain.cellSize, (20 - terrain.cells / 2) * terrain.cellSize)).toBeCloseTo(h(10, 20), 4);
    const x = (50 - terrain.cells / 2) * terrain.cellSize;
    const z = 7.3;
    expect(heightAt(terrain, x - 1e-6, z)).toBeCloseTo(heightAt(terrain, x + 1e-6, z), 3);
  });

  it('heightRange bounds the ground under a rotated footprint', () => {
    const rng = makeRng('range');
    for (let k = 0; k < 60; k++) {
      const x = rng.range(-400, 400);
      const z = rng.range(-400, 400);
      const w = rng.range(6, 40);
      const d = rng.range(6, 40);
      const a = rng.range(0, 3);
      const { min, max } = heightRange(terrain, x, z, w, d, a);
      expect(max).toBeGreaterThanOrEqual(min);
      for (const [u, v] of [[0, 0], [0.5, 0.5], [-0.5, 0.5], [0.5, -0.5], [-0.5, -0.5], [0.3, -0.2]]) {
        const y = heightAt(terrain, x + u * w * Math.cos(a) - v * d * Math.sin(a), z + u * w * Math.sin(a) + v * d * Math.cos(a));
        expect(y).toBeGreaterThanOrEqual(min - 1e-6);
        expect(y).toBeLessThanOrEqual(max + 1e-6);
      }
    }
  });
});

describe('buildings and the ground they stand on', () => {
  const terrain = generateTerrain(modern.terrain, 'found');
  const growth = new CityGrowth(terrain, modern, 'found');
  growth.step(25);

  it('the foundation reaches the lowest ground under the footprint, and the floor is within the slope: nothing floats', () => {
    let checked = 0;
    for (const b of growth.buildings) {
      const r = heightRange(terrain, b.x, b.z, b.w, b.d, b.angle);
      expect(b.baseY).toBeLessThanOrEqual(r.min + 1e-6);
      expect(b.groundY).toBeGreaterThanOrEqual(b.baseY - 1e-6);
      expect(b.groundY).toBeLessThanOrEqual(r.max + 1e-6);
      checked++;
    }
    expect(checked).toBeGreaterThan(50);
  });
});

describe('pavement height', () => {
  const terrain = generateTerrain(modern.terrain, 'pave');
  const growth = new CityGrowth(terrain, modern, 'pave');
  growth.step(15);
  const ground = new Ground(terrain, growth.city, modern);
  const { nodes, edges } = growth.city.roads;

  it('is the road on the roadway, the raised sidewalk beside it, and bare ground away from both', () => {
    const e = edges.find((ed) => ed.main)!;
    const A = nodes[e.a];
    const B = nodes[e.b];
    const L = Math.hypot(B.x - A.x, B.z - A.z);
    const tx = (B.x - A.x) / L;
    const tz = (B.z - A.z) / L;
    const hw = modern.roads.mainWidth / 2;
    const mid = { x: (A.x + B.x) / 2, z: (A.z + B.z) / 2 };
    expect(ground.lift(mid.x, mid.z)).toBeCloseTo(SURFACE.road + SURFACE.avenue, 2);
    const sw = hw + modern.streetscape.sidewalkWidth / 2;
    expect(ground.lift(mid.x - tz * sw, mid.z + tx * sw)).toBeCloseTo(SURFACE.sidewalk, 2);
    expect(ground.onRoad(mid.x, mid.z)).toBe(true);
    expect(ground.onRoad(mid.x - tz * sw, mid.z + tx * sw)).toBe(false);
    expect(ground.y(mid.x, mid.z)).toBeCloseTo(heightAt(terrain, mid.x, mid.z) + SURFACE.road + SURFACE.avenue, 4);
    expect(ground.lift(5000, 5000)).toBe(0);
  });

  it('changes smoothly across the kerb, so a walker stepping off it is never popped up or down', () => {
    const e = edges[0];
    const A = nodes[e.a];
    const B = nodes[e.b];
    const L = Math.hypot(B.x - A.x, B.z - A.z);
    const tx = (B.x - A.x) / L;
    const tz = (B.z - A.z) / L;
    let last = ground.lift(A.x + tx * L * 0.5, A.z + tz * L * 0.5);
    for (let o = 0; o < 14; o += 0.05) {
      const now = ground.lift(A.x + tx * L * 0.5 - tz * o, A.z + tz * L * 0.5 + tx * o);
      expect(Math.abs(now - last)).toBeLessThan(0.1);
      last = now;
    }
  });
});
