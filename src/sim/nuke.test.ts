import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { MAX_ACTIVE, MAX_CHUNKS } from './collapse';
import { pointRectDist } from './geom';
import { NUKE } from './hazards';
import { advanceTo, checkNpcs, make } from './testkit';

vi.setConfig({ testTimeout: 600000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;
const DT = 1 / 30;

describe('nuclear bomb', () => {
  const sim = make(modern, 'nuke-town');
  advanceTo(sim, 30, 11);
  const c = sim.growth.city.center;
  const R = NUKE.radius;
  const inRange = () => sim.growth.buildings.filter((b) => pointRectDist(b, c.x, c.z) <= R);
  const people = (r: number) => sim.npcs.outdoorsNear(c.x, c.z, r);

  it('counts down first, can only be called once in a while, and nothing happens until the countdown ends', () => {
    const buildings = sim.growth.buildings.length;
    expect(inRange().length).toBeGreaterThan(40);
    sim.npcs.focus = { x: c.x + 70, z: c.z, radius: 300 };
    for (let i = 0; i < 8; i++) sim.npcs.spawnNpc({ age: 30 }, c.x + Math.cos(i * 2.4) * (3 + i * 2), c.z + Math.sin(i * 2.4) * (3 + i * 2));
    const bomb = sim.hazards.nuke(c.x, c.z);
    expect(bomb).not.toBeNull();
    expect(bomb!.detonated).toBe(false);
    expect(bomb!.warning).toBeCloseTo(NUKE.warning, 3);
    expect(sim.hazards.nuke(c.x + 5, c.z)).toBeNull(); // no spamming
    for (let t = 0; t < NUKE.warning - 0.5; t += DT) {
      sim.hazards.stepNukes(DT);
      sim.collapses.step(DT);
    }
    expect(bomb!.detonated).toBe(false);
    expect(sim.growth.buildings.length).toBe(buildings);
    expect(sim.hazards.nukeFlashAt(c.x, 5, c.z)).toBe(0);
    expect(sim.hazards.nukeShakeAt(c.x, 5, c.z)).toBe(0);
  });

  it('flattens the city round it, the nearer the harder, kills and flings the people, within the caps, and cannot be called again until it has cooled', () => {
    const bomb = sim.hazards.nukes[0];
    const before = inRange().map((b) => ({ id: b.id, d: pointRectDist(b, c.x, c.z) }));
    const folk = people(R).length;
    const near = people(NUKE.fireball * 0.9).map((v) => v.npc.id);
    expect(before.length).toBeGreaterThan(40);
    expect(folk).toBeGreaterThan(10);
    const dead: { visible: number; hidden: number } = { visible: 0, hidden: 0 };
    let knocked = 0;
    const causes = new Set<string>();
    let slowest = 0;
    let chunks = 0;
    let active = 0;
    const t0 = performance.now();
    let flash = 0;
    let shakeFar = 0;
    for (let t = 0; t < 70; t += DT) {
      const f0 = performance.now();
      sim.hazards.stepNukes(DT);
      sim.collapses.step(DT);
      for (const e of sim.npcs.bodies.splice(0)) {
        if (e.kind === 'dead') {
          dead[e.hidden ? 'hidden' : 'visible']++;
          causes.add(e.cause);
        } else {
          knocked++;
          sim.npcs.standUp(e.id, e.x, e.z);
        }
      }
      slowest = Math.max(slowest, performance.now() - f0);
      chunks = Math.max(chunks, sim.collapses.debris.chunks.length);
      active = Math.max(active, sim.collapses.debris.active);
      if (bomb.detonated && bomb.age < 0.3) flash = Math.max(flash, sim.hazards.nukeFlashAt(c.x + 150, 5, c.z));
      if (bomb.age > 0 && bomb.age < 8) shakeFar = Math.max(shakeFar, sim.hazards.nukeShakeAt(c.x + 300, 20, c.z));
    }
    const ms = performance.now() - t0;
    expect(bomb.detonated).toBe(true);

    // the buildings: everything near the middle is gone, and only the very edge is spared
    const left = before.filter((e) => sim.growth.building(e.id));
    expect(left.filter((e) => e.d < R * 0.78).length).toBe(0);
    expect(left.length).toBeLessThan(before.length * 0.25);
    for (const e of left) {
      const b = sim.growth.building(e.id)!;
      expect(b.condition).toBeLessThanOrEqual(0.3 + 1e-9); // (cracked and charred)
    }
    expect(sim.collapses.queued).toBe(0);
    // ...with a crater where it went off, and pieces and heaps of rubble lying about
    expect(sim.hazards.craters.length).toBeGreaterThan(0);
    expect(sim.collapses.debris.chunks.length + sim.collapses.rubble.length).toBeGreaterThan(20);

    // the people: those at the centre are vaporised, the others killed; only some are shown as bodies
    expect(near.filter((id) => sim.npcs.npc(id)).length).toBe(0);
    expect(people(R * 0.85).length).toBe(0);
    expect([...causes].some((k) => /vaporised in a nuclear/.test(k))).toBe(true);
    expect([...causes].some((k) => /killed by a nuclear blast/.test(k))).toBe(true);
    expect(dead.visible + knocked).toBeLessThanOrEqual(NUKE.ragdolls + NUKE.physical * 4 + 5); // (the people drawn falling with the few buildings that fall as pieces, besides)
    expect(dead.visible).toBeGreaterThan(0);

    // the sky: a white-out at the blast, the ground shaking when the shock front arrives
    expect(flash).toBeGreaterThan(0.5);
    expect(shakeFar).toBeGreaterThan(0.2);
    expect(sim.hazards.nukeFlashAt(c.x + 150, 5, c.z)).toBeLessThan(0.05); // (gone again)

    // never more physics than the caps allow, and no frame took very long
    expect(chunks).toBeLessThanOrEqual(MAX_CHUNKS);
    expect(active).toBeLessThanOrEqual(MAX_ACTIVE + 12);
    expect(slowest).toBeLessThan(2500);
    expect(ms).toBeLessThan(240000);
    checkNpcs(sim);

    // and it can be called again once it has cooled
    for (let t = 0; t < NUKE.cooldown + NUKE.warning; t += 1) sim.hazards.stepNukes(1);
    expect(sim.hazards.nuke(c.x, c.z)).not.toBeNull();
  });
});
