import * as THREE from 'three';

/**
 * Smoke, dust and fire-smoke that look like smoke: every puff is a soft, ragged-edged blob (drawn in the fragment shader from noise, so
 * no two look alike and each one turns slowly as it goes) that starts small and dense, swells as it rises, drifts with the wind
 * (more the higher it is), meanders on its own bit of turbulence, thins out and lightens as it ages, and fades to nothing, never
 * shrinking or restarting. A puff is emitted once and lives its life; nothing here loops.
 */
export interface SmokePuff {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  /** Radius when it is made, and how much it swells by the end (metres). */
  size: number;
  grow: number;
  /** The colour it is made in, and a pale one it thins out to (nearly white-grey high up). */
  color: THREE.Color;
  /** Radians, and radians a second: the blob turns as it ages. */
  rot: number;
  spin: number;
  /** A fixed random number that gives this puff its own turbulence, shape and starting age of its colour. */
  seed: number;
  /** The most opaque it gets (0..1): dense near the source. */
  peak: number;
  /** Buoyancy: m/s^2 upward while it is hot (dies away). */
  lift: number;
  /** The height it started at (for the lightening with height). */
  y0: number;
  /** How quickly its own motion dies away into the wind's, per second (a ring of dust on the ground stops fast; smoke high up hardly does). */
  drag: number;
}

const PALE = new THREE.Color('#c9c5bf');
const SCRATCH = new THREE.Color();

/** The wind (m/s) at a moment: mostly one way, slowly veering and gusting. */
export function wind(seconds: number, out = { x: 0, z: 0 }): { x: number; z: number } {
  out.x = 1.7 + 0.9 * Math.sin(seconds * 0.031) + 0.4 * Math.sin(seconds * 0.11 + 1.3);
  out.z = 0.6 * Math.sin(seconds * 0.023 + 0.8) + 0.25 * Math.sin(seconds * 0.09);
  return out;
}

/** A puff with every field filled in; `p` overrides. (Random fields differ every time.) */
export function puff(p: Partial<SmokePuff> & Pick<SmokePuff, 'x' | 'y' | 'z' | 'life' | 'size' | 'color'>): SmokePuff {
  return {
    vx: 0, vy: 1.5, vz: 0, age: 0, grow: p.size * 2.5, rot: Math.random() * Math.PI * 2, spin: (Math.random() - 0.5) * 0.7, seed: Math.random(),
    peak: 0.7, lift: 1.1, y0: p.y, drag: 0.3, ...p,
  };
}

/**
 * Moves a puff on by `dt` seconds (`seconds` is the clock that drives the wind). Returns false when it has faded away.
 * Its velocity eases toward the wind at its height, buoyancy lifts it while it is young, and a slow swirl of its own pushes it about.
 */
export function stepPuff(p: SmokePuff, dt: number, seconds: number, w: { x: number; z: number }): boolean {
  p.age += dt;
  if (p.age >= p.life) return false;
  const u = p.age / p.life;
  const aloft = Math.min(1, Math.max(0, (p.y - p.y0 + 4) / 60));
  const ease = 1 - Math.exp(-dt * (p.drag + 0.25 * aloft));
  p.vx += (w.x * (0.35 + 0.9 * aloft) - p.vx) * ease;
  p.vz += (w.z * (0.35 + 0.9 * aloft) - p.vz) * ease;
  // (a puff cools as it rises: its lift dies away and it slows, so it hangs and spreads rather than climbing for ever)
  p.vy += (p.lift * (1 - u) ** 1.5 - 0.18 * p.vy) * dt;
  // a swirl of its own: each puff has its own phases, so neighbours drift apart instead of moving as one
  const t = seconds * 0.45 + p.seed * 91;
  const swirl = 0.55 + 0.9 * u;
  p.vx += Math.sin(t * 1.3 + p.seed * 17 + p.y * 0.05) * swirl * dt;
  p.vz += Math.cos(t * 1.1 + p.seed * 29 + p.x * 0.05) * swirl * dt;
  p.vy += Math.sin(t * 0.9 + p.seed * 41) * 0.25 * swirl * dt;
  p.x += p.vx * dt;
  p.y += p.vy * dt;
  p.z += p.vz * dt;
  p.rot += p.spin * dt;
  return true;
}

/** How big, how opaque and what colour a puff is at its age: swells fast at first, dense then thinning, darkest near where it began. */
export function look(p: SmokePuff, light = 1): { radius: number; opacity: number; color: THREE.Color } {
  const u = p.age / p.life;
  const radius = p.size + p.grow * (1 - (1 - u) ** 2.2);
  // quick fade in (so a puff does not pop), then thinner and thinner
  const opacity = p.peak * Math.min(1, u / 0.08 + 0.15) * (1 - u) ** 1.35;
  // it lightens as it ages and as it rises into the clear air
  const pale = Math.min(1, 0.85 * u + 0.35 * Math.min(1, Math.max(0, (p.y - p.y0) / 70)));
  SCRATCH.copy(p.color).lerp(PALE, pale).multiplyScalar(0.35 + 0.65 * light);
  return { radius, opacity, color: SCRATCH };
}

/**
 * The mesh that draws puffs: one quad each, always facing the camera, shaded as a ragged soft blob. Per puff it takes the matrix (the
 * position, and the radius as the scale), a colour, and `aSmoke` = (rotation, opacity, seed). Fog is applied as to everything else.
 */
export function smokeMesh(cap: number): THREE.InstancedMesh {
  const geo = new THREE.PlaneGeometry(2, 2);
  geo.setAttribute('aSmoke', new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3));
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog]),
    vertexShader: /* glsl */ `
      attribute vec3 aSmoke;
      varying vec2 vUv;
      varying vec3 vColor;
      varying vec3 vSmoke;
      #include <fog_pars_vertex>
      void main() {
        float radius = length(instanceMatrix[0].xyz);
        vec4 centre = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float c = cos(aSmoke.x);
        float s = sin(aSmoke.x);
        vec2 corner = position.xy;
        vUv = vec2(c * corner.x - s * corner.y, s * corner.x + c * corner.y);
        vColor = instanceColor;
        vSmoke = aSmoke;
        vec4 mvPosition = centre + vec4(corner * radius, 0.0, 0.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vColor;
      varying vec3 vSmoke;
      #include <fog_pars_fragment>
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      float fbm(vec2 p) {
        float a = 0.5;
        float v = 0.0;
        for (int k = 0; k < 4; k++) {
          v += a * noise(p);
          p = p * 2.03 + vec2(17.0, 9.0);
          a *= 0.5;
        }
        return v;
      }
      void main() {
        // vUv is the quad turned with the puff, so the noise (fixed to the puff) turns with it
        // (each puff is a little squashed or stretched, its own way)
        vec2 p = vUv * vec2(1.0 + 0.35 * (vSmoke.z - 0.5), 1.0 - 0.25 * (vSmoke.z - 0.5));
        float r = length(p);
        if (r > 1.0) discard;
        vec2 q = p * 1.7 + vec2(vSmoke.z * 53.0, vSmoke.z * 29.0);
        float n = fbm(q);
        // a ragged edge: the blob reaches further where the noise is high, and falls away to nothing well inside the quad
        float body = 1.0 - smoothstep(0.1, 0.95, r + (n - 0.5) * 1.5);
        float wisp = fbm(q * 2.3 + 7.0);
        float density = body * (0.55 + 0.6 * wisp);
        // fake light from above: lighter on top, darker underneath and in the thick of the puff
        float shade = 0.82 + 0.28 * clamp(p.y * 0.8 + (n - 0.5), -0.6, 0.6) - 0.18 * body * body;
        float alpha = clamp(density, 0.0, 1.0) * vSmoke.y;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(vColor * shade, alpha);
        #include <fog_fragment>
      }`,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, cap);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  return mesh;
}

const M = new THREE.Matrix4();
const P = new THREE.Vector3();
const S = new THREE.Vector3();
const Q = new THREE.Quaternion();

/** Writes puff `p` into slot `i` of a mesh made by `smokeMesh`. */
export function drawPuff(mesh: THREE.InstancedMesh, i: number, p: SmokePuff, light = 1): void {
  const l = look(p, light);
  M.compose(P.set(p.x, p.y, p.z), Q, S.setScalar(Math.max(0.01, l.radius)));
  mesh.setMatrixAt(i, M);
  mesh.setColorAt(i, l.color);
  const a = mesh.geometry.getAttribute('aSmoke') as THREE.InstancedBufferAttribute;
  a.setXYZ(i, p.rot, l.opacity, p.seed);
}

/** Tells the mesh how many puffs it holds and that they changed. */
export function finishSmoke(mesh: THREE.InstancedMesh, count: number): void {
  mesh.count = count;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  (mesh.geometry.getAttribute('aSmoke') as THREE.InstancedBufferAttribute).needsUpdate = true;
}
