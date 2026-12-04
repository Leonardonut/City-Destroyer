import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { advanceTo, make } from '../sim/testkit';
import { themes } from '../themes';
import { BuildingsView } from './buildingsView';

vi.setConfig({ testTimeout: 420000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

interface Inside {
  box: THREE.InstancedMesh;
  tower: THREE.InstancedMesh;
  boxD: THREE.InstancedMesh;
  towerD: THREE.InstancedMesh;
  uHoles: { value: THREE.DataTexture };
}

describe('buildings with holes in them', () => {
  it('the blocks of a building with a hole are drawn by the two-sided meshes, which look the hole up in a table; the rest are not', () => {
    const sim = make(modern, 'damage-view');
    advanceTo(sim, 30, 9);
    const g = sim.growth;
    const view = new BuildingsView(modern);
    const v = view as unknown as Inside;
    view.update(1000);
    view.sync(g, 1000);
    g.touch();
    view.sync(g, 1000);
    const plain = v.box.count + v.tower.count;
    expect(v.boxD.count + v.towerD.count).toBe(0);
    const b = g.buildings.find((x) => x.state === 'complete' && g.styleOf(x).shape !== 'park' && x.floors >= 3)!;
    b.dents = [{ x: b.x + 1, y: b.groundY + 7, z: b.z - 2, r: 3.5 }, { x: b.x - 4, y: b.groundY + 12, z: b.z + 3, r: 4.25 }];
    g.touch();
    view.sync(g, 1000);
    const damaged = v.boxD.count + v.towerD.count;
    expect(damaged).toBeGreaterThan(0);
    // the blocks moved over to the damaged meshes, nothing was drawn twice
    expect(v.box.count + v.tower.count + damaged).toBe(plain);
    // the table holds the holes, in order, at the place the blocks point to
    const tex = v.uHoles.value.image.data as Float32Array;
    expect(Array.from(tex.slice(0, 4))).toEqual([Math.fround(b.dents[0].x), Math.fround(b.dents[0].y), Math.fround(b.dents[0].z), Math.fround(b.dents[0].r)]);
    expect(Array.from(tex.slice(4, 8))).toEqual([Math.fround(b.dents[1].x), Math.fround(b.dents[1].y), Math.fround(b.dents[1].z), Math.fround(b.dents[1].r)]);
    const mesh = v.boxD.count > 0 ? v.boxD : v.towerD;
    const a = mesh.geometry.getAttribute('aDamage') as THREE.InstancedBufferAttribute;
    expect([a.getX(0), a.getY(0)]).toEqual([0, 2]);
    // the materials show the inside through the hole (two-sided) and know about holes; the plain ones are single-sided and do not
    expect((mesh.material as THREE.MeshStandardMaterial).side).toBe(THREE.DoubleSide);
    expect((mesh.material as THREE.MeshStandardMaterial).defines?.DAMAGE).toBeDefined();
    expect((v.box.material as THREE.MeshStandardMaterial).side).toBe(THREE.FrontSide);
    expect((v.box.material as THREE.MeshStandardMaterial).defines?.DAMAGE).toBeUndefined();
    // repaired: back to the plain meshes
    b.dents = undefined;
    g.touch();
    view.sync(g, 1000);
    expect(v.boxD.count + v.towerD.count).toBe(0);
    expect(v.box.count + v.tower.count).toBe(plain);
    view.dispose();
  });
});
