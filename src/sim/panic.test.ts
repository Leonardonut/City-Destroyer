import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import type { Panicker } from './panic';
import type { Simulation } from './simulation';
import { advanceTo, make } from './testkit';
import { heightAt } from './terrain';

vi.setConfig({ testTimeout: 300000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;
const town = (seed: string) => {
  const sim = make(modern, seed);
  advanceTo(sim, 30, 9);
  return sim;
};
const outdoors = (sim: Simulation) => sim.npcs.npcs.map((n) => ({ n, w: sim.npcs.whereabouts(n) })).filter((p) => p.w.outdoors && !p.n.drive);
const play = (sim: Simulation, seconds: number, dt = 1 / 30) => {
  for (let t = 0; t < seconds; t += dt) {
    sim.panic.step(dt);
    // (the body director, which a game has, gets people knocked down back on their feet)
    for (const e of sim.npcs.bodies.splice(0)) if (e.kind === 'knocked') sim.npcs.standUp(e.id, e.x, e.z);
  }
};
/** A spot of bare land away from buildings and roads. */
const openGround = (sim: Simulation): { x: number; z: number } => {
  const t = sim.terrain;
  for (let r = 300; r < 700; r += 20)
    for (let a = 0; a < 6.28; a += 0.3) {
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      if (heightAt(t, x, z) > t.waterLevel + 0.05 * t.maxHeight && !sim.growth.buildings.some((b) => Math.hypot(b.x - x, b.z - z) < 40)) return { x, z };
    }
  throw new Error('no open ground');
};
/** Puts a citizen in a fright at a spot, as if the alarm had caught them. */
const frighten = (sim: Simulation, id: number, at: { x: number; z: number }, threat: { x: number; z: number }, mode: Panicker['mode'] = 'run'): Panicker => {
  const n = sim.npcs.npc(id)!;
  sim.npcs.possess(id);
  n.x = at.x;
  n.z = at.z;
  const clock = (sim.panic as unknown as { clock: number }).clock;
  // (an alarm of their own that lasts a minute, without frightening anyone else)
  sim.panic.alarms.push({ id: 99, kind: 'blast', x: threat.x, y: 1, z: threat.z, radius: 100, power: 1, at: clock, until: clock + 60 });
  const p: Panicker = { id, mode, threat: { ...threat, radius: 100, alarm: 99 }, since: clock, until: 1e9, react: clock, speed: 5.5, gait: 'run', target: null, then: 'calm', tripAt: 0, stuck: 0, heading: 0, caught: false };
  sim.panic.people.set(id, p);
  sim.npcs.stance.set(id, 'run');
  return p;
};

describe('people in a disaster', () => {
  it('startle for a moment (flinch, duck or look), then most run away fast, a few freeze, hide, phone, watch or trip; the roads round it are shut to routing', () => {
    const sim = town('panic-mix');
    const out = outdoors(sim);
    expect(out.length).toBeGreaterThan(25);
    const c = out[0].w;
    const alarm = sim.panic.alarm({ kind: 'blast', x: c.x + 4, y: 1, z: c.z, radius: 400, power: 1 });
    expect(sim.panic.count).toBeGreaterThan(15);
    expect(alarm.radius).toBe(400);
    // a moment later they have reacted with their bodies
    play(sim, 0.4);
    play(sim, 0.4);
    const seen = new Set<string>();
    for (let t = 0; t < 1.2; t += 0.1) {
      play(sim, 0.1);
      for (const s of sim.npcs.stance.values()) seen.add(s);
    }
    expect(['flinch', 'cover', 'look'].some((s) => seen.has(s))).toBe(true);
    // then they decide, each in their own way
    const start = new Map([...sim.panic.people.keys()].map((id) => [id, { x: sim.npcs.npc(id)!.x, z: sim.npcs.npc(id)!.z }]));
    play(sim, 4);
    const modes = new Map<string, number>();
    for (const p of sim.panic.people.values()) modes.set(p.mode, (modes.get(p.mode) ?? 0) + 1);
    const runners = [...sim.panic.people.values()].filter((p) => p.mode === 'run');
    const total = sim.panic.count;
    expect(runners.length).toBeGreaterThan(total * 0.35);
    expect(modes.size).toBeGreaterThanOrEqual(3);
    // the runners are going faster than anyone walks, away from it, and in more than one style
    let fast = 0;
    for (const p of runners) {
      const n = sim.npcs.npc(p.id)!;
      const s = start.get(p.id);
      if (s && Math.hypot(n.x - s.x, n.z - s.z) > 6) fast++;
      expect(p.speed).toBeGreaterThan(2.5);
    }
    expect(fast).toBeGreaterThan(runners.length * 0.4);
    expect(new Set(runners.map((p) => p.gait)).size).toBeGreaterThanOrEqual(2);
    // traffic plans its route round the roads near it
    expect((sim.npcs as unknown as { closed: Set<number> }).closed.size).toBeGreaterThan(0);
  });

  it('they calm down: once they are clear and some time has passed everyone is let go, and the roads open again', () => {
    const sim = town('panic-calm');
    const c = outdoors(sim)[0].w;
    sim.panic.alarm({ kind: 'blast', x: c.x + 3, y: 1, z: c.z, radius: 150, power: 0.8 });
    const n0 = sim.panic.count;
    expect(n0).toBeGreaterThan(3);
    play(sim, 160);
    expect(sim.panic.count).toBe(0);
    expect(sim.npcs.stance.size).toBe(0);
    expect(sim.npcs.npcs.some((n) => n.controlled)).toBe(false);
    expect((sim.npcs as unknown as { closed: Set<number> }).closed.size).toBe(0);
  });

  it('a person behind a building reacts later (and less surely) than one in the open; a high blast is not hidden by a low building', () => {
    const sim = town('panic-sight');
    const b = sim.growth.buildings.find((o) => o.state === 'complete' && o.floors >= 3)!;
    const ax = b.x - (b.w / 2 + 20) * Math.cos(b.angle);
    const az = b.z - (b.w / 2 + 20) * Math.sin(b.angle);
    const bx = b.x + (b.w / 2 + 20) * Math.cos(b.angle);
    const bz = b.z + (b.w / 2 + 20) * Math.sin(b.angle);
    expect(sim.blocksSight(ax, 1, az, bx, bz)).toBe(true);
    expect(sim.blocksSight(ax, 1, az, ax + 3, az + 3)).toBe(false);
    expect(sim.blocksSight(ax, 900, az, bx, bz)).toBe(false);
    // the delay: heard late
    const out = outdoors(sim);
    const c = out[0].w;
    const open = sim.panic.alarm({ kind: 'blast', x: c.x + 5, y: 1, z: c.z, radius: 200, power: 1 });
    const mine = [...sim.panic.people.values()].map((p) => p.react - p.since);
    sim.panic.alarms.length = 0;
    for (const id of [...sim.panic.people.keys()]) sim.panic.drop(id);
    (sim.panic as unknown as { world: { blocked: () => boolean } }).world.blocked = () => true;
    sim.panic.alarm({ kind: 'blast', x: c.x + 5, y: 1, z: c.z, radius: 200, power: 1 });
    const behind = [...sim.panic.people.values()].map((p) => p.react - p.since);
    const mean = (l: number[]) => l.reduce((t, v) => t + v, 0) / Math.max(1, l.length);
    expect(open.radius).toBe(200);
    expect(mean(behind)).toBeGreaterThan(mean(mine) + 1);
    expect(behind.length).toBeLessThan(mine.length);
  });

  it('runners keep out of fire and do not run towards what they fear; fright spreads to people near a runner; a blast that takes a runner off their feet lets them go', () => {
    const sim = town('panic-fire');
    const g = openGround(sim);
    // a fire between a runner and open ground behind it
    const fire = sim.hazards.ignite(g.x, g.z, null, 4);
    const out = outdoors(sim);
    const id = out[0].n.id;
    const threat = { x: g.x + 25, z: g.z };
    frighten(sim, id, { x: g.x + 9, z: g.z + 0.5 }, threat);
    let nearest = Infinity;
    for (let t = 0; t < 6; t += 1 / 30) {
      sim.panic.step(1 / 30);
      const n = sim.npcs.npc(id)!;
      nearest = Math.min(nearest, Math.hypot(n.x - fire.x, n.z - fire.z));
    }
    expect(nearest).toBeGreaterThan(fire.radius - 0.8);
    // (round the fire, or down on the ground short of it, but not back towards the thing they fear)
    const after = sim.npcs.npc(id)!;
    expect(Math.hypot(after.x - threat.x, after.z - threat.z)).toBeGreaterThan(15);
    sim.panic.drop(id);

    // spreading: a bystander near a runner catches it
    const by = out.find((o) => o.n.id !== id && !sim.panic.has(o.n.id))!;
    const crowd = out.filter((o) => o.n.id !== id && o.n.id !== by.n.id).slice(0, 3);
    crowd.forEach((o, k) => frighten(sim, o.n.id, { x: by.w.x + 3 + k, z: by.w.z - 2 * k }, { x: by.w.x + 40, z: by.w.z }));
    expect(sim.panic.has(by.n.id)).toBe(false);
    let caught = false;
    for (let t = 0; t < 8 && !caught; t += 0.2) {
      play(sim, 0.2);
      caught = sim.panic.people.get(by.n.id)?.caught === true;
    }
    expect(caught).toBe(true);

    // a blast that throws a frightened person down takes them out of the fright
    const hit = out.find((o) => o.n.id !== id && o.n.id !== by.n.id && !crowd.includes(o))!;
    frighten(sim, hit.n.id, { x: g.x - 30, z: g.z }, { x: g.x - 60, z: g.z });
    sim.collapses.blastPeople(g.x - 30, 1, g.z, 20, 2, 'killed by a rocket');
    expect(sim.panic.has(hit.n.id)).toBe(false);
  });

  it('a body in the street makes the people near it stop and stare, phone for help or watch; nobody runs for their life and the roads stay open', () => {
    const sim = town('panic-body');
    const out = outdoors(sim);
    const crowd = out.map((o) => ({ o, n: out.filter((q) => Math.hypot(q.w.x - o.w.x, q.w.z - o.w.z) < 20).length })).sort((a, b) => b.n - a.n)[0];
    expect(crowd.n).toBeGreaterThan(3);
    sim.npcs.eliminate([crowd.o.n.id], 'shot');
    play(sim, 0.1);
    const reacting = [...sim.panic.people.values()];
    expect(reacting.length).toBeGreaterThan(1);
    expect(reacting.every((p) => p.threat.mild)).toBe(true);
    const closedBefore = (sim.npcs as unknown as { closed: Set<number> }).closed.size;
    play(sim, 6);
    const modes = new Set([...sim.panic.people.values()].map((p) => p.mode));
    expect(modes.has('run')).toBe(false);
    expect((sim.npcs as unknown as { closed: Set<number> }).closed.size).toBe(closedBefore);
    play(sim, 80);
    expect(sim.panic.count).toBe(0);
  });

  it('every disaster sounds the alarm: a rocket or a car exploding, a building coming down, a new fire; bigger events have a bigger radius', () => {
    const sim = town('panic-sources');
    const g = openGround(sim);
    sim.hazards.shock({ x: g.x, y: 1, z: g.z, radius: 8, power: 0.5, kind: 'vehicle' });
    sim.hazards.shock({ x: g.x + 200, y: 1, z: g.z, radius: 17, power: 1, kind: 'rocket' });
    const [small, big] = sim.panic.alarms;
    expect(small.kind).toBe('blast');
    expect(big.radius).toBeGreaterThan(small.radius);
    const b = sim.growth.buildings.filter((o) => o.state === 'complete' && o.floors >= 10)[0] ?? sim.growth.buildings.find((o) => o.state === 'complete')!;
    sim.collapses.begin(b, { style: 'pancake', cause: 'test' });
    const fall = sim.panic.alarms.find((a) => a.kind === 'collapse')!;
    expect(fall).toBeDefined();
    expect(fall.radius).toBeGreaterThan(small.radius);
    sim.hazards.ignite(g.x - 200, g.z, null, 6);
    sim.panic.step(1 / 30);
    expect(sim.panic.alarms.some((a) => a.kind === 'fire')).toBe(true);
  });
});
