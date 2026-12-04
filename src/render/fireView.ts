import * as THREE from 'three';
import type { FireService, Fighter, Truck } from '../sim/firefighting';
import type { Ground } from '../sim/ground';
import type { Blocker } from '../sim/collapse';
import { fixedVehicle } from '../sim/vehicles';
import { carMatrix } from './carPose';
import { ACCESSORY, HAT_KIND, HumanCrowd, POSE, type HumanLook } from './human';
import type { VehicleSet } from './vehicleSet';

const JETS = 700;
const Y = new THREE.Vector3(0, 1, 0);
const GRAVITY = 9.8;
const SKIN = ['#f1c9a5', '#e0ac82', '#c68863', '#8d5a3c', '#5a3a26'].map((c) => new THREE.Color(c));
const COAT = new THREE.Color('#d9a520');
const HELMET = ['#f2c230', '#d33a2a', '#f2c230'].map((c) => new THREE.Color(c));
const NAVY = new THREE.Color('#1e2430');
const DARK = new THREE.Color('#222831');
const HAIR = new THREE.Color('#2a1f18');
const WATER = new THREE.Color('#bfe3ff');

interface Jet {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
}

/** A firefighter's walking state between frames (their own animation, from how far they moved). */
interface Gait {
  x: number;
  z: number;
  phase: number;
  walk: number;
  v: number;
  idle: number;
  heading: number;
}

const rnd = (id: number, k: number) => {
  const x = Math.sin(id * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Draws the fire service at work: the trucks (with flashing lights, through the shared vehicle set), the firefighters in their
 * coats, helmets and air tanks running to the fire and holding their hoses, and the water they spray (arcs of droplets from
 * the nozzle to the flames).
 */
export class FireView {
  readonly group = new THREE.Group();
  private readonly crew: HumanCrowd;
  private readonly jets: THREE.InstancedMesh;
  private readonly drops: Jet[] = [];
  private readonly gaits = new Map<number, Gait>();
  private readonly looks = new Map<number, HumanLook>();
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  private spray = 0;
  private frame = 0;

  constructor(private readonly vehicles: VehicleSet) {
    this.crew = new HumanCrowd(48);
    this.group.add(this.crew.mesh);
    this.jets = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.75, depthWrite: false }), JETS);
    this.jets.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(JETS * 3), 3);
    this.jets.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.jets.count = 0;
    this.jets.frustumCulled = false;
    this.jets.renderOrder = 6;
    this.group.add(this.jets);
  }

  private lookOf(f: Fighter): HumanLook {
    let look = this.looks.get(f.id);
    if (!look)
      this.looks.set(
        f.id,
        (look = {
          shirt: NAVY, pants: DARK, skin: SKIN[Math.floor(rnd(f.id, 1) * SKIN.length)], hair: HAIR, hat: HELMET[Math.floor(rnd(f.id, 2) * HELMET.length)],
          hairStyle: 1, longSleeves: true, skirt: false, acc: ACCESSORY.crew, accColor: COAT, hatKind: HAT_KIND.fire, stoop: false,
        }),
      );
    return look;
  }

  /** Draws the trucks and crews and the water; `dt` is real seconds. */
  sync(service: FireService, ground: Ground, dt: number): void {
    const step = Math.min(dt, 0.1);
    this.frame++;
    // trucks
    for (const t of service.trucks) {
      if (t.state === 'waiting') continue;
      carMatrix(this.m, ground, t.x, t.z, t.heading);
      this.vehicles.add(fixedVehicle('firetruck'), this.m, { lights: t.lights, dwelling: false, damage: t.damage, parts: t.parts, scorch: t.damage * 0.8, seed: t.id * 0.29 });
    }
    // crews
    let n = 0;
    const seen = new Set<number>();
    for (const f of service.fighters) {
      if (n >= this.crew.capacity) break;
      seen.add(f.id);
      let g = this.gaits.get(f.id);
      if (!g) this.gaits.set(f.id, (g = { x: f.x, z: f.z, phase: rnd(f.id, 3) * 6.28, walk: 0, v: 0, idle: rnd(f.id, 4) * 50, heading: f.heading }));
      const moved = Math.hypot(f.x - g.x, f.z - g.z);
      g.x = f.x;
      g.z = f.z;
      g.v += ((step > 1e-4 ? Math.min(8, moved / step) : 0) - g.v) * (1 - Math.exp(-step * 8));
      g.walk += ((g.v > 0.3 ? 1 : 0) - g.walk) * (1 - Math.exp(-step * 6));
      g.idle += step;
      g.phase += Math.PI * 2 * Math.min(3.4, g.v / 2.3) * step;
      g.heading += wrap(f.heading - g.heading) * (1 - Math.exp(-step * 8));
      const y = ground.y(f.x, f.z);
      this.m.compose(this.p.set(f.x, y, f.z), this.q.setFromAxisAngle(Y, -g.heading), this.s.set(1, 1.04, 1));
      const pose = f.state === 'spraying' ? POSE.hose : g.v > 2.2 ? POSE.run : POSE.none;
      this.crew.set(n++, this.m, this.lookOf(f), g.phase, g.walk, g.idle, 1.2, pose);
      // the hose: droplets from the nozzle (a little in front of them, at chest height) to where the fire is
      if (f.state === 'spraying') this.emit(f, y, step, ground);
    }
    this.crew.finish(n);
    if (this.frame % 120 === 0) for (const id of this.gaits.keys()) if (!seen.has(id)) this.gaits.delete(id);
    this.droplets(step);
  }

  /** Sends droplets from a firefighter's nozzle in arcs to the point they are aiming at. */
  private emit(f: Fighter, y: number, step: number, ground: Ground): void {
    this.spray += step * 40;
    const per = Math.floor(this.spray);
    if (per < 1) return;
    this.spray -= per;
    const ox = f.x + Math.cos(f.heading) * 0.7;
    const oz = f.z + Math.sin(f.heading) * 0.7;
    const oy = y + 1.15;
    const ty = ground.y(f.aim.x, f.aim.z) + f.aim.y;
    const dx = f.aim.x - ox;
    const dz = f.aim.z - oz;
    const dist = Math.hypot(dx, dz);
    const T = Math.min(1.8, Math.max(0.6, dist / 13));
    for (let i = 0; i < per && this.drops.length < JETS; i++) {
      const spread = 0.5;
      const tx = dx + (Math.random() - 0.5) * spread * 2;
      const tz = dz + (Math.random() - 0.5) * spread * 2;
      this.drops.push({ x: ox, y: oy, z: oz, vx: tx / T, vz: tz / T, vy: (ty - oy + 0.5 * GRAVITY * T * T) / T + (Math.random() - 0.5) * 0.6, age: 0, life: T * (0.95 + Math.random() * 0.1) });
    }
  }

  private droplets(step: number): void {
    let n = 0;
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      d.age += step;
      if (d.age >= d.life) {
        this.drops.splice(i, 1);
        continue;
      }
      d.vy -= GRAVITY * step;
      d.x += d.vx * step;
      d.y += d.vy * step;
      d.z += d.vz * step;
    }
    for (const d of this.drops) {
      this.m.compose(this.p.set(d.x, d.y, d.z), this.q.identity(), this.s.setScalar(0.09 + 0.05 * (d.age / d.life)));
      this.jets.setMatrixAt(n, this.m);
      this.jets.setColorAt(n, WATER);
      n++;
    }
    this.jets.count = n;
    this.jets.instanceMatrix.needsUpdate = true;
    this.jets.instanceColor!.needsUpdate = true;
  }

  /** Trucks with their sirens on (where the sound comes from). */
  static sirens(service: FireService): Truck[] {
    return service.trucks.filter((t) => t.siren);
  }

  /** The boxes parked trucks fill in the road, for the traffic to go round. */
  static parked(service: FireService): Blocker[] {
    return service.trucks.filter((t) => t.state === 'working').map((t) => ({ x: t.x, z: t.z, hx: 4.75, hz: 1.35, c: Math.cos(t.heading), s: Math.sin(t.heading) }));
  }

  dispose(): void {
    this.crew.dispose();
    this.jets.geometry.dispose();
    (this.jets.material as THREE.Material).dispose();
    this.jets.dispose();
  }
}
