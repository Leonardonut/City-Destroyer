import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { trimUploads } from './uploads';

const mesh = (capacity: number, count: number) => {
  const m = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), capacity);
  m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
  m.count = count;
  return m;
};

describe('buffer uploads limited to what is in use', () => {
  it('sends only the instances a mesh draws, and follows the count as it grows', () => {
    const root = new THREE.Group();
    const m = mesh(1000, 10);
    const extra = new THREE.InstancedBufferAttribute(new Float32Array(1000 * 4), 4);
    m.geometry.setAttribute('aExtra', extra);
    root.add(m);
    m.instanceMatrix.needsUpdate = true;
    m.instanceColor!.needsUpdate = true;
    extra.needsUpdate = true;
    trimUploads(root);
    expect(m.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 160 }]);
    expect(m.instanceColor!.updateRanges).toEqual([{ start: 0, count: 30 }]);
    expect(extra.updateRanges).toEqual([{ start: 0, count: 40 }]);
    // nothing changed: nothing is touched
    m.count = 500;
    trimUploads(root);
    expect(m.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 160 }]);
    // changed again with more drawn: the range follows
    m.instanceMatrix.needsUpdate = true;
    trimUploads(root);
    expect(m.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 8000 }]);
    // an empty mesh sends one instance, not all of it (a range of length 0 means "everything" to WebGL)
    m.count = 0;
    m.instanceMatrix.needsUpdate = true;
    trimUploads(root);
    expect(m.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 16 }]);
  });

  it('leaves a buffer alone whose view asked for part of it, and sends a shared buffer as far as the biggest mesh needs', () => {
    const root = new THREE.Group();
    const a = mesh(1000, 10);
    a.instanceMatrix.addUpdateRange(160, 32);
    a.instanceMatrix.needsUpdate = true;
    const shared = new THREE.InstancedBufferAttribute(new Float32Array(1000 * 4), 4);
    const b = mesh(1000, 30);
    const c = mesh(1000, 200);
    b.geometry = a.geometry.clone();
    c.geometry = a.geometry.clone();
    b.geometry.setAttribute('aShared', shared);
    c.geometry.setAttribute('aShared', shared);
    root.add(a, b, c);
    shared.needsUpdate = true;
    trimUploads(root);
    expect(a.instanceMatrix.updateRanges).toEqual([{ start: 160, count: 32 }]);
    expect(shared.updateRanges).toEqual([{ start: 0, count: 800 }]);
  });
});
