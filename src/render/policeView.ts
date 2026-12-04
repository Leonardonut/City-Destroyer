import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Ground } from '../sim/ground';
import type { Officer, PoliceService, Prop } from '../sim/police';
import { fixedVehicle } from '../sim/vehicles';
import { carMatrix } from './carPose';
import { ACCESSORY, HAT_KIND, HumanCrowd, POSE, type HumanLook } from './human';
import type { VehicleSet } from './vehicleSet';

const Y = new THREE.Vector3(0, 1, 0);
const SKIN = ['#f1c9a5', '#e0ac82', '#c68863', '#8d5a3c', '#5a3a26'].map((c) => new THREE.Color(c));
const SHIRT = new THREE.Color('#27395c');
const PANTS = new THREE.Color('#171d2b');
const CAP = new THREE.Color('#141a28');
const HAIR = ['#2a1f18', '#1b1b1b', '#5a3b22'].map((c) => new THREE.Color(c));
const CONES = 96;
const BARRIERS = 48;

const rnd = (id: number, k: number) => {
  const x = Math.sin(id * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** A box of one colour, for building the props out of. */
const part = (w: number, h: number, d: number, x: number, y: number, z: number, color: string): THREE.BufferGeometry => {
  const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z).toNonIndexed();
  g.deleteAttribute('uv');
  const c = new THREE.Color(color);
  g.setAttribute('color', new THREE.BufferAttribute(Float32Array.from({ length: g.getAttribute('position').count * 3 }, (_, i) => [c.r, c.g, c.b][i % 3]), 3));
  return g;
};

/** A traffic cone: an orange cone with a white band on a dark square base. */
function coneGeometry(): THREE.BufferGeometry {
  const tint = (g: THREE.BufferGeometry, color: string) => {
    const flat = g.index ? g.toNonIndexed() : g;
    flat.deleteAttribute('uv');
    const c = new THREE.Color(color);
    flat.setAttribute('color', new THREE.BufferAttribute(Float32Array.from({ length: flat.getAttribute('position').count * 3 }, (_, i) => [c.r, c.g, c.b][i % 3]), 3));
    return flat;
  };
  return mergeGeometries([
    tint(new THREE.CylinderGeometry(0.04, 0.2, 0.7, 10).translate(0, 0.38, 0), '#ff6a1a'),
    tint(new THREE.CylinderGeometry(0.1, 0.13, 0.12, 10).translate(0, 0.45, 0), '#f4f4f0'),
    part(0.46, 0.04, 0.46, 0, 0.02, 0, '#1d1f24'),
  ])!;
}

/** A barrier: a rail of red and white stripes at two heights on two legs. */
function barrierGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [part(0.06, 0.9, 0.5, -0.85, 0.45, 0, '#d9d9d6'), part(0.06, 0.9, 0.5, 0.85, 0.45, 0, '#d9d9d6')];
  for (let i = 0; i < 6; i++) {
    const x = -0.83 + (i + 0.5) * (1.66 / 6);
    const color = i % 2 === 0 ? '#d8352a' : '#f4f4f0';
    parts.push(part(1.66 / 6, 0.2, 0.08, x, 0.78, 0, color), part(1.66 / 6, 0.2, 0.08, x, 0.46, 0, i % 2 === 0 ? '#f4f4f0' : '#d8352a'));
  }
  return mergeGeometries(parts)!;
}

/** An officer's walking state between frames (their own animation, from how far they moved). */
interface Gait {
  x: number;
  z: number;
  phase: number;
  walk: number;
  v: number;
  idle: number;
  heading: number;
}

/**
 * Draws the police at work: the cars (with their red and blue lights, through the shared vehicle set), the officers in uniform and
 * caps (walking, laying out cones, standing with an arm out and waving traffic back), and the cones and barriers of a roadblock.
 */
export class PoliceView {
  readonly group = new THREE.Group();
  private readonly crew: HumanCrowd;
  private readonly cones: THREE.InstancedMesh;
  private readonly barriers: THREE.InstancedMesh;
  private readonly gaits = new Map<number, Gait>();
  private readonly looks = new Map<number, HumanLook>();
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3(1, 1, 1);
  private frame = 0;

  constructor(private readonly vehicles: VehicleSet) {
    this.crew = new HumanCrowd(24);
    this.group.add(this.crew.mesh);
    const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.7 });
    this.cones = new THREE.InstancedMesh(coneGeometry(), mat, CONES);
    this.barriers = new THREE.InstancedMesh(barrierGeometry(), mat, BARRIERS);
    for (const mesh of [this.cones, this.barriers]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.group.add(mesh);
    }
  }

  private lookOf(o: Officer): HumanLook {
    let look = this.looks.get(o.id);
    if (!look)
      this.looks.set(
        o.id,
        (look = {
          shirt: SHIRT, pants: PANTS, skin: SKIN[Math.floor(rnd(o.id, 1) * SKIN.length)], hair: HAIR[Math.floor(rnd(o.id, 2) * HAIR.length)], hat: CAP,
          hairStyle: 1 + Math.floor(rnd(o.id, 3) * 2), longSleeves: false, skirt: false, acc: ACCESSORY.policeGear, accColor: null, hatKind: HAT_KIND.cap, stoop: false,
        }),
      );
    return look;
  }

  /** Draws the cars, officers, cones and barriers; `dt` is real seconds. */
  sync(service: PoliceService, ground: Ground, dt: number): void {
    const step = Math.min(dt, 0.1);
    this.frame++;
    for (const c of service.cars) {
      if (c.state === 'waiting') continue;
      carMatrix(this.m, ground, c.x, c.z, c.heading);
      this.vehicles.add(fixedVehicle('police'), this.m, { lights: c.lights, dwelling: false, damage: c.damage, parts: c.parts, scorch: c.damage * 0.8, seed: c.id * 0.29 });
    }
    // officers on foot
    let n = 0;
    const seen = new Set<number>();
    for (const o of service.officers) {
      if (n >= this.crew.capacity) break;
      seen.add(o.id);
      let g = this.gaits.get(o.id);
      if (!g) this.gaits.set(o.id, (g = { x: o.x, z: o.z, phase: rnd(o.id, 3) * 6.28, walk: 0, v: 0, idle: rnd(o.id, 4) * 50, heading: o.heading }));
      const moved = Math.hypot(o.x - g.x, o.z - g.z);
      g.x = o.x;
      g.z = o.z;
      g.v += ((step > 1e-4 ? Math.min(8, moved / step) : 0) - g.v) * (1 - Math.exp(-step * 8));
      g.walk += ((g.v > 0.3 ? 1 : 0) - g.walk) * (1 - Math.exp(-step * 6));
      g.idle += step;
      g.phase += Math.PI * 2 * Math.min(3.4, g.v / 2.3) * step;
      g.heading += wrap(o.heading - g.heading) * (1 - Math.exp(-step * 8));
      const y = ground.y(o.x, o.z);
      this.m.compose(this.p.set(o.x, y, o.z), this.q.setFromAxisAngle(Y, -g.heading), this.s.set(1, 1.03, 1));
      const pose = o.state === 'directing' || o.state === 'waving' ? POSE.direct : o.state === 'placing' ? POSE.carry : POSE.none;
      this.crew.set(n++, this.m, this.lookOf(o), g.phase, g.walk, g.idle, 1.2, pose);
    }
    this.crew.finish(n);
    if (this.frame % 120 === 0) for (const id of this.gaits.keys()) if (!seen.has(id)) this.gaits.delete(id);
    // the roadblocks: the props that are down so far
    let cones = 0;
    let barriers = 0;
    for (const r of service.roadblocks) {
      for (let i = 0; i < r.placed; i++) {
        const prop = r.props[i];
        if (prop.kind === 'cone' && cones < CONES) this.put(this.cones, cones++, prop, ground, 0);
        else if (prop.kind === 'barrier' && barriers < BARRIERS) this.put(this.barriers, barriers++, prop, ground, Math.PI / 2);
      }
    }
    this.cones.count = cones;
    this.barriers.count = barriers;
    this.cones.instanceMatrix.needsUpdate = true;
    this.barriers.instanceMatrix.needsUpdate = true;
  }

  /** Stands a prop on the ground (a barrier turned across the road: `turn` is the quarter turn from the way the road runs). */
  private put(mesh: THREE.InstancedMesh, i: number, prop: Prop, ground: Ground, turn: number): void {
    this.m.compose(this.p.set(prop.x, ground.y(prop.x, prop.z), prop.z), this.q.setFromAxisAngle(Y, -(prop.heading + turn)), this.s.set(1, 1, 1));
    mesh.setMatrixAt(i, this.m);
  }

  dispose(): void {
    this.crew.dispose();
    for (const mesh of [this.cones, this.barriers]) {
      mesh.geometry.dispose();
      mesh.dispose();
    }
    (this.cones.material as THREE.Material).dispose();
  }
}
