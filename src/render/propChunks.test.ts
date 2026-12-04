import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PropChunks, propGeometry } from './props';

describe('street furniture drawn in chunks', () => {
  const bin = propGeometry.bin();
  const pole = propGeometry.lightPole();
  const drawn = (p: PropChunks, geo: THREE.BufferGeometry) => p.group.children.flatMap((g) => g.children as THREE.InstancedMesh[]).filter((m) => m.visible && m.geometry === geo).length;
  const make = () => {
    const p = new PropChunks({ bin: { geo: bin }, pole: { geo: pole } }, 288, (name) => (name === 'pole' ? 700 : 420));
    const ids: number[] = [];
    for (let i = 0; i < 60; i++) {
      ids.push(p.add('bin', -900 + i * 30, 2, 0, 0.3 * i, 1, new THREE.Color(1, 1, 1)));
      p.add('pole', -900 + i * 30, 2, 20, 0);
    }
    p.build();
    return { p, ids };
  };

  it('draws only the chunks near the camera, and tall things from further off than small ones', () => {
    const { p } = make();
    expect(p.drawn).toBe(0); // (nothing until asked)
    p.update(new THREE.Vector3(-900, 30, 0));
    const west = p.drawn;
    expect(west).toBeGreaterThan(0);
    // the same camera: the bins at the far end of the street (1700 m away) are not drawn, nor the poles (700 m reach)
    const visible = p.group.children.flatMap((g) => g.children as THREE.InstancedMesh[]).filter((m) => m.visible);
    expect(visible.length).toBe(west);
    p.update(new THREE.Vector3(0, 30, 0));
    expect(p.drawn).toBeGreaterThan(west - 1);
    // a camera far off the street draws nothing
    p.update(new THREE.Vector3(0, 30, 5000));
    expect(p.drawn).toBe(0);
    // 600 m off the west end of the street the poles (700 m reach, less the chunk's own size) are drawn and the bins (420 m) are not
    p.update(new THREE.Vector3(-1500, 5, 0));
    expect(drawn(p, pole)).toBeGreaterThan(0);
    expect(drawn(p, bin)).toBe(0);
  });

  it('numbers the things in the order they were added, says where each is, and moves or recolours one', () => {
    const { p, ids } = make();
    expect(ids.slice(0, 5)).toEqual([0, 1, 2, 3, 4]);
    const m = new THREE.Matrix4();
    p.matrixAt('bin', ids[10], m);
    expect(new THREE.Vector3().setFromMatrixPosition(m).x).toBeCloseTo(-600, 4);
    p.setMatrixAt('bin', ids[10], new THREE.Matrix4().makeTranslation(-600, 50, 0));
    p.matrixAt('bin', ids[10], m);
    expect(new THREE.Vector3().setFromMatrixPosition(m).y).toBeCloseTo(50, 4);
    p.matrixAt('bin', ids[11], m);
    expect(new THREE.Vector3().setFromMatrixPosition(m).y).toBeCloseTo(2, 4);
    expect(p.add('nothing', 0, 0, 0, 0)).toBe(-1);
  });
});
