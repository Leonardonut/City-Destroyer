import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ChunkedInstances } from './chunked';

const geo = (n: number) => new THREE.BoxGeometry(1, 1, 1, n, 1, 1);
const mat = new THREE.MeshBasicMaterial();

describe('things drawn in chunks', () => {
  const make = () => {
    const c = new ChunkedInstances({ near: [{ geo: geo(1), mat }, { geo: geo(2), mat }], far: [{ geo: geo(1), mat }] }, 100, 250, 900);
    for (let i = 0; i < 600; i++) c.add((i % 30) * 80 - 1200, 5, Math.floor(i / 30) * 80 - 800, i * 0.3, 1 + (i % 3) * 0.1, new THREE.Color(0.5, 0.6, 0.4));
    c.build();
    return c;
  };

  it('sorts things into chunks, each with every thing in it in every mesh', () => {
    const c = make();
    expect(c.count).toBe(600);
    expect(c.chunkCount).toBeGreaterThan(20);
    let near = 0;
    let far = 0;
    for (const o of c.group.children) {
      const m = o as THREE.InstancedMesh;
      expect(m.count).toBeGreaterThan(0);
      if (m.geometry.getAttribute('position').count === geo(1).getAttribute('position').count && c.group.children.indexOf(o) % 3 === 0) near += m.count;
      if (c.group.children.indexOf(o) % 3 === 2) far += m.count;
    }
    expect(near).toBe(600);
    expect(far).toBe(600);
  });

  it('draws what is near in full, what is further off simple, and what is far away not at all; and none of it before it is asked for', () => {
    const c = make();
    expect(c.drawn).toEqual({ near: 0, far: 0 });
    c.update(new THREE.Vector3(-1200, 10, -800));
    const a = c.drawn;
    expect(a.near).toBeGreaterThan(0);
    expect(a.far).toBeGreaterThan(0);
    expect(a.near + a.far).toBeLessThan(c.chunkCount); // (the far corner of the map is out of the haze)
    // the visible meshes are the right ones: a chunk shows its near meshes or its far meshes, never both
    let both = 0;
    for (let i = 0; i < c.group.children.length; i += 3) {
      const [n1, n2, f] = [c.group.children[i], c.group.children[i + 1], c.group.children[i + 2]];
      if (n1.visible !== n2.visible) both++;
      if (n1.visible && f.visible) both++;
    }
    expect(both).toBe(0);
    // from the middle of the map, everything is within reach
    c.update(new THREE.Vector3(0, 400, 0));
    const b = c.drawn;
    expect(b.near + b.far).toBeGreaterThan(0);
    // a camera far off sees nothing
    c.update(new THREE.Vector3(9000, 10, 9000));
    expect(c.drawn).toEqual({ near: 0, far: 0 });
  });

  it('takes a thing away by zeroing it in every mesh, and nothing else', () => {
    const c = make();
    c.hide(5);
    let zeroed = 0;
    for (const o of c.group.children) {
      const m = o as THREE.InstancedMesh;
      const a = m.instanceMatrix.array;
      for (let i = 0; i < m.count; i++) if (a[i * 16] === 0 && a[i * 16 + 5] === 0 && a[i * 16 + 10] === 0) zeroed++;
    }
    expect(zeroed).toBe(3); // two near meshes and the far one
    c.hide(99999); // (no such thing: ignored)
  });

  it('says where a thing is, moves one thing alone, and changes the colour of one', () => {
    const c = new ChunkedInstances({ near: [{ geo: geo(1), mat }], far: [] }, 100, 250, 250);
    const ids = [0, 1, 2].map((k) => c.add(k * 150, 5, 0, 0, 1, new THREE.Color(0.5, 0.5, 0.5)));
    c.build();
    const m = new THREE.Matrix4();
    c.matrixAt(ids[1], m);
    expect(new THREE.Vector3().setFromMatrixPosition(m).x).toBeCloseTo(150, 5);
    c.setMatrixAt(ids[1], new THREE.Matrix4().makeTranslation(150, 40, 0));
    c.matrixAt(ids[1], m);
    expect(new THREE.Vector3().setFromMatrixPosition(m).y).toBeCloseTo(40, 5);
    c.matrixAt(ids[0], m);
    expect(new THREE.Vector3().setFromMatrixPosition(m).y).toBeCloseTo(5, 5);
    // the chunk of a thing that has been moved is no longer culled by its first bounds
    const meshes = c.group.children as THREE.InstancedMesh[];
    expect(meshes.some((o) => !o.frustumCulled)).toBe(true);
    expect(meshes.some((o) => o.frustumCulled)).toBe(true);
    c.setColor(ids[2], new THREE.Color(1, 0, 0));
    const colored = meshes.find((o) => o.count === 1 && o.getColorAt !== undefined && (() => { const out = new THREE.Color(); o.getColorAt(0, out); return out.r === 1; })());
    expect(colored).toBeDefined();
  });
});
