import type { Ground } from './ground';
import type { Npc } from './npc';
import type { NpcSim } from './npcsim';
import type { CityGrowth } from './growth';
import { buildingSolids, RagdollWorld, type Obstacle, type Splash } from './physics';

/** How a death is shown (set by the player): a ragdoll, or a puff of smoke and stars. */
export type Violence = 'cartoon' | 'standard';

/** The visual effects the director triggers. */
export interface BodyFx {
  /** A cartoon death: smoke and stars at a spot. */
  poof(x: number, y: number, z: number): void;
  /** Stars circling a stunned head. */
  stars(x: number, y: number, z: number): void;
  /** Blood where a hurt body hit something (a spray, a splatter on the surface, a pool later), or the spray from a blast that hurt someone. */
  blood?(splash: Splash): void;
}

/** Deaths from these causes are violent: the body is hurt (it bleeds, and its clothes are stained). */
const VIOLENT = /rocket|crush|flung|debris|blast|explo|struck by a|run over|vehicle|meteor|collaps|shot|bullet|killed by/i;

/** A knocked-down person stays down at least this long (s) after they stop moving, then gets up. */
const GET_UP = 1.8;
/** In the cartoon setting a knock-down is a dizzy spell of this many seconds, then they carry on. */
const DIZZY = 2.4;

/**
 * Turns what happens in the simulation into bodies on screen: the people killed or knocked down (queued on NpcSim.bodies) become
 * physics ragdolls (standard violence) or a puff of smoke and stars (cartoon), a person flung through the air is killed if they
 * hit something hard enough and otherwise gets up where they land, and the ragdolls' buildings stay solid as the city changes.
 * Run `update` each frame with real seconds.
 */
export class BodyDirector {
  readonly ragdolls: RagdollWorld;
  /** Citizens currently shown as ragdolls (the people renderer must not also draw them standing). */
  readonly hidden = new Set<number>();
  private solidVersion = -1;
  private readonly stunned = new Map<number, number>();
  private clock = 0;
  /** The settings (set by the game): whether bodies bleed, and whether a close blast may tear limbs off. */
  bleed: () => boolean = () => true;
  gore: () => boolean = () => true;
  /** The vehicles near a point (set by the game): bodies bounce off them. */
  vehicles: ((x: number, z: number, r: number) => Obstacle[]) | null = null;

  constructor(
    private readonly sim: { npcs: NpcSim; growth: CityGrowth },
    private readonly ground: () => Ground,
    private readonly fx: BodyFx,
    private readonly violence: () => Violence,
    private readonly floorHeight: number,
  ) {
    this.ragdolls = new RagdollWorld((x, z) => this.ground().y(x, z));
  }

  update(dt: number): void {
    const { npcs, growth } = this.sim;
    this.clock += dt;
    if (growth.version !== this.solidVersion) {
      this.solidVersion = growth.version;
      this.ragdolls.setSolids(buildingSolids(growth.buildings, this.floorHeight));
    }
    const g = this.ground();

    // what has just happened to people
    for (const e of npcs.bodies.splice(0)) {
      const y = g.y(e.x, e.z);
      if (e.kind === 'dead') {
        const held = this.ragdolls.get(e.id);
        if (e.hidden || this.violence() === 'cartoon') {
          this.ragdolls.remove(e.id);
          if (!e.hidden) this.fx.poof(e.x, y + 1, e.z);
        } else if (held) held.kind = 'dead';
        else {
          const wound = this.bleed() ? e.wound ?? (VIOLENT.test(e.cause) ? 0.55 : 0) : 0;
          const body = this.ragdolls.spawn(e.id, e.look, 'dead', e.x, y + (e.lift ?? 0), e.z, e.heading, e.push, { spin: e.spin, flail: e.flail, mass: e.mass, wound });
          // a blast very close to someone it kills can tear limbs off them (only if the player allows it)
          if (e.sever && this.gore()) this.ragdolls.dismember(body, e.sever, e.push);
          this.sprayAt(e, y + (e.lift ?? 0), wound);
        }
      } else if (this.violence() === 'cartoon') {
        this.fx.stars(e.x, y + 2, e.z);
        this.stunned.set(e.id, this.clock + DIZZY);
      } else {
        const wound = this.bleed() ? e.wound ?? 0 : 0;
        this.ragdolls.spawn(e.id, e.look, 'knocked', e.x, y, e.z, e.heading, e.push, { spin: e.spin, flail: e.flail, mass: e.mass, wound });
        this.sprayAt(e, y, wound);
      }
    }

    // vehicles are solid for the bodies near them (the nearest to whoever is still moving)
    if (this.vehicles && this.ragdolls.list.length > 0) {
      const seen = new Set<string>();
      const list: Obstacle[] = [];
      for (const r of this.ragdolls.list) {
        if (r.stillFor > 1.5 || r.hold) continue;
        const p = this.ragdolls.positionOf(r);
        for (const o of this.vehicles(p.x, p.z, 9)) {
          const key = `${Math.round(o.x * 2)}|${Math.round(o.z * 2)}`;
          if (!seen.has(key) && list.length < 28) {
            seen.add(key);
            list.push(o);
          }
        }
      }
      this.ragdolls.setObstacles(list);
    }

    this.ragdolls.step(dt);
    for (const sp of this.ragdolls.splashes.splice(0)) this.fx.blood?.(sp);

    // a living person whose body was taken away to make room for another gets up where they lay (never left standing frozen)
    for (const e of this.ragdolls.evicted.splice(0)) {
      const n = npcs.npc(e.id);
      if (n?.controlled) npcs.standUp(e.id, e.x, e.z);
    }

    // people who are down or flying follow their bodies; hard landings kill, soft ones get up
    for (const r of [...this.ragdolls.list]) {
      if (r.kind === 'dead') continue;
      const n = npcs.npc(r.id);
      if (!n) {
        this.ragdolls.remove(r.id);
        continue;
      }
      const p = this.ragdolls.positionOf(r);
      npcs.steer(r.id, p.x, p.z, n.heading, false);
      if (r.kind === 'knocked' && r.impact > r.lethalAt) {
        const v = r.torso.velocity;
        npcs.eliminate([r.id], 'flung to their death', () => ({ x: v.x * 0.6, y: 2, z: v.z * 0.6 }));
      } else if (r.kind === 'knocked' && this.ragdolls.settled(r, GET_UP)) {
        this.ragdolls.remove(r.id);
        npcs.standUp(r.id, p.x, p.z);
        // (they get up with the blood still on their clothes)
        if (this.bleed()) npcs.stain(r.id, Math.max(r.wound * 0.7, ...r.stain));
      }
    }
    for (const [id, until] of this.stunned)
      if (this.clock >= until) {
        this.stunned.delete(id);
        const n = npcs.npc(id);
        if (n?.controlled) npcs.standUp(id, n.x, n.z);
      }

    this.hidden.clear();
    for (const r of this.ragdolls.list) if (r.kind !== 'dead') this.hidden.add(r.id);
    for (const id of this.stunned.keys()) this.hidden.delete(id);
  }

  /** The spray of blood where a blast or a blow hurt someone: thrown the way they were thrown, and more of it the worse the hurt. */
  private sprayAt(e: { x: number; z: number; push: { x: number; y: number; z: number } }, y: number, wound: number): void {
    if (wound < 0.2) return;
    const l = Math.hypot(e.push.x, e.push.y, e.push.z) || 1;
    this.fx.blood?.({ id: -1, x: e.x, y: y + 1.1, z: e.z, nx: e.push.x / l, ny: e.push.y / l, nz: e.push.z / l, amount: wound, surface: 'air' });
  }

  /** Brings a dead citizen back; their ragdoll, if any, is removed. */
  revive(id: number): Npc | null {
    const n = this.sim.npcs.revive(id);
    if (n) {
      this.ragdolls.remove(id);
      const y = this.ground().y(n.x, n.z);
      this.fx.stars(n.x, y + 2, n.z);
    }
    return n;
  }

  clear(): void {
    this.ragdolls.clear();
    this.hidden.clear();
    this.stunned.clear();
  }
}
