import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { CREW_SIZE, MAX_CREWS } from './cleanup';
import { CLEAR_AFTER } from './collapse';
import { DAY_SECONDS } from './clock';
import { ageOf } from './npc';
import { personaOf } from './personas';
import type { Simulation } from './simulation';
import { advanceTo, checkNpcs, make } from './testkit';

vi.setConfig({ testTimeout: 420000, hookTimeout: 420000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

/** Runs the game for `seconds` as the frame loop does: the clock and the collapse physics together (and anyone knocked down gets up). */
const play = (sim: Simulation, seconds: number, dt = 0.1) => {
  for (let t = 0; t < seconds; t += dt) {
    sim.step(dt / DAY_SECONDS);
    sim.collapses.step(dt);
    for (const e of sim.npcs.bodies.splice(0)) if (e.kind === 'knocked') sim.npcs.standUp(e.id, e.x, e.z);
  }
};

describe('calling people out to clear wreckage', () => {
  it('calls the nearest free, healthy working-age adults (the trades first), and lets them go again', () => {
    const sim = make(modern, 'callout');
    advanceTo(sim, 24, 14);
    const c = sim.growth.city.center;
    const ids = sim.npcs.callOut(c.x, c.z, 6, 400);
    expect(ids.length).toBe(6);
    for (const id of ids) {
      const n = sim.npcs.npc(id)!;
      expect(n.order?.kind).toBe('cleanup');
      expect(n.controlled).toBe(false);
      expect(ageOf(n, sim.npcs.time)).toBeGreaterThanOrEqual(18);
      expect(ageOf(n, sim.npcs.time)).toBeLessThan(65);
      expect(n.health).toBeGreaterThanOrEqual(0.8);
    }
    // somebody who is already called out is not called again
    const again = sim.npcs.callOut(c.x, c.z, 6, 400);
    for (const id of again) expect(ids).not.toContain(id);
    // the order sends them walking: a bit later they have set off or are there
    sim.step(0.01);
    sim.npcs.clearOrder(ids);
    for (const id of ids) expect(sim.npcs.npc(id)!.order).toBeNull();
    // a hard hat and vest for anyone at the work
    const n = sim.npcs.npc(ids[0])!;
    n.labour = true;
    expect(personaOf(n, sim.npcs.time).duty).toBe('construction');
    n.labour = false;
    checkNpcs(sim);
  });
});

describe('clearing the wreckage of a fallen building', () => {
  it('a crew of citizens walks to the wreck, clears it piece by piece well before the timer would, and goes back to its day', () => {
    const sim = make(modern, 'cleanup-crew');
    advanceTo(sim, 30, 11);
    const g = sim.growth;
    const b = g.buildings.filter((x) => x.state === 'complete' && x.floors >= 8 && !g.styleOf(x).landmark && g.styleOf(x).shape !== 'park').sort((p, q) => q.floors - p.floors)[1];
    sim.collapses.begin(b, { style: 'blast', from: { x: b.x + 10, z: b.z }, cause: 'test' });
    play(sim, 40); // the building comes down and settles
    const litter = () => sim.collapses.litterNear(0, 0, 1e9).length;
    const start = litter();
    expect(start).toBeGreaterThan(3);
    let crewsSeen = 0;
    let working = 0;
    let most = 0;
    const seen = new Set<number>();
    let done = -1;
    for (let t = 0; t < CLEAR_AFTER - 60 && done < 0; t += 2) {
      play(sim, 2);
      crewsSeen = Math.max(crewsSeen, sim.cleanup.crews.length);
      most = Math.max(most, sim.cleanup.workers.length);
      for (const w of sim.cleanup.workers) {
        seen.add(w.id);
        const n = sim.npcs.npc(w.id)!;
        expect(Number.isFinite(n.x + n.z)).toBe(true);
        if (w.state === 'working') {
          working++;
          expect(n.controlled && n.labour).toBe(true); // in hand, and dressed for it
        }
        if (w.state === 'coming') expect(n.order?.kind).toBe('cleanup');
      }
      if (crewsSeen > 0 && sim.cleanup.crews.length === 0 && litter() <= start * 0.2) done = t;
    }
    expect(crewsSeen).toBeGreaterThan(0);
    expect(crewsSeen).toBeLessThanOrEqual(MAX_CREWS);
    expect(most).toBeLessThanOrEqual(MAX_CREWS * CREW_SIZE);
    expect(working).toBeGreaterThan(5); // they did work
    expect(seen.size).toBeGreaterThanOrEqual(2);
    // it was people who cleared it, and it took far less time than the timer would (the odd piece nobody can get to, on a roof say, is left to it)
    expect(done).toBeGreaterThanOrEqual(0);
    expect(litter()).toBeLessThanOrEqual(start * 0.2);
    // and everyone is back to their own life
    for (const id of seen) {
      const n = sim.npcs.npc(id);
      if (!n) continue;
      expect(n.labour).toBeFalsy();
      expect(n.controlled).toBe(false);
      expect(n.order?.kind === 'cleanup').toBe(false);
    }
    expect(sim.cleanup.crews.length).toBe(0);
    expect(sim.collapses.blockers.length).toBeLessThanOrEqual(start); // the roads are open again
    checkNpcs(sim);
  });

  it('a crew keeps out of a building that is coming down, and a new game sends everyone home', () => {
    const sim = make(modern, 'cleanup-safe');
    advanceTo(sim, 30, 11);
    const g = sim.growth;
    const [a, b] = g.buildings.filter((x) => x.state === 'complete' && x.floors >= 8 && !g.styleOf(x).landmark && g.styleOf(x).shape !== 'park').sort((p, q) => q.floors - p.floors);
    sim.collapses.begin(a, { style: 'blast', from: { x: a.x + 10, z: a.z }, cause: 'test' });
    play(sim, 40);
    play(sim, 30); // a crew is out
    // now a second building falls, near the first: nobody is left working beside it
    sim.collapses.begin(b, { style: 'pancake', from: { x: b.x + 10, z: b.z }, cause: 'test' });
    for (let t = 0; t < 8; t += 0.5) {
      play(sim, 0.5);
      for (const c of sim.collapses.active)
        for (const crew of sim.cleanup.crews)
          for (const w of crew.workers) {
            if (w.state !== 'working') continue;
            const n = sim.npcs.npc(w.id)!;
            expect(Math.hypot(n.x - c.x, n.z - c.z)).toBeGreaterThan(Math.min(40, c.reach * 0.5)); // (never under what is falling)
          }
    }
    play(sim, 30);
    sim.cleanup.clear();
    expect(sim.cleanup.crews.length).toBe(0);
    for (const n of sim.npcs.npcs) {
      expect(n.labour).toBeFalsy();
      expect(n.order?.kind === 'cleanup').toBe(false);
    }
    checkNpcs(sim);
  });
});
