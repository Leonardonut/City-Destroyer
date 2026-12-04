import * as THREE from 'three';
import type { Building } from '../sim/growth';
import { interiorPieces, useOf, type Piece } from '../sim/interior';
import type { Solid } from '../sim/physics';

/** Most boxes drawn at once (one instanced mesh), the buildings that are filled in at a time, and how far away the insides are worth drawing (m). */
const CAPACITY = 16000;
const MAX_BUILDINGS = 14;
const REACH = 420;
/** The insides sit in the shade of the shell: darker than the same colour in the sun. */
const SHADE = 0.72;

/**
 * The insides of buildings that have holes in them: floors, columns, walls, furniture, bent bars and rubble (see `interiorPieces`), for the
 * storeys the holes reach and no others. Everything is a box in one instanced mesh, rebuilt only when a building's holes change or the set of
 * nearby damaged buildings does; at night the rooms glow a little.
 */
export class InteriorView {
  readonly group = new THREE.Group();
  private readonly mesh: THREE.InstancedMesh;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly cache = new Map<number, { sig: string; pieces: Piece[] }>();
  private key = '';
  private version = -1;
  private readonly last = new THREE.Vector3(1e9, 0, 0);
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();

  constructor(private readonly floorHeight: number, private readonly shell: (b: Building) => readonly Solid[]) {
    this.material = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.95, metalness: 0.05, emissive: new THREE.Color('#7a4a1c'), emissiveIntensity: 0 });
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), this.material, CAPACITY);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, this.c.set(0xffffff));
    this.group.add(this.mesh);
  }

  /** How many boxes are drawn now. */
  get count(): number {
    return this.mesh.count;
  }

  /** Lights the rooms a little at night (0 day .. 1 night). */
  setNight(n: number): void {
    this.material.emissiveIntensity = 0.55 * n;
  }

  /** Brings the insides up to date with the buildings' holes (call each frame; it does nothing unless something changed or the camera moved far). */
  sync(buildings: readonly Building[], version: number, camera: THREE.Vector3): void {
    if (version === this.version && camera.distanceToSquared(this.last) < 30 * 30) return;
    this.version = version;
    this.last.copy(camera);
    const near = buildings
      .filter((b) => b.dents?.length && b.state !== 'building' && Math.hypot(b.x - camera.x, b.z - camera.z) < REACH)
      .sort((a, b) => Math.hypot(a.x - camera.x, a.z - camera.z) - Math.hypot(b.x - camera.x, b.z - camera.z))
      .slice(0, MAX_BUILDINGS);
    const sigs = near.map((b) => `${b.id}:${b.floors}:${b.dents!.map((d) => `${d.x.toFixed(1)},${d.y.toFixed(1)},${d.z.toFixed(1)},${d.r.toFixed(1)}`).join(';')}`);
    const key = sigs.join('|');
    if (key === this.key) return;
    this.key = key;
    const live = new Set(near.map((b) => b.id));
    for (const id of this.cache.keys()) if (!live.has(id)) this.cache.delete(id);
    let n = 0;
    near.forEach((b, i) => {
      let e = this.cache.get(b.id);
      if (!e || e.sig !== sigs[i]) {
        e = { sig: sigs[i], pieces: interiorPieces(b, this.shell(b), b.dents!, this.floorHeight, useOf(b.type, b.id)) };
        this.cache.set(b.id, e);
      }
      for (const p of e.pieces) {
        if (n >= CAPACITY) return;
        this.e.set(p.pitch, p.yaw, p.roll, 'YXZ');
        this.mesh.setMatrixAt(n, this.m.compose(this.p.set(p.x, p.y, p.z), this.q.setFromEuler(this.e), this.s.set(p.sx, p.sy, p.sz)));
        this.mesh.setColorAt(n, this.c.setHex(p.color).multiplyScalar(p.kind === 'scorch' ? 1 : SHADE));
        n++;
      }
    });
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.mesh.dispose();
  }
}
