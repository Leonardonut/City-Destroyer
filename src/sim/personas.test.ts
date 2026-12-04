import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { DAY_SECONDS } from './clock';
import { ageOf, type Npc } from './npc';
import { habitOf, personaOf } from './personas';
import { isWaiting } from './routing';
import type { Simulation } from './simulation';
import { advanceTo, checkNpcs, make } from './testkit';

vi.setConfig({ testTimeout: 420000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

/** Steps a city forward in small pieces, calling `each` after every piece. */
const watch = (sim: Simulation, days: number, piece: number, each: () => void) => {
  for (let t = 0; t < days; t += piece) {
    sim.step(piece);
    each();
  }
};

describe('who the citizens are', () => {
  it('everyone is a child, teen, adult or elder; some have a trade that shows (suit, hard hat, uniform, stall) and some a habit', () => {
    const sim = make(modern, 'personas');
    advanceTo(sim, 30, 10);
    const counts: Record<string, number> = {};
    const now = sim.npcs.time;
    for (const n of sim.npcs.npcs) {
      const p = personaOf(n, now);
      counts[p.age] = (counts[p.age] ?? 0) + 1;
      if (p.duty) counts[p.duty] = (counts[p.duty] ?? 0) + 1;
      if (p.habit) counts[p.habit] = (counts[p.habit] ?? 0) + 1;
    }
    for (const k of ['child', 'teen', 'adult', 'elder', 'office', 'construction', 'police', 'firefighter', 'vendor', 'jogger', 'tourist', 'dogwalker']) expect(counts[k] ?? 0, k).toBeGreaterThan(0);
    // habits are not the norm
    const adults = counts.adult + counts.elder;
    expect((counts.jogger + counts.tourist + counts.dogwalker) / (adults + counts.teen)).toBeLessThan(0.25);
    // and are the same for life
    const n0 = sim.npcs.npcs[5];
    expect(habitOf(n0.id, ageOf(n0, now))).toBe(habitOf(n0.id, ageOf(n0, now + 3)));
  });

  it('the old walk slower than adults and children quicker, and joggers run in their free time', () => {
    const sim = make(modern, 'pace');
    advanceTo(sim, 12, 6);
    const speeds: Record<string, number[]> = { elder: [], adult: [], child: [], jog: [] };
    const seen = new Set<string>();
    watch(sim, 2, 0.02, () => {
      for (const n of sim.npcs.npcs) {
        if (n.phase !== 'travel' || n.drive || !n.fromDoor || !n.toDoor) continue;
        const key = `${n.id}:${n.depart}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const dist = Math.hypot(n.fromDoor.x - n.toDoor.x, n.fromDoor.z - n.toDoor.z);
        if (dist < 60 || n.escort >= 0) continue;
        const v = (dist * 1.25) / ((n.arrive - n.depart) * DAY_SECONDS);
        const p = personaOf(n, sim.npcs.time);
        if (n.jog) speeds.jog.push(v);
        else if (p.habit === null && p.duty === null) speeds[p.age]?.push(v);
      }
    });
    const mean = (a: number[]) => a.reduce((t, v) => t + v, 0) / Math.max(1, a.length);
    for (const k of ['elder', 'adult', 'child', 'jog']) expect(speeds[k].length, k).toBeGreaterThan(3);
    expect(mean(speeds.elder)).toBeLessThan(mean(speeds.adult) * 0.9);
    expect(mean(speeds.child)).toBeGreaterThan(mean(speeds.adult));
    expect(mean(speeds.jog)).toBeGreaterThan(mean(speeds.adult) * 1.8);
  });

  it('children go out with a parent: the two set off together, take the same route and arrive together, and go home together', () => {
    const sim = make(modern, 'kids');
    advanceTo(sim, 12, 6);
    let pairs = 0;
    let backTogether = 0;
    const out = new Map<number, Npc>();
    watch(sim, 6, 0.02, () => {
      for (const kid of sim.npcs.npcs) {
        if (kid.escort < 0 || kid.phase !== 'travel') continue;
        const adult = sim.npcs.npc(kid.escort);
        if (!adult || adult.phase !== 'travel') continue;
        expect(adult.escortee).toBe(kid.id);
        expect(kid.depart).toBe(adult.depart);
        expect(kid.arrive).toBe(adult.arrive);
        expect(kid.toDoor?.key).toBe(adult.toDoor?.key);
        expect(kid.fromDoor?.key).toBe(adult.fromDoor?.key);
        expect(ageOf(kid, sim.npcs.time)).toBeLessThan(13);
        expect(ageOf(adult, sim.npcs.time)).toBeGreaterThanOrEqual(18);
        if (!out.has(kid.id)) {
          out.set(kid.id, adult);
          pairs++;
        } else if (kid.dest === kid.home) backTogether++;
      }
    });
    expect(pairs).toBeGreaterThan(1);
    expect(backTogether).toBeGreaterThan(0);
    checkNpcs(sim);
    // once home the child is on their own again
    for (const kid of sim.npcs.npcs) if (kid.escort >= 0) expect(sim.npcs.npc(kid.escort)).toBeDefined();
  });

  it('shoppers carry their bags home, and put them down there', () => {
    const sim = make(modern, 'bags');
    advanceTo(sim, 12, 12);
    let carried = 0;
    let wrong = 0;
    watch(sim, 3, 0.02, () => {
      for (const n of sim.npcs.npcs) {
        if (n.bags && n.phase === 'travel' && n.dest === n.home) carried++;
        if (n.bags && n.phase === 'inside' && n.at === n.home) wrong++;
      }
    });
    expect(carried).toBeGreaterThan(0);
    expect(wrong).toBe(0);
  });

  it('tourists stop on their walks to look about and take photographs', () => {
    const sim = make(modern, 'tourists');
    advanceTo(sim, 12, 10);
    sim.npcs.pathBudget = 1e9;
    let stops = 0;
    let waited = 0;
    const seen = new Set<string>();
    watch(sim, 3, 0.02, () => {
      for (const n of sim.npcs.npcs) {
        if (n.phase !== 'travel' || n.drive || habitOf(n.id, ageOf(n, sim.npcs.time)) !== 'tourist') continue;
        const out = { x: 0, z: 0, heading: 0 };
        sim.npcs.locate(n, sim.npcs.smooth, out);
        const key = `${n.id}:${n.depart}`;
        if (n.path?.looks?.length && !seen.has(key)) {
          seen.add(key);
          stops += n.path.looks.length;
          // somewhere in the trip they are standing still
          for (let f = 0; f <= 1; f += 0.01) if (isWaiting(n.path, n.depart + (n.arrive - n.depart) * f)) waited++;
        }
      }
    });
    expect(stops).toBeGreaterThan(0);
    expect(waited).toBeGreaterThan(0);
  });

  it('none of this changes how many people there are', () => {
    const a = make(modern, 'count');
    const b = make(modern, 'count');
    advanceTo(a, 8, 9);
    advanceTo(b, 8, 9);
    expect(a.npcs.count).toBe(b.npcs.count);
    expect(a.npcs.count).toBeGreaterThan(300);
    checkNpcs(a);
  });
});
