import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { themes } from '../themes';
import { generateTerrain, markDirty } from '../sim/terrain';
import { Sky } from './sky';
import { buildTerrainView, TILE_LOD } from './terrainView';

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

describe('the land drawn in tiles', () => {
  const build = () => {
    const terrain = generateTerrain(modern.terrain, 'tiles');
    const view = buildTerrainView(terrain, modern, new Sky().uniforms);
    const tiles = view.group.children.filter((o): o is THREE.Mesh => o instanceof THREE.Mesh && o.geometry.getIndex() !== null && o.geometry.getAttribute('color') !== undefined);
    return { terrain, view, tiles };
  };

  it('covers every cell exactly once at full detail, a quarter as many triangles at the second level and a sixteenth at the third, all on one set of vertices', () => {
    const { terrain, tiles } = build();
    const cells = terrain.cells;
    expect(tiles.length).toBe(64 * 3);
    const sum = (level: number) => tiles.filter((_, i) => i % 3 === level).reduce((t, m) => t + m.geometry.getIndex()!.count, 0);
    expect(sum(0)).toBe(cells * cells * 6);
    expect(sum(1)).toBe(cells * cells * 6 / 4);
    expect(sum(2)).toBe(cells * cells * 6 / 16);
    // one position buffer for the lot (reshaping the ground moves every tile at once)
    const pos = tiles[0].geometry.getAttribute('position');
    expect(tiles.every((m) => m.geometry.getAttribute('position') === pos)).toBe(true);
    // at the start each tile shows its full-detail mesh only
    expect(tiles.filter((m) => m.visible).length).toBe(64);
  });

  it('shows each tile at the level its distance asks for, one mesh a tile, and the tiles out of the view are left to the renderer to skip', () => {
    const { terrain, view, tiles } = build();
    const half = (terrain.cells * terrain.cellSize) / 2;
    view.cull(new THREE.Vector3(0, 100, 0));
    expect(tiles.filter((m) => m.visible).length).toBe(64);
    const levels = (): number[] => [0, 1, 2].map((l) => tiles.filter((m, i) => i % 3 === l && m.visible).length);
    // in the middle of the map the whole land is within reach of the first two levels
    const middle = levels();
    expect(middle[0]).toBeGreaterThan(8);
    expect(middle[2]).toBe(0);
    // at a far corner the opposite corner is on the third
    view.cull(new THREE.Vector3(-half, 100, -half));
    const corner = levels();
    expect(corner[2]).toBeGreaterThan(0);
    expect(corner[0]).toBeGreaterThan(0);
    expect(corner[0] + corner[1] + corner[2]).toBe(64);
    expect(TILE_LOD[0]).toBeLessThan(TILE_LOD[1]);
    // every tile can be culled: it has bounds that reach above and below the ground
    for (const m of tiles) {
      expect(m.frustumCulled).toBe(true);
      expect(m.geometry.boundingSphere!.radius).toBeGreaterThan(terrain.cellSize * 48 * 0.7);
    }
    // a tile out of the camera's view is not in the frustum
    const cam = new THREE.PerspectiveCamera(60, 1.6, 2, 6500);
    cam.position.set(0, 300, 0);
    cam.lookAt(0, 0, -1000);
    cam.updateMatrixWorld();
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    const inView = tiles.filter((m, i) => i % 3 === 0 && frustum.intersectsSphere(m.geometry.boundingSphere!)).length;
    expect(inView).toBeGreaterThan(5);
    expect(inView).toBeLessThan(40);
  });

  it('reshaping the ground still moves the tiles (they share its vertices)', () => {
    const { terrain, view, tiles } = build();
    const n = terrain.cells + 1;
    const i = 200;
    const j = 180;
    const k = j * n + i;
    const pos = tiles[0].geometry.getAttribute('position') as THREE.BufferAttribute;
    const before = pos.getY(k);
    terrain.heights[k] += 12;
    markDirty(terrain, i, i, j, j);
    view.refresh();
    expect(pos.getY(k)).toBeCloseTo(before + 12, 4);
  });
});
