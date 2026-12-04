import { describe, expect, it } from 'vitest';
import { MAX_WRECKS, WRECK_LIFE, Wrecks } from './wrecks';

const look = { kind: 'sedan' as const, color: 0x2f56a0 };
const flat = () => 2;
const hill = (x: number) => 2 + 0.05 * x;

describe('vehicles thrown by a blast', () => {
  it('fly in an arc, land, bounce, slide and come to rest on the ground with a face down, never through it', () => {
    const w = new Wrecks();
    const car = w.launch(look, 0, 2, 0, 0.7, { x: 30, y: 18, z: -8 }, { x: 2, y: 1, z: 3 });
    let top = 0;
    let bounced = 0;
    let lastVy = 0;
    for (let t = 0; t < 14; t += 1 / 60) {
      w.step(1 / 60, hill);
      top = Math.max(top, car.y);
      if (lastVy < -2 && car.vy > 0) bounced++;
      lastVy = car.vy;
      expect(Number.isFinite(car.x + car.y + car.z)).toBe(true);
      expect(car.y - Wrecks.low(car)).toBeGreaterThanOrEqual(hill(car.x) - 1e-6); // (never through the ground)
    }
    expect(top).toBeGreaterThan(10); // thrown well up
    expect(bounced).toBeGreaterThan(0);
    expect(car.x).toBeGreaterThan(40); // and carried a long way
    expect(Math.hypot(car.vx, car.vz)).toBeLessThan(0.5);
    // at rest: one of its faces is flat on the ground (wheels, roof or a side)
    const q = car.q;
    const up = [
      Math.abs(2 * (q.x * q.y + q.w * q.z)),
      Math.abs(1 - 2 * (q.x * q.x + q.z * q.z)),
      Math.abs(2 * (q.y * q.z - q.w * q.x)),
    ];
    expect(Math.max(...up)).toBeGreaterThan(0.97);
  });

  it('runs into a building and bounces off it instead of passing through, and burns for as long as it was set alight for', () => {
    const w = new Wrecks();
    const car = w.launch(look, 0, 2, 0, 0, { x: 40, y: 6, z: 3 }, { x: 0, y: 0, z: 0 }, 12);
    const wall = (x: number) => (x > 20 ? { nx: -1, nz: 0 } : null);
    let farthest = 0;
    for (let t = 0; t < 8; t += 1 / 60) {
      w.step(1 / 60, flat, wall);
      farthest = Math.max(farthest, car.x);
    }
    expect(farthest).toBeLessThanOrEqual(20.01);
    expect(car.x).toBeLessThan(20); // (and it came back off the wall)
    expect(car.burn).toBeCloseTo(4, 0);
    for (let t = 0; t < 6; t += 1) w.step(1, flat, wall);
    expect(car.burn).toBe(0);
  });

  it('lies where it came down for a long time, then shrinks away; only so many are kept', () => {
    const w = new Wrecks();
    w.launch(look, 0, 2, 0, 0, { x: 5, y: 3, z: 0 }, { x: 0, y: 0, z: 0 });
    for (let t = 0; t < 10; t += 0.1) w.step(0.1, flat);
    expect(w.list.length).toBe(1);
    expect(w.list[0].fade).toBe(1);
    for (let t = 0; t < WRECK_LIFE - 20; t += 1) w.step(1, flat);
    expect(w.list.length).toBe(1);
    expect(w.list[0].fade).toBe(1);
    for (let t = 0; t < 40; t += 1) w.step(1, flat);
    expect(w.list.length).toBe(0);
    for (let i = 0; i < MAX_WRECKS + 30; i++) w.launch(look, i, 2, 0, 0, { x: 0, y: 5, z: 0 }, { x: 0, y: 0, z: 0 });
    expect(w.list.length).toBe(MAX_WRECKS);
  });
});
