import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * A dog about 0.6 m long, facing +x, with the origin on the ground. Its legs and tail are separate parts: a vertex attribute says
 * which (0..3 legs, 4 the tail, -1 the rest), and the vertex shader swings the legs in a trot and wags the tail.
 */
function dogGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (w: number, h: number, d: number, x: number, y: number, z: number, part: number, color: string) => {
    const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z).toNonIndexed();
    g.deleteAttribute('uv');
    const n = g.getAttribute('position').count;
    const c = new THREE.Color(color);
    const col = new Float32Array(n * 3);
    const tag = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      col.set([c.r, c.g, c.b], i * 3);
      tag[i] = part;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('aPart', new THREE.BufferAttribute(tag, 1));
    parts.push(g);
  };
  add(0.5, 0.2, 0.2, 0, 0.32, 0, -1, '#ffffff'); // body
  add(0.17, 0.16, 0.14, 0.33, 0.43, 0, -1, '#ffffff'); // head
  add(0.12, 0.07, 0.085, 0.45, 0.4, 0, -1, '#e8dccb'); // snout
  add(0.03, 0.03, 0.04, 0.515, 0.42, 0, -1, '#151515'); // nose
  add(0.04, 0.1, 0.05, 0.3, 0.5, 0.07, -1, '#9a8a78'); // ears
  add(0.04, 0.1, 0.05, 0.3, 0.5, -0.07, -1, '#9a8a78');
  add(0.2, 0.04, 0.04, -0.36, 0.4, 0, 4, '#ffffff'); // tail
  for (const [i, x, z] of [[0, 0.19, 0.07], [1, 0.19, -0.07], [2, -0.19, 0.07], [3, -0.19, -0.07]] as const) add(0.06, 0.22, 0.06, x, 0.11, z, i, '#ffffff');
  return mergeGeometries(parts)!;
}

const VERT_DECL = /* glsl */ `
attribute float aPart;
attribute vec2 aGait;
vec3 rotZ(vec3 p, vec3 o, float a) { vec3 q = p - o; float c = cos(a); float s = sin(a); return o + vec3(q.x * c - q.y * s, q.x * s + q.y * c, q.z); }
`;
// legs swing in a trot (diagonal pairs together) by how fast the dog goes; the tail wags
const VERT_POSE = /* glsl */ `
vec3 dPos = position;
if (aPart > -0.5 && aPart < 3.5) {
  float side = mod(aPart, 2.0);
  float ph = aGait.x + (side > 0.5 ? 3.14159 : 0.0) + (aPart > 1.5 ? 3.14159 : 0.0);
  float a = sin(ph) * 0.8 * aGait.y;
  dPos = rotZ(position, vec3(position.x, 0.22, position.z), a);
} else if (aPart > 3.5) {
  dPos = rotZ(position, vec3(-0.27, 0.4, 0.0), 0.5 + 0.3 * sin(aGait.x * 0.7));
}
`;

/** All the dogs in view: one instanced mesh, each with its own coat and gait. */
export class DogCrowd {
  readonly mesh: THREE.InstancedMesh;
  private readonly gait: THREE.InstancedBufferAttribute;

  constructor(readonly capacity: number) {
    const geo = dogGeometry();
    this.gait = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2);
    this.gait.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aGait', this.gait);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.9, vertexColors: true });
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${VERT_DECL}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERT_POSE}\ntransformed = dPos;`);
    };
    mat.customProgramCacheKey = () => 'godtown-dog-v1';
    this.mesh = new THREE.InstancedMesh(geo, mat, capacity);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
  }

  /** Sets dog `i`: where it stands (matrix), its coat, its gait phase and how fast it is going (0 standing, 1 trotting). */
  set(i: number, m: THREE.Matrix4, coat: THREE.Color, phase: number, amount: number): void {
    this.mesh.setMatrixAt(i, m);
    this.mesh.setColorAt(i, coat);
    this.gait.setXY(i, phase, amount);
  }

  finish(count: number): void {
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
    this.gait.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
