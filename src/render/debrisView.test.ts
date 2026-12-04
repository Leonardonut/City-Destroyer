import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Collapses, Effect } from '../sim/collapse';
import type { Ground } from '../sim/ground';
import { BITS, DebrisView } from './debrisView';

const ground = { y: (x: number) => 0.2 + 0.1 * Math.sin(x * 0.1) } as unknown as Ground;
const world = (effects: Effect[]) => ({ effects, debris: { chunks: [] }, rubble: [] }) as unknown as Collapses;
const view = () => new DebrisView(() => new THREE.MeshStandardMaterial());
const burst: Effect = { kind: 'debris', x: 0, y: 3, z: 0, size: 12, power: 1, color: 0xb0603a };

/** How many instances of the loose bits are drawn right now, over all the shapes. */
const drawn = (v: DebrisView) => v.group.children.filter((m): m is THREE.InstancedMesh => m instanceof THREE.InstancedMesh).slice(4).reduce((n, m) => n + m.count, 0);

describe('collapse debris view', () => {
  it('a burst throws out many varied bits that fall, bounce and settle on the ground, then vanish after a few seconds', () => {
    const v = view();
    const fx = [burst];
    const w = world(fx);
    v.sync(w, ground, 1 / 60);
    const n = v.looseBits;
    expect(n).toBeGreaterThan(40);
    expect(drawn(v)).toBe(n);
    // the pieces are not alike: several shapes, and sizes that differ
    const shapes = v.group.children.slice(4).filter((m) => (m as THREE.InstancedMesh).count > 0).length;
    expect(shapes).toBeGreaterThanOrEqual(4);
    let high = 0;
    let bounced = 0;
    let lastVy = 0;
    const bits = (v as unknown as { bits: { x: number; y: number; z: number; vy: number; gy: number }[] }).bits;
    for (let t = 0; t < 2.5; t += 1 / 60) {
      v.sync(w, ground, 1 / 60);
      for (const b of bits) {
        high = Math.max(high, b.y);
        expect(Number.isFinite(b.x + b.y + b.z)).toBe(true);
        expect(b.y).toBeGreaterThan(ground.y(b.x, b.z) - 0.05); // (never through the ground)
      }
      const vy = bits[0]?.vy ?? 0;
      if (lastVy < -1.5 && vy > 0.2) bounced++;
      lastVy = vy;
    }
    expect(high).toBeGreaterThan(5); // thrown well up
    expect(bounced + bits.filter((b) => b.vy > 0.2).length).toBeGreaterThan(0);
    // and a few seconds after landing they are gone, so the frame rate stays smooth
    for (let t = 0; t < 14; t += 1 / 60) v.sync(w, ground, 1 / 60);
    expect(v.looseBits).toBe(0);
    expect(drawn(v)).toBe(0);
  });

  it('a cloud effect makes a ring of dust at the foot that rolls outwards, grows, and thins out', () => {
    const v = view();
    const w = world([{ kind: 'cloud', x: 0, y: 0, z: 0, size: 30, power: 1 }]);
    v.sync(w, ground, 1 / 60);
    const puffs = (v as unknown as { puffs: { x: number; z: number; y: number }[] }).puffs;
    expect(puffs.length).toBeGreaterThan(25);
    const r0 = Math.max(...puffs.map((p) => Math.hypot(p.x, p.z)));
    for (let t = 0; t < 2; t += 1 / 60) v.sync(w, ground, 1 / 60);
    const r1 = Math.max(...puffs.map((p) => Math.hypot(p.x, p.z)));
    expect(r1).toBeGreaterThan(r0 + 8); // it spreads
    for (let t = 0; t < 24; t += 1 / 60) v.sync(w, ground, 1 / 60); // (dust lingers and fades slowly now: it is never cut off, so it takes a while)
    expect(puffs.length).toBe(0); // and is gone
  });

  it('hands heavy crashes on for their sound and draws nothing for them, and a glass spray still sprays glass', () => {
    const v = view();
    const fx: Effect[] = [{ kind: 'crash', x: 5, y: 2, z: 5, size: 1, power: 0.9 }, { kind: 'glass', x: 0, y: 5, z: 0, size: 8, power: 0.8 }];
    v.sync(world(fx), ground, 1 / 60);
    expect(v.crashes.length).toBe(1);
    expect(v.crashes[0].power).toBe(0.9);
    expect(fx.length).toBe(0); // (all drained)
    const shards = (v as unknown as { shards: unknown[] }).shards;
    const puffs = (v as unknown as { puffs: unknown[] }).puffs;
    expect(shards.length).toBeGreaterThan(0);
    expect(puffs.length).toBe(0);
    expect(v.crashes.splice(0).length).toBe(1);
  });

  it('never holds more bits than its cap, however many bursts come', () => {
    const v = view();
    const w = world(Array.from({ length: 40 }, () => ({ ...burst, size: 30 })));
    v.sync(w, ground, 1 / 60);
    expect(v.looseBits).toBeLessThanOrEqual(BITS);
    expect(drawn(v)).toBeLessThanOrEqual(BITS);
    expect(v.looseBits).toBeGreaterThan(1100); // (a blast can throw a great many)
  });

  it('the fragments of a broken piece are many, small and jagged, and carry on with the motion of the piece', () => {
    const v = view();
    const w = world([{ kind: 'frags', x: 0, y: 3, z: 0, size: 3, power: 0.6, color: 0xb0603a, count: 80, vx: 14, vy: 0, vz: -6 }]);
    v.sync(w, ground, 1 / 60);
    const bits = (v as unknown as { bits: { vx: number; vz: number; sx: number; sy: number; sz: number; shape: number }[] }).bits;
    expect(bits.length).toBe(80);
    expect(bits.reduce((t, b) => t + b.vx, 0) / bits.length).toBeGreaterThan(6); // (swept along with it)
    expect(bits.reduce((t, b) => t + b.vz, 0) / bits.length).toBeLessThan(-1);
    expect(Math.max(...bits.map((b) => Math.max(b.sx, b.sy, b.sz)))).toBeLessThan(1.4); // (small)
    expect(new Set(bits.map((b) => b.shape)).size).toBeGreaterThan(5); // (many different shapes: the jagged ones differ from each other)
  });
});
