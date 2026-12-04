import * as THREE from 'three';

/** Buffers whose upload range this module set (so a later change may reset it), and the version each had when last looked at. */
const mine = new WeakSet<THREE.BufferAttribute>();
const seen = new WeakMap<THREE.BufferAttribute, number>();
const need = new Map<THREE.BufferAttribute, number>();
let list: THREE.InstancedMesh[] = [];
let owner: THREE.Object3D | null = null;
let age = 0;

/**
 * A frame's worth of buffer uploads, trimmed to what is in use. An instanced mesh is made for the most it will ever draw (8000 people,
 * 2600 loose bits of debris), and three.js sends the whole of a buffer to the graphics card whenever it is marked changed, however few
 * instances there are: with a handful of people and no debris that was 7.7 MB a frame, 460 MB a second, for a few kilobytes of change.
 * Call this once a frame before drawing: every instance buffer that changed since the last call is limited to its first `count`
 * instances (a mesh draws no others). A buffer whose view already asked for part of it (see `PropSet.end`) is left as it asked.
 * A buffer shared by several meshes is sent as far as the biggest of them needs.
 */
export function trimUploads(root: THREE.Object3D): void {
  // (the meshes are looked for every half second or so: a mesh made since is sent whole until then, which is what it would have been)
  if (root !== owner || ++age > 30) {
    owner = root;
    age = 0;
    list = [];
    root.traverse((o) => {
      const m = o as THREE.InstancedMesh;
      if (m.isInstancedMesh && !m.userData.noTrim) list.push(m);
    });
  }
  need.clear();
  for (const m of list) {
    const want = (a: THREE.BufferAttribute | null | undefined, per = 1): void => {
      if (!a) return;
      const n = Math.ceil(m.count / per) * a.itemSize;
      if (n > (need.get(a) ?? -1)) need.set(a, n);
    };
    want(m.instanceMatrix);
    want(m.instanceColor);
    for (const a of Object.values(m.geometry.attributes)) {
      const ia = a as THREE.InstancedBufferAttribute;
      if (ia.isInstancedBufferAttribute) want(ia, ia.meshPerAttribute || 1);
    }
  }
  for (const [a, n] of need) {
    if (seen.get(a) === a.version) continue;
    seen.set(a, a.version);
    if (a.updateRanges.length > 0 && !mine.has(a)) continue;
    a.clearUpdateRanges();
    // (never an empty range: a length of 0 means "all of it" to WebGL, so an empty mesh sends one instance)
    a.addUpdateRange(0, Math.max(a.itemSize, Math.min(n, a.count * a.itemSize)));
    mine.add(a);
  }
}
