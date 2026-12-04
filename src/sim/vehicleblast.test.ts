import { describe, expect, it, vi } from 'vitest';
import { vehicleHit, type Blast } from './blast';
import { DAY_SECONDS } from './clock';
import { RESTOCK } from './firefighting';
import { RESTOCK as POLICE_RESTOCK } from './police';
import { themes } from '../themes';
import type { Simulation } from './simulation';
import { advanceTo, make } from './testkit';
import { BURNT_LIFE, WRECK_LIFE, Wrecks } from './wrecks';

vi.setConfig({ testTimeout: 420000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;
const town = (seed: string) => {
  const sim = make(modern, seed);
  advanceTo(sim, 30, 9);
  return sim;
};
const run = (sim: Simulation, seconds: number, each?: () => void) => {
  for (let t = 0; t < seconds; t += 0.5) {
    sim.step(0.5 / DAY_SECONDS);
    each?.();
  }
};
const flat = () => 0;
const rocket = (x: number, z: number, radius = 16, power = 1): Blast => ({ id: 1, x, y: 0, z, radius, power, kind: 'rocket' });
const still = { x: 0, y: 0, z: 0 };

describe('wrecks', () => {
  it('a thrown car with a fuse blows up once, burns on as a black hulk that lies in the road far longer than an ordinary wreck, and is an obstacle', () => {
    const w = new Wrecks();
    const k = w.launch({ kind: 'sedan', color: 0x2255aa }, 10, 0, 5, 0, { x: 6, y: 5, z: 0 }, { x: 2, y: 0, z: 4 }, 40, { fuse: 3, parts: 5 });
    const plain = w.launch({ kind: 'sedan', color: 0xaa5522 }, 40, 0, 5, 0, { x: 6, y: 5, z: 0 }, { x: 2, y: 0, z: 4 }, 0);
    let blew = 0;
    for (let t = 0; t < 12; t += 0.1) {
      w.step(0.1, flat);
      blew += w.explosions.splice(0).length;
    }
    expect(blew).toBe(1);
    expect(k.burnt).toBe(true);
    expect(k.fuse).toBe(0);
    expect(k.burn).toBeGreaterThan(0);
    expect(k.parts).toBeGreaterThan(5); // (the explosion tears the rest off)
    expect(plain.burnt).toBe(false);
    // lying still, it blocks the way: a box big enough to be a car
    const boxes = w.blockers();
    expect(boxes.length).toBe(2);
    expect(boxes.every((b) => b.hx > 0.7 && b.hz > 0.7)).toBe(true);
    // the ordinary wreck is cleared away after its time; the hulk stays
    for (let t = 0; t < WRECK_LIFE + 20; t += 0.5) w.step(0.5, flat);
    expect(w.list).toContain(k);
    expect(w.list).not.toContain(plain);
    expect(k.fade).toBe(1);
    for (let t = 0; t < BURNT_LIFE; t += 0.5) w.step(0.5, flat);
    expect(w.list.length).toBe(0);
  });
});

describe('nothing is cleared away where the player can see', () => {
  it('a wreck lies on while it can be seen, and shrinks away only when it cannot', () => {
    const w = new Wrecks();
    let seen = true;
    w.canVanish = () => !seen;
    const a = w.launch({ kind: 'sedan', color: 1 }, 10, 0, 5, 0, still, still, 0);
    // (a frame at a time, as the game steps them)
    for (let t = 0; t < WRECK_LIFE + 60; t += 0.05) w.step(0.05, flat);
    expect(w.list).toContain(a);
    expect(a.fade).toBe(1);
    seen = false;
    for (let t = 0; t < 6; t += 0.05) w.step(0.05, flat);
    expect(w.list).not.toContain(a);
  });

  it('when the list is full the oldest wreck that is out of sight goes; if all are in view they all stay', () => {
    const w = new Wrecks();
    let hidden = (x: number) => x > 100;
    w.canVanish = (x) => hidden(x);
    // the first is in view, the second is not
    const first = w.launch({ kind: 'sedan', color: 1 }, 0, 0, 0, 0, still, still, 0);
    const second = w.launch({ kind: 'sedan', color: 1 }, 500, 0, 0, 0, still, still, 0);
    for (let i = 0; i < 100; i++) w.launch({ kind: 'sedan', color: 1 }, 200 + i, 0, 0, 0, still, still, 0);
    expect(w.list).toContain(first);
    expect(w.list).not.toContain(second);
    expect(w.list.length).toBeLessThanOrEqual(80);
    hidden = () => false;
    for (let i = 0; i < 30; i++) w.launch({ kind: 'sedan', color: 1 }, 10 + i, 0, 0, 0, still, still, 0);
    expect(w.list).toContain(first);
    expect(w.list.length).toBeGreaterThan(100);
    // (there is a hard limit all the same)
    for (let i = 0; i < 60; i++) w.launch({ kind: 'sedan', color: 1 }, 10 + i, 0, 0, 0, still, still, 0);
    expect(w.list.length).toBeLessThanOrEqual(120);
  });
});

describe('the fire service and the blast', () => {
  const fireNear = (sim: Simulation) => {
    const st = sim.fireService.stations[0];
    const b = sim.growth.buildings.filter((x) => x.state === 'complete' && x.floors >= 6 && !sim.growth.styleOf(x).role && !sim.growth.styleOf(x).landmark && Math.hypot(x.x - st.x, x.z - st.z) > 120 && Math.hypot(x.x - st.x, x.z - st.z) < 300)[0];
    return { b, fire: sim.hazards.ignite(b.x, b.z, b) };
  };

  it('a fire engine barely moves in a blast that would throw a car, but one the blast is right on is destroyed: another is sent to the fire and the station gets a new one in time', () => {
    const sim = town('police-a');
    const { b, fire } = fireNear(sim);
    let truck = sim.fireService.trucks.find((t) => t.state === 'out');
    run(sim, 40, () => {
      truck ??= sim.fireService.trucks.find((t) => t.state === 'out');
    });
    const out = sim.fireService.trucks.find((t) => t.fire === fire.id && t.state !== 'waiting');
    expect(out).toBeDefined();
    const before = sim.fireService.trucks.length;
    // a blast beside it, at the distance that throws a car: dented and stripped, but still there and still going
    const near = rocket(out!.x + 7, out!.z, 16, 1);
    expect(vehicleHit('sedan', -7, 0, 0, near, () => 0.5).kind).toBe('thrown');
    expect(sim.fireService.blast(near, sim.wrecks, flat)).toBe(0);
    expect(sim.fireService.trucks.length).toBe(before);
    expect(out!.damage).toBeGreaterThan(0);
    expect(sim.wrecks.list.length).toBe(0);
    // a direct hit: gone, as a wreck on fire
    const id = out!.id;
    expect(sim.fireService.blast(rocket(out!.x + 0.5, out!.z, 16, 1), sim.wrecks, flat)).toBeGreaterThanOrEqual(1);
    expect(sim.fireService.trucks.some((t) => t.id === id)).toBe(false);
    expect(sim.wrecks.list.length).toBe(1);
    expect(sim.wrecks.list[0].look.kind).toBe('firetruck');
    expect(sim.wrecks.list[0].burn).toBeGreaterThan(0);
    // another truck goes to the fire
    let sent = false;
    run(sim, 30, () => {
      if (sim.fireService.trucks.some((t) => t.fire === fire.id && t.id !== id && t.state !== 'waiting')) sent = true;
    });
    expect(sent).toBe(true);
    // and the station is given a new truck after a while
    run(sim, RESTOCK + 60);
    expect(sim.fireService.trucks.filter((t) => t.station === out!.station).length).toBe(2);
    void b;
  });
});

describe('the police and the blast', () => {
  it('a police car caught in a blast is destroyed; its roadblock goes with it, another car is sent, and a burnt-out wreck in the road is treated as debris', () => {
    const sim = town('police-a');
    const st = sim.police.stations[0];
    const { nodes, edges } = sim.growth.city.roads;
    const r = edges
      .map((e, edge) => ({ edge, x: (nodes[e.a].x + nodes[e.b].x) / 2, z: (nodes[e.a].z + nodes[e.b].z) / 2, len: Math.hypot(nodes[e.b].x - nodes[e.a].x, nodes[e.b].z - nodes[e.a].z) }))
      .filter((q) => q.len >= 70 && Math.hypot(q.x - st.x, q.z - st.z) > 90)
      .sort((p, q) => Math.hypot(p.x - st.x, p.z - st.z) - Math.hypot(q.x - st.x, q.z - st.z))[0];
    sim.collapses.rubble.push({ id: 90000, x: r.x, z: r.z, r: 4, h: 2, color: 0x888888, age: 0, fade: 1 });
    sim.collapses.version++;
    run(sim, 120);
    const block = sim.police.roadblocks[0];
    expect(block).toBeDefined();
    const car = sim.police.cars.find((c) => c.id === block.car)!;
    const lostBefore = sim.police.cars.length;
    expect(sim.police.blast(rocket(car.x, car.z + 1, 16, 1), flat)).toBe(1);
    expect(sim.police.cars.length).toBe(lostBefore - 1);
    expect(sim.police.roadblocks.length).toBe(0);
    expect(sim.wrecks.list.some((w) => w.look.kind === 'police')).toBe(true);
    // the call is answered again
    let again = false;
    run(sim, 90, () => {
      if (sim.police.roadblocks.length > 0 && sim.police.roadblocks[0].car !== block.car) again = true;
    });
    expect(again).toBe(true);
    run(sim, POLICE_RESTOCK + 10);
    expect(sim.police.cars.filter((c) => c.station === car.station).length).toBe(2);

    // a burnt-out hulk lying in a road makes an incident of its own
    const sim2 = town('police-b');
    const st2 = sim2.police.stations[0];
    const e2 = sim2.growth.city.roads.edges
      .map((e, edge) => ({ edge, x: (sim2.growth.city.roads.nodes[e.a].x + sim2.growth.city.roads.nodes[e.b].x) / 2, z: (sim2.growth.city.roads.nodes[e.a].z + sim2.growth.city.roads.nodes[e.b].z) / 2, len: Math.hypot(sim2.growth.city.roads.nodes[e.b].x - sim2.growth.city.roads.nodes[e.a].x, sim2.growth.city.roads.nodes[e.b].z - sim2.growth.city.roads.nodes[e.a].z) }))
      .filter((q) => q.len >= 70 && Math.hypot(q.x - st2.x, q.z - st2.z) > 90)[0];
    const w = sim2.wrecks.launch({ kind: 'bus', color: 0x2244aa }, e2.x, 0, e2.z, 0, still, still, 0, { fuse: 0 });
    w.burnt = true;
    for (let t = 0; t < 5; t += 0.1) sim2.wrecks.step(0.1, flat);
    run(sim2, 3);
    expect([...sim2.police.incidents.values()].some((i) => i.kind === 'debris' && i.edge === e2.edge)).toBe(true);
  });
});

describe('people in a blast', () => {
  it('each reacts differently: the nearest are flung with their own spin, flail and weight (some killed, bleeding), the middle ones are knocked down, the far ones stagger, duck, crawl or run', () => {
    const sim = town('react');
    const out = sim.npcs.npcs.map((n) => ({ n, w: sim.npcs.whereabouts(n) })).filter((p) => p.w.outdoors);
    expect(out.length).toBeGreaterThan(30);
    const c = out[0].w;
    const reach = 400;
    sim.npcs.bodies.length = 0;
    sim.collapses.blastPeople(c.x, 0, c.z, reach, 3, 'killed by a rocket');
    const events = sim.npcs.bodies;
    expect(events.length).toBeGreaterThan(3);
    // every body event carries its own throw
    const thrown = events.filter((e) => e.spin && e.flail !== undefined && e.mass !== undefined);
    expect(thrown.length).toBe(events.length);
    expect(new Set(thrown.map((e) => e.flail!.toFixed(2))).size).toBeGreaterThan(30);
    expect(new Set(thrown.map((e) => Math.hypot(e.push.x, e.push.z).toFixed(1))).size).toBeGreaterThan(30);
    expect(new Set(thrown.map((e) => Math.round(e.mass!))).size).toBeGreaterThan(1);
    expect(thrown.some((e) => e.kind === 'dead')).toBe(true);
    expect(thrown.some((e) => e.kind === 'knocked')).toBe(true);
    expect(thrown.every((e) => (e.wound ?? 0) > 0)).toBe(true);
    // limbs are torn off only some of those killed, and only the very close; the ones knocked down keep theirs
    const torn = events.filter((e) => e.sever);
    expect(torn.length).toBeGreaterThan(0);
    expect(torn.every((e) => e.kind === 'dead')).toBe(true);
    expect(new Set(torn.map((e) => e.sever)).size).toBeGreaterThan(1);
    expect(events.filter((e) => e.kind === 'knocked').every((e) => !e.sever)).toBe(true);
    // the nearer they were, the farther they were sent
    const dist = (e: (typeof events)[number]) => Math.hypot(e.x - c.x, e.z - c.z);
    const sorted = [...events].sort((a, b) => dist(a) - dist(b));
    const half = Math.floor(sorted.length / 2);
    const mean = (l: typeof events) => l.reduce((t, e) => t + Math.hypot(e.push.x, e.push.z), 0) / Math.max(1, l.length);
    expect(mean(sorted.slice(0, half))).toBeGreaterThan(mean(sorted.slice(half)));
    // those too far to be thrown take it standing: a mix of ducking, staggering, crawling and running
    const modes = new Set([...sim.collapses.fleeing.values()].map((f) => f.mode));
    expect(modes.size).toBeGreaterThanOrEqual(2);
    expect(new Set(sim.npcs.stance.values()).size).toBeGreaterThanOrEqual(1);
    // and a clean miss does nothing
    sim.npcs.bodies.length = 0;
    sim.collapses.blastPeople(c.x + 5000, 0, c.z, 30, 1, 'killed by a rocket');
    expect(sim.npcs.bodies.length).toBe(0);
  });

  it('blood stains clothes more the worse the hurt', () => {
    const sim = town('react');
    const [a, b] = sim.npcs.npcs;
    const shirt = a.outfit.shirt;
    sim.npcs.stain(a.id, 0.2);
    const light = a.outfit.shirt;
    sim.npcs.stain(b.id, 1);
    expect(light).not.toBe(shirt);
    const red = (hex: string) => parseInt(hex.slice(1, 3), 16) - parseInt(hex.slice(3, 5), 16);
    expect(red(b.outfit.shirt)).toBeGreaterThan(red(light) - 1);
    expect(b.outfit.shirt).not.toBe(shirt);
  });
});
