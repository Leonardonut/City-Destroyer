import * as THREE from 'three';
import { LITTER, LOOKS, pickSurface, WATER } from './surfaceDebris';
import { MAX_CHUNKS, type Collapses, type Effect } from '../sim/collapse';
import { shardPool, triangulate, type Shard } from '../sim/fracture';
import { FURNITURE } from '../sim/furniture';
import { furnitureGeometry } from './furnitureGeo';
import type { Ground } from '../sim/ground';
import { makeRng } from '../sim/rng';
import { boxGeometry, FACADE_INDEX } from './buildingsView';
import { drawPuff, finishSmoke, puff as makePuff, smokeMesh, stepPuff, wind, type SmokePuff } from './smoke';

const PUFFS = 1800;
/** Loose bits (jagged chunks, plates, chips, bricks and bars) and slivers of glass the view will hold at once. */
export const BITS = 2600;
const SHARDS = 1400;
const HEAPS = 200;
const GRAVITY = 22;
/** Seconds a loose bit lies still before it starts to shrink away (plus up to 2.5 more), how long the shrinking takes, and the longest any bit lasts. */
const LIE = 2;
const FADE = 1.2;
const MAX_AGE = 11;
const UP = new THREE.Vector3(0, 1, 0);

const DUST = ['#b9ae9b', '#a79d8d', '#c4baa8', '#9d9385'].map((c) => new THREE.Color(c));
const SMOKE = ['#5b5753', '#6e6a65', '#7f7b75', '#4c4845'].map((c) => new THREE.Color(c));
const GLASS = ['#d6ecff', '#b8d8f2', '#eaf6ff'].map((c) => new THREE.Color(c));
const CONCRETE = ['#8d8b86', '#a19f99', '#76746f', '#b3b0a8'].map((c) => new THREE.Color(c));
const STEEL = ['#3b3f45', '#4a4f57', '#7a4a32', '#5c5f66'].map((c) => new THREE.Color(c));

/**
 * The shapes a loose bit of wreckage can have, as the mesh that draws each: a brick, a long beam or bar, and several different jagged
 * shapes (made by fracturing a box, see `shardPool`) of rough chunk, broken floor plate and small chip, so no two pieces look alike.
 */
const CHUNK_SHAPES = 6;
const PLATE_SHAPES = 3;
const CHIP_SHAPES = 4;
const BRICK = 0;
const BEAM = 1;
const CHUNK0 = 2;
const PLATE0 = CHUNK0 + CHUNK_SHAPES;
const CHIP0 = PLATE0 + PLATE_SHAPES;
const SHAPES = CHIP0 + CHIP_SHAPES;
const chunkShape = () => CHUNK0 + Math.floor(Math.random() * CHUNK_SHAPES);
const plateShape = () => PLATE0 + Math.floor(Math.random() * PLATE_SHAPES);
const chipShape = () => CHIP0 + Math.floor(Math.random() * CHIP_SHAPES);

interface Shard3 {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size: number;
  spin: number;
  axis: THREE.Vector3;
  q: THREE.Quaternion;
  yaw: number;
  down: boolean;
  /** A fixed random number, for the sliver's proportions. */
  seed: number;
  color: THREE.Color;
}

/** A loose bit of wreckage: no body of its own in the physics, just thrown, tumbled, bounced and slid by this view, then shrunk away. */
interface Bit {
  /** The mesh that draws it (see the shapes above). */
  shape: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Full size along each of its own axes, metres. */
  sx: number;
  sy: number;
  sz: number;
  q: THREE.Quaternion;
  axis: THREE.Vector3;
  /** Tumbling rate, radians a second, about `axis`. */
  spin: number;
  /** The way it faces when it has settled flat. */
  yaw: number;
  /** The ground height where it last touched down. */
  gy: number;
  age: number;
  still: boolean;
  /** Seconds lying still, and how long it lies before it goes. */
  rest: number;
  hold: number;
  fading: boolean;
  fade: number;
  color: THREE.Color;
}

const smooth = (t: number) => {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
};
const hash = (n: number, k = 0) => {
  const x = Math.sin(n * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const rand = (a: number, b: number) => a + Math.random() * (b - a);

/** A lumpy mound: a half-icosphere with its points pushed in and out (same lumps every time). */
function heapGeometry(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, 2);
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const k = 0.78 + 0.4 * hash(Math.round(x * 40) + Math.round(z * 57) * 13, Math.round(y * 33));
    pos.setXYZ(i, x * k, Math.max(0, y) * k * (0.8 + 0.4 * hash(i, 5)), z * k);
  }
  g.computeVertexNormals();
  return g;
}

/** Flat-shaded geometry for a jagged shard (already fitted to the unit cube centred on the origin). */
function shardGeometry(s: Shard): THREE.BufferGeometry {
  const { position, normal } = triangulate(s);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  return g;
}

/** How far the lowest corner of an oriented box (full sizes sx, sy, sz) hangs below its centre. */
function reach(q: THREE.Quaternion, sx: number, sy: number, sz: number): number {
  const { x, y, z, w } = q;
  return (Math.abs(2 * (x * y + w * z)) * sx + Math.abs(1 - 2 * (x * x + z * z)) * sy + Math.abs(2 * (y * z - w * x)) * sz) * 0.5;
}

/**
 * Draws the wrecks of buildings: the big pieces of a falling building as boxes carrying the building's own walls and windows (drawn by
 * the same facade shader, so the lit windows tumble down with it), the lumps, plates and rubble they break into as jagged pieces of
 * concrete (every one a different shape, cut out of a fractured box), heaps of rubble, and, as a building comes down, a burst of loose
 * bricks, jagged chunks, plates, beams and chips that bounce and tumble across the ground, a spray of glass slivers, and a wave of dust
 * that rolls out from the foot of it. The loose bits and the dust fade away a few seconds later so the city does not fill up.
 * Everything comes from the simulation's `Collapses`; this keeps no state of its own but the particles.
 */
export class DebrisView {
  readonly group = new THREE.Group();
  private readonly pieces: THREE.InstancedMesh;
  private readonly heaps: THREE.InstancedMesh;
  private readonly puffMesh: THREE.InstancedMesh;
  private readonly shardMesh: THREE.InstancedMesh;
  private readonly bitMeshes: THREE.InstancedMesh[];
  /** Jagged meshes for the physics pieces that are not window walls: concrete lumps and rubble blocks, and broken plates. */
  private readonly lumpMeshes: THREE.InstancedMesh[];
  private readonly plateMeshes: THREE.InstancedMesh[];
  /** The furniture that spills out of a building, a mesh for each kind. */
  private readonly furnMeshes = new Map<string, THREE.InstancedMesh>();
  private readonly facade: THREE.InstancedBufferAttribute;
  private readonly misc: THREE.InstancedBufferAttribute;
  private readonly outage: THREE.InstancedBufferAttribute;
  /** The clock the windows' lights run on (see `BuildingsView.clock`): a falling building's power fails when it begins to fall. */
  private windows = 100;
  private readonly puffs: SmokePuff[] = [];
  /** The clock the wind and the swirl of the smoke run on (seconds the view has been drawing). */
  private clock = 0;
  private readonly breeze = { x: 0, z: 0 };
  /** How bright the day is, 0..1 (smoke is not lit, so it is dimmed at night). */
  light = 1;
  private readonly shards: Shard3[] = [];
  private readonly bits: Bit[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly dq = new THREE.Quaternion();
  private readonly qf = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private readonly off = new THREE.Vector3();
  private trail = 0;
  /** Heavy crashes announced since the last time the caller drained this (it plays their sound). */
  readonly crashes: Effect[] = [];
  /** Pieces drawn last frame (for the inspector). */
  drawn = 0;
  /** Loose bits in flight or lying about (for the inspector and the tests). */
  get looseBits(): number {
    return this.bits.length;
  }

  constructor(makeFacade: (deform: boolean) => THREE.MeshStandardMaterial) {
    const cap = MAX_CHUNKS + 16;
    const geo = boxGeometry(cap);
    this.facade = geo.getAttribute('aFacade') as THREE.InstancedBufferAttribute;
    this.misc = geo.getAttribute('aMisc') as THREE.InstancedBufferAttribute;
    this.outage = geo.getAttribute('aOutage') as THREE.InstancedBufferAttribute;
    this.pieces = this.instanced(geo, makeFacade(false), cap, true);
    const mound = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, flatShading: true });
    this.heaps = this.instanced(heapGeometry(), mound, HEAPS, true);
    this.puffMesh = smokeMesh(PUFFS);
    this.group.add(this.puffMesh);
    // (glass is one ragged sliver, made long or wide, thin or fat, by the size each piece is given)
    const rng = makeRng(1, 'debris-shards');
    const chunks = shardPool('chunk', CHUNK_SHAPES, rng).map(shardGeometry);
    const plates = shardPool('plate', PLATE_SHAPES, rng).map(shardGeometry);
    const chips = shardPool('chip', CHIP_SHAPES, rng).map(shardGeometry);
    const sliver = shardGeometry(shardPool('glass', 1, rng)[0]);
    this.shardMesh = this.instanced(sliver, new THREE.MeshBasicMaterial({ color: '#ffffff', side: THREE.DoubleSide }), SHARDS, true);
    const rough = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.95, flatShading: true });
    const box = new THREE.BoxGeometry(1, 1, 1);
    const shapes: THREE.BufferGeometry[] = [];
    shapes[BRICK] = box;
    shapes[BEAM] = box;
    chunks.forEach((g, i) => (shapes[CHUNK0 + i] = g));
    plates.forEach((g, i) => (shapes[PLATE0 + i] = g));
    chips.forEach((g, i) => (shapes[CHIP0 + i] = g));
    this.bitMeshes = shapes.map((g) => this.instanced(g, rough, BITS, true));
    // (made last, so the order of the children above stays as it was)
    this.lumpMeshes = chunks.map((g) => this.instanced(g, rough, cap, true));
    this.plateMeshes = plates.map((g) => this.instanced(g, rough, cap, true));
    const wood = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85 });
    for (const kind of Object.keys(FURNITURE)) this.furnMeshes.set(kind, this.instanced(furnitureGeometry(kind), wood, 64, true));
  }

  private instanced(geo: THREE.BufferGeometry, mat: THREE.Material, cap: number, colors: boolean): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, mat, cap);
    if (colors) mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.frustumCulled = false; // (instances move about; the base geometry's bounds mean nothing)
    this.group.add(mesh);
    return mesh;
  }

  /** `dt` is real seconds; `windowClock` is the clock the facade shader runs on (the view's own, started at 100, if left out). */
  sync(col: Collapses, ground: Ground, dt: number, windowClock?: number): void {
    const step = Math.min(dt, 0.1);
    this.clock += step;
    this.windows = windowClock ?? 100 + this.clock;
    this.spawn(col, ground);
    this.pieceSet(col, step);
    this.heapSet(col, ground);
    this.puffSet(step);
    this.shardSet(step, ground);
    this.bitSet(step, ground);
  }

  // ---------------------------------------------------------------- the pieces of buildings

  private pieceSet(col: Collapses, step: number): void {
    let n = 0;
    let drawn = 0;
    const lumps = new Array<number>(this.lumpMeshes.length).fill(0);
    const plates = new Array<number>(this.plateMeshes.length).fill(0);
    const furn = new Map<string, number>();
    for (const c of col.debris.chunks) {
      const b = c.body;
      const f = Math.max(0.02, c.fade);
      if (c.kind === 'furniture') {
        // a table, a bed, a shelf...: its own shape, stretched to the size of the piece
        const mesh = this.furnMeshes.get(c.variant);
        const used = furn.get(c.variant) ?? 0;
        if (!mesh || used >= mesh.instanceMatrix.count) continue;
        this.m.compose(this.p.set(b.position.x, b.position.y, b.position.z), this.q.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w), this.s.set(c.w * f, c.h * f, c.d * f));
        mesh.setMatrixAt(used, this.m);
        mesh.setColorAt(used, this.c.setHex(c.color));
        furn.set(c.variant, used + 1);
        drawn++;
        continue;
      }
      if (c.kind === 'lump' || c.kind === 'block' || c.kind === 'slab') {
        // a jagged piece of concrete: one of the fractured shapes, stretched to the piece's size (its middle is the body's)
        const flat = c.kind === 'slab';
        const set = flat ? this.plateMeshes : this.lumpMeshes;
        const used = flat ? plates : lumps;
        const k = (c.id * 5 + Math.floor(hash(c.id) * 97)) % set.length;
        if (used[k] >= set[k].instanceMatrix.count) continue;
        this.m.compose(this.p.set(b.position.x, b.position.y, b.position.z), this.q.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w), this.s.set(c.w * f, c.h * f, c.d * f));
        set[k].setMatrixAt(used[k], this.m);
        set[k].setColorAt(used[k]++, this.c.setHex(c.color).offsetHSL(0, 0, (hash(c.id, 3) - 0.5) * 0.09));
        drawn++;
        // a heavy lump in flight trails a little dust
        if (c.state === 'live' && c.kind !== 'block' && this.trail > 0 && b.velocity.length() > 11) {
          this.trail--;
          this.puff(b.position.x, b.position.y, b.position.z, 0.6, 2, 1);
        }
        continue;
      }
      if (n >= this.pieces.instanceMatrix.count) break;
      // the box's origin is the middle of its bottom face
      this.off.set(0, (-c.h * f) / 2, 0).applyQuaternion(this.q.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w));
      this.m.compose(this.p.set(b.position.x + this.off.x, b.position.y + this.off.y, b.position.z + this.off.z), this.q, this.s.set(c.w * f, c.h * f, c.d * f));
      this.pieces.setMatrixAt(n, this.m);
      this.pieces.setColorAt(n, this.c.setHex(c.color));
      const kind = c.facade ? (FACADE_INDEX as Record<string, number>)[c.facade] ?? 7 : 7;
      this.facade.setXYZW(n, kind, c.bay, c.seed, 0);
      this.misc.setXYZW(n, 1, c.kind === 'section' || c.kind === 'wall' ? 0.15 : 0.3, c.offset, 0.4);
      // (the lights flicker and go out as it begins to come down)
      this.outage.setX(n, Math.max(1, this.windows - c.age + hash(c.id, 7) * 0.5));
      // a falling section trails dust
      if (c.state === 'live' && (c.kind === 'section' || c.kind === 'wall') && this.trail > 0 && b.velocity.length() > 9) {
        this.trail--;
        this.puff(b.position.x + (Math.random() - 0.5) * c.w * 0.8, b.position.y - c.h * 0.4, b.position.z + (Math.random() - 0.5) * c.d * 0.8, 0.8, 2.5, 1);
      }
      n++;
    }
    this.trail = Math.min(6, this.trail + Math.ceil(step * 90));
    this.drawn = n + drawn;
    this.pieces.count = n;
    this.pieces.instanceMatrix.needsUpdate = true;
    if (this.pieces.instanceColor) this.pieces.instanceColor.needsUpdate = true;
    this.facade.needsUpdate = true;
    this.misc.needsUpdate = true;
    this.outage.needsUpdate = true;
    for (const [meshes, counts] of [[this.lumpMeshes, lumps], [this.plateMeshes, plates]] as const)
      meshes.forEach((mesh, i) => {
        mesh.count = counts[i];
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      });
    for (const [kind, mesh] of this.furnMeshes) {
      mesh.count = furn.get(kind) ?? 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  private heapSet(col: Collapses, ground: Ground): void {
    let n = 0;
    for (const r of col.rubble) {
      if (n >= HEAPS) break;
      const f = Math.max(0.02, r.fade);
      this.m.compose(this.p.set(r.x, ground.y(r.x, r.z) - 0.15, r.z), this.q.setFromAxisAngle(UP, hash(r.id) * 6.28), this.s.set(r.r * f, r.h * f, r.r * f));
      this.heaps.setMatrixAt(n, this.m);
      this.heaps.setColorAt(n, this.c.setHex(r.color));
      n++;
    }
    this.heaps.count = n;
    this.heaps.instanceMatrix.needsUpdate = true;
    if (this.heaps.instanceColor) this.heaps.instanceColor.needsUpdate = true;
  }

  // ---------------------------------------------------------------- dust, smoke, glass and loose bits

  /** Turns what the simulation announced into particles. */
  private spawn(col: Collapses, ground: Ground): void {
    for (const e of col.effects.splice(0)) {
      const pow = 0.4 + 0.6 * e.power;
      const base = Math.max(e.y, ground.y(e.x, e.z));
      if (e.kind === 'dust') {
        const k = Math.min(22, Math.round((3 + e.size * 0.9) * pow));
        for (let i = 0; i < k; i++) {
          const a = Math.random() * Math.PI * 2;
          const r = Math.random() * e.size * 0.6;
          // (an explosion on the ground raises dust of the colour of the ground: grey off asphalt, pale off concrete, brown off earth)
          const pal = e.surfaces ? this.dustOf(e.surfaces) : undefined;
          this.puff(e.x + Math.cos(a) * r, base + Math.random() * 2, e.z + Math.sin(a) * r, e.size, 1.4 + e.size * 0.25 * pow, 0, pal);
        }
      } else if (e.kind === 'smoke') {
        const k = Math.min(16, 4 + Math.round(e.size * 0.5));
        for (let i = 0; i < k; i++) this.puff(e.x + (Math.random() - 0.5) * e.size, base + Math.random() * 3, e.z + (Math.random() - 0.5) * e.size, e.size * 0.7, 0.8, 2);
      } else if (e.kind === 'cloud') this.cloud(e, base, pow);
      else if (e.kind === 'debris') (e.surfaces ? this.groundBurst(e, base, pow, false) : this.burst(e, base, pow));
      else if (e.kind === 'frags') (e.surfaces ? this.groundBurst(e, base, pow, true) : this.fragments(e, base));
      else if (e.kind === 'splash') this.splash(e, base, pow);
      else if (e.kind === 'litter') this.litter(e, base);
      else if (e.kind === 'jet') this.jet(e, base);
      else if (e.kind === 'crash') this.crashes.push(e);
      else this.sprayGlass(e.x, e.y, e.z, e.size, e.power, Math.min(36, Math.round((8 + e.size * 2) * pow)));
    }
  }

  /** The dust colours of a mix of surfaces: those of one of them, drawn at random. */
  private dustOf(surfaces: readonly import('../sim/surface').Surface[]): THREE.Color[] | undefined {
    const s = pickSurface(surfaces, Math.random());
    return s ? LOOKS[s].dust : WATER;
  }

  /**
   * An explosion on the ground: bits of what the ground is made of, each bit from one of the surfaces the blast covers (so a blast on a
   * kerb throws asphalt and concrete, one on a river bank sand and earth): dark chunks, gravel and slabs off asphalt, pale chunks off
   * concrete, clods and turf off grass, earth off dirt, grains off sand, stone, whole bricks off brick. `fragments`: the many small
   * pieces that keep the motion of what broke.
   */
  private groundBurst(e: Effect, base: number, pow: number, fragments: boolean): void {
    const surfaces = e.surfaces!;
    const count = fragments ? Math.min(90, e.count ?? 20) : Math.min(80, Math.round((12 + e.size * 4.5) * pow));
    const scale = fragments ? 0.8 : 0.55 + Math.min(1, e.size * 0.05);
    for (let i = 0; i < count; i++) {
      const s = pickSurface(surfaces, Math.random());
      if (!s) break;
      const look = LOOKS[s];
      const roll = Math.random();
      const mix = look.mix;
      let shape: number;
      let size: [number, number, number];
      let color: THREE.Color;
      const pick = (list: THREE.Color[]) => list[Math.floor(Math.random() * list.length)].clone().offsetHSL(0, 0, rand(-0.04, 0.04));
      if (look.brick && roll < mix.brick) {
        shape = BRICK;
        size = [rand(0.3, 0.7) * scale, rand(0.15, 0.3) * scale, rand(0.2, 0.35) * scale];
        color = pick(look.brick);
      } else if (roll < mix.brick + mix.chunk) {
        shape = chunkShape();
        size = [rand(0.35, 1.3) * scale, rand(0.25, 0.8) * scale, rand(0.3, 1.1) * scale];
        color = pick(look.chunk);
      } else if (roll < mix.brick + mix.chunk + mix.plate) {
        shape = plateShape();
        size = [rand(0.6, 1.8) * scale, rand(0.08, 0.2) * scale, rand(0.5, 1.4) * scale];
        color = pick(look.plate);
      } else {
        shape = chipShape();
        size = [rand(0.1, 0.4) * scale, rand(0.08, 0.3) * scale, rand(0.1, 0.4) * scale];
        color = pick(look.chip);
      }
      const fling = look.fling * (shape >= CHIP0 ? 1.3 : shape >= PLATE0 ? 0.7 : 1) * (2 + Math.random() * (4 + 8 * e.power));
      const a = Math.random() * Math.PI * 2;
      const at = { x: e.x + (Math.random() - 0.5) * e.size * 0.5, y: base + rand(0.2, 1.2), z: e.z + (Math.random() - 0.5) * e.size * 0.5 };
      const v = { x: Math.cos(a) * fling + (e.vx ?? 0) * 0.5, y: rand(3, 5 + 9 * e.power) + (e.vy ?? 0) * 0.3, z: Math.sin(a) * fling + (e.vz ?? 0) * 0.5 };
      if (!this.bit(shape, size, color, at, v, base)) break;
    }
  }

  /** What a broken street object or tree leaves: splinters, bent metal, branches or leaves, flung a little way and left lying (the pool is the same one that caps all loose bits). */
  private litter(e: Effect, base: number): void {
    const look = LITTER[e.piece ?? 'metal'];
    for (let i = 0; i < Math.min(30, e.count ?? 4); i++) {
      const long = Math.random() < look.long;
      const size: [number, number, number] = long ? [rand(look.len[0], look.len[1]), rand(look.thin[0], look.thin[1]), rand(look.thin[0], look.thin[1])] : [rand(0.1, 0.3), look.flat, rand(0.1, 0.3)];
      const color = look.colors[Math.floor(Math.random() * look.colors.length)].clone().offsetHSL(0, 0, rand(-0.04, 0.04));
      const a = Math.random() * Math.PI * 2;
      const out = 1 + Math.random() * 4 * look.fling;
      const at = { x: e.x + (Math.random() - 0.5) * e.size, y: base + rand(0.3, 1.5), z: e.z + (Math.random() - 0.5) * e.size };
      const v = { x: (e.vx ?? 0) * 0.6 + Math.cos(a) * out, y: rand(1, 4), z: (e.vz ?? 0) * 0.6 + Math.sin(a) * out };
      if (!this.bit(long ? BEAM : plateShape(), size, color, at, v, base)) break;
    }
  }

  /** A few puffs of water thrown up from a broken hydrant, falling back as drops. */
  private jet(e: Effect, base: number): void {
    for (let i = 0; i < 3; i++) {
      const a = Math.random() * Math.PI * 2;
      this.addPuff(makePuff({
        x: e.x, y: base + 0.6, z: e.z,
        vx: Math.cos(a) * rand(0.2, 1.4), vy: rand(6, 10), vz: Math.sin(a) * rand(0.2, 1.4),
        life: rand(1.0, 1.8), size: 0.25, grow: rand(0.8, 1.4), color: WATER[Math.floor(Math.random() * WATER.length)], peak: 0.55, lift: -7, drag: 0.4,
      }));
    }
    this.sprayGlass(e.x, base + 1.2, e.z, 0.5, 0.2, 4, WATER);
  }

  /** A blast on water: a column of spray and mist and drops falling back, and nothing solid. */
  private splash(e: Effect, base: number, pow: number): void {
    const k = Math.min(18, 6 + Math.round(e.size * 1.5 * pow));
    for (let i = 0; i < k; i++) {
      const a = Math.random() * Math.PI * 2;
      const out = rand(0.5, 2.6) * (0.5 + e.size * 0.2);
      this.addPuff(makePuff({
        x: e.x + Math.cos(a) * rand(0, e.size * 0.5), y: base + rand(0, 1), z: e.z + Math.sin(a) * rand(0, e.size * 0.5),
        vx: Math.cos(a) * out, vy: rand(4, 9) * (0.5 + 0.5 * pow), vz: Math.sin(a) * out,
        life: rand(1.8, 3.4), size: e.size * 0.2 * rand(0.7, 1.3), grow: e.size * rand(0.5, 1.0), color: WATER[Math.floor(Math.random() * WATER.length)], peak: 0.7, lift: -3, drag: 0.5,
      }));
    }
    this.sprayGlass(e.x, base + 0.5, e.z, e.size, e.power, Math.min(40, Math.round(14 + e.size * 4 * pow)), WATER);
  }

  /** The dust of a building coming down: a ring that rolls out along the ground and swells as it goes, and a column that climbs from the middle. */
  private cloud(e: Effect, base: number, pow: number): void {
    const size = e.size;
    const ring = Math.min(44, Math.round((12 + size * 0.9) * pow));
    const speed = (3 + size * 0.35) * pow;
    for (let i = 0; i < ring; i++) {
      const a = (i / ring) * Math.PI * 2 + Math.random() * 0.5;
      const r = size * rand(0.15, 0.5);
      this.addPuff(makePuff({
        x: e.x + Math.cos(a) * r, y: base + rand(0.4, 2), z: e.z + Math.sin(a) * r,
        vx: Math.cos(a) * speed * rand(0.6, 1.4), vy: rand(0.3, 1.5), vz: Math.sin(a) * speed * rand(0.6, 1.4),
        life: rand(8, 15), size: size * 0.16 * rand(0.7, 1.3), grow: size * rand(0.4, 0.8), color: DUST[Math.floor(Math.random() * DUST.length)],
        peak: 0.62, lift: 0.25, drag: 0.9,
      }));
    }
    const column = Math.min(14, 4 + Math.round(size * 0.3));
    for (let i = 0; i < column; i++) {
      this.addPuff(makePuff({
        x: e.x + (Math.random() - 0.5) * size * 0.4, y: base + rand(0, size * 0.2), z: e.z + (Math.random() - 0.5) * size * 0.4,
        vx: (Math.random() - 0.5) * 2.4, vy: rand(2, 5 + size * 0.12) * pow, vz: (Math.random() - 0.5) * 2.4,
        life: rand(10, 18), size: size * 0.18 * rand(0.7, 1.3), grow: size * rand(0.5, 1.0), color: DUST[Math.floor(Math.random() * DUST.length)],
        peak: 0.66, lift: 1.4,
      }));
    }
  }

  /** A loose bit of the given shape and size; the pool makes room if it is full (false if it cannot). */
  private bit(shape: number, size: [number, number, number], color: THREE.Color, at: { x: number; y: number; z: number }, v: { x: number; y: number; z: number }, base: number): boolean {
    if (!this.room()) return false;
    const speed = Math.hypot(v.x, v.y, v.z);
    const k = speed > 48 ? 48 / speed : 1; // (nothing is thrown faster than a bullet)
    this.bits.push({
      shape, sx: size[0], sy: size[1], sz: size[2], q: new THREE.Quaternion().random(),
      x: at.x, y: at.y, z: at.z, vx: v.x * k, vy: v.y * k, vz: v.z * k,
      axis: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(), spin: rand(2, 12),
      yaw: Math.random() * Math.PI * 2, gy: base, age: 0, still: false, rest: 0, hold: LIE + Math.random() * 2.5, fading: false, fade: 0, color,
    });
    return true;
  }

  /** A burst of loose bricks, jagged chunks, plates, beams and chips flung out of the wall that broke, and some glass with them. */
  private burst(e: Effect, base: number, pow: number): void {
    const count = Math.min(150, Math.round((22 + e.size * 6) * pow));
    const scale = 0.7 + Math.min(1.6, e.size * 0.07);
    const wall = this.c.setHex(e.color ?? 0x999999).clone();
    for (let i = 0; i < count; i++) {
      const roll = Math.random();
      let shape: number;
      let size: [number, number, number];
      let color: THREE.Color;
      if (roll < 0.22) {
        shape = BRICK;
        size = [rand(0.45, 1.1) * scale, rand(0.22, 0.5) * scale, rand(0.3, 0.55) * scale];
        color = wall.clone().offsetHSL(0, 0, rand(-0.09, 0.07));
      } else if (roll < 0.55) {
        shape = chunkShape();
        size = [rand(0.6, 2.2) * scale, rand(0.4, 1.4) * scale, rand(0.5, 1.8) * scale];
        color = Math.random() < 0.5 ? wall.clone().offsetHSL(0, 0, rand(-0.12, 0.05)) : CONCRETE[Math.floor(Math.random() * CONCRETE.length)].clone();
      } else if (roll < 0.67) {
        shape = plateShape();
        size = [rand(1.2, 3.5) * scale, rand(0.15, 0.35) * scale, rand(0.8, 2.5) * scale];
        color = CONCRETE[Math.floor(Math.random() * CONCRETE.length)].clone();
      } else if (roll < 0.76) {
        shape = BEAM;
        size = [rand(1.5, 5) * scale, rand(0.1, 0.26) * scale, rand(0.1, 0.26) * scale];
        color = STEEL[Math.floor(Math.random() * STEEL.length)].clone();
      } else {
        shape = chipShape();
        size = [rand(0.2, 0.6) * scale, rand(0.15, 0.45) * scale, rand(0.2, 0.6) * scale];
        color = Math.random() < 0.5 ? wall.clone() : CONCRETE[Math.floor(Math.random() * CONCRETE.length)].clone();
      }
      // small things are thrown further and faster than big ones
      const fling = (shape >= CHIP0 ? 1.3 : shape >= PLATE0 ? 0.65 : 1) * (2 + Math.random() * (5 + 9 * e.power));
      const a = Math.random() * Math.PI * 2;
      const at = { x: e.x + (Math.random() - 0.5) * e.size * 0.5, y: base + rand(0.3, 2.3), z: e.z + (Math.random() - 0.5) * e.size * 0.5 };
      if (!this.bit(shape, size, color, at, { x: Math.cos(a) * fling, y: rand(3, 6 + 9 * e.power), z: Math.sin(a) * fling }, base)) break;
    }
    this.sprayGlass(e.x, e.y + 1, e.z, e.size, e.power, Math.round(count * 0.25));
  }

  /**
   * The small fragments of a piece that broke (grit, chips, shards of concrete, splinters of brick): many, small, and carrying on
   * with the motion the piece had, so a section that smashes into the ground at speed sheds a spray that keeps going the same way.
   */
  private fragments(e: Effect, base: number): void {
    const count = Math.min(120, e.count ?? 20);
    const wall = new THREE.Color(e.color ?? 0x999999);
    for (let i = 0; i < count; i++) {
      const roll = Math.random();
      let shape: number;
      let size: [number, number, number];
      let color: THREE.Color;
      if (roll < 0.5) {
        shape = chipShape();
        size = [rand(0.12, 0.45), rand(0.1, 0.35), rand(0.12, 0.45)];
        color = Math.random() < 0.5 ? wall.clone().offsetHSL(0, 0, rand(-0.1, 0.06)) : CONCRETE[Math.floor(Math.random() * CONCRETE.length)].clone();
      } else if (roll < 0.82) {
        shape = chunkShape();
        size = [rand(0.25, 0.8), rand(0.2, 0.6), rand(0.25, 0.8)];
        color = Math.random() < 0.4 ? wall.clone().offsetHSL(0, 0, rand(-0.12, 0.04)) : CONCRETE[Math.floor(Math.random() * CONCRETE.length)].clone();
      } else if (roll < 0.92) {
        shape = BRICK;
        size = [rand(0.25, 0.5), rand(0.12, 0.22), rand(0.15, 0.28)];
        color = wall.clone().offsetHSL(0, 0, rand(-0.09, 0.07));
      } else {
        shape = plateShape();
        size = [rand(0.5, 1.2), rand(0.08, 0.16), rand(0.4, 1)];
        color = CONCRETE[Math.floor(Math.random() * CONCRETE.length)].clone();
      }
      const a = Math.random() * Math.PI * 2;
      const out = 1 + Math.random() * (3 + 7 * e.power);
      const at = { x: e.x + (Math.random() - 0.5) * e.size, y: Math.max(base + 0.2, e.y + (Math.random() - 0.5) * e.size * 0.6), z: e.z + (Math.random() - 0.5) * e.size };
      const v = { x: (e.vx ?? 0) * 0.8 + Math.cos(a) * out, y: (e.vy ?? 0) * 0.5 + rand(0.5, 3 + 6 * e.power), z: (e.vz ?? 0) * 0.8 + Math.sin(a) * out };
      if (!this.bit(shape, size, color, at, v, base)) break;
    }
    this.sprayGlass(e.x, e.y, e.z, e.size, e.power, Math.round(count * 0.1));
  }

  /** Makes room for one more bit when the pool is full by dropping one that is lying still or shrinking away (never one in flight, which would pop out of the air); false if every bit is airborne. */
  private room(): boolean {
    if (this.bits.length < BITS) return true;
    const i = this.bits.findIndex((b) => b.still || b.fading);
    if (i < 0) return false;
    this.bits.splice(i, 1);
    return true;
  }

  private sprayGlass(x: number, y: number, z: number, size: number, power: number, count: number, palette: THREE.Color[] = GLASS): void {
    for (let i = 0; i < count && this.shards.length < SHARDS; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 2 + Math.random() * (4 + 6 * power);
      this.shards.push({
        x: x + (Math.random() - 0.5) * size, y: y + (Math.random() - 0.5) * 3, z: z + (Math.random() - 0.5) * size,
        vx: Math.cos(a) * sp, vy: Math.random() * 6 - 1, vz: Math.sin(a) * sp, age: 0, life: 3 + Math.random() * 2.5, size: 0.15 + Math.random() * 0.35,
        spin: (Math.random() - 0.5) * 14, axis: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(),
        q: new THREE.Quaternion().random(), yaw: Math.random() * Math.PI * 2, down: false, seed: Math.random(), color: palette[i % palette.length],
      });
    }
  }

  private addPuff(p: SmokePuff): void {
    if (this.puffs.length < PUFFS) this.puffs.push(p);
  }

  /** kind 0 = dust puff, 1 = thin trail dust, 2 = dark smoke (dense and black where it is made, paler and thinner as it climbs and drifts away). */
  private puff(x: number, y: number, z: number, size: number, speed: number, kind: number, dust: THREE.Color[] = DUST): void {
    const a = Math.random() * Math.PI * 2;
    const out = speed * (0.3 + Math.random() * 0.7);
    const smoke = kind === 2;
    this.addPuff(makePuff({
      x, y, z,
      vx: Math.cos(a) * out * (smoke ? 0.3 : 1), vy: smoke ? 1.2 + Math.random() * 1.6 : 0.4 + Math.random() * 1.6, vz: Math.sin(a) * out * (smoke ? 0.3 : 1),
      life: smoke ? 16 + Math.random() * 12 : kind === 1 ? 3 + Math.random() * 3 : 6 + Math.random() * 6 + size * 0.15,
      size: size * (kind === 1 ? 0.3 : 0.28) * (0.6 + Math.random() * 0.6), grow: size * (smoke ? 1.6 : kind === 1 ? 0.9 : 1.5) * (0.7 + Math.random() * 0.6),
      color: (smoke ? SMOKE : dust)[Math.floor(Math.random() * 4) % (smoke ? 4 : dust.length)], peak: smoke ? 0.9 : kind === 1 ? 0.3 : 0.55, lift: smoke ? 1.8 : 0.7,
    }));
  }

  private puffSet(step: number): void {
    let n = 0;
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
  }

  private shardSet(step: number, ground: Ground): void {
    let n = 0;
    const settle = 1 - Math.exp(-8 * step);
    for (let i = this.shards.length - 1; i >= 0; i--) {
      const p = this.shards[i];
      p.age += step;
      if (p.age >= p.life) {
        this.shards.splice(i, 1);
        continue;
      }
      if (!p.down) {
        p.vy -= 16 * step;
        p.x += p.vx * step;
        p.y += p.vy * step;
        p.z += p.vz * step;
        p.q.premultiply(this.dq.setFromAxisAngle(p.axis, p.spin * step));
        const g = ground.y(p.x, p.z) + 0.05;
        if (p.y < g) {
          p.y = g;
          if (p.vy < -2.5) {
            // a bounce: it loses most of its speed and turns more slowly
            p.vy *= -0.35;
            p.vx *= 0.6;
            p.vz *= 0.6;
            p.spin *= 0.6;
          } else p.down = true;
        }
      } else p.q.slerp(this.qf.setFromAxisAngle(UP, p.yaw), settle); // (it lies flat)
      const u = p.age / p.life;
      const k = Math.max(0.01, p.size * (1 - smooth((u - 0.75) / 0.25)));
      // a thin ragged sliver: long one way, short the other, and as thin as paper
      this.m.compose(this.p.set(p.x, p.y, p.z), p.q, this.s.set(k * (1 + 0.6 * p.seed), k * 0.06, k * (0.5 + 0.5 * hash(p.seed * 1000, 2))));
      this.shardMesh.setMatrixAt(n, this.m);
      this.shardMesh.setColorAt(n, p.color);
      n++;
    }
    this.shardMesh.count = n;
    this.shardMesh.instanceMatrix.needsUpdate = true;
    if (this.shardMesh.instanceColor) this.shardMesh.instanceColor.needsUpdate = true;
  }

  /**
   * Loose bits: thrown out under gravity, tumbling; each time one hits the ground it bounces (losing most of its speed), scatters
   * sideways and turns a new way, then it slides to a stop, settles flat, lies a couple of seconds, and shrinks away.
   */
  private bitSet(step: number, ground: Ground): void {
    const counts = new Array<number>(SHAPES).fill(0);
    const slide = Math.exp(-5 * step);
    const roll = Math.exp(-4 * step);
    const settle = 1 - Math.exp(-7 * step);
    for (let i = this.bits.length - 1; i >= 0; i--) {
      const b = this.bits[i];
      b.age += step;
      if (b.still) b.rest += step;
      if (!b.fading && (b.rest > b.hold || b.age > MAX_AGE)) b.fading = true;
      if (b.fading && (b.fade += step) >= FADE) {
        this.bits.splice(i, 1);
        continue;
      }
      if (!b.still) {
        b.vy -= GRAVITY * step;
        b.x += b.vx * step;
        b.y += b.vy * step;
        b.z += b.vz * step;
        if (b.spin > 0.01) b.q.premultiply(this.dq.setFromAxisAngle(b.axis, b.spin * step));
        const gy = ground.y(b.x, b.z);
        const low = reach(b.q, b.sx, b.sy, b.sz);
        if (b.y - low <= gy + 0.03) {
          b.gy = gy;
          if (b.y - low < gy) b.y = gy + low;
          if (b.vy < -1.5) {
            // a bounce: most of the speed is lost, it skips sideways and tumbles off a new way
            b.vy *= -0.32;
            b.vx = b.vx * 0.7 + (Math.random() - 0.5) * 2;
            b.vz = b.vz * 0.7 + (Math.random() - 0.5) * 2;
            b.axis.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
            b.spin = Math.min(14, b.spin * 0.8 + Math.random() * 3);
          } else {
            // lying on the ground: slides to a stop, stops turning and falls flat
            b.vy = 0;
            b.vx *= slide;
            b.vz *= slide;
            b.spin *= roll;
            b.q.slerp(this.qf.setFromAxisAngle(UP, b.yaw), settle * (1 - Math.min(1, b.spin / 4)));
            if (b.vx * b.vx + b.vz * b.vz < 0.09 && b.spin < 0.8) b.still = true;
          }
        }
      } else {
        b.q.slerp(this.qf.setFromAxisAngle(UP, b.yaw), settle);
        b.y = b.gy + reach(b.q, b.sx, b.sy, b.sz);
      }
      const f = b.fading ? 1 - smooth(b.fade / FADE) : 1;
      const n = counts[b.shape]++;
      const mesh = this.bitMeshes[b.shape];
      this.m.compose(this.p.set(b.x, b.gy + (b.y - b.gy) * f, b.z), b.q, this.s.set(Math.max(0.01, b.sx * f), Math.max(0.01, b.sy * f), Math.max(0.01, b.sz * f)));
      mesh.setMatrixAt(n, this.m);
      mesh.setColorAt(n, b.color);
    }
    for (let k = 0; k < SHAPES; k++) {
      const mesh = this.bitMeshes[k];
      mesh.count = counts[k];
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }
}
