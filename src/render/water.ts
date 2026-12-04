import * as THREE from 'three';
import type { Terrain } from '../sim/terrain';
import { SKY_GLSL, type SkyUniforms } from './sky';

/**
 * The sea. A flat sheet at the water level, shaded per pixel: it knows how deep the water is at every point (from a texture of the
 * terrain's heights), so it is clear and pale over the shallows and deep and dark further out, fades to nothing where it meets the
 * sand, and breaks into foam along the shore; its surface is a sum of travelling waves that tilt the reflection of the sky
 * (the same sky the dome paints, with the sun's glitter and the moon's), more of it at a low angle (Fresnel), so it is mirror-like
 * toward the horizon and see-through looking down.
 */
export interface Water {
  mesh: THREE.Mesh;
  /** Moves the waves on (`seconds` is a wall clock). */
  animate(seconds: number): void;
  /** Re-reads the terrain's heights (after it has been dug or raised). */
  refresh(): void;
  dispose(): void;
}

const VERT = /* glsl */ `
varying vec3 vWorld;
#include <fog_pars_vertex>
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const FRAG = /* glsl */ `
uniform sampler2D uDepthTex;
uniform float uCell;
uniform float uCells;
uniform float uN;
uniform float uTime;
uniform vec3 uShallow;
uniform vec3 uDeep;
uniform vec3 uMoonDir;
uniform float uMoonVis;
uniform float uMoonAge;
uniform float uNight;
uniform float uGloom;
varying vec3 vWorld;
#include <fog_pars_fragment>
${SKY_GLSL}
float h12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vn(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h12(i), h12(i + vec2(1.0, 0.0)), f.x), mix(h12(i + vec2(0.0, 1.0)), h12(i + vec2(1.0, 1.0)), f.x), f.y);
}
// one travelling wave: its direction and wavelength; adds the slope it makes at p. Short ones fade with distance so the far sea is calm, not noisy.
void wave(vec2 p, vec2 dir, float len, float amp, float dist, inout vec2 slope) {
  float k = 6.28318 / len;
  float w = sqrt(9.8 * k) * 0.55;
  float fade = 1.0 / (1.0 + pow(dist * k * 0.035, 2.0));
  slope += dir * k * amp * fade * cos(dot(dir, p) * k + w * uTime);
}
void main() {
  vec3 toEye = cameraPosition - vWorld;
  float dist = length(toEye);
  vec3 V = toEye / dist;
  vec2 p = vWorld.xz;
  // the surface: swell, chop and ripples, mostly running with the wind, with some crossing it
  vec2 slope = vec2(0.0);
  wave(p, normalize(vec2(1.0, 0.3)), 46.0, 0.34, dist, slope);
  wave(p, normalize(vec2(0.8, -0.6)), 24.0, 0.2, dist, slope);
  wave(p, normalize(vec2(0.9, 0.5)), 13.0, 0.12, dist, slope);
  wave(p, normalize(vec2(0.4, 1.0)), 7.5, 0.07, dist, slope);
  wave(p, normalize(vec2(1.0, -0.2)), 4.0, 0.045, dist, slope);
  wave(p, normalize(vec2(0.2, 1.0)), 2.1, 0.025, dist, slope);
  float rip = 1.0 / (1.0 + dist * 0.01);
  slope += (vec2(vn(p * 1.7 + uTime * vec2(0.5, 0.2)), vn(p * 1.9 - uTime * vec2(0.3, 0.45))) - 0.5) * 0.09 * rip;
  vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));

  // how deep the water is under this point
  vec2 uv = (p / uCell + uCells * 0.5 + 0.5) / uN;
  float depth = max(-texture2D(uDepthTex, uv).r, 0.0);

  // the sky in the surface, and the glitter of the sun and moon on the ripples
  vec3 R = reflect(-V, N);
  R.y = abs(R.y);
  vec3 refl = skyGradient(R);
  float sunGlint = pow(max(dot(R, uSunDir), 0.0), 700.0) * 14.0 + pow(max(dot(R, uSunDir), 0.0), 60.0) * 0.5;
  refl += uSunColor * sunGlint * uSunUp * (1.0 - uGloom);
  float moonLit = (1.0 - cos(uMoonAge * 6.28318)) * 0.5;
  refl += vec3(0.7, 0.78, 1.0) * (pow(max(dot(R, uMoonDir), 0.0), 500.0) * 6.0 + pow(max(dot(R, uMoonDir), 0.0), 50.0) * 0.25) * moonLit * uMoonVis * (1.0 - uGloom) * step(0.0, uMoonDir.y);
  float fres = 0.025 + 0.975 * pow(1.0 - max(dot(N, V), 0.0), 5.0);

  // the water itself: pale and green over the shallows, deep blue further out, lit by the day
  float lightAmt = clamp(dot(uHorizon, vec3(0.3, 0.59, 0.11)) * 1.5 + 0.1, 0.12, 1.0);
  vec3 body = mix(uShallow, uDeep, 1.0 - exp(-depth * 0.2)) * lightAmt;
  // a little of the sun scattered through the crests
  body += uSunColor * pow(max(slope.x * 0.5 + 0.5, 0.0), 6.0) * 0.03 * uSunUp * lightAmt;
  vec3 col = mix(body, refl, clamp(fres * 0.92 + 0.06, 0.0, 1.0));

  // foam: lines that wash up the shore and fall back, and the odd white crest in the swell
  float shore = 1.0 - smoothstep(0.0, 1.4, depth);
  float lines = sin(depth * 6.5 - uTime * 1.5 + vn(p * 0.35) * 5.0) * 0.5 + 0.5;
  float foam = shore * smoothstep(0.55, 0.95, lines * 0.7 + vn(p * 1.3 + uTime * 0.2) * 0.5);
  float surge = smoothstep(0.0, 0.5, depth) * (1.0 - smoothstep(0.5, 0.9, depth));
  foam = max(foam * (0.45 + 0.55 * surge), (1.0 - smoothstep(0.0, 0.18, depth)) * 0.55);
  col = mix(col, vec3(0.95, 0.97, 1.0) * lightAmt, clamp(foam, 0.0, 1.0) * 0.85);

  // clear in the shallows, murky out in the deep, and nothing at all where it touches the sand
  float alpha = mix(0.38, 0.93, smoothstep(0.0, 3.5, depth));
  alpha = clamp(alpha + fres * 0.5, 0.0, 1.0) * smoothstep(0.0, 0.1, depth);
  alpha = max(alpha, foam * 0.8 * step(0.01, depth));
  gl_FragColor = vec4(col, alpha);
  #ifdef USE_FOG
    #ifdef FOG_EXP2
      float fogF = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
    #else
      float fogF = smoothstep(fogNear, fogFar, vFogDepth);
    #endif
    // (the far sea melts into the horizon of the sky in that direction, glow and all)
    gl_FragColor.rgb = mix(gl_FragColor.rgb, skyGradient(normalize(vec3(-V.x, 0.0, -V.z))), fogF);
  #endif
}
`;

/** Builds the sea for a terrain; `sky` is shared with the sky dome so the sea reflects exactly what is above it. */
export function buildWater(terrain: Terrain, sky: SkyUniforms, shallow: THREE.Color, deep: THREE.Color): Water {
  const n = terrain.cells + 1;
  const data = new Uint16Array(n * n);
  const fill = (): void => {
    for (let k = 0; k < n * n; k++) data[k] = THREE.DataUtils.toHalfFloat(terrain.heights[k] - terrain.waterLevel);
  };
  fill();
  const tex = new THREE.DataTexture(data, n, n, THREE.RedFormat, THREE.HalfFloatType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  const uniforms = {
    ...THREE.UniformsUtils.merge([THREE.UniformsLib.fog]),
    uDepthTex: { value: tex },
    uCell: { value: terrain.cellSize },
    uCells: { value: terrain.cells },
    uN: { value: n },
    uTime: { value: 0 },
    uShallow: { value: shallow.clone() },
    uDeep: { value: deep.clone() },
    // (the sky's own values, shared: the sea changes with the sky without being told)
    uZenith: sky.uZenith,
    uHorizon: sky.uHorizon,
    uSunDir: sky.uSunDir,
    uSunColor: sky.uSunColor,
    uSunUp: sky.uSunUp,
    uTwilight: sky.uTwilight,
    uMoonDir: sky.uMoonDir,
    uMoonVis: sky.uMoonVis,
    uMoonAge: sky.uMoonAge,
    uNight: sky.uNight,
    uGloom: sky.uGloom,
  };
  const material = new THREE.ShaderMaterial({ uniforms: uniforms as unknown as Record<string, THREE.IUniform>, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, fog: true });
  // oversized so the horizon fades into the fog instead of showing an edge
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(terrain.size * 16, terrain.size * 16).rotateX(-Math.PI / 2), material);
  mesh.position.y = terrain.waterLevel;
  mesh.renderOrder = 1;
  return {
    mesh,
    animate: (seconds) => (uniforms.uTime.value = seconds % 3600),
    refresh() {
      fill();
      tex.needsUpdate = true;
    },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
      tex.dispose();
    },
  };
}
