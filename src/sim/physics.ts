import * as CANNON from 'cannon-es';
import { LIMB, type LimbKey } from './reaction';

/** How a ragdoll's person is dressed (copied from the citizen, so a fallen body looks like them). */
export interface RagdollLook {
  shirt: string;
  pants: string;
  hat: string | null;
  skin: number;
}

/** What a ragdoll's person is to the game: dead, knocked down (and will get up), or held and flung by the god. */
export type RagdollKind = 'dead' | 'knocked' | 'held';

export interface Ragdoll {
  /** The citizen this body belongs to. */
  id: number;
  look: RagdollLook;
  kind: RagdollKind;
  torso: CANNON.Body;
  head: CANNON.Body;
  legL: CANNON.Body;
  legR: CANNON.Body;
  armL: CANNON.Body;
  armR: CANNON.Body;
  /** How hurt they are, 0..1 (they bleed when they hit things), and how much blood each bone has taken (torso, head, legs, arms). */
  wound: number;
  stain: number[];
  /** The impact (m/s) that would kill this person: it differs from person to person. */
  lethalAt: number;
  /** Seconds since a bone last left blood (so a tumble is not a blur of splashes). */
  splashed: number;
  /** The limbs torn off (see `LIMB`): they are bodies of their own now (see `RagdollWorld.parts`). */
  lost: number;
  /** Seconds since it fell. */
  age: number;
  /** Seconds it has lain still. */
  stillFor: number;
  /** The hardest hit it has taken against a building or the ground (m/s): a fling is lethal above `LETHAL_IMPACT`. */
  impact: number;
  /** While held: where the god's hand is. */
  hold: { x: number; y: number; z: number } | null;
}

/** Hitting something harder than this (m/s) is fatal (people vary: see `Ragdoll.lethalAt`). */
export const LETHAL_IMPACT = 10;

/** Blood left where a bleeding body hit something: where, which way the surface faces, how much, and what kind of surface. */
export interface Splash {
  id: number;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  amount: number;
  surface: 'ground' | 'wall' | 'vehicle' | 'air';
}

/** A limb torn off a body: it flies, bounces, rolls and lies where it comes to rest, then shrinks away. */
export interface Severed {
  /** The person it belonged to. */
  id: number;
  limb: LimbKey;
  body: CANNON.Body;
  look: RagdollLook;
  age: number;
  /** Seconds it has lain still, and 1 -> 0 as it shrinks away. */
  still: number;
  fade: number;
  /** How much it bleeds (0 = a clean cut), seconds since it last left a drop in the air, and whether it has marked the ground where it lies. */
  wound: number;
  trail: number;
  marked: boolean;
}

/** Limbs lying about at once (the oldest go first) and how long one lies before it is cleared away (s). */
export const MAX_PARTS = 40;
export const PART_SECONDS = 30;

/** A vehicle (or anything else standing in the way) as a box a body can bounce off: middle, half sizes, and turn about the vertical. */
export interface Obstacle {
  x: number;
  y: number;
  z: number;
  hx: number;
  hy: number;
  hz: number;
  yaw: number;
  /** A vehicle on the move: bodies bounce off it, but it leaves no mark (a moving car would drive away from it). */
  moving?: boolean;
}

/** How a person is thrown beyond the shove: spin (rad/s), how hard the limbs flail (0..1), weight (kg) and how badly hurt they are (0..1). */
export interface SpawnOpts {
  spin?: { x: number; y: number; z: number };
  flail?: number;
  mass?: number;
  wound?: number;
}
/** A body is at rest below this speed (m/s). */
const STILL = 0.35;
const GRAVITY = -16;
/** Bodies in the world at once; past it the least important is taken away (see `evict`). */
export const MAX_RAGDOLLS = 120;
/** A body that has lain this long (s) may be removed (only where nobody sees it go: see `RagdollWorld.canVanish`). */
export const CORPSE_SECONDS = 240;

/** Something solid a body can hit: a building's box. */
export interface Solid {
  id: number;
  /** Which of a building's boxes this is, when it is solid with more than one (a podium and a tower on it). */
  part?: number;
  x: number;
  z: number;
  w: number;
  d: number;
  /** World height of the bottom and the top. */
  y0: number;
  y1: number;
  angle: number;
}

/** The solid boxes of a city's buildings (from their foundations to their roofs), for things that fall and fly to hit. */
export function buildingSolids(buildings: readonly { id: number; x: number; z: number; w: number; d: number; angle: number; baseY: number; groundY: number; floors: number; targetFloors: number }[], floorHeight: number): Solid[] {
  return buildings.map((b) => ({ id: b.id, x: b.x, z: b.z, w: b.w, d: b.d, angle: b.angle, y0: b.baseY, y1: b.groundY + Math.max(b.floors, b.targetFloors, 1) * floorHeight }));
}

// the body's bones, in a standing pose, measured from the feet (see NpcView, which draws the same shapes)
const TORSO = { hx: 0.12, hy: 0.3, hz: 0.2, y: 1.16, mass: 30 };
const HEAD = { r: 0.13, y: 1.655, mass: 5 };
const LEG = { hx: 0.08, hy: 0.46, hz: 0.075, mass: 9 };
const ARM = { hx: 0.04, hy: 0.29, hz: 0.04, mass: 3 };
/** Vehicles the bodies can bounce off at once (the nearest to the people who are down). */
export const MAX_OBSTACLES = 28;

const GROUP_BODY = 2;
const GROUP_SOLID = 1;

/**
 * Physics ragdolls (cannon-es): a torso, a head and two legs, joined at the neck and hips, that fall, tumble and come to rest
 * on the ground and bounce off buildings. The terrain is not a physics shape but a function: after each step every
 * bone's ends are pushed up out of the ground and slowed by its friction, which is cheap and works on any hill. Bodies do not
 * collide with each other. The god can hold one (a spring drags it to the hand) and throw it.
 */
export class RagdollWorld {
  readonly list: Ragdoll[] = [];
  /** Living people whose body had to be taken away to make room for another (the director stands them up where they lay). */
  readonly evicted: { id: number; x: number; y: number; z: number }[] = [];
  private readonly world = new CANNON.World({ gravity: new CANNON.Vec3(0, GRAVITY, 0) });
  private readonly solids = new Map<number, { key: string; body: CANNON.Body }>();
  private readonly v = new CANNON.Vec3();
  private readonly ends = [new CANNON.Vec3(), new CANNON.Vec3()];
  /** Blood left on things (the director hands it to the blood effects). */
  readonly splashes: Splash[] = [];
  private readonly cars: CANNON.Body[] = [];
  private readonly carSet = new Set<CANNON.Body>();
  private readonly carMoving = new Set<CANNON.Body>();
  /** Limbs torn off bodies by blasts. */
  readonly parts: Severed[] = [];
  /** Whether a body or limb at a spot may be taken away without anyone seeing it go (set by the game; unset: always). */
  canVanish: ((x: number, y: number, z: number) => boolean) | null = null;

  /** `ground(x, z)` is the height of whatever surface a body lands on there. */
  constructor(private readonly ground: (x: number, z: number) => number) {
    this.world.allowSleep = false;
    // (a box for every building in the city: sweep and prune finds the few pairs that can touch, where the default tests every pair)
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    (this.world.solver as CANNON.GSSolver).iterations = 8;
    this.world.defaultContactMaterial.friction = 0.35;
    this.world.defaultContactMaterial.restitution = 0.2;
    for (let i = 0; i < MAX_OBSTACLES; i++) {
      const car = new CANNON.Body({ mass: 0, collisionFilterGroup: GROUP_SOLID, collisionFilterMask: GROUP_BODY });
      car.addShape(new CANNON.Box(new CANNON.Vec3(1, 1, 1)));
      car.position.set(0, -1000, 0);
      this.world.addBody(car);
      this.cars.push(car);
      this.carSet.add(car);
    }
  }

  /** Makes vehicles solid for the bodies (the nearest ones; call each frame while anyone is down). Unused boxes are put away. */
  setObstacles(list: readonly Obstacle[]): void {
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      const o = list[i];
      this.carMoving.delete(car);
      if (!o) {
        car.position.set(0, -1000, 0);
        continue;
      }
      if (o.moving) this.carMoving.add(car);
      const box = car.shapes[0] as CANNON.Box;
      if (Math.abs(box.halfExtents.x - o.hx) > 1e-3 || Math.abs(box.halfExtents.y - o.hy) > 1e-3 || Math.abs(box.halfExtents.z - o.hz) > 1e-3) {
        box.halfExtents.set(o.hx, o.hy, o.hz);
        box.updateConvexPolyhedronRepresentation();
        box.updateBoundingSphereRadius();
        car.updateBoundingRadius();
      }
      car.position.set(o.x, o.y, o.z);
      car.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), o.yaw);
      car.aabbNeedsUpdate = true;
    }
  }

  /** Makes the world's buildings solid (call when buildings change). */
  setSolids(solids: readonly Solid[]): void {
    const seen = new Set<number>();
    for (const s of solids) {
      seen.add(s.id);
      const key = `${s.x}|${s.z}|${s.w}|${s.d}|${s.y1}|${s.angle}`;
      const cur = this.solids.get(s.id);
      if (cur?.key === key) continue;
      if (cur) this.world.removeBody(cur.body);
      const h = Math.max(0.5, s.y1 - s.y0);
      const body = new CANNON.Body({ mass: 0, collisionFilterGroup: GROUP_SOLID, collisionFilterMask: GROUP_BODY });
      body.addShape(new CANNON.Box(new CANNON.Vec3(s.w / 2, h / 2, s.d / 2)));
      body.position.set(s.x, s.y0 + h / 2, s.z);
      body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), -s.angle);
      this.world.addBody(body);
      this.solids.set(s.id, { key, body });
    }
    for (const [id, cur] of this.solids)
      if (!seen.has(id)) {
        this.world.removeBody(cur.body);
        this.solids.delete(id);
      }
  }

  private bone(shape: CANNON.Shape, mass: number, x: number, y: number, z: number, q: CANNON.Quaternion, r: Ragdoll, index: number): CANNON.Body {
    const body = new CANNON.Body({ mass, collisionFilterGroup: GROUP_BODY, collisionFilterMask: GROUP_SOLID, linearDamping: 0.04, angularDamping: 0.3 });
    body.addShape(shape);
    body.position.set(x, y, z);
    body.quaternion.copy(q);
    body.addEventListener('collide', (e: { contact: CANNON.ContactEquation; body: CANNON.Body }) => {
      const hit = Math.abs(e.contact.getImpactVelocityAlongNormal());
      if (hit > r.impact) r.impact = hit;
      // a hurt body leaves blood where it hits something hard, and that bone is stained
      if (r.wound > 0.05 && hit > 3) {
        r.stain[index] = Math.min(1, r.stain[index] + 0.12 * hit * r.wound);
        if (r.splashed > 0.15 && this.splashes.length < 80) {
          r.splashed = 0;
          const mine = e.contact.bi === body;
          const at = mine ? e.contact.ri : e.contact.rj;
          const sign = mine ? -1 : 1; // (the normal points out of body i; we want it pointing away from the thing that was hit)
          const car = this.carSet.has(e.body);
          const still = car && !this.carMoving.has(e.body);
          this.splashes.push({ id: r.id, x: body.position.x + at.x, y: body.position.y + at.y, z: body.position.z + at.z, nx: e.contact.ni.x * sign, ny: e.contact.ni.y * sign, nz: e.contact.ni.z * sign, amount: Math.min(1, 0.15 + hit * 0.06) * r.wound, surface: still ? 'vehicle' : car ? 'air' : 'wall' });
        }
      }
    });
    this.world.addBody(body);
    return body;
  }

  /**
   * Puts a person's body into the world standing at (x, y, z) (their feet) and facing `heading`, then sets it moving with
   * `velocity` (a shove, a blast, a throw). Replaces any body that person already has.
   */
  spawn(id: number, look: RagdollLook, kind: RagdollKind, x: number, y: number, z: number, heading: number, velocity: { x: number; y: number; z: number }, opts: SpawnOpts = {}): Ragdoll {
    this.remove(id);
    if (this.list.length >= MAX_RAGDOLLS) this.evict();
    const q = new CANNON.Quaternion();
    q.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), -heading);
    const at = (lx: number, ly: number, lz: number): CANNON.Vec3 => q.vmult(new CANNON.Vec3(lx, ly, lz)).vadd(new CANNON.Vec3(x, y, z));
    const w = Math.max(0.3, (opts.mass ?? 75) / 75); // (a child is lighter in every bone)
    const lethalAt = LETHAL_IMPACT * (0.8 + 0.4 * ((id * 0.6180339887) % 1));
    const r = { id, look, kind, age: 0, stillFor: 0, impact: 0, hold: null, wound: opts.wound ?? 0, stain: [0, 0, 0, 0, 0, 0], lethalAt, splashed: 1, lost: 0 } as unknown as Ragdoll;
    const t = at(0, TORSO.y, 0);
    r.torso = this.bone(new CANNON.Box(new CANNON.Vec3(TORSO.hx, TORSO.hy, TORSO.hz)), TORSO.mass * w, t.x, t.y, t.z, q, r, 0);
    const h = at(0, HEAD.y, 0);
    r.head = this.bone(new CANNON.Sphere(HEAD.r), HEAD.mass * w, h.x, h.y, h.z, q, r, 1);
    const legShape = () => new CANNON.Box(new CANNON.Vec3(LEG.hx, LEG.hy, LEG.hz));
    const l = at(0, LEG.hy, 0.095);
    r.legL = this.bone(legShape(), LEG.mass * w, l.x, l.y, l.z, q, r, 2);
    const rr = at(0, LEG.hy, -0.095);
    r.legR = this.bone(legShape(), LEG.mass * w, rr.x, rr.y, rr.z, q, r, 3);
    const armShape = () => new CANNON.Box(new CANNON.Vec3(ARM.hx, ARM.hy, ARM.hz));
    const al = at(0, 1.13, 0.225);
    r.armL = this.bone(armShape(), ARM.mass * w, al.x, al.y, al.z, q, r, 4);
    const ar = at(0, 1.13, -0.225);
    r.armR = this.bone(armShape(), ARM.mass * w, ar.x, ar.y, ar.z, q, r, 5);
    const V = (a: number, b: number, c: number) => new CANNON.Vec3(a, b, c);
    // the neck joins the top of the torso to the base of the skull; the hips sit a little above the bottom of the torso
    this.world.addConstraint(new CANNON.PointToPointConstraint(r.torso, V(0, TORSO.hy, 0), r.head, V(0, TORSO.y + TORSO.hy - HEAD.y, 0), 400));
    this.world.addConstraint(new CANNON.PointToPointConstraint(r.torso, V(0, 0.92 - TORSO.y, 0.095), r.legL, V(0, LEG.hy, 0), 400));
    this.world.addConstraint(new CANNON.PointToPointConstraint(r.torso, V(0, 0.92 - TORSO.y, -0.095), r.legR, V(0, LEG.hy, 0), 400));
    // the shoulders
    this.world.addConstraint(new CANNON.PointToPointConstraint(r.torso, V(0, 1.42 - TORSO.y, 0.225), r.armL, V(0, ARM.hy, 0), 300));
    this.world.addConstraint(new CANNON.PointToPointConstraint(r.torso, V(0, 1.42 - TORSO.y, -0.225), r.armR, V(0, ARM.hy, 0), 300));
    // sent off with the shove, the spin it was given, and arms and legs that each fly their own way (the more it flails, the more they differ)
    const flail = opts.flail ?? 0.2;
    const rand = (a: number) => (Math.random() - 0.5) * a;
    for (const b of this.bones(r)) {
      const k = 1 + rand(0.3 * flail);
      b.velocity.set(velocity.x * k + rand(2.5 * flail), velocity.y * k + rand(2 * flail), velocity.z * k + rand(2.5 * flail));
    }
    const sp = opts.spin ?? { x: 0, y: 0, z: 0 };
    r.torso.angularVelocity.set(sp.x, sp.y, sp.z);
    r.head.angularVelocity.set(sp.x * 0.6 + rand(6), sp.y * 0.6 + rand(6), sp.z * 0.6 + rand(6));
    for (const b of [r.legL, r.legR, r.armL, r.armR]) b.angularVelocity.set(sp.x * 0.5 + rand(16 * flail), sp.y * 0.5 + rand(10 * flail), sp.z * 0.5 + rand(16 * flail));
    this.list.push(r);
    return r;
  }

  /**
   * Makes room for one more body. The oldest corpse lying still goes first (a body that has lain there longest is the one nobody is
   * looking at); then a corpse still moving, then a person who has been knocked down and lies still, and only as a last resort one in
   * the air. A living person whose body is taken is listed in `evicted`, so they get up where they lie instead of being left frozen.
   */
  private evict(): void {
    const unseen = (r: Ragdoll) => !this.canVanish || this.canVanish(r.torso.position.x, r.torso.position.y, r.torso.position.z);
    const oldest = (ok: (r: Ragdoll) => boolean) => this.list.filter(ok).reduce<Ragdoll | null>((a, r) => (!a || r.age > a.age ? r : a), null);
    // (the oldest corpse that is out of sight first; one in plain view goes only when there is nothing else)
    const victim =
      oldest((r) => r.kind === 'dead' && r.stillFor > 0.5 && unseen(r)) ??
      oldest((r) => r.kind === 'dead' && unseen(r)) ??
      oldest((r) => r.kind === 'dead' && r.stillFor > 0.5) ??
      oldest((r) => r.kind === 'dead') ??
      oldest((r) => r.kind === 'knocked' && r.stillFor > 0.5) ??
      oldest((r) => r.kind === 'knocked') ??
      oldest(() => true);
    if (!victim) return;
    if (victim.kind !== 'dead') this.evicted.push({ id: victim.id, ...this.positionOf(victim) });
    this.remove(victim.id);
  }

  private bones(r: Ragdoll): CANNON.Body[] {
    // (a limb that has been torn off is a body of its own)
    return [r.torso, r.head, r.legL, r.legR, r.armL, r.armR].filter((_, i) => i === 0 || (r.lost & (1 << (i - 1))) === 0);
  }

  /**
   * Tears the limbs in `mask` (see `LIMB`) off a body. Each leaves the torso at once, thrown the way the blast was going (`dir`) with a
   * random push and tumble, bleeding where it cut; the stump is left on the body. The wound is as bad as it can be. Returns how many came off.
   */
  dismember(r: Ragdoll, mask: number, dir: { x: number; y: number; z: number }): number {
    const l = Math.hypot(dir.x, dir.z) || 1;
    const bodies: Record<LimbKey, CANNON.Body> = { head: r.head, legL: r.legL, legR: r.legR, armL: r.armL, armR: r.armR };
    let n = 0;
    for (const key of Object.keys(LIMB) as LimbKey[]) {
      if ((mask & LIMB[key]) === 0 || (r.lost & LIMB[key]) !== 0) continue;
      const bone = bodies[key];
      const joint = this.world.constraints.find((c) => c.bodyA === r.torso && c.bodyB === bone);
      if (joint) this.world.removeConstraint(joint);
      r.lost |= LIMB[key];
      const rand = (a: number) => (Math.random() - 0.5) * a;
      const push = 4 + Math.random() * 10;
      bone.velocity.set(r.torso.velocity.x * 0.5 + (dir.x / l) * push + rand(4), r.torso.velocity.y * 0.5 + 2 + Math.random() * 5, r.torso.velocity.z * 0.5 + (dir.z / l) * push + rand(4));
      bone.angularVelocity.set(rand(26), rand(26), rand(26));
      if (this.parts.length >= MAX_PARTS) this.dropPart();
      this.parts.push({ id: r.id, limb: key, body: bone, look: r.look, age: 0, still: 0, fade: 1, wound: r.wound, trail: 1, marked: false });
      // a burst from the cut
      if (this.splashes.length < 80) this.splashes.push({ id: r.id, x: bone.position.x, y: bone.position.y, z: bone.position.z, nx: dir.x / l, ny: 0.4, nz: dir.z / l, amount: 0.75 + 0.25 * Math.random(), surface: 'air' });
      n++;
    }
    if (n > 0) r.wound = 1;
    return n;
  }

  /** Makes room for one more limb: the oldest that can go unseen, else the oldest. */
  private dropPart(): void {
    const ok = this.parts.findIndex((p) => !this.canVanish || this.canVanish(p.body.position.x, p.body.position.y, p.body.position.z));
    const i = ok >= 0 ? ok : 0;
    this.world.removeBody(this.parts[i].body);
    this.parts.splice(i, 1);
  }

  /** Moves the limbs that have been torn off: they fall, bounce off the ground and anything solid, leave a trail of drops while they fly and a mark where they lie, and shrink away at last. */
  private stepParts(dt: number): void {
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i];
      const b = p.body;
      p.age += dt;
      p.trail += dt;
      const [end, radius] = p.limb === 'head' ? [0, HEAD.r] : p.limb.startsWith('leg') ? [LEG.hy, 0.08] : [ARM.hy, 0.05];
      let fastest = b.velocity.length();
      for (let k = 0; k < (end > 0 ? 2 : 1); k++) {
        const e = this.ends[k];
        b.quaternion.vmult(this.v.set(0, k === 0 ? end : -end, 0), e);
        const px = b.position.x + e.x;
        const pz = b.position.z + e.z;
        const gy = this.ground(px, pz);
        if (gy + radius - (b.position.y + e.y) > 0) {
          b.position.y += gy + radius - (b.position.y + e.y);
          if (b.velocity.y < 0) {
            if (p.wound > 0.05 && -b.velocity.y > 2.5 && this.splashes.length < 80) this.splashes.push({ id: p.id, x: px, y: gy, z: pz, nx: 0, ny: 1, nz: 0, amount: Math.min(1, 0.3 + -b.velocity.y * 0.05) * p.wound, surface: 'ground' });
            b.velocity.y *= -0.3;
          }
          b.velocity.x *= 0.9;
          b.velocity.z *= 0.9;
          b.angularVelocity.scale(0.93, b.angularVelocity);
        }
      }
      // drops from the cut while it is in the air
      if (p.wound > 0.05 && p.age < 1.8 && p.trail > 0.12 && fastest > 3 && this.splashes.length < 80) {
        p.trail = 0;
        const s = Math.max(1, b.velocity.length());
        this.splashes.push({ id: p.id, x: b.position.x, y: b.position.y, z: b.position.z, nx: -b.velocity.x / s, ny: 0.3, nz: -b.velocity.z / s, amount: 0.15 + 0.1 * Math.random(), surface: 'air' });
      }
      fastest = b.velocity.length();
      p.still = fastest < STILL && p.age > 0.5 ? p.still + dt : 0;
      // where it comes to rest it leaves a mark once
      if (p.still > 0.8 && !p.marked && p.wound > 0.05) {
        p.marked = true;
        if (this.splashes.length < 80) this.splashes.push({ id: p.id, x: b.position.x, y: this.ground(b.position.x, b.position.z), z: b.position.z, nx: 0, ny: 1, nz: 0, amount: 0.45 * p.wound, surface: 'ground' });
      }
      // lying long enough, it shrinks away (only where nobody sees it go)
      if ((p.still > PART_SECONDS || p.age > 4 * PART_SECONDS) && (!this.canVanish || this.canVanish(b.position.x, b.position.y, b.position.z))) p.fade -= dt / 2;
      if (p.fade <= 0) {
        this.world.removeBody(b);
        this.parts.splice(i, 1);
      }
    }
  }

  get(id: number): Ragdoll | undefined {
    return this.list.find((r) => r.id === id);
  }

  remove(id: number): void {
    const i = this.list.findIndex((r) => r.id === id);
    if (i < 0) return;
    const r = this.list[i];
    for (const c of [...this.world.constraints]) if (c.bodyA === r.torso) this.world.removeConstraint(c);
    for (const b of this.bones(r)) this.world.removeBody(b);
    this.list.splice(i, 1);
  }

  clear(): void {
    for (const p of this.parts) this.world.removeBody(p.body);
    this.parts.length = 0;
    for (const r of [...this.list]) this.remove(r.id);
    for (const s of this.solids.values()) this.world.removeBody(s.body);
    this.solids.clear();
  }

  /** The god's hand takes hold of a body (dragged to `hold`, set each frame with `moveHold`). */
  grab(id: number, x: number, y: number, z: number): boolean {
    const r = this.get(id);
    if (!r) return false;
    r.kind = 'held';
    r.hold = { x, y, z };
    return true;
  }

  moveHold(id: number, x: number, y: number, z: number): void {
    const r = this.get(id);
    if (r?.hold) r.hold = { x, y, z };
  }

  /** Lets go with a throw: every bone leaves with `velocity`. */
  release(id: number, velocity: { x: number; y: number; z: number }): void {
    const r = this.get(id);
    if (!r) return;
    r.hold = null;
    r.kind = 'knocked';
    r.impact = 0;
    for (const b of this.bones(r)) b.velocity.set(velocity.x, velocity.y, velocity.z);
  }

  /** The middle of a body. */
  positionOf(r: Ragdoll): { x: number; y: number; z: number } {
    return { x: r.torso.position.x, y: r.torso.position.y, z: r.torso.position.z };
  }

  /** True once it has been lying still for a while. */
  settled(r: Ragdoll, seconds = 1): boolean {
    return r.stillFor >= seconds;
  }

  /** Advances `dt` seconds. Bodies older than `CORPSE_SECONDS` that have come to rest are removed and returned. */
  step(dt: number): Ragdoll[] {
    // (with nobody down there is nothing to move, and the world holds a box for every building: stepping it would test them all against each other)
    if (dt <= 0 || (this.list.length === 0 && this.parts.length === 0)) return [];
    this.world.step(1 / 60, dt, 3);
    const gone: Ragdoll[] = [];
    for (const r of this.list) {
      r.age += dt;
      r.splashed += dt;
      if (r.hold) {
        // a spring drags the torso to the hand, with damping so it swings rather than whips
        const p = r.torso.position;
        const v = r.torso.velocity;
        const k = 950;
        const damp = 120;
        r.torso.applyForce(this.v.set((r.hold.x - p.x) * k - v.x * damp, (r.hold.y - p.y) * k - v.y * damp, (r.hold.z - p.z) * k - v.z * damp));
        r.torso.applyForce(this.v.set(0, -GRAVITY * (TORSO.mass + HEAD.mass + 2 * LEG.mass), 0)); // the hand carries the whole body's weight
      }
      let hardest = 0;
      let fastest = 0;
      for (const [b, end, radius] of [
        [r.torso, TORSO.hy, 0.14],
        [r.legL, LEG.hy, 0.08],
        [r.legR, LEG.hy, 0.08],
        [r.head, 0, HEAD.r],
        [r.armL, ARM.hy, 0.05],
        [r.armR, ARM.hy, 0.05],
      ] as const) {
        for (let k = 0; k < (end > 0 ? 2 : 1); k++) {
          const e = this.ends[k];
          b.quaternion.vmult(this.v.set(0, k === 0 ? end : -end, 0), e);
          const px = b.position.x + e.x;
          const pz = b.position.z + e.z;
          const gy = this.ground(px, pz);
          const pen = gy + radius - (b.position.y + e.y);
          if (pen > 0) {
            b.position.y += pen;
            if (b.velocity.y < 0) {
              hardest = Math.max(hardest, -b.velocity.y);
              // a hurt body leaves blood where it lands hard
              if (r.wound > 0.05 && -b.velocity.y > 3 && r.splashed > 0.15 && this.splashes.length < 80) {
                r.splashed = 0;
                this.splashes.push({ id: r.id, x: px, y: gy, z: pz, nx: 0, ny: 1, nz: 0, amount: Math.min(1, 0.15 + -b.velocity.y * 0.06) * r.wound, surface: 'ground' });
              }
              b.velocity.y *= -0.18;
            }
            b.velocity.x *= 0.92;
            b.velocity.z *= 0.92;
            b.angularVelocity.scale(0.92, b.angularVelocity);
          }
        }
        fastest = Math.max(fastest, b.velocity.length());
      }
      if (hardest > r.impact && !r.hold) r.impact = hardest;
      r.stillFor = fastest < STILL && !r.hold ? r.stillFor + dt : 0;
      // (a corpse is cleared away only where nobody sees it go)
      if (r.kind === 'dead' && r.stillFor > 0 && r.age > CORPSE_SECONDS && (!this.canVanish || this.canVanish(r.torso.position.x, r.torso.position.y, r.torso.position.z))) gone.push(r);
    }
    for (const r of gone) this.remove(r.id);
    this.stepParts(dt);
    return gone;
  }
}
