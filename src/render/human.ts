import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * A person: about 1.78 m tall, facing +x, with a head, hair, neck, a two-part torso, two-part arms with hands, two-part legs
 * with shoes, and (for some) a hat or a skirt. All the people in view are drawn in one draw call: the model is merged into a
 * single mesh whose vertices carry which bone they belong to and which colour slot they use, and the vertex shader poses it
 * per person (walk cycle, arm swing, knee bend, body bob, breathing, looking about, blending between standing and
 * walking), colours it from that person's clothes, skin and hair, and hides the hair style, hat or skirt they do not have.
 */

export const HUMAN_HEIGHT = 1.78;

/** Colour slots. */
const SKIN = 0;
const SHIRT = 1;
const PANTS = 2;
const HAIR = 3;
const SHOE = 4;
const HAT = 5;
/** The forearm: sleeve (shirt colour) or bare arm, by person. */
const FOREARM = 7;
/** The leg: trousers, or bare under a skirt. */
const LEG = 8;
/** The colour of whatever a person wears or carries (a jacket, a vest, a bag), and a few fixed colours for details. */
const ACC = 10;
const RED = 11;
const SILVER = 12;
const BLACK = 13;

/** Bones (even = the +z side, odd = the -z side). */
const B = { body: 0, head: 1, arm: 2, forearm: 4, thigh: 6, shin: 8 };

/** Hair styles (0 is none), shown when a person's look picks them; hat 9 and skirt 7 likewise. */
export const HAIR_STYLES = 5;

function piece(geo: THREE.BufferGeometry, part: number, bone: number, feat = 0): THREE.BufferGeometry {
  const n = geo.getAttribute('position').count;
  geo.deleteAttribute('uv');
  // one tag per vertex (colour slot, bone, feature): graphics cards allow few vertex attributes, and the people need many
  const tag = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) tag.set([part, bone, feat], i * 3);
  geo.setAttribute('aTag', new THREE.BufferAttribute(tag, 3));
  return geo;
}
const box = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
/** How finely round parts are cut: 1 for the full model, less for the one people far from the camera are drawn with. */
let detail = 1;
const cuts = (n: number): number => Math.max(5, Math.round(n * detail));
const ellipsoid = (rx: number, ry: number, rz: number, x: number, y: number, z: number, seg = 10) => new THREE.SphereGeometry(1, cuts(seg), Math.max(detail < 1 ? 4 : 6, cuts(seg) - 2)).scale(rx, ry, rz).translate(x, y, z);
const tube = (r0: number, r1: number, h: number, x: number, y: number, z: number, seg = 10) => new THREE.CylinderGeometry(r1, r0, h, cuts(seg)).translate(x, y, z);

/**
 * The merged, bone-tagged model. With `far`, the model for people more than a few dozen metres from the camera, who are a few pixels
 * tall: coarser round parts, and only the body and the short hair (no hats, other hairstyles, bags or gear), about a third of the triangles.
 */
export function humanGeometry(far = false): THREE.BufferGeometry {
  detail = far ? 0.55 : 1;
  try {
    return buildHuman(far);
  } finally {
    detail = 1;
  }
}

function buildHuman(far: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, part: number, bone: number, feat = 0) => {
    if (far && feat !== 0 && feat !== 1) return;
    parts.push(piece(g, part, bone, feat));
  };

  // head and what is on it
  add(ellipsoid(0.105, 0.128, 0.098, 0, 1.655, 0), SKIN, B.head);
  add(box(0.03, 0.03, 0.035, 0.1, 1.64, 0), SKIN, B.head); // nose
  add(tube(0.05, 0.055, 0.08, 0, 1.52, 0, 8), SKIN, B.body); // neck
  // short hair: a cap; long: cap and a fall down the back; ponytail: cap and a tail; afro: a big round
  add(ellipsoid(0.112, 0.085, 0.106, -0.006, 1.705, 0), HAIR, B.head, 1);
  add(ellipsoid(0.112, 0.085, 0.106, -0.006, 1.705, 0), HAIR, B.head, 2);
  add(box(0.06, 0.26, 0.2, -0.085, 1.56, 0), HAIR, B.head, 2);
  add(ellipsoid(0.112, 0.085, 0.106, -0.006, 1.705, 0), HAIR, B.head, 3);
  add(ellipsoid(0.05, 0.05, 0.05, -0.13, 1.69, 0, 8), HAIR, B.head, 3);
  add(box(0.04, 0.2, 0.05, -0.15, 1.57, 0), HAIR, B.head, 3);
  add(ellipsoid(0.165, 0.15, 0.165, -0.02, 1.7, 0, 10), HAIR, B.head, 4);
  // a hat: brim and crown
  add(tube(0.175, 0.175, 0.016, 0, 1.745, 0, 14), HAT, B.head, 9);
  add(tube(0.108, 0.1, 0.085, 0, 1.79, 0, 12), HAT, B.head, 9);
  // a cap with a visor (police, others), a hard hat, a fire helmet
  add(tube(0.108, 0.1, 0.07, 0, 1.775, 0, 12), HAT, B.head, 40);
  add(box(0.11, 0.012, 0.16, 0.14, 1.755, 0), HAT, B.head, 40);
  add(ellipsoid(0.125, 0.095, 0.122, 0, 1.76, 0, 12), HAT, B.head, 41);
  add(box(0.15, 0.012, 0.24, 0.02, 1.745, 0), HAT, B.head, 41);
  add(box(0.2, 0.025, 0.03, 0, 1.845, 0), HAT, B.head, 41);
  add(ellipsoid(0.128, 0.092, 0.125, 0, 1.765, 0, 12), HAT, B.head, 42);
  add(box(0.04, 0.1, 0.28, -0.13, 1.71, 0), HAT, B.head, 42);
  add(box(0.04, 0.06, 0.2, 0.13, 1.805, 0), HAT, B.head, 42);

  // torso: chest, waist and hips, with shoulders
  add(box(0.23, 0.3, 0.41, 0, 1.3, 0), SHIRT, B.body);
  add(box(0.2, 0.22, 0.33, 0, 1.06, 0), SHIRT, B.body);
  add(box(0.21, 0.13, 0.345, 0, 0.935, 0), PANTS, B.body);
  add(ellipsoid(0.06, 0.06, 0.06, 0, 1.42, 0.225, 8), SHIRT, B.arm);
  add(ellipsoid(0.06, 0.06, 0.06, 0, 1.42, -0.225, 8), SHIRT, B.arm + 1);
  // a skirt (shown for some, over the hips and thighs)
  add(tube(0.17, 0.25, 0.42, 0, 0.77, 0, 12), SHIRT, B.body, 7);

  // what people wear and carry (shown for those who have it): feature code 20 + the accessory's code (see ACCESSORY)
  const bags = (f: number) => {
    add(box(0.2, 0.26, 0.14, 0.03, 0.66, 0.26), ACC, B.forearm, f);
    add(box(0.2, 0.26, 0.14, 0.03, 0.66, -0.26), ACC, B.forearm + 1, f);
  };
  const tank = (f: number) => {
    add(tube(0.075, 0.075, 0.5, -0.2, 1.26, 0.1, 8), SILVER, B.body, f);
    add(tube(0.075, 0.075, 0.5, -0.2, 1.26, -0.1, 8), SILVER, B.body, f);
    add(box(0.05, 0.08, 0.3, -0.2, 1.5, 0), BLACK, B.body, f);
    add(box(0.05, 0.1, 0.14, 0.1, 1.62, 0), BLACK, B.head, f);
  };
  const briefcase = (f: number) => add(box(0.2, 0.2, 0.06, 0.0, 0.66, -0.26), BLACK, B.forearm + 1, f);
  /** A jacket (and its sleeves), with a tie if asked. */
  const jacket = (f: number, tie: boolean) => {
    add(box(0.245, 0.31, 0.425, 0, 1.3, 0), ACC, B.body, f);
    add(box(0.215, 0.25, 0.345, 0, 1.055, 0), ACC, B.body, f);
    if (tie) add(box(0.012, 0.22, 0.05, 0.123, 1.28, 0), RED, B.body, f);
    sleeves(f);
  };
  /** A coat down to the knee with reflective bands. */
  const longCoat = (f: number) => {
    add(box(0.25, 0.34, 0.44, 0, 1.3, 0), ACC, B.body, f);
    add(box(0.23, 0.62, 0.385, 0, 0.9, 0), ACC, B.body, f);
    add(box(0.255, 0.04, 0.445, 0, 1.2, 0), SILVER, B.body, f);
    add(box(0.235, 0.04, 0.39, 0, 0.72, 0), SILVER, B.body, f);
    sleeves(f);
  };
  function sleeves(f: number) {
    for (const side of [1, -1]) {
      const k = side > 0 ? 0 : 1;
      add(box(0.078, 0.3, 0.078, 0, 1.275, 0.225 * side), ACC, B.arm + k, f);
      add(box(0.07, 0.28, 0.07, 0, 0.99, 0.225 * side), ACC, B.forearm + k, f);
    }
  }
  add(box(0.16, 0.3, 0.28, -0.19, 1.28, 0), ACC, B.body, 21); // backpack
  bags(22);
  tank(23);
  add(box(0.1, 0.07, 0.11, 0.07, 0.8, 0.22), BLACK, B.forearm, 24); // camera
  add(box(0.04, 0.04, 0.04, 0.13, 0.8, 0.22), SILVER, B.forearm, 24);
  add(box(0.015, 0.1, 0.055, 0.03, 0.79, 0.215), BLACK, B.forearm, 25); // phone
  add(box(0.245, 0.32, 0.425, 0, 1.3, 0), ACC, B.body, 26); // high-visibility vest
  add(box(0.215, 0.24, 0.345, 0, 1.06, 0), ACC, B.body, 26);
  add(box(0.25, 0.035, 0.43, 0, 1.22, 0), SILVER, B.body, 26);
  add(box(0.22, 0.035, 0.35, 0, 1.02, 0), SILVER, B.body, 26);
  jacket(27, true); // suit jacket and tie
  briefcase(28);
  add(box(0.025, 0.85, 0.025, 0.07, 0.425, 0.24), ACC, B.forearm, 29); // cane
  add(box(0.09, 0.025, 0.025, 0.1, 0.83, 0.24), ACC, B.forearm, 29);
  add(box(0.02, 0.48, 0.36, 0.125, 1.02, 0), ACC, B.body, 30); // apron
  longCoat(31); // fire coat
  add(box(0.22, 0.05, 0.36, 0, 0.98, 0), BLACK, B.body, 32); // police belt, radio and badge
  add(box(0.05, 0.11, 0.06, 0, 1.4, 0.2), BLACK, B.body, 32);
  add(box(0.02, 0.04, 0.035, 0.12, 1.4, 0.1), SILVER, B.body, 32);
  jacket(33, true); // a suit with a briefcase
  briefcase(33);
  longCoat(35); // a firefighter at work: the coat, and air tanks and a mask
  tank(35);
  for (const side of [1, -1]) {
    const k = side > 0 ? 0 : 1;
    // arm: upper, lower, hand
    add(box(0.072, 0.3, 0.072, 0, 1.275, 0.225 * side), SHIRT, B.arm + k);
    add(box(0.064, 0.28, 0.064, 0, 0.99, 0.225 * side), FOREARM, B.forearm + k);
    add(box(0.05, 0.085, 0.075, 0.005, 0.81, 0.225 * side), SKIN, B.forearm + k);
    // leg: thigh, shin, shoe
    add(box(0.16, 0.45, 0.15, 0, 0.7, 0.095 * side), LEG, B.thigh + k);
    add(box(0.115, 0.42, 0.115, 0, 0.27, 0.095 * side), LEG, B.shin + k);
    add(box(0.27, 0.07, 0.11, 0.065, 0.035, 0.095 * side), SHOE, B.shin + k);
  }
  const g = mergeGeometries(parts)!;
  g.computeBoundingSphere();
  return g;
}

/** Simple rigid parts for a ragdoll (each one colour): they match the standing model's proportions. */
export function ragdollGeometry(): { torso: THREE.BufferGeometry; head: THREE.BufferGeometry; leg: THREE.BufferGeometry; arm: THREE.BufferGeometry } {
  const merge = (list: THREE.BufferGeometry[]) => {
    for (const g of list) g.deleteAttribute('uv');
    return mergeGeometries(list)!;
  };
  return {
    torso: merge([
      box(0.23, 0.3, 0.41, 0, 1.3, 0),
      box(0.2, 0.22, 0.33, 0, 1.06, 0),
    ]),
    head: merge([ellipsoid(0.105, 0.128, 0.098, 0, 1.655, 0)]),
    // a leg from the hip: origin at the hip, hanging down
    leg: merge([box(0.15, 0.9, 0.13, 0, -0.45, 0), box(0.27, 0.07, 0.12, 0.06, -0.9, 0)]),
    // an arm from the shoulder: origin at the shoulder, hanging down (the sleeve, and the hand at the end)
    arm: merge([box(0.072, 0.5, 0.072, 0, -0.25, 0), box(0.06, 0.08, 0.075, 0, -0.54, 0)]),
  };
}

const VERT_DECL = /* glsl */ `
attribute vec3 aTag;
attribute vec4 aC1;
attribute vec4 aAnim;
attribute vec4 aLook;
// aExtra: pose (+32 when stooped), what they wear or carry, its colour (+1), which hat
attribute vec4 aExtra;
// colours travel as whole numbers (r * 65536 + g * 256 + b), exact in a float
vec3 unpackColor(float c) { return vec3(floor(c / 65536.0), floor(mod(c, 65536.0) / 256.0), mod(c, 256.0)) / 255.0; }
vec3 rotZ(vec3 p, vec3 o, float a) { vec3 q = p - o; float c = cos(a); float s = sin(a); return o + vec3(q.x * c - q.y * s, q.x * s + q.y * c, q.z); }
vec3 rotZn(vec3 n, float a) { float c = cos(a); float s = sin(a); return vec3(n.x * c - n.y * s, n.x * s + n.y * c, n.z); }
vec3 rotY(vec3 p, vec3 o, float a) { vec3 q = p - o; float c = cos(a); float s = sin(a); return o + vec3(q.x * c + q.z * s, q.y, -q.x * s + q.z * c); }
vec3 rotYn(vec3 n, float a) { float c = cos(a); float s = sin(a); return vec3(n.x * c + n.z * s, n.y, -n.x * s + n.z * c); }
void humanPose(inout vec3 p, inout vec3 n) {
  float b = aTag.y;
  float aFeat = aTag.z;
  float ph = aAnim.x;
  float amt = aAnim.y;
  float idle = aAnim.z;
  float st = aAnim.w;
  float side = mod(b, 2.0) < 0.5 ? 1.0 : -1.0;
  float phs = ph + (side > 0.0 ? 0.0 : 3.14159265);
  float sw = sin(phs);
  float hip = 0.52 * st * amt * sw;
  float knee = amt * (0.10 + 0.9 * st * pow(max(0.0, cos(phs)), 1.6));
  float shoulder = -0.62 * st * amt * sw + (1.0 - amt) * 0.03 * sin(idle * 0.9 + side * 1.7);
  float elbow = 0.14 + amt * st * (0.22 + 0.32 * max(0.0, -sw)) + (1.0 - amt) * 0.04 * sin(idle * 1.1);
  float stoop = floor(aExtra.x / 32.0);
  float pz = aExtra.x - stoop * 32.0;
  if (pz > 0.5) {
    if (pz < 1.5) {
      // on the phone: one hand to the ear
      if (side > 0.0) { shoulder = 0.15; elbow = 2.75; } else { shoulder *= 0.4; elbow = 0.3; }
    } else if (pz < 2.5) {
      // taking a photograph: both arms up, the camera before the face
      shoulder = 1.25; elbow = 1.35;
    } else if (pz < 3.5) {
      // sitting: thighs forward, shins down, hands on the knees
      hip = 1.5; knee = 1.5; shoulder = 0.45; elbow = 0.6;
    } else if (pz < 4.5) {
      // talking: one hand gesturing, the other still
      if (side > 0.0) { shoulder = 0.7 + 0.25 * sin(idle * 2.3); elbow = 1.25 + 0.45 * sin(idle * 3.1 + 1.0); } else { shoulder = 0.15; elbow = 0.4 + 0.2 * sin(idle * 1.7); }
    } else if (pz < 5.5) {
      // running: arms bent square and pumping, knees high
      shoulder = -0.95 * st * amt * sw; elbow = 1.5; hip = 0.85 * st * amt * sw; knee = amt * (0.3 + 1.1 * st * pow(max(0.0, cos(phs)), 1.3));
    } else if (pz < 6.5) {
      // holding a hose: both arms forward
      shoulder = 1.0; elbow = 0.5;
    } else if (pz < 7.5) {
      // carrying something: arms a little forward and out
      shoulder = 0.12; elbow = 0.2;
    } else if (pz < 8.5) {
      // looking at a phone held at the chest
      shoulder = 0.55; elbow = 1.7;
    } else if (pz < 9.5) {
      // directing traffic: one arm held out and up, the forearm waving; the other down by the side
      if (side > 0.0) { shoulder = 1.65 + 0.3 * sin(idle * 4.0); elbow = 0.3 + 0.55 * (0.5 + 0.5 * sin(idle * 4.0 + 1.0)); } else { shoulder = 0.1; elbow = 0.25; }
    } else if (pz < 10.5) {
      // ducking: crouched, both forearms up over the head
      hip = 1.15; knee = 2.1; shoulder = 2.75 + 0.08 * sin(idle * 9.0 + side); elbow = 2.0;
    } else if (pz < 11.5) {
      // staggering: knees soft, arms flung out and swinging for balance
      hip = 0.2 * sin(idle * 3.0 + side * 1.5); knee = 0.45 + 0.2 * sin(idle * 4.0 + side); shoulder = 0.9 + 0.7 * sin(idle * 4.4 + side * 2.2); elbow = 0.5 + 0.3 * sin(idle * 5.0);
    } else if (pz < 12.5) {
      // crawling: dragging along on the hands, legs trailing with the knees working
      shoulder = 1.3 + 0.7 * sin(phs); elbow = 0.4 + 0.3 * max(0.0, sin(phs)); hip = -0.15 + 0.25 * sin(phs); knee = 0.5 + 0.5 * max(0.0, cos(phs));
    } else if (pz < 13.5) {
      // flinching: shoulders up, the forearms drawn in before the chest, a quick shudder, knees give a little
      hip = 0.12; knee = 0.3; shoulder = 0.95 + 0.06 * sin(idle * 16.0 + side); elbow = 1.95;
    } else if (pz < 14.5) {
      // looking at something frightening: one hand to the mouth, the other held out a little, a slow sway
      if (side > 0.0) { shoulder = 1.75; elbow = 2.3; } else { shoulder = 0.35 + 0.1 * sin(idle * 1.4); elbow = 0.55; }
    } else if (pz < 15.5) {
      // sprinting flat out: the arms driven hard, the knees high; each person runs a little differently
      float way = mod(floor(aLook.x * 3.0 + aExtra.w * 5.0 + aLook.w * 2.0), 3.0);
      if (way < 0.5) { shoulder = -1.25 * st * amt * sw; elbow = 1.7; }
      else if (way < 1.5) { shoulder = -0.7 * st * amt * sw + 0.5; elbow = 2.2; }
      else { shoulder = 2.4 + 0.45 * sin(phs * 1.0); elbow = 0.5 + 0.6 * max(0.0, sin(phs + 1.0)); }
      hip = 1.0 * st * amt * sw; knee = amt * (0.4 + 1.3 * st * pow(max(0.0, cos(phs)), 1.3));
    } else {
      // scrambling away bent double, both arms over the head
      shoulder = 2.7 + 0.1 * sin(phs * 2.0); elbow = 2.1; hip = 0.9 * st * amt * sw; knee = amt * (0.35 + 1.2 * st * pow(max(0.0, cos(phs)), 1.3));
    }
  }
  vec3 hipP = vec3(0.0, 0.92, 0.095 * side);
  vec3 kneeP = vec3(0.0, 0.48, 0.095 * side);
  vec3 shP = vec3(0.0, 1.42, 0.225 * side);
  vec3 elP = vec3(0.0, 1.13, 0.225 * side);
  if (b > 7.5) { p = rotZ(p, kneeP, -knee); n = rotZn(n, -knee); p = rotZ(p, hipP, hip); n = rotZn(n, hip); }
  else if (b > 5.5) { p = rotZ(p, hipP, hip); n = rotZn(n, hip); }
  else if (b > 3.5) { p = rotZ(p, elP, elbow); n = rotZn(n, elbow); p = rotZ(p, shP, shoulder); n = rotZn(n, shoulder); }
  else if (b > 1.5) { p = rotZ(p, shP, shoulder); n = rotZn(n, shoulder); }
  else if (b > 0.5) {
    float yaw = (1.0 - amt) * 0.35 * sin(idle * 0.37) + amt * 0.05 * sin(ph);
    p = rotY(p, vec3(0.0, 1.5, 0.0), yaw);
    n = rotYn(n, yaw);
  }
  if (b < 5.5) {
    // the old stoop, and runners lean into it
    float lean = -0.2 * stoop - (pz > 4.5 && pz < 5.5 ? 0.1 : 0.0) - (pz > 5.5 && pz < 6.5 ? 0.08 : 0.0) - (pz > 9.5 && pz < 10.5 ? 0.5 : 0.0) - (pz > 10.5 && pz < 11.5 ? 0.12 + 0.22 * sin(idle * 3.2) : 0.0) - (pz > 12.5 && pz < 13.5 ? 0.22 : 0.0) - (pz > 14.5 && pz < 15.5 ? 0.3 : 0.0) - (pz > 15.5 ? 0.62 : 0.0);
    if (lean < -0.001) {
      p = rotZ(p, vec3(0.0, 0.95, 0.0), lean); n = rotZn(n, lean);
      if (b > 0.5 && b < 1.5) { p = rotZ(p, vec3(0.0, 1.5, 0.0), lean * 0.6); n = rotZn(n, lean * 0.6); }
    }
    // the upper body: shoulders turn against the hips, the body bobs with each step, and the chest breathes
    float tw = 0.10 * amt * sin(ph);
    p = rotY(p, vec3(0.0, 1.0, 0.0), tw);
    n = rotYn(n, tw);
    p.y += amt * 0.03 * cos(2.0 * ph) + (1.0 - amt) * 0.004 * sin(idle * 1.3);
    if (b < 0.5) { float br = 1.0 + 0.014 * sin(idle * 1.3) * (1.0 - 0.5 * amt); p.z *= br; p.x *= br; }
  }
  // sitting lowers the whole body onto the seat
  if (pz > 2.5 && pz < 3.5) { p.y -= 0.45; p.x -= 0.05; }
  if (pz > 9.5 && pz < 10.5) { p.y -= 0.42; p.x += 0.05; }
  // crawling: the whole body lies forward over its hands and knees
  if (pz > 11.5 && pz < 12.5) { p = rotZ(p, vec3(0.0, 0.1, 0.0), -1.4); n = rotZn(n, -1.4); p.y += 0.1; }
  // flinching and scrambling crouch a little
  if (pz > 12.5 && pz < 13.5) p.y -= 0.1;
  if (pz > 15.5) p.y -= 0.14;
  // the hair style, hat, skirt and clothes or gear a person does not have are not drawn
  if (aFeat > 0.5) {
    bool show = true;
    if (aFeat < 4.5) show = abs(aLook.x - aFeat) < 0.5;
    else if (aFeat > 39.5) show = aLook.z > 0.5 && abs(aExtra.w - (aFeat - 39.0)) < 0.5;
    else if (aFeat > 19.5) show = abs(aExtra.y - (aFeat - 20.0)) < 0.5;
    else if (aFeat > 8.5) show = aLook.z > 0.5 && aExtra.w < 0.5;
    else if (aFeat > 6.5) show = aLook.w > 0.5;
    if (!show) p = vec3(0.0);
  }
}
vec3 humanColor() {
  float part = aTag.x;
  vec3 shirt = unpackColor(aC1.x);
  vec3 pants = unpackColor(aC1.y);
  vec3 skin = unpackColor(aC1.z);
  if (part < 0.5) return skin;
  if (part < 1.5) return shirt;
  if (part < 2.5) return pants;
  if (part < 3.5) return unpackColor(aC1.w);
  if (part < 4.5) return vec3(0.12, 0.11, 0.12);
  if (part < 5.5) return unpackColor(max(aLook.z - 1.0, 0.0));
  if (part < 7.5) return aLook.y > 0.5 ? shirt : skin;
  if (part < 9.5) return aLook.w > 0.5 ? skin : pants;
  if (part < 10.5) return unpackColor(max(aExtra.z - 1.0, 0.0));
  if (part < 11.5) return vec3(0.62, 0.1, 0.12);
  if (part < 12.5) return vec3(0.8, 0.82, 0.86);
  return vec3(0.1, 0.1, 0.11);
}
`;

/** How a person looks this frame: clothes, skin, hair, and the pose. */
export interface HumanLook {
  shirt: THREE.Color;
  pants: THREE.Color;
  skin: THREE.Color;
  hair: THREE.Color;
  hat: THREE.Color | null;
  /** 0 bald .. 4 afro. */
  hairStyle: number;
  longSleeves: boolean;
  skirt: boolean;
  /** What they wear or carry (0 none, 1..: see human.ts), its colour, which hat (0 brimmed, 1 cap, 2 hard hat, 3 fire helmet), and whether they stoop. */
  acc: number;
  accColor: THREE.Color | null;
  hatKind: number;
  stoop: boolean;
}

/** What a person wears or carries (the codes the model knows). */
export const ACCESSORY = { none: 0, backpack: 1, bags: 2, tank: 3, camera: 4, phone: 5, vest: 6, suit: 7, briefcase: 8, cane: 9, apron: 10, fireCoat: 11, policeGear: 12, suitCase: 13, crew: 15 } as const;
export const HAT_KIND = { brimmed: 0, cap: 1, hard: 2, fire: 3 } as const;
/** Poses that replace the walking or standing one. */
export const POSE = { none: 0, phone: 1, photo: 2, sit: 3, talk: 4, run: 5, hose: 6, carry: 7, text: 8, direct: 9, cover: 10, stagger: 11, crawl: 12, flinch: 13, look: 14, sprint: 15, scramble: 16 } as const;

/** All the people in view: one instanced mesh with per-person attributes. */
/** A colour as one whole number (exact in a float). */
const pack = (c: THREE.Color): number => (Math.round(c.r * 255) << 16) | (Math.round(c.g * 255) << 8) | Math.round(c.b * 255);

export class HumanCrowd {
  readonly mesh: THREE.InstancedMesh;
  private readonly attrs: { colours: THREE.InstancedBufferAttribute; anim: THREE.InstancedBufferAttribute; look: THREE.InstancedBufferAttribute; extra: THREE.InstancedBufferAttribute };

  constructor(readonly capacity: number, far = false) {
    const geo = humanGeometry(far);
    const inst = (size: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    this.attrs = { colours: inst(4), anim: inst(4), look: inst(4), extra: inst(4) };
    geo.setAttribute('aC1', this.attrs.colours);
    geo.setAttribute('aAnim', this.attrs.anim);
    geo.setAttribute('aLook', this.attrs.look);
    geo.setAttribute('aExtra', this.attrs.extra);
    const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, vertexColors: true });
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${VERT_DECL}`)
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvec3 hPos = position;\nhumanPose(hPos, objectNormal);')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = hPos;')
        .replace('#include <color_vertex>', '#if defined( USE_COLOR )\nvColor = vec4( humanColor(), 1.0 );\n#endif');
    };
    mat.customProgramCacheKey = () => 'godtown-human-v3';
    this.mesh = new THREE.InstancedMesh(geo, mat, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
  }

  /** Sets person `i`: where they stand (matrix), what they wear, and the pose (walk phase, how far into a walk, idle clock, stride length). */
  set(i: number, m: THREE.Matrix4, look: HumanLook, phase: number, walk: number, idle: number, stride: number, pose = 0): void {
    this.mesh.setMatrixAt(i, m);
    const a = this.attrs;
    a.colours.setXYZW(i, pack(look.shirt), pack(look.pants), pack(look.skin), pack(look.hair));
    a.anim.setXYZW(i, phase, walk, idle, stride);
    // (the hat's colour rides in the same number as whether there is a hat: zero for none, colour + 1 for one)
    a.look.setXYZW(i, look.hairStyle, look.longSleeves ? 1 : 0, look.hat ? pack(look.hat) + 1 : 0, look.skirt ? 1 : 0);
    a.extra.setXYZW(i, pose + (look.stoop ? 32 : 0), look.acc, look.accColor ? pack(look.accColor) + 1 : 0, look.hatKind);
  }

  /** Finishes a frame with `count` people. */
  finish(count: number): void {
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
    for (const a of Object.values(this.attrs)) a.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
