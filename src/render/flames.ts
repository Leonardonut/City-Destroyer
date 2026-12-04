import * as THREE from 'three';
import { wind } from './smoke';

/** Flames, embers and fire-lights that can be on screen at once (everything past these is simply not drawn). */
export const MAX_FLAMES = 720;
export const MAX_EMBERS = 1100;
export const MAX_FIRE_LIGHTS = 3;

/** How bright (candela) the light of a fire at full strength is. */
const LIGHT = 900;
const FIRE_COLOR = new THREE.Color('#ff8a3a');

const FOG = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogF = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
  #else
    float fogF = smoothstep(fogNear, fogFar, vFogDepth);
  #endif
  gl_FragColor *= 1.0 - 0.9 * fogF;
#endif
`;

/**
 * One tongue of flame is one tall quad, turned to face the camera about the vertical, and shaded in the fragment shader from noise
 * that streams upward: a ragged tip, a body that wobbles from side to side, white-yellow at its heart through orange to deep red at
 * its edges. Each has its own seed, so its height beats on its own irregular rhythm (sums of sines that do not line up, and now and
 * then a lick that flares taller), its lean sways, and its noise runs differently: no two flames look alike and none repeats.
 */
function flameMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    side: THREE.DoubleSide,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uTime: { value: 0 }, uRight: { value: new THREE.Vector3(1, 0, 0) }, uWind: { value: new THREE.Vector2() } }]),
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uRight;
      uniform vec2 uWind;
      attribute vec2 aFlame;
      varying vec2 vUv;
      varying vec2 vFlame;
      #include <fog_pars_vertex>
      void main() {
        vec3 base = instanceMatrix[3].xyz;
        float w = instanceMatrix[0].x;
        float h = instanceMatrix[1].y;
        float seed = aFlame.x;
        float y = uv.y;
        float t = uTime;
        // the flame breathes on a rhythm of its own, and now and then a lick shoots up
        float beat = sin(t * (4.1 + 3.7 * seed) + seed * 61.0) * 0.5 + sin(t * (7.9 + 2.3 * fract(seed * 7.0)) + seed * 13.0) * 0.35 + sin(t * (1.3 + seed) + seed * 5.0) * 0.4;
        float gust = pow(max(0.0, sin(t * (0.45 + 0.5 * seed) + seed * 97.0)), 6.0);
        float height = h * (0.86 + 0.13 * beat + 0.3 * gust);
        float lean = sin(t * (1.9 + 1.5 * seed) + seed * 29.0 + y * 2.5) * 0.6 + sin(t * (3.3 + seed) + seed * 8.0 - y * 4.0) * 0.4;
        vec3 p = base;
        p += uRight * ((uv.x - 0.5) * w * 1.6 + lean * w * 0.5 * y * y);
        p.y += y * height;
        p.xz += uWind * (0.12 * y * y * height);
        vUv = uv;
        vFlame = aFlame;
        vec4 mvPosition = viewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      varying vec2 vFlame;
      #include <fog_pars_fragment>
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      float fbm(vec2 p) {
        return 0.55 * noise(p) + 0.3 * noise(p * 2.1 + vec2(3.7, 1.3)) + 0.15 * noise(p * 4.3 + vec2(9.1, 5.9));
      }
      vec3 ramp(float t) {
        vec3 c = mix(vec3(0.38, 0.03, 0.0), vec3(0.95, 0.2, 0.02), smoothstep(0.0, 0.35, t));
        c = mix(c, vec3(1.0, 0.55, 0.08), smoothstep(0.3, 0.65, t));
        c = mix(c, vec3(1.0, 0.86, 0.36), smoothstep(0.6, 0.88, t));
        return mix(c, vec3(1.0, 0.97, 0.82), smoothstep(0.88, 1.0, t));
      }
      void main() {
        float seed = vFlame.x;
        float heat = vFlame.y;
        float y = vUv.y;
        float x = (vUv.x - 0.5) * 2.0;
        vec2 q = vec2(x * 1.25 + seed * 40.0, y * 2.2 - uTime * (1.3 + seed * 0.9));
        float n = fbm(q);
        float n2 = fbm(q * vec2(2.3, 1.9) + vec2(5.0, -uTime * 1.1));
        // the centre line wanders more the higher up; the body narrows to a ragged tip
        float sway = (n - 0.5) * 0.9 * y;
        float reach = mix(0.6, 0.09, pow(y, 0.75)) * (0.7 + 0.6 * n2);
        float d = abs(x - sway) / max(reach, 0.02);
        float tip = y + (n - 0.5) * 0.45 + (n2 - 0.5) * 0.2;
        float a = (1.0 - smoothstep(0.45, 1.0, d)) * (1.0 - smoothstep(0.62, 1.0, tip));
        float core = (1.0 - smoothstep(0.0, 0.8, d)) * (1.0 - smoothstep(0.0, 0.75, y + (n2 - 0.5) * 0.3));
        float t = clamp(core * (0.5 + 0.7 * heat) + 0.25 * (1.0 - y) * a, 0.0, 1.0);
        // (the foot of a flame melts into what it stands on, not a hard edge)
        float alpha = a * (0.6 + 0.4 * heat) * smoothstep(0.0, 0.1, y);
        if (alpha < 0.012) discard;
        gl_FragColor = vec4(ramp(t) * alpha * 1.2, alpha * 0.5);
        ${FOG}
      }`,
  });
}

/**
 * The halo round a flame: a soft orange glow, bigger than the flame and brightest low down, added to the light of the scene so that
 * a fire lights the air round it (and the smoke above it) even where its own light does not reach.
 */
function glowMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uTime: { value: 0 }, uRight: { value: new THREE.Vector3(1, 0, 0) } }]),
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uRight;
      attribute vec2 aFlame;
      varying vec2 vUv;
      varying vec2 vFlame;
      #include <fog_pars_vertex>
      void main() {
        vec3 base = instanceMatrix[3].xyz;
        float w = instanceMatrix[0].x;
        float h = instanceMatrix[1].y;
        vec3 p = base + uRight * ((uv.x - 0.5) * (w * 2.2 + h * 0.9)) + vec3(0.0, (uv.y - 0.25) * h * 1.7, 0.0);
        vUv = uv;
        vFlame = aFlame;
        vec4 mvPosition = viewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      varying vec2 vFlame;
      #include <fog_pars_fragment>
      void main() {
        vec2 c = vec2((vUv.x - 0.5) * 2.0, (vUv.y - 0.25) * 1.7);
        float r = length(c);
        float beat = 0.85 + 0.15 * sin(uTime * (6.0 + vFlame.x * 5.0) + vFlame.x * 40.0);
        float g = pow(max(0.0, 1.0 - r), 2.2) * vFlame.y * beat * 0.4;
        if (g < 0.004) discard;
        gl_FragColor = vec4(vec3(1.0, 0.45, 0.12) * g, g);
        ${FOG}
      }`,
  });
}

/** Glowing bits thrown up by a fire: round soft dots, white-yellow when new, orange then deep red as they cool, twinkling as they climb. */
function emberMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uTime: { value: 0 }, uScale: { value: 600 } }]),
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uScale;
      attribute vec3 aEmber;
      varying float vU;
      #include <fog_pars_vertex>
      void main() {
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        float twinkle = 0.65 + 0.35 * sin(uTime * (25.0 + aEmber.z * 30.0) + aEmber.z * 100.0);
        gl_PointSize = clamp(aEmber.y * uScale / max(0.5, -mvPosition.z) * twinkle * (1.0 - 0.5 * aEmber.x), 1.6, 24.0);
        vU = aEmber.x;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      varying float vU;
      #include <fog_pars_fragment>
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        float a = 1.0 - smoothstep(0.15, 1.0, r);
        vec3 col = mix(vec3(1.0, 0.86, 0.42), vec3(1.0, 0.36, 0.05), smoothstep(0.0, 0.5, vU));
        col = mix(col, vec3(0.5, 0.07, 0.02), smoothstep(0.5, 1.0, vU));
        float fade = 1.0 - smoothstep(0.7, 1.0, vU);
        gl_FragColor = vec4(col * a * fade * 1.6, a * fade);
        ${FOG}
      }`,
  });
}

interface Glow {
  light: THREE.PointLight;
  /** Where it is going to stand and how strong it will be (0..1.4). */
  x: number;
  y: number;
  z: number;
  want: number;
  /** Its own random phase for the flicker. */
  seed: number;
}

/**
 * All the flames in the city: the caller describes them each frame (`add`, `spark`, `glow`) and `sync` draws them. A pool of flame
 * quads, a pool of glowing embers that rise on the wind, and three point lights (never more, so shaders do not recompile and the
 * frame rate holds) that go to the strongest fires near the camera and flicker orange on the walls round them.
 */
export class FlameView {
  readonly group = new THREE.Group();
  private readonly flames: THREE.InstancedMesh;
  private readonly flameAttr: THREE.InstancedBufferAttribute;
  private readonly flameMat: THREE.ShaderMaterial;
  private readonly glowMat: THREE.ShaderMaterial;
  private readonly halo: THREE.InstancedMesh;
  private readonly emberMat: THREE.ShaderMaterial;
  private readonly emberGeo: THREE.BufferGeometry;
  private readonly emberMesh: THREE.Points;
  private nFlames = 0;
  private nEmbers = 0;
  // an ember is (x y z), (vx vy vz), (age life size seed)
  private readonly pos = new Float32Array(MAX_EMBERS * 3);
  private readonly vel = new Float32Array(MAX_EMBERS * 3);
  private readonly info = new Float32Array(MAX_EMBERS * 4);
  private readonly glows: Glow[] = [];
  private readonly candidates: { x: number; y: number; z: number; power: number; score: number }[] = [];
  private clock = 0;
  private readonly breeze = { x: 0, z: 0 };
  private readonly right = new THREE.Vector3();
  /** Flames and embers drawn last frame (for the inspector and the tests). */
  get flameCount(): number {
    return this.nFlames;
  }
  get emberCount(): number {
    return this.nEmbers;
  }
  /** The lights that are lit now, strongest first (for the tests). */
  get lit(): number {
    return this.glows.filter((g) => g.light.intensity > 1).length;
  }

  constructor() {
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.translate(0, 0.5, 0);
    this.flameAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_FLAMES * 2), 2);
    this.flameAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aFlame', this.flameAttr);
    this.flameMat = flameMaterial();
    this.flames = new THREE.InstancedMesh(geo, this.flameMat, MAX_FLAMES);
    this.flames.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.flames.count = 0;
    this.flames.frustumCulled = false;
    this.flames.renderOrder = 7;
    this.group.add(this.flames);
    // (the halo uses the same flames, drawn bigger and softer: it shares their positions and sizes)
    const haloGeo = new THREE.PlaneGeometry(1, 1);
    haloGeo.translate(0, 0.5, 0);
    haloGeo.setAttribute('aFlame', this.flameAttr);
    this.glowMat = glowMaterial();
    this.halo = new THREE.InstancedMesh(haloGeo, this.glowMat, MAX_FLAMES);
    this.halo.instanceMatrix = this.flames.instanceMatrix;
    this.halo.count = 0;
    this.halo.frustumCulled = false;
    this.halo.renderOrder = 6;
    this.group.add(this.halo);

    this.emberGeo = new THREE.BufferGeometry();
    this.emberGeo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.emberGeo.setAttribute('aEmber', new THREE.BufferAttribute(new Float32Array(MAX_EMBERS * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.emberGeo.setDrawRange(0, 0);
    this.emberMat = emberMaterial();
    this.emberMesh = new THREE.Points(this.emberGeo, this.emberMat);
    this.emberMesh.frustumCulled = false;
    this.emberMesh.renderOrder = 8;
    this.group.add(this.emberMesh);

    for (let i = 0; i < MAX_FIRE_LIGHTS; i++) {
      const light = new THREE.PointLight(FIRE_COLOR, 0, 60, 2);
      this.group.add(light);
      this.glows.push({ light, x: 0, y: 0, z: 0, want: 0, seed: i * 7.31 });
    }
    this.begin();
  }

  /** Starts a frame: forget last frame's flames and light candidates. */
  begin(): void {
    this.nFlames = 0;
    this.candidates.length = 0;
  }

  /**
   * One tongue of flame standing on (x, y, z), `width` and `height` metres, `heat` 0..1 (a dying fire is low and dull). `seed` is any
   * number that stays the same for this flame from frame to frame (it decides how it moves). False when the pool is full.
   */
  add(x: number, y: number, z: number, width: number, height: number, heat: number, seed: number): boolean {
    if (this.nFlames >= MAX_FLAMES) return false;
    const i = this.nFlames++;
    const m = this.flames.instanceMatrix.array as Float32Array;
    const o = i * 16;
    m[o] = width;
    m[o + 5] = height;
    m[o + 10] = 1;
    m[o + 12] = x;
    m[o + 13] = y;
    m[o + 14] = z;
    m[o + 15] = 1;
    this.flameAttr.setXY(i, seed - Math.floor(seed), Math.min(1, Math.max(0, heat)));
    return true;
  }

  /** Throws `count` glowing embers up from a patch of `spread` metres round (x, y, z), rising at about `rise` m/s. */
  spark(x: number, y: number, z: number, spread: number, count: number, rise: number): void {
    for (let k = 0; k < count && this.nEmbers < MAX_EMBERS; k++) {
      const i = this.nEmbers++;
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * spread;
      this.pos[i * 3] = x + Math.cos(a) * r;
      this.pos[i * 3 + 1] = y + Math.random() * 0.5;
      this.pos[i * 3 + 2] = z + Math.sin(a) * r;
      const up = rise * (0.5 + Math.random() * 0.9);
      this.vel[i * 3] = (Math.random() - 0.5) * 2.2;
      this.vel[i * 3 + 1] = up;
      this.vel[i * 3 + 2] = (Math.random() - 0.5) * 2.2;
      // (most are gone in a couple of seconds; a few ride the wind for a good while)
      const life = Math.random() < 0.12 ? 4.5 + Math.random() * 4 : 1.2 + Math.random() * 2.6;
      this.info[i * 4] = 0;
      this.info[i * 4 + 1] = life;
      this.info[i * 4 + 2] = 0.12 + Math.random() * 0.22;
      this.info[i * 4 + 3] = Math.random();
    }
  }

  /** A place a fire lights up, `power` 0..1: the strongest few near the camera get a real light. */
  glow(x: number, y: number, z: number, power: number): void {
    if (power > 0.02 && this.candidates.length < 96) this.candidates.push({ x, y, z, power, score: 0 });
  }

  /** `dt` is real seconds; `viewHeight` is the height of the canvas in pixels. */
  sync(dt: number, camera: THREE.PerspectiveCamera, viewHeight: number): void {
    const step = Math.min(dt, 0.1);
    this.clock += step;
    wind(this.clock, this.breeze);
    // the flames face the camera about the vertical: the camera's right, flattened onto the ground
    this.right.set(1, 0, 0).applyQuaternion(camera.quaternion);
    this.right.y = 0;
    if (this.right.lengthSq() < 1e-4) this.right.set(1, 0, 0);
    this.right.normalize();
    const u = this.flameMat.uniforms;
    u.uTime.value = this.clock;
    u.uRight.value.copy(this.right);
    u.uWind.value.set(this.breeze.x, this.breeze.z);
    this.glowMat.uniforms.uTime.value = this.clock;
    this.glowMat.uniforms.uRight.value.copy(this.right);
    this.flames.count = this.halo.count = this.nFlames;
    this.flames.instanceMatrix.needsUpdate = true;
    this.flameAttr.needsUpdate = true;

    this.stepEmbers(step);
    this.emberMat.uniforms.uTime.value = this.clock;
    this.emberMat.uniforms.uScale.value = viewHeight / (2 * Math.tan((camera.fov * Math.PI) / 360));
    this.lights(step, camera);
  }

  private stepEmbers(dt: number): void {
    const t = this.clock;
    const aEmber = this.emberGeo.getAttribute('aEmber') as THREE.BufferAttribute;
    let n = this.nEmbers;
    for (let i = 0; i < n; ) {
      const age = (this.info[i * 4] += dt);
      const life = this.info[i * 4 + 1];
      if (age >= life) {
        // swap the last one in
        n--;
        if (i !== n) {
          for (let k = 0; k < 3; k++) {
            this.pos[i * 3 + k] = this.pos[n * 3 + k];
            this.vel[i * 3 + k] = this.vel[n * 3 + k];
          }
          for (let k = 0; k < 4; k++) this.info[i * 4 + k] = this.info[n * 4 + k];
        }
        continue;
      }
      const seed = this.info[i * 4 + 3];
      const x = this.pos[i * 3];
      const y = this.pos[i * 3 + 1];
      const z = this.pos[i * 3 + 2];
      // hot air lifts it and then lets go; the wind and a little swirl of its own carry it sideways
      let vx = this.vel[i * 3];
      let vy = this.vel[i * 3 + 1];
      let vz = this.vel[i * 3 + 2];
      vy += (1.2 - 0.35 * vy) * dt;
      vx += (this.breeze.x * 1.6 - vx) * Math.min(1, 0.7 * dt) + Math.sin(t * 2.3 + seed * 50 + y * 0.4) * 2.4 * dt;
      vz += (this.breeze.z * 1.6 - vz) * Math.min(1, 0.7 * dt) + Math.cos(t * 1.9 + seed * 70 + x * 0.4) * 2.4 * dt;
      this.vel[i * 3] = vx;
      this.vel[i * 3 + 1] = vy;
      this.vel[i * 3 + 2] = vz;
      this.pos[i * 3] = x + vx * dt;
      this.pos[i * 3 + 1] = y + vy * dt;
      this.pos[i * 3 + 2] = z + vz * dt;
      aEmber.setXYZ(i, age / life, this.info[i * 4 + 2], seed);
      i++;
    }
    this.nEmbers = n;
    this.emberGeo.setDrawRange(0, n);
    (this.emberGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    aEmber.needsUpdate = true;
  }

  /** Hands the three lights to the strongest fires near the camera, easing them over so none pops, and flickers each one. */
  private lights(dt: number, camera: THREE.PerspectiveCamera): void {
    const c = this.candidates;
    for (const k of c) k.score = k.power / (1 + (Math.hypot(k.x - camera.position.x, k.y - camera.position.y, k.z - camera.position.z) / 45) ** 2);
    c.sort((a, b) => b.score - a.score);
    const free = new Set(this.glows);
    const taken: typeof c = [];
    // a light that is already at a place that is still burning stays there
    for (const k of c.slice(0, MAX_FIRE_LIGHTS)) {
      let own: Glow | null = null;
      for (const g of free) if (g.want > 0 && Math.hypot(g.x - k.x, g.z - k.z) < 12 && (!own || Math.hypot(g.x - k.x, g.z - k.z) < Math.hypot(own.x - k.x, own.z - k.z))) own = g;
      if (own) {
        free.delete(own);
        own.x += (k.x - own.x) * 0.2;
        own.y += (k.y - own.y) * 0.2;
        own.z += (k.z - own.z) * 0.2;
        own.want = Math.min(1.4, k.power);
      } else taken.push(k);
    }
    // the rest go to the lights that are free: one that has faded out may move; one still glowing elsewhere dims first
    for (const k of taken) {
      let pick: Glow | null = null;
      for (const g of free) if (!pick || g.light.intensity < pick.light.intensity) pick = g;
      if (!pick) break;
      free.delete(pick);
      if (pick.light.intensity < 8) {
        pick.x = k.x;
        pick.y = k.y;
        pick.z = k.z;
        pick.want = Math.min(1.4, k.power);
      } else pick.want = 0;
    }
    for (const g of free) g.want = 0;
    const t = this.clock;
    for (const g of this.glows) {
      // a flicker made of several beats that do not line up, with a jolt now and then
      const s = g.seed;
      const flick = 0.82 + 0.1 * Math.sin(t * 13.1 + s) + 0.07 * Math.sin(t * 23.7 + s * 3) + 0.06 * Math.sin(t * 5.3 + s * 5) + 0.08 * Math.max(0, Math.sin(t * 37 + s * 9) * Math.sin(t * 2.9 + s));
      const target = LIGHT * g.want * flick;
      g.light.intensity += (target - g.light.intensity) * Math.min(1, dt * (target > g.light.intensity ? 12 : 3));
      if (g.light.intensity < 0.5 && target === 0) g.light.intensity = 0;
      g.light.position.set(g.x, g.y, g.z);
      g.light.distance = 40 + 40 * g.want;
    }
  }

  dispose(): void {
    this.flames.geometry.dispose();
    this.flameMat.dispose();
    this.glowMat.dispose();
    this.halo.geometry.dispose();
    this.emberGeo.dispose();
    this.emberMat.dispose();
    for (const g of this.glows) g.light.dispose();
  }
}
