import * as THREE from 'three';
import type { Ground } from '../sim/ground';
import type { RagdollWorld, Splash } from '../sim/physics';

/** Most blood decals at once (the oldest go first), and most flying drops. */
export const MAX_DECALS = 320;
const MAX_DROPS = 700;
/** How long a splatter lasts (s) before it has faded away, and how long a pool takes to reach full size. */
const LIFE: [number, number] = [70, 110];
const POOL_LIFE = 150;
const POOL_GROW = 28;
const GRAVITY = 14;
const TILES = 8;

interface Decal {
  x: number;
  y: number;
  z: number;
  /** Which way the surface it is on faces. */
  nx: number;
  ny: number;
  nz: number;
  /** Full size (m across), turn about its own normal, which splatter shape (0..TILES-1), seconds old and how long it lasts. */
  size: number;
  rot: number;
  tile: number;
  age: number;
  life: number;
  /** A pool: it spreads from nothing over `POOL_GROW` seconds. */
  pool: boolean;
}

interface Drop {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
  life: number;
}

/** A tiny repeatable random number generator (the shapes of the splatters are always the same set, drawn once). */
const lcg = (seed: number): (() => number) => {
  let s = seed >>> 0 || 1;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
};

/** A sheet of splatter shapes (white with transparency; the shader colours them): a ragged blob, drops thrown off it, and a few streaks. */
function makeAtlas(): THREE.Texture {
  if (typeof document === 'undefined') return new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const tile = 128;
  const canvas = document.createElement('canvas');
  canvas.width = tile * 4;
  canvas.height = tile * 2;
  const ctx = canvas.getContext('2d')!;
  for (let t = 0; t < TILES; t++) {
    const rnd = lcg(7919 * (t + 3));
    const ox = (t % 4) * tile + tile / 2;
    const oy = Math.floor(t / 4) * tile + tile / 2;
    ctx.fillStyle = '#fff';
    // the main blob: a ring of jittered radii
    const spikes = 14 + Math.floor(rnd() * 10);
    const base = 12 + rnd() * 16;
    ctx.beginPath();
    for (let i = 0; i <= spikes; i++) {
      const a = (i / spikes) * Math.PI * 2;
      const r = base * (0.55 + rnd() * 0.9) * (i % 3 === 0 ? 1.5 : 1);
      const x = ox + Math.cos(a) * r;
      const y = oy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
    // drops thrown off it, farther the smaller
    for (let i = 0; i < 9 + Math.floor(rnd() * 8); i++) {
      const a = rnd() * Math.PI * 2;
      const d = base + 6 + rnd() * 34;
      const r = 1.2 + rnd() * (5.5 - d * 0.04);
      ctx.beginPath();
      ctx.ellipse(ox + Math.cos(a) * d, oy + Math.sin(a) * d, r * (1 + rnd()), r, a, 0, Math.PI * 2);
      ctx.fill();
    }
    // streaks, as when something is dragged or sprayed along a wall
    for (let i = 0; i < 1 + Math.floor(rnd() * 3); i++) {
      const a = rnd() * Math.PI * 2;
      const len = 18 + rnd() * 34;
      ctx.beginPath();
      ctx.ellipse(ox + Math.cos(a) * len * 0.5, oy + Math.sin(a) * len * 0.5, len * 0.5, 1.5 + rnd() * 2.5, a, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const VERT = /* glsl */ `
attribute vec3 aDecal;
varying vec2 vUv;
varying vec3 vInfo;
void main() {
  vUv = uv;
  vInfo = aDecal;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`;
const FRAG = /* glsl */ `
uniform sampler2D map;
uniform float uLight;
varying vec2 vUv;
varying vec3 vInfo;
void main() {
  float tile = vInfo.y;
  vec2 uv = (vec2(mod(tile, 4.0), floor(tile / 4.0)) + vUv) / vec2(4.0, 2.0);
  float a = texture2D(map, uv).a * vInfo.x;
  if (a < 0.02) discard;
  // fresh blood is bright and wet, then it dries to a dark brown
  vec3 col = mix(vec3(0.5, 0.03, 0.04), vec3(0.2, 0.025, 0.02), vInfo.z);
  gl_FragColor = vec4(col * uLight, a * 0.92);
}
`;

/**
 * Blood. A hurt body that hits something leaves a spray of drops (they fly, fall and leave small marks), a splatter on whatever it hit
 * (the ground, a wall, a vehicle that is standing still) in a random shape, size and turn, and one that does not get up leaves a pool
 * that slowly spreads. Splatters fade away after a minute or two and there is a hard limit on how many there are at once, so they
 * never pile up. Draws are two instanced meshes: the decals (flat quads with a shader) and the drops.
 */
export class BloodView {
  readonly group = new THREE.Group();
  private readonly decals: Decal[] = [];
  private readonly drops: Drop[] = [];
  private readonly pools = new Map<number, Decal>();
  private readonly mesh: THREE.InstancedMesh;
  private readonly spray: THREE.InstancedMesh;
  private readonly light = { value: 1 };
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly qr = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly z = new THREE.Vector3(0, 0, 1);
  private readonly n = new THREE.Vector3();
  private rng = lcg(12345);
  /** Off: nothing bleeds (the setting); turning it off clears what is there. */
  private on = true;

  constructor() {
    const geo = new THREE.PlaneGeometry(1, 1);
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { map: { value: makeAtlas() }, uLight: this.light },
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_DECALS);
    geo.setAttribute('aDecal', new THREE.InstancedBufferAttribute(new Float32Array(MAX_DECALS * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.spray = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshBasicMaterial({ color: '#7a0a0e' }), MAX_DROPS);
    this.spray.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.spray.count = 0;
    this.spray.frustumCulled = false;
    this.group.add(this.mesh, this.spray);
  }

  get enabled(): boolean {
    return this.on;
  }

  set enabled(v: boolean) {
    if (v === this.on) return;
    this.on = v;
    if (!v) this.clear();
  }

  /** Darkens the blood at night (0..1, 1 = full daylight). */
  setLight(l: number): void {
    this.light.value = 0.25 + 0.75 * l;
  }

  /** How many splatters (including pools) and drops there are now. */
  get counts(): { decals: number; drops: number; pools: number } {
    return { decals: this.decals.length, drops: this.drops.length, pools: this.pools.size };
  }

  private add(d: Decal): void {
    if (this.decals.length >= MAX_DECALS) {
      // the oldest splatter goes (not a pool someone is still lying in, unless there is nothing else)
      let i = this.decals.findIndex((o) => !o.pool);
      if (i < 0) i = 0;
      const gone = this.decals[i];
      this.decals.splice(i, 1);
      for (const [id, pool] of this.pools) if (pool === gone) this.pools.delete(id);
    }
    this.decals.push(d);
  }

  /**
   * Blood from a hit: a spray of drops thrown the way the body was going, and (for a hit on something) a splatter on that surface and
   * a few marks round it. `s.amount` (0..1) sets how much: a light hit is a small splash, a direct blast a big spray.
   */
  splash(s: Splash, ground: Ground): void {
    if (!this.on) return;
    const r = this.rng;
    const amount = Math.max(0.05, Math.min(1, s.amount));
    const count = Math.min(MAX_DROPS - this.drops.length, Math.round(5 + 40 * amount));
    for (let i = 0; i < count; i++) {
      // a cone about the way the blood is thrown (the surface normal for a hit; the shove for a body torn by a blast), widening with the hit
      const spread = 0.5 + 0.8 * amount;
      const a = r() * Math.PI * 2;
      const e = r() * spread;
      const speed = 2 + r() * (3 + 7 * amount);
      let dx = s.nx;
      let dy = s.ny;
      let dz = s.nz;
      if (s.surface === 'air') dy += 0.3;
      const l = Math.hypot(dx, dy, dz) || 1;
      dx /= l;
      dy /= l;
      dz /= l;
      // two vectors across the direction, to put the spread in
      const ux = Math.abs(dy) < 0.9 ? -dz : 1;
      const uy = 0;
      const uz = Math.abs(dy) < 0.9 ? dx : 0;
      const ul = Math.hypot(ux, uy, uz) || 1;
      const vx = dy * (uz / ul) - dz * (uy / ul);
      const vy = dz * (ux / ul) - dx * (uz / ul);
      const vz = dx * (uy / ul) - dy * (ux / ul);
      const ca = Math.cos(a) * Math.sin(e);
      const sa = Math.sin(a) * Math.sin(e);
      const cd = Math.cos(e);
      this.drops.push({
        x: s.x, y: s.y, z: s.z,
        vx: (dx * cd + (ux / ul) * ca + vx * sa) * speed, vy: (dy * cd + (uy / ul) * ca + vy * sa) * speed + 1, vz: (dz * cd + (uz / ul) * ca + vz * sa) * speed,
        size: 0.025 + r() * 0.05 * (0.5 + amount), life: 2.5,
      });
    }
    // the splatter on whatever it hit (not on the air), and a smaller mark beside it for a big hit
    if (s.surface !== 'air') {
      const n = s.surface === 'ground' ? { x: 0, y: 1, z: 0 } : { x: s.nx, y: s.ny, z: s.nz };
      this.mark(s.x, s.surface === 'ground' ? ground.y(s.x, s.z) : s.y, s.z, n, 0.35 + 1.3 * amount * (0.6 + 0.8 * r()), false, 1);
      if (amount > 0.5)
        for (let k = 0; k < 2; k++) this.mark(s.x + (r() - 0.5) * 1.6 * amount, s.surface === 'ground' ? ground.y(s.x, s.z) : s.y + (r() - 0.5), s.z + (r() - 0.5) * 1.6 * amount, n, 0.2 + 0.4 * r(), false, 1);
    } else if (amount > 0.3) {
      // a blast that tears at someone: it spatters the ground round them
      for (let k = 0; k < 1 + Math.round(amount * 3); k++) {
        const x = s.x + (r() - 0.5) * 3 * amount;
        const z = s.z + (r() - 0.5) * 3 * amount;
        this.mark(x, ground.y(x, z), z, { x: 0, y: 1, z: 0 }, 0.25 + 0.7 * amount * r(), false, 1);
      }
    }
  }

  private mark(x: number, y: number, z: number, n: { x: number; y: number; z: number }, size: number, pool: boolean, offset: number): void {
    const l = Math.hypot(n.x, n.y, n.z) || 1;
    const nx = n.x / l;
    const ny = n.y / l;
    const nz = n.z / l;
    const r = this.rng;
    this.add({ x: x + nx * 0.03 * offset, y: y + ny * 0.03 * offset + (ny > 0.5 ? 0.02 : 0), z: z + nz * 0.03 * offset, nx, ny, nz, size, rot: r() * Math.PI * 2, tile: Math.floor(r() * TILES), age: 0, life: pool ? POOL_LIFE : LIFE[0] + r() * (LIFE[1] - LIFE[0]), pool });
  }

  /** Advances `dt` seconds: the drops fly and fall (leaving a mark where some land), pools spread under bodies that lie still, and old splatters fade. */
  sync(dt: number, ragdolls: RagdollWorld | null, ground: Ground): void {
    if (dt > 0) {
      for (let i = this.drops.length - 1; i >= 0; i--) {
        const d = this.drops[i];
        d.life -= dt;
        d.vy -= GRAVITY * dt;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        d.z += d.vz * dt;
        const g = ground.y(d.x, d.z);
        if (d.y <= g + 0.02 || d.life <= 0) {
          if (d.y <= g + 0.05 && this.rng() < 0.08) this.mark(d.x, g, d.z, { x: 0, y: 1, z: 0 }, 0.08 + d.size * 5, false, 1);
          this.drops.splice(i, 1);
        }
      }
      // a body that has stopped moving and is not going to get up bleeds into a pool under it
      if (ragdolls)
        for (const r of ragdolls.list) {
          if (r.kind !== 'dead' || r.wound < 0.15 || r.stillFor < 1.2 || this.pools.has(r.id)) continue;
          const p = ragdolls.positionOf(r);
          const pool = { x: p.x, y: ground.y(p.x, p.z) + 0.025, z: p.z, nx: 0, ny: 1, nz: 0, size: 0.9 + 2.1 * r.wound, rot: this.rng() * Math.PI * 2, tile: Math.floor(this.rng() * TILES), age: 0, life: POOL_LIFE, pool: true };
          this.add(pool);
          this.pools.set(r.id, pool);
        }
      for (const d of this.decals) d.age += dt;
      for (let i = this.decals.length - 1; i >= 0; i--) {
        if (this.decals[i].age >= this.decals[i].life) {
          const gone = this.decals[i];
          this.decals.splice(i, 1);
          for (const [id, pool] of this.pools) if (pool === gone) this.pools.delete(id);
        }
      }
    }
    // draw
    const info = this.mesh.geometry.getAttribute('aDecal') as THREE.InstancedBufferAttribute;
    let n = 0;
    for (const d of this.decals) {
      const grow = d.pool ? 1 - Math.exp(-d.age / (POOL_GROW / 3)) : 1;
      const fade = Math.min(1, (d.life - d.age) / (d.life * 0.35));
      const size = d.size * (d.pool ? 0.15 + 0.85 * grow : 1);
      this.n.set(d.nx, d.ny, d.nz);
      this.q.setFromUnitVectors(this.z, this.n);
      this.q.multiply(this.qr.setFromAxisAngle(this.z, d.rot));
      this.m.compose(this.p.set(d.x, d.y, d.z), this.q, this.s.set(size, size, 1));
      this.mesh.setMatrixAt(n, this.m);
      info.setXYZ(n, Math.max(0, fade), d.tile, Math.min(1, d.age / 40));
      n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    info.needsUpdate = true;
    let k = 0;
    for (const d of this.drops) {
      this.m.compose(this.p.set(d.x, d.y, d.z), this.q.identity(), this.s.setScalar(d.size));
      this.spray.setMatrixAt(k++, this.m);
    }
    this.spray.count = k;
    this.spray.instanceMatrix.needsUpdate = true;
  }

  clear(): void {
    this.decals.length = 0;
    this.drops.length = 0;
    this.pools.clear();
  }

  dispose(): void {
    for (const m of [this.mesh, this.spray]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
      m.dispose();
    }
  }
}
