import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { CORPSE_SECONDS, RagdollWorld } from './physics';
import { REFILL_PER_TICK, REPLACE_AWAY, REPLACE_WAIT } from './npcsim';
import { advanceTo, make } from './testkit';

vi.setConfig({ testTimeout: 600000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

describe('the dead stay dead and are not replaced where they fell', () => {
  it('nobody takes the place of the dead at once: a wait first, then a few at a time, never in a home near where people died, never in one the player can see', () => {
    const sim = make(modern, 'replace');
    advanceTo(sim, 30, 9);
    const out = sim.npcs.npcs.map((n) => ({ n, w: sim.npcs.whereabouts(n) })).filter((p) => p.w.outdoors).slice(0, 30);
    expect(out.length).toBe(30);
    const maxId = Math.max(...sim.npcs.npcs.map((n) => n.id));
    // (the same city with nobody killed, to tell the people who come in to replace the dead from those who come as the city grows)
    const control = make(modern, 'replace');
    advanceTo(control, 30, 9);
    const deathSites = out.map((p) => ({ x: p.w.x, z: p.w.z }));
    const start = sim.time;
    sim.npcs.eliminate(out.map((p) => p.n.id), 'test');
    // each death sets its own time for the replacement, a third of a day to most of one away
    expect(sim.npcs.deaths.length).toBe(30);
    for (const d of sim.npcs.deaths) {
      expect(d.ready - start).toBeGreaterThanOrEqual(REPLACE_WAIT[0] - 1e-6);
      expect(d.ready - start).toBeLessThanOrEqual(REPLACE_WAIT[1] + 1e-6);
    }
    expect(new Set(sim.npcs.deaths.map((d) => d.ready.toFixed(3))).size).toBeGreaterThan(20);
    const fresh = () => sim.npcs.npcs.filter((n) => n.id > maxId).length - control.npcs.npcs.filter((n) => n.id > maxId).length;
    // nothing to replace them for the first stretch (the housing is looked at every quarter of a day)
    for (let k = 0; k < 5; k++) {
      sim.step(0.05);
      control.step(0.05);
    }
    expect(Math.abs(fresh())).toBeLessThanOrEqual(2); // (the two cities drift apart a little as the dead leave jobs and homes)
    // the replacements come after the wait, in small numbers a tick, and not into a home near the dead
    const sizes: number[] = [];
    let last = 0;
    for (let k = 0; k < 4; k++) {
      sim.step(0.25);
      control.step(0.25);
      sizes.push(fresh() - last);
      last = fresh();
    }
    // some of the dead have been replaced by now, but not all of them, and not more than a handful at a time
    expect(fresh()).toBeGreaterThan(3);
    expect(fresh()).toBeLessThan(40);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(REFILL_PER_TICK + 2);
    // and the people who came in because of them did not move into a home near where people died
    for (const n of sim.npcs.npcs) {
      if (n.id <= maxId) continue;
      // (someone who has since lost the home they moved into and been rehoused is another matter)
      if (n.log.some((e) => e.text === 'Lost their home')) continue;
      const home = sim.growth.building(n.home);
      if (home) expect(deathSites.some((d) => Math.hypot(d.x - home.x, d.z - home.z) < REPLACE_AWAY)).toBe(false);
    }
  });

  it('a home whose door the player can see is not moved into, and the same city fills it when it is out of sight; a killed citizen keeps the id they had', () => {
    const sim = make(modern, 'replace-view');
    advanceTo(sim, 30, 9);
    const out = sim.npcs.npcs.map((n) => ({ n, w: sim.npcs.whereabouts(n) })).filter((p) => p.w.outdoors).slice(0, 12);
    const maxId = Math.max(...sim.npcs.npcs.map((n) => n.id));
    const ids = out.map((p) => p.n.id);
    sim.npcs.eliminate(ids, 'test');
    sim.npcs.watched = () => true; // the player can see every door
    for (let k = 0; k < 12; k++) sim.step(0.25);
    expect(sim.npcs.npcs.filter((n) => n.id > maxId).length).toBe(0);
    // none of the dead is back under their own name
    for (const id of ids) expect(sim.npcs.npc(id)).toBeUndefined();
    sim.npcs.watched = () => false;
    for (let k = 0; k < 12; k++) sim.step(0.25);
    expect(sim.npcs.npcs.filter((n) => n.id > maxId).length).toBeGreaterThan(0);
    for (const id of ids) expect(sim.npcs.npc(id)).toBeUndefined();
    expect(sim.npcs.graveyard.some((g) => ids.includes(g.npc.id))).toBe(true);
  });

  it('a body lies for minutes, not seconds, and is cleared only where nobody sees it go', () => {
    expect(CORPSE_SECONDS).toBeGreaterThanOrEqual(180);
    const w = new RagdollWorld(() => 0);
    w.canVanish = () => true;
    const r = w.spawn(9, { shirt: '#335577', pants: '#222222', hat: null, skin: 0 }, 'dead', 0, 0, 0, 0, { x: 0, y: 0, z: 0 });
    for (let t = 0; t < CORPSE_SECONDS - 20; t += 0.5) w.step(0.5);
    expect(w.list).toContain(r);
    w.canVanish = () => false;
    for (let t = 0; t < 120; t += 0.5) w.step(0.5);
    expect(w.list).toContain(r);
    w.canVanish = () => true;
    w.step(0.5);
    expect(w.list).not.toContain(r);
  });
});
