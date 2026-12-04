import * as CANNON from 'cannon-es';
import type { Theme } from '../themes/schema';
import { DebrisWorld, isBig, yawQuat, type Chunk, type ChunkKind, type DebrisHit } from './debris';
import { addDent, carve, floorLoss, type Dent } from './dents';
import { layoutDesign, shapeBlocks } from './design';
import { inscribedBox, scatterSites, voronoiFracture, type V3 } from './fracture';
import { FURNITURE, KITS, useOf, type Use } from './furniture';
import type { Building, CityGrowth } from './growth';
import { ageOf, type Vec3 } from './npc';
import { rocketReach } from './blast';
import { massOf, reactionTo } from './reaction';
import type { Surface } from './surface';
import type { PieceKind } from './streetdamage';
import type { NpcSim } from './npcsim';
import { buildingSolids, type Solid } from './physics';
import { makeRng, type Rng } from './rng';
import { heightAt, type Terrain } from './terrain';

/** How a building comes down. */
export type CollapseStyle = 'pancake' | 'topple' | 'implosion' | 'partial' | 'base' | 'blast';
export const COLLAPSE_STYLES: readonly CollapseStyle[] = ['pancake', 'topple', 'implosion', 'partial', 'base', 'blast'];

/** Pieces falling or held up at once, and pieces of all kinds (falling, resting): past these, a collapse is simplified. */
export const MAX_ACTIVE = 120;
export const MAX_CHUNKS = 320;
/** Collapses running at once; a building that finds them all busy waits for its turn (at most this many seconds, then it crumbles). */
export const MAX_COLLAPSES = 10;
const WAIT_MAX = 60;
/** Rubble heaps kept (the oldest go first). */
const MAX_HEAPS = 190;
/**
 * Seconds a resting piece lies before the city clears it by itself, if nobody has come to (the small bits of a wreck are swept up
 * sooner: see below). Work crews of citizens (see CleanupCrews) normally clear it long before this.
 */
export const CLEAR_AFTER = 360;
/** Small pieces that have lain this long (s) are swept into a heap; the tiniest are swept away. */
const MERGE_AFTER = 6;
const TINY_AFTER = 12;
/** The most pieces of physics one break makes (the rest of what it breaks into is loose bits, drawn but not simulated). */
const MAX_BREAK = 14;
/** A broken-off piece smaller than this (m^3) is not worth a body of its own: it becomes loose bits. */
const MIN_PIECE = 0.35;
/** A hollow floor breaks into up to this many pieces of building (plate, wall panels, columns; furniture besides); with less room than `SHELL_ROOM` it breaks into lumps instead. */
const MAX_SHELL = 24;
const SHELL_ROOM = 5;
/** The most pieces of wall a single rocket knocks loose, and the share of a floor's footprint holes may take before the floors above fall. */
const MAX_HIT_PIECES = 22;
const FLOOR_FAILS = 0.4;
/** People inside a building that comes down are shown falling with it, up to this many; the rest are not drawn. */
const MAX_SPILLED = 16;
/** A building this close to where the player is looking is hollow inside, with its rooms furnished, when it comes down. */
const NEAR = 340;

/** One piece a break makes, in the frame of the piece it comes from. */
type Piece = { kind: ChunkKind; w: number; h: number; d: number; x: number; y: number; z: number; yaw: number; facade: string; color: number; offset: number; density?: number; variant?: string };
const MERGE_REACH = 4;
/** People within this far of a fall (beyond its own reach) start to run; at most this many run at once. */
const PANIC_EXTRA = 55;
const MAX_PANIC = 70;
const GRAVITY = 17;
/** Chain reactions: how much of a building's strength a knock uses up, when it is cracked (partial) or lost, and the limits on spread. */
const DAMAGE_SCALE = 0.3;
const PARTIAL_AT = 0.55;
const MAX_DEPTH = 3;
const MAX_PENDING = 4;
/** Energy (joules) at which a falling piece kills whoever it lands on. */
const CRUSH = 45000;
/** Game days the city leaves a collapsed building's lot alone. */
const HOLD_DAYS = 0.5;

/** A heap of small rubble (the swept-up remains of many pieces, or all that is left of a building the world had no room to collapse). */
export interface Rubble {
  id: number;
  x: number;
  z: number;
  /** Footprint radius and height, metres. */
  r: number;
  h: number;
  color: number;
  age: number;
  fade: number;
}

/**
 * Something for the renderer to draw: 'dust' (a rolling cloud), 'cloud' (the great wave of dust at the foot of a falling building),
 * 'smoke' (a slow grey plume), 'glass' (a spray of shards), 'debris' (a burst of bricks, chunks, slabs and bars flung out),
 * 'frags' (the small fragments of a piece that broke, carrying on with its motion: `count` of them),
 * 'crash' (a heavy piece landing: for the sound; `power` says how heavy), 'splash' (a blast on water: spray and mist, nothing solid),
 * 'litter' (`count` bits of a broken street object or tree: splinters, bent metal, branches, leaves), 'jet' (a puff of a broken hydrant's water).
 */
export interface Effect {
  kind: 'dust' | 'cloud' | 'smoke' | 'glass' | 'debris' | 'frags' | 'crash' | 'splash' | 'litter' | 'jet';
  /** For 'litter' (the bits a broken street object or tree leaves): what they are. */
  piece?: Exclude<PieceKind, 'glass'>;
  /** For an explosion on the ground: what the ground there is made of (a mix when the blast covers more than one), which decides the colour of the dust and the kind of debris. */
  surfaces?: Surface[];
  /** The colour of the wall that broke (for debris). */
  color?: number;
  /** For fragments: how many, and the velocity they start with (m/s). */
  count?: number;
  vx?: number;
  vy?: number;
  vz?: number;
  x: number;
  y: number;
  z: number;
  /** How big: a radius in metres. */
  size: number;
  /** 0..1 how violent. */
  power: number;
}

/** A knock the camera feels: the rumble fades over a second or two and with distance. */
export interface Shake {
  x: number;
  y: number;
  z: number;
  power: number;
  age: number;
}

/** Something on the ground that people and cars cannot pass: a box (centre, half sizes, rotation) of rubble or fallen wall. */
export interface Blocker {
  x: number;
  z: number;
  hx: number;
  hz: number;
  c: number;
  s: number;
}

const BLOCK_CELL = 16;

/**
 * Blockers in a grid, so cars and walkers can ask whether a point is in the way (and where the nearest way round is) without
 * looking at every piece of rubble in the city.
 */
export class BlockerGrid {
  private cells = new Map<number, Blocker[]>();
  private coarse = new Set<number>();
  /** How many blockers it holds. */
  count = 0;

  set(list: readonly Blocker[]): void {
    this.cells = new Map();
    this.coarse = new Set();
    this.count = list.length;
    for (const b of list) {
      const r = Math.hypot(b.hx, b.hz);
      for (let gx = Math.floor((b.x - r) / BLOCK_CELL); gx <= Math.floor((b.x + r) / BLOCK_CELL); gx++)
        for (let gz = Math.floor((b.z - r) / BLOCK_CELL); gz <= Math.floor((b.z + r) / BLOCK_CELL); gz++) {
          const k = gx * 100003 + gz;
          const cell = this.cells.get(k);
          if (cell) cell.push(b);
          else this.cells.set(k, [b]);
        }
      for (let gx = Math.floor((b.x - r) / 64) - 1; gx <= Math.floor((b.x + r) / 64) + 1; gx++) for (let gz = Math.floor((b.z - r) / 64) - 1; gz <= Math.floor((b.z + r) / 64) + 1; gz++) this.coarse.add(gx * 100003 + gz);
    }
  }

  /** True if some blocker is within a block or so of the point (a cheap first look). */
  near(x: number, z: number): boolean {
    return this.coarse.has(Math.floor(x / 64) * 100003 + Math.floor(z / 64));
  }

  /** The blocker whose box, widened by `margin`, holds the point, or null. */
  at(x: number, z: number, margin: number): Blocker | null {
    const cell = this.cells.get(Math.floor(x / BLOCK_CELL) * 100003 + Math.floor(z / BLOCK_CELL));
    if (!cell) return null;
    for (const b of cell) {
      const dx = x - b.x;
      const dz = z - b.z;
      if (Math.abs(dx * b.c + dz * b.s) < b.hx + margin && Math.abs(-dx * b.s + dz * b.c) < b.hz + margin) return b;
    }
    return null;
  }

  /** Moves a point standing in a blocker out to the nearest edge (for someone walking round it); true if it was moved. */
  pushOut(p: { x: number; z: number }, margin: number): boolean {
    const b = this.at(p.x, p.z, margin);
    if (!b) return false;
    const dx = p.x - b.x;
    const dz = p.z - b.z;
    const lx = dx * b.c + dz * b.s;
    const lz = -dx * b.s + dz * b.c;
    const px = b.hx + margin - Math.abs(lx);
    const pz = b.hz + margin - Math.abs(lz);
    const ox = px < pz ? (lx < 0 ? -1 : 1) * (b.hx + margin) : lx;
    const oz = px < pz ? lz : (lz < 0 ? -1 : 1) * (b.hz + margin);
    p.x = b.x + ox * b.c - oz * b.s;
    p.z = b.z + ox * b.s + oz * b.c;
    return true;
  }
}

/** A moving piece of debris as seen by cars: the box it sweeps, and its velocity. */
export interface Strike {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  y0: number;
  y1: number;
  vx: number;
  vz: number;
  energy: number;
}

/** One box of a standing building's body, in its own frame. */
interface Vol {
  cx: number;
  cz: number;
  w: number;
  d: number;
  y0: number;
  y1: number;
  facade: string;
  bay: number;
  color: number;
  seed: number;
  spire?: number;
}

interface Sec {
  chunk: Chunk;
  lvl: number;
  /** Centre relative to the building's centre (world directions), and height of the centre above the ground. */
  dx: number;
  dz: number;
  y: number;
}

interface Release {
  at: number;
  sec: Sec;
  vx: number;
  vy: number;
  vz: number;
  spin: { x: number; y: number; z: number };
  /** 0 = just falls; above 0 it breaks into pieces at once, flung that much harder (1 = a real explosion). */
  blow: number;
}

interface Topple {
  /** Direction of the fall, and the hinge on the ground it turns about. */
  dx: number;
  dz: number;
  hx: number;
  hz: number;
  hy: number;
  height: number;
  theta: number;
  omega: number;
  breakAt: number;
  parts: { sec: Sec; a: number; p: number; y: number; q0: CANNON.Quaternion }[];
  /** The neighbouring buildings its fall could strike (boxes), and those that already overlap the tower itself (never tested). */
  solids: Solid[];
}

export interface Collapse {
  id: number;
  style: CollapseStyle;
  x: number;
  z: number;
  /** Half the footprint's diagonal, and the building's height. */
  reach: number;
  height: number;
  groundY: number;
  clock: number;
  depth: number;
  /** 0..1 how violent the cause was (a blast far from its centre is gentler than one at it). */
  power: number;
  /** Near the player (hollow floors, furnished rooms, people shown falling) or far (simple), and what the building was used for. */
  near: boolean;
  use: Use;
  secs: Sec[];
  queue: Release[];
  topple: Topple | null;
  /** Seconds since nothing was held, waiting or moving. */
  settled: number;
  /** Why it came down (a fire, a blast and a meteor leave wreckage that burns). */
  cause: string;
}

const hex = (s: string): number => {
  const v = parseInt(s.replace('#', ''), 16);
  return Number.isFinite(v) ? v : 0x9a968c;
};
const mix = (a: number, b: number, t: number): number => {
  const k = Math.min(1, Math.max(0, t));
  const ch = (sh: number) => Math.round(((a >> sh) & 255) * (1 - k) + ((b >> sh) & 255) * k);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
};
const CONCRETE = 0x8d8a84;
const STEEL = 0x5e646b;
const SOOT = 0x1d1b1a;
const volOf = (c: Chunk) => c.w * c.h * c.d;

/** Wreckage that a person can clear: a piece lying still, or a heap. */
export type Litter = Chunk | Rubble;
export const isHeap = (l: Litter): l is Rubble => !('body' in l);

/**
 * Buildings that come down as physics. A collapse cuts a building into sections (runs of floors, in the building's own
 * colours and windows), then sets them free in one of several ways (a pancake, a topple, an implosion, a partial collapse
 * from the top, the base giving way, a blast), and the pieces fall, strike each other, the ground and the neighbouring
 * buildings, break into wall panels, slabs, beams and rubble, and settle. What they hit is damaged, and a neighbour that has
 * taken enough may come down in turn. What is left lies in the road as a blocker until the city clears it.
 */
export class Collapses {
  readonly debris: DebrisWorld;
  readonly active: Collapse[] = [];
  readonly rubble: Rubble[] = [];
  /** Puffs for the renderer to draw (it drains this), and the camera knocks. */
  readonly effects: Effect[] = [];
  readonly shakes: Shake[] = [];
  /** Bumped when the set of blockers changes. */
  version = 0;
  /** Hook for the player's citizen: called when falling debris knocks down someone the player has hold of (the tools let go of them). */
  knockHook: ((id: number, push: Vec3) => void) | null = null;
  /** Hook for cars: called with the box a piece of debris sweeps and its velocity, so the fleet can dent and shove them. */
  carHook: ((s: Strike) => void) | null = null;
  /** Hook for fires: called where wreckage catches fire, with the place, how far the wreckage reaches, and (for a building cracked by a knock) which building. */
  fireHook: ((x: number, z: number, reach: number, building?: number, at?: { x: number; y: number; z: number }) => void) | null = null;
  /** What the ground is made of round a spot (set by the game; unset: no distinction is made). */
  surfaces: ((x: number, z: number, radius: number) => Surface[]) | null = null;
  /** Called when an explosion on (or right beside) the ground leaves a crater: where, how big the blast was, how hard it hit, and what the ground is. */
  craterHook: ((x: number, z: number, radius: number, power: number, surfaces: Surface[]) => void) | null = null;
  /** Buildings that have taken damage from falling debris (0..1). */
  readonly damage = new Map<number, number>();
  /** Called when a building starts to come down: the panic service frightens everyone near it (unset: the people near it are made to run by the old, simple rule in `scare`). */
  alarmHook: ((a: { kind: 'collapse'; x: number; y: number; z: number; radius: number; power: number }) => void) | null = null;
  /** The people in a fright of the panic service (a blast or a fall that takes one off their feet lets them go). */
  panic: { has(id: number): boolean; drop(id: number): void } | null = null;
  /** People running from a collapse. */
  readonly fleeing = new Map<number, { fx: number; fz: number; safe: number; started: number; until: number; speed: number; mode?: 'panic' | 'cover' | 'stagger' | 'crawl' }>();

  private readonly rng: Rng;
  private readonly fireRng: Rng;
  private readonly reactRng: Rng;
  private nextId = 0;
  private clock = 0;
  private solidVersion = -1;
  private seen = new Set<number>();
  private tidyIn = 0;
  private hurtIn = 0;
  private dustLeft = 0;
  /** How much of each piece of wreckage people have cleared (0..1). */
  private readonly cleared = new Map<Litter, number>();
  private burstLeft = 0;
  private cloudLeft = 0;
  private joltsLeft = 0;
  private near: { id: number; x: number; z: number }[] = [];
  /** Buildings that have been brought down but are waiting for room: they stand, shaken, until their turn comes. */
  private readonly waiting: { id: number; opts: { style?: CollapseStyle; cause?: string; from?: { x: number; z: number }; depth?: number; power?: number; rescue?: boolean; spilled?: number }; since: number }[] = [];
  private fragLeft = 0;
  private crashAt = -1;
  private nearAt = -1;
  private readonly knocked = new Map<number, number>();
  private readonly depths = new Map<number, number>();
  private readonly pending: { id: number; at: number; depth: number; partial: boolean; style?: CollapseStyle; keep?: number; cause?: string }[] = [];
  private readonly partialDone = new Set<number>();
  private blockerCache: Blocker[] = [];
  private blockerVersion = -1;
  private resting = 0;
  private readonly tilt = new CANNON.Quaternion();
  private readonly axis = new CANNON.Vec3();
  private readonly pose = new CANNON.Vec3();
  private readonly poseQ = new CANNON.Quaternion();
  private readonly sample = new CANNON.Vec3();
  private readonly samplePt = new CANNON.Vec3();
  /** The boxes a building is solid with, kept while its shape stays the same. */
  private readonly solidCache = new Map<number, { key: string; whole: Solid[]; sig: string; carved: Solid[] }>();
  /** Chips knocked off buildings by rockets: they shrink away when their time is up. */
  private readonly ephemeral = new Set<Chunk>();
  private solidIn = 0;

  constructor(
    private readonly terrain: Terrain,
    private readonly growth: CityGrowth,
    private readonly npcs: NpcSim,
    private readonly theme: Theme,
    seed: string | number,
    private readonly walkable: (x: number, z: number) => boolean = () => true,
  ) {
    this.rng = makeRng(seed, 'collapse');
    this.fireRng = makeRng(seed, 'collapse-fire');
    this.reactRng = makeRng(seed, 'reactions');
    this.debris = new DebrisWorld((x, z) => heightAt(this.terrain, x, z));
  }

  /** The height of the surface pieces land on (the renderer gives it the paved ground). */
  set ground(f: (x: number, z: number) => number) {
    this.debris.ground = f;
  }

  private get fh(): number {
    return this.theme.buildings.floorHeight;
  }

  // ------------------------------------------------------------ starting a collapse

  /**
   * Brings a building down: the people inside die (for a partial collapse, those in the floors that fall), the city loses it
   * (or, for a partial collapse, its top floors), and its parts fall as physics. `style` forces a way of falling (otherwise
   * it is chosen at random for the building), `from` is where a blast came from, `depth` counts chain reactions, `power` (0..1,
   * default 0.5) how violent the cause was: a harder blast throws the pieces further and breaks them up more. `crumble` flattens it
   * into rubble at once with no pieces of physics (for the many a huge blast takes in the same moment), and `scare: false` leaves
   * the people nearby alone. `rescue: false` lets nobody get out of the building (a blast that kills everything round it), and `spilled`
   * is how many of the people inside are drawn falling with it (default 16; the rest die out of sight). Returns how it fell. When there is no room for the physics just now (a world full of old wreckage, or other falls using it
   * all up) the building is not taken away: it waits its turn, standing, and returns 'queued'; old wreckage is first heaped
   * into rubble to make room. Only a park (nothing to fall) or a building that has waited too long (`last`) just crumbles
   * into a heap, returning 'rubble'.
   */
  begin(b: Building, opts: { style?: CollapseStyle; cause?: string; from?: { x: number; z: number }; depth?: number; last?: boolean; power?: number; crumble?: boolean; scare?: boolean; rescue?: boolean; spilled?: number; keepFloors?: number } = {}): CollapseStyle | 'rubble' | 'queued' {
    const style = this.growth.styleOf(b);
    const cause = opts.cause ?? 'crushed in a collapse';
    const depth = opts.depth ?? 0;
    const power = Math.min(1, Math.max(0, opts.power ?? 0.5));
    const vols = this.volumes(b);
    const totalH = vols.reduce((m, v) => Math.max(m, v.y1), 0);
    const inside = () => this.npcs.npcs.filter((n) => n.phase === 'inside' && n.at === b.id).map((n) => n.id);
    const near = !opts.crumble && this.isNear(b.x, b.z);
    const lose = () => {
      const ids = inside();
      if (ids.length) {
        // near the player the people inside are seen: some run out, the rest fall with the building; far away they simply die out of sight
        if (near) this.spill(b, ids, cause, totalH, opts.rescue !== false, opts.spilled ?? MAX_SPILLED);
        else this.npcs.eliminate(ids, cause);
      }
      if (this.growth.destroy([b.id]) > 0) this.npcs.reconcile();
      this.growth.hold(b.lot, HOLD_DAYS);
      this.damage.delete(b.id);
    };

    const massless = style.shape === 'park' || vols.length === 0 || totalH < 1 || !!opts.crumble;
    // a world full of old wreckage is tidied (the oldest pieces heaped into rubble) to make room for the new fall
    if (!massless && this.debris.chunks.length > MAX_CHUNKS - 12) this.compact(MAX_CHUNKS - 90);
    // the chips a rocket knocked off give way to a building coming down at once
    if (!massless && this.ephemeral.size && MAX_ACTIVE - this.debris.active < 70) this.dropChips();
    const crowded = () => MAX_ACTIVE - this.debris.active < 6 || this.active.length >= MAX_COLLAPSES || this.debris.chunks.length > MAX_CHUNKS - 12;
    if (!massless && crowded() && !opts.last) {
      // no room just now: the building waits its turn, cracking and shaken, rather than being taken away in an instant
      if (!this.waiting.some((w) => w.id === b.id)) {
        this.waiting.push({ id: b.id, opts: { style: opts.style, cause: opts.cause, from: opts.from, depth: opts.depth, power: opts.power, rescue: opts.rescue, spilled: opts.spilled }, since: this.clock });
        this.dust(b.x, b.groundY + 1, b.z, Math.max(b.w, b.d) * 0.4, 0.4);
        this.shake(b.x, b.groundY, b.z, 0.2);
      }
      return 'queued';
    }
    const avail = MAX_ACTIVE - this.debris.active;
    if (massless || crowded()) {
      // nothing tall to fall (or it has waited too long for room): it crumbles into a heap
      lose();
      if (style.shape !== 'park') this.heap(b.x, b.z, Math.sqrt(b.w * b.d) * 0.45, Math.min(6, 1 + totalH * 0.06), mix(hex(b.wall), CONCRETE, 0.5));
      this.dust(b.x, b.groundY + 2, b.z, Math.max(b.w, b.d) * 0.8, 0.8);
      this.cloud(b.x, b.groundY, b.z, Math.max(b.w, b.d) * 0.9 + Math.min(30, totalH * 0.08), 0.8);
      this.burst(b.x, b.groundY + 1.5, b.z, Math.max(b.w, b.d) * 0.5, 0.8, hex(b.wall));
      this.frags(b.x, b.groundY + 2, b.z, Math.max(b.w, b.d) * 0.5, power, hex(b.wall), Math.min(90, Math.round(20 + Math.sqrt(b.w * b.d + totalH) * 3 * (0.6 + power))), { x: 0, y: 3 + 6 * power, z: 0 });
      this.shake(b.x, b.groundY, b.z, 0.35);
      this.crash(b.x, b.groundY, b.z, 0.6);
      this.kindle(b.x, b.z, Math.hypot(b.w, b.d) / 2, power, cause);
      if (opts.scare !== false) this.scare(b.x, b.z, Math.max(b.w, b.d) + PANIC_EXTRA, opts.from ?? b);
      return 'rubble';
    }

    const pick = opts.style ?? this.choose(b, totalH);
    // how thick the slices are: thicker for a tall tower, and thicker still if there is little room
    let bandH = Math.max(this.fh * 1.6, totalH / 9);
    const bands = () => vols.reduce((n, v) => n + Math.max(1, Math.round((v.y1 - v.y0) / bandH)), 0);
    while (bands() * 2 > avail && bandH < totalH) bandH *= 1.3;

    const id = this.nextId++;
    const secs = this.slice(b, vols, bandH, id);
    const nLv = secs.reduce((m, q) => Math.max(m, q.lvl), 0) + 1;
    const col: Collapse = { id, style: pick, x: b.x, z: b.z, reach: Math.hypot(b.w, b.d) / 2, height: totalH, groundY: b.groundY, clock: 0, depth, power, near, use: useOf(b.type), secs, queue: [], topple: null, settled: 0, cause };
    this.depths.set(id, depth);

    let fallen = secs;
    if (pick === 'partial') {
      // the top floors come away; the rest stands, battered
      const before = Math.max(1, b.floors);
      // (the floors that stay: chosen at random, or, for a building whose middle has been blown out, the ones below the hole)
      const wanted = opts.keepFloors !== undefined ? Math.max(1, Math.min(before - 1, Math.round(opts.keepFloors))) : undefined;
      const cut = Math.min(nLv - 1, Math.max(1, wanted !== undefined ? Math.round((nLv * wanted * this.fh) / totalH) : Math.round(nLv * this.rng.range(0.4, 0.72))));
      const keep = wanted ?? Math.round(((cut / nLv) * totalH) / this.fh);
      if (nLv < 2 || keep < 1 || keep >= before || !this.growth.truncate(b.id, keep)) {
        for (const q of secs) this.debris.remove(q.chunk);
        return this.begin(b, { ...opts, style: 'pancake' });
      }
      fallen = secs.filter((q) => q.lvl >= cut);
      for (const q of secs) if (q.lvl < cut) this.debris.remove(q.chunk);
      col.secs = fallen;
      const left = this.growth.building(b.id);
      if (left) {
        left.condition = Math.min(0.45, Math.max(0.3, left.condition));
        // (holes blown in the part that has fallen went with it)
        if (left.dents) left.dents = left.dents.filter((d) => d.y < b.groundY + keep * this.fh);
        if (left.dents?.length === 0) left.dents = undefined;
      }
      this.npcs.shed(b.id, 1 - keep / before, cause);
      this.partialDone.add(b.id);
    } else lose();
    this.plan(col, b, pick, fallen, opts.from);
    this.active.push(col);
    this.dust(b.x, b.groundY + 1, b.z, Math.max(b.w, b.d) * 0.6, 0.6);
    this.cloud(b.x, b.groundY, b.z, Math.max(b.w, b.d) * 0.9 + Math.min(40, totalH * 0.1), pick === 'implosion' || pick === 'blast' ? 1 : 0.6);
    if (pick === 'implosion' || pick === 'blast' || pick === 'base') this.burst(b.x, b.groundY + 1.5, b.z, Math.max(b.w, b.d) * 0.55, 1, hex(b.wall));
    this.shake(b.x, b.groundY, b.z, pick === 'implosion' || pick === 'blast' ? 0.7 : 0.45);
    this.crash(b.x, b.groundY, b.z, pick === 'implosion' || pick === 'blast' ? 1 : 0.7);
    if (opts.scare !== false) this.scare(b.x, b.z, col.reach + Math.min(col.height * 0.8, 90) + PANIC_EXTRA, opts.from ?? b);
    this.version++;
    return pick;
  }

  /** Wreckage may catch fire: always after a fire, a meteor or a blast, otherwise now and then (more often after a violent fall). */
  private kindle(x: number, z: number, reach: number, power: number, cause: string): void {
    if (!this.fireHook) return;
    const fiery = /burn|fire|meteor|nuclear|blast|vapor/.test(cause);
    if (this.fireRng.chance(fiery ? 0.9 : 0.2 + 0.5 * power)) this.fireHook(x, z, reach);
  }

  /** Whether a place is close to where the player is looking (or nothing is known about the view). */
  private isNear(x: number, z: number): boolean {
    const f = this.npcs.focus;
    return !f || Math.hypot(x - f.x, z - f.z) < NEAR;
  }

  /**
   * The people inside a building that is coming down: some of them (more in a low building) get out on to the street and run, the others
   * are shown falling with it from where they were, on some floor of it. Those past `MAX_SPILLED` are not drawn.
   */
  private spill(b: Building, ids: number[], cause: string, height: number, rescue = true, drawn = MAX_SPILLED): void {
    const rng = this.rng;
    const floors = Math.max(1, Math.round(height / this.fh));
    const odds = !rescue ? 0 : floors < 6 ? 0.3 : 0.15;
    const out: number[] = [];
    const seen: number[] = [];
    const hidden: number[] = [];
    for (const id of ids) {
      if (rng.chance(odds)) out.push(id);
      else if (seen.length < drawn) seen.push(id);
      else hidden.push(id);
    }
    this.npcs.rescue(out);
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    const where = (): { x: number; y: number; z: number } => {
      const lx = rng.range(-0.4, 0.4) * b.w;
      const lz = rng.range(-0.4, 0.4) * b.d;
      return { x: b.x + lx * c - lz * s, y: Math.floor(rng.range(0, floors)) * this.fh + 0.3, z: b.z + lx * s + lz * c };
    };
    this.npcs.eliminate(seen, cause, (x, z) => ({ x: (x - b.x) * 0.12 + rng.range(-1.5, 1.5), y: 0, z: (z - b.z) * 0.12 + rng.range(-1.5, 1.5) }), false, where);
    if (hidden.length) this.npcs.eliminate(hidden, cause);
  }

  /** The way a building falls when nobody says: a mix, by its height and shape. */
  private choose(b: Building, totalH: number): CollapseStyle {
    const st = this.growth.styleOf(b);
    const floors = Math.max(1, Math.round(totalH / this.fh));
    const w: [CollapseStyle, number][] = [
      ['pancake', 1],
      ['base', 0.8],
      ['implosion', floors >= 6 ? 0.6 : 0.25],
      ['topple', floors >= 8 ? 0.9 : 0],
      ['partial', floors >= 5 && st.shape === 'box' && !st.design && !this.partialDone.has(b.id) ? 1 : 0],
    ];
    let r = this.rng.next() * w.reduce((t, [, k]) => t + k, 0);
    for (const [k, v] of w) {
      r -= v;
      if (r <= 0) return k;
    }
    return 'pancake';
  }

  /** The boxes a building is made of right now. */
  private volumes(b: Building): Vol[] {
    const st = this.growth.styleOf(b);
    if (st.shape === 'park') return [];
    const fh = this.fh;
    const lot = this.growth.city.lots[b.lot];
    const doorSide = lot ? -lot.side : 1;
    let floors = b.floors;
    if (b.state === 'building') floors = Math.max(floors, Math.round(b.targetFloors * Math.min(1, Math.max(0, (b.progress - 0.3) / 0.6))));
    floors = Math.max(1, floors);
    const soot = (b.burnt ?? 0) * 0.6;
    const wall = mix(hex(b.wall), SOOT, soot);
    const seed = (b.id * 0.6180339887) % 1;
    const design = st.design ? this.theme.designs[st.design] : undefined;
    if (design)
      return layoutDesign(design, b.w, b.d, floors * fh, doorSide)
        .map((pb, i) => ({
          cx: pb.cx, cz: pb.cz, w: (pb.w + pb.topW) / 2, d: (pb.d + pb.topD) / 2, y0: pb.y0, y1: pb.y1,
          facade: pb.src.facade ?? st.facade, bay: pb.src.bay ?? st.bay, color: pb.src.color && pb.src.color !== 'wall' ? mix(hex(pb.src.color), SOOT, soot) : wall, seed: seed + i * 0.013, spire: pb.src.spire,
        }))
        .filter((v) => v.y1 - v.y0 > 0.3);
    return shapeBlocks(st.shape, b.w, b.d, floors, fh, doorSide).map((blk, i) => ({
      cx: blk.cx, cz: blk.cz, w: blk.w, d: blk.d, y0: blk.y0, y1: blk.y1, facade: st.facade, bay: st.bay, color: wall, seed: seed + i * 0.013,
    }));
  }

  /** Cuts the volumes into bands (and wide bands into halves side by side), held in place as pieces of physics. */
  private slice(b: Building, vols: Vol[], bandH: number, owner: number): Sec[] {
    const out: Sec[] = [];
    const quat = yawQuat(b.angle);
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    const total = vols.reduce((n, v) => n + Math.max(1, Math.round((v.y1 - v.y0) / bandH)), 0);
    const room = Math.max(0, MAX_ACTIVE - this.debris.active);
    const world = (lx: number, lz: number) => ({ dx: lx * c - lz * s, dz: lx * s + lz * c });
    for (const v of vols) {
      const nb = Math.max(1, Math.round((v.y1 - v.y0) / bandH));
      // wide bands are cut into halves side by side, while there is room for it
      const cols = v.w > 22 && total * 2 <= Math.min(18, room * 0.15) ? 2 : 1;
      const rows = v.d > 22 && total * cols * 2 <= Math.min(18, room * 0.15) ? 2 : 1;
      for (let k = 0; k < nb; k++) {
        const y0 = v.y0 + ((v.y1 - v.y0) * k) / nb;
        const y1 = v.y0 + ((v.y1 - v.y0) * (k + 1)) / nb;
        const lvl = Math.round((y0 + y1) / 2 / bandH - 0.5);
        for (let i = 0; i < cols; i++)
          for (let j = 0; j < rows; j++) {
            const { dx, dz } = world(v.cx - v.w / 2 + ((i + 0.5) * v.w) / cols, v.cz - v.d / 2 + ((j + 0.5) * v.d) / rows);
            const chunk = this.debris.add(
              'section', owner, { w: v.w / cols, h: y1 - y0, d: v.d / rows }, { x: b.x + dx, y: b.groundY + (y0 + y1) / 2, z: b.z + dz }, quat,
              { color: v.color, facade: v.facade, bay: v.bay, seed: v.seed + k * 0.007, offset: -(y0 - v.y0), held: true },
            );
            out.push({ chunk, lvl, dx, dz, y: (y0 + y1) / 2 });
          }
      }
      if (v.spire && v.spire > 1) {
        const { dx, dz } = world(v.cx, v.cz);
        const chunk = this.debris.add('beam', owner, { w: 1.4, h: v.spire, d: 1.4 }, { x: b.x + dx, y: b.groundY + v.y1 + v.spire / 2, z: b.z + dz }, quat, { color: STEEL, held: true });
        out.push({ chunk, lvl: Math.round(v.y1 / bandH), dx, dz, y: v.y1 + v.spire / 2 });
      }
    }
    return out;
  }

  // ------------------------------------------------------------ the ways down

  private plan(col: Collapse, b: Building, style: CollapseStyle, secs: Sec[], from?: { x: number; z: number }): void {
    const rng = this.rng;
    const top = secs.reduce((m, q) => Math.max(m, q.lvl), -1e9);
    const low = secs.reduce((m, q) => Math.min(m, q.lvl), 1e9);
    const levels = top - low + 1;
    const ang = rng.range(0, Math.PI * 2);
    const dirx = Math.cos(ang);
    const dirz = Math.sin(ang);
    const spinAbout = (k: number) => ({ x: -dirz * k, y: rng.range(-0.15, 0.15) * k, z: dirx * k });
    const still = { x: 0, y: 0, z: 0 };
    const push = (sec: Sec, at: number, vx: number, vy: number, vz: number, spin: { x: number; y: number; z: number }, blow = 0) => col.queue.push({ at, sec, vx, vy, vz, spin, blow });

    if (style === 'pancake') {
      // the floors give way at one level; everything above comes down on it and the floors below are crushed in turn
      const k = low + Math.floor(rng.range(0, 0.45) * levels);
      for (const q of secs) {
        if (q.lvl >= k) push(q, (q.lvl - k) * 0.17 + rng.next() * 0.05, rng.range(-0.8, 0.8), 0, rng.range(-0.8, 0.8), spinAbout(rng.range(0, 0.06)));
        else push(q, 0.3 + (k - q.lvl) * 0.2, 0, -3, 0, still);
      }
    } else if (style === 'implosion') {
      // charges at the base: the lowest floors blow out, the rest drops straight down into its own footprint
      for (const q of secs) {
        if (q.lvl <= low) push(q, 0, q.dx * 0.6 + rng.range(-1, 1), rng.range(1, 4), q.dz * 0.6 + rng.range(-1, 1), spinAbout(rng.range(0.1, 0.5)), 0.25);
        else push(q, 0.18 + (q.lvl - low) * 0.02, -q.dx * 0.35, -2, -q.dz * 0.35, spinAbout(0.02));
      }
    } else if (style === 'base') {
      // one side of the base fails: the lowest floors are thrown out that way and the mass above drops and leans after them
      for (const q of secs) {
        const side = q.dx * dirx + q.dz * dirz;
        if (q.lvl <= low + (levels > 6 ? 1 : 0) && side > -1) push(q, 0, dirx * rng.range(3, 6), rng.range(0.5, 2.5), dirz * rng.range(3, 6), spinAbout(rng.range(0.2, 0.7)), 0.3);
        else push(q, 0.25 + q.lvl * 0.015, dirx * 0.9, -1.5, dirz * 0.9, spinAbout(levels > 1 ? 0.22 : 0.09));
      }
    } else if (style === 'partial') {
      // the top comes away, sliding off to one side, floor by floor from the top
      for (const q of secs) {
        const slide = 1.6 + (q.lvl - low) * 0.6;
        push(q, (top - q.lvl) * 0.12 + rng.next() * 0.06, dirx * slide, 0.4, dirz * slide, spinAbout(0.25 + (q.lvl - low) * 0.05));
      }
    } else if (style === 'blast') {
      const fx = from?.x ?? b.x + dirx;
      const fz = from?.z ?? b.z + dirz;
      // (a harder blast throws the pieces harder: about the usual at the default power, half again as hard and then some at full)
      const k = Math.max(0.4, 0.1 + 1.8 * col.power);
      for (const q of secs) {
        const rx = b.x + q.dx - fx;
        const rz = b.z + q.dz - fz;
        const d = Math.max(1, Math.hypot(rx, rz));
        const power = (9 + rng.range(0, 10) + 14 / (1 + d * 0.05)) * k;
        push(q, q.lvl * 0.02, (rx / d) * power, (5 + rng.range(0, 10)) * Math.sqrt(k), (rz / d) * power, { x: rng.range(-1.5, 1.5) * k, y: rng.range(-1, 1) * k, z: rng.range(-1.5, 1.5) * k }, 1);
      }
    } else this.planTopple(col, b, secs);
    col.queue.sort((p, q) => p.at - q.at);
  }

  /** A tower falls like a felled tree, about a hinge on the ground, toward the side with the most room. */
  private planTopple(col: Collapse, b: Building, secs: Sec[]): void {
    const H = col.height;
    const off = this.rng.range(0, Math.PI / 4);
    const dirs = Array.from({ length: 8 }, (_, k) => off + (k * Math.PI) / 4);
    const weights = dirs.map((a) => {
      const ux = Math.cos(a);
      const uz = Math.sin(a);
      let penalty = 0;
      for (const o of this.growth.buildings) {
        if (o.id === b.id) continue;
        const rx = o.x - b.x;
        const rz = o.z - b.z;
        const along = rx * ux + rz * uz;
        if (along > 0 && along < H + o.w && Math.abs(rx * uz - rz * ux) < (o.w + b.w) / 2 + 6) penalty += Math.max(1, o.floors) / Math.max(8, along);
      }
      return 1 / (1 + penalty * 0.7) + 0.04;
    });
    let r = this.rng.next() * weights.reduce((t, v) => t + v, 0);
    let k = 0;
    for (; k < weights.length - 1; k++) {
      r -= weights[k];
      if (r <= 0) break;
    }
    const dx = Math.cos(dirs[k]);
    const dz = Math.sin(dirs[k]);
    const ex = Math.cos(b.angle);
    const ez = Math.sin(b.angle);
    const half = 0.5 * (Math.abs(dx * ex + dz * ez) * b.w + Math.abs(-dx * ez + dz * ex) * b.d);
    const hx = b.x + dx * half;
    const hz = b.z + dz * half;
    col.topple = {
      dx, dz, hx, hz, hy: b.groundY, height: H, theta: 0.04, omega: 0, breakAt: this.rng.range(0.55, 0.95), solids: [],
      parts: secs.map((sec) => {
        const rx = b.x + sec.dx - hx;
        const rz = b.z + sec.dz - hz;
        const q = sec.chunk.body.quaternion;
        return { sec, a: rx * dx + rz * dz, p: -rx * dz + rz * dx, y: sec.y, q0: new CANNON.Quaternion(q.x, q.y, q.z, q.w) };
      }),
    };
    // the neighbours in its way (those that already touch the tower where it stands are the tower's own business and are left out)
    const t = col.topple;
    const reach = H + b.w + b.d + 12;
    for (const o of this.growth.buildings) {
      if (o.id === b.id || Math.hypot(o.x - hx, o.z - hz) > reach) continue;
      for (const sol of this.solidsOf(o)) if (!t.parts.some((part) => this.touching(part.sec.chunk, part.sec.chunk.body.position, part.sec.chunk.body.quaternion, [sol], null))) t.solids.push(sol);
    }
  }

  // ------------------------------------------------------------ solid neighbours

  /**
   * The boxes a building is solid with: one for each block of its body (a podium and a tower on it are two boxes, not one box the
   * size of the whole thing), so wreckage lands on the podium and slides off the tower instead of stopping in the air.
   */
  private solidsOf(b: Building, whole = false): Solid[] {
    const key = `${b.floors}|${b.targetFloors}|${b.state}|${Math.round(b.progress * 20)}|${b.x}|${b.z}|${b.angle}|${b.baseY}`;
    let e = this.solidCache.get(b.id);
    if (!e || e.key !== key) {
      let solids: Solid[];
      if (this.growth.styleOf(b).shape === 'park') solids = [];
      else {
        const vols = this.volumes(b);
        const c = Math.cos(b.angle);
        const s = Math.sin(b.angle);
        solids = vols.length
          ? vols.map((v, part) => ({ id: b.id, part, x: b.x + v.cx * c - v.cz * s, z: b.z + v.cx * s + v.cz * c, w: v.w, d: v.d, y0: v.y0 <= 0.01 ? b.baseY : b.groundY + v.y0, y1: b.groundY + v.y1, angle: b.angle }))
          : buildingSolids([b], this.fh);
      }
      e = { key, whole: solids, sig: '', carved: solids };
      this.solidCache.set(b.id, e);
    }
    if (whole || !b.dents?.length) return e.whole;
    // holes blown in it are holes in the collider too: wreckage can fall through them, and rockets go deeper
    const sig = b.dents.map((d) => `${d.x.toFixed(1)},${d.y.toFixed(1)},${d.z.toFixed(1)},${d.r.toFixed(1)}`).join(';');
    if (e.sig !== sig) {
      e.sig = sig;
      e.carved = this.carveSolids(e.whole, b.dents);
    }
    return e.carved;
  }

  /** The boxes a building is made of, whole (holes not cut out of them): what the insides shown through its holes are built in. */
  shell(b: Building): readonly Solid[] {
    return this.solidsOf(b, true);
  }

  /** The boxes of a building with its holes cut out (each box is cut in its own frame). */
  private carveSolids(whole: readonly Solid[], dents: readonly Dent[]): Solid[] {
    const out: Solid[] = [];
    let part = 0;
    for (const s of whole) {
      const ca = Math.cos(s.angle);
      const sa = Math.sin(s.angle);
      const boxes = carve([{ x0: -s.w / 2, x1: s.w / 2, y0: s.y0, y1: s.y1, z0: -s.d / 2, z1: s.d / 2 }], dents, (d) => ({ x: (d.x - s.x) * ca + (d.z - s.z) * sa, z: -(d.x - s.x) * sa + (d.z - s.z) * ca }));
      for (const q of boxes) {
        if (part >= 200) break;
        const lx = (q.x0 + q.x1) / 2;
        const lz = (q.z0 + q.z1) / 2;
        out.push({ id: s.id, part: part++, x: s.x + lx * ca - lz * sa, z: s.z + lx * sa + lz * ca, w: q.x1 - q.x0, d: q.z1 - q.z0, y0: q.y0, y1: q.y1, angle: s.angle });
      }
    }
    return out;
  }

  /** Makes solid the buildings near anything that is falling or about to (and forgets the rest). */
  private refreshSolids(): void {
    const CELL = 48;
    const cells = new Set<number>();
    const mark = (x: number, z: number, r: number) => {
      for (let gx = Math.floor((x - r) / CELL); gx <= Math.floor((x + r) / CELL); gx++)
        for (let gz = Math.floor((z - r) / CELL); gz <= Math.floor((z + r) / CELL); gz++) cells.add(gx * 100003 + gz);
    };
    for (const col of this.active) mark(col.x, col.z, col.height + col.reach + 30);
    for (const c of this.debris.chunks) if (c.state !== 'resting') mark(c.body.position.x, c.body.position.z, 30);
    const solids: Solid[] = [];
    if (cells.size) for (const b of this.growth.buildings) if (cells.has(Math.floor(b.x / CELL) * 100003 + Math.floor(b.z / CELL))) solids.push(...this.solidsOf(b));
    if (this.solidCache.size > this.growth.buildings.length + 64) for (const id of [...this.solidCache.keys()]) if (!this.growth.building(id)) this.solidCache.delete(id);
    this.debris.setSolids(solids);
  }

  /**
   * The first of `solids` that a piece, standing at `pos` turned by `quat`, is inside or touching (judged at a grid of points through
   * its box: corners, edge middles, face middles, centre), or null. `at` (if given) gets the point of contact.
   */
  private touching(c: Chunk, pos: CANNON.Vec3, quat: CANNON.Quaternion, solids: readonly Solid[], at: { x: number; y: number; z: number } | null): Solid | null {
    const hw = c.w / 2;
    const hh = c.h / 2;
    const hd = c.d / 2;
    const rad = Math.hypot(hw, hh, hd);
    for (const s of solids) {
      if (Math.abs(pos.y - (s.y0 + s.y1) / 2) > rad + (s.y1 - s.y0) / 2 || Math.hypot(pos.x - s.x, pos.z - s.z) > rad + Math.hypot(s.w, s.d) / 2) continue;
      const ca = Math.cos(s.angle);
      const sa = Math.sin(s.angle);
      for (let ix = -1; ix <= 1; ix++)
        for (let iy = -1; iy <= 1; iy++)
          for (let iz = -1; iz <= 1; iz++) {
            quat.vmult(this.sample.set(ix * hw, iy * hh, iz * hd), this.samplePt);
            const wx = pos.x + this.samplePt.x;
            const wy = pos.y + this.samplePt.y;
            const wz = pos.z + this.samplePt.z;
            const dx = wx - s.x;
            const dz = wz - s.z;
            if (wy <= s.y0 || wy >= s.y1 || Math.abs(dx * ca + dz * sa) >= s.w / 2 || Math.abs(-dx * sa + dz * ca) >= s.d / 2) continue;
            if (at) {
              at.x = wx;
              at.y = wy;
              at.z = wz;
            }
            return s;
          }
    }
    return null;
  }

  // ------------------------------------------------------------ stepping

  /** Advances the collapses by `dt` real seconds (they pause with the game, and play at their own pace rather than the clock's). */
  step(dt: number): void {
    if (dt <= 0) return;
    if (this.solidVersion !== this.growth.version) {
      this.solidVersion = this.growth.version;
      this.solidIn = 0;
      this.clearSites();
    }
    const n = Math.min(4, Math.max(1, Math.ceil(dt * 30)));
    const h = Math.min(dt, 4 / 30) / n;
    for (let i = 0; i < n; i++) this.sub(h);
  }

  private sub(dt: number): void {
    this.clock += dt;
    // (the buildings that wreckage could hit are made solid: only those near what is falling, so the physics has a handful of boxes to look at, not the whole city)
    this.solidIn -= dt;
    if (this.solidIn <= 0) {
      this.solidIn = 0.25;
      this.refreshSolids();
    }
    this.dustLeft = 10;
    this.burstLeft = 5;
    this.cloudLeft = 2;
    this.fragLeft = 8;
    this.joltsLeft = 3;
    for (const col of this.active) this.advance(col, dt);
    this.react(this.debris.step(dt));
    this.expire(dt);
    this.hurt(dt);
    this.run();
    if (this.shakes.length && this.shakes[0].age > 2.2) this.shakes.splice(0, this.shakes.length, ...this.shakes.filter((k) => k.age <= 2.2));
    for (const k of this.shakes) k.age += dt;
    for (const col of [...this.active]) {
      const busy = col.queue.length > 0 || col.topple !== null || this.debris.chunks.some((q) => q.owner === col.id && q.state !== 'resting');
      col.settled = busy ? 0 : col.settled + dt;
      if (col.settled > 1.5) {
        this.active.splice(this.active.indexOf(col), 1);
        this.smoke(col.x, col.groundY + 1, col.z, Math.max(10, col.reach * 0.9), 0.6);
        this.cloud(col.x, col.groundY, col.z, Math.max(10, col.reach * 1.1), 0.5);
        this.kindle(col.x, col.z, col.reach, col.power, col.cause);
        this.version++;
      }
    }
    this.chain();
    this.tidyIn -= dt;
    if (this.tidyIn <= 0) {
      this.tidyIn = 0.5;
      this.tidy(0.5);
      this.drain();
    }
  }

  /** Buildings waiting for room come down one after another, half a second apart, as it frees up; one that has waited too long crumbles. */
  private drain(): void {
    // (a building that has come down some other way while it waited is forgotten at once)
    for (let i = this.waiting.length - 1; i >= 0; i--) if (!this.growth.building(this.waiting[i].id)) this.waiting.splice(i, 1);
    const w = this.waiting[0];
    if (!w) return;
    const b = this.growth.building(w.id)!;
    if (this.begin(b, { ...w.opts, last: this.clock - w.since > WAIT_MAX }) !== 'queued') this.waiting.shift();
  }

  /** Buildings brought down that are waiting for room to fall in. */
  get queued(): number {
    return this.waiting.length;
  }

  /** The world is full of old wreckage: the oldest pieces lying still are heaped into rubble until `keep` pieces remain. */
  private compact(keep: number): void {
    const old = this.debris.chunks.filter((c) => c.state === 'resting' && c.fade === 1).sort((p, q) => q.rested - p.rested);
    let more = this.debris.chunks.length - keep;
    for (const c of old) {
      if (more <= 0) break;
      const v = volOf(c);
      const r = Math.min(6, Math.max(1.2, 0.9 * Math.cbrt(v) + 0.6));
      this.heap(c.body.position.x, c.body.position.z, r, Math.min(2.4, Math.max(0.4, v / (Math.PI * r * r * 0.45))), c.color);
      this.debris.remove(c);
      more--;
    }
    this.version++;
  }

  /** Runs a collapse's script: releases pieces on time, and drives a toppling tower. */
  private advance(col: Collapse, dt: number): void {
    col.clock += dt;
    while (col.queue.length && col.queue[0].at <= col.clock) {
      const r = col.queue.shift()!;
      const q = r.sec.chunk;
      if (q.state !== 'held') continue;
      this.debris.release(q, { x: r.vx, y: r.vy, z: r.vz }, r.spin);
      if (r.blow > 0) this.shatter(q, null, r.blow);
    }
    const t = col.topple;
    if (!t) return;
    // a rod falling about one end: theta'' = 3g / (2L) * sin(theta)
    const before = t.theta;
    t.omega += ((3 * GRAVITY) / (2 * Math.max(8, t.height * 0.55))) * Math.sin(t.theta) * dt;
    t.theta += t.omega * dt;
    // it does not turn into a neighbour: if the next step would carry it into one it stops where it is and crashes against it
    const struck = this.toppleStrike(t);
    if (struck) {
      t.theta = before;
      this.toppleCrash(col, t, struck.solid, struck.parts, struck.at);
      return;
    }
    const sn = Math.sin(t.theta);
    const cs = Math.cos(t.theta);
    for (const part of t.parts) {
      const q = part.sec.chunk;
      if (q.state !== 'held') continue;
      this.posePart(t, part, t.theta, q.body.position, q.body.quaternion);
    }
    if (t.theta < t.breakAt) return;
    // it breaks apart: every piece leaves with the speed of the point it was at
    for (const part of t.parts) {
      const q = part.sec.chunk;
      if (q.state !== 'held') continue;
      const along = -part.a * sn + part.y * cs;
      const up = -part.y * sn - part.a * cs;
      this.debris.release(q, { x: t.dx * along * t.omega, y: up * t.omega, z: t.dz * along * t.omega }, { x: t.dz * t.omega, y: 0, z: -t.dx * t.omega });
    }
    col.topple = null;
    this.dust(t.hx, t.hy + 1, t.hz, Math.max(6, col.reach), 0.7);
    this.cloud(t.hx, t.hy, t.hz, Math.max(8, col.reach * 1.2), 0.8);
  }

  /** Where a part of a toppling tower is when the tower has turned by `theta`: the tower turns as one about the horizontal axis (dz, 0, -dx) through the hinge. */
  private posePart(t: Topple, part: Topple['parts'][number], theta: number, pos: CANNON.Vec3, quat: CANNON.Quaternion): void {
    const sn = Math.sin(theta);
    const cs = Math.cos(theta);
    const along = part.a * cs + part.y * sn;
    pos.set(t.hx + t.dx * along - t.dz * part.p, t.hy + part.y * cs - part.a * sn, t.hz + t.dz * along + t.dx * part.p);
    this.tilt.setFromAxisAngle(this.axis.set(t.dz, 0, -t.dx), theta);
    this.tilt.mult(part.q0, quat);
  }

  /** The neighbour a toppling tower would be inside at its present angle (with the parts that are in it, and a point of contact), or null. */
  private toppleStrike(t: Topple): { solid: Solid; parts: Topple['parts']; at: { x: number; y: number; z: number } } | null {
    if (t.solids.length === 0) return null;
    let hit: Solid | null = null;
    const parts: Topple['parts'] = [];
    const at = { x: 0, y: 0, z: 0 };
    const where = { x: 0, y: 0, z: 0 };
    for (const part of t.parts) {
      if (part.sec.chunk.state !== 'held') continue;
      this.posePart(t, part, t.theta, this.pose, this.poseQ);
      const solid = this.touching(part.sec.chunk, this.pose, this.poseQ, t.solids, where);
      if (!solid) continue;
      parts.push(part);
      if (!hit || part.y > at.y) {
        // (the point of contact reported is the highest: the top of the tower is what meets the neighbour first)
        hit = solid;
        Object.assign(at, where);
      }
    }
    return hit ? { solid: hit, parts, at } : null;
  }

  /**
   * A toppling tower has met a neighbouring building. It stops turning: every part is let go from where it is, the ones in contact
   * having lost most of their speed (and the nearest of those shatter on the spot), and the rest carrying on with theirs, so the
   * tower crumples against the building and slides down its face as pieces. The neighbour takes the blow (cracks, and comes down in
   * turn if it was a hard enough one: see `batter`), and the camera shakes, dust and debris fly and the crash is heard.
   */
  private toppleCrash(col: Collapse, t: Topple, solid: Solid, hitParts: Topple['parts'], at: { x: number; y: number; z: number }): void {
    const sn = Math.sin(t.theta);
    const cs = Math.cos(t.theta);
    const struck = new Set(hitParts);
    let energy = 0;
    let speed = 0;
    for (const part of t.parts) {
      const q = part.sec.chunk;
      if (q.state !== 'held') continue;
      const along = -part.a * sn + part.y * cs;
      const up = -part.y * sn - part.a * cs;
      const k = struck.has(part) ? 0.3 : 0.85;
      if (struck.has(part)) {
        const v = Math.abs(t.omega) * Math.hypot(along, up);
        speed = Math.max(speed, v);
        energy += 0.5 * q.mass * v * v;
      }
      this.debris.release(q, { x: t.dx * along * t.omega * k, y: up * t.omega * k, z: t.dz * along * t.omega * k }, { x: t.dz * t.omega * 0.6, y: 0, z: -t.dx * t.omega * 0.6 });
    }
    col.topple = null;
    const power = Math.min(1, energy / 3e7);
    this.dust(at.x, at.y, at.z, Math.min(22, 4 + Math.sqrt(energy) / 600), 0.5 + 0.5 * power);
    this.burst(at.x, at.y, at.z, Math.min(14, 3 + Math.sqrt(energy) / 1200), 0.5 + 0.5 * power, hex(this.growth.building(solid.id)?.wall ?? '#9a968c'));
    this.cloud(at.x, Math.min(at.y, col.groundY + 4), at.z, Math.max(8, Math.min(34, col.reach * 1.2)), 0.5 + 0.4 * power);
    this.crash(at.x, at.y, at.z, 0.6 + 0.4 * power);
    this.shake(at.x, at.y, at.z, Math.min(1, 0.35 + Math.sqrt(energy / 1.5e8)));
    // the neighbour's windows burst and bits of its wall are torn off and fall
    this.glass(at.x, at.y, at.z, Math.min(18, 5 + Math.sqrt(energy) / 900), 0.6 + 0.4 * power);
    this.frags(at.x, at.y, at.z, Math.min(10, 3 + Math.sqrt(energy) / 1500), 0.5 + 0.5 * power, hex(this.growth.building(solid.id)?.wall ?? '#9a968c'), Math.min(90, Math.round(24 + Math.sqrt(energy) / 150)), { x: t.dx * speed * 0.15, y: -2, z: t.dz * speed * 0.15 });
    // the neighbour is hit (it is damaged; a hard enough blow brings it down in a moment)
    this.batter(solid.id, energy * 0.8, col.id);
    // the parts in contact break up where they struck (a few at most: each break needs room for its pieces)
    const hitters = hitParts.filter((part) => part.sec.chunk.state === 'live').sort((p, q) => q.y - p.y).slice(0, 4);
    for (const part of hitters) {
      const q = part.sec.chunk;
      this.shatter(q, { x: at.x, y: at.y, z: at.z, energy: 0.5 * q.mass * speed * speed, speed, chunk: q, solid: solid.id, other: null }, 0.1);
    }
  }

  // ------------------------------------------------------------ rockets

  /** Chips shrink away when their time is up (a few seconds after they were knocked off), so a wall under fire does not bury the street. */
  private expire(dt: number): void {
    for (const c of this.ephemeral) {
      if (c.age < c.ttl) continue;
      c.fade -= dt / 1.1;
      if (c.fade <= 0) {
        this.debris.remove(c);
        this.ephemeral.delete(c);
        this.version++;
      }
    }
  }

  /** Takes all the chips away at once (the world needs the room). */
  private dropChips(): void {
    for (const c of this.ephemeral) this.debris.remove(c);
    this.ephemeral.clear();
    this.version++;
  }

  /** The nearest building a ray strikes: where, which way that face looks, and how far. Holes already blown in a building are open. */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max = 3000): { building: Building; x: number; y: number; z: number; nx: number; ny: number; nz: number; t: number } | null {
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len;
    dy /= len;
    dz /= len;
    let best: { building: Building; t: number; nx: number; ny: number; nz: number } | null = null;
    for (const b of this.growth.buildings) {
      const reach = Math.hypot(b.w, b.d) / 2 + Math.max(b.floors, b.targetFloors, 1) * this.fh * 0.6 + 4;
      const cx = b.x - ox;
      const cz = b.z - oz;
      const cy = b.groundY + reach * 0.4 - oy;
      const along = cx * dx + cy * dy + cz * dz;
      if (along < -reach || along > max + reach) continue;
      if (Math.hypot(cx - dx * along, cy - dy * along, cz - dz * along) > reach) continue;
      for (const s of this.solidsOf(b)) {
        const ca = Math.cos(s.angle);
        const sa = Math.sin(s.angle);
        // into the box's own frame, where it is axis-aligned
        const px = (ox - s.x) * ca + (oz - s.z) * sa;
        const pz = -(ox - s.x) * sa + (oz - s.z) * ca;
        const ux = dx * ca + dz * sa;
        const uz = -dx * sa + dz * ca;
        let t0 = 0;
        let t1 = max;
        let axis = -1;
        let sign = 0;
        const lo = [-s.w / 2, s.y0, -s.d / 2];
        const hi = [s.w / 2, s.y1, s.d / 2];
        const o = [px, oy, pz];
        const u = [ux, dy, uz];
        let miss = false;
        for (let k = 0; k < 3 && !miss; k++) {
          if (Math.abs(u[k]) < 1e-9) {
            if (o[k] < lo[k] || o[k] > hi[k]) miss = true;
            continue;
          }
          let ta = (lo[k] - o[k]) / u[k];
          let tb = (hi[k] - o[k]) / u[k];
          let face = -1;
          if (ta > tb) [ta, tb] = [tb, ta], (face = 1);
          if (ta > t0) {
            t0 = ta;
            axis = k;
            sign = face;
          }
          t1 = Math.min(t1, tb);
          if (t0 > t1) miss = true;
        }
        if (miss || axis < 0 || t0 <= 0.01 || (best && t0 >= best.t)) continue;
        // the face's outward normal in its frame, then in the world
        const ln = [0, 0, 0];
        ln[axis] = sign;
        best = { building: b, t: t0, nx: ln[0] * ca - ln[2] * sa, ny: ln[1], nz: ln[0] * sa + ln[2] * ca };
      }
    }
    return best ? { ...best, x: ox + dx * best.t, y: oy + dy * best.t, z: oz + dz * best.t } : null;
  }

  /**
   * A rocket strikes a building at `at` (the face there looks along `n`). A ball about `radius` metres (3-5) across its middle is taken out
   * of the building round the point: it becomes a hole in the wall and in the collider, the walls and floors in it break into pieces
   * that are blown out and fall and scatter and shrink away a few seconds later, the people there are hurt, and the rest of the building
   * stays up, battered. Hit after hit chips more away; if the holes take too much of one floor, everything above that floor comes down
   * (the whole building if it was the ground floor). Returns what happened.
   */
  rocket(b: Building, at: Vec3, n: Vec3, radius = 4): { radius: number; pieces: number; fails: number } {
    const rng = this.rng;
    const r = Math.min(6.4, Math.max(2.4, radius * rng.range(0.92, 1.1)));
    const style = this.growth.styleOf(b);
    const wall = hex(b.wall);
    const concrete = mix(wall, 0xa9a49a, 0.75);
    const dark = mix(wall, SOOT, 0.35);
    // the ball bites in from the wall (and never goes under the ground)
    const c = { x: at.x - n.x * 0.35 * r, y: Math.max(at.y - n.y * 0.35 * r, b.groundY + 1.2), z: at.z - n.z * 0.35 * r };
    const whole = this.solidsOf(b, true);
    const inside = (x: number, y: number, z: number): boolean => {
      for (const s of whole) {
        if (y <= s.y0 || y >= s.y1) continue;
        const dx = x - s.x;
        const dz = z - s.z;
        const ca = Math.cos(s.angle);
        const sa = Math.sin(s.angle);
        if (Math.abs(dx * ca + dz * sa) < s.w / 2 && Math.abs(-dx * sa + dz * ca) < s.d / 2) return true;
      }
      return false;
    };
    this.dustLeft = 5;
    this.burstLeft = 3;
    this.fragLeft = 4;
    this.cloudLeft = 2;

    // what comes out of the hole: pieces of wall, floor, concrete and steel, flung out from the wall (as many as the physics has room for)
    const room = Math.max(0, Math.min(MAX_HIT_PIECES, MAX_ACTIVE - this.debris.active - 8, MAX_CHUNKS - this.debris.chunks.length - 4));
    const want = Math.min(room, Math.round(6 + r * r * 0.7));
    const yaw = yawQuat(b.angle);
    const ca = Math.cos(b.angle);
    const sa = Math.sin(b.angle);
    // is the face looking along the building's own x or z (a wall), or up (a roof)?
    const nlx = n.x * ca + n.z * sa;
    const nlz = -n.x * sa + n.z * ca;
    const onWall = Math.abs(n.y) < 0.7;
    const thinX = Math.abs(nlx) > Math.abs(nlz);
    let made = 0;
    for (let tries = 0; made < want && tries < want * 6; tries++) {
      // a point in the ball that is in the building
      const a = rng.range(0, Math.PI * 2);
      const e = Math.asin(rng.range(-1, 1));
      const dist = r * 0.85 * Math.cbrt(rng.next());
      const px = c.x + Math.cos(a) * Math.cos(e) * dist;
      const py = c.y + Math.sin(e) * dist;
      const pz = c.z + Math.sin(a) * Math.cos(e) * dist;
      if (py < b.groundY + 0.3 || !inside(px, py, pz)) continue;
      // outward, along the face's normal and away from the middle of the blast; none goes into the building
      let vx = px - c.x + n.x * r * 0.9;
      let vy = py - c.y + n.y * r * 0.9;
      let vz = pz - c.z + n.z * r * 0.9;
      const vl = Math.hypot(vx, vy, vz) || 1;
      const speed = rng.range(5, 13) * (0.65 + 0.09 * r);
      vx = (vx / vl) * speed;
      vy = (vy / vl) * speed + rng.range(1.5, 4.5);
      vz = (vz / vl) * speed;
      const into = vx * n.x + vy * n.y + vz * n.z;
      if (into < 0.3 * speed) {
        vx += n.x * (0.3 * speed - into);
        vy += n.y * (0.3 * speed - into);
        vz += n.z * (0.3 * speed - into);
      }
      const roll = rng.next();
      let kind: ChunkKind;
      let size: { w: number; h: number; d: number };
      let quat: { x: number; y: number; z: number; w: number } = yaw;
      let color = concrete;
      let facade = '';
      if (roll < 0.34 && onWall && Math.hypot(px - at.x, pz - at.z) < r) {
        // a panel of the outside wall, with its windows
        kind = 'wall';
        const along = rng.range(0.9, 1.9);
        const high = rng.range(0.9, 1.7);
        size = thinX ? { w: 0.36, h: high, d: along } : { w: along, h: high, d: 0.36 };
        color = wall;
        facade = style.facade;
      } else if (roll < 0.62) {
        kind = 'lump';
        size = { w: rng.range(0.6, 1.5), h: rng.range(0.5, 1.2), d: rng.range(0.6, 1.5) };
        quat = this.randomQuat();
      } else if (roll < 0.8) {
        kind = 'slab';
        size = { w: rng.range(1.0, 2.2), h: rng.range(0.2, 0.34), d: rng.range(1.0, 2.2) };
        quat = this.randomQuat();
        color = dark;
      } else if (roll < 0.92) {
        kind = 'beam';
        size = { w: 0.35, h: 0.35, d: rng.range(1.4, 3.0) };
        quat = this.randomQuat();
        color = STEEL;
      } else {
        kind = 'block';
        size = { w: rng.range(0.4, 0.8), h: rng.range(0.4, 0.8), d: rng.range(0.4, 0.8) };
        quat = this.randomQuat();
        color = dark;
      }
      const chunk = this.debris.add(kind, -1, size, { x: px, y: py, z: pz }, quat, {
        color, facade, bay: style.bay, seed: (b.id * 0.6180339887 + made * 0.013) % 1, offset: 0, gen: 1, density: kind === 'beam' ? undefined : 130,
        velocity: { x: vx, y: vy, z: vz }, spin: { x: rng.range(-5, 5), y: rng.range(-5, 5), z: rng.range(-5, 5) }, ttl: rng.range(7, 11),
      });
      this.ephemeral.add(chunk);
      made++;
    }

    // the hole itself, in the wall and in the collider
    const dents = (b.dents ??= []);
    addDent(dents, { x: c.x, y: c.y, z: c.z, r, n: { x: n.x, y: n.y, z: n.z } });
    b.condition = Math.min(b.condition, 0.44);
    this.growth.touch();

    // the bang: fire and smoke and dust, flying bits and glass, a thump and a shake
    const vel = { x: n.x * 7, y: n.y * 7 + 2, z: n.z * 7 };
    this.burst(at.x, at.y, at.z, r * 1.1, 1, wall);
    this.dust(at.x, at.y, at.z, r * 1.8, 0.85);
    this.smoke(c.x, c.y, c.z, r * 1.2, 0.7);
    this.frags(at.x, at.y, at.z, r, 0.95, concrete, Math.round(30 + r * 9), vel);
    this.glass(at.x, at.y, at.z, r * 1.5, 0.9);
    if (at.y - b.groundY < 6) this.cloud(at.x, b.groundY, at.z, r * 2.2, 0.6);
    // only a hit right at the ground, on the foot of the wall, scars the ground; one higher up leaves its mark on the building and nowhere else
    if (at.y - b.groundY < 1.6 && this.craterHook) {
      const sx = at.x + n.x * r * 0.6;
      const sz = at.z + n.z * r * 0.6;
      const surfaces = this.surfaces?.(sx, sz, r);
      if (surfaces && surfaces.some((s) => s !== 'water')) this.craterHook(sx, sz, r * 0.8, 0.6, surfaces);
    }
    this.crash(at.x, at.y, at.z, 0.8);
    this.shake(at.x, at.y, at.z, 0.4 + 0.05 * r);

    // the people: those in the rooms it opened are killed, a few of them seen falling out of the hole; those outside near it are hurt
    this.hurtByRocket(b, c, r, n);
    if (this.fireRng.chance(0.4)) this.fireHook?.(b.x, b.z, 0, b.id, c);
    this.batter(b.id, 1.4e6 * (r / 4) ** 2, -1);

    // can the floors above still stand? Look floor by floor for the lowest one that has lost too much of its footprint
    let fails = -1;
    const floors = Math.max(1, b.floors);
    const boxes = this.solidsOf(b, true);
    for (let k = 0; k < floors; k++) {
      if (floorLoss(boxes, dents, b.groundY + k * this.fh, b.groundY + (k + 1) * this.fh, 8) >= FLOOR_FAILS) {
        fails = k;
        break;
      }
    }
    if (fails >= 0) {
      // (a fall already waiting for it, from the knocks it has taken, is replaced by this one: it has lost its footing)
      for (let i = this.pending.length - 1; i >= 0; i--) if (this.pending[i].id === b.id) this.pending.splice(i, 1);
      const cause = 'crushed when a rocket brought the building down';
      const at2 = this.clock + rng.range(0.9, 2.2);
      // (the ground floor going takes the whole building; a floor higher up takes what is above it, and the floors below stay)
      if (fails === 0 || floors < 3) this.pending.push({ id: b.id, at: at2, depth: 1, partial: false, style: 'base', cause });
      else this.pending.push({ id: b.id, at: at2, depth: 1, partial: true, style: 'partial', keep: fails, cause });
    }
    this.version++;
    return { radius: r, pieces: made, fails };
  }

  /** A rocket that hits the ground (or anything else that is not a building): a smaller bang, and the people near it. */
  groundBlast(x: number, y: number, z: number, radius = 4): void {
    this.groundEffects(x, y, z, radius, 0.9, true);
    this.crash(x, y, z, 0.6);
    this.shake(x, y, z, 0.3);
    this.blastPeople(x, y, z, rocketReach(radius), 0.9, 'killed by a rocket');
    if (this.fireRng.chance(0.25)) this.fireHook?.(x, z, radius * 0.8);
  }

  /**
   * An explosion on the ground that throws no one (a vehicle going up): the dust, debris and crater of a blast of this `radius` and
   * `power` (1 is a rocket).
   */
  surfaceBurst(x: number, y: number, z: number, radius: number, power: number): void {
    this.groundEffects(x, y, z, radius, power, true);
    this.crash(x, y, z, 0.3 + 0.3 * power);
    this.shake(x, y, z, 0.15 * power);
  }

  /**
   * What a blast on the ground throws up: dust of the colour of the ground, debris of what the ground is made of (asphalt, concrete, earth
   * and turf, sand, stone; a mix where it covers more than one kind), a splash and no debris where it falls on water; and, when the
   * ground can hold one, the crater it leaves.
   */
  private groundEffects(x: number, y: number, z: number, radius: number, power: number, crater: boolean): void {
    this.dustLeft = 4;
    this.burstLeft = 2;
    this.fragLeft = 3;
    this.cloudLeft = 1;
    const surfaces = this.surfaces?.(x, z, radius);
    const dry = surfaces ? surfaces.filter((s) => s !== 'water') : undefined;
    this.dust(x, y + 0.5, z, radius * 1.6, 0.8 * power, surfaces);
    if (!surfaces || dry!.length > 0) {
      this.burst(x, y + 0.5, z, radius, 0.9 * power, 0x8a7a66, dry);
      this.frags(x, y + 0.5, z, radius, 0.8 * power, 0x8a7a66, Math.round(40 * power), { x: 0, y: 5, z: 0 }, dry);
    }
    if (surfaces?.includes('water')) this.emit({ kind: 'splash', x, y, z, size: radius, power, surfaces });
    this.smoke(x, y + 1, z, radius, 0.6 * power);
    if (crater && surfaces && dry!.length > surfaces.length / 2) this.craterHook?.(x, z, radius, power, surfaces);
  }

  /**
   * Pieces torn off a vehicle by a blast (`parts`, see `PART`): the doors and bonnet are flat panels in the car's paint, a bumper a bar
   * of dark steel, and the glass bursts as a spray of shards. They fly off the way the vehicle was hit, fall, bounce and are gone a few
   * seconds later.
   */
  carParts(x: number, y: number, z: number, color: number, parts: number, v: Vec3): void {
    const room = Math.max(0, Math.min(MAX_HIT_PIECES, MAX_ACTIVE - this.debris.active - 8, MAX_CHUNKS - this.debris.chunks.length - 4));
    const rng = this.reactRng;
    const list: { bit: number; kind: ChunkKind; size: { w: number; h: number; d: number }; color: number }[] = [
      { bit: 1, kind: 'slab', size: { w: 1.1, h: 0.07, d: 0.9 }, color },
      { bit: 2, kind: 'slab', size: { w: 1.1, h: 0.07, d: 0.9 }, color },
      { bit: 4, kind: 'beam', size: { w: 0.3, h: 0.25, d: 1.7 }, color: 0x2b2d31 },
      { bit: 8, kind: 'beam', size: { w: 0.3, h: 0.25, d: 1.7 }, color: 0x2b2d31 },
      { bit: 16, kind: 'slab', size: { w: 1.3, h: 0.07, d: 1.5 }, color },
    ];
    let made = 0;
    for (const p of list) {
      if ((parts & p.bit) === 0 || made >= room) continue;
      made++;
      const chunk = this.debris.add(p.kind, -1, p.size, { x: x + rng.range(-1, 1), y: y + 0.6, z: z + rng.range(-1, 1) }, this.randomQuat(), {
        color: p.color, facade: '', bay: 1, seed: rng.next(), offset: 0, gen: 1, density: 120,
        velocity: { x: v.x * rng.range(0.7, 1.4) + rng.range(-3, 3), y: Math.max(2, v.y) * rng.range(0.7, 1.3) + rng.range(1, 4), z: v.z * rng.range(0.7, 1.4) + rng.range(-3, 3) },
        spin: { x: rng.range(-9, 9), y: rng.range(-9, 9), z: rng.range(-9, 9) }, ttl: rng.range(6, 10),
      });
      this.ephemeral.add(chunk);
    }
    if (parts & 32) this.glass(x, y + 1, z, 3.5, 0.8);
  }

  /** A random orientation. */
  private randomQuat(): { x: number; y: number; z: number; w: number } {
    const u = this.rng.next();
    const v = this.rng.next() * Math.PI * 2;
    const w = this.rng.next() * Math.PI * 2;
    const a = Math.sqrt(1 - u);
    const b = Math.sqrt(u);
    return { x: a * Math.sin(v), y: a * Math.cos(v), z: b * Math.sin(w), w: b * Math.cos(w) };
  }

  /**
   * People in the open near a blast react to it, each in their own way (see `reactionTo`): the nearest are flung with a random push,
   * angle and spin, and killed if the blast alone would kill them; farther ones are knocked down (and get up again), and the farthest
   * stagger, duck with their arms over their head, crawl or run in a panic. `reach` is how far the blast carries, `power` how hard it
   * hits at its middle (1 is a rocket). Only blasts low enough to reach the street count.
   */
  blastPeople(x: number, y: number, z: number, reach: number, power: number, cause: string): void {
    for (const v of this.npcs.outdoorsNear(x, z, reach)) {
      const n = v.npc;
      if (n.controlled && !this.fleeing.has(n.id) && !this.panic?.has(n.id)) continue;
      const dx = v.x - x;
      const dz = v.z - z;
      // (true distance in three dimensions, to the person's chest: a blast high up a wall is far from the people in the street below)
      const d = Math.hypot(dx, dz, y - (this.debris.ground(v.x, v.z) + 1.2)) || 0.5;
      if (d >= reach) continue;
      const mass = massOf(ageOf(n, this.npcs.time), (n.id * 0.6180339887) % 1);
      const rea = reactionTo(d / reach, power, dx, dz, mass, () => this.reactRng.next());
      if (rea.kind === 'none') continue;
      if (rea.kind === 'launch' || rea.kind === 'fall') {
        if (this.fleeing.delete(n.id)) {
          this.npcs.stance.delete(n.id);
          this.npcs.release(n.id);
        }
        this.panic?.drop(n.id);
        const extra = { spin: rea.spin, flail: rea.flail, wound: rea.hurt, mass, sever: rea.sever };
        if (rea.lethal) this.npcs.eliminate([n.id], cause, () => rea.push, false, undefined, () => extra);
        else this.npcs.knockDown(n.id, rea.push, true, extra);
        continue;
      }
      this.panic?.drop(n.id); // (the blast's own reaction takes over)
      if (!this.npcs.possess(n.id)) continue;
      n.x = v.x;
      n.z = v.z;
      n.heading = v.heading;
      if (rea.hurt > 0) this.npcs.stain(n.id, rea.hurt);
      const kid = mass < 45;
      const mode = rea.kind === 'panic' ? 'panic' : rea.kind;
      if (mode !== 'panic') this.npcs.stance.set(n.id, mode);
      this.fleeing.set(n.id, { fx: x, fz: z, safe: reach + 8, started: this.clock, until: this.clock + rea.seconds, speed: (kid ? 3.4 : 4.3) + 1.2 * this.reactRng.next(), mode });
    }
  }

  /** The people hurt by a rocket that struck a building: inside (the share is the share of the building that was blown away) and outside. */
  private hurtByRocket(b: Building, c: { x: number; y: number; z: number }, r: number, n: Vec3): void {
    const cause = 'killed by a rocket';
    const ids = this.npcs.npcs.filter((p) => p.phase === 'inside' && p.at === b.id).map((p) => p.id);
    if (ids.length) {
      const volume = this.volumes(b).reduce((t, v) => t + v.w * v.d * (v.y1 - v.y0), 0) || 1;
      const share = Math.min(0.85, 0.06 + (3.2 * (4 / 3) * Math.PI * r ** 3 * 0.5) / volume);
      const dead = ids.filter(() => this.rng.chance(share));
      // a few are seen thrown out of the hole
      const shown = dead.slice(0, 3);
      this.npcs.eliminate(
        shown,
        cause,
        () => ({ x: n.x * 5 + this.rng.range(-1.5, 1.5), y: 2 + this.rng.next() * 3, z: n.z * 5 + this.rng.range(-1.5, 1.5) }),
        false,
        () => {
          const x = c.x + n.x * r * 0.7 + this.rng.range(-0.6, 0.6) * r;
          const z = c.z + n.z * r * 0.7 + this.rng.range(-0.6, 0.6) * r;
          return { x, y: Math.max(0.3, c.y - this.debris.ground(x, z)), z };
        },
      );
      if (dead.length > shown.length) this.npcs.eliminate(dead.slice(shown.length), cause);
    }
    this.blastPeople(c.x + n.x * r * 0.5, c.y, c.z + n.z * r * 0.5, rocketReach(r), 1, cause);
  }

  // ------------------------------------------------------------ what the knocks do

  private react(hits: DebrisHit[]): void {
    const doomed = new Map<Chunk, DebrisHit>();
    for (const h of hits) {
      const c = h.chunk;
      if (c.state !== 'live') continue;
      if (h.energy > 1.5e5) this.dust(h.x, h.y + 0.5, h.z, Math.min(16, 2 + Math.sqrt(h.energy) / 600), Math.min(1, h.energy / 3e7));
      if (h.energy > 3e5) this.burst(h.x, h.y + 0.5, h.z, Math.min(8, 1.5 + Math.sqrt(h.energy) / 1500), Math.min(1, 0.25 + h.energy / 4e7), c.color);
      if (h.energy > 2e7) this.cloud(h.x, h.y, h.z, Math.min(30, 6 + Math.sqrt(h.energy) / 400), Math.min(1, h.energy / 2e8));
      if (h.energy > 4e6) this.shake(h.x, h.y, h.z, Math.min(1, Math.sqrt(h.energy / 1.5e8)));
      if (h.energy > 6e6) this.crash(h.x, h.y, h.z, Math.min(1, Math.sqrt(h.energy / 1.2e8)));
      // a heavy piece landing drives the rubble round it aside (a few knocks at a time, and only while there is room for more moving pieces)
      if (h.energy > 5e6 && this.joltsLeft > 0 && this.debris.active < MAX_ACTIVE - 8 && isBig(c.kind)) {
        this.joltsLeft--;
        this.debris.jolt(h.x, h.y, h.z, Math.min(16, 4 + Math.sqrt(h.energy) / 2500), 2 + Math.sqrt(h.energy) / 5000, c);
      }
      if (h.solid >= 0) this.batter(h.solid, h.energy, c.owner);
      // (the bigger and more brittle, the sooner it breaks: a floor of windows at once, a lump or a plate only on a hard landing)
      const breaks = c.kind === 'section' ? 5 : c.kind === 'wall' ? 7 : c.kind === 'lump' ? 9 : c.kind === 'slab' ? 10 : Infinity;
      if (c.gen < 2 && h.speed >= breaks && !doomed.has(c) && !c.ttl) doomed.set(c, h);
    }
    for (const [c, h] of doomed) this.shatter(c, h, 0);
  }

  /** A building takes a knock from debris: it is damaged, and once cracked or broken it may come down. */
  private batter(id: number, energy: number, owner: number): void {
    const o = this.growth.building(id);
    if (!o) return;
    const strength = (1e6 + 0.45e6 * Math.max(1, o.floors)) * (0.5 + 0.5 * o.condition);
    const before = this.damage.get(id) ?? 0;
    const d = Math.min(1.5, before + (DAMAGE_SCALE * energy) / strength);
    if (d <= before) return;
    this.damage.set(id, d);
    o.condition = Math.min(o.condition, 1 - 0.65 * Math.min(1, d));
    if (Math.floor(d * 5) > Math.floor(before * 5)) {
      this.growth.touch();
      // a cracked building may catch fire (broken wiring and gas), more likely the harder it was hit
      if (this.fireRng.chance(0.1 + 0.25 * Math.min(1, d))) this.fireHook?.(o.x, o.z, 0, o.id, { x: o.x, y: o.groundY + this.fireRng.next() * Math.max(1, o.floors) * this.fh, z: o.z });
    }
    const depth = (this.depths.get(owner) ?? 0) + 1;
    if (depth > MAX_DEPTH || this.pending.length >= MAX_PENDING || this.pending.some((p) => p.id === id)) return;
    const st = this.growth.styleOf(o);
    if (d >= 1) this.pending.push({ id, at: this.clock + this.rng.range(1.2, 3.5), depth, partial: false });
    else if (d >= PARTIAL_AT && o.floors >= 5 && st.shape === 'box' && !st.design && !this.partialDone.has(id)) this.pending.push({ id, at: this.clock + this.rng.range(1.2, 3.5), depth, partial: true });
  }

  /** Buildings that have taken too much come down, a moment after the knock. */
  private chain(): void {
    for (const p of [...this.pending]) {
      if (this.clock < p.at) continue;
      const o = this.growth.building(p.id);
      if (!o) {
        this.pending.splice(this.pending.indexOf(p), 1);
        continue;
      }
      if (this.active.length >= MAX_COLLAPSES) {
        p.at = this.clock + 2;
        continue;
      }
      this.pending.splice(this.pending.indexOf(p), 1);
      this.begin(o, { style: p.style ?? (p.partial ? 'partial' : undefined), keepFloors: p.keep, cause: p.cause ?? 'crushed when a building fell on it', depth: p.depth });
    }
  }

  /**
   * A floor of a building (a section) breaks as the hollow thing it is: see `shellPieces`. Anything else is broken up along natural
   * cracks: its volume is cut into the cells of a Voronoi diagram, with the small cells crowded where it
   * was hit and big ones away from there, so it comes apart into a few large slabs, more medium lumps and many small bits, none of them
   * square. The biggest cells become pieces of physics (wall panels that keep the windows where they were part of the outside wall,
   * lumps and plates of concrete, rubble blocks, and steel beams out of a floor); the small ones are not simulated, they are thrown as
   * loose bits (see the `frags` effect) with the motion of the piece. The pieces carry on with the parent's motion plus a kick outward;
   * with no room left the piece simply becomes a heap.
   */
  private shatter(c: Chunk, hit: DebrisHit | null, power: number): void {
    if (c.state === 'resting' || !this.debris.chunks.includes(c) || c.kind === 'beam' || c.kind === 'block' || c.kind === 'furniture') return;
    const rng = this.rng;
    const p = c.body.position;
    const q = c.body.quaternion;
    const v = c.body.velocity;
    const w = c.body.angularVelocity;
    const volume = volOf(c);
    const col = this.active.find((a) => a.id === c.owner);
    const cp = col?.power ?? 0.5;
    // the room there is is shared among the sections still to break, so the last are not left with nothing
    const waiting = Math.max(1, this.debris.chunks.filter((k) => k.kind === 'section' && k.state !== 'resting').length);
    const room = Math.min(Math.floor((MAX_ACTIVE - this.debris.active + 1) / waiting) + 1, MAX_SHELL, MAX_CHUNKS - this.debris.chunks.length + 1);
    const speed = hit?.speed ?? 0;
    const hard = Math.min(1, 0.4 + speed / 30 + power);
    // (broken concrete is pale grey whatever the wall was: its colour only tints it)
    const rubble = mix(c.color, 0x8d877d, 0.72);
    const concrete = mix(c.color, 0xa9a49a, 0.8);
    const reach = Math.min(8, 1.5 + Math.cbrt(volume) * 0.35);
    if (room < 3) {
      this.remove(c, hard, reach);
      this.heap(p.x, p.z, Math.min(6, 1.2 + Math.sqrt(c.w * c.d) * 0.25), Math.min(3, 0.8 + c.h * 0.15), rubble);
      this.frags(p.x, p.y, p.z, reach, hard, c.color, Math.min(60, Math.round(14 + Math.cbrt(volume) * 5)), v);
      return;
    }
    // where it was hit, in its own frame (or somewhere low and off-centre, for a piece blown apart in the air)
    const half: V3 = [c.w / 2, c.h / 2, c.d / 2];
    let focus: V3;
    if (hit) {
      const local = q.inverse(new CANNON.Quaternion()).vmult(new CANNON.Vec3(hit.x - p.x, hit.y - p.y, hit.z - p.z));
      focus = [Math.max(-half[0], Math.min(half[0], local.x)), Math.max(-half[1], Math.min(half[1], local.y)), Math.max(-half[2], Math.min(half[2], local.z))];
    } else focus = [rng.range(-0.4, 0.4) * c.w, rng.range(-0.5, 0.1) * c.h, rng.range(-0.4, 0.4) * c.d];

    let specs: Piece[];
    let small = volume * 0.1;
    // a floor of a building is hollow: it comes apart into its floor plate, the panels of its outside walls (with the windows in them),
    // columns and, in a building near the player, what was in the rooms; a piece that is not a floor, or when there is little room,
    // is broken into lumps along natural cracks
    if (c.kind === 'section' && room >= SHELL_ROOM && c.h >= 2.4 && c.w >= 4 && c.d >= 4) specs = this.shellPieces(c, room, focus, col?.near ?? true, col?.use ?? 'office', concrete);
    else {
      const beams = c.kind === 'section' ? Math.min(volume > 300 ? 2 : 1, Math.max(0, room - 5)) : 0;
      const keep = Math.min(room, MAX_BREAK) - beams;
      const extra = Math.round((4 + Math.cbrt(volume) * 0.6) * (0.7 + 0.6 * cp));
      const size = { w: c.w, h: c.h, d: c.d };
      const cells = voronoiFracture(size, scatterSites(rng, size, Math.min(26, keep + extra), focus)).sort((a, b) => b.volume - a.volume);
      specs = [];
      for (const s of cells.slice(0, keep)) {
        if (s.volume < MIN_PIECE) break;
        // (the body is the biggest box inside the cell: cells do not overlap, so neither do the boxes, and nothing starts inside anything else)
        const ib = inscribedBox(s);
        const ex = 2 * ib.hx;
        const ey = 2 * ib.hy;
        const ez = 2 * ib.hz;
        const x = ib.x;
        const y = ib.y;
        const z = ib.z;
        const bw = Math.max(0.2, ex);
        const bh = Math.max(0.15, ey);
        const bd = Math.max(0.2, ez);
        if (ey < 0.45 * Math.min(ex, ez) && ex * ey * ez >= 0.3) specs.push({ kind: 'slab', w: bw, h: bh, d: bd, x, y, z, yaw: 0, facade: '', color: concrete, offset: 0, density: 160 });
        else if (ex * ey * ez >= 0.6) specs.push({ kind: 'lump', w: bw, h: bh, d: bd, x, y, z, yaw: 0, facade: '', color: rng.chance(0.5) ? concrete : rubble, offset: 0, density: 160 });
        else specs.push({ kind: 'block', w: bw, h: bh, d: bd, x, y, z, yaw: 0, facade: '', color: rubble, offset: 0, density: 110 });
      }
      small = cells.slice(specs.length).reduce((t, s) => t + s.volume, 0);
      // steel out of the floor of a section
      for (let i = 0; i < beams; i++)
        specs.push({ kind: 'beam', w: 0.5, h: 0.5, d: Math.min(Math.max(c.w, c.d), 16) * rng.range(0.5, 0.95), x: rng.range(-0.4, 0.4) * c.w, y: rng.range(-0.4, 0.4) * c.h, z: rng.range(-0.4, 0.4) * c.d, yaw: rng.range(0, 6.28), facade: '', color: STEEL, offset: 0 });
    }
    if (specs.length < 3) {
      this.remove(c, hard, reach);
      this.heap(p.x, p.z, Math.min(6, 1.2 + Math.sqrt(c.w * c.d) * 0.25), Math.min(3, 0.8 + c.h * 0.15), rubble);
      this.frags(p.x, p.y, p.z, reach, hard, c.color, Math.min(60, Math.round(14 + Math.cbrt(volume) * 5)), v);
      return;
    }

    // what was too small to be a piece became loose bits that carry on with the piece's motion
    this.debris.remove(c);
    if (c.facade) this.glass(p.x, p.y, p.z, Math.min(18, 3 + Math.sqrt(c.w * c.d) * 0.3), hard);
    this.dust(hit?.x ?? p.x, hit?.y ?? p.y, hit?.z ?? p.z, Math.min(18, 3 + Math.sqrt(c.w * c.d) * 0.35), hard);
    this.burst(hit?.x ?? p.x, hit?.y ?? p.y, hit?.z ?? p.z, Math.min(16, 2 + Math.sqrt(c.w * c.d) * 0.45), hard, c.color);
    this.frags(hit?.x ?? p.x, hit?.y ?? p.y, hit?.z ?? p.z, reach, hard, c.color, Math.min(90, Math.round(16 + Math.cbrt(small + volume * 0.1) * 8 * (0.6 + cp))), v);
    const tmp = new CANNON.Vec3();
    const r = new CANNON.Vec3();
    for (const s of specs) {
      q.vmult(tmp.set(s.x, s.y, s.z), r);
      const at = { x: p.x + r.x, y: p.y + r.y, z: p.z + r.z };
      const away = Math.hypot(r.x, r.z) > 0.1 ? { x: r.x, z: r.z } : { x: rng.range(-1, 1), z: rng.range(-1, 1) };
      const d = Math.hypot(away.x, away.z) || 1;
      const kick = (rng.range(0.4, 1.4) + Math.min(3, speed * 0.1) + power * 7) * (0.3 + 1.4 * cp);
      const qy = new CANNON.Quaternion().setFromAxisAngle(new CANNON.Vec3(0, 1, 0), s.yaw);
      const qq = q.mult(qy, new CANNON.Quaternion());
      // (a piece keeps part of the motion of the point it was at: the rest of a tumbling section's speed is lost in the break; none leaves faster than a blast could throw it)
      let vx = v.x * 0.5 + 0.4 * (w.y * r.z - w.z * r.y) + (away.x / d) * kick;
      let vz = v.z * 0.5 + 0.4 * (w.x * r.y - w.y * r.x) + (away.z / d) * kick;
      const run = Math.hypot(vx, vz);
      const top = 34 * (0.5 + cp);
      if (run > top) {
        vx *= top / run;
        vz *= top / run;
      }
      this.debris.add(
        s.kind, c.owner, { w: s.w, h: s.h, d: s.d }, at, qq,
        {
          color: s.color, facade: s.facade, bay: c.bay, seed: c.seed, offset: s.offset, gen: c.gen + 1, age: c.age, density: s.density, variant: s.variant,
          velocity: { x: vx, y: v.y * 0.3 + 0.4 * (w.z * r.x - w.x * r.z) + rng.range(0, 1) + Math.min(2, speed * 0.05) + power * 3.5, z: vz },
          spin: { x: w.x * 0.5 + rng.range(-1.2, 1.2), y: w.y * 0.5 + rng.range(-1.2, 1.2), z: w.z * 0.5 + rng.range(-1.2, 1.2) },
        },
      );
    }
  }

  /**
   * The pieces of one hollow floor of a building, in its own frame: the floor plate (cracked into a few jagged slabs), the panels of the
   * four outside walls (thin, with the windows), the columns, and the furniture that stood in its rooms (only in a building near the
   * player). In that order of importance, as many as there is `room` for.
   */
  private shellPieces(c: Chunk, room: number, focus: V3, near: boolean, use: Use, concrete: number): Piece[] {
    const rng = this.rng;
    const tf = 0.45; // floor thickness
    const tw = 0.4; // wall thickness
    const gap = 0.04;
    const bottom = -c.h / 2;
    const wallH = c.h - tf - gap;
    const wallY = bottom + tf + gap + wallH / 2;
    const wallOffset = c.offset - (tf + gap);

    // the floor: its plate cracked along natural lines into a few slabs
    const plateSize = { w: c.w * 0.985, h: tf, d: c.d * 0.985 };
    // (with little room the floor is one plate, not cracked into several)
    const nPlate = room < 8 ? 1 : Math.max(2, Math.min(6, Math.round(Math.sqrt(c.w * c.d) / 4.5)));
    const plates: Piece[] = [];
    const sites = scatterSites(rng, plateSize, nPlate, [focus[0], 0, focus[2]]).map((s): V3 => [s[0], 0, s[2]]);
    for (const cell of voronoiFracture(plateSize, sites).sort((a, b) => b.volume - a.volume)) {
      const ib = inscribedBox(cell);
      if (4 * ib.hx * ib.hz < 0.8) continue;
      plates.push({ kind: 'slab', w: 2 * ib.hx, h: tf * 0.96, d: 2 * ib.hz, x: ib.x, y: bottom + tf / 2, z: ib.z, yaw: 0, facade: '', color: concrete, offset: 0, density: 160 });
    }

    // the walls: one panel a side, and long walls in two or three
    const panels: Piece[] = [];
    const extra: Piece[] = [];
    for (const [alongX, side] of [[true, 1], [true, -1], [false, 1], [false, -1]] as const) {
      const length = alongX ? c.w : c.d - 2 * tw;
      const n = Math.max(1, Math.min(3, Math.round(length / 7)));
      const cuts = [0, ...Array.from({ length: n - 1 }, (_, i) => (i + 1 + rng.range(-0.3, 0.3)) / n), 1];
      for (let i = 0; i < n; i++) {
        const len = (cuts[i + 1] - cuts[i]) * length - 0.05;
        const mid = (cuts[i] + cuts[i + 1]) / 2 - 0.5;
        const piece: Piece = {
          kind: 'wall', w: alongX ? len : tw, h: wallH, d: alongX ? tw : len, x: alongX ? mid * length : side * (c.w / 2 - tw / 2), y: wallY,
          z: alongX ? side * (c.d / 2 - tw / 2) : mid * length, yaw: 0, facade: c.facade, color: c.color, offset: wallOffset,
        };
        (i === 0 ? panels : extra).push(piece);
      }
    }

    // columns standing inside, and (near the player) the furniture of the rooms
    const columns: Piece[] = [];
    const cx = Math.max(0.5, c.w / 2 - 1.6);
    const cz = Math.max(0.5, c.d / 2 - 1.6);
    for (const [sx, sz] of [[1, 1], [-1, -1], [1, -1], [-1, 1]]) columns.push({ kind: 'beam', w: 0.55, h: wallH, d: 0.55, x: sx * cx, y: wallY, z: sz * cz, yaw: 0, facade: '', color: concrete, offset: 0 });
    const things: Piece[] = [];
    if (near) {
      const kit = KITS[use];
      const spots: [number, number][] = [];
      for (let i = 0, tries = 0; i < 7 && tries < 40; tries++) {
        const sx = rng.range(-0.5, 0.5) * (c.w - 3);
        const sz = rng.range(-0.5, 0.5) * (c.d - 3);
        if (spots.some(([x, z]) => Math.hypot(x - sx, z - sz) < 1.9)) continue;
        spots.push([sx, sz]);
        const kind = kit[Math.floor(rng.next() * kit.length)];
        const f = FURNITURE[kind];
        things.push({ kind: 'furniture', w: f.w, h: f.h, d: f.d, x: sx, y: bottom + tf + gap + f.h / 2, z: sz, yaw: rng.range(0, Math.PI), facade: '', color: f.colors[Math.floor(rng.next() * f.colors.length)], offset: 0, variant: kind });
        i++;
      }
    }
    const order = [...plates.slice(0, 2), ...panels, ...plates.slice(2), ...extra].slice(0, room);
    // (columns and furniture are cheap, small and collide with nothing but the buildings: they have an allowance of their own, while the world has room)
    const spare = Math.max(0, Math.min(7, MAX_ACTIVE + 6 - this.debris.active, MAX_CHUNKS - this.debris.chunks.length - 8));
    return order.concat([...columns.slice(0, 2), ...things, ...columns.slice(2)].slice(0, spare));
  }

  /** A piece that cannot be broken into pieces of physics goes anyway: dust, glass and a puff of bits. */
  private remove(c: Chunk, hard: number, reach: number): void {
    const p = c.body.position;
    this.debris.remove(c);
    if (c.facade) this.glass(p.x, p.y, p.z, Math.min(18, 3 + Math.sqrt(c.w * c.d) * 0.3), hard);
    this.dust(p.x, p.y, p.z, Math.min(18, 3 + Math.sqrt(c.w * c.d) * 0.35), hard);
    this.burst(p.x, p.y, p.z, reach, hard, c.color);
  }

  // ------------------------------------------------------------ people and cars

  /** People in the open near a fall are frightened: they run away from it until it is over. */
  private scare(x: number, z: number, radius: number, from: { x: number; z: number }): void {
    if (this.alarmHook) {
      this.alarmHook({ kind: 'collapse', x, y: this.debris.ground(x, z), z, radius, power: 1 });
      return;
    }
    const list = this.npcs
      .outdoorsNear(x, z, radius)
      .filter((v) => !v.npc.controlled && !v.npc.drive && !this.fleeing.has(v.npc.id))
      .sort((p, q) => Math.hypot(p.x - x, p.z - z) - Math.hypot(q.x - x, q.z - z));
    for (const v of list) {
      if (this.fleeing.size >= MAX_PANIC) break;
      const n = v.npc;
      if (!this.npcs.possess(n.id)) continue;
      n.x = v.x;
      n.z = v.z;
      n.heading = v.heading;
      const kid = ageOf(n, this.npcs.time) < 13;
      this.fleeing.set(n.id, { fx: from.x, fz: from.z, safe: radius + 12, started: this.clock, until: this.clock + 22, speed: (kid ? 3.4 : 4.3) + this.rng.range(0, 1.2) });
    }
  }

  /**
   * The police wave people back from a danger zone: those on foot inside the circle are turned round and walked out of it calmly (not the
   * sprint of a fright), then let go. Call it again now and then, since people keep coming. Returns how many were turned.
   */
  keepBack(x: number, z: number, radius: number): number {
    let turned = 0;
    for (const v of this.npcs.outdoorsNear(x, z, radius)) {
      const n = v.npc;
      if (n.controlled || n.drive || this.fleeing.has(n.id)) continue;
      if (this.fleeing.size >= MAX_PANIC) break;
      if (!this.npcs.possess(n.id)) continue;
      n.x = v.x;
      n.z = v.z;
      n.heading = v.heading;
      this.fleeing.set(n.id, { fx: x, fz: z, safe: radius + 4, started: this.clock, until: this.clock + 20, speed: 1.5 + 0.4 * ((n.id * 0.6180339887) % 1) });
      turned++;
    }
    return turned;
  }

  /** Runs the frightened people: away from the danger at a sprint, round whatever is in the way, until clear of it. */
  private run(): void {
    if (this.fleeing.size === 0) return;
    const dt = 1 / 30;
    for (const [id, f] of [...this.fleeing]) {
      const n = this.npcs.npc(id);
      if (!n || !n.controlled) {
        this.fleeing.delete(id);
        this.npcs.stance.delete(id);
        continue;
      }
      const away = Math.atan2(n.z - f.fz, n.x - f.fx);
      const dist = Math.hypot(n.x - f.fx, n.z - f.fz);
      const mode = f.mode ?? 'panic';
      const over = this.clock >= f.until || (mode === 'panic' && this.clock - f.started > 5 && dist > f.safe && this.active.length === 0);
      if (over) {
        this.fleeing.delete(id);
        this.npcs.stance.delete(id);
        this.npcs.release(id);
        continue;
      }
      // (someone ducking stays where they are, with their arms over their head)
      if (mode === 'cover') {
        this.npcs.steer(id, n.x, n.z, n.heading, false);
        continue;
      }
      // a stagger lurches this way and that, a crawl drags itself slowly away
      const speed = mode === 'stagger' ? 1.05 : mode === 'crawl' ? 0.5 : f.speed;
      const wobble = mode === 'stagger' ? 0.8 * Math.sin(this.clock * 3.3 + id) : 0;
      for (const turn of [0, 0.5, -0.5, 1, -1, 1.6, -1.6, 2.3]) {
        const a = away + wobble + turn;
        const nx = n.x + Math.cos(a) * speed * dt;
        const nz = n.z + Math.sin(a) * speed * dt;
        if (!this.walkable(nx, nz)) continue;
        this.npcs.steer(id, nx, nz, a, true);
        break;
      }
    }
  }

  /** Falling debris knocks people down (or crushes them) and is passed to the fleet, which dents and shoves cars. */
  private hurt(dt: number): void {
    this.hurtIn -= dt;
    if (this.hurtIn > 0) return;
    this.hurtIn = 0.12;
    const live = this.debris.chunks.filter((c) => c.state === 'live' && c.body.velocity.length() > 2.8);
    if (live.length === 0) return;
    if (this.clock - this.nearAt > 0.4) {
      this.nearAt = this.clock;
      const seen = new Set<number>();
      this.near = [];
      for (const col of this.active)
        for (const v of this.npcs.outdoorsNear(col.x, col.z, col.reach + Math.min(col.height, 120) + 25))
          if (!seen.has(v.npc.id)) {
            seen.add(v.npc.id);
            this.near.push({ id: v.npc.id, x: v.x, z: v.z });
          }
    }
    for (const c of live) {
      c.body.updateAABB();
      const { lowerBound: lo, upperBound: up } = c.body.aabb;
      const vel = c.body.velocity;
      const speed = vel.length();
      const energy = 0.5 * c.mass * speed * speed;
      this.carHook?.({ x0: lo.x, x1: up.x, z0: lo.z, z1: up.z, y0: lo.y, y1: up.y, vx: vel.x, vz: vel.z, energy });
      for (const p of this.near) {
        if (p.x < lo.x - 0.4 || p.x > up.x + 0.4 || p.z < lo.z - 0.4 || p.z > up.z + 0.4) continue;
        const gy = this.debris.ground(p.x, p.z);
        if (lo.y > gy + 1.8 || up.y < gy) continue;
        if (this.clock - (this.knocked.get(p.id) ?? -9) < 3) continue;
        const n = this.npcs.npc(p.id);
        if (!n) continue;
        this.knocked.set(p.id, this.clock);
        const push = { x: (vel.x / speed) * Math.min(8, speed * 0.5), y: 2 + speed * 0.1, z: (vel.z / speed) * Math.min(8, speed * 0.5) };
        if (energy >= CRUSH) this.npcs.eliminate([p.id], 'crushed by falling debris', () => push);
        else if (n.controlled && !this.fleeing.has(p.id) && !this.panic?.has(p.id)) {
          // someone in hand: a clearance worker is let go and falls; the player's citizen is knocked out of the player's hands
          if (n.labour) {
            n.labour = false;
            this.npcs.release(p.id);
            this.npcs.knockDown(p.id, push);
          } else this.knockHook?.(p.id, push);
        } else {
          if (this.fleeing.delete(p.id)) this.npcs.release(p.id);
          this.panic?.drop(p.id);
          this.npcs.knockDown(p.id, push);
        }
      }
    }
  }

  // ------------------------------------------------------------ clearing up

  /** New buildings rise on cleared lots: any debris inside their footprint is carted away. */
  private clearSites(): void {
    const fresh = this.growth.buildings.filter((b) => !this.seen.has(b.id));
    this.seen = new Set(this.growth.buildings.map((b) => b.id));
    if (fresh.length === 0 || (this.debris.chunks.length === 0 && this.rubble.length === 0)) return;
    const inside = (x: number, z: number) =>
      fresh.some((b) => {
        const dx = x - b.x;
        const dz = z - b.z;
        const c = Math.cos(b.angle);
        const s = Math.sin(b.angle);
        return Math.abs(dx * c + dz * s) < b.w / 2 + 1.5 && Math.abs(-dx * s + dz * c) < b.d / 2 + 1.5;
      });
    let changed = false;
    for (const c of [...this.debris.chunks])
      if (c.state === 'resting' && inside(c.body.position.x, c.body.position.z)) {
        this.debris.remove(c);
        changed = true;
      }
    for (let i = this.rubble.length - 1; i >= 0; i--)
      if (inside(this.rubble[i].x, this.rubble[i].z)) {
        this.rubble.splice(i, 1);
        changed = true;
      }
    if (changed) this.version++;
  }

  /** Every half second: pieces that have lain long enough are swept into heaps, tiny ones away, and all of it in the end. */
  private tidy(dt: number): void {
    const list = this.debris.chunks;
    let changed = false;
    // small pieces lying close together are swept into a heap
    const small = list.filter((c) => !c.ttl && c.state === 'resting' && c.fade === 1 && ((c.rested > MERGE_AFTER && volOf(c) < 6) || (c.rested > 45 && c.kind !== 'section' && volOf(c) < 40)));
    const used = new Set<Chunk>();
    let heaps = 0;
    for (const a of small) {
      if (used.has(a) || heaps >= 4) continue;
      const group = small.filter((b) => !used.has(b) && Math.hypot(b.body.position.x - a.body.position.x, b.body.position.z - a.body.position.z) < MERGE_REACH);
      if (group.length < 3) continue;
      let cx = 0;
      let cz = 0;
      let vol = 0;
      for (const g of group) {
        used.add(g);
        cx += g.body.position.x;
        cz += g.body.position.z;
        vol += volOf(g);
      }
      cx /= group.length;
      cz /= group.length;
      const r = Math.min(6, Math.max(1.2, 0.9 * Math.cbrt(vol) + 0.6));
      this.heap(cx, cz, r, Math.min(2.4, Math.max(0.4, vol / (Math.PI * r * r * 0.45))), group[0].color);
      for (const g of group) this.debris.remove(g);
      heaps++;
      changed = true;
    }
    // what has lain long enough is cleared away: the tiniest first
    for (const c of [...list]) {
      if (c.state !== 'resting') continue;
      if (c.rested > CLEAR_AFTER || (volOf(c) < 1.2 && c.rested > TINY_AFTER)) {
        c.fade -= dt / 6;
        if (c.fade <= 0) {
          this.debris.remove(c);
          changed = true;
        }
      }
    }
    for (let i = this.rubble.length - 1; i >= 0; i--) {
      const r = this.rubble[i];
      r.age += dt;
      if (r.age > CLEAR_AFTER) r.fade -= dt / 6;
      if (r.fade <= 0) {
        this.rubble.splice(i, 1);
        changed = true;
      }
    }
    // over the cap: the oldest small pieces go first
    if (list.length > MAX_CHUNKS) {
      const old = list.filter((c) => c.state === 'resting').sort((p, q) => volOf(p) - volOf(q) || q.rested - p.rested);
      for (const c of old.slice(0, list.length - MAX_CHUNKS + 10)) this.debris.remove(c);
      changed = true;
    }
    for (const l of [...this.cleared.keys()]) if (!this.litterLeft(l)) this.cleared.delete(l); // (cleared away some other way)
    const resting = list.reduce((n, c) => n + (c.state === 'resting' ? 1 : 0), 0);
    if (resting !== this.resting) {
      this.resting = resting;
      changed = true;
    }
    if (changed) this.version++;
  }

  /** Adds a heap of rubble (joining one already close by: rubble piles up rather than lying in a hundred little mounds). */
  private heap(x: number, z: number, r: number, h: number, color: number): void {
    this.version++;
    const near = this.rubble.find((k) => k.fade >= 1 && Math.hypot(k.x - x, k.z - z) < k.r + r * 0.6);
    if (near) {
      const a = near.r * near.r * near.h;
      const b = r * r * h;
      near.x = (near.x * a + x * b) / (a + b);
      near.z = (near.z * a + z * b) / (a + b);
      near.r = Math.min(9, Math.sqrt(near.r * near.r + 0.5 * r * r));
      near.h = Math.min(6, Math.max(near.h, h) + 0.25 * Math.min(near.h, h));
      near.age = Math.min(near.age, CLEAR_AFTER * 0.5);
      return;
    }
    if (this.rubble.length >= MAX_HEAPS) this.rubble.shift();
    this.rubble.push({ id: this.nextId++, x, z, r, h, color, age: 0, fade: 1 });
  }

  /** Everything that blocks the way on the ground: fallen pieces and heaps of rubble. */
  get blockers(): Blocker[] {
    if (this.blockerVersion === this.version) return this.blockerCache;
    this.blockerVersion = this.version;
    const out: Blocker[] = [];
    const up = new CANNON.Vec3();
    const ax = new CANNON.Vec3();
    for (const c of this.debris.chunks) {
      if (c.state !== 'resting' || c.fade < 0.5) continue;
      const p = c.body.position;
      c.body.updateAABB();
      const { lowerBound: lo, upperBound: hi } = c.body.aabb;
      if (hi.y - this.debris.ground(p.x, p.z) < 0.45) continue;
      const big = Math.max(hi.x - lo.x, hi.z - lo.z);
      const small = Math.min(hi.x - lo.x, hi.z - lo.z);
      if (big < 1 || small < 0.7) continue;
      // a piece lying upright is a box turned about Y; one on its side is taken as its bounding box
      c.body.quaternion.vmult(up.set(0, 1, 0), up);
      c.body.quaternion.vmult(ax.set(1, 0, 0), ax);
      if (up.y > 0.94) {
        const yaw = Math.atan2(ax.z, ax.x);
        out.push({ x: p.x, z: p.z, hx: c.w / 2, hz: c.d / 2, c: Math.cos(yaw), s: Math.sin(yaw) });
      } else out.push({ x: (lo.x + hi.x) / 2, z: (lo.z + hi.z) / 2, hx: (hi.x - lo.x) / 2, hz: (hi.z - lo.z) / 2, c: 1, s: 0 });
    }
    for (const r of this.rubble) if (r.h >= 0.5 && r.fade >= 0.5) out.push({ x: r.x, z: r.z, hx: r.r * 0.85, hz: r.r * 0.85, c: 1, s: 0 });
    this.blockerCache = out;
    return out;
  }

  // ------------------------------------------------------------ clearing by hand

  /** Wreckage that people can clear: a piece lying still (the tiniest are left to be swept up) or a heap of rubble. */
  private clearable(l: Litter): boolean {
    if (isHeap(l)) return l.fade >= 0.3 && l.h >= 0.4;
    return l.state === 'resting' && l.rested > 3 && l.fade >= 0.3 && volOf(l) >= 1.2;
  }

  /** The wreckage lying within `reach` of a point, nearest first; `skip` leaves out what somebody is already clearing. */
  litterNear(x: number, z: number, reach: number, skip?: (l: Litter) => boolean): Litter[] {
    const out: { l: Litter; d: number }[] = [];
    for (const c of this.debris.chunks) {
      if (!this.clearable(c) || skip?.(c)) continue;
      const d = Math.hypot(c.body.position.x - x, c.body.position.z - z);
      if (d <= reach) out.push({ l: c, d });
    }
    for (const r of this.rubble) {
      if (!this.clearable(r) || skip?.(r)) continue;
      const d = Math.hypot(r.x - x, r.z - z);
      if (d <= reach) out.push({ l: r, d });
    }
    return out.sort((a, b) => a.d - b.d).map((o) => o.l);
  }

  /** Where a piece of wreckage lies, and how far from its middle someone must stand to work on it. */
  litterSpot(l: Litter): { x: number; z: number; reach: number } {
    return isHeap(l) ? { x: l.x, z: l.z, reach: l.r * 0.8 + 0.8 } : { x: l.body.position.x, z: l.body.position.z, reach: Math.max(l.w, l.d) * 0.5 + 0.8 };
  }

  /** Whether a piece is still there (it may have been cleared, merged into a heap or swept up). */
  litterLeft(l: Litter): boolean {
    return isHeap(l) ? this.rubble.includes(l) : this.debris.chunks.includes(l);
  }

  /**
   * People at work on a piece of wreckage: `work` worker-seconds towards clearing it (a big piece takes longer, a heap of rubble a
   * little less). It shrinks as it is cut up and carted off, and stops blocking the way once it is half gone. True once it is gone.
   */
  clearing(l: Litter, work: number): boolean {
    const size = isHeap(l) ? 2 * l.r * l.r * l.h : volOf(l);
    const done = Math.min(1, (this.cleared.get(l) ?? 0) + work / (2 + 1.2 * Math.cbrt(size)));
    this.cleared.set(l, done);
    const before = l.fade;
    l.fade = Math.min(l.fade, 1 - done);
    if (l.fade <= 0.001) {
      if (isHeap(l)) this.rubble.splice(this.rubble.indexOf(l), 1);
      else this.debris.remove(l);
      this.cleared.delete(l);
      this.version++;
      return true;
    }
    if (before >= 0.5 && l.fade < 0.5) this.version++; // (it no longer blocks the road)
    return false;
  }

  /** The bits a broken street object or tree leaves: `count` pieces of `piece`, thrown a little way with the push of the blast `v` (glass is shards). */
  litter(piece: PieceKind, x: number, y: number, z: number, count: number, v: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 }): void {
    if (piece === 'glass') this.glass(x, y + 1, z, 0.8 + 0.2 * count, 0.4);
    else this.emit({ kind: 'litter', piece, x, y, z, size: 0.8, power: 0.4, count, vx: v.x, vy: v.y, vz: v.z });
  }

  /** A puff of the water a broken hydrant throws up (call a few times a second while it sprays). */
  jet(x: number, y: number, z: number): void {
    this.emit({ kind: 'jet', x, y, z, size: 1, power: 0.5 });
  }

  /** A puff of dust off a pile that people are working on (small: the renderer draws it where it is). */
  dustAt(x: number, z: number, size: number): void {
    this.emit({ kind: 'dust', x, y: this.debris.ground(x, z) + 0.5, z, size, power: 0.2 });
  }

  // ------------------------------------------------------------ effects for the renderer

  private emit(e: Effect): void {
    if (this.effects.length >= 600) this.effects.shift();
    this.effects.push(e);
  }

  private dust(x: number, y: number, z: number, size: number, power: number, surfaces?: Surface[]): void {
    if (this.dustLeft-- <= 0) return;
    this.emit({ kind: 'dust', x, y, z, size, power, ...(surfaces ? { surfaces } : {}) });
  }

  private smoke(x: number, y: number, z: number, size: number, power: number): void {
    this.emit({ kind: 'smoke', x, y, z, size, power });
  }

  /** A burst of flying debris: size is the radius it comes from, power 0..1 how hard it is flung. */
  private burst(x: number, y: number, z: number, size: number, power: number, color: number, surfaces?: Surface[]): void {
    if (this.burstLeft-- <= 0) return;
    this.emit({ kind: 'debris', x, y, z, size, power, color, ...(surfaces ? { surfaces } : {}) });
  }

  /** The small fragments of a piece that broke: `count` bits, thrown from a radius `size`, carrying on with the piece's velocity. */
  private frags(x: number, y: number, z: number, size: number, power: number, color: number, count: number, v: { x: number; y: number; z: number }, surfaces?: Surface[]): void {
    if (this.fragLeft-- <= 0 || count < 1) return;
    this.emit({ kind: 'frags', x, y, z, size, power: Math.min(1, power), color, count, vx: v.x, vy: v.y, vz: v.z, ...(surfaces ? { surfaces } : {}) });
  }

  /** The wave of dust that rolls out along the ground from the foot of something big coming down. */
  private cloud(x: number, y: number, z: number, size: number, power: number): void {
    if (this.cloudLeft-- <= 0) return;
    this.emit({ kind: 'cloud', x, y, z, size, power });
  }

  /** A heavy piece landing, or a building going: for the sound (one at a time, a moment apart). `power` 0..1 is how heavy. */
  private crash(x: number, y: number, z: number, power: number): void {
    if (this.clock - this.crashAt < 0.1) return;
    this.crashAt = this.clock;
    this.emit({ kind: 'crash', x, y, z, size: 1, power: Math.min(1, power) });
  }

  private glass(x: number, y: number, z: number, size: number, power: number): void {
    this.emit({ kind: 'glass', x, y, z, size, power });
  }

  private shake(x: number, y: number, z: number, power: number): void {
    if (this.shakes.length >= 12) this.shakes.shift();
    this.shakes.push({ x, y, z, power, age: 0 });
  }

  /** How hard the camera at (x, y, z) is being shaken right now, 0..1: each knock fades over two seconds and with distance. */
  shakeAt(x: number, y: number, z: number): number {
    let s = 0;
    for (const k of this.shakes) {
      const reach = 140 + 300 * k.power;
      const d = Math.hypot(x - k.x, y - k.y, z - k.z);
      if (d < reach) s += k.power * (1 - d / reach) ** 1.5 * Math.max(0, 1 - k.age / 2.2);
    }
    return Math.min(1, s);
  }
}
