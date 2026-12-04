import * as THREE from 'three';
import type { TerraformProject } from '../sim/terraform';
import { heightAt, type Terrain } from '../sim/terrain';
import { PropSet, propGeometry } from './props';

const hash = (n: number, k: number) => {
  const x = Math.sin(n * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/**
 * The crew at every active terraforming site: excavators and bulldozers working the ground where the work has reached,
 * dump trucks shuttling spoil (or fill) between the rim and the middle, workers on foot, a ring of cones round the edge,
 * heaps of earth and clouds of dust. Everything follows the live terrain height, so the machines ride the hill down
 * as it is cut and out over the bay as it is filled.
 */
export class TerraformView {
  readonly group = new THREE.Group();
  private readonly props: PropSet;
  private readonly dust: THREE.InstancedMesh;
  private dustCount = 0;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly white = new THREE.Color('#ffffff');

  constructor(private readonly terrain: Terrain) {
    this.props = new PropSet(
      {
        excavator: { geo: propGeometry.excavator() },
        bulldozer: { geo: propGeometry.bulldozer() },
        dumptruck: { geo: propGeometry.dumptruck() },
        worker: { geo: propGeometry.worker() },
        cone: { geo: propGeometry.cone() },
        dirtPile: { geo: propGeometry.dirtPile() },
      },
      600,
    );
    this.group.add(this.props.group);
    this.dust = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: '#d9cdb6', transparent: true, opacity: 0.3, depthWrite: false }),
      600,
    );
    this.dust.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(600 * 3), 3);
    this.dust.count = 0;
    this.dust.frustumCulled = false;
    this.dust.renderOrder = 5;
    this.group.add(this.dust);
  }

  private puff(x: number, z: number, phase: number, size: number): void {
    if (this.dustCount >= 600) return;
    const s = size * (0.4 + phase * 1.6) * Math.sin(Math.PI * Math.min(1, phase * 1.05));
    if (s < 0.05) return;
    this.m.compose(this.p.set(x, heightAt(this.terrain, x, z) + 0.6 + phase * 6, z), this.q.identity(), this.s.set(s, s * 0.8, s));
    this.dust.setMatrixAt(this.dustCount, this.m);
    this.dust.setColorAt(this.dustCount, this.white);
    this.dustCount++;
  }

  /** Draws the crews for the projects still under way. `nowMs` drives the machines. */
  sync(projects: readonly TerraformProject[], nowMs: number): void {
    const t = nowMs / 1000;
    this.props.begin();
    this.dustCount = 0;
    const T = this.terrain;
    const put = (kind: string, x: number, z: number, heading: number, scale = 1) => this.props.add(kind, x, heightAt(T, x, z), z, -heading, scale);
    for (const pr of projects) {
      if (pr.done) continue;
      const rho = pr.radius;
      // where the work has reached: it spreads from the middle to the rim
      const front = rho * clamp(3 * pr.progress - 0.4, 0.22, 0.95);
      const ring = (r: number, k: number, count: number, speed: number, phase: number): [number, number, number] => {
        const a = phase + (k / count) * Math.PI * 2 + (t * speed) / Math.max(r, 6);
        const vx = -Math.sin(a) * Math.sign(speed);
        const vz = Math.cos(a) * Math.sign(speed);
        return [pr.x + Math.cos(a) * r, pr.z + Math.sin(a) * r, Math.atan2(vz, vx)];
      };
      const ph = hash(pr.id, 1) * 6.28;
      const nExc = 1 + Math.floor(rho / 45);
      for (let k = 0; k < nExc; k++) {
        const [x, z, h] = ring(front * (0.35 + 0.3 * (k % 2)), k, nExc, 1.1, ph);
        put('excavator', x, z, h);
        this.puff(x, z, (t * 0.3 + k * 0.37) % 1, 3.4);
        this.puff(x + 1.5, z - 1, (t * 0.3 + k * 0.37 + 0.5) % 1, 3);
      }
      const nDoz = 1 + Math.floor(rho / 60);
      for (let k = 0; k < nDoz; k++) {
        const [x, z, h] = ring(front * 0.65, k, nDoz, -1.4, ph + 1);
        put('bulldozer', x, z, h);
        this.puff(x - 2, z + 1, (t * 0.35 + k * 0.5) % 1, 3.6);
      }
      // dump trucks shuttle between the rim and the working area
      const nTruck = 2 + Math.floor(rho / 35);
      for (let k = 0; k < nTruck; k++) {
        const a = ph + (k / nTruck) * Math.PI * 2 + hash(pr.id, 10 + k) * 0.5;
        const phase = t * 0.09 + hash(pr.id, 20 + k);
        const s = 0.5 + 0.5 * Math.sin(phase * Math.PI * 2); // 0 at the rim, 1 at the work
        const r = rho * 0.96 - s * (rho * 0.96 - front * 0.55);
        const x = pr.x + Math.cos(a) * r;
        const z = pr.z + Math.sin(a) * r;
        const outward = Math.cos(phase * Math.PI * 2) < 0; // moving toward the rim
        put('dumptruck', x, z, a + (outward ? 0 : Math.PI), 1);
        if (s > 0.9) this.puff(x, z, (t * 0.5 + k * 0.29) % 1, 3.2); // tipping its load
      }
      // people on foot
      const nWork = 3 + Math.floor(rho / 30);
      for (let k = 0; k < nWork; k++) {
        const [x, z, h] = ring(front * 0.85 + 2, k, nWork, 0.7, ph + 2);
        put('worker', x, z, h, 1);
      }
      // the edge of the site: a ring of cones, and heaps of earth
      const cones = Math.max(14, Math.round(rho / 3));
      for (let k = 0; k < cones; k++) {
        const a = (k / cones) * Math.PI * 2;
        put('cone', pr.x + Math.cos(a) * rho * 0.98, pr.z + Math.sin(a) * rho * 0.98, 0, 1.4);
      }
      for (let k = 0; k < 4; k++) {
        const a = ph + k * 1.7;
        put('dirtPile', pr.x + Math.cos(a) * rho * 0.86, pr.z + Math.sin(a) * rho * 0.86, hash(pr.id, 40 + k) * 6, 1.8 + hash(pr.id, 50 + k));
      }
    }
    this.props.end();
    this.dust.count = this.dustCount;
    this.dust.instanceMatrix.needsUpdate = true;
    this.dust.instanceColor!.needsUpdate = true;
  }

  dispose(): void {
    this.props.dispose();
    this.dust.geometry.dispose();
    (this.dust.material as THREE.Material).dispose();
    this.dust.dispose();
  }
}
