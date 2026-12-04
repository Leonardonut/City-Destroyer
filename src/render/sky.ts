import * as THREE from 'three';

/**
 * The sky: a dome that follows the camera and is painted in the fragment shader from the time of day and the weather. A gradient from a
 * deep zenith to a pale hazy horizon; the sun, with a halo that spreads along the horizon at dawn and dusk; the moon, lit by its real
 * phase and in the opposite part of the sky; stars that wheel through the night and twinkle, with a faint Milky Way, hidden by the moon,
 * by cloud and by the glow of the horizon; and two layers of cloud (cumulus that thickens with the weather, and thin high streaks) that
 * drift on the wind, are shaded by the sun, glow orange and pink at sunset and turn to dark rain cloud in a storm.
 * The horizon colour is also the colour of the fog, so the far land and sea melt into the sky with no seam.
 */

/** Everything the sky shader (and anything that reflects the sky, like the sea) reads. Shared by reference: set once per frame. */
export interface SkyUniforms {
  uZenith: { value: THREE.Color };
  uHorizon: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  /** 0..1: how far the sun is up (0 = below the horizon). */
  uSunUp: { value: number };
  /** 0..1: how much of a dawn or dusk it is. */
  uTwilight: { value: number };
  uMoonDir: { value: THREE.Vector3 };
  /** The moon's age in days / 29.53, 0..1 (0 and 1 new, 0.5 full). */
  uMoonAge: { value: number };
  /** How plainly the moon shows (faint by day). */
  uMoonVis: { value: number };
  uNight: { value: number };
  /** How many stars show, 0..1. */
  uStars: { value: number };
  /** Cloud cover 0..1, and storm darkness 0..1. */
  uCover: { value: number };
  uGloom: { value: number };
  uFlash: { value: number };
  uTime: { value: number };
  uWind: { value: THREE.Vector2 };
  uCloudLight: { value: THREE.Color };
  uCloudShade: { value: THREE.Color };
  uStarRot: { value: THREE.Matrix3 };
}

export function skyUniforms(): SkyUniforms {
  return {
    uZenith: { value: new THREE.Color('#5b97d6') },
    uHorizon: { value: new THREE.Color('#b9d4ec') },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color('#fff4dd') },
    uSunUp: { value: 1 },
    uTwilight: { value: 0 },
    uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
    uMoonAge: { value: 0.5 },
    uMoonVis: { value: 0 },
    uNight: { value: 0 },
    uStars: { value: 0 },
    uCover: { value: 0.4 },
    uGloom: { value: 0 },
    uFlash: { value: 0 },
    uTime: { value: 0 },
    uWind: { value: new THREE.Vector2(1, 0.3) },
    uCloudLight: { value: new THREE.Color('#ffffff') },
    uCloudShade: { value: new THREE.Color('#8a9bb4') },
    uStarRot: { value: new THREE.Matrix3() },
  };
}

/**
 * The sky's colour looking along a direction, without the sun's disc, the moon, stars or cloud: the gradient and the halo of the sun.
 * The sea reflects this, so what it shows matches the sky above it. (Declares the uniforms it reads.)
 */
export const SKY_GLSL = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunUp;
uniform float uTwilight;
vec3 skyGradient(vec3 rd) {
  float t = pow(max(rd.y, 0.0), 0.5);
  vec3 col = mix(uHorizon, uZenith, t);
  // below the horizon it is the colour of haze
  col = mix(col, uHorizon * 0.9, (1.0 - smoothstep(-0.25, 0.0, rd.y)));
  // the sun's halo: tight and bright near it, wide and soft round it, and at dawn and dusk a warm glow along the horizon on its side
  float mu = max(dot(rd, uSunDir), 0.0);
  col += uSunColor * (pow(mu, 5.0) * 0.2 + pow(mu, 40.0) * 0.45 + pow(mu, 400.0) * 0.9) * uSunUp;
  col += uSunColor * pow(mu, 2.5) * uTwilight * (1.0 - clamp(rd.y * 2.2, 0.0, 1.0)) * 0.4;
  return col;
}
`;

const NOISE_GLSL = /* glsl */ `
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hash13s(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 hash33s(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm5(vec2 p) {
  float a = 0.5;
  float v = 0.0;
  for (int k = 0; k < 5; k++) {
    v += a * vnoise(p);
    p = p * 2.02 + vec2(11.7, 5.3);
    a *= 0.5;
  }
  return v;
}
float fbm3(vec2 p) {
  float a = 0.5;
  float v = 0.0;
  for (int k = 0; k < 3; k++) {
    v += a * vnoise(p);
    p = p * 2.1 + vec2(7.1, 2.9);
    a *= 0.5;
  }
  return v;
}
`;

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAG = /* glsl */ `
varying vec3 vDir;
uniform vec3 uMoonDir;
uniform float uMoonAge;
uniform float uMoonVis;
uniform float uNight;
uniform float uStars;
uniform float uCover;
uniform float uGloom;
uniform float uFlash;
uniform float uTime;
uniform vec2 uWind;
uniform vec3 uCloudLight;
uniform vec3 uCloudShade;
uniform mat3 uStarRot;
${SKY_GLSL}
${NOISE_GLSL}

// stars: a jittered point in each cell of a 3D lattice on the sky, with its own brightness, tint and twinkle
vec3 stars(vec3 rd) {
  vec3 col = vec3(0.0);
  for (int layer = 0; layer < 2; layer++) {
    float scale = layer == 0 ? 90.0 : 190.0;
    vec3 sp = rd * scale;
    vec3 id = floor(sp);
    vec3 f = fract(sp);
    float present = hash13s(id + float(layer) * 17.0);
    float thresh = layer == 0 ? 0.88 : 0.94;
    if (present > thresh) {
      vec3 j = hash33s(id + 3.7);
      float d = length(f - (0.2 + 0.6 * j));
      float size = (layer == 0 ? 0.2 : 0.14) * (0.6 + 0.8 * j.x);
      float tw = 0.7 + 0.3 * sin(uTime * (1.5 + 4.0 * j.y) + j.z * 40.0);
      float b = (1.0 - smoothstep(0.0, size, d)) * (0.55 + 0.9 * j.z * j.z) * tw;
      vec3 tint = mix(vec3(1.0, 0.82, 0.62), vec3(0.72, 0.82, 1.0), j.y);
      col += tint * b;
    }
  }
  return col;
}

// the faint band of the Milky Way
vec3 milkyWay(vec3 rd) {
  float band = exp(-pow(dot(rd, normalize(vec3(0.35, 0.8, 0.5))), 2.0) * 16.0);
  float cloud = fbm5(rd.xz * 7.0 + rd.y * 3.0);
  return vec3(0.42, 0.48, 0.7) * band * smoothstep(0.35, 0.8, cloud) * 0.16;
}

void main() {
  vec3 rd = normalize(vDir);
  vec3 col = skyGradient(rd);
  float above = smoothstep(-0.02, 0.1, rd.y);

  // clouds shade and block the stars, the sun and the moon: how much cloud there is where we look
  float lowCloud = 0.0;
  float highCloud = 0.0;
  vec3 cloudCol = vec3(0.0);
  float mu = dot(rd, uSunDir);
  if (rd.y > -0.02) {
    float fade = smoothstep(0.0, 0.2, rd.y);
    float t = 1.0 / max(rd.y, 0.04);
    vec2 wind = uWind * uTime * 0.0016;
    // low cloud: lumps with ragged edges, thicker the more cover there is
    vec2 p = rd.xz * t * 0.5 + wind;
    float warp = fbm3(p * 1.3 + 4.0);
    float n = fbm5(p * 1.7 + warp * 1.1);
    float thr = mix(0.7, 0.34, uCover);
    float dens = smoothstep(thr, thr + 0.3, n);
    // lit from the sun's side: the cloud is brighter where the noise falls away toward the sun, darker in its thick middle
    vec2 sunStep = normalize(uSunDir.xz + 1e-4) * 0.06;
    float n2 = fbm5((p - sunStep) * 1.7 + warp * 1.1);
    float lit = clamp(0.62 + (n - n2) * 4.5 - dens * 0.42, 0.0, 1.0);
    // a bright silver edge when the sun is behind the cloud, and a warm underside at dusk
    float edge = (1.0 - smoothstep(0.0, 0.55, dens)) * dens * pow(max(mu, 0.0), 4.0) * uSunUp;
    vec3 shade = uCloudShade * (1.0 - 0.35 * dens);
    vec3 cc = mix(shade, uCloudLight, lit) + uCloudLight * edge * 0.9;
    cc += vec3(1.0, 0.45, 0.2) * uTwilight * pow(max(mu, 0.0), 2.0) * (1.0 - lit) * 0.5 * uSunUp;
    cc += vec3(0.62, 0.68, 0.85) * uFlash * (0.4 + 0.6 * dens);
    lowCloud = dens * fade;
    cloudCol = cc;
    // high cloud: thin streaks, stretched along the wind
    vec2 q = vec2(rd.x * 0.9 + rd.z * 0.3, rd.z * 0.9 - rd.x * 0.3) * t * 0.24 + wind * 0.5;
    float h = fbm5(vec2(q.x * 2.2, q.y * 9.0) + 31.0);
    float hd = smoothstep(0.52 - 0.12 * uCover, 0.9, h) * (0.45 + 0.4 * uCover) * fade * (1.0 - 0.8 * lowCloud);
    highCloud = hd;
  }

  // the sun
  float disc = smoothstep(0.99988, 0.99996, mu) * uSunUp;
  col += uSunColor * disc * 4.0 * (1.0 - uGloom) * (1.0 - 0.85 * lowCloud) * above;

  // the moon, lit by its phase
  float md = dot(rd, uMoonDir);
  float moonR = 0.0165;
  if (md > 1.0 - 0.003 && uMoonDir.y > -0.1) {
    vec3 mr = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)));
    vec3 mu2 = cross(mr, uMoonDir);
    vec2 pm = vec2(dot(rd, mr), dot(rd, mu2)) / moonR;
    float r = length(pm);
    if (r < 1.0) {
      vec3 nrm = vec3(pm, sqrt(1.0 - r * r));
      float phase = uMoonAge * 6.28318;
      vec3 sunSide = vec3(sin(phase), 0.0, -cos(phase));
      float litM = smoothstep(-0.03, 0.12, dot(nrm, sunSide));
      float maria = 0.62 + 0.38 * smoothstep(0.3, 0.7, fbm3(pm * 2.6 + 3.0));
      vec3 mcol = vec3(0.93, 0.94, 0.98) * maria;
      float body = 1.0 - smoothstep(0.94, 1.0, r);
      vec3 moon = mcol * (litM + 0.035);
      col = mix(col, moon, body * clamp(uMoonVis, 0.0, 1.0) * (1.0 - 0.9 * lowCloud) * above);
    }
  }
  float halo = pow(max(md, 0.0), 120.0) * 0.28 + pow(max(md, 0.0), 14.0) * 0.05;
  col += vec3(0.55, 0.62, 0.8) * halo * uMoonVis * (1.0 - 0.8 * lowCloud) * above * smoothstep(-0.1, 0.1, uMoonDir.y);

  // stars, behind the cloud and gone before the horizon and the moon's glare
  if (uStars > 0.01) {
    vec3 sr = uStarRot * rd;
    float vis = uStars * above * (1.0 - lowCloud) * (1.0 - highCloud * 0.7) * (1.0 - clamp(halo * 3.0, 0.0, 0.8));
    col += (stars(sr) * 2.2 + milkyWay(sr)) * vis;
  }

  // cloud over everything else
  col = mix(col, cloudCol, clamp(lowCloud, 0.0, 1.0));
  col = mix(col, mix(cloudCol, uCloudLight, 0.5), clamp(highCloud, 0.0, 1.0) * 0.8);
  // and the horizon haze closes over the lowest of it
  col = mix(col, skyGradient(normalize(vec3(rd.x, 0.0, rd.z))), (1.0 - smoothstep(0.0, 0.1, rd.y)) * 0.65 * step(-0.2, rd.y));
  gl_FragColor = vec4(col, 1.0);
}
`;

/** Inputs for one frame of sky. */
export interface SkyParams {
  /** Hour of the day, 0..24, and the day of the game (the moon's phase follows it). */
  hour: number;
  day: number;
  /** 0 = day, 1 = night, with dawn and dusk ramps; and the share of a dawn or dusk (0..1). */
  night: number;
  warm: number;
  /** Colours of the theme's day. */
  skyColor: string;
  fogColor: string;
  sunColor: string;
  /** Weather: overcast (0..1), fog, rain, and a lightning flash. */
  gloom: number;
  fog: number;
  rain: number;
  flash: number;
}

/**
 * Where the sun is at an hour of the day (a unit vector; below the horizon its y is negative). It rises in the east at 6, is about
 * two-thirds of the way up at noon, and sets in the west at 18.
 */
export function sunVector(hour: number, out = new THREE.Vector3()): THREE.Vector3 {
  const elevation = Math.sin(((hour - 6) / 12) * Math.PI);
  const az = (hour / 24) * Math.PI * 2;
  const angle = Math.asin(Math.max(-1, Math.min(1, elevation))) * 0.75;
  return out.set(Math.cos(angle) * Math.sin(az), Math.sin(angle), Math.cos(angle) * Math.cos(az)).normalize();
}

/** Length of the moon's cycle (days). */
export const LUNAR = 29.53;

const DUSK = new THREE.Color('#ff9a5a');
const DUSK_ZENITH = new THREE.Color('#4a5ca6');
const NIGHT_ZENITH = new THREE.Color('#030712');
const NIGHT_HORIZON = new THREE.Color('#0f1832');
const GREY = new THREE.Color('#8a929c');
const STORM = new THREE.Color('#4b5360');
const hsl = { h: 0, s: 0, l: 0 };

export class Sky {
  readonly group = new THREE.Group();
  readonly uniforms = skyUniforms();
  private readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private clock = 0;
  private readonly sun = new THREE.Vector3();
  private readonly moon = new THREE.Vector3();
  private readonly horizon = new THREE.Color();
  private readonly tmp = new THREE.Color();
  private readonly rot = new THREE.Matrix4();
  private readonly axis = new THREE.Vector3(0.3, 1, 0.2).normalize();

  constructor() {
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms as unknown as Record<string, THREE.IUniform>,
      vertexShader: VERT,
      fragmentShader: FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 20), this.material);
    this.mesh.scale.setScalar(5600);
    this.mesh.frustumCulled = false;
    // (drawn after the opaque things, and only where nothing nearer has been drawn: the pixels behind buildings cost nothing)
    this.mesh.renderOrder = 50;
    this.group.add(this.mesh);
  }

  /** Drifts the clouds on the wind: `seconds` of drift (the game passes real seconds, faster when the game is). */
  drift(seconds: number): void {
    this.clock += seconds;
    this.uniforms.uTime.value = this.clock;
  }

  /** Keeps the dome round the camera. */
  follow(camera: THREE.Camera): void {
    this.mesh.position.copy(camera.position);
  }

  /** The direction to the sun and to the moon as last set, and the sky's colour at the horizon (the colour of the fog). */
  get sunDirection(): THREE.Vector3 {
    return this.sun;
  }
  get moonDirection(): THREE.Vector3 {
    return this.moon;
  }
  /** How much of the moon is lit, 0..1. */
  get moonLit(): number {
    return (1 - Math.cos(this.uniforms.uMoonAge.value * Math.PI * 2)) / 2;
  }

  /** Paints the sky for the moment. Returns the horizon colour, which the fog takes too. */
  set(p: SkyParams): THREE.Color {
    const u = this.uniforms;
    const storm = Math.min(1, p.gloom * 0.85 + p.rain * 0.3);
    sunVector(p.hour, this.sun);
    // the moon rises about fifty minutes later every day: it trails the sun round the sky by its age
    const age = (((p.day % LUNAR) + LUNAR) % LUNAR) / LUNAR;
    sunVector(p.hour - 24 * age, this.moon);
    u.uSunDir.value.copy(this.sun);
    u.uMoonDir.value.copy(this.moon);
    u.uMoonAge.value = age;
    u.uSunUp.value = THREE.MathUtils.smoothstep(this.sun.y, -0.06, 0.1);
    u.uTwilight.value = p.warm * (1 - 0.7 * storm);
    u.uNight.value = p.night;
    u.uMoonVis.value = Math.min(1, 0.3 + 0.9 * p.night) * (1 - 0.75 * storm);
    u.uStars.value = Math.pow(p.night, 1.6) * (1 - Math.min(1, p.fog * 0.8 + storm));

    // the sky's colours: deep blue overhead and pale at the horizon by day, orange and violet at dawn and dusk, dark at night
    this.tmp.set(p.skyColor).getHSL(hsl);
    const zenith = u.uZenith.value.setHSL(hsl.h, Math.min(1, hsl.s * 1.2), hsl.l * 0.7);
    zenith.lerp(DUSK_ZENITH, p.warm * 0.6).lerp(NIGHT_ZENITH, p.night);
    const horizon = this.horizon.set(p.fogColor);
    horizon.lerp(DUSK, p.warm * 0.5).lerp(NIGHT_HORIZON, p.night * 0.95);
    // cloud and fog turn it grey (darker at night); a flash of lightning lights it up
    const grey = this.tmp.copy(GREY).multiplyScalar(1 - 0.85 * p.night);
    horizon.lerp(grey, Math.min(1, p.gloom * 0.97 + p.fog * 0.55));
    zenith.lerp(this.tmp.copy(STORM).multiplyScalar(1 - 0.8 * p.night), Math.min(1, storm * 0.85 + p.fog * 0.3));
    horizon.lerp(this.tmp.set('#ffffff'), p.flash * 0.3);
    zenith.lerp(this.tmp.set('#d8e0ff'), p.flash * 0.25);
    u.uHorizon.value.copy(horizon);

    // the sun's own colour, redder as it gets low
    u.uSunColor.value.set(p.sunColor).lerp(DUSK, p.warm * 0.75);
    // cloud: white in the sun and blue-grey in its own shade by day, rose and gold at dusk, nearly black at night, with a little moonlight
    const day = 1 - p.night;
    const light = u.uCloudLight.value.copy(u.uSunColor.value).multiplyScalar((0.55 + 0.45 * day) * day * (1 - 0.55 * storm));
    light.r += 0.1 * p.night * this.moonLit * u.uMoonVis.value;
    light.g += 0.12 * p.night * this.moonLit * u.uMoonVis.value;
    light.b += 0.2 * p.night * this.moonLit * u.uMoonVis.value;
    light.lerp(this.tmp.set('#ffffff'), p.flash * 0.35);
    u.uCloudShade.value.copy(horizon).multiplyScalar(0.55).lerp(zenith, 0.35).multiplyScalar(1 - 0.5 * storm);
    // cover: a few clouds on a fine day, more as the weather turns; it also varies from day to day
    u.uCover.value = Math.max(0, Math.min(1, 0.3 + 0.2 * Math.sin(p.day * 0.9 + 1.3) + p.gloom * 0.7 + p.fog * 0.15 + p.rain * 0.3));
    u.uGloom.value = storm;
    u.uFlash.value = p.flash;
    // the star field wheels through the night about an axis tilted from the vertical
    this.rot.makeRotationAxis(this.axis, (p.hour / 24 + p.day * 0.0027) * Math.PI * 2);
    u.uStarRot.value.setFromMatrix4(this.rot);
    // the wind turns slowly
    u.uWind.value.set(1 + 0.5 * Math.sin(p.day * 0.4), 0.3 + 0.4 * Math.sin(p.day * 0.31 + 2));
    return this.horizon;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
