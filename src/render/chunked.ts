import * as THREE from 'three';

/** One mesh of a model: its shape and how it is shaded. The shapes and materials are shared by every chunk (the caller owns them). */
export interface LodPart {
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
}

/** A model in two levels of detail: the full one for what is near, and a few triangles for what is far. */
export interface LodModel {
  near: LodPart[];
  far: LodPart[];
}

interface Chunk {
  /** Middle of the chunk and the radius that holds all of its things. */
  x: number;
  y: number;
  z: number;
  r: number;
  near: THREE.InstancedMesh[];
  far: THREE.InstancedMesh[];
  /** 0 = not drawn, 1 = drawn in full detail, 2 = drawn simple. */
  shown: 0 | 1 | 2;
}

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

/**
 * Lots of things that stand still (trees), drawn cheaply. They are sorted into square chunks as they are added; each chunk is its own
 * instanced mesh, so the ones that are off screen cost nothing (the renderer culls a chunk by its bounds); near the camera a chunk is drawn
 * with the full model, further off with a model of a few triangles, and past `farDist` not at all (the fog has swallowed it).
 * One big instanced mesh would draw every tree in the world every frame, however far and however many are out of sight.
 */
export class ChunkedInstances {
  readonly group = new THREE.Group();
  private readonly pending: { x: number; y: number; z: number; rot: number; scale: number; color: THREE.Color }[] = [];
  private readonly where: { chunk: number; slot: number }[] = [];
  private readonly chunks: Chunk[] = [];
  private built = false;

  constructor(
    private readonly model: LodModel,
    private readonly cell: number,
    private readonly nearDist: number,
    private readonly farDist: number,
  ) {}

  /** Adds a thing (before `build`). Returns the number to hide it by. */
  add(x: number, y: number, z: number, rotY: number, scale: number, color: THREE.Color): number {
    this.pending.push({ x, y, z, rot: rotY, scale, color: color.clone() });
    return this.pending.length - 1;
  }

  /** How many things there are. */
  get count(): number {
    return this.pending.length;
  }

  /** Sorts what was added into chunks and makes their meshes. Call once, after the last `add`. */
  build(): void {
    if (this.built) return;
    this.built = true;
    const cells = new Map<number, number[]>();
    this.pending.forEach((t, i) => {
      const key = Math.floor(t.x / this.cell) * 65537 + Math.floor(t.z / this.cell);
      const list = cells.get(key);
      if (list) list.push(i);
      else cells.set(key, [i]);
    });
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    this.where.length = this.pending.length;
    for (const ids of cells.values()) {
      let x0 = Infinity;
      let x1 = -Infinity;
      let z0 = Infinity;
      let z1 = -Infinity;
      let y = 0;
      for (const i of ids) {
        const t = this.pending[i];
        x0 = Math.min(x0, t.x);
        x1 = Math.max(x1, t.x);
        z0 = Math.min(z0, t.z);
        z1 = Math.max(z1, t.z);
        y += t.y;
      }
      const chunk: Chunk = { x: (x0 + x1) / 2, y: y / ids.length, z: (z0 + z1) / 2, r: Math.hypot(x1 - x0, z1 - z0) / 2 + 6, near: [], far: [], shown: 0 };
      const make = (part: LodPart): THREE.InstancedMesh => {
        const mesh = new THREE.InstancedMesh(part.geo, part.mat, ids.length);
        mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(ids.length * 3), 3);
        ids.forEach((id, slot) => {
          const t = this.pending[id];
          mesh.setMatrixAt(slot, m.compose(p.set(t.x, t.y, t.z), q.setFromAxisAngle(up, t.rot), s.setScalar(t.scale)));
          mesh.setColorAt(slot, t.color);
        });
        mesh.visible = false;
        mesh.userData.noTrim = true; // (a chunk is built once and its buffers are small: they are sent whole)
        mesh.computeBoundingSphere();
        return mesh;
      };
      for (const part of this.model.near) chunk.near.push(make(part));
      for (const part of this.model.far) chunk.far.push(make(part));
      ids.forEach((id, slot) => (this.where[id] = { chunk: this.chunks.length, slot }));
      this.chunks.push(chunk);
      this.group.add(...chunk.near, ...chunk.far);
    }
  }

  /** The matrix of a thing (as it was built, or as it was last moved). */
  matrixAt(id: number, out: THREE.Matrix4): THREE.Matrix4 {
    const at = this.where[id];
    const mesh = at && this.chunks[at.chunk].near[0];
    if (mesh) mesh.getMatrixAt(at.slot, out);
    return out;
  }

  /** Moves a thing (a street light a blast has knocked over). Only it is uploaded; its chunk is no longer culled by its first bounds, since it may have gone outside them. */
  setMatrixAt(id: number, m: THREE.Matrix4): void {
    const at = this.where[id];
    if (!at) return;
    for (const mesh of [...this.chunks[at.chunk].near, ...this.chunks[at.chunk].far]) {
      mesh.setMatrixAt(at.slot, m);
      mesh.instanceMatrix.addUpdateRange(at.slot * 16, 16);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
    }
  }

  /** Changes the colour of a thing (a signal lamp lighting up). */
  setColor(id: number, color: THREE.Color): void {
    const at = this.where[id];
    if (!at) return;
    for (const mesh of [...this.chunks[at.chunk].near, ...this.chunks[at.chunk].far]) {
      mesh.setColorAt(at.slot, color);
      mesh.instanceColor!.addUpdateRange(at.slot * 3, 3);
      mesh.instanceColor!.needsUpdate = true;
    }
  }

  /** Takes one thing away (a tree that has been cleared for a road). */
  hide(id: number): void {
    const at = this.where[id];
    if (!at) return;
    const chunk = this.chunks[at.chunk];
    for (const mesh of [...chunk.near, ...chunk.far]) {
      mesh.setMatrixAt(at.slot, ZERO);
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** Chooses, for each chunk, whether it is drawn in full, simple or not at all, from where the camera is. Call every frame. */
  update(camera: THREE.Vector3): void {
    for (const c of this.chunks) {
      const d = Math.hypot(camera.x - c.x, (camera.y - c.y) * 0.5, camera.z - c.z) - c.r;
      const want = d < this.nearDist ? 1 : d < this.farDist ? 2 : 0;
      if (want === c.shown) continue;
      c.shown = want;
      for (const mesh of c.near) mesh.visible = want === 1;
      for (const mesh of c.far) mesh.visible = want === 2;
    }
  }

  /** How many chunks are drawn now in full and simple (for the tests and the inspector). */
  get drawn(): { near: number; far: number } {
    let near = 0;
    let far = 0;
    for (const c of this.chunks) {
      if (c.shown === 1) near++;
      else if (c.shown === 2) far++;
    }
    return { near, far };
  }

  get chunkCount(): number {
    return this.chunks.length;
  }

  /** Frees the instance buffers (the shapes and materials are the caller's). */
  dispose(): void {
    for (const c of this.chunks) for (const mesh of [...c.near, ...c.far]) mesh.dispose();
    this.group.clear();
    this.chunks.length = 0;
  }
}
