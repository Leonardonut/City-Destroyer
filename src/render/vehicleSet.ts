import * as THREE from 'three';
import { VEHICLES, VEHICLE_KINDS, type VehicleKind, type VehicleLook } from '../sim/vehicles';
import { ball, bake, box, wheel, type Part } from './props';

// Body parts are '#ffffff' (the instance colour is the paint); everything else keeps its own dark colour.
const W = '#ffffff';
const GLASS = '#1c2530';
const TYRE = '#15151a';
const TRIM = '#2a2d33';
const HEAD = '#fff3c0';
const TAIL = '#c0392b';

const lamps = (len: number, width: number, y: number): Part[] => [
  box(0.08, 0.18, 0.4, len / 2, y, width / 2 - 0.3, HEAD),
  box(0.08, 0.18, 0.4, len / 2, y, -width / 2 + 0.3, HEAD),
  box(0.08, 0.18, 0.4, -len / 2, y, width / 2 - 0.3, TAIL),
  box(0.08, 0.18, 0.4, -len / 2, y, -width / 2 + 0.3, TAIL),
];
const tyres = (xs: number[], z: number, y: number, r: number, w: number): Part[] => xs.flatMap((x) => [wheel(x, y, z, r, w, TYRE), wheel(x, y, -z, r, w, TYRE)]);

/** A motorcycle without anyone on it (the one that is parked or wrecked), and the rider who sits on it when it is on the road. */
const motorcycleBody = (): Part[] => [
  wheel(0.75, 0.33, 0, 0.33, 0.14, TYRE), wheel(-0.75, 0.33, 0, 0.33, 0.14, TYRE), box(0.9, 0.3, 0.28, 0, 0.66, 0, W), box(0.55, 0.1, 0.26, -0.55, 0.78, 0, TRIM),
  box(0.5, 0.3, 0.3, 0.1, 0.42, 0, '#555a60'), box(0.1, 0.06, 0.7, 0.55, 0.98, 0, TRIM), box(0.08, 0.6, 0.08, 0.7, 0.6, 0, TRIM),
];
const motorcycleRider = (): Part[] => [
  box(0.35, 0.6, 0.4, -0.35, 1.2, 0, '#2b2f3a'), box(0.5, 0.18, 0.18, -0.1, 0.92, 0.18, '#2b2f3a'), box(0.5, 0.18, 0.18, -0.1, 0.92, -0.18, '#2b2f3a'), ball(0.2, -0.2, 1.68, 0, '#2a2a2a'),
];
/** The key of the riderless motorcycle's mesh. */
const EMPTY_MOTORCYCLE = 'motorcycle-empty';

/** The look of each kind of vehicle: origin on the ground, facing +x, about the length and width in `VEHICLES`. */
const PARTS: Partial<Record<VehicleKind, () => Part[]>> = {
  sedan: () => [
    box(4.2, 0.65, 1.8, 0, 0.7, 0, W), box(2.3, 0.6, 1.62, -0.25, 1.28, 0, W), box(1.9, 0.42, 1.66, -0.25, 1.32, 0, GLASS),
    ...tyres([1.3, -1.3], 0.9, 0.36, 0.36, 0.26), ...lamps(4.24, 1.8, 0.75),
  ],
  hatchback: () => [
    box(3.7, 0.62, 1.7, 0, 0.68, 0, W), box(2.1, 0.66, 1.56, -0.3, 1.28, 0, W), box(1.8, 0.46, 1.6, -0.3, 1.32, 0, GLASS),
    ...tyres([1.15, -1.15], 0.84, 0.34, 0.34, 0.24), ...lamps(3.74, 1.7, 0.72),
  ],
  suv: () => [
    box(4.7, 0.9, 1.92, 0, 0.95, 0, W), box(3.3, 0.78, 1.8, -0.3, 1.74, 0, W), box(2.9, 0.5, 1.84, -0.3, 1.78, 0, GLASS), box(2.6, 0.06, 0.08, -0.3, 2.16, 0.7, TRIM), box(2.6, 0.06, 0.08, -0.3, 2.16, -0.7, TRIM),
    box(0.12, 0.32, 1.7, 2.36, 0.55, 0, TRIM), ...tyres([1.45, -1.45], 0.96, 0.43, 0.43, 0.3), ...lamps(4.74, 1.9, 0.95),
  ],
  pickup: () => [
    box(5.2, 0.55, 1.95, 0, 0.75, 0, W), box(1.9, 0.85, 1.85, 0.8, 1.5, 0, W), box(1.5, 0.48, 1.88, 0.75, 1.55, 0, GLASS),
    box(2.2, 0.4, 0.1, -1.5, 1.2, 0.92, W), box(2.2, 0.4, 0.1, -1.5, 1.2, -0.92, W), box(0.1, 0.4, 1.9, -2.55, 1.2, 0, W), box(2.2, 0.05, 1.74, -1.5, 1.0, 0, TRIM),
    ...tyres([1.6, -1.6], 0.96, 0.43, 0.43, 0.3), ...lamps(5.24, 1.95, 0.85),
  ],
  sports: () => [
    box(4.2, 0.48, 1.85, 0, 0.55, 0, W), box(1.7, 0.36, 1.5, -0.2, 0.96, 0, W), box(1.45, 0.28, 1.54, -0.2, 0.98, 0, GLASS),
    box(0.35, 0.05, 1.6, -1.95, 1.0, 0, W), box(0.06, 0.2, 0.06, -1.95, 0.88, 0.6, TRIM), box(0.06, 0.2, 0.06, -1.95, 0.88, -0.6, TRIM),
    ...tyres([1.3, -1.3], 0.88, 0.33, 0.33, 0.3), ...lamps(4.24, 1.85, 0.6),
  ],
  van: () => [
    box(4.6, 1.7, 1.95, -0.3, 1.4, 0, W), box(0.9, 0.95, 1.9, 2.4, 0.95, 0, W), box(0.08, 0.6, 1.7, 2.06, 1.75, 0, GLASS), box(0.9, 0.5, 1.97, 1.5, 1.72, 0, GLASS),
    ...tyres([1.6, -1.6], 0.94, 0.38, 0.38, 0.26), ...lamps(5.2, 1.95, 0.8),
  ],
  taxi: () => [
    box(4.2, 0.65, 1.8, 0, 0.7, 0, W), box(2.3, 0.6, 1.62, -0.25, 1.28, 0, W), box(1.9, 0.42, 1.66, -0.25, 1.32, 0, GLASS),
    box(2.0, 0.07, 1.82, -0.1, 0.78, 0, '#2a2a2a'), ...tyres([1.3, -1.3], 0.9, 0.36, 0.36, 0.26), ...lamps(4.24, 1.8, 0.75),
  ],
  police: () => [
    box(4.4, 0.65, 1.86, 0, 0.7, 0, W), box(2.3, 0.6, 1.64, -0.25, 1.28, 0, W), box(1.9, 0.42, 1.68, -0.25, 1.32, 0, GLASS),
    box(2.4, 0.2, 1.88, -0.1, 0.8, 0, '#1d3c78'), box(1.3, 0.04, 1.2, 1.5, 1.04, 0, '#1d3c78'), ...tyres([1.3, -1.3], 0.92, 0.37, 0.37, 0.26), ...lamps(4.44, 1.86, 0.75),
  ],
  bus: () => [
    box(11.2, 2.3, 2.5, 0, 1.75, 0, W), box(10.8, 0.15, 2.3, 0, 2.95, 0, W), box(10.4, 0.85, 2.54, 0, 2.3, 0, GLASS), box(0.08, 1.2, 2.2, 5.62, 2.1, 0, GLASS),
    box(11.22, 0.22, 2.52, 0, 1.15, 0, W), ...tyres([3.6, -3.5], 1.1, 0.52, 0.52, 0.32), ...lamps(11.24, 2.5, 0.95),
  ],
  truck: () => [
    box(7.6, 0.35, 2.3, 0, 0.7, 0, TRIM), box(2.0, 1.7, 2.35, 2.8, 1.75, 0, W), box(0.1, 0.8, 2.1, 3.82, 2.1, 0, GLASS), box(1.2, 0.6, 2.38, 3.1, 2.15, 0, GLASS),
    box(5.1, 2.6, 2.45, -0.9, 2.3, 0, '#e9e9e6'), ...tyres([2.9, -1.3, -2.6], 1.1, 0.5, 0.45, 0.32), ...lamps(7.6, 2.3, 0.9),
  ],
  motorcycle: () => [...motorcycleBody(), ...motorcycleRider()],
  firetruck: () => [
    box(9.2, 0.4, 2.5, 0, 0.75, 0, TRIM), box(2.4, 2.0, 2.5, 3.1, 1.95, 0, '#c2271d'), box(0.1, 0.9, 2.2, 4.32, 2.35, 0, GLASS), box(1.4, 0.7, 2.52, 3.2, 2.4, 0, GLASS),
    box(6.4, 1.9, 2.5, -1.4, 1.9, 0, '#c2271d'), box(6.42, 0.22, 2.52, -1.4, 1.55, 0, '#f3f3f3'), box(2.4, 0.22, 2.52, 3.1, 1.5, 0, '#f3f3f3'),
    box(5.6, 0.14, 0.5, -1.2, 3.0, 0.5, '#aeb4ba'), box(5.6, 0.14, 0.5, -1.2, 3.0, -0.5, '#aeb4ba'), box(5.6, 0.1, 0.1, -1.2, 3.1, 0, '#d8dce0'),
    box(1.2, 0.9, 0.5, -3.6, 1.2, 1.2, '#9ea4aa'), ...tyres([3.1, -1.0, -2.8], 1.1, 0.55, 0.5, 0.36), ...lamps(9.24, 2.5, 1.0),
  ],
};

/** A flashing or glowing lamp on a vehicle: a box in its own frame, and (for blinkers and light bars) which beat it is on. */
interface Lamp {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  d: number;
  color: number;
  /** 0: always lit; 1 and 2: the two halves of a flashing pair (lit on alternate beats). */
  beat: 0 | 1 | 2;
}

const bar = (x: number, y: number, a: number, b: number): Lamp[] => [
  { x, y, z: 0.45, w: 0.3, h: 0.14, d: 0.5, color: a, beat: 1 },
  { x, y, z: -0.45, w: 0.3, h: 0.14, d: 0.5, color: b, beat: 2 },
];

/** Lamps a kind carries when its siren or lights are on (police and fire engines), and always (a taxi's roof sign). */
const FLASHERS: Partial<Record<VehicleKind, Lamp[]>> = {
  police: [...bar(-0.2, 1.68, 0xff2a1a, 0x2a5bff), { x: 2.2, y: 0.95, z: 0.5, w: 0.1, h: 0.1, d: 0.3, color: 0xff2a1a, beat: 1 }, { x: 2.2, y: 0.95, z: -0.5, w: 0.1, h: 0.1, d: 0.3, color: 0x2a5bff, beat: 2 }],
  firetruck: [...bar(3.3, 3.2, 0xff2a1a, 0xffffff), ...bar(-4.4, 3.0, 0xff2a1a, 0xffffff), { x: 4.4, y: 1.0, z: 1.0, w: 0.1, h: 0.16, d: 0.3, color: 0xff2a1a, beat: 1 }, { x: 4.4, y: 1.0, z: -1.0, w: 0.1, h: 0.16, d: 0.3, color: 0xffffff, beat: 2 }],
};
const STEADY: Partial<Record<VehicleKind, Lamp[]>> = {
  taxi: [{ x: -0.25, y: 1.78, z: 0, w: 0.5, h: 0.18, d: 0.34, color: 0xfff2a0, beat: 0 }],
};
/** Amber hazard blinkers at the corners, lit while a vehicle stands at a stop with its flashers on. */
const hazards = (len: number, width: number, y: number): Lamp[] =>
  [1, -1].flatMap((sx) => [1, -1].map((sz) => ({ x: (sx * len) / 2, y, z: (sz * width) / 2 - sz * 0.15, w: 0.1, h: 0.14, d: 0.22, color: 0xffa21a, beat: 1 as const })));

/** The model of a kind of vehicle (for things that draw vehicles themselves, like parked cars). */
export function vehicleGeometry(kind: VehicleKind): THREE.BufferGeometry {
  return bake(PARTS[kind]!());
}

/** How many of each kind can be drawn at once (the common kinds need many, the rare ones few). */
const CAPACITY: Record<string, number> = {
  sedan: 900, hatchback: 600, suv: 600, pickup: 300, sports: 200, van: 300, taxi: 200, bus: 80, truck: 120, motorcycle: 300, [EMPTY_MOTORCYCLE]: 300, police: 100, firetruck: 40,
};
const MAX_LAMPS = 2400;
const MAX_DOORS = 120;
const Y_AXIS = new THREE.Vector3(0, 1, 0);

/**
 * What a damaged vehicle looks like. All of it is done in the vehicle's shader from four numbers per instance (damage, the parts that
 * are gone, scorching, and a seed that makes every wreck different): the panels are crumpled and the roof sags, the glass is cracked or
 * knocked out, doors, bumpers and the bonnet that have been torn off show the dark inside of the car, and soot blackens it in patches.
 */
const DMG_VERT_COMMON = [
  'attribute vec4 aDmg;',
  'varying vec4 vDmg;',
  'varying vec3 vRaw;',
  'varying vec3 vMod;',
].join(String.fromCharCode(10));
const DMG_VERT_MAIN = [
  'vDmg = aDmg;',
  'vRaw = color;',
  'vMod = position;',
  'if (aDmg.x > 0.02) {',
  '  float hh = fract(sin(dot(floor(position * 2.0) + aDmg.w * 17.0, vec3(12.9898, 78.233, 37.719))) * 43758.5453);',
  '  transformed += normal * (hh - 0.35) * aDmg.x * 0.22;',
  '  transformed.y -= aDmg.x * 0.22 * smoothstep(0.8, 1.6, position.y);',
  '}',
].join(String.fromCharCode(10));
const DMG_FRAG_COMMON = [
  'uniform vec2 uDim;',
  'varying vec4 vDmg;',
  'varying vec3 vRaw;',
  'varying vec3 vMod;',
  'float dmgHash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }',
].join(String.fromCharCode(10));
const DMG_FRAG_MAIN = [
  '{',
  '  float dm = vDmg.x; int pm = int(vDmg.y + 0.5); float sc = vDmg.z; float sd = vDmg.w;',
  '  if (dm > 0.02 || pm != 0 || sc > 0.02) {',
  '    bool glass = vRaw.b - vRaw.r > 0.06 && vRaw.r < 0.15;',
  '    float L = uDim.x; float W = uDim.y;',
  '    float nn = dmgHash(floor(vMod * 3.0) + sd * 31.0);',
  '    if (glass) {',
  '      float web = abs(sin(vMod.x * 7.0 + vMod.z * 5.0 + sd * 9.0)) * abs(sin(vMod.z * 9.0 - vMod.y * 6.0 + sd * 5.0));',
  '      float crack = 1.0 - smoothstep(0.0, 0.07, web);',
  '      if (dm > 0.25) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.66, 0.68), crack * min(1.0, dm * 1.3));',
  '      if ((pm & 32) != 0 || (dm > 0.6 && nn > 1.15 - dm)) diffuseColor.rgb = vec3(0.01);',
  '    } else {',
  '      bool gone = false;',
  '      float side = vMod.z / (0.5 * W);',
  '      if ((pm & 1) != 0 && side > 0.55 && abs(vMod.x) < 0.2 * L && vMod.y > 0.4 && vMod.y < 1.5) gone = true;',
  '      if ((pm & 2) != 0 && side < -0.55 && abs(vMod.x) < 0.2 * L && vMod.y > 0.4 && vMod.y < 1.5) gone = true;',
  '      if ((pm & 4) != 0 && vMod.x > 0.4 * L && vMod.y < 0.95) gone = true;',
  '      if ((pm & 8) != 0 && vMod.x < -0.4 * L && vMod.y < 0.95) gone = true;',
  '      if ((pm & 16) != 0 && vMod.x > 0.12 * L && vMod.x < 0.42 * L && vMod.y > 0.8) gone = true;',
  '      if (gone) diffuseColor.rgb = vec3(0.02, 0.018, 0.016);',
  '      float blot = smoothstep(0.25, 0.75, dmgHash(floor(vMod * 1.6) + sd * 7.0) * 0.6 + 0.4 * nn);',
  '      diffuseColor.rgb *= 1.0 - clamp(sc * (0.35 + 0.65 * blot), 0.0, 0.92);',
  '    }',
  '  }',
  '}',
].join(String.fromCharCode(10));

export interface VehicleDraw {
  /** 0..1: how battered it is (dented and darkened). */
  damage?: number;
  /** The parts torn off (see `PART`), how scorched it is (0..1) and a number that makes each wreck different. */
  parts?: number;
  scorch?: number;
  seed?: number;
  /** Lights flashing: police and fire engines with their lights on. */
  lights?: boolean;
  /** Standing at a stop with hazard blinkers going (a bus, a taxi, a delivery truck). */
  dwelling?: boolean;
  /** Nobody is on it: a parked or wrecked motorcycle is drawn without its rider. */
  empty?: boolean;
  /** The driver's door stands open (the driver ran): the real door is left off and a panel is drawn swung out from the front edge. */
  doorOpen?: boolean;
}

/**
 * Every vehicle on the road, drawn as instanced meshes, one per kind (sedan, hatchback, SUV, pickup, sports car, van, taxi,
 * bus, delivery truck, motorcycle, police car and fire engine). Cars are painted with the instance
 * colour, damaged ones are dented (squashed) and darkened, and lamps (roof lights, a taxi's sign, hazard blinkers) are drawn
 * as a second small mesh. Call `begin`, `add` for each vehicle, then `end`, each frame; the callers share one set.
 */
export class VehicleSet {
  readonly group = new THREE.Group();
  private readonly meshes = new Map<string, THREE.InstancedMesh>();
  private readonly counts = new Map<string, number>();
  private readonly lamps: THREE.InstancedMesh;
  private lampCount = 0;
  /** Open doors: a slab swung out from the front edge of where the driver's door was. */
  private readonly doors: THREE.InstancedMesh;
  private doorCount = 0;
  private time = 0;
  private readonly m = new THREE.Matrix4();
  private readonly local = new THREE.Matrix4();
  private readonly dent = new THREE.Vector3();
  private readonly pos = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();
  private readonly c = new THREE.Color();
  private readonly wreck = new THREE.Color('#34312f');
  private readonly door = new THREE.Matrix4();
  private readonly dmg = new Map<string, THREE.InstancedBufferAttribute>();

  constructor() {
    for (const key of [...VEHICLE_KINDS, EMPTY_MOTORCYCLE]) {
      const kind = (key === EMPTY_MOTORCYCLE ? 'motorcycle' : key) as VehicleKind;
      const geo = key === EMPTY_MOTORCYCLE ? bake(motorcycleBody()) : vehicleGeometry(kind);
      const cap = CAPACITY[key];
      const dmg = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
      dmg.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aDmg', dmg);
      this.dmg.set(key, dmg);
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
      const dim = new THREE.Vector2(VEHICLES[kind].len, VEHICLES[kind].width);
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uDim = { value: dim };
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', ['#include <common>', DMG_VERT_COMMON].join(String.fromCharCode(10)))
          .replace('#include <begin_vertex>', ['#include <begin_vertex>', DMG_VERT_MAIN].join(String.fromCharCode(10)));
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', ['#include <common>', DMG_FRAG_COMMON].join(String.fromCharCode(10)))
          .replace('#include <color_fragment>', ['#include <color_fragment>', DMG_FRAG_MAIN].join(String.fromCharCode(10)));
      };
      mat.customProgramCacheKey = () => `godtown-vehicle-damage-${kind}`; // (the riderless motorcycle shares the motorcycle's program)
      const mesh = new THREE.InstancedMesh(geo, mat, cap);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.meshes.set(key, mesh);
      this.counts.set(key, 0);
      this.group.add(mesh);
    }
    this.lamps = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }), MAX_LAMPS);
    this.lamps.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_LAMPS * 3), 3);
    this.lamps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.lamps.count = 0;
    this.lamps.frustumCulled = false;
    this.group.add(this.lamps);
    this.doors = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.15 }), MAX_DOORS);
    this.doors.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DOORS * 3), 3);
    this.doors.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.doors.count = 0;
    this.doors.frustumCulled = false;
    this.group.add(this.doors);
  }

  /** `seconds` is the wall clock (lights flash by it). */
  begin(seconds: number): void {
    for (const k of this.counts.keys()) this.counts.set(k, 0);
    this.lampCount = 0;
    this.doorCount = 0;
    this.time = seconds;
  }

  /** Draws a vehicle standing as `base` places it (position, heading, resting on the ground). */
  add(look: VehicleLook, base: THREE.Matrix4, draw: VehicleDraw = {}): void {
    const kind = (this.meshes.has(look.kind) ? look.kind : 'sedan') as VehicleKind;
    const key = draw.empty && kind === 'motorcycle' ? EMPTY_MOTORCYCLE : kind;
    const mesh = this.meshes.get(key)!;
    const i = this.counts.get(key)!;
    if (i >= CAPACITY[key]) return;
    this.counts.set(key, i + 1);
    const damage = draw.damage ?? 0;
    this.m.copy(base);
    if (damage > 0.02) this.m.scale(this.dent.set(1, 1 - 0.16 * damage, 1 - 0.06 * damage));
    mesh.setMatrixAt(i, this.m);
    this.c.setHex(look.color);
    if (damage > 0.02) this.c.lerp(this.wreck, Math.min(0.85, damage * 0.9));
    mesh.setColorAt(i, this.c);
    this.dmg.get(key)!.setXYZW(i, damage, draw.parts ?? 0, draw.scorch ?? 0, draw.seed ?? 0);
    // lamps: roof lights while flashing, a taxi's sign, blinkers while standing at a stop
    const lit = draw.lights ? FLASHERS[kind] : undefined;
    const beat = Math.floor(this.time * (kind === 'firetruck' ? 5 : 6)) % 2 === 0 ? 1 : 2;
    const blink = Math.floor(this.time * 2) % 2 === 0;
    if (lit) for (const l of lit) this.lamp(l, beat === l.beat);
    if (draw.doorOpen && this.doorCount < MAX_DOORS && VEHICLES[kind]) {
      // hinged at the front edge of the door (0.2 of the length ahead of the middle), swung out about 65 degrees on the left, a slab of the door's size
      const spec = VEHICLES[kind];
      const dl = spec.len * 0.4;
      this.local.compose(this.pos.set(0.2 * spec.len, 0.95, spec.width / 2), this.quat.setFromAxisAngle(Y_AXIS, 1.15), this.dent.set(1, 1, 1));
      this.local.multiply(this.door.makeTranslation(-dl / 2, 0, 0)).multiply(this.door.makeScale(dl, 0.75, 0.05)).premultiply(this.m);
      this.doors.setMatrixAt(this.doorCount, this.local);
      this.doors.setColorAt(this.doorCount, this.c.setHex(look.color));
      this.doorCount++;
    }
    const steady = STEADY[kind];
    if (steady) for (const l of steady) this.lamp(l, true);
    if (draw.dwelling && blink && VEHICLES[kind]) for (const l of hazards(VEHICLES[kind].len, VEHICLES[kind].width, kind === 'bus' || kind === 'truck' ? 1.0 : 0.8)) this.lamp(l, true);
  }

  private lamp(l: Lamp, on: boolean): void {
    if (!on || this.lampCount >= MAX_LAMPS) return;
    this.local.compose(this.pos.set(l.x, l.y, l.z), this.quat.identity(), this.dent.set(l.w, l.h, l.d));
    this.lamps.setMatrixAt(this.lampCount, this.local.premultiply(this.m));
    this.lamps.setColorAt(this.lampCount, this.c.setHex(l.color));
    this.lampCount++;
  }

  end(): void {
    for (const [kind, mesh] of this.meshes) {
      mesh.count = this.counts.get(kind)!;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
      this.dmg.get(kind)!.needsUpdate = true;
    }
    this.lamps.count = this.lampCount;
    this.lamps.instanceMatrix.needsUpdate = true;
    this.lamps.instanceColor!.needsUpdate = true;
    this.doors.count = this.doorCount;
    this.doors.instanceMatrix.needsUpdate = true;
    this.doors.instanceColor!.needsUpdate = true;
  }

  /** The vehicles drawn of each kind last frame (for the inspector and tests). */
  drawn(): Record<string, number> {
    return Object.fromEntries(this.counts);
  }

  dispose(): void {
    for (const mesh of [...this.meshes.values(), this.lamps, this.doors]) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
  }
}
