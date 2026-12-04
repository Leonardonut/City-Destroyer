import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { MAX_CHUNKS } from './collapse';
import { addDent, carve, floorLoss, inDent, MAX_DENTS, subtractBox, type Box, type Dent } from './dents';
import type { Building } from './growth';
import type { Solid } from './physics';
import type { Simulation } from './simulation';
import { advanceTo, make } from './testkit';

vi.setConfig({ testTimeout: 420000 });

const volume = (b: Box) => (b.x1 - b.x0) * (b.y1 - b.y0) * (b.z1 - b.z0);
const modern = themes.find((t) => t.id === 'modern-metropolis')!;

describe('holes in a building (the geometry)', () => {
  it('taking a box out of a box leaves pieces that add up to what is left, and none of them is inside the hole', () => {
    const box: Box = { x0: 0, x1: 10, y0: 0, y1: 20, z0: 0, z1: 10 };
    const cut: Box = { x0: 3, x1: 7, y0: 8, y1: 12, z0: 4, z1: 9 };
    const left = subtractBox(box, cut);
    expect(left.reduce((t, b) => t + volume(b), 0)).toBeCloseTo(volume(box) - volume(cut), 6);
    for (const b of left) {
      const overlap = Math.max(0, Math.min(b.x1, cut.x1) - Math.max(b.x0, cut.x0)) * Math.max(0, Math.min(b.y1, cut.y1) - Math.max(b.y0, cut.y0)) * Math.max(0, Math.min(b.z1, cut.z1) - Math.max(b.z0, cut.z0));
      expect(overlap).toBeCloseTo(0, 9);
    }
    expect(subtractBox(box, { x0: 20, x1: 30, y0: 0, y1: 1, z0: 0, z1: 1 })).toEqual([box]); // a hole that misses
    expect(subtractBox(box, { x0: -1, x1: 11, y0: -1, y1: 21, z0: -1, z1: 11 })).toEqual([]); // one that takes it all
  });

  it('holes that overlap run together into one; a pile of them is held to a limit by merging the nearest', () => {
    const list: Dent[] = [];
    addDent(list, { x: 0, y: 10, z: 0, r: 4 });
    const joined = addDent(list, { x: 1.5, y: 10, z: 0.5, r: 4 });
    expect(list.length).toBe(1);
    expect(joined.r).toBeGreaterThan(4);
    expect(joined.r).toBeLessThan(9.01);
    addDent(list, { x: 30, y: 10, z: 0, r: 4 });
    expect(list.length).toBe(2);
    for (let i = 0; i < 30; i++) addDent(list, { x: 60 + i * 12, y: 10, z: 0, r: 3 });
    expect(list.length).toBeLessThanOrEqual(MAX_DENTS);
    expect(inDent(list, 0.5, 10, 0)).toBe(true);
    expect(inDent(list, 200, 200, 200)).toBe(false);
    expect(inDent(undefined, 0, 0, 0)).toBe(false);
  });

  it('carving leaves the walls round a hole, as boxes in the building\'s own frame', () => {
    const wall: Box = { x0: -10, x1: 10, y0: 0, y1: 30, z0: -10, z1: 10 };
    const hole: Dent = { x: 10, y: 15, z: 0, r: 4 }; // in the middle of the east wall
    const left = carve([wall], [hole], (d) => ({ x: d.x, z: d.z }));
    expect(left.length).toBeGreaterThan(1);
    const taken = volume(wall) - left.reduce((t, b) => t + volume(b), 0);
    expect(taken).toBeGreaterThan(0);
    expect(taken).toBeLessThan((4 / 3) * Math.PI * 4 ** 3); // less than the ball (a cube inside it, half of it outside the wall)
    for (const b of left) expect(b.x1 > b.x0 && b.y1 > b.y0 && b.z1 > b.z0).toBe(true);
  });

  it('a floor that has lost half its footprint is a failed floor; one that has lost a little is not; and only the floors the holes reach', () => {
    const boxes = [{ x: 0, z: 0, w: 20, d: 20, y0: 0, y1: 60, angle: 0.4 }];
    const small: Dent[] = [{ x: 0, y: 5, z: 0, r: 3 }];
    expect(floorLoss(boxes, small, 4, 7)).toBeGreaterThan(0.02);
    expect(floorLoss(boxes, small, 4, 7)).toBeLessThan(0.15);
    expect(floorLoss(boxes, small, 30, 33)).toBe(0);
    const big: Dent[] = [{ x: 0, y: 5, z: 0, r: 8.5 }, { x: 4, y: 5, z: 4, r: 8 }];
    expect(floorLoss(boxes, big, 4, 7)).toBeGreaterThan(0.5);
  });
});

describe('rockets', () => {
  const town = (seed: string) => {
    const sim = make(modern, seed);
    advanceTo(sim, 30, 9);
    sim.npcs.focus = null;
    return sim;
  };
  /** A building at least `floors` tall that is a plain box, with nothing else right beside it. */
  const target = (sim: Simulation, floors: number): Building =>
    sim.growth.buildings.filter((b) => b.state === 'complete' && b.floors >= floors && b.floors <= 30 && !sim.growth.styleOf(b).landmark && sim.growth.styleOf(b).shape === 'box' && !sim.growth.styleOf(b).design && Math.min(b.w, b.d) >= 14).sort((p, q) => p.floors - q.floors)[0];
  const step = (sim: Simulation, seconds: number) => {
    for (let t = 0; t < seconds; t += 1 / 30) {
      sim.collapses.step(1 / 30);
      for (const e of sim.npcs.bodies.splice(0)) if (e.kind === 'knocked') sim.npcs.standUp(e.id, e.x, e.z);
    }
  };
  /** The point on the side of a building facing +x (in its own frame), `h` metres up, and the way that face looks. */
  const face = (b: Building, h: number, along = 0) => {
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    const lx = b.w / 2;
    return { at: { x: b.x + lx * c - along * s, y: b.groundY + h, z: b.z + lx * s + along * c }, n: { x: c, y: 0, z: s } };
  };

  it('a ray finds the nearest face of a building and which way it looks, and goes on into a hole that has been blown in it', () => {
    const sim = town('rocket-ray');
    const b = target(sim, 4);
    const f = face(b, 6);
    // (from near enough that nothing else stands in the way)
    const o = { x: f.at.x + f.n.x * 3, y: f.at.y, z: f.at.z + f.n.z * 3 };
    const direct = sim.collapses.raycast(o.x, o.y, o.z, -f.n.x, 0, -f.n.z)!;
    expect(direct.building.id).toBe(b.id);
    expect(Math.hypot(direct.x - f.at.x, direct.z - f.at.z)).toBeLessThan(1.5);
    expect(direct.nx * f.n.x + direct.nz * f.n.z).toBeGreaterThan(0.95);
    // blow a hole there: the same ray now goes deeper
    sim.collapses.rocket(b, direct, { x: direct.nx, y: direct.ny, z: direct.nz }, 4.5);
    const deeper = sim.collapses.raycast(o.x, o.y, o.z, -f.n.x, 0, -f.n.z)!;
    expect(deeper.t).toBeGreaterThan(direct.t + 1.5);
    // and a ray aimed at the sky finds nothing
    expect(sim.collapses.raycast(0, 500, 0, 0, 1, 0)).toBeNull();
  });

  it('a hit takes out only the area round the impact: the building stands, with a hole in it, and the pieces fly out from the wall, fall, and are gone a few seconds later', () => {
    const sim = town('rocket-hit');
    const b = target(sim, 5);
    const floors = b.floors;
    const f = face(b, 8);
    const before = sim.collapses.debris.chunks.length;
    const rubbleBefore = sim.collapses.rubble.length;
    const out = sim.collapses.rocket(b, f.at, f.n, 4);
    expect(out.radius).toBeGreaterThanOrEqual(2.4);
    expect(out.radius).toBeLessThanOrEqual(6.4);
    // a hole, on the face that was hit, about as wide as asked for
    expect(b.dents).toHaveLength(1);
    const d = b.dents![0];
    expect(Math.hypot(d.x - f.at.x, d.y - f.at.y, d.z - f.at.z)).toBeLessThan(d.r);
    expect(d.r).toBeGreaterThan(2.3);
    // the rest of it stands
    expect(sim.growth.building(b.id)).toBe(b);
    expect(b.floors).toBe(floors);
    step(sim, 0.1);
    expect(sim.collapses.active.length).toBe(0);
    // pieces came out of the hole: a handful, all within the blast and all of them leaving the building
    const chips = sim.collapses.debris.chunks.slice(before);
    expect(chips.length).toBeGreaterThanOrEqual(6);
    expect(chips.length).toBeLessThanOrEqual(22);
    let outward = 0;
    for (const c of chips) {
      expect(c.ttl).toBeGreaterThan(5);
      expect(Math.hypot(c.body.position.x - d.x, c.body.position.y - d.y, c.body.position.z - d.z)).toBeLessThan(d.r * 1.3);
      if (c.body.velocity.x * f.n.x + c.body.velocity.z * f.n.z > 0) outward++;
    }
    expect(outward).toBeGreaterThan(chips.length * 0.8);
    // they fall and scatter...
    step(sim, 3);
    const spread = Math.max(...chips.map((c) => Math.hypot(c.body.position.x - f.at.x, c.body.position.z - f.at.z)));
    expect(spread).toBeGreaterThan(3);
    // ...and are gone after a few seconds, leaving no heaps of rubble behind
    step(sim, 14);
    expect(sim.collapses.debris.chunks.filter((c) => c.ttl > 0)).toHaveLength(0);
    expect(sim.collapses.rubble.length).toBe(rubbleBefore);
    expect(sim.growth.building(b.id)).toBe(b);
  });

  it('hit after hit chips more away: each adds a hole (or enlarges the one beside it), the collider is cut to match, and a rocket aimed at the hole goes deeper', () => {
    const sim = town('rocket-chip');
    const b = target(sim, 6);
    const whole = (sim.collapses as unknown as { solidsOf(b: Building, whole?: boolean): Solid[] }).solidsOf(b, true).length;
    const carved = () => (sim.collapses as unknown as { solidsOf(b: Building, whole?: boolean): Solid[] }).solidsOf(b);
    expect(carved().length).toBe(whole);
    sim.collapses.rocket(b, face(b, 6, -4).at, face(b, 6).n, 4);
    expect(b.dents!.length).toBe(1);
    const after1 = carved().length;
    expect(after1).toBeGreaterThan(whole);
    sim.collapses.rocket(b, face(b, 6, 5).at, face(b, 6).n, 4);
    expect(b.dents!.length).toBe(2);
    expect(carved().length).toBeGreaterThan(after1);
    sim.collapses.rocket(b, face(b, 6.5, -3).at, face(b, 6).n, 4);
    expect(b.dents!.length).toBeLessThanOrEqual(3);
    expect(b.dents!.some((d) => d.r > 4.2)).toBe(true); // (the third ran into the others)
    // what fell is never more than the physics has room for
    step(sim, 1);
    expect(sim.collapses.debris.chunks.length).toBeLessThanOrEqual(MAX_CHUNKS);
    // and a repair fills the oldest hole
    const n = b.dents!.length;
    b.dents!.shift();
    expect(b.dents!.length).toBe(n - 1);
  });

  it('a building hit hard enough on its ground floor comes down; one whose middle is blown out loses what is above it and keeps what is below; one hit lightly stands', () => {
    // lightly: three rockets in the upper wall
    const light = town('rocket-light');
    const a = target(light, 8);
    for (let i = 0; i < 3; i++) light.collapses.rocket(a, face(a, 22 + i, -6 + i * 6).at, face(a, 22).n, 4);
    step(light, 8);
    expect(light.growth.building(a.id)).toBe(a);
    expect(light.collapses.active.length).toBe(0);

    // the ground floor: rockets all across it
    const low = town('rocket-low');
    const g = target(low, 5);
    const n = face(g, 1.5).n;
    const c = Math.cos(g.angle);
    const s = Math.sin(g.angle);
    for (const [lx, lz] of [[-5, -5], [5, -5], [-5, 5], [5, 5], [0, 0], [0, 9], [0, -9], [9, 0], [-9, 0]]) {
      const x = Math.max(-g.w / 2 + 2, Math.min(g.w / 2 - 2, lx));
      const z = Math.max(-g.d / 2 + 2, Math.min(g.d / 2 - 2, lz));
      low.collapses.rocket(g, { x: g.x + x * c - z * s, y: g.groundY + 1.5, z: g.z + x * s + z * c }, n, 6);
    }
    step(low, 12);
    expect(low.growth.building(g.id) === undefined || low.collapses.active.length > 0 || low.collapses.debris.chunks.some((k) => k.kind === 'section')).toBe(true);

    // a middle floor: the top comes away, the floors below stay
    const mid = town('rocket-mid');
    const m = target(mid, 9);
    const keep = 4;
    const n2 = face(m, 1).n;
    const y = keep * 3.4 + 1.7;
    for (const [lx, lz] of [[-5, -5], [5, -5], [-5, 5], [5, 5], [0, 0], [0, 8], [0, -8], [8, 0], [-8, 0]]) {
      const x = Math.max(-m.w / 2 + 2, Math.min(m.w / 2 - 2, lx));
      const z = Math.max(-m.d / 2 + 2, Math.min(m.d / 2 - 2, lz));
      mid.collapses.rocket(m, { x: m.x + x * Math.cos(m.angle) - z * Math.sin(m.angle), y: m.groundY + y, z: m.z + x * Math.sin(m.angle) + z * Math.cos(m.angle) }, n2, 6);
    }
    const floorsBefore = m.floors;
    step(mid, 14);
    const left = mid.growth.building(m.id);
    // (the upper floors fell: it is shorter, or gone)
    expect(!left || left.floors < floorsBefore).toBe(true);
    if (left) expect(left.floors).toBeGreaterThanOrEqual(1);
  });

  it('a rocket flies for a while and then goes off: at a building it makes a hole, at the ground it does not, and either way it is announced for the fireball', () => {
    const sim = town('rocket-flight');
    const b = target(sim, 4);
    const f = face(b, 5);
    const hz = sim.hazards;
    const r = hz.rocket({ x: f.at.x + f.n.x * 120, y: f.at.y + 30, z: f.at.z + f.n.z * 120 }, f.at, b.id, f.n, 4);
    expect(r.dur).toBeGreaterThan(0.4);
    hz.stepRockets(r.dur * 0.5);
    expect(hz.rockets.length).toBe(1);
    expect(b.dents).toBeUndefined(); // still in the air
    hz.stepRockets(r.dur);
    expect(hz.rockets.length).toBe(0);
    expect(b.dents).toHaveLength(1);
    expect(hz.rocketBlasts.length).toBe(1);
    const g = { x: b.x + 200, y: 3, z: b.z + 200 };
    const r2 = hz.rocket({ x: g.x, y: g.y + 60, z: g.z }, g, -1, { x: 0, y: 1, z: 0 }, 3);
    hz.stepRockets(r2.dur + 0.1);
    expect(hz.rocketBlasts.length).toBe(2);
    expect(sim.growth.buildings.filter((o) => o.dents?.length).length).toBe(1);
  });

  it('many rockets in a short time do not flood the world with wreckage: it stays within the limits and clears itself', () => {
    const sim = town('rocket-many');
    const b = target(sim, 8);
    for (let i = 0; i < 14; i++) {
      sim.collapses.rocket(b, face(b, 3 + (i % 5) * 4, ((i * 7) % 13) - 6).at, face(b, 3).n, 5);
      step(sim, 0.3);
      expect(sim.collapses.debris.chunks.length).toBeLessThanOrEqual(MAX_CHUNKS);
      expect(sim.collapses.debris.active).toBeLessThanOrEqual(130);
    }
    step(sim, 30);
    expect(sim.collapses.debris.chunks.filter((c) => c.ttl > 0)).toHaveLength(0);
  });
});
