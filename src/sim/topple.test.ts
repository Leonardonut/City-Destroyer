import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { DebrisWorld, yawQuat } from './debris';
import type { Building } from './growth';
import type { Solid } from './physics';
import type { Simulation } from './simulation';
import { advanceTo, make } from './testkit';

vi.setConfig({ testTimeout: 420000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;
const town = (seed: string) => {
  const sim = make(modern, seed);
  advanceTo(sim, 30, 9);
  return sim;
};
const play = (sim: Simulation, seconds: number, dt = 1 / 30) => {
  for (let t = 0; t < seconds; t += dt) {
    sim.collapses.step(dt);
    for (const e of sim.npcs.bodies.splice(0)) if (e.kind === 'knocked') sim.npcs.standUp(e.id, e.x, e.z);
  }
};
/** The private bits of the collapse system that the test reaches into. */
type Inside = { solidsOf(b: Building): Solid[]; refreshSolids(): void };

describe('buildings that fall onto other buildings', () => {
  it('a tower that topples onto a neighbour stops against it, damages it, shakes the ground and is heard, and nothing ends up inside it', () => {
    const sim = town('topple-neighbour');
    const tall = sim.growth.buildings.filter((x) => x.state === 'complete' && x.floors >= 12 && x.floors <= 40 && !sim.growth.styleOf(x).landmark && sim.growth.styleOf(x).shape !== 'park').sort((p, q) => q.floors - p.floors)[0];
    const other = sim.growth.buildings.find((x) => x !== tall && x.state === 'complete' && x.floors >= 3 && !sim.growth.styleOf(x).landmark && sim.growth.styleOf(x).shape !== 'park' && Math.hypot(x.x - tall.x, x.z - tall.z) > 150)!;
    sim.npcs.focus = { x: tall.x, z: tall.z, radius: 300 };
    expect(sim.collapses.begin(tall, { style: 'topple', cause: 'test' })).toBe('topple');
    const col = sim.collapses.active[0];
    const t = col.topple!;
    expect(t).not.toBeNull();
    // put a real, tall building in the way of the fall, a third of the way along it
    const inside = sim.collapses as unknown as Inside;
    other.floors = other.targetFloors = 30;
    other.w = 22;
    other.d = 22;
    other.angle = 0;
    other.x = t.hx + t.dx * t.height * 0.3;
    other.z = t.hz + t.dz * t.height * 0.3;
    other.groundY = tall.groundY;
    other.baseY = tall.baseY;
    sim.growth.touch();
    t.solids = inside.solidsOf(other);
    expect(t.solids.length).toBeGreaterThan(0);
    const id = other.id;
    const before = other.condition;
    const crashes = () => sim.collapses.effects.filter((e) => e.kind === 'crash' && Math.hypot(e.x - other.x, e.z - other.z) < 60).length;
    const crashed = crashes();
    play(sim, 10);
    // it stopped turning short of where it would have broken up by itself, against the neighbour
    expect(col.topple).toBeNull();
    expect(t.theta).toBeLessThan(t.breakAt);
    expect(crashes()).toBeGreaterThan(crashed);
    expect(sim.collapses.shakes.length).toBeGreaterThan(0);
    // the neighbour was hurt (and, if the blow was hard enough, has come down in its turn)
    const now = sim.growth.building(id);
    expect(!now || now.condition < before || (sim.collapses.damage.get(id) ?? 0) > 0).toBe(true);
    play(sim, 25);
    // nothing of the fallen tower lies deep inside the neighbour's body
    if (sim.growth.building(id)) {
      const boxes = inside.solidsOf(other);
      const deep = sim.collapses.debris.chunks.filter((c) => {
        const p = c.body.position;
        return c.kind !== 'furniture' && boxes.some((s) => {
          const dx = p.x - s.x;
          const dz = p.z - s.z;
          const ca = Math.cos(s.angle);
          const sa = Math.sin(s.angle);
          return Math.abs(dx * ca + dz * sa) < s.w / 2 - 1.5 && Math.abs(-dx * sa + dz * ca) < s.d / 2 - 1.5 && p.y > s.y0 + 1.5 && p.y < s.y1 - 1.5;
        });
      });
      expect(deep.length).toBe(0);
    }
  });

  it('a tower with nothing in its way still falls all the way and breaks up by itself', () => {
    const sim = town('topple-clear');
    const tall = sim.growth.buildings.filter((x) => x.state === 'complete' && x.floors >= 12 && !sim.growth.styleOf(x).landmark && sim.growth.styleOf(x).shape !== 'park').sort((p, q) => q.floors - p.floors)[1];
    sim.npcs.focus = { x: tall.x, z: tall.z, radius: 300 };
    sim.collapses.begin(tall, { style: 'topple', cause: 'test' });
    const col = sim.collapses.active[0];
    const t = col.topple!;
    t.solids = [];
    play(sim, 12);
    expect(col.topple).toBeNull();
    expect(t.theta).toBeGreaterThanOrEqual(t.breakAt);
  });

  it('a building is solid where its body is: a tall block on a low podium leaves the air over the podium free', () => {
    const sim = town('topple-boxes');
    const inside = sim.collapses as unknown as Inside;
    const stepped = sim.growth.buildings.find((b) => inside.solidsOf(b).length > 1 && inside.solidsOf(b).some((s) => s.y1 - s.y0 < 8));
    expect(stepped).toBeDefined();
    const solids = inside.solidsOf(stepped!);
    const top = Math.max(...solids.map((s) => s.y1));
    const low = solids.filter((s) => s.y1 < top - 4);
    expect(low.length).toBeGreaterThan(0);
    // (the boxes sit on the building's own ground, and every one of them is within its footprint's reach)
    for (const s of solids) {
      expect(s.y1).toBeGreaterThan(s.y0);
      expect(Math.hypot(s.x - stepped!.x, s.z - stepped!.z)).toBeLessThan(Math.hypot(stepped!.w, stepped!.d));
    }
  });
});

describe('fast pieces do not pass through a building', () => {
  it('a thin panel thrown very hard at a thin wall is stopped by it, not carried through between two steps', () => {
    const w = new DebrisWorld(() => 0);
    // a wall 1.2 m thick; a 0.3 m panel coming at it at 150 m/s travels 2.5 m a step, twice the wall
    w.setSolids([{ id: 1, x: 0, z: 0, w: 1.2, d: 40, y0: 0, y1: 40, angle: 0 }]);
    const panel = w.add('wall', 0, { w: 0.3, h: 6, d: 8 }, { x: -6, y: 10, z: 0 }, yawQuat(0), { color: 0x888888, velocity: { x: 150, y: 0, z: 0 } });
    let through = false;
    for (let t = 0; t < 0.6; t += 1 / 60) {
      w.step(1 / 60);
      if (panel.body.position.x > 1.5) through = true;
      expect(Number.isFinite(panel.body.position.x)).toBe(true);
    }
    expect(through).toBe(false);
  });

  it('does not run the physics at all when nothing is falling', () => {
    const w = new DebrisWorld(() => 0);
    w.setSolids([{ id: 1, x: 0, z: 0, w: 10, d: 10, y0: 0, y1: 30, angle: 0 }]);
    const held = w.add('section', 0, { w: 8, h: 3, d: 8 }, { x: 30, y: 5, z: 0 }, yawQuat(0), { color: 0x888888, held: true });
    const before = held.body.position.y;
    for (let i = 0; i < 30; i++) w.step(1 / 30);
    expect(held.body.position.y).toBe(before);
    expect(w.active).toBe(1);
  });
});
