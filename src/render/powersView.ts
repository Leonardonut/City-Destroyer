import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BodyFx } from '../sim/bodies';
import type { Ground } from '../sim/ground';
import type { CityGrowth } from '../sim/growth';
import { floorBand, floorHeat, type Fire, type Hazards } from '../sim/hazards';
import { girth, perimeterAt, perimeterOf, type Edge } from '../sim/perimeter';
import { heightAt, type Terrain } from '../sim/terrain';
import type { Torch } from '../sim/burn';
import { FlameView } from './flames';
import { drawPuff, finishSmoke, puff as makePuff, smokeMesh, stepPuff, wind, type SmokePuff } from './smoke';
import type { Weather } from '../sim/weather';

const UP = new THREE.Vector3(0, 1, 0);
const PUFFS = 1600;
const STARS = 160;
const SEGMENTS = 360;
const ROCKETS = 24;
const X_AXIS = new THREE.Vector3(1, 0, 0);

const SMOKE = ['#f4f1ea', '#d8d4cc', '#bdb9b2'].map((c) => new THREE.Color(c));
const SOOT = ['#3a3633', '#4a4541', '#2c2a28'].map((c) => new THREE.Color(c));
const FIRE = ['#ff6a1a', '#ffb02e', '#ff3d1a'].map((c) => new THREE.Color(c));
const WHITE = new THREE.Color('#ffffff');

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size: number;
  grow: number;
  color: THREE.Color;
  spin: number;
}

const hash = (n: number, k = 0) => {
  const x = Math.sin(n * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const smooth = (t: number) => {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
};

/** A five-pointed star, thin. */
function starGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 1 : 0.45;
    const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
    if (i === 0) shape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  return new THREE.ExtrudeGeometry(shape, { depth: 0.25, bevelEnabled: false }).translate(0, 0, -0.125);
}

/**
 * Everything the god powers look like: lightning, meteors and their blasts and craters, the orbital laser, fires with smoke,
 * flood water, cartoon poofs and stars, punch swings and pistol tracers, and the weather
 * (rain, snow, storm flashes). Driven each frame from the hazard and weather state in the simulation.
 */
export class PowersView implements BodyFx {
  readonly group = new THREE.Group();
  /** 0..1: how much the sky is lit by a lightning flash right now (the lighting adds it). */
  flash = 0;
  /** Things burning that are not fires of the simulation (wrecked cars, furniture): the caller sets them before each `sync`, which draws their flames and smoke and clears them. */
  readonly torches: Torch[] = [];
  /** Every flame, ember and fire-light in the city. */
  readonly flames = new FlameView();
  /** The fires as heard from the camera (how far, how big), for the crackling: refilled by each `sync`. */
  readonly noise: { distance: number; size: number }[] = [];

  private readonly puffs: SmokePuff[] = [];
  private clock = 0;
  private readonly breeze = { x: 0, z: 0 };
  /** How bright the day is, 0..1 (smoke is not lit, so it is dimmed at night). */
  light = 1;
  private readonly sparks: Particle[] = [];
  private readonly puffMesh: THREE.InstancedMesh;
  private readonly starMesh: THREE.InstancedMesh;
  private readonly segMesh: THREE.InstancedMesh;
  private readonly rocketBody: THREE.InstancedMesh;
  private readonly rocketHead: THREE.InstancedMesh;
  private readonly meteorMesh: THREE.Mesh;
  private readonly trailMesh: THREE.Mesh;
  private readonly blastMesh: THREE.Mesh;
  private readonly beam: THREE.Mesh;
  private readonly beamGlow: THREE.Mesh;
  private readonly craters = new Map<number, THREE.Mesh>();
  private readonly floods = new Map<number, THREE.Mesh>();
  private readonly blasts: { x: number; y: number; z: number; r: number; t: number }[] = [];
  private readonly timed: { kind: 'slash' | 'tracer'; a: THREE.Vector3; b: THREE.Vector3; t: number; heading: number }[] = [];
  private readonly slashMesh: THREE.Mesh;
  private readonly tracerMesh: THREE.Mesh;
  private readonly rain: THREE.LineSegments;
  private readonly snow: THREE.Points;
  private readonly rainU = { uTime: { value: 0 }, uAmount: { value: 0 }, uCam: { value: new THREE.Vector3() } };
  private readonly snowU = { uTime: { value: 0 }, uAmount: { value: 0 }, uCam: { value: new THREE.Vector3() } };
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private smokeClock = 0;
  private readonly edge: Edge = { x: 0, z: 0, nx: 0, nz: 0 };
  /** Seconds this frame lasts (embers are thrown at a rate per second). */
  private frame = 0.016;
  private stormClock = 4;
  private distant: { x: number; z: number; t: number }[] = [];

  constructor(private readonly terrain: Terrain) {
    const glow = (color: string, opacity = 1) => new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: opacity >= 1, toneMapped: false });
    const instanced = (geo: THREE.BufferGeometry, mat: THREE.Material, cap: number, colors = true) => {
      const mesh = new THREE.InstancedMesh(geo, mat, cap);
      if (colors) mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return mesh;
    };
    this.puffMesh = smokeMesh(PUFFS);
    this.puffMesh.renderOrder = 6;
    this.group.add(this.puffMesh);
    this.starMesh = instanced(starGeometry(), new THREE.MeshBasicMaterial({ color: '#ffe14a', toneMapped: false }), STARS, false);
    this.group.add(this.flames.group);
    // rockets: a slim body and fins, and a hot bright head
    const body = new THREE.CylinderGeometry(0.11, 0.11, 1.5, 7).rotateZ(-Math.PI / 2);
    const nose = new THREE.ConeGeometry(0.11, 0.4, 7).rotateZ(-Math.PI / 2).translate(0.95, 0, 0);
    this.rocketBody = instanced(mergeGeometries([body, nose])!, new THREE.MeshStandardMaterial({ color: '#d8d8d2', roughness: 0.4, metalness: 0.5 }), ROCKETS, false);
    this.rocketHead = instanced(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshBasicMaterial({ color: '#ffb35a', toneMapped: false }), ROCKETS, false);
    this.segMesh = instanced(new THREE.BoxGeometry(1, 1, 1), glow('#dfeaff'), SEGMENTS, false);

    this.meteorMesh = new THREE.Mesh(new THREE.IcosahedronGeometry(4, 1), new THREE.MeshBasicMaterial({ color: '#ff8a2a', toneMapped: false }));
    this.trailMesh = new THREE.Mesh(new THREE.ConeGeometry(4.2, 60, 10, 1, true).translate(0, 30, 0), glow('#ff6a1a', 0.55));
    this.trailMesh.renderOrder = 6;
    this.blastMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 12), glow('#ffb347', 0.5));
    this.blastMesh.renderOrder = 6;
    for (const o of [this.meteorMesh, this.trailMesh, this.blastMesh]) {
      o.visible = false;
      o.frustumCulled = false;
      this.group.add(o);
    }
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 600, 14, 1, true).translate(0, 300, 0), glow('#7af4ff', 0.9));
    this.beamGlow = new THREE.Mesh(new THREE.CylinderGeometry(6.5, 6.5, 600, 14, 1, true).translate(0, 300, 0), glow('#b07aff', 0.3));
    for (const o of [this.beam, this.beamGlow]) {
      o.visible = false;
      o.frustumCulled = false;
      o.renderOrder = 6;
      this.group.add(o);
    }

    this.slashMesh = new THREE.Mesh(new THREE.RingGeometry(0.7, 1, 18, 1, -0.9, 1.8), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }));
    this.tracerMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 0.06, 0.06).translate(0.5, 0, 0), glow('#fff2a8'));
    for (const o of [this.slashMesh, this.tracerMesh]) {
      o.visible = false;
      o.frustumCulled = false;
      this.group.add(o);
    }

    // rain: streaks that fall and wrap inside a box round the camera, all animated in the vertex shader
    const N = 5200;
    const rp = new Float32Array(N * 6);
    const rs = new Float32Array(N * 6);
    for (let i = 0; i < N; i++) {
      const sx = hash(i, 1);
      const sy = hash(i, 2);
      const sz = hash(i, 3);
      for (let k = 0; k < 2; k++) {
        rs.set([sx, sy, sz], i * 6 + k * 3);
        rp.set([0, k, 0], i * 6 + k * 3);
      }
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(rp, 3));
    rg.setAttribute('aSeed', new THREE.BufferAttribute(rs, 3));
    this.rain = new THREE.LineSegments(rg, new THREE.ShaderMaterial({
      uniforms: this.rainU, transparent: true, depthWrite: false,
      vertexShader: /* glsl */ `
        uniform float uTime; uniform vec3 uCam; attribute vec3 aSeed;
        void main() {
          float H = 90.0;
          vec3 p = vec3((aSeed.x - 0.5) * 160.0, 0.0, (aSeed.z - 0.5) * 160.0) + vec3(floor(uCam.x / 160.0 + 0.5) * 0.0, 0.0, 0.0);
          p.x += uCam.x; p.z += uCam.z;
          float y = mod(aSeed.y * H - uTime * (38.0 + aSeed.x * 10.0), H);
          p.y = uCam.y - 45.0 + y + position.y * 2.6;
          p.x += position.y * 0.5;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: /* glsl */ `uniform float uAmount; void main() { gl_FragColor = vec4(0.72, 0.8, 0.95, 0.42 * uAmount); }`,
    }));
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    this.rain.renderOrder = 8;
    this.group.add(this.rain);
    const SN = 3800;
    const sp = new Float32Array(SN * 3);
    for (let i = 0; i < SN; i++) sp.set([hash(i, 4), hash(i, 5), hash(i, 6)], i * 3);
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    this.snow = new THREE.Points(sg, new THREE.ShaderMaterial({
      uniforms: this.snowU, transparent: true, depthWrite: false,
      vertexShader: /* glsl */ `
        uniform float uTime; uniform vec3 uCam;
        void main() {
          float H = 90.0;
          vec3 p = vec3((position.x - 0.5) * 150.0 + uCam.x, 0.0, (position.z - 0.5) * 150.0 + uCam.z);
          p.y = uCam.y - 45.0 + mod(position.y * H - uTime * (4.0 + position.x * 3.0), H);
          p.x += sin(uTime * 0.7 + position.z * 40.0) * 2.0; p.z += cos(uTime * 0.6 + position.x * 40.0) * 2.0;
          vec4 mv = viewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(260.0 / max(1.0, -mv.z), 1.5, 6.0);
        }`,
      fragmentShader: /* glsl */ `uniform float uAmount; void main() { vec2 d = gl_PointCoord - 0.5; if (dot(d, d) > 0.25) discard; gl_FragColor = vec4(1.0, 1.0, 1.0, 0.85 * uAmount); }`,
    }));
    this.snow.frustumCulled = false;
    this.snow.visible = false;
    this.snow.renderOrder = 8;
    this.group.add(this.snow);
  }

  // ----------------------------------------------------------- one-shot effects

  poof(x: number, y: number, z: number): void {
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + Math.random();
      const sp = 1.2 + Math.random() * 1.6;
      this.addPuff(makePuff({ x: x + Math.cos(a) * 0.4, y: y + Math.random() * 0.8, z: z + Math.sin(a) * 0.4, vx: Math.cos(a) * sp, vy: 0.6 + Math.random() * 1.2, vz: Math.sin(a) * sp, life: 1.6 + Math.random() * 0.8, size: 0.45, grow: 1.6, color: SMOKE[i % 3], peak: 0.8, lift: 0.4, drag: 1.2 }));
    }
    this.stars(x, y + 0.6, z);
  }

  /** A car blowing up (or anything else that goes off with a bang): a flash of fire, a ball of black smoke, a shower of sparks. */
  explosion(x: number, y: number, z: number, size = 3): void {
    this.flash = Math.max(this.flash, 0.25);
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = (2 + Math.random() * 6) * (0.6 + size * 0.15);
      this.addPuff(makePuff({
        x: x + Math.cos(a) * size * 0.3, y: y + Math.random() * size * 0.5, z: z + Math.sin(a) * size * 0.3,
        vx: Math.cos(a) * sp, vy: 2 + Math.random() * 6, vz: Math.sin(a) * sp,
        life: i < 7 ? 0.9 + Math.random() * 0.8 : 7 + Math.random() * 7, size: size * (i < 7 ? 0.6 : 0.5), grow: size * (i < 7 ? 1.4 : 3 + Math.random() * 3),
        color: i < 7 ? FIRE[i % 3] : SOOT[i % 3], peak: i < 7 ? 0.95 : 0.85, lift: i < 7 ? 2 : 2.2, drag: 0.8,
      }));
    }
    for (let i = 0; i < 9; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 3 + Math.random() * 7;
      if (this.sparks.length < STARS) this.sparks.push({ x, y: y + 0.5, z, vx: Math.cos(a) * sp, vy: 4 + Math.random() * 6, vz: Math.sin(a) * sp, age: 0, life: 0.9 + Math.random() * 0.6, size: 0.18 + Math.random() * 0.12, grow: 0, color: WHITE, spin: (Math.random() - 0.5) * 14 });
    }
  }

  /** Stars flying out and up (a cartoon death), or circling a head. */
  stars(x: number, y: number, z: number): void {
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + Math.random();
      const sp = 1.5 + Math.random() * 2.5;
      if (this.sparks.length < STARS) this.sparks.push({ x, y, z, vx: Math.cos(a) * sp, vy: 3 + Math.random() * 3, vz: Math.sin(a) * sp, age: 0, life: 1.5 + Math.random() * 0.4, size: 0.42 + Math.random() * 0.2, grow: 0, color: WHITE, spin: (Math.random() - 0.5) * 12 });
    }
  }

  /** A swing in front of someone at (x, y, z) facing `heading`. */
  slash(x: number, y: number, z: number, heading: number): void {
    this.timed.push({ kind: 'slash', a: new THREE.Vector3(x, y, z), b: new THREE.Vector3(), t: 0, heading });
  }

  /** A pistol tracer between two points. */
  tracer(a: THREE.Vector3, b: THREE.Vector3): void {
    this.timed.push({ kind: 'tracer', a: a.clone(), b: b.clone(), t: 0, heading: 0 });
  }

  private addPuff(p: SmokePuff): void {
    if (this.puffs.length < PUFFS) this.puffs.push(p);
  }

  // ---------------------------------------------------------------- per frame

  /** Draws the state of the powers. `nowMs` is a wall clock; `dt` real seconds. */
  sync(hazards: Hazards, weather: Weather, growth: CityGrowth, ground: Ground, camera: THREE.Camera, nowMs: number, dt: number): void {
    const t = nowMs / 1000;
    const step = Math.min(dt, 0.1);
    this.frame = step;
    this.flash = Math.max(0, this.flash - step * 3.5);
    const T = this.terrain;

    // bolts of lightning
    let seg = 0;
    const segment = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, w: number) => {
      if (seg >= SEGMENTS) return;
      this.p.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
      const dir = this.s.set(bx - ax, by - ay, bz - az);
      const len = dir.length();
      this.q.setFromUnitVectors(UP, dir.normalize());
      this.m.compose(this.p, this.q, this.s.set(w, len, w));
      this.segMesh.setMatrixAt(seg++, this.m);
    };
    const bolt = (x: number, z: number, age: number, id: number) => {
      const fade = 1 - age / 0.9;
      if (fade <= 0) return;
      const gy = heightAt(T, x, z);
      let px = x + (hash(id, 9) - 0.5) * 60;
      let py = gy + 420;
      let pz = z + (hash(id, 10) - 0.5) * 60;
      const flicker = Math.floor(age * 18) % 2 === 0 ? 1 : 0.6;
      const n = 18;
      for (let i = 1; i <= n; i++) {
        const u = i / n;
        const nx = x + (px0(id, 1, i) * (1 - u) * 14 + (hash(id, 9) - 0.5) * 60 * (1 - u));
        const nz = z + (px0(id, 2, i) * (1 - u) * 14 + (hash(id, 10) - 0.5) * 60 * (1 - u));
        const ny = gy + 420 * (1 - u);
        segment(px, py, pz, i === n ? x : nx, i === n ? gy : ny, i === n ? z : nz, (0.22 + 0.4 * (1 - u)) * fade * flicker);
        px = nx;
        py = ny;
        pz = nz;
      }
      this.flash = Math.max(this.flash, fade * flicker * 0.85);
    };
    for (const b of hazards.bolts) bolt(b.x, b.z, b.age, b.id);
    // far-off bolts in a storm (only to look at)
    if (weather.storm > 0.3) {
      this.stormClock -= step;
      if (this.stormClock <= 0) {
        this.stormClock = 2 + Math.random() * 6 / Math.max(0.3, weather.storm);
        const cam = camera.position;
        const a = Math.random() * Math.PI * 2;
        const r = 120 + Math.random() * 500;
        this.distant.push({ x: cam.x + Math.cos(a) * r, z: cam.z + Math.sin(a) * r, t: 0 });
      }
    }
    this.distant = this.distant.filter((d) => (d.t += step) < 0.9);
    this.distant.forEach((d, i) => bolt(d.x, d.z, d.t, 7000 + i + Math.floor(d.x)));
    this.segMesh.count = seg;
    this.segMesh.instanceMatrix.needsUpdate = true;

    // meteors on their way down
    const meteor = hazards.meteors[0];
    this.meteorMesh.visible = this.trailMesh.visible = !!meteor;
    if (meteor) {
      const u = Math.min(1, meteor.age / meteor.fall);
      const dir = this.p.set(-0.32, 1, -0.22).normalize();
      const dist = 420 * (1 - u * u);
      const gy = heightAt(T, meteor.x, meteor.z);
      this.meteorMesh.position.set(meteor.x + dir.x * dist, gy + dir.y * dist + 2, meteor.z + dir.z * dist);
      this.trailMesh.position.copy(this.meteorMesh.position);
      this.trailMesh.quaternion.setFromUnitVectors(UP, dir);
      this.meteorMesh.scale.setScalar(0.9 + meteor.radius / 60);
      this.trailMesh.scale.set(1, 1 + 1.5 * u, 1);
    }
    for (const b of hazards.blasts.splice(0)) {
      this.blasts.push({ x: b.x, y: heightAt(T, b.x, b.z), z: b.z, r: b.radius, t: 0 });
      this.flash = 1;
      for (let i = 0; i < 40; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = 4 + Math.random() * 16;
        this.addPuff(makePuff({ x: b.x + Math.cos(a) * 3, y: heightAt(T, b.x, b.z) + 1, z: b.z + Math.sin(a) * 3, vx: Math.cos(a) * sp, vy: 3 + Math.random() * 8, vz: Math.sin(a) * sp, life: 9 + Math.random() * 9, size: 3, grow: 8 + Math.random() * 8, color: i % 3 === 0 ? SOOT[i % 3] : SMOKE[i % 3], peak: 0.85, lift: 1.5, drag: 0.5 }));
      }
    }
    const blast = this.blasts[0];
    this.blastMesh.visible = !!blast;
    if (blast) {
      blast.t += step;
      const u = blast.t / 0.9;
      if (u >= 1) this.blasts.shift();
      else {
        this.blastMesh.position.set(blast.x, blast.y + 2, blast.z);
        this.blastMesh.scale.setScalar(blast.r * 1.3 * smooth(u) + 1);
        (this.blastMesh.material as THREE.MeshBasicMaterial).opacity = 0.6 * (1 - u);
      }
    }

    // craters: a scorch mark draped over the ground
    const live = new Set<number>();
    for (const c of hazards.craters) {
      live.add(c.id);
      if (!this.craters.has(c.id)) {
        const rings = 7;
        const slices = 24;
        const pos: number[] = [0, heightAt(T, c.x, c.z) + 0.45, 0];
        const idx: number[] = [];
        for (let r = 1; r <= rings; r++)
          for (let k = 0; k < slices; k++) {
            const a = (k / slices) * Math.PI * 2;
            const rr = (r / rings) * c.radius * (0.85 + 0.25 * hash(c.id * 31 + k, r));
            pos.push(Math.cos(a) * rr, heightAt(T, c.x + Math.cos(a) * rr, c.z + Math.sin(a) * rr) + 0.45, Math.sin(a) * rr);
          }
        for (let k = 0; k < slices; k++) idx.push(0, 1 + k, 1 + ((k + 1) % slices));
        for (let r = 1; r < rings; r++)
          for (let k = 0; k < slices; k++) {
            const a = 1 + (r - 1) * slices + k;
            const b = 1 + (r - 1) * slices + ((k + 1) % slices);
            idx.push(a, a + slices, b, b, a + slices, b + slices);
          }
        // positions are relative to the centre in x/z but absolute in y: undo by using a group at the centre's x/z
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setIndex(idx);
        const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: '#15110e', transparent: true, opacity: 0.88, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
        mesh.position.set(c.x, 0, c.z);
        mesh.frustumCulled = false;
        this.group.add(mesh);
        this.craters.set(c.id, mesh);
      }
      (this.craters.get(c.id)!.material as THREE.MeshBasicMaterial).opacity = 0.88 * (1 - smooth((c.age - 180) / 60));
    }
    for (const [id, mesh] of this.craters)
      if (!live.has(id)) {
        this.group.remove(mesh);
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
        this.craters.delete(id);
      }

    // rockets in flight: the body and its hot tail, a trail of smoke left behind, and a light that travels with it
    let nr = 0;
    const rocketGlows: number[][] = [];
    for (const r of hazards.rockets) {
      if (nr >= ROCKETS) break;
      const u = Math.min(1, r.age / r.dur);
      const dx = r.to.x - r.from.x;
      const dy = r.to.y - r.from.y;
      const dz = r.to.z - r.from.z;
      const dist = Math.hypot(dx, dy, dz) || 1;
      const x = r.from.x + dx * u;
      const y = r.from.y + dy * u;
      const z = r.from.z + dz * u;
      this.q.setFromUnitVectors(X_AXIS, this.p.set(dx / dist, dy / dist, dz / dist));
      this.m.compose(this.s.set(x, y, z), this.q, this.p.set(1, 1, 1));
      this.rocketBody.setMatrixAt(nr, this.m);
      this.m.compose(this.s.set(x - (dx / dist) * 0.85, y - (dy / dist) * 0.85, z - (dz / dist) * 0.85), this.q.identity(), this.p.setScalar(0.3 + 0.06 * Math.sin(t * 40 + r.id)));
      this.rocketHead.setMatrixAt(nr, this.m);
      nr++;
      // (a puff for every metre or two it has flown this frame, so the trail has no gaps at any speed)
      const flown = (dist / r.dur) * step;
      for (let k = 0; k < Math.min(8, Math.ceil(flown / 1.6)); k++) {
        const back = (k / Math.max(1, Math.ceil(flown / 1.6))) * flown + 1.2;
        this.addPuff(makePuff({
          x: x - (dx / dist) * back + (Math.random() - 0.5) * 0.25, y: y - (dy / dist) * back + (Math.random() - 0.5) * 0.25, z: z - (dz / dist) * back + (Math.random() - 0.5) * 0.25,
          vx: (Math.random() - 0.5) * 0.5, vy: 0.3 + Math.random() * 0.5, vz: (Math.random() - 0.5) * 0.5,
          life: 2.2 + Math.random() * 1.6, size: 0.3, grow: 1.7 + Math.random() * 1.3, color: SMOKE[k % 3], peak: 0.5, lift: 0.25,
        }));
      }
      rocketGlows.push([x, y, z]);
      if (step > 0) this.flames.spark(x - (dx / dist) * 1.2, y - (dy / dist) * 1.2, z - (dz / dist) * 1.2, 0.15, 1, 0.5);
    }
    for (const mesh of [this.rocketBody, this.rocketHead]) {
      mesh.count = nr;
      mesh.instanceMatrix.needsUpdate = true;
    }

    // the orbital laser
    const sweep = hazards.sweeps[0];
    this.beam.visible = this.beamGlow.visible = !!sweep;
    if (sweep) {
      const gy = heightAt(T, sweep.x, sweep.z);
      const fade = Math.min(1, sweep.age / 0.6, (sweep.dur + 1.5 - sweep.age) / 1.2);
      for (const o of [this.beam, this.beamGlow]) {
        o.position.set(sweep.x, gy, sweep.z);
        o.scale.set(fade * (0.85 + 0.15 * Math.sin(t * 40)), 1, fade * (0.85 + 0.15 * Math.sin(t * 40)));
      }
      if (Math.random() < 0.5) this.addPuff(makePuff({ x: sweep.x + (Math.random() - 0.5) * 8, y: gy + 0.5, z: sweep.z + (Math.random() - 0.5) * 8, vx: (Math.random() - 0.5) * 3, vy: 3 + Math.random() * 4, vz: (Math.random() - 0.5) * 3, life: 3.5 + Math.random() * 2, size: 1.2, grow: 5, color: SOOT[0], peak: 0.6, lift: 1.2 }));
    }

    // fires: flames, embers and light round each fire, and smoke rising from it
    const flames = this.flames;
    flames.begin();
    for (const g of rocketGlows) flames.glow(g[0], g[1], g[2], 0.5);
    this.noise.length = 0;
    this.smokeClock += step;
    const emit = this.smokeClock > 0.12;
    if (emit) this.smokeClock = 0;
    const eye = camera.position;
    for (const f of hazards.fires) {
      const b = f.building >= 0 ? growth.building(f.building) : undefined;
      const gy = heightAt(T, f.x, f.z);
      const floors = b ? Math.max(b.floors, b.targetFloors, 1) : 0;
      const top = b ? floors * 3.4 : 0;
      const dist = Math.hypot(eye.x - f.x, eye.y - gy - top * 0.4, eye.z - f.z);
      // (far fires are drawn with fewer flames, and more of them as the camera comes near)
      const lod = dist < 250 ? 1 : dist < 600 ? 0.6 : 0.35;
      // a fire dwindles as its fuel runs low, and is only a low glow of embers once it is gone
      const dying = f.phase === 'embers' ? 0.22 : 1 - 0.6 * smooth((6 - f.life) / 6);
      const heat = Math.max(f.heat, f.phase === 'embers' ? 0.4 : 0) * dying;
      this.noise.push({ distance: dist, size: (b ? 3 + floors * 0.5 : 1 + f.radius * 0.5) * heat });
      if (heat < 0.03) continue;
      if (b) this.buildingBlaze(f, b, gy, heat, lod, dist);
      else this.groundBlaze(f.id, f.x, f.z, f.radius, heat, lod, dist);
      // (a building's light stands outside its wall, on the side the camera is, so that the wall is lit: a light inside a box lights nothing)
      let lx = f.x;
      let lz = f.z;
      if (b) {
        const away = Math.hypot(eye.x - f.x, eye.z - f.z) || 1;
        const out = Math.max(b.w, b.d) / 2 + 3;
        lx += ((eye.x - f.x) / away) * Math.min(out, away);
        lz += ((eye.z - f.z) / away) * Math.min(out, away);
      }
      const aflame = b ? floorBand(f, floors) : null;
      flames.glow(lx, gy + (aflame ? Math.min(60, ((aflame.lo + aflame.hi) / 2) * 3.4 + 1) : 3), lz, Math.min(1.4, heat * (b ? 0.55 + Math.min(0.7, floors * 0.03) : 0.3 + f.radius * 0.04)));
      // (smoke comes off a fire in irregular puffs, thick when it burns hard; a big blaze is not given more puffs than the sky can hold)
      if (emit && f.heat > (f.phase === 'embers' ? 0.1 : 0.3) && (f.phase !== 'embers' || Math.random() < 0.35) && Math.random() < 0.6 && this.puffs.length < PUFFS * 0.85) {
        const a = Math.random() * Math.PI * 2;
        const size = (b ? 1.6 + Math.min(3, floors * 0.18) : 1.2 + f.radius * 0.1) * (0.7 + 0.6 * Math.random());
        // (smoke leaves a building by the windows of the floors that burn, highest first, and rises past everything above)
        const out = b && aflame ? this.smokeEdge(b, f, aflame.hi, aflame.lo, Math.random()) : null;
        this.addPuff(makePuff({
          x: out ? out.x : f.x + Math.cos(a) * f.radius * 0.5 * Math.random(), y: out ? gy + out.y : gy + 1.5 + Math.random() * 1.5, z: out ? out.z : f.z + Math.sin(a) * f.radius * 0.5 * Math.random(),
          vx: (Math.random() - 0.5) * 1.2, vy: 1.8 + Math.random() * 2.2, vz: (Math.random() - 0.5) * 1.2,
          life: 11 + Math.random() * 9, size, grow: size * (4 + 4 * Math.random()), color: SOOT[this.puffs.length % 3],
          peak: (f.phase === 'embers' ? 0.35 : 0.9) * Math.min(1, 0.4 + f.heat), lift: 1.6 + Math.random() * 0.8,
        }));
      }
    }
    // wrecked cars and burning furniture: a few flames, an ember now and then, and a thread of black smoke each, for as long as they burn
    for (const o of this.torches) {
      const dist = Math.hypot(eye.x - o.x, eye.y - o.y, eye.z - o.z);
      this.noise.push({ distance: dist, size: o.size * o.heat * 0.8 });
      if (dist > 700) continue;
      const n = Math.max(2, Math.round(2 + o.size * 1.6));
      for (let k = 0; k < n; k++) {
        const a = hash(o.x * 3.1 + o.z, k) * Math.PI * 2;
        const r = Math.sqrt(hash(o.z * 1.7 + o.x, k + 5)) * o.size * 0.55;
        flames.add(o.x + Math.cos(a) * r, o.y, o.z + Math.sin(a) * r, o.size * (0.5 + 0.5 * hash(o.x, k + 9)), o.size * (0.8 + 0.9 * hash(o.z, k + 3)) * (0.5 + 0.5 * o.heat), o.heat, hash(o.x + k * 7.1, o.z * 1.3));
      }
      flames.glow(o.x, o.y + 1, o.z, o.heat * 0.2 * Math.min(2, o.size));
      if (dist < 300 && Math.random() < 6 * step * o.heat) flames.spark(o.x, o.y + 0.5, o.z, o.size * 0.5, 1 + Math.floor(Math.random() * 2), 2.5);
      if (Math.random() < 3.5 * step * o.heat && this.puffs.length < PUFFS * 0.9)
        this.addPuff(makePuff({
          x: o.x + (Math.random() - 0.5) * 1.4, y: o.y + 1, z: o.z + (Math.random() - 0.5) * 1.4,
          vx: (Math.random() - 0.5) * 0.6, vy: 1.4 + Math.random() * 1.6, vz: (Math.random() - 0.5) * 0.6,
          life: 8 + Math.random() * 7, size: 0.7, grow: 5 + 4 * Math.random(), color: SOOT[this.puffs.length % 3], peak: 0.8 * o.heat, lift: 1.8,
        }));
    }
    this.torches.length = 0;
    flames.sync(step, camera as THREE.PerspectiveCamera, typeof innerHeight === 'number' ? innerHeight : 800);

    // floods: a sheet of water at the level it has reached
    const liveFloods = new Set<number>();
    for (const f of hazards.floods) {
      liveFloods.add(f.id);
      let mesh = this.floods.get(f.id);
      if (!mesh) {
        mesh = new THREE.Mesh(new THREE.CircleGeometry(f.radius, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#3f86b8', transparent: true, opacity: 0.6, roughness: 0.15, metalness: 0.1, depthWrite: false }));
        mesh.renderOrder = 4;
        mesh.frustumCulled = false;
        this.group.add(mesh);
        this.floods.set(f.id, mesh);
      }
      mesh.visible = f.depth > 0.02;
      mesh.position.set(f.x, f.base + f.depth + Math.sin(t * 1.3) * 0.04, f.z);
    }
    for (const [id, mesh] of this.floods)
      if (!liveFloods.has(id)) {
        this.group.remove(mesh);
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
        this.floods.delete(id);
      }

    // smoke puffs and stars
    let n = 0;
    this.clock += step;
    wind(this.clock, this.breeze);
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      if (!stepPuff(p, step, this.clock, this.breeze)) {
        this.puffs.splice(i, 1);
        continue;
      }
      drawPuff(this.puffMesh, n++, p, this.light);
    }
    finishSmoke(this.puffMesh, n);
    n = 0;
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const p = this.sparks[i];
      p.age += step;
      if (p.age >= p.life) {
        this.sparks.splice(i, 1);
        continue;
      }
      p.vy -= 6 * step;
      p.x += p.vx * step;
      p.y += p.vy * step;
      p.z += p.vz * step;
      const u = p.age / p.life;
      this.m.compose(this.p.set(p.x, p.y, p.z), this.q.setFromAxisAngle(UP, p.age * p.spin), this.s.setScalar(Math.max(0.01, p.size * (1 - smooth((u - 0.7) / 0.3)))));
      this.starMesh.setMatrixAt(n++, this.m);
    }
    this.starMesh.count = n;
    this.starMesh.instanceMatrix.needsUpdate = true;

    // swings and tracers
    this.slashMesh.visible = this.tracerMesh.visible = false;
    for (let i = this.timed.length - 1; i >= 0; i--) {
      const e = this.timed[i];
      e.t += step;
      const life = e.kind === 'slash' ? 0.28 : 0.14;
      if (e.t >= life) {
        this.timed.splice(i, 1);
        continue;
      }
      const u = e.t / life;
      if (e.kind === 'slash') {
        this.slashMesh.visible = true;
        this.slashMesh.position.set(e.a.x + Math.cos(e.heading) * 1.3, e.a.y, e.a.z + Math.sin(e.heading) * 1.3);
        this.slashMesh.rotation.set(-Math.PI / 2 + 0.3, 0, 0);
        this.slashMesh.rotation.order = 'YXZ';
        this.slashMesh.rotation.y = -e.heading + Math.PI / 2 + (u - 0.5) * 1.2;
        this.slashMesh.scale.setScalar(1.4 + u * 0.6);
        (this.slashMesh.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - u);
      } else {
        this.tracerMesh.visible = true;
        this.tracerMesh.position.copy(e.a);
        this.tracerMesh.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), e.b.clone().sub(e.a).normalize());
        this.tracerMesh.scale.set(e.a.distanceTo(e.b), 1 - u, 1 - u);
      }
    }

    // the weather
    const cam = camera.position;
    const rain = weather.rain;
    this.rain.visible = rain > 0.02;
    this.rainU.uAmount.value = rain;
    this.rainU.uTime.value = t;
    this.rainU.uCam.value.copy(cam);
    this.snow.visible = weather.snow > 0.02;
    this.snowU.uAmount.value = weather.snow;
    this.snowU.uTime.value = t;
    this.snowU.uCam.value.copy(cam);
    void ground;
  }

  /**
   * The flames of a burning building. The fire is where it started: on the floor and the stretch of wall that was hit, and from there it
   * spreads, climbing quickly and working down slowly, floor by floor, and along each floor from the place it began (see `floorBand` and
   * `floorHeat`). Flames pour from the windows of the floors that are alight and only those; once the fire has reached the top, the roof
   * burns too. Every flame has a fixed place (from the fire's id), so they stand where they are and only move as flames do; the number
   * drawn falls with the distance. Embers and smoke come off the burning floors, and the smoke rises past the floors above.
   */
  private buildingBlaze(f: Fire, b: { x: number; z: number; w: number; d: number; angle: number; floors: number; targetFloors: number }, gy: number, heat: number, lod: number, dist: number): void {
    const floors = Math.max(b.floors, b.targetFloors, 1);
    const fh = 3.4;
    const id = f.id;
    const c = Math.cos(b.angle);
    const sn = Math.sin(b.angle);
    // where on the wall it started, as a distance round the building
    const dx = f.ox - b.x;
    const dz = f.oz - b.z;
    const s0 = perimeterOf(b.w, b.d, dx * c + dz * sn, -dx * sn + dz * c);
    const band = floorBand(f, floors);
    const first = Math.floor(band.lo);
    const last = Math.min(floors - 1, Math.ceil(band.hi) - 1);
    const alight = last - first + 1;
    const budget = Math.round(Math.min(40, 8 + floors * 0.6) * lod);
    // a tall fire has more floors alight than flames to give them: every few floors get flames, the rest are taken as read
    const stride = Math.max(1, Math.ceil(alight / Math.max(2, budget / 2)));
    const perFloor = Math.max(1, Math.min(6, Math.round(budget / Math.max(1, alight / stride))));
    const edge = this.edge;
    for (let k = first; k <= last; k += stride) {
      const h = floorHeat(f, k) * heat;
      if (h < 0.04) continue;
      // along the floor it has spread this far from where it started (about a metre and a half a second)
      const lag = k >= f.floor ? (k - f.floor) / f.rise : (f.floor - k) / (f.rise / 3);
      const reach = Math.min(girth(b.w, b.d) / 2, 3 + 1.6 * Math.max(0, f.age - lag));
      for (let j = 0; j < perFloor; j++) {
        perimeterAt(b.w, b.d, s0 + (((j + hash(id, k * 17 + j)) / perFloor) * 2 - 1) * reach, edge);
        const lx = edge.x + edge.nx * 0.4;
        const lz = edge.z + edge.nz * 0.4;
        const big = 1 + Math.min(1.2, floors / 24);
        const w = (1.8 + hash(id, k * 31 + j + 3) * 1.6) * big * (0.6 + 0.5 * h);
        const fl = (2.4 + hash(id, k * 31 + j + 7) * 2.8) * big * (0.4 + 0.7 * h);
        this.flames.add(b.x + lx * c - lz * sn, gy + k * fh + 0.6 + hash(id, k * 31 + j + 11) * 1.4, b.z + lx * sn + lz * c, w, fl, h * (0.75 + 0.25 * hash(id, k * 31 + j + 13)), hash(id, k * 31 + j + 17));
      }
    }
    // the roof, once the fire has come up through the top floor
    const roofHeat = band.hi >= floors - 0.05 ? floorHeat(f, floors - 1) * heat : 0;
    if (roofHeat > 0.05) {
      const n = Math.max(2, Math.round(Math.min(10, 2 + Math.sqrt(b.w * b.d) / 4) * lod));
      for (let k = 0; k < n; k++)
        this.flames.add(
          b.x + (hash(id, k + 40) - 0.5) * b.w * 0.8 * c - (hash(id, k + 80) - 0.5) * b.d * 0.8 * sn, gy + floors * fh,
          b.z + (hash(id, k + 40) - 0.5) * b.w * 0.8 * sn + (hash(id, k + 80) - 0.5) * b.d * 0.8 * c,
          (3 + hash(id, k + 240) * 2) * (0.6 + 0.5 * roofHeat), (4 + hash(id, k + 280) * 5) * (0.4 + 0.7 * roofHeat), roofHeat * (0.75 + 0.25 * hash(id, k + 320)), hash(id, k + 360),
        );
    }
    // embers thrown up from the burning floors
    const hot = Math.max(0, Math.min(alight, 14));
    const rate = heat * (3 + hot * 1.6) * (dist < 400 ? 1 : 0.4);
    this.sparkBudget(rate, (m) => {
      const k = first + Math.floor(Math.random() * alight);
      perimeterAt(b.w, b.d, s0 + (Math.random() * 2 - 1) * 5, edge);
      this.flames.spark(b.x + edge.x * c - edge.z * sn, gy + (k + 0.7) * fh, b.z + edge.x * sn + edge.z * c, 0.8, m, 3 + heat * 3);
    });
  }

  /** A window of a burning floor to send smoke out of: a point on the wall near where the fire started, on a floor between `lo` and `hi`, favouring the top. */
  private smokeEdge(b: { x: number; z: number; w: number; d: number; angle: number }, f: Fire, hi: number, lo: number, pick: number): { x: number; y: number; z: number } {
    const c = Math.cos(b.angle);
    const sn = Math.sin(b.angle);
    const dx = f.ox - b.x;
    const dz = f.oz - b.z;
    const s0 = perimeterOf(b.w, b.d, dx * c + dz * sn, -dx * sn + dz * c);
    const reach = Math.min(girth(b.w, b.d) / 2, 3 + 1.6 * f.age);
    perimeterAt(b.w, b.d, s0 + (Math.random() * 2 - 1) * reach, this.edge);
    const lx = this.edge.x + this.edge.nx * 0.5;
    const lz = this.edge.z + this.edge.nz * 0.5;
    return { x: b.x + lx * c - lz * sn, y: (lo + (hi - lo) * Math.sqrt(pick)) * 3.4 + 1, z: b.z + lx * sn + lz * c };
  }

  /** The flames of a fire on open ground (rubble, a scorched crater): a patch of tongues of all heights, with embers. */
  private groundBlaze(id: number, x: number, z: number, radius: number, heat: number, lod: number, dist: number): void {
    const T = this.terrain;
    const n = Math.round(Math.min(30, 3 + radius * 1.8) * lod);
    for (let k = 0; k < n; k++) {
      const a = hash(id, k) * Math.PI * 2;
      const r = Math.sqrt(hash(id, k + 50)) * radius * 0.85;
      const fx = x + Math.cos(a) * r;
      const fz = z + Math.sin(a) * r;
      const w = (1 + hash(id, k + 30) * 1.4 + radius * 0.08) * (0.6 + 0.5 * heat);
      const h = (0.9 + hash(id, k + 20) * (1.3 + radius * 0.22)) * (0.4 + 0.7 * heat);
      this.flames.add(fx, heightAt(T, fx, fz), fz, w, h, heat * (0.7 + 0.3 * hash(id, k + 11)), hash(id, k + 77));
    }
    const rate = heat * (3 + radius * 0.8) * (dist < 400 ? 1 : 0.4);
    this.sparkBudget(rate, (m) => {
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * radius * 0.7;
      this.flames.spark(x + Math.cos(a) * r, heightAt(T, x, z) + 0.8, z + Math.sin(a) * r, 0.8, m, 2 + heat * 2.5);
    });
  }

  /** Calls `spawn(n)` with how many embers to throw this frame at `perSecond` (a whole number most frames, often none at a low rate). */
  private sparkBudget(perSecond: number, spawn: (n: number) => void): void {
    const want = perSecond * this.frame;
    const n = Math.floor(want) + (Math.random() < want - Math.floor(want) ? 1 : 0);
    if (n > 0) spawn(Math.min(n, 12));
  }

  dispose(): void {
    this.flames.dispose();
    const mats = new Set<THREE.Material>();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      if (m.material) for (const mat of Array.isArray(m.material) ? m.material : [m.material]) mats.add(mat);
    });
    for (const m of mats) m.dispose();
  }
}

/** A stable pseudo-random offset in [-0.5, 0.5] for lightning's jagged path. */
function px0(id: number, axis: number, i: number): number {
  return hash(id * 7 + axis, i) - 0.5;
}
