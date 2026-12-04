import * as THREE from 'three';
import { NUKE, type Hazards, type Nuke } from '../sim/hazards';
import { heightAt, type Terrain } from '../sim/terrain';

/** Puffs for one bomb: the fireball, the stem, the cap of the mushroom, and the ring of dust the shock front drives along the ground. */
const FIRE = 90;
const STEM = 150;
const CAP = 240;
const RING = 140;
const PER = FIRE + STEM + CAP + RING;
/** Bombs drawn at once. */
const SLOTS = 2;

const HOT = [
  [0, '#ffffff'], [0.25, '#fff4b8'], [1.2, '#ffc23a'], [3, '#ff7a1a'], [6, '#c2380f'], [12, '#5a2412'],
].map(([t, c]) => ({ t: t as number, c: new THREE.Color(c as string) }));
const ASH = new THREE.Color('#756a5f');
const ASH_DARK = new THREE.Color('#463d36');
const DUST = new THREE.Color('#d2c5ae');
const WARN = new THREE.Color('#ff2a1a');

const hash = (n: number, k = 0) => {
  const x = Math.sin(n * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const smooth = (t: number) => {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
};

/**
 * What a nuclear bomb looks like, drawn from `hazards.nukes`: while it counts down, a pulsing red beam at the target and a ring on the
 * ground marking the blast radius; then a billowing fireball, a mushroom cloud that rises, spreads at the top and lingers for a
 * minute and a half (hot orange at first, cooling to grey-brown), a ring of dust driven out along the ground by the shock front with a
 * bright line at its edge, a flare of light on the buildings, and a darkening of the sky under the cloud. The white-out of the screen
 * itself is the interface's (see `NukeUi`). All the puffs are instances of one mesh, laid out afresh each frame from the age of the bomb.
 */
export class NukeView {
  readonly group = new THREE.Group();
  /** 0..1: how much the sky is darkened by the cloud (the lighting uses it like cloud cover). */
  gloom = 0;
  private readonly puffs: THREE.InstancedMesh;
  private readonly light: THREE.PointLight;
  private readonly beam: THREE.Mesh;
  private readonly warnRing: THREE.Mesh;
  private readonly wave: THREE.Mesh;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private readonly c2 = new THREE.Color();

  constructor(private readonly terrain: Terrain) {
    this.puffs = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.93, depthWrite: false, toneMapped: false }), PER * SLOTS);
    this.puffs.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(PER * SLOTS * 3), 3);
    this.puffs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.puffs.count = 0;
    this.puffs.frustumCulled = false;
    this.puffs.renderOrder = 9;
    this.group.add(this.puffs);
    // (made at the start, with no light in it, so the first bomb does not make every material in the city recompile for the extra light)
    this.light = new THREE.PointLight('#ffb36b', 0, 1500, 1.4);
    this.group.add(this.light);
    const glow = (color: THREE.ColorRepresentation, opacity: number, side: THREE.Side = THREE.FrontSide) =>
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side, depthWrite: false, toneMapped: false });
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 1.4, 900, 14, 1, true).translate(0, 450, 0), glow(WARN, 0.6, THREE.DoubleSide));
    this.warnRing = new THREE.Mesh(new THREE.RingGeometry(0.985, 1, 160).rotateX(-Math.PI / 2), glow(WARN, 0.8, THREE.DoubleSide));
    (this.warnRing.material as THREE.Material).depthTest = false; // (the blast radius shows through the buildings)
    this.warnRing.renderOrder = 30;
    this.wave = new THREE.Mesh(new THREE.RingGeometry(0.955, 1, 160).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#fff3d6', transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
    this.wave.renderOrder = 8;
    for (const o of [this.beam, this.warnRing, this.wave]) {
      o.visible = false;
      o.frustumCulled = false;
      this.group.add(o);
    }
  }

  /** A fireball colour for `t` seconds after the flash. */
  private hot(out: THREE.Color, t: number): THREE.Color {
    let i = 0;
    while (i < HOT.length - 2 && t > HOT[i + 1].t) i++;
    const a = HOT[i];
    const b = HOT[i + 1];
    return out.copy(a.c).lerp(b.c, smooth((t - a.t) / (b.t - a.t)));
  }

  /** `light` is how bright the day is, 0..1 (the cloud is not lit, so it is dimmed at night); `dt` is real seconds. */
  sync(hazards: Hazards, camera: THREE.Camera, dt: number, light = 1): void {
    const step = Math.min(dt, 0.1);
    const T = this.terrain;
    const bombs = hazards.nukes;
    let used = 0;
    let gloom = 0;
    let glow = 0;
    let lit: Nuke | null = null;
    this.beam.visible = this.warnRing.visible = this.wave.visible = false;
    const t = performance.now() / 1000;
    for (const n of bombs) {
      if (!n.detonated) {
        // the countdown: a red beam from the sky and a ring round the whole blast, pulsing faster as the time runs out
        const rate = n.warning < 3 ? 22 : 9;
        const pulse = 0.55 + 0.45 * Math.sin(t * rate);
        this.beam.visible = this.warnRing.visible = true;
        this.beam.position.set(n.x, n.y, n.z);
        this.beam.scale.set(1 + 0.4 * pulse, 1, 1 + 0.4 * pulse);
        (this.beam.material as THREE.MeshBasicMaterial).opacity = 0.25 + 0.45 * pulse;
        this.warnRing.position.set(n.x, n.y + 2, n.z);
        this.warnRing.scale.setScalar(n.radius);
        (this.warnRing.material as THREE.MeshBasicMaterial).opacity = 0.35 + 0.5 * pulse;
        continue;
      }
      if (used >= SLOTS) continue;
      const base = used * PER;
      this.layout(n, base, light, camera);
      used++;
      // the sky darkens under the cloud: quickly after the blast, easing off over the last half minute
      gloom = Math.max(gloom, 0.55 * smooth(n.age / 12) * (1 - smooth((n.age - (NUKE.linger - 35)) / 35)));
      const flare = Math.exp(-n.age / 1.3);
      if (flare > glow) {
        glow = flare;
        lit = n;
      }
      // the shock front's bright line along the ground
      if (n.front < n.radius + 40) {
        this.wave.visible = true;
        this.wave.position.set(n.x, n.y + 1.5, n.z);
        this.wave.scale.setScalar(Math.max(1, n.front));
        (this.wave.material as THREE.MeshBasicMaterial).opacity = 0.5 * (1 - smooth(n.front / n.radius));
      }
    }
    this.gloom += (gloom - this.gloom) * Math.min(1, 2 * step);
    // a flare of light on everything in sight, at the fireball
    const ln = lit as Nuke | null;
    if (ln) {
      this.light.position.set(ln.x, ln.y + 60 + 14 * ln.age, ln.z);
      this.light.intensity = 160000 * glow;
    } else this.light.intensity = 0;
    this.puffs.count = used * PER;
    this.puffs.instanceMatrix.needsUpdate = true;
    if (this.puffs.instanceColor) this.puffs.instanceColor.needsUpdate = true;
    void T;
  }

  /** Places every puff of one bomb at its age. */
  private layout(n: Nuke, base: number, light: number, camera: THREE.Camera): void {
    const T = this.terrain;
    const age = n.age;
    const dim = 0.4 + 0.6 * light;
    const fade = 1 - smooth((age - (NUKE.linger - 28)) / 28); // (the cloud thins away at the end)
    let i = base;
    const put = (x: number, y: number, z: number, size: number, color: THREE.Color) => {
      this.m.compose(this.p.set(x, y, z), this.q.identity(), this.s.setScalar(Math.max(0.01, size)));
      this.puffs.setMatrixAt(i, this.m);
      this.puffs.setColorAt(i, color);
      i++;
    };

    // the fireball: a billowing ball that swells for the first seconds, rises and gives way to the cloud
    const r = 90 * (1 - Math.exp(-age / 0.8));
    const fcy = n.y + 0.55 * r + 7 * age;
    const fireLife = 1 - smooth((age - 4.5) / 3.5);
    for (let k = 0; k < FIRE; k++) {
      const u = (k + 0.5) / FIRE;
      // a spiral over the sphere, so the billows cover it evenly
      const phi = Math.acos(1 - 2 * u);
      const th = Math.PI * (1 + Math.sqrt(5)) * k;
      const shell = r * (0.35 + 0.5 * Math.sqrt(hash(k, 1)));
      const size = (r * (0.3 + 0.16 * hash(k, 2)) + 3) * fireLife;
      const cool = 0.9 + 0.9 * hash(k, 3);
      put(n.x + Math.sin(phi) * Math.cos(th) * shell, fcy + Math.cos(phi) * shell * 0.9, n.z + Math.sin(phi) * Math.sin(th) * shell, size, this.hot(this.c, age * cool));
    }

    // the mushroom: a stem climbing from the ground, and a cap that is a rolling ring of smoke
    const grow = 1 - Math.exp(-age / 11);
    const top = 20 + 360 * grow;
    const rc = 12 + 44 * (1 - Math.exp(-age / 10));
    const Rc = 14 + 92 * (1 - Math.exp(-age / 9));
    const hc = Math.max(8, top - rc * 0.8);
    const stemTop = Math.max(4, hc - rc * 0.3);
    const spin = age * 0.18;
    for (let k = 0; k < STEM; k++) {
      const v = (k + hash(k, 4)) / STEM;
      const y = n.y + v * stemTop;
      const flare = 24 + 20 * (1 - Math.exp(-age / 6));
      const radius = (flare + (11 - flare) * smooth(v * 1.7) + 10 * smooth((v - 0.78) / 0.22)) * (0.9 + 0.2 * hash(k, 5));
      const a = hash(k, 6) * Math.PI * 2 + spin * (1 + v);
      const off = radius * 0.55 * Math.sqrt(hash(k, 7));
      const size = radius * 0.85 * fade;
      const heat = Math.exp(-age / 12) * (1 - 0.5 * v);
      this.cloudColor(this.c, age * (0.65 + 0.5 * v), heat, y - n.y, top, dim);
      put(n.x + Math.cos(a) * off, y, n.z + Math.sin(a) * off, size, this.c);
    }
    for (let k = 0; k < CAP; k++) {
      const th = hash(k, 8) * Math.PI * 2 + spin * 0.4;
      let x: number;
      let y: number;
      let z: number;
      if (k < CAP * 0.28) {
        // the dome of smoke filling the top of the cap
        const rho = Rc * 0.9 * Math.sqrt(hash(k, 9));
        y = hc + rc * (0.15 + 0.7 * hash(k, 10));
        x = Math.cos(th) * rho;
        z = Math.sin(th) * rho;
      } else {
        // the rolling ring: smoke rises in the middle and curls over and down at the edge
        const phi = hash(k, 11) * Math.PI * 2 + age * 0.4 * (1 + 0.3 * hash(k, 12));
        const rho = Rc + rc * Math.cos(phi);
        y = hc + rc * 0.85 * Math.sin(phi);
        x = Math.cos(th) * rho;
        z = Math.sin(th) * rho;
      }
      const size = rc * (0.5 + 0.28 * hash(k, 13)) * fade;
      const heat = Math.exp(-age / 9) * (0.45 + 0.55 * (1 - (y - hc) / (2 * rc) - 0.5));
      this.cloudColor(this.c, age * (0.7 + 0.5 * hash(k, 14)), heat, y - n.y, top, dim);
      put(n.x + x, n.y + y, n.z + z, size, this.c);
    }

    // the dust the shock front drives along the ground, in a ring that thins as it reaches the edge
    const ringFade = 1 - smooth((age - n.radius / NUKE.wave) / 6);
    for (let k = 0; k < RING; k++) {
      const a = (k / RING) * Math.PI * 2 + hash(k, 15) * 0.04;
      const reach = n.front + (age - n.radius / NUKE.wave > 0 ? (age - n.radius / NUKE.wave) * NUKE.wave * 0.25 : 0) - hash(k, 16) * 14;
      const x = n.x + Math.cos(a) * reach;
      const z = n.z + Math.sin(a) * reach;
      const size = (7 + 10 * (reach / n.radius) + 5 * hash(k, 17)) * ringFade;
      this.c.copy(DUST).multiplyScalar(dim);
      put(x, heightAt(T, x, z) + 3 + 5 * hash(k, 18), z, size, this.c);
    }
    void camera;
  }

  /** The colour of a puff of the cloud: the glow of the fire at first, cooling through brown to grey as it ages and as it rises. */
  private cloudColor(out: THREE.Color, t: number, heat: number, height: number, top: number, dim: number): THREE.Color {
    this.hot(out, t);
    const cool = smooth((t - 5) / 24);
    this.c2.copy(ASH).lerp(ASH_DARK, 0.5 * (1 - height / Math.max(1, top)));
    out.lerp(this.c2, Math.max(cool, 1 - Math.min(1, heat * 1.6)));
    const glowing = Math.min(1, heat * 1.2);
    return out.multiplyScalar(glowing + (1 - glowing) * dim);
  }

  dispose(): void {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (mat) for (const x of Array.isArray(mat) ? mat : [mat]) x.dispose();
    });
  }
}
