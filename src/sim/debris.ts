import * as CANNON from 'cannon-es';
import type { Solid } from './physics';

/** What a piece of a fallen building is. */
export type ChunkKind = 'section' | 'wall' | 'slab' | 'lump' | 'beam' | 'block' | 'furniture';

/**
 * A piece of a building: a run of floors (a section), a panel of outside wall, a floor slab, a big jagged lump of concrete, a steel
 * beam, or a smaller block of rubble.
 * `held` pieces are still part of the standing structure (they do not move until released, or are driven by a script, as in a
 * toppling tower); `live` pieces are falling, tumbling and sliding; `resting` pieces have come to rest and are frozen in place.
 */
export interface Chunk {
  id: number;
  kind: ChunkKind;
  body: CANNON.Body;
  /** Full size (width along the building's x, height, depth along its z), metres. */
  w: number;
  h: number;
  d: number;
  mass: number;
  /** The collapse this piece belongs to. */
  owner: number;
  state: 'held' | 'live' | 'resting';
  /** Its upward speed at the end of the last frame (to see how much a contact added). */
  vy?: number;
  /** Seconds it has been nearly still (it freezes after a while), seconds since it was made, and since it came to rest. */
  calm: number;
  age: number;
  rested: number;
  /** Colour (0xRRGGBB), and (for walls and sections) the facade it carries ('' for none), window bay, seed and floor-line offset. */
  color: number;
  facade: string;
  bay: number;
  seed: number;
  offset: number;
  /** How many times it has been broken up (0 = a whole section). */
  gen: number;
  /** The heaviest knock it has taken (m/s). */
  hardest: number;
  /** 1 while whole; below 1 it is shrinking away (being cleared). */
  fade: number;
  /** For furniture, which kind (a bed, a desk...); '' for everything else. */
  variant: string;
  /** Seconds this piece lasts before it shrinks away (a chip knocked off a building by a rocket); 0 = it stays until it is cleared. */
  ttl: number;
}

/** A hard knock: a piece hitting the ground, a building or another piece. */
export interface DebrisHit {
  x: number;
  y: number;
  z: number;
  /** Kinetic energy lost in the knock (mass * speed^2 / 2, joules). */
  energy: number;
  speed: number;
  chunk: Chunk;
  /** The building hit, or -1. */
  solid: number;
  /** The other piece hit, or null. */
  other: Chunk | null;
}

const GRAVITY = -17;
/** The fastest a small piece is thrown by a heavy knock (m/s). */
const JOLT_MAX = 11;
/** Pieces never fall faster than this (m/s): a stand-in for air drag, and it keeps the solver honest. */
const TERMINAL = 42;
/** The most upward speed (m/s) a piece may gain in one frame from touching other pieces: stacked boxes that overlap are pushed apart by the solver, and a floor slab kicked up at 15 m/s is not something falling rubble does. */
const MAX_LIFT = 2.5;
/** A building is mostly air: kg per cubic metre of its envelope. */
export const DENSITY = 55;

/**
 * Big pieces (sections, wall panels, slabs, lumps) collide with each other and with buildings; small ones (beams, rubble) only with
 * buildings, which keeps piles from jittering and the solver cheap (a 500-tonne slab and a 100 kg beam in one contact make the solver
 * throw the beam across the map). A heavy knock instead jolts the small pieces round it loose by hand: see `jolt`.
 */
export const isBig = (kind: ChunkKind): boolean => kind === 'section' || kind === 'wall' || kind === 'slab' || kind === 'lump';
const GROUP_BIG = 4;
const GROUP_SMALL = 8;
const GROUP_SOLID = 1;

let nextChunk = 0;

/**
 * The physics of falling buildings (cannon-es): boxes that fall, strike each other and the neighbouring buildings (which are
 * solid boxes), tumble and slide. The terrain is a function, not a shape: after each step the corners of every falling piece
 * that have gone below the ground are pushed up and given a bounce and friction, so pieces land, roll and settle on any hill.
 * Pieces that have been still for a while are frozen (made static), which keeps many of them cheap.
 */
export class DebrisWorld {
  readonly chunks: Chunk[] = [];
  ground: (x: number, z: number) => number;
  private readonly world = new CANNON.World({ gravity: new CANNON.Vec3(0, GRAVITY, 0) });
  private readonly solidOf = new Map<number, number>(); // body id -> building id
  private readonly chunkOf = new Map<number, Chunk>(); // body id -> piece
  private readonly solids = new Map<number, { key: string; body: CANNON.Body }>();
  private readonly cs = Array.from({ length: 8 }, () => new CANNON.Vec3());
  private readonly vel = new CANNON.Vec3();
  private readonly tmp = new CANNON.Vec3();
  private readonly imp = new CANNON.Vec3();
  private readonly rxn = new CANNON.Vec3();
  private readonly up = new CANNON.Vec3(0, 1, 0);
  private hitsNow: DebrisHit[] = [];

  /** `ground(x, z)` is the height of the surface a piece lands on there. */
  constructor(ground: (x: number, z: number) => number) {
    this.ground = ground;
    this.world.allowSleep = false;
    (this.world.solver as CANNON.GSSolver).iterations = 6;
    // heavy rubble does not bounce: a hard landing thuds and stays, and pieces grip each other and the ground so a pile stays put
    this.world.defaultContactMaterial.friction = 0.75;
    this.world.defaultContactMaterial.restitution = 0.02;
    // (and a little soft, so that two pieces that do touch are eased apart, not thrown apart)
    this.world.defaultContactMaterial.contactEquationStiffness = 4e6;
    this.world.defaultContactMaterial.contactEquationRelaxation = 4;
  }

  /** Makes the world's buildings solid (call when buildings change). */
  setSolids(solids: readonly Solid[]): void {
    const seen = new Set<number>();
    for (const s of solids) {
      const uid = s.id * 4096 + (s.part ?? 0);
      seen.add(uid);
      const key = `${s.x}|${s.z}|${s.w}|${s.d}|${s.y0}|${s.y1}|${s.angle}`;
      const cur = this.solids.get(uid);
      if (cur?.key === key) continue;
      if (cur) {
        this.world.removeBody(cur.body);
        this.solidOf.delete(cur.body.id);
      }
      const h = Math.max(0.5, s.y1 - s.y0);
      const body = new CANNON.Body({ mass: 0, collisionFilterGroup: GROUP_SOLID, collisionFilterMask: GROUP_BIG | GROUP_SMALL });
      body.addShape(new CANNON.Box(new CANNON.Vec3(s.w / 2, h / 2, s.d / 2)));
      body.position.set(s.x, s.y0 + h / 2, s.z);
      body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), -s.angle);
      this.world.addBody(body);
      this.solids.set(uid, { key, body });
      this.solidOf.set(body.id, s.id);
    }
    for (const [id, cur] of this.solids)
      if (!seen.has(id)) {
        this.world.removeBody(cur.body);
        this.solidOf.delete(cur.body.id);
        this.solids.delete(id);
      }
  }

  /**
   * Adds a piece centred at `at` with orientation `quat` (so its width runs along the building's x), a given size, and either held
   * in place or live with a velocity.
   */
  add(
    kind: ChunkKind,
    owner: number,
    size: { w: number; h: number; d: number },
    at: { x: number; y: number; z: number },
    quat: { x: number; y: number; z: number; w: number },
    opts: { color: number; facade?: string; bay?: number; seed?: number; offset?: number; gen?: number; age?: number; held?: boolean; velocity?: { x: number; y: number; z: number }; spin?: { x: number; y: number; z: number }; density?: number; variant?: string; ttl?: number },
  ): Chunk {
    const mass = Math.max(20, size.w * size.h * size.d * (opts.density ?? DENSITY));
    const big = isBig(kind);
    const body = new CANNON.Body({ mass, collisionFilterGroup: big ? GROUP_BIG : GROUP_SMALL, collisionFilterMask: big ? GROUP_BIG | GROUP_SOLID : GROUP_SOLID, linearDamping: 0.05, angularDamping: 0.3 });
    body.addShape(new CANNON.Box(new CANNON.Vec3(size.w / 2, size.h / 2, size.d / 2)));
    body.position.set(at.x, at.y, at.z);
    body.quaternion.set(quat.x, quat.y, quat.z, quat.w);
    const c: Chunk = {
      id: nextChunk++, kind, body, w: size.w, h: size.h, d: size.d, mass, owner, state: opts.held ? 'held' : 'live', calm: 0, age: opts.age ?? 0, rested: 0,
      color: opts.color, facade: opts.facade ?? '', bay: opts.bay ?? 3, seed: opts.seed ?? 0, offset: opts.offset ?? 0, gen: opts.gen ?? 0, hardest: 0, fade: 1, variant: opts.variant ?? '', ttl: opts.ttl ?? 0,
    };
    if (opts.held) {
      body.type = CANNON.Body.KINEMATIC;
      body.mass = 0;
      body.updateMassProperties();
    }
    if (opts.velocity) body.velocity.set(opts.velocity.x, opts.velocity.y, opts.velocity.z);
    c.vy = opts.velocity?.y ?? 0;
    if (opts.spin) body.angularVelocity.set(opts.spin.x, opts.spin.y, opts.spin.z);
    body.addEventListener('collide', (e: { body: CANNON.Body; contact: CANNON.ContactEquation }) => {
      const speed = Math.abs(e.contact.getImpactVelocityAlongNormal());
      if (speed > c.hardest) c.hardest = speed;
      if (speed < 2.5 || c.state !== 'live') return;
      const other = this.chunkOf.get(e.body.id) ?? null;
      const solid = this.solidOf.get(e.body.id) ?? -1;
      this.hitsNow.push({ x: body.position.x, y: body.position.y, z: body.position.z, energy: 0.5 * Math.min(mass, other?.mass ?? mass) * speed * speed, speed, chunk: c, solid, other });
    });
    this.world.addBody(body);
    this.chunkOf.set(body.id, c);
    this.chunks.push(c);
    return c;
  }

  /** A held piece lets go and falls. */
  release(c: Chunk, v?: { x: number; y: number; z: number }, spin?: { x: number; y: number; z: number }): void {
    if (c.state !== 'held') return;
    c.body.type = CANNON.Body.DYNAMIC;
    c.body.mass = c.mass;
    c.body.updateMassProperties();
    c.body.wakeUp();
    c.state = 'live';
    c.body.velocity.set(v?.x ?? 0, v?.y ?? 0, v?.z ?? 0);
    c.vy = v?.y ?? 0;
    c.body.angularVelocity.set(spin?.x ?? 0, spin?.y ?? 0, spin?.z ?? 0);
  }

  remove(c: Chunk): void {
    const i = this.chunks.indexOf(c);
    if (i < 0) return;
    this.world.removeBody(c.body);
    this.chunkOf.delete(c.body.id);
    this.chunks.splice(i, 1);
  }

  /** Freezes a piece where it lies (static: it still blocks things that fall on it). */
  freeze(c: Chunk): void {
    c.body.velocity.set(0, 0, 0);
    c.body.angularVelocity.set(0, 0, 0);
    c.body.type = CANNON.Body.STATIC;
    c.body.mass = 0;
    c.body.updateMassProperties();
    c.state = 'resting';
    c.rested = 0;
  }

  /**
   * A heavy knock at a point: the small pieces round it (rubble and beams, lying or falling) are jolted loose and thrown aside, the
   * nearer the harder (`speed` m/s at the middle, never more), with a hop and a tumble; a piece lying still is woken to settle again a
   * moment later. The big pieces stay where they are. At most `most` pieces are moved. Returns how many.
   */
  jolt(x: number, y: number, z: number, radius: number, speed: number, except: Chunk, most = 12): number {
    let n = 0;
    for (const c of this.chunks) {
      if (n >= most) break;
      if (c === except || c.state === 'held' || isBig(c.kind)) continue;
      const p = c.body.position;
      const dx = p.x - x;
      const dz = p.z - z;
      const d = Math.hypot(dx, dz);
      if (d > radius || Math.abs(p.y - y) > radius) continue;
      const k = 1 - d / radius;
      const away = d > 0.05 ? { x: dx / d, z: dz / d } : { x: Math.cos(c.id), z: Math.sin(c.id) };
      if (c.state === 'resting') {
        c.body.type = CANNON.Body.DYNAMIC;
        c.body.mass = c.mass;
        c.body.updateMassProperties();
        c.body.wakeUp();
        c.state = 'live';
        c.calm = 0;
        c.age = Math.max(c.age, 14); // (it settles again within about ten seconds: a piece is frozen at 24)
      }
      const v = Math.min(speed, JOLT_MAX) * k;
      c.body.velocity.set(c.body.velocity.x + away.x * v, Math.max(c.body.velocity.y, 2 + 0.5 * v), c.body.velocity.z + away.z * v);
      c.vy = c.body.velocity.y; // (a jolt is meant to throw it)
      c.body.angularVelocity.set(-away.z * v * 0.5, 0.3 * v * Math.sin(c.id), away.x * v * 0.5);
      n++;
    }
    return n;
  }

  /** How many pieces are falling or still held up (the ones that cost physics time). */
  get active(): number {
    let n = 0;
    for (const c of this.chunks) if (c.state !== 'resting') n++;
    return n;
  }

  clear(): void {
    for (const c of [...this.chunks]) this.remove(c);
    for (const s of this.solids.values()) this.world.removeBody(s.body);
    this.solids.clear();
    this.solidOf.clear();
  }

  /** Advances `dt` seconds; returns the hard knocks that happened (on the ground, on buildings and between pieces). */
  step(dt: number): DebrisHit[] {
    if (dt <= 0) return [];
    this.hitsNow = [];
    // (nothing is falling: nothing can move or touch, so the physics is not run at all)
    let slices = 1;
    let live = false;
    for (const c of this.chunks) {
      if (c.state !== 'live') continue;
      live = true;
      // a piece that would travel more than most of its own thickness in one slice of time could pass through a thin thing between two
      // slices: such pieces are stepped in finer slices (up to four times as fine), so every contact is seen
      const v = c.body.velocity;
      const per = Math.hypot(v.x, v.y, v.z) / 60;
      const thick = 0.5 * Math.min(c.w, c.h, c.d);
      if (per > thick * 0.8) slices = Math.max(slices, Math.min(4, Math.ceil(per / (thick * 0.8))));
    }
    if (live && slices === 1) this.world.step(1 / 60, dt, 6);
    else if (live) {
      // (stepped by hand: the world's own catch-up loop gives up when a step takes longer than the step it is making up, which fine slices always do)
      const fixed = 1 / (60 * slices);
      for (let i = Math.min(6 * slices, Math.max(1, Math.round(dt / fixed))); i > 0; i--) this.world.step(fixed);
    }
    const out = this.hitsNow;
    for (const c of this.chunks) {
      c.age += dt;
      if (c.state === 'resting') {
        c.rested += dt;
        continue;
      }
      if (c.state === 'held') continue;
      const hit = this.landOnGround(c);
      if (hit && hit.speed > 2.5) out.push(hit);
      const v = c.body.velocity;
      // (what a piece is thrown with at the start, or jolted with, is its own business; what touching others adds in a frame is limited)
      if (c.vy !== undefined && v.y > Math.max(c.vy, 0) + MAX_LIFT) v.y = Math.max(c.vy, 0) + MAX_LIFT;
      c.vy = v.y;
      const speed = v.length();
      if (speed > TERMINAL) v.scale(TERMINAL / speed, v);
      // a piece that has slowed right down (on the ground, or on other pieces) settles and freezes; none goes on for ever
      // (it goes to sleep: frozen where it lies, no more physics. Quickly once it is still, and at the latest after 24 seconds, whatever it is doing)
      const still = speed < 0.9 && c.body.angularVelocity.length() < 1.2;
      if (still || (c.age > 10 && speed < 2.5)) {
        c.calm += dt;
        if (c.calm > 0.5 || c.age > 24) this.freeze(c);
      } else if (c.age > 24) this.freeze(c);
      else c.calm = 0;
    }
    return out;
  }

  /** Fills `this.cs` with the piece's eight corners in the world. */
  private corners(c: Chunk): CANNON.Vec3[] {
    const hx = c.w / 2;
    const hy = c.h / 2;
    const hz = c.d / 2;
    let i = 0;
    for (const sx of [-1, 1])
      for (const sy of [-1, 1])
        for (const sz of [-1, 1]) c.body.pointToWorldFrame(this.tmp.set(sx * hx, sy * hy, sz * hz), this.cs[i++]);
    return this.cs;
  }

  /** The velocity of the point `r` from the piece's centre, into `this.vel`. */
  private contactVelocity(b: CANNON.Body, r: CANNON.Vec3): CANNON.Vec3 {
    b.angularVelocity.cross(r, this.tmp);
    b.velocity.vadd(this.tmp, this.vel);
    return this.vel;
  }

  /**
   * Lifts the piece out of the ground where its corners have gone below it, and acts on each such corner as the ground would: a
   * bounce for a hard landing, then a push along the ground against the corner's slide (friction), so a tilted block tips, rolls
   * and settles flat. The impulses are applied one corner at a time, a few rounds over, so a piece lying flat loses all its
   * downward speed. Returns the hardest landing if there was one.
   */
  private landOnGround(c: Chunk): DebrisHit | null {
    const b = c.body;
    const cs = this.corners(c);
    const low: { i: number; r: CANNON.Vec3 }[] = [];
    let maxPen = 0;
    for (let i = 0; i < 8; i++) {
      const pen = this.ground(cs[i].x, cs[i].z) - cs[i].y;
      if (pen <= 0) continue;
      maxPen = Math.max(maxPen, pen);
      low.push({ i, r: new CANNON.Vec3(cs[i].x - b.position.x, cs[i].y - b.position.y, cs[i].z - b.position.z) });
    }
    if (low.length === 0) return null;
    // how hard it lands is how fast it was coming down when it arrived: read before the first impulse (the impulses are given one corner
    // at a time, and each spins a big flat piece up so the corner opposite dives faster: read afterwards, a gentle landing looks like a crash)
    let hardest = 0;
    let at = -1;
    for (const { i, r } of low) {
      const vn = -this.contactVelocity(b, r).y;
      if (vn > hardest) {
        hardest = vn;
        at = i;
      }
    }
    for (let round = 0; round < 3; round++)
      for (const { r } of low) {
        if (this.contactVelocity(b, r).y >= -0.01) continue;
        const vn = -this.vel.y;
        r.cross(this.up, this.rxn);
        b.invInertiaWorld.vmult(this.rxn, this.tmp);
        this.tmp.cross(r, this.tmp);
        const k = Math.max(b.invMass + this.tmp.y, 1e-9);
        const J = (vn * (1 + (round === 0 && vn > 3 ? 0.03 : 0))) / k;
        b.applyImpulse(this.imp.set(0, J, 0), r);
        // friction: stop the corner sliding, as far as the push allows
        this.contactVelocity(b, r);
        const len = Math.hypot(this.vel.x, this.vel.z);
        if (len > 1e-4) {
          const Jt = Math.min(len / k, 0.6 * J);
          const vx = this.vel.x;
          const vz = this.vel.z;
          b.applyImpulse(this.imp.set((-vx / len) * Jt, 0, (-vz / len) * Jt), r);
        }
      }
    b.position.y += Math.min(maxPen, 1);
    // rolling resistance
    b.angularVelocity.scale(0.93, b.angularVelocity);
    if (hardest > c.hardest) c.hardest = hardest;
    if (at < 0) return null;
    return { x: cs[at].x, y: cs[at].y, z: cs[at].z, energy: 0.5 * c.mass * hardest * hardest, speed: hardest, chunk: c, solid: -1, other: null };
  }
}

/** A rotation about Y that turns a piece's local x to a building's x (building `angle`, as the renderer and the solids use it). */
export const yawQuat = (angle: number): { x: number; y: number; z: number; w: number } => {
  const h = -angle / 2;
  return { x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) };
};
