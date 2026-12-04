import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { pointAlong } from './routing';
import type { Building } from './growth';
import type { Simulation } from './simulation';
import { advanceTo, make } from './testkit';

vi.setConfig({ testTimeout: 420000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;
const town = (seed: string) => {
  const sim = make(modern, seed);
  advanceTo(sim, 30, 9);
  return sim;
};
const run = (sim: Simulation, seconds: number, each?: () => void) => {
  for (let t = 0; t < seconds; t += 0.5) {
    sim.hazards.step(0.5);
    sim.fireService.step(0.5);
    each?.();
  }
};
/** A big building (it takes two trucks) within reach of a fire station. */
const big = (sim: Simulation): Building => {
  let best: Building | null = null;
  for (const st of sim.fireService.stations)
    for (const b of sim.growth.buildings) {
      const d = Math.hypot(b.x - st.x, b.z - st.z);
      if (d > 70 && d < 220 && b.state === 'complete' && b.floors >= 14 && Math.hypot(b.w, b.d) / 2 + 2 >= 10 && !sim.growth.styleOf(b).role && !sim.growth.styleOf(b).landmark && (!best || b.floors > best.floors)) best = b;
    }
  if (!best) throw new Error('no big building near a station');
  return best;
};

describe('fire crews at a big fire', () => {
  it('two trucks come to a big fire, and stop one behind the other, not on the same spot', () => {
    const sim = town('teams-two');
    const b = big(sim);
    const fire = sim.hazards.ignite(b.x, b.z, b);
    let apart = 0;
    let both = false;
    let posts: string[] = [];
    run(sim, 100, () => {
      const working = sim.fireService.trucks.filter((t) => t.state === 'working' && t.fire === fire.id);
      if (working.length === 2) {
        both = true;
        apart = Math.hypot(working[0].x - working[1].x, working[0].z - working[1].z);
        posts = working.flatMap((t) => t.crew.map((m) => `${Math.round(m.tx)}:${Math.round(m.tz)}`));
      }
    });
    expect(both).toBe(true);
    expect(apart).toBeGreaterThan(8);
    // the crews stand at different posts too
    expect(new Set(posts).size).toBe(posts.length);
  });

  it('a truck whose road is blocked by rubble gives up and goes home; the fire is not left unanswered for ever', () => {
    const sim = town('teams-blocked');
    const b = big(sim);
    sim.hazards.ignite(b.x, b.z, b);
    // run until a truck is on its way, then drop a heap of rubble across the road far ahead of it
    let truck = sim.fireService.out[0];
    for (let t = 0; t < 40 && !truck; t += 0.5) {
      run(sim, 0.5);
      truck = sim.fireService.out[0];
    }
    expect(truck).toBeDefined();
    const at = { x: 0, z: 0, heading: 0 };
    pointAlong(truck.path!, Math.min(truck.path!.len - 40, truck.s + 45), at);
    sim.collapses.rubble.push({ id: 9999, x: at.x, z: at.z, r: 9, h: 3, color: 0x777777, age: 0, fade: 1 });
    sim.collapses.version++;
    let home = false;
    run(sim, 90, () => {
      if (truck.state === 'back' || truck.state === 'waiting') home = true;
    });
    expect(home).toBe(true);
    expect(truck.state === 'working').toBe(false);
  });
});
