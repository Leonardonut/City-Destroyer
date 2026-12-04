import * as THREE from 'three';
import type { Ground } from '../sim/ground';
import { MAX_PITS, SMALL_PIT, SMALL_PIT_LIFE, type Pit } from '../sim/hazards';
import { LOOKS } from './surfaceDebris';

/** Lumps of broken ground thrown up round each hole, at most. */
const LUMPS = 10;
/** Seconds (game) before a small mark has gone that it starts to fade. */
const FADE_FOR = 150;

const lcg = (seed: number): (() => number) => {
  let s = seed >>> 0 || 1;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
};

const canvas = (size: number): [HTMLCanvasElement, CanvasRenderingContext2D] | null => {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return [c, c.getContext('2d')!];
};

const texture = (c: HTMLCanvasElement | null): THREE.Texture => {
  if (!c) return new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
};

/** A soft dark patch with a ragged edge: the scorching round a blast. */
function scorchTexture(): THREE.Texture {
  const made = canvas(128);
  if (made) {
    const [c, ctx] = made;
    const rnd = lcg(11);
    const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, 'rgba(8,6,5,0.92)');
    g.addColorStop(0.45, 'rgba(14,11,9,0.7)');
    g.addColorStop(1, 'rgba(20,16,12,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    // streaks of soot thrown out, and a ragged edge
    for (let i = 0; i < 26; i++) {
      const a = rnd() * Math.PI * 2;
      const len = 26 + rnd() * 36;
      ctx.strokeStyle = `rgba(10,8,6,${0.18 + rnd() * 0.3})`;
      ctx.lineWidth = 1 + rnd() * 3;
      ctx.beginPath();
      ctx.moveTo(64 + Math.cos(a) * 14, 64 + Math.sin(a) * 14);
      ctx.lineTo(64 + Math.cos(a) * len, 64 + Math.sin(a) * len);
      ctx.stroke();
    }
    return texture(c);
  }
  return texture(null);
}

/** Cracks running out from the middle, branching as they go. */
function crackTexture(): THREE.Texture {
  const made = canvas(256);
  if (made) {
    const [c, ctx] = made;
    const rnd = lcg(29);
    ctx.lineCap = 'round';
    const crack = (x: number, y: number, a: number, len: number, w: number, depth: number): void => {
      if (len < 6 || depth > 3) return;
      ctx.strokeStyle = `rgba(14,13,12,${0.55 + 0.35 * rnd()})`;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(x, y);
      let px = x;
      let py = y;
      const steps = 5;
      for (let i = 0; i < steps; i++) {
        a += (rnd() - 0.5) * 0.7;
        px += Math.cos(a) * (len / steps);
        py += Math.sin(a) * (len / steps);
        ctx.lineTo(px, py);
        if (rnd() < 0.35) crack(px, py, a + (rnd() < 0.5 ? 0.7 : -0.7), len * 0.45, w * 0.6, depth + 1);
      }
      ctx.stroke();
    };
    for (let i = 0; i < 13; i++) crack(128, 128, (i / 13) * Math.PI * 2 + rnd() * 0.4, 70 + rnd() * 52, 2.4 - rnd() * 0.8, 0);
    return texture(c);
  }
  return texture(null);
}

/** Three holes side by side (asphalt, concrete, earth): a dark middle with a broken lighter edge and ragged lip. */
function pitTexture(): THREE.Texture {
  const made = canvas(384);
  if (made) {
    const [c, ctx] = made;
    const looks: [string, string, string][] = [
      ['#161618', '#2c2c30', '#4a4a4f'],
      ['#2a2927', '#4d4b47', '#8c8a84'],
      ['#2a1f15', '#4d3a28', '#7a5f42'],
    ];
    looks.forEach(([inner, mid, rim], v) => {
      const ox = v * 128 + 64;
      const rnd = lcg(101 + v * 17);
      const ring = (r: number, col: string, jitter: number) => {
        ctx.fillStyle = col;
        ctx.beginPath();
        const n = 26;
        for (let i = 0; i <= n; i++) {
          const a = (i / n) * Math.PI * 2;
          const rr = r * (1 - jitter + rnd() * jitter * 2);
          if (i === 0) ctx.moveTo(ox + Math.cos(a) * rr, 64 + Math.sin(a) * rr);
          else ctx.lineTo(ox + Math.cos(a) * rr, 64 + Math.sin(a) * rr);
        }
        ctx.closePath();
        ctx.fill();
      };
      ring(58, rim, 0.12);
      ring(48, mid, 0.14);
      ring(36, inner, 0.16);
      // chunks of broken edge across the lip
      for (let i = 0; i < 20; i++) {
        const a = rnd() * Math.PI * 2;
        const r = 44 + rnd() * 14;
        ctx.fillStyle = rnd() < 0.5 ? rim : mid;
        ctx.fillRect(ox + Math.cos(a) * r - 3, 64 + Math.sin(a) * r - 3, 3 + rnd() * 7, 3 + rnd() * 6);
      }
    });
    return texture(c);
  }
  return texture(null);
}

const VERT = /* glsl */ `
attribute vec3 aInfo;
varying vec2 vUv;
varying vec3 vInfo;
void main() {
  vUv = uv;
  vInfo = aInfo;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`;
const FRAG = /* glsl */ `
uniform sampler2D map;
uniform float uTiles;
uniform float uLight;
varying vec2 vUv;
varying vec3 vInfo;
void main() {
  vec2 uv = vec2((vInfo.y + vUv.x) / uTiles, vUv.y);
  vec4 t = texture2D(map, uv);
  float a = t.a * vInfo.x;
  if (a < 0.02) discard;
  gl_FragColor = vec4(t.rgb * uLight, a);
}
`;

interface Layer {
  mesh: THREE.InstancedMesh;
  info: THREE.InstancedBufferAttribute;
}

/**
 * The holes explosions leave in the road and the ground (see `Pit`): the scorching round the blast, cracks spreading out from it, the
 * hole itself (dark, with a broken lip), and loose lumps of broken ground round and in it. They are drawn on the ground, over the
 * lane markings; the ground itself is dug in bare earth (see `Hazards.addPit`). Small marks fade in the end.
 */
export class CraterView {
  readonly group = new THREE.Group();
  private readonly scorch: Layer;
  private readonly cracks: Layer;
  private readonly pit: Layer;
  private readonly lumps: THREE.InstancedMesh;
  private readonly light = { value: 1 };
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private readonly flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  private readonly yaw = new THREE.Quaternion();
  private readonly Y = new THREE.Vector3(0, 1, 0);
  private key = '';
  /** How many holes are drawn now. */
  count = 0;

  constructor() {
    const make = (map: THREE.Texture, tiles: number, order: number, offset: number): Layer => {
      const geo = new THREE.PlaneGeometry(1, 1);
      const info = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PITS * 3), 3).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aInfo', info);
      const mat = new THREE.ShaderMaterial({
        vertexShader: VERT, fragmentShader: FRAG, uniforms: { map: { value: map }, uTiles: { value: tiles }, uLight: this.light },
        transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -offset, polygonOffsetUnits: -offset, side: THREE.DoubleSide,
      });
      const mesh = new THREE.InstancedMesh(geo, mat, MAX_PITS);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      this.group.add(mesh);
      return { mesh, info };
    };
    this.scorch = make(scorchTexture(), 1, 2, 1);
    this.cracks = make(crackTexture(), 1, 3, 2);
    this.pit = make(pitTexture(), 3, 4, 3);
    this.lumps = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ roughness: 0.95, flatShading: true }), MAX_PITS * LUMPS);
    this.lumps.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PITS * LUMPS * 3), 3);
    this.lumps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.lumps.count = 0;
    this.lumps.frustumCulled = false;
    this.group.add(this.lumps);
  }

  /** Darkens the marks at night (0..1, 1 = full daylight). */
  setLight(l: number): void {
    this.light.value = 0.3 + 0.7 * l;
  }

  /** Draws the pits (call each frame; it only redraws when they change). */
  sync(pits: readonly Pit[], ground: Ground): void {
    const key = pits.map((p) => `${p.id}:${p.radius.toFixed(2)}:${Math.min(1, Math.max(0, (SMALL_PIT_LIFE - p.age) / FADE_FOR)).toFixed(1)}`).join('|');
    if (key === this.key) return;
    this.key = key;
    this.count = pits.length;
    const layers = [this.scorch, this.cracks, this.pit];
    let lump = 0;
    pits.forEach((pit, i) => {
      const y = ground.y(pit.x, pit.z) + 0.1;
      const small = pit.radius < SMALL_PIT;
      const fade = small ? Math.min(1, Math.max(0, (SMALL_PIT_LIFE - pit.age) / FADE_FOR)) : 1;
      const rot = pit.seed * Math.PI * 2;
      this.q.copy(this.yaw.setFromAxisAngle(this.Y, rot)).multiply(this.flat);
      const dirt = !pit.paved;
      const variant = pit.surface === 'concrete' ? 1 : pit.paved ? 0 : 2;
      // scorch round it (burnt turf takes its mark from the terrain itself, so the soft patch here is lighter on bare ground), cracks in paving and earth, then the hole
      const sizes = [pit.radius * 3.4, pit.radius * 4.2, pit.radius * 2.15];
      const alphas = [dirt ? 0.8 : 1, dirt ? 0.45 : 0.9, 1];
      layers.forEach((layer, k) => {
        this.m.compose(this.p.set(pit.x, y + k * 0.01, pit.z), this.q, this.s.set(sizes[k], sizes[k], 1));
        layer.mesh.setMatrixAt(i, this.m);
        layer.info.setXYZ(i, fade * alphas[k], k === 2 ? variant : 0, 0);
      });
      // loose lumps in and round the hole, of what the ground is made of
      const look = LOOKS[pit.surface === 'water' ? 'dirt' : pit.surface];
      const n = Math.min(LUMPS, 5 + Math.round(pit.radius * 2));
      for (let k = 0; k < n && fade > 0.05; k++) {
        const r = lcg(Math.floor(pit.seed * 1e6) + k * 977);
        const a = r() * Math.PI * 2;
        const d = pit.radius * (k % 3 === 0 ? 0.5 + 0.4 * r() : 0.95 + 0.4 * r());
        const size = (0.1 + 0.28 * r()) * (0.6 + 0.4 * Math.min(2, pit.radius));
        const px = pit.x + Math.cos(a) * d;
        const pz = pit.z + Math.sin(a) * d;
        this.m.compose(this.p.set(px, ground.y(px, pz) + size * 0.3 + (k % 3 === 0 ? -pit.depth * 0.4 : 0.02), pz), this.q.random(), this.s.set(size * 1.3, size * 0.8, size));
        this.lumps.setMatrixAt(lump, this.m);
        this.lumps.setColorAt(lump, this.c.copy((k % 2 ? look.chunk : look.chip)[k % (k % 2 ? look.chunk.length : look.chip.length)]).multiplyScalar(0.8));
        lump++;
      }
    });
    for (const layer of layers) {
      layer.mesh.count = pits.length;
      layer.mesh.instanceMatrix.needsUpdate = true;
      layer.info.needsUpdate = true;
    }
    this.lumps.count = lump;
    this.lumps.instanceMatrix.needsUpdate = true;
    if (this.lumps.instanceColor) this.lumps.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    for (const m of [this.scorch.mesh, this.cracks.mesh, this.pit.mesh, this.lumps]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
      m.dispose();
    }
  }
}
