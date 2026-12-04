import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { advanceTo, make } from './testkit';

vi.setConfig({ testTimeout: 240000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

describe('a meteor and the cars', () => {
  it('announces where it landed and how big the blast was, once, for the cars to be thrown by', () => {
    const sim = make(modern, 'meteor-cars');
    advanceTo(sim, 12, 12);
    const c = sim.growth.city.center;
    expect(sim.hazards.strikes.length).toBe(0);
    sim.hazards.meteor(c.x + 40, c.z);
    sim.hazards.step(1);
    expect(sim.hazards.strikes.length).toBe(0); // (still falling)
    sim.hazards.step(2);
    expect(sim.hazards.strikes).toHaveLength(1);
    expect(sim.hazards.strikes[0]).toMatchObject({ x: c.x + 40, z: c.z });
    expect(sim.hazards.strikes[0].radius).toBeGreaterThan(10);
    sim.hazards.strikes.length = 0;
    sim.hazards.step(5);
    expect(sim.hazards.strikes.length).toBe(0); // (one meteor, one strike)
  });

  it('knows where the buildings are, so that something thrown against one can bounce off it', () => {
    const sim = make(modern, 'meteor-walls');
    advanceTo(sim, 12, 12);
    const b = sim.growth.buildings.find((x) => x.state === 'complete' && x.floors >= 4)!;
    expect(sim.wallAt(b.x, b.groundY + 5, b.z)).not.toBeNull(); // inside
    const above = sim.wallAt(b.x, b.groundY + 5 + b.floors * modern.buildings.floorHeight + 20, b.z);
    expect(above).toBeNull(); // (flying over the roof)
    expect(sim.wallAt(b.x + 5000, 5, b.z)).toBeNull();
    const out = sim.wallAt(b.x + 0.3, b.groundY + 2, b.z);
    expect(out && Math.hypot(out.nx, out.nz)).toBeCloseTo(1, 5);
  });
});
