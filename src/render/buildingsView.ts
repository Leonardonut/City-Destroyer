import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { layoutDesign, shapeBlocks } from '../sim/design';
import type { Building } from '../sim/growth';
import type { BuildingStyle, DesignConfig, Facade, RoofKind, Theme } from '../themes/schema';
import { PropSet, propGeometry } from './props';

/** Instance capacities. Buildings past these are not drawn. */
const CAP_BOX = 40000;
const CAP_TOWER = 6000;
const CAP_ROOF = 16000;
const CAP_SCAFFOLD = 4000;
/** Blocks of buildings that have holes in them (drawn with a two-sided material that shows the inside), and the holes the shader can look up. */
const CAP_BOX_DAMAGED = 1500;
const CAP_TOWER_DAMAGED = 600;
const HOLE_TEX = 64;
const MAX_HOLES = HOLE_TEX * HOLE_TEX;
const HOLES_PER_BUILDING = 14;

const CONCRETE = new THREE.Color('#b9b3a8');
const GRIME = new THREE.Color('#3d372f');
const SOOT = new THREE.Color('#1c1916');
const SCAFFOLD = new THREE.Color('#c99a3e');
const BRICK = new THREE.Color('#7a4a3a');
const STEEL = new THREE.Color('#aab0b8');
const BEACON = new THREE.Color('#ff3524');
const PARAPET = new THREE.Color('#b9bdc2');
const BULKHEAD = new THREE.Color('#a9adb3');
const AC_UNITS = ['#9aa0a6', '#b4b9be', '#8a9096', '#c4c8cc'].map((c) => new THREE.Color(c));
const WOOD_TANK = new THREE.Color('#8a6a48');
const TANK_LID = new THREE.Color('#4a4038');
const SOLAR = new THREE.Color('#1f3a66');
const HELI_RING = new THREE.Color('#e8c547');
const HELI_PAD = new THREE.Color('#2f3338');
const WHITE = new THREE.Color('#f4f4f0');
const ROOF_GARDEN = new THREE.Color('#5f9a4a');
const DIRT = new THREE.Color('#8b6b47');
const GRAVEL = new THREE.Color('#9a9284');
const SITE_FENCE = new THREE.Color('#3f7a55');
const FRAME_CONCRETE = new THREE.Color('#a9a59a');
const FRAME_STEEL = new THREE.Color('#b5502f');
const SLAB_CONCRETE = new THREE.Color('#c9c5bb');
const CRANE = new THREE.Color('#e0b020');
const CRANE_WEIGHT = new THREE.Color('#6a6e74');
const CRANE_LOAD = new THREE.Color('#8a5038');
const DUST = new THREE.Color('#ffffff');
const HEDGE = new THREE.Color('#4c8a3e');
const PICKET = new THREE.Color('#f0eee8');
const LOW_WALL = new THREE.Color('#b4ae9e');
const ROOF_TREES = ['#4f9a45', '#5aa84f', '#47893f'].map((c) => new THREE.Color(c));
const STONE_STEP = new THREE.Color('#aaa69d');
const SLAB = new THREE.Color('#d5d9de');
const AWNINGS = ['#c0392b', '#2c7a7b', '#d4a017', '#3b5998', '#6a4c93'].map((c) => new THREE.Color(c));
const PARK_PATH = new THREE.Color('#cbbf9f');
const TREE_TINTS = [[1, 1, 1], [0.9, 1, 0.88], [1.06, 0.96, 0.86], [0.86, 0.96, 1]].map(([r, g, b]) => new THREE.Color(r, g, b));
/** LED outline colours: cool white, cyan, purple, warm yellow. */
const LED_COLORS = ['#e8f4ff', '#19e3ff', '#b04cff', '#ffc45a'].map((c) => new THREE.Color(c));
const UP = new THREE.Vector3(0, 1, 0);
const RIGHT = new THREE.Vector3(1, 0, 0);

export const FACADE_INDEX: Record<Facade, number> = {
  punched: 0, ribbon: 1, curtain: 2, shopfront: 3, stone: 5, industrial: 6, plain: 7, stripes: 8, arched: 9, grid: 10, // (4 is not used any more: the shader's kinds keep their numbers)
};
const PLAIN = FACADE_INDEX.plain;

/** A building in worse repair than this has lost its power (a knock from falling debris leaves it at 0.45 or less). */
const DARK_BELOW = 0.46;
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** Deterministic pseudo-random in [0, 1) from two numbers. */
const hash01 = (n: number, k = 0) => {
  const x = Math.sin(n * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/**
 * Unit box with base at y=0, shaded darker toward the ground. `segments` subdivides it so a vertex shader can bend it
 * (taper, lean, twist, curved top) for tower designs.
 */
export function boxGeometry(capacity: number, segments: [number, number, number] = [1, 1, 1], deform = false): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(1, 1, 1, ...segments).translate(0, 0.5, 0);
  const pos = g.getAttribute('position');
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) col.fill(0.74 + 0.26 * pos.getY(i), i * 3, i * 3 + 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aFacade', new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4));
  g.setAttribute('aMisc', new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4));
  // when the power failed (see `outageClock`): 0 = it has not
  g.setAttribute('aOutage', new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1));
  // where in the table of holes this block's holes start, and how many it has
  g.setAttribute('aDamage', new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2));
  if (deform) {
    g.setAttribute('aDeform', new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4));
    g.setAttribute('aDeform2', new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4));
  }
  return g;
}

/** Triangular prism with the ridge along x. */
function gableGeometry(): THREE.BufferGeometry {
  const [A, B, C, D, E, F] = [
    [-0.5, 0, -0.5], [-0.5, 0, 0.5], [-0.5, 1, 0],
    [0.5, 0, -0.5], [0.5, 0, 0.5], [0.5, 1, 0],
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([A, B, C, D, F, E, A, C, F, A, F, D, B, E, F, B, F, C].flat(), 3));
  g.computeVertexNormals();
  return g;
}

/** Thin posts and rails around a unit box (scaled to the building, so thickness is relative). */
function scaffoldGeometry(): THREE.BufferGeometry {
  const t = 0.015;
  const parts: THREE.BufferGeometry[] = [];
  const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number) =>
    parts.push(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z));
  for (const x of [-0.5, 0, 0.5]) for (const z of [-0.5, 0.5]) box(x, 0.5, z, t, 1, t);
  for (const x of [-0.5, 0.5]) box(x, 0.5, 0, t, 1, t);
  for (const y of [0.25, 0.5, 0.75, 1]) {
    box(0, y, -0.5, 1, t, t);
    box(0, y, 0.5, 1, t, t);
    box(-0.5, y, 0, t, t, 1);
    box(0.5, y, 0, t, t, 1);
  }
  return mergeGeometries(parts)!;
}

// --------------------------------------------------------------- facade shader
// Windows, doors, piers, stone courses and lit night windows are drawn per fragment from the block's size,
// so any number of facade designs cost no extra geometry. The instance matrix scale gives the block size in metres.
const FACADE_VERT_DECL = /* glsl */ `
attribute vec4 aFacade;
attribute vec4 aMisc;
attribute float aOutage;
varying float vOutage;
attribute vec2 aDamage;
varying vec2 vDamage;
varying vec3 vWorldPos;
varying vec3 vLocal;
varying vec3 vObjN;
varying vec4 vFacade;
varying vec4 vMisc;
varying vec3 vDim;
`;
const DEFORM_VERT_DECL = /* glsl */ `
attribute vec4 aDeform;
attribute vec4 aDeform2;
`;
const FACADE_VERT_MAIN = /* glsl */ `
vec3 dimv = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
vLocal = position * dimv;
vObjN = normal;
vFacade = aFacade;
vMisc = aMisc;
vOutage = aOutage;
vDamage = aDamage;
vDim = dimv;
`;
// bends the unit box: aDeform = (top scale, lean x, lean z, twist), aDeform2.x = curved drop of the top toward -x
const DEFORM_VERT_MAIN = /* glsl */ `
{
  vec3 p = position;
  float ty = position.y;
  p.xz *= mix(1.0, aDeform.x, ty);
  float ang = aDeform.w * ty;
  float cs = cos(ang);
  float sn = sin(ang);
  p.xz = vec2(cs * p.x - sn * p.z, sn * p.x + cs * p.z);
  p.xz += aDeform.yz * ty;
  float tt = position.x + 0.5;
  p.y = ty * (1.0 - aDeform2.x * (1.0 - tt) * (1.0 - tt));
  transformed = p;
}
`;
const FACADE_FRAG_DECL = /* glsl */ `
uniform float uNight;
uniform float uHour;
uniform float uClock;
uniform float uFloorH;
uniform vec3 uSky;
varying vec3 vLocal;
varying vec3 vObjN;
varying vec4 vFacade;
varying vec4 vMisc;
varying vec3 vDim;
varying float vOutage;
varying vec2 vDamage;
varying vec3 vWorldPos;
uniform sampler2D uHoles;
uniform float uHoleW;
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
// smooth random wandering in time, 0..1: a new value is picked at every whole number of x, and it eases between them. 'id' is the window.
float drift(float x, vec3 id) {
  float i = floor(x);
  float f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(hash13(id + vec3(0.0, 0.0, i)), hash13(id + vec3(0.0, 0.0, i + 1.0)), f);
}
// after the power fails the lights of a building stutter for a few seconds (surging on and off, more and more often off) and then stay dark
float powerCut(float since, vec3 id) {
  if (since < 0.0) return 1.0;
  float span = 2.5 + 3.0 * hash13(id.zzx);
  if (since > span) return 0.0;
  float u = since / span;
  float tick = floor(since * (6.0 + 5.0 * hash13(id.yzx)));
  return step(u * 1.05, hash13(vec3(id.x, tick, id.z)));
}
// the typical share of windows lit at a time of day (hours, 0..24): almost none by day, rising to about four in ten through
// the evening, thinning fast after 11 pm to a handful until 5 am, then a few more as the day begins. Every building has its
// own habit (some busy, some dark), every window its own threshold, colour and brightness, and now and then one is switched.
float litShare(float h) {
  if (h >= 7.0 && h < 8.0) return mix(0.30, 0.03, smoothstep(7.0, 8.0, h));
  if (h >= 8.0 && h < 18.0) return 0.03;
  if (h >= 18.0 && h < 23.0) return mix(0.03, 0.44, smoothstep(18.0, 20.5, h));
  if (h >= 23.0 || h < 1.0) return mix(0.44, 0.06, smoothstep(23.0, 25.0, h < 1.0 ? h + 24.0 : h));
  if (h < 5.0) return mix(0.06, 0.03, (h - 1.0) / 4.0);
  return mix(0.03, 0.30, smoothstep(5.0, 6.8, h));
}
`;
const FACADE_FRAG_COLOR = /* glsl */ `
float wMask = 0.0;
float wLit = 0.0;
vec3 wGlow = vec3(1.0, 0.82, 0.5);
bool inner = false;
float rim = 0.0;
float edgeBand = 0.0;
float streak = 0.0;
float shatter = 0.0;
#ifdef DAMAGE
// holes blown in the building: balls with a ragged edge, taken out of the wall wherever they reach (looked up by the table of holes)
if (vDamage.y > 0.5) {
  for (int i = 0; i < 14; i++) {
    if (float(i) >= vDamage.y) break;
    float idx = vDamage.x + float(i);
    vec4 hole = texelFetch(uHoles, ivec2(int(mod(idx, uHoleW)), int(idx / uHoleW)), 0);
    vec3 dv = vWorldPos - hole.xyz;
    float ragged = 1.0 + 0.16 * sin(dv.x * 2.9 + hole.y) * sin(dv.y * 3.3 + hole.z) * sin(dv.z * 2.5 + hole.x) + 0.2 * (abs(fract((dv.x * 0.9 + dv.z * 0.8 + dv.y * 0.4) * 1.7) * 2.0 - 1.0) - 0.5);
    float reach = hole.w * ragged;
    float dist = length(dv);
    if (dist < reach) discard;
    rim = max(rim, 1.0 - smoothstep(reach, reach * 1.4, dist));
    // the broken edge is bare concrete, the windows round the hole are blown out, and soot streaks up the wall above it in tongues
    edgeBand = max(edgeBand, 1.0 - smoothstep(reach, reach + 0.5, dist));
    shatter = max(shatter, 1.0 - smoothstep(reach, reach * 2.3, dist));
    float tongue = 0.55 + 0.45 * sin(dv.x * 5.0 + dv.z * 5.0 + hole.y);
    streak = max(streak, smoothstep(reach * 0.3, reach, dv.y) * (1.0 - smoothstep(reach * 0.5, reach * 1.2, length(dv.xz))) * (1.0 - smoothstep(reach * 1.3, reach * 3.2, dv.y)) * tongue);
  }
}
// seen from inside through a hole: the plaster of the far wall in the shade, with the edge of each floor slab, a skirting board, a column here
// and there, and a glow at night (the floors, walls and furniture themselves are real boxes, drawn by the interiors)
inner = !gl_FrontFacing;
#endif
if (inner) {
  float iy = (vLocal.y - vMisc.z) / uFloorH;
  float ifr = fract(iy);
  float slabBand = max(smoothstep(0.9, 0.918, ifr), 1.0 - smoothstep(0.0, 0.02, ifr));
  float skirting = smoothstep(0.02, 0.03, ifr) * (1.0 - smoothstep(0.045, 0.06, ifr));
  float stain = 0.85 + 0.3 * hash13(floor(vWorldPos * vec3(0.9, 0.7, 0.9)));
  vec3 ic = vec3(0.5, 0.47, 0.42) * stain;
  ic = mix(ic, vec3(0.2, 0.18, 0.16), skirting * 0.8);
  ic = mix(ic, vec3(0.36, 0.35, 0.33), slabBand);
  float colm = step(0.92, fract((vWorldPos.x + vWorldPos.z) * 0.17));
  ic = mix(ic, vec3(0.34, 0.33, 0.31), colm * 0.7);
  ic += vec3(0.5, 0.32, 0.14) * 0.2 * uNight * step(0.5, hash13(vec3(floor(iy), floor(vWorldPos.x / 5.0), floor(vWorldPos.z / 5.0))));
  diffuseColor.rgb = ic;
} else {
  vec3 an = abs(vObjN);
  float kind = vFacade.x;
  float bay = vFacade.y;
  float seed = vFacade.z;
  float doorSide = vFacade.w;
  float finish = vMisc.x;
  float shabby = vMisc.y;
  float litFrac = vMisc.w;
  if (an.y < 0.5 && abs(kind - 7.0) > 0.5) {
    bool alongX = an.z > 0.5;
    float wallLen = alongX ? vDim.x : vDim.z;
    float u = (alongX ? vLocal.x : vLocal.z) + wallLen * 0.5;
    float y = vLocal.y - vMisc.z;
    float fh = uFloorH;
    float bays = max(1.0, floor(wallLen / bay + 0.5));
    float bw = wallLen / bays;
    float cu = u / bw;
    float bi = floor(cu);
    float fu = fract(cu);
    float fl = floor(y / fh);
    float fy = fract(y / fh);
    vec4 r = vec4(0.24, 0.76, 0.28, 0.80);
    if (kind > 0.5 && kind < 1.5) r = vec4(0.03, 0.97, 0.28, 0.74);
    else if (kind > 1.5 && kind < 2.5) r = vec4(0.02, 0.98, 0.06, 0.94);
    else if (kind > 2.5 && kind < 3.5) r = (fl < 0.5) ? vec4(0.06, 0.94, 0.08, 0.86) : vec4(0.24, 0.76, 0.28, 0.80);
    else if (kind > 4.5 && kind < 5.5) r = vec4(0.38, 0.62, 0.24, 0.80);
    else if (kind > 5.5 && kind < 6.5) r = vec4(0.08, 0.92, 0.62, 0.90);
    else if (kind > 7.5 && kind < 8.5) r = vec4(0.10, 0.90, 0.02, 0.98);
    else if (kind > 8.5 && kind < 9.5) r = vec4(0.26, 0.74, 0.16, 0.86);
    else if (kind > 9.5) r = vec4(0.14, 0.86, 0.20, 0.80);
    bool front = alongX && doorSide != 0.0 && sign(vObjN.z) == doorSide;
    float du = u - wallLen * 0.5;
    bool ready = finish > 0.85 && y > 0.0;
    bool inDoor = front && abs(du) < 0.85 && y > 0.0 && y < 2.45 && finish > 0.85;
    bool win = ready && fu > r.x && fu < r.y && fy > r.z && fy < r.w;
    if (win && kind > 8.5 && kind < 9.5) {
      float hw = (r.y - r.x) * 0.5;
      float spring = r.w - hw * bw / fh;
      if (fy > spring) {
        float adx = (fu - 0.5) / hw;
        float ady = (fy - spring) / (r.w - spring);
        if (adx * adx + ady * ady > 1.0) win = false;
      }
    }
    if (front && fl < 0.5 && abs(du) < bw * 0.55) win = false;
    bool frame = win && (fu < r.x + 0.06 || fu > r.y - 0.06 || fy < r.z + 0.05 || fy > r.w - 0.05);
    bool mull = false;
    if (win && kind > 1.5 && kind < 2.5) mull = fract(cu * 2.0) < 0.05 || abs(fy - 0.5) < 0.02;
    vec3 base = diffuseColor.rgb;
    vec3 wall = base;
    if (kind > 4.5 && kind < 5.5) {
      float course = fract(y / 0.55);
      float stag = mod(floor(y / 0.55), 2.0) * 0.5;
      float joint = fract(u / 1.1 + stag);
      if (course < 0.05 || joint < 0.03) wall *= 0.82;
      wall *= 0.92 + 0.16 * hash13(vec3(floor(u / 1.1 + stag), floor(y / 0.55), seed));
    } else if (kind < 1.5 && fy < 0.06 && y > 0.5) {
      wall *= 0.86;
    }
    // glass-dominated facades take the block's colour for their glass and show light piers/spandrels
    float glassTint = (kind > 0.5 && kind < 1.5) ? 0.6 : (kind > 1.5 && kind < 2.5) ? 0.9 : (kind > 7.5 && kind < 8.5) ? 0.92 : 0.0;
    if (glassTint > 0.6) wall = mix(wall, vec3(0.87, 0.9, 0.94), 0.55);
    float rnd = hash13(vec3(bi, fl, seed * 37.0 + an.z * 5.0 + vObjN.x * 3.0));
    vec3 glass = mix(vec3(0.10, 0.16, 0.24), uSky * 0.6, 0.35);
    glass = mix(glass, base * 1.12, glassTint) * (1.0 - 0.5 * uNight);
    diffuseColor.rgb = wall;
    if (win) {
      if (frame || mull) diffuseColor.rgb = glassTint > 0.6 ? vec3(0.8, 0.84, 0.9) : mix(wall * 0.55, vec3(0.9), 0.15);
      else {
        diffuseColor.rgb = glass;
        wMask = 1.0;
        float habit = 0.7 + 0.4 * hash13(vec3(seed * 13.0, 3.1, 7.7));
        float share = litShare(uHour) * habit * clamp(litFrac / 0.62, 0.3, 1.2);
        // every window has its own slow rhythm, on the wall clock (not the game's hour): it wanders on a time of its own,
        // from half a minute to several, so over a minute or two some go dark and others light up, one here, one there,
        // and never together. The time of day only sets how many of them want to be lit.
        vec3 id = vec3(bi + 11.0, fl + 5.0, seed * 91.0 + an.z * 3.0 + vObjN.x * 2.0);
        float period = 25.0 * pow(10.0, hash13(id.zyx + 4.0));
        float mood = drift(uClock / period + hash13(id.yxz) * 50.0, id);
        float want = share * clamp(1.0 + (mood - 0.5) * 2.6, 0.0, 2.2);
        float on = smoothstep(rnd, rnd + 0.02 + 0.1 * share, want);
        float cr = hash13(vec3(bi * 3.7, fl * 1.3, seed * 57.0 + an.z));
        float br = (0.6 + 0.7 * hash13(vec3(fl * 5.1, bi * 2.3, seed * 29.0))) * (0.9 + 0.2 * drift(uClock / (90.0 * period) + cr * 9.0, id.yzx));
        // warm lamp light, soft white, cool white; now and then a television, whose blue glow wavers gently
        vec3 tint = cr < 0.46 ? vec3(1.0, 0.80, 0.46) : cr < 0.68 ? vec3(1.0, 0.95, 0.86) : cr < 0.9 ? vec3(0.86, 0.92, 1.0) : vec3(0.45, 0.62, 1.0) * (0.86 + 0.2 * drift(uClock * 0.7 + cr * 40.0, id.zxy));
        // the power: a damaged building flickers and goes dark (see powerCut), and so does one that is run down or burnt
        float power = vOutage > 0.0 ? powerCut(uClock - vOutage - 0.6 * hash13(id.xzy), vec3(seed * 13.0, 0.0, seed * 7.0)) : 1.0;
        wLit = on * power;
        wGlow = tint * br;
        if (shatter > 0.0 && shatter + 0.12 > rnd) {
          diffuseColor.rgb = vec3(0.03, 0.03, 0.035);
          wMask = 0.0;
          wLit = 0.0;
        }
      }
    }
    if (inDoor) {
      bool dframe = abs(du) > 0.72 || y > 2.25;
      diffuseColor.rgb = dframe ? vec3(0.85) : vec3(0.26, 0.17, 0.11);
      wMask = 0.0;
      wLit = 0.0;
    }
    diffuseColor.rgb *= 1.0 - 0.25 * shabby;
  } else if (an.y > 0.5 && vObjN.y > 0.0) {
    diffuseColor.rgb *= 0.9;
  }
}
// round a hole: concrete at the broken edge, soot above it, scorching, and no lit windows
if (!inner) {
  float grit = 0.75 + 0.5 * hash13(floor(vWorldPos * 6.0));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.52, 0.5, 0.47) * grit, edgeBand * 0.85);
  diffuseColor.rgb *= 1.0 - 0.55 * streak;
  wLit *= 1.0 - streak;
}
diffuseColor.rgb *= 1.0 - 0.72 * rim;
wLit *= 1.0 - rim;
`;

interface Block {
  cx: number;
  cz: number;
  w: number;
  d: number;
  /** Height range in metres above the building's floor level (ground floor at 0). */
  y0: number;
  y1: number;
  /** Carries the style's roof (other blocks get a flat ledge). */
  crown: boolean;
  door: boolean;
}

interface BoxSpec {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  rotY: number;
  tilt?: number;
  color: THREE.Color;
  kind: number;
  bay: number;
  seed: number;
  doorSide: number;
  finish: number;
  shabby: number;
  offset: number;
  lit?: number;
  /** Present when the block bends (taper, lean, twist, curved top): drawn with the deformable tower mesh. */
  deform?: { taper: number; lx: number; lz: number; twist: number; sail: number };
}

/** What the view needs from the simulation, so a gallery can feed it hand-made buildings. */
export interface BuildingSource {
  buildings: readonly Building[];
  version: number;
  styleOf(b: Building): BuildingStyle;
  city: { lots: readonly { side: 1 | -1; w?: number; d?: number }[] };
}

const roofHeight = (kind: RoofKind, w: number, d: number) => {
  const short = Math.min(w, d);
  return kind === 'flat' ? 0.6 : kind === 'gable' ? 0.45 * short : kind === 'pyramid' ? 0.5 * short : kind === 'dome' ? 0.45 * short : 1.6 * short;
};

/**
 * Draws every building as instanced parts: facade boxes (one to sixteen blocks per building depending on its shape or
 * design), bendable tower blocks, roofs (flat cap / gable / pyramid / spire / dome), extras (chimneys, antennas, rooftop
 * units, awnings, porches), round pods, balconies, parks, and a scaffold cage during construction.
 * Construction is animated: foundation, body rising, roof last; upgrades grow floor by floor.
 *
 * ponytail: rewrites all instance data whenever anything is under construction; fine to a few thousand buildings,
 * upgrade path is per-building dirty ranges.
 */
export class BuildingsView {
  readonly group = new THREE.Group();
  /** A material that draws windows, doors and lit night windows on a box from its size (for the wrecks of buildings, which look like what fell). */
  readonly makeFacade: (deform: boolean) => THREE.MeshStandardMaterial;
  private readonly box: THREE.InstancedMesh;
  private readonly tower: THREE.InstancedMesh;
  /** The same two, for the blocks of buildings that have holes in them. */
  private readonly boxD: THREE.InstancedMesh;
  private readonly towerD: THREE.InstancedMesh;
  private readonly gable: THREE.InstancedMesh;
  private readonly pyramid: THREE.InstancedMesh;
  private readonly spire: THREE.InstancedMesh;
  private readonly dome: THREE.InstancedMesh;
  private readonly disc: THREE.InstancedMesh;
  private readonly scaffold: THREE.InstancedMesh;
  private readonly beacon: THREE.InstancedMesh;
  /** Puffs of dust round a construction site (translucent). */
  private readonly dust: THREE.InstancedMesh;
  private readonly all: THREE.InstancedMesh[];
  private readonly attrs: Record<'box' | 'tower' | 'boxD' | 'towerD', Record<'facade' | 'misc' | 'outage' | 'damage' | 'd1' | 'd2', THREE.InstancedBufferAttribute | null>>;
  /** Every hole in the city (x, y, z, radius a texel each), looked up by the facade shader from where a block's holes start. */
  private readonly holeData = new Float32Array(MAX_HOLES * 4);
  private readonly uHoles: { value: THREE.DataTexture };
  private readonly uHoleW = { value: HOLE_TEX };
  private holeUsed = 0;
  /** Where the holes of the building being placed start in the table, and how many (0 = none). */
  private dmgStart = 0;
  private dmgCount = 0;
  private readonly props: PropSet;
  private readonly designs: Record<string, DesignConfig>;
  private readonly counts = new Map<THREE.InstancedMesh, number>();
  private readonly colors = new Map<string, THREE.Color>();
  private readonly uNight = { value: 0 };
  /** The hour of the game clock (0..24) that the windows' light schedule runs on. */
  private readonly uHour = { value: 12 };
  /** Wall-clock seconds (and a hundred, so that 0 can mean 'never'), which the windows' slow comings and goings and a television's glow run on. */
  private readonly uClock = { value: 100 };
  /** When (on that clock) each damaged or burnt building lost its power; a building that was already dark when the view first drew it is long out. */
  private readonly outages = new Map<number, number>();
  private outage = 0;
  private drawn = false;
  private readonly led: THREE.InstancedMesh;
  private readonly uSky = { value: new THREE.Color('#9cc7ee') };
  private readonly uFloorH: { value: number };
  private readonly floorHeight: number;
  private lastVersion = -1;
  private animating = false;
  /** Instance counts right after the finished buildings were drawn: what is under construction is redrawn after that every frame. */
  private readonly staticCounts = new Map<THREE.InstancedMesh, number>();
  private propMark: Map<string, number> = new Map();
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly q2 = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private readonly c2 = new THREE.Color();

  constructor(theme: Theme) {
    this.floorHeight = theme.buildings.floorHeight;
    this.uFloorH = { value: this.floorHeight };
    this.designs = theme.designs;
    const make = (geo: THREE.BufferGeometry, cap: number, material: THREE.Material) => {
      const mesh = new THREE.InstancedMesh(geo, material, cap);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false; // instances move around; the base geometry's bounds mean nothing
      this.group.add(mesh);
      return mesh;
    };
    const plain = (vertexColors: boolean) => new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, vertexColors, side: THREE.DoubleSide });

    const facadeMaterial = (deform: boolean, damaged = false) => {
      const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, vertexColors: true, flatShading: deform, side: damaged ? THREE.DoubleSide : THREE.FrontSide });
      if (damaged) mat.defines = { ...mat.defines, DAMAGE: '' };
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uHoles = this.uHoles;
        shader.uniforms.uHoleW = this.uHoleW;
        shader.uniforms.uNight = this.uNight;
        shader.uniforms.uHour = this.uHour;
        shader.uniforms.uClock = this.uClock;
        shader.uniforms.uFloorH = this.uFloorH;
        shader.uniforms.uSky = this.uSky;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `#include <common>\n${FACADE_VERT_DECL}${deform ? DEFORM_VERT_DECL : ''}`)
          .replace('#include <begin_vertex>', `#include <begin_vertex>\n${FACADE_VERT_MAIN}${deform ? DEFORM_VERT_MAIN : ''}`)
          .replace('#include <project_vertex>', '#include <project_vertex>\n#ifdef DAMAGE\nvWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;\n#endif');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>\n${FACADE_FRAG_DECL}`)
          .replace('#include <color_fragment>', `#include <color_fragment>\n${FACADE_FRAG_COLOR}`)
          .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.12, wMask);')
          .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 0.12, wMask);')
          .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += wGlow * wLit * mix(0.3, 1.0, uNight) * 0.9;');
      };
      mat.customProgramCacheKey = () => `godtown-facade-${deform ? 'tower' : 'box'}-${damaged ? 'hole' : 'plain'}-v9`;
      return mat;
    };

    const holeTex = new THREE.DataTexture(this.holeData, HOLE_TEX, HOLE_TEX, THREE.RGBAFormat, THREE.FloatType);
    holeTex.minFilter = holeTex.magFilter = THREE.NearestFilter;
    holeTex.needsUpdate = true;
    this.uHoles = { value: holeTex };
    this.makeFacade = facadeMaterial;
    const boxGeo = boxGeometry(CAP_BOX);
    const towerGeo = boxGeometry(CAP_TOWER, [6, 8, 6], true);
    const boxDGeo = boxGeometry(CAP_BOX_DAMAGED);
    const towerDGeo = boxGeometry(CAP_TOWER_DAMAGED, [6, 8, 6], true);
    const get = (g: THREE.BufferGeometry, name: string) => g.getAttribute(name) as THREE.InstancedBufferAttribute;
    this.attrs = {
      box: { facade: get(boxGeo, 'aFacade'), misc: get(boxGeo, 'aMisc'), outage: get(boxGeo, 'aOutage'), damage: null, d1: null, d2: null },
      tower: { facade: get(towerGeo, 'aFacade'), misc: get(towerGeo, 'aMisc'), outage: get(towerGeo, 'aOutage'), damage: null, d1: get(towerGeo, 'aDeform'), d2: get(towerGeo, 'aDeform2') },
      boxD: { facade: get(boxDGeo, 'aFacade'), misc: get(boxDGeo, 'aMisc'), outage: get(boxDGeo, 'aOutage'), damage: get(boxDGeo, 'aDamage'), d1: null, d2: null },
      towerD: { facade: get(towerDGeo, 'aFacade'), misc: get(towerDGeo, 'aMisc'), outage: get(towerDGeo, 'aOutage'), damage: get(towerDGeo, 'aDamage'), d1: get(towerDGeo, 'aDeform'), d2: get(towerDGeo, 'aDeform2') },
    };
    this.box = make(boxGeo, CAP_BOX, facadeMaterial(false));
    this.tower = make(towerGeo, CAP_TOWER, facadeMaterial(true));
    this.boxD = make(boxDGeo, CAP_BOX_DAMAGED, facadeMaterial(false, true));
    this.towerD = make(towerDGeo, CAP_TOWER_DAMAGED, facadeMaterial(true, true));
    this.gable = make(gableGeometry(), CAP_ROOF, plain(false));
    this.pyramid = make(new THREE.ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4).translate(0, 0.5, 0), CAP_ROOF, plain(false));
    this.spire = make(new THREE.ConeGeometry(0.5, 1, 8).translate(0, 0.5, 0), CAP_ROOF, plain(false));
    this.dome = make(new THREE.SphereGeometry(0.5, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), CAP_ROOF, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.3, metalness: 0.25 }));
    this.disc = make(new THREE.CylinderGeometry(0.5, 0.5, 1, 20).translate(0, 0.5, 0), CAP_ROOF, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.35, metalness: 0.25 }));
    this.scaffold = make(scaffoldGeometry(), CAP_SCAFFOLD, plain(false));
    this.led = make(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), 8000, new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }));
    this.beacon = make(new THREE.SphereGeometry(1, 10, 8), 8, new THREE.MeshBasicMaterial({ color: '#ff3524' }));
    this.beacon.visible = false;
    this.dust = make(new THREE.IcosahedronGeometry(1, 1), 400, new THREE.MeshBasicMaterial({ color: '#d9cdb6', transparent: true, opacity: 0.3, depthWrite: false }));
    this.dust.renderOrder = 5;
    this.all = [this.box, this.tower, this.boxD, this.towerD, this.gable, this.pyramid, this.spire, this.dome, this.disc, this.scaffold, this.beacon, this.led, this.dust];
    this.props = new PropSet(
      {
        treeRound: { geo: propGeometry.treeRound() },
        bench: { geo: propGeometry.bench() },
        fountain: { geo: propGeometry.fountain() },
        planter: { geo: propGeometry.planter() },
        worker: { geo: propGeometry.worker() },
        excavator: { geo: propGeometry.excavator() },
        bulldozer: { geo: propGeometry.bulldozer() },
        dumptruck: { geo: propGeometry.dumptruck() },
        mixer: { geo: propGeometry.mixer() },
        dirtPile: { geo: propGeometry.dirtPile() },
        beams: { geo: propGeometry.beams() },
        bricks: { geo: propGeometry.bricks() },
      },
      6000,
    );
    this.group.add(this.props.group);
  }

  /** 0 = day, 1 = full night: lights the windows. */
  setNight(n: number): void {
    this.uNight.value = n;
    (this.led.material as THREE.MeshBasicMaterial).color.setScalar(0.14 + 0.86 * n); // LED outlines: dim by day, glowing at night
  }

  /** The game clock's hour (0..24), which decides how many windows are lit. */
  setHour(h: number): void {
    this.uHour.value = h;
  }

  /** The red aircraft-warning light on top of a landmark tower blinks at night (`nowMs` is a wall clock). */
  update(nowMs: number): void {
    this.uClock.value = nowMs / 1000 + 100;
    this.beacon.visible = this.uNight.value > 0.4 && Math.floor(nowMs / 900) % 2 === 0;
  }

  /** The clock the windows run on (seconds): pieces of fallen buildings are given the time their power went by it. */
  get clock(): number {
    return this.uClock.value;
  }

  /** Sky colour reflected in windows. */
  setSky(color: THREE.Color): void {
    this.uSky.value.copy(color);
  }

  /**
   * Redraws when buildings changed; otherwise only the construction sites are redrawn, every frame, after the finished
   * buildings (whose instances stay as they were and are not re-uploaded).
   */
  sync(source: BuildingSource, nowMs = 0): void {
    const rebuild = source.version !== this.lastVersion;
    if (!rebuild && !this.animating) return;
    if (rebuild) {
      this.lastVersion = source.version;
      this.holeUsed = 0;
      for (const mesh of this.all) this.counts.set(mesh, 0);
      this.props.begin();
      for (const b of source.buildings) if (b.state !== 'building') this.place(source, b, nowMs);
      for (const mesh of this.all) this.staticCounts.set(mesh, this.counts.get(mesh)!);
      this.propMark = this.props.mark();
      this.holeData.fill(0, this.holeUsed * 4);
      this.uHoles.value.needsUpdate = true;
      this.drawn = true;
    } else {
      for (const mesh of this.all) this.counts.set(mesh, this.staticCounts.get(mesh)!);
      this.props.rewind(this.propMark);
    }
    this.animating = false;
    for (const b of source.buildings) if (b.state === 'building') this.place(source, b, nowMs);
    for (const mesh of this.all) {
      mesh.count = this.counts.get(mesh)!;
      const from = rebuild ? -1 : this.staticCounts.get(mesh)!;
      const perInstance: THREE.BufferAttribute[] = [mesh.instanceMatrix, mesh.instanceColor!];
      const own = mesh === this.box ? this.attrs.box : mesh === this.tower ? this.attrs.tower : mesh === this.boxD ? this.attrs.boxD : mesh === this.towerD ? this.attrs.towerD : null;
      if (own) for (const a of Object.values(own)) if (a) perInstance.push(a);
      for (const a of perInstance) {
        a.clearUpdateRanges();
        if (from >= 0) {
          if (mesh.count <= from) continue;
          a.addUpdateRange(from * a.itemSize, (mesh.count - from) * a.itemSize);
        }
        a.needsUpdate = true;
      }
    }
    this.props.end(rebuild ? undefined : this.propMark);
  }

  dispose(): void {
    for (const mesh of this.all) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
    this.props.dispose();
  }

  /**
   * When the power failed in a building: 0 while it is on. A building that is damaged (cracked by falling debris, charred by a fire)
   * or run down to ruin loses it, and the time is noted when the view first sees it so its lights flicker and go out then (see
   * `powerCut` in the shader); one that was already dark when the city was first drawn has been out for a long while.
   */
  private powerOf(b: Building, burnt: number): number {
    if (b.condition >= DARK_BELOW && burnt < 0.05) {
      this.outages.delete(b.id);
      return 0;
    }
    let at = this.outages.get(b.id);
    if (at === undefined) {
      at = this.drawn ? this.uClock.value : 1;
      this.outages.set(b.id, at);
    }
    return at;
  }

  /** Puts a building's holes in the table, for the blocks placed next to read (a building under construction shows none). */
  private holesOf(b: Building, building: boolean): void {
    this.dmgCount = 0;
    const dents = b.dents;
    if (building || !dents?.length) return;
    const n = Math.min(dents.length, HOLES_PER_BUILDING);
    if (this.holeUsed + n > MAX_HOLES) return;
    this.dmgStart = this.holeUsed;
    for (let i = 0; i < n; i++) {
      const o = (this.holeUsed + i) * 4;
      this.holeData[o] = dents[i].x;
      this.holeData[o + 1] = dents[i].y;
      this.holeData[o + 2] = dents[i].z;
      this.holeData[o + 3] = dents[i].r;
    }
    this.holeUsed += n;
    this.dmgCount = n;
  }

  private color(hex: string): THREE.Color {
    let c = this.colors.get(hex);
    if (!c) this.colors.set(hex, (c = new THREE.Color(hex)));
    return c;
  }

  /** Adds an instance to a mesh without facade attributes (roofs, pods, scaffold). */
  private add(mesh: THREE.InstancedMesh, x: number, y: number, z: number, sx: number, sy: number, sz: number, rotY: number, color: THREE.Color): void {
    const i = this.counts.get(mesh)!;
    if (i >= mesh.instanceMatrix.count) return;
    this.m.compose(this.p.set(x, y, z), this.q.setFromAxisAngle(UP, rotY), this.s.set(sx, sy, sz));
    mesh.setMatrixAt(i, this.m);
    mesh.setColorAt(i, color);
    this.counts.set(mesh, i + 1);
  }

  /** Adds a facade block: a plain box, or a bendable tower block when `deform` is set. */
  private emit(s: BoxSpec): void {
    const hole = this.dmgCount > 0;
    const which = s.deform ? (hole ? 'towerD' : 'tower') : hole ? 'boxD' : 'box';
    const mesh = this[which];
    const set = this.attrs[which];
    const i = this.counts.get(mesh)!;
    if (i >= mesh.instanceMatrix.count || s.sy < 0.02) return;
    this.q.setFromAxisAngle(UP, s.rotY);
    if (s.tilt) this.q.multiply(this.q2.setFromAxisAngle(RIGHT, s.tilt));
    this.m.compose(this.p.set(s.x, s.y, s.z), this.q, this.s.set(s.sx, s.sy, s.sz));
    mesh.setMatrixAt(i, this.m);
    mesh.setColorAt(i, s.color);
    set.facade!.setXYZW(i, s.kind, s.bay, s.seed, s.doorSide);
    set.misc!.setXYZW(i, s.finish, s.shabby, s.offset, s.lit ?? 0.62);
    set.outage!.setX(i, this.outage);
    if (hole) set.damage!.setXY(i, this.dmgStart, this.dmgCount);
    if (s.deform) {
      set.d1!.setXYZW(i, s.deform.taper, s.deform.lx, s.deform.lz, s.deform.twist);
      set.d2!.setXYZW(i, s.deform.sail, 0, 0, 0);
    }
    this.counts.set(mesh, i + 1);
  }

  private addBox(
    x: number, y: number, z: number, sx: number, sy: number, sz: number, rotY: number, color: THREE.Color,
    kind: number, bay: number, seed: number, doorSide: number, finish: number, shabby: number, offset: number, tilt = 0,
  ): void {
    this.emit({ x, y, z, sx, sy, sz, rotY, tilt, color, kind, bay, seed, doorSide, finish, shabby, offset });
  }

  /** Plain (window-less) box in a building's local frame, e.g. chimneys, rooftop units, steps. */
  private extraBox(b: Building, lx: number, lz: number, y: number, sx: number, sy: number, sz: number, color: THREE.Color, tilt = 0): void {
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    this.addBox(b.x + lx * c - lz * s, y, b.z + lx * s + lz * c, sx, sy, sz, -b.angle, color, PLAIN, 3, 0, 0, 1, 0, 0, tilt);
  }

  private blocks(style: BuildingStyle, b: Building, floors: number, doorSide: number): Block[] {
    return shapeBlocks(style.shape, b.w, b.d, floors, this.floorHeight, doorSide);
  }

  private place(g: BuildingSource, b: Building, nowMs = 0): void {
    const style = g.styleOf(b);
    const building = b.state === 'building';
    if (building) this.animating = true;
    const seed = hash01(b.id);
    if (style.shape === 'park') {
      this.park(b, building && b.fresh ? b.progress : 1);
      return;
    }
    const fh = this.floorHeight;
    const lot = g.city.lots[b.lot];
    const doorSide = -lot.side; // the road is on the lot's -side, i.e. the front face has this local-z normal sign
    if (!building) this.fences(b, style, lot, doorSide);

    let floors = b.floors;
    let frameFloors = floors;
    let roofScale = 1;
    let finish = 1;
    if (building) {
      const p = b.progress;
      if (b.fresh) {
        // clearing, foundation, then the frame goes up ahead of the walls and windows, then the roof and finishing
        floors = b.targetFloors * smooth(0.34, 0.92, p);
        frameFloors = b.targetFloors * smooth(0.2, 0.78, p);
        roofScale = smooth(0.9, 1, p);
        finish = smooth(0.4, 0.97, p);
      } else {
        floors = b.floors + (b.targetFloors - b.floors) * smooth(0.28, 0.95, p);
        frameFloors = b.floors + (b.targetFloors - b.floors) * smooth(0.05, 0.72, p);
      }
      frameFloors = Math.max(frameFloors, floors);
    }
    const foundationOnly = building && b.fresh && floors < 0.05;
    const y0abs = b.baseY - 0.3;
    const c = Math.cos(b.angle);
    const sn = Math.sin(b.angle);
    const rot = -b.angle;
    const burnt = b.burnt ?? 0;
    const shabby = Math.max(Math.min(1, Math.max(0, (0.6 - b.condition) / 0.5)) * 0.75, burnt * 0.8); // (a charred building has no lit windows)
    this.outage = building ? 0 : this.powerOf(b, burnt);
    this.holesOf(b, building);

    const design = !foundationOnly && style.design ? this.designs[style.design] : undefined;
    if (design) {
      this.placeDesign(b, style, design, floors * fh, doorSide, { seed, finish, roofScale, shabby, building, burnt });
      if (building) this.site(b, lot, doorSide, floors, frameFloors, nowMs);
      return;
    }

    const wall = this.c.copy(this.color(b.wall));
    if (building && b.fresh) wall.copy(CONCRETE).lerp(this.color(b.wall), smooth(0.5, 1, b.progress));
    wall.lerp(GRIME, shabby).lerp(SOOT, burnt * 0.6);
    const roofColor = this.c2.copy(this.color(b.roof)).lerp(GRIME, shabby).lerp(SOOT, burnt * 0.6);

    const slab = 0.08 + 0.9 * smooth(0.08, 0.22, b.progress); // the foundation slab is poured
    const blocks: Block[] = foundationOnly ? [{ cx: 0, cz: 0, w: b.w, d: b.d, y0: 0, y1: slab, crown: true, door: false }] : this.blocks(style, b, floors, doorSide);
    let topY = b.groundY;
    let crown: Block = blocks[0];
    for (const blk of blocks) {
      const bottom = blk.y0 === 0 ? y0abs : b.groundY + blk.y0;
      const top = b.groundY + Math.max(blk.y1, 0.05);
      const wx = b.x + blk.cx * c - blk.cz * sn;
      const wz = b.z + blk.cx * sn + blk.cz * c;
      this.addBox(wx, bottom, wz, blk.w, top - bottom, blk.d, rot, wall, FACADE_INDEX[style.facade], style.bay, seed, blk.door ? doorSide : 0, finish, shabby, blk.y0 === 0 ? b.groundY - bottom : 0);
      if (top > topY) topY = top;
      if (blk.crown && (crown === blocks[0] || blk.y1 >= crown.y1)) crown = blk;
      if (roofScale > 0.02 && !foundationOnly) this.roof(blk.crown ? style.roof : 'flat', wx, wz, top, blk.w, blk.d, roofScale, rot, roofColor);
    }

    if (finish > 0.95 && !foundationOnly) {
      this.extras(b, style, blocks, crown, topY, seed, doorSide);
      if ((crown.crown ? style.roof : 'flat') === 'flat') {
        this.rooftop(b, crown.cx, crown.cz, crown.w, crown.d, topY, Math.round((topY - b.groundY) / fh), 0);
        if (!building) this.leds(b, crown.cx, crown.cz, crown.w, crown.d, crown.y0 === 0 ? y0abs : b.groundY + crown.y0, b.groundY + crown.y1, false);
      }
    }

    if (building) this.site(b, lot, doorSide, floors, frameFloors, nowMs);
  }

  /**
   * A construction site, staged by progress. A new building starts as cleared ground with a fence, a bulldozer and an
   * excavator kicking up dust; then the foundation is dug and poured (a mixer truck at the gate); then the frame climbs
   * (columns and floor slabs, a tower crane swinging loads, piles of steel) with the walls and windows following it up
   * from the bottom under a scaffold cage; last the crane, cage and fence come down. Workers in hi-vis walk the site
   * throughout. An extension to an existing building gets the crane, the scaffold and the frame for the new floors only.
   */
  private site(b: Building, lot: { w?: number; d?: number }, doorSide: number, floors: number, frameFloors: number, nowMs: number): void {
    const fh = this.floorHeight;
    const p = b.progress;
    const fresh = b.fresh;
    const t = nowMs / 1000;
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    const rot = -b.angle;
    const at = (lx: number, lz: number): [number, number] => [b.x + lx * c - lz * s, b.z + lx * s + lz * c];
    const y0abs = b.baseY - 0.3;
    const cladTop = b.groundY + floors * fh;
    const frameTop = b.groundY + frameFloors * fh;
    const tall = b.targetFloors >= 8;
    const fw = Math.min((lot.w ?? b.w + 8) - 1, b.w + 8);
    const fd = Math.min((lot.d ?? b.d + 8) - 1, b.d + 8);
    const plain = (x: number, y: number, z: number, sx: number, sy: number, sz: number, rotY: number, color: THREE.Color, tilt = 0) =>
      this.addBox(x, y, z, sx, sy, sz, rotY, color, PLAIN, 3, 0, 0, 1, 0, 0, tilt);

    if (fresh && p < 0.97) {
      // the ground: bare earth while it is dug, gravel once the building is going up; a fence round it with a gate on the street
      const tint = this.c.copy(DIRT).lerp(GRAVEL, smooth(0.25, 0.6, p));
      this.extraBox(b, 0, 0, b.groundY - 0.06, fw, 0.14, fd, tint);
      const front = doorSide * (fd / 2);
      const gate = 2.6;
      const side = fw / 2 - gate;
      this.extraBox(b, 0, -front, b.groundY, fw, 2.2, 0.12, SITE_FENCE);
      this.extraBox(b, fw / 2, 0, b.groundY, 0.12, 2.2, fd, SITE_FENCE);
      this.extraBox(b, -fw / 2, 0, b.groundY, 0.12, 2.2, fd, SITE_FENCE);
      if (side > 1) {
        this.extraBox(b, gate + side / 2, front, b.groundY, side, 2.2, 0.12, SITE_FENCE);
        this.extraBox(b, -gate - side / 2, front, b.groundY, side, 2.2, 0.12, SITE_FENCE);
      }
    }

    // the frame: floor slabs and columns climbing above the finished walls
    if (frameFloors > floors + 0.3) {
      const lo = Math.max(y0abs, cladTop - fh * 0.5);
      const steel = b.targetFloors >= 12 && hash01(b.id, 33) < 0.65;
      const col = steel ? FRAME_STEEL : FRAME_CONCRETE;
      const cx = b.w / 2 - 0.7;
      const cz = b.d / 2 - 0.7;
      const posts: [number, number][] = [[-cx, -cz], [cx, -cz], [-cx, cz], [cx, cz]];
      if (b.w > 18) posts.push([0, -cz], [0, cz]);
      if (b.d > 18) posts.push([-cx, 0], [cx, 0]);
      for (const [lx, lz] of posts) this.extraBox(b, lx, lz, lo, 0.8, frameTop - lo, 0.8, col);
      this.extraBox(b, 0, 0, lo, b.w * 0.22, frameTop - lo + 2.4, b.d * 0.22, FRAME_CONCRETE); // the lift core rises ahead of everything
      const first = Math.max(1, Math.ceil(floors));
      const last = Math.floor(frameFloors);
      const step = Math.max(1, Math.ceil((last - first + 1) / 9));
      for (let k = first; k <= last; k += step) this.extraBox(b, 0, 0, b.groundY + k * fh, b.w * 0.97, 0.38, b.d * 0.97, SLAB_CONCRETE);
    }

    // the scaffold cage round the walls and frame, taken down at the end
    const cage = (frameTop - y0abs + 2.5) * (fresh ? 1 - smooth(0.93, 1, p) : 1 - smooth(0.9, 1, p));
    if (cage > 3) this.add(this.scaffold, b.x, y0abs, b.z, b.w * 1.08, cage, b.d * 1.08, rot, SCAFFOLD);

    // a tower crane for anything tall: it climbs with the frame and swings loads from the yard to the top
    if ((fresh && tall && p > 0.14 && p < 0.94) || (!fresh && b.targetFloors >= 12 && p < 0.9)) {
      const [mx, mz] = at(-b.w / 2 - 2.4, -doorSide * (b.d / 2 + 2.4));
      const top = Math.max(frameTop, b.groundY + 8) + 11;
      plain(mx, b.groundY, mz, 1.3, top - b.groundY, 1.3, rot, CRANE);
      const len = Math.max(b.w, b.d) * 0.9 + 18;
      const theta = hash01(b.id, 7) * 6.28 + t * 0.12;
      const dx = Math.cos(theta);
      const dz = Math.sin(theta);
      plain(mx + dx * len * 0.25, top, mz + dz * len * 0.25, len, 0.95, 0.95, -theta, CRANE); // jib and counter-jib
      plain(mx - dx * len * 0.2, top - 1.8, mz - dz * len * 0.2, 2.6, 2.0, 2.6, rot, CRANE_WEIGHT); // counterweight
      plain(mx - dz * 1.5, top - 2.0, mz + dx * 1.5, 2.0, 2.0, 1.8, -theta, CRANE); // operator's cab
      plain(mx, top, mz, 0.7, 4.0, 0.7, rot, CRANE); // the tip of the tower
      const phase = hash01(b.id, 9) * 6.28;
      const reach = len * (0.3 + 0.32 * (0.5 + 0.5 * Math.sin(t * 0.35 + phase)));
      const hx = mx + dx * reach;
      const hz = mz + dz * reach;
      const drop = Math.min(top - b.groundY - 3, 5 + (top - b.groundY) * (0.25 + 0.3 * (0.5 + 0.5 * Math.sin(t * 0.5 + phase * 2))));
      plain(hx, top - 0.9 - drop, hz, 0.14, drop, 0.14, rot, CRANE_WEIGHT); // the cable
      plain(hx, top - 1.5 - drop, hz, 0.8, 0.9, 0.8, rot, CRANE_WEIGHT); // the hook block
      if (Math.sin(t * 0.5 + phase * 2 + 1.2) > -0.2) plain(hx, top - 2.6 - drop, hz, 2.6, 1.1, 1.5, -theta, CRANE_LOAD); // a bundle of steel
    }

    // machines, by stage
    const goes = (rx: number, rz: number, speed: number, phase: number): [number, number, number] => {
      const a = phase + t * speed;
      const [wx, wz] = at(Math.cos(a) * rx, Math.sin(a) * rz);
      const vx = -Math.sin(a) * rx * Math.sign(speed);
      const vz = Math.cos(a) * rz * Math.sign(speed);
      return [wx, wz, Math.atan2(vx * s + vz * c, vx * c - vz * s)];
    };
    if (fresh) {
      const ph = hash01(b.id, 11) * 6.28;
      const rx = Math.max(3, fw * 0.3);
      const rz = Math.max(3, fd * 0.3);
      if (p < 0.3) {
        const [x, z, h] = goes(rx, rz, 0.16, ph);
        this.props.add('excavator', x, b.groundY, z, -h, 1);
      }
      if (p < 0.14) {
        const [x, z, h] = goes(rx * 1.35, rz * 1.35, -0.13, ph + 2.1);
        this.props.add('bulldozer', x, b.groundY, z, -h, 1);
      }
      if (p < 0.2) {
        const [x, z] = at(fw * 0.22, doorSide * (fd / 2 - 3.2));
        this.props.add('dumptruck', x, b.groundY, z, -b.angle + (doorSide > 0 ? Math.PI : 0), 0.9);
      }
      if (p > 0.1 && p < 0.34) {
        const [x, z] = at(-fw * 0.22, doorSide * (fd / 2 - 3.4));
        this.props.add('mixer', x, b.groundY, z, -b.angle + (doorSide > 0 ? 0 : Math.PI), 0.9);
      }
      if (p < 0.3) {
        const [x, z] = at(-fw * 0.3, -doorSide * (fd / 2 - 2.6));
        this.props.add('dirtPile', x, b.groundY, z, hash01(b.id, 13) * 6, 1.1 * (1 - smooth(0.12, 0.3, p)) + 0.05);
      }
      if (p > 0.2 && p < 0.9) {
        const [x, z] = at(fw * 0.28, -doorSide * (fd / 2 - 2.2));
        this.props.add('beams', x, b.groundY, z, -b.angle, 1);
      }
      if (p > 0.4 && p < 0.92) {
        const [x, z] = at(-fw * 0.3, -doorSide * (fd / 2 - 2.6));
        this.props.add('bricks', x, b.groundY, z, -b.angle + 0.3, 1);
      }
    }
    // workers on the site
    const n = fresh ? Math.min(6, 2 + Math.floor((b.w * b.d) / 260)) : 2;
    if (!fresh || p < 0.96)
      for (let k = 0; k < n; k++) {
        const [x, z, h] = goes(fw / 2 - 1.5, fd / 2 - 1.5, (k % 2 ? 0.05 : -0.05) * (0.8 + 0.4 * hash01(b.id, 20 + k)), hash01(b.id, 30 + k) * 6.28);
        this.props.add('worker', x, b.groundY, z, -h, 1);
      }
    // dust: plenty while the ground is cleared and dug, a little later
    if (fresh) {
      const puffs = p < 0.3 ? 8 : p < 0.85 ? 3 : 1;
      for (let k = 0; k < puffs; k++) {
        const phase = (t * 0.22 + k / puffs + hash01(b.id, 40 + k)) % 1;
        const [x, z] = at((hash01(b.id, 50 + k) - 0.5) * fw * 0.8 + phase * 2, (hash01(b.id, 60 + k) - 0.5) * fd * 0.8);
        const size = (1.2 + phase * 3.6) * Math.sin(Math.PI * Math.min(1, phase * 1.05));
        if (size > 0.05) this.add(this.dust, x, b.groundY + 0.3 + phase * 7, z, size, size * 0.8, size, 0, DUST);
      }
    }
  }

  /**
   * A multi-volume design: each block is a box (or bendable tower block, or round pod) with its own colour, facade,
   * roof, spire and balconies. Returns the height of the tallest top, for the scaffold.
   */
  private placeDesign(
    b: Building,
    style: BuildingStyle,
    design: DesignConfig,
    height: number,
    doorSide: number,
    v: { seed: number; finish: number; roofScale: number; shabby: number; building: boolean; burnt?: number },
  ): number {
    const c = Math.cos(b.angle);
    const sn = Math.sin(b.angle);
    const rot = -b.angle;
    const fh = this.floorHeight;
    const y0abs = b.baseY - 0.3;
    let topY = b.groundY;
    const roofs: { pb: ReturnType<typeof layoutDesign>[number]; top: number; bottom: number; bends: boolean }[] = [];
    // a tower whose top is curved or sloped (a sail, a blade) has no level roof to put a helipad, tanks or units on
    const curvedTop = design.blocks.some((blk) => blk.sail !== undefined);
    for (const [bi, pb] of layoutDesign(design, b.w, b.d, Math.max(height, 0.05), doorSide).entries()) {
      const src = pb.src;
      const bottom = src.y0 === 0 ? y0abs : b.groundY + pb.y0;
      const top = b.groundY + Math.max(pb.y1, 0.05);
      if (top - bottom < 0.05) continue;
      const wx = b.x + pb.cx * c - pb.cz * sn;
      const wz = b.z + pb.cx * sn + pb.cz * c;
      const base = src.color ? this.color(src.color) : this.color(b.wall);
      const col = this.c.copy(base);
      if (v.building && b.fresh) col.copy(CONCRETE).lerp(base, smooth(0.5, 1, b.progress));
      col.lerp(GRIME, v.shabby).lerp(SOOT, (v.burnt ?? 0) * 0.6);

      if (src.cylinder) this.add(this.disc, wx, bottom, wz, pb.w, top - bottom, pb.d, rot, col);
      else {
        const bends = src.taper !== undefined || src.lean !== undefined || src.twist !== undefined || src.sail !== undefined;
        this.emit({
          x: wx, y: bottom, z: wz, sx: pb.w, sy: top - bottom, sz: pb.d, rotY: rot, color: col,
          kind: FACADE_INDEX[src.facade ?? style.facade], bay: src.bay ?? style.bay, seed: v.seed + bi * 0.013,
          doorSide: src.door && src.y0 === 0 ? doorSide : 0, finish: v.finish, shabby: v.shabby, offset: src.y0 === 0 ? b.groundY - bottom : 0, lit: src.lit,
          deform: bends ? { taper: src.taper ?? 1, lx: src.lean?.[0] ?? 0, lz: (src.lean?.[1] ?? 0) * doorSide, twist: src.twist ?? 0, sail: src.sail ?? 0 } : undefined,
        });
      }
      if (top > topY) topY = top;
      const bendsTop = src.taper !== undefined || src.lean !== undefined || src.twist !== undefined || src.sail !== undefined;
      if (!src.cylinder && !src.spire && (!src.roof || src.roof === 'none' || src.roof === 'flat')) roofs.push({ pb, top, bottom, bends: bendsTop });

      // the top of a leaning/tapering block is off-centre and a different size
      const tx = wx + pb.topDx * c - pb.topDz * sn;
      const tz = wz + pb.topDx * sn + pb.topDz * c;
      let apex = top;
      if (v.finish > 0.8 && src.roof && src.roof !== 'none' && v.roofScale > 0.02) {
        const rc = src.roofColor ? this.color(src.roofColor) : this.color(b.roof);
        this.roof(src.roof, tx, tz, top, pb.topW, pb.topD, v.roofScale, rot, this.c2.copy(rc).lerp(GRIME, v.shabby));
        apex += roofHeight(src.roof, pb.topW, pb.topD) * v.roofScale;
      }
      if (v.finish > 0.95 && src.spire) {
        this.add(this.spire, tx, apex, tz, 1.5, src.spire, 1.5, rot, STEEL);
        if (style.landmark) this.add(this.beacon, tx, apex + src.spire, tz, 1.6, 1.6, 1.6, 0, BEACON);
      }

      if (v.finish > 0.95 && src.balconies) {
        const levels = Math.min(16, Math.floor((top - bottom) / (2.2 * fh)));
        for (let i = 0; i < levels; i++) {
          const y = bottom + ((i + 1) / (levels + 1)) * (top - bottom);
          const side = i % 2 === 0 ? 1 : -1;
          const off = (hash01(b.id, i) - 0.5) * pb.w * 0.3;
          this.addBox(wx + off * c + side * (pb.d / 2 + 0.55) * -sn, y, wz + off * sn + side * (pb.d / 2 + 0.55) * c, pb.w * 0.55, 0.28, 1.3, rot, SLAB, PLAIN, 3, 0, 0, 1, 0, 0);
        }
      }
    }
    if (v.finish > 0.95 && v.roofScale > 0.9 && roofs.length > 0 && !v.building) {
      const r = [...roofs].sort((p, q) => q.top - p.top)[0];
      this.leds(b, r.pb.cx, r.pb.cz, r.pb.w, r.pb.d, r.bottom, r.top, r.bends);
    }
    if (v.finish > 0.95 && v.roofScale > 0.9 && roofs.length > 0 && !curvedTop) {
      // life on the highest flat roof, and (on a tall tower) on its widest setback too
      roofs.sort((p, q) => q.top - p.top);
      const floors = Math.round(height / fh);
      const use = [roofs[0]];
      const wide = roofs.slice(1).sort((p, q) => q.pb.topW * q.pb.topD - p.pb.topW * p.pb.topD)[0];
      if (floors >= 24 && wide && wide.top > b.groundY + 0.25 * height) use.push(wide);
      use.forEach((r, k) => this.rooftop(b, r.pb.cx + r.pb.topDx, r.pb.cz + r.pb.topDz, r.pb.topW, r.pb.topD, r.top, k === 0 ? floors : Math.min(floors, 12), k + 1));
    }
    return topY;
  }

  /**
   * A fence, hedge or low wall round a house's plot, open at the front where the path runs to the door. Only houses with a
   * yard (low, with room around them) get one; the choice of kind is stable per house.
   */
  private fences(b: Building, style: BuildingStyle, lot: { w?: number; d?: number }, doorSide: number): void {
    if (style.role || lot.w === undefined || lot.d === undefined) return;
    if (b.type !== 'residential' && b.type !== 'rich' && b.type !== 'slums') return;
    if (style.coverage[1] > 0.8 || Math.max(b.floors, b.targetFloors) > 3 || style.shape === 'park') return;
    const hw = lot.w / 2 - 0.7;
    const hd = lot.d / 2 - 0.7;
    const roll = hash01(b.id, 9);
    const [color, height, thick] = roll < 0.4 ? [HEDGE, 1.15, 0.75] : roll < 0.75 ? [PICKET, 1.0, 0.09] : [LOW_WALL, 0.85, 0.28];
    const front = doorSide * hd;
    const y = b.groundY;
    this.extraBox(b, 0, -front, y, 2 * hw, height, thick, color);
    this.extraBox(b, hw, 0, y, thick, height, 2 * hd, color);
    this.extraBox(b, -hw, 0, y, thick, height, 2 * hd, color);
    const gap = 2.2; // the gate
    const len = hw - gap;
    if (len > 1) {
      this.extraBox(b, gap + len / 2, front, y, len, height, thick, color);
      this.extraBox(b, -gap - len / 2, front, y, len, height, thick, color);
    }
  }

  /**
   * LED strips along the roof edge of a block (and, on some, up its four corners): only a few towers get them, stable per
   * building, in one of a handful of colours. Blocks that bend (taper, lean, twist) are skipped, their outline is not a box.
   */
  private leds(b: Building, cx: number, cz: number, w: number, d: number, bottom: number, top: number, bends: boolean): void {
    if (bends || top - b.groundY < 8 * this.floorHeight) return;
    const h = (k: number) => hash01(b.id * 7 + 3, k);
    if (h(71) > 0.3) return;
    const color = LED_COLORS[Math.floor(h(72) * LED_COLORS.length) % LED_COLORS.length];
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    const rot = -b.angle;
    const at = (lx: number, lz: number): [number, number] => [b.x + (cx + lx) * c - (cz + lz) * s, b.z + (cx + lx) * s + (cz + lz) * c];
    const hw = w * 0.515 + 0.15;
    const hd = d * 0.515 + 0.15;
    const y = top + 0.4;
    for (const k of [-1, 1]) {
      const [x, z] = at(0, k * hd);
      this.add(this.led, x, y, z, 2 * hw + 0.3, 0.3, 0.3, rot, color);
      const [x2, z2] = at(k * hw, 0);
      this.add(this.led, x2, y, z2, 0.3, 0.3, 2 * hd + 0.3, rot, color);
    }
    if (h(73) < 0.5)
      for (const [kx, kz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const [x, z] = at(kx * hw, kz * hd);
        this.add(this.led, x, bottom + 2.4, z, 0.34, top + 0.7 - (bottom + 2.4), 0.34, rot, color);
      }
  }

  /**
   * Life on a flat roof: a parapet, a stair/lift bulkhead, air-conditioning units, and by size and chance a helipad, a
   * water tank on legs, a solar array, a roof garden or a radio mast. Everything is placed on a 3x3 grid of slots so
   * nothing overlaps; the choices are stable per building.
   */
  private rooftop(b: Building, cx: number, cz: number, w: number, d: number, top: number, floors: number, key: number): void {
    if (w < 6 || d < 6) return;
    const h = (k: number) => hash01(b.id * 13 + key * 101, k);
    const u = Math.min(w, d);
    const tall = floors >= 20;
    const mid = floors >= 6 && !tall;
    const base = top + 0.6; // on top of the roof cap
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    const at = (lx: number, lz: number): [number, number] => [b.x + lx * c - lz * s, b.z + lx * s + lz * c];

    const t = 0.35;
    this.extraBox(b, cx, cz + d / 2 - t / 2, base - 0.3, w, 1.0, t, PARAPET);
    this.extraBox(b, cx, cz - d / 2 + t / 2, base - 0.3, w, 1.0, t, PARAPET);
    this.extraBox(b, cx + w / 2 - t / 2, cz, base - 0.3, t, 1.0, d - 2 * t, PARAPET);
    this.extraBox(b, cx - w / 2 + t / 2, cz, base - 0.3, t, 1.0, d - 2 * t, PARAPET);

    const helipad = tall && u >= 14 && h(1) < 0.4;
    let slots: [number, number][] = [];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) slots.push([cx + i * w * 0.3, cz + j * d * 0.3]);
    if (helipad) slots = slots.filter(([x, z]) => Math.abs(x - cx) > 1 && Math.abs(z - cz) > 1); // the pad takes the middle: corners only
    slots.sort((p, q) => hash01(b.id + key, p[0] * 3.1 + p[1] * 5.7) - hash01(b.id + key, q[0] * 3.1 + q[1] * 5.7));
    const pitch = u * 0.3;

    if (helipad) {
      const r = Math.min(8, u * 0.3);
      const [wx, wz] = at(cx, cz);
      this.add(this.disc, wx, base, wz, r * 2.25, 0.22, r * 2.25, 0, HELI_RING);
      this.add(this.disc, wx, base + 0.05, wz, r * 2.0, 0.28, r * 2.0, 0, HELI_PAD);
      const hw = r * 0.55;
      const th = r * 0.14;
      this.extraBox(b, cx - hw / 2, cz, base + 0.33, th, 0.05, hw * 1.5, WHITE);
      this.extraBox(b, cx + hw / 2, cz, base + 0.33, th, 0.05, hw * 1.5, WHITE);
      this.extraBox(b, cx, cz, base + 0.33, hw, 0.05, th, WHITE);
    }
    if ((mid || tall) && h(2) < 0.75) {
      const p = slots.pop();
      if (p) this.extraBox(b, p[0], p[1], base, Math.min(3.4, pitch * 0.85), 2.6 + h(20) * 1.2, Math.min(3, pitch * 0.8), BULKHEAD);
    }
    if ((tall && h(3) < 0.65) || (mid && h(3) < 0.25)) {
      const p = slots.pop();
      if (p) {
        const height = tall ? 9 + h(21) * 14 : 4 + h(21) * 4;
        this.extraBox(b, p[0], p[1], base, 0.35, height, 0.35, STEEL);
        this.extraBox(b, p[0], p[1], base + height * 0.7, 2.4, 0.18, 0.18, STEEL);
        this.extraBox(b, p[0], p[1], base + height * 0.45, 1.6, 0.16, 0.16, STEEL);
      }
    }
    if ((mid && h(4) < 0.45) || (!tall && !mid && h(4) < 0.12)) {
      const p = slots.pop();
      if (p) {
        const [wx, wz] = at(p[0], p[1]);
        for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) this.extraBox(b, p[0] + dx * 1.15, p[1] + dz * 1.15, base, 0.22, 2.4, 0.22, STEEL);
        this.add(this.disc, wx, base + 2.4, wz, 3.4, 3.0, 3.4, 0, WOOD_TANK);
        this.add(this.spire, wx, base + 5.4, wz, 3.7, 1.4, 3.7, 0, TANK_LID);
      }
    }
    if (!tall && h(5) < 0.4) {
      const p = slots.pop();
      if (p) for (let r = -1; r <= 1; r++) this.extraBox(b, p[0], p[1] + r * 1.9, base, Math.min(3, pitch * 0.95), 0.1, 1.5, SOLAR, 0.5);
    }
    if (!tall && h(6) < 0.25 && slots.length >= 2) {
      const p = slots.pop();
      if (p) {
        this.extraBox(b, p[0], p[1], base, Math.min(u * 0.5, 9), 0.4, Math.min(u * 0.4, 7), ROOF_GARDEN);
        const [wx, wz] = at(p[0], p[1]);
        const y = base + 0.4;
        for (let k = 0; k < 3; k++) {
          const [tx, tz] = at(p[0] + (k - 1) * 2.0, p[1] + (k % 2 ? 1 : -1) * 1.2);
          this.props.add('treeRound', tx, y, tz, k * 2.1, 0.4 + h(30 + k) * 0.25, ROOF_TREES[k % ROOF_TREES.length]);
        }
        this.props.add('bench', wx, y, wz, -b.angle + 1.57, 0.8);
      }
    }
    const units = tall ? 2 + Math.floor(h(7) * 3) : mid ? 2 + Math.floor(h(7) * 3) : 1 + Math.floor(h(7) * 2);
    for (let k = 0; k < units; k++) {
      const p = slots.pop();
      if (!p) break;
      const size = Math.min(2.8, pitch * 0.75) * (0.75 + h(40 + k) * 0.5);
      this.extraBox(b, p[0], p[1], base, size, size * 0.55, size * 0.8, AC_UNITS[Math.floor(h(50 + k) * AC_UNITS.length) % AC_UNITS.length]);
    }
  }

  private roof(kind: RoofKind, x: number, z: number, top: number, w: number, d: number, scale: number, rot: number, color: THREE.Color): void {
    const short = Math.min(w, d);
    if (kind === 'flat') this.addBox(x, top, z, w * 1.03, 0.6 * scale, d * 1.03, rot, color, PLAIN, 3, 0, 0, 1, 0, 0);
    else if (kind === 'pyramid') this.add(this.pyramid, x, top, z, w * 1.06, 0.5 * short * scale, d * 1.06, rot, color);
    else if (kind === 'spire') this.add(this.spire, x, top, z, w, 1.6 * short * scale, d, rot, color);
    else if (kind === 'dome') this.add(this.dome, x, top, z, w * 1.02, 0.9 * short * scale, d * 1.02, rot, color);
    else if (w >= d) this.add(this.gable, x, top, z, w * 1.06, 0.45 * short * scale, d * 1.06, rot, color);
    else this.add(this.gable, x, top, z, d * 1.06, 0.45 * short * scale, w * 1.06, rot + Math.PI / 2, color); // ridge along the long side
  }

  private extras(b: Building, style: BuildingStyle, blocks: Block[], crown: Block, topY: number, seed: number, doorSide: number): void {
    const ground = blocks[0];
    const roofKind = crown.crown ? style.roof : 'flat';
    const rh = roofHeight(roofKind, crown.w, crown.d);
    let chimney = 0;
    style.extras.forEach((ex, j) => {
      const flip = j % 2 === 0 ? 1 : -1;
      if (ex === 'chimney' && seed > 0.2) {
        if (style.facade === 'industrial') {
          const h = 9 + hash01(b.id, 3) * 9;
          this.extraBox(b, crown.cx + crown.w * 0.28 * flip, crown.cz - crown.d * 0.2, topY + 0.6, 1.3, h, 1.3, this.c.set('#9a9fa6'));
        } else if (roofKind === 'gable' || roofKind === 'pyramid') {
          this.extraBox(b, crown.cx + crown.w * 0.2 * flip * (chimney++ % 2 ? -1 : 1), crown.cz + crown.d * 0.12 * flip, topY + 0.15 * rh, 0.9, 0.85 * rh + 1.3, 0.9, BRICK);
        }
      } else if (ex === 'awning' && ground.door) {
        const width = Math.min(ground.w * 0.8, style.facade === 'shopfront' ? 8 : 3.6);
        this.extraBox(b, ground.cx, ground.cz + doorSide * (ground.d / 2 + 0.6), b.groundY + 2.9, width, 0.12, 1.5, AWNINGS[Math.floor(seed * AWNINGS.length) % AWNINGS.length], 0.32 * doorSide);
      } else if (ex === 'porch' && ground.door) {
        const z = ground.cz + doorSide * (ground.d / 2 + 0.55);
        this.extraBox(b, ground.cx, z, b.groundY, 2.4, 0.36, 1.2, STONE_STEP);
        this.extraBox(b, ground.cx, z + doorSide * 0.25, b.groundY + 3.0, 2.8, 0.12, 1.7, this.c.copy(this.color(b.roof)));
      }
    });
  }

  /** A park: grass, paths crossing at a fountain, trees that grow in as it is laid out, and benches. */
  private park(b: Building, progress: number): void {
    const y0 = b.baseY - 0.3;
    const top = b.groundY + 0.6;
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    const at = (lx: number, lz: number): [number, number] => [b.x + lx * c - lz * s, b.z + lx * s + lz * c];
    if (progress < 0.15) return;
    const grass = this.c.copy(this.color(b.wall));
    this.addBox(b.x, y0, b.z, b.w, top - y0, b.d, -b.angle, grass, PLAIN, 3, 0, 0, 1, 0, 0);
    this.addBox(b.x, top - 0.02, b.z, b.w * 0.94, 0.14, 1.7, -b.angle, PARK_PATH, PLAIN, 3, 0, 0, 1, 0, 0);
    this.addBox(b.x, top - 0.02, b.z, 1.7, 0.14, b.d * 0.94, -b.angle, PARK_PATH, PLAIN, 3, 0, 0, 1, 0, 0);
    const y = top + 0.04;
    this.props.add('fountain', b.x, y, b.z, -b.angle, 1);
    const n = Math.round((b.w * b.d) / 65);
    const grown = Math.floor(n * Math.min(1, (progress - 0.15) / 0.7));
    const tree = 'treeRound';
    for (let j = 0; j < grown; j++) {
      const lx = (hash01(b.id, j * 2 + 1) - 0.5) * b.w * 0.86;
      const lz = (hash01(b.id, j * 2 + 2) - 0.5) * b.d * 0.86;
      if (Math.abs(lx) < 2.6 && Math.abs(lz) < 2.6) continue;
      if (Math.abs(lx) < 1.5 || Math.abs(lz) < 1.5) continue;
      const [wx, wz] = at(lx, lz);
      this.props.add(tree, wx, y, wz, hash01(b.id, j) * 6.28, 0.75 + hash01(b.id, j + 50) * 0.6, TREE_TINTS[Math.floor(hash01(b.id, j + 90) * TREE_TINTS.length) % TREE_TINTS.length]);
    }
    if (progress > 0.9)
      for (const [lx, lz] of [[b.w * 0.27, 1.6], [-b.w * 0.27, -1.6], [1.6, b.d * 0.27], [-1.6, -b.d * 0.27]]) {
        const [wx, wz] = at(lx, lz);
        this.props.add('bench', wx, y, wz, -b.angle - Math.atan2(-lz, -lx), 1); // faces the fountain
      }
  }
}
