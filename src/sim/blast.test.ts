import { describe, expect, it } from 'vitest';
import { vehicleHit, MASS, BY_WEIGHT, type VehicleHit } from './blast';
import { LIMB, massOf, reactionTo, severed } from './reaction';
import { makeRng } from './rng';
import type { VehicleKind } from './vehicles';

const rocket = { radius: 16, power: 1 };
const speedOf = (h: VehicleHit) => Math.hypot(h.v.x, h.v.z);
const hit = (kind: VehicleKind, dist: number, seed = 1, blast = rocket) => vehicleHit(kind, dist, 0, 0, blast, makeRng(seed, 'blast').next.bind(makeRng(seed, 'blast')));

describe('what a blast does to a vehicle', () => {
  it('nothing outside its reach; the nearer, the harder; the lighter, the farther it is thrown', () => {
    expect(hit('sedan', 20).kind).toBe('none');
    const rnd = (seed: number) => makeRng(seed, 'x');
    const avg = (kind: VehicleKind, dist: number) => {
      let total = 0;
      for (let s = 0; s < 40; s++) {
        const r = rnd(s);
        total += speedOf(vehicleHit(kind, dist, 0, 0, rocket, () => r.next()));
      }
      return total / 40;
    };
    // nearer is harder
    expect(avg('sedan', 4)).toBeGreaterThan(avg('sedan', 9));
    // lighter is farther
    expect(avg('motorcycle', 7)).toBeGreaterThan(avg('hatchback', 7));
    expect(avg('hatchback', 7)).toBeGreaterThan(avg('suv', 7));
    expect(avg('suv', 7)).toBeGreaterThan(avg('bus', 7));
    expect(avg('bus', 7)).toBeGreaterThanOrEqual(avg('firetruck', 7));
    expect(MASS.firetruck).toBeGreaterThan(MASS.bus);
    expect(BY_WEIGHT[0]).toBe('firetruck');
  });

  it('a bus or a fire engine barely moves in a blast that throws a car, unless the blast is right on it', () => {
    for (const kind of ['bus', 'firetruck'] as const) {
      let thrown = 0;
      for (let s = 0; s < 40; s++) if (hit(kind, 8, s).kind === 'thrown') thrown++;
      expect(thrown).toBe(0);
    }
    let cars = 0;
    for (let s = 0; s < 40; s++) if (hit('sedan', 8, s).kind === 'thrown') cars++;
    expect(cars).toBeGreaterThan(20);
    // right on it: thrown and flipped, whatever it weighs
    for (const kind of ['bus', 'firetruck', 'police'] as const) {
      const h = hit(kind, 1.2, 3);
      expect(h.direct).toBe(true);
      expect(h.kind).toBe('thrown');
      expect(Math.hypot(h.spin.x, h.spin.y, h.spin.z)).toBeGreaterThan(1.5);
      expect(h.v.y).toBeGreaterThan(3);
    }
  });

  it('a hit takes parts off, harder hits more; a thrown vehicle is a wreck and may catch fire and blow up after a fuse', () => {
    let torn = 0;
    let fused = 0;
    let burned = 0;
    for (let s = 0; s < 80; s++) {
      const h = hit('sedan', 3, s);
      expect(h.kind).toBe('thrown');
      expect(h.damage).toBe(1);
      if (h.parts) torn++;
      if (h.burn > 0) burned++;
      if (h.fuse > 0) {
        fused++;
        expect(h.fuse).toBeGreaterThan(2);
        expect(h.fuse).toBeLessThan(10);
        expect(h.burn).toBeGreaterThan(0);
      }
    }
    expect(torn).toBeGreaterThan(60);
    expect(burned).toBeGreaterThan(25);
    expect(fused).toBeGreaterThan(15);
    // a shoved heavy vehicle is dented, not thrown
    const bus = hit('bus', 11, 2);
    expect(bus.kind === 'none' || bus.kind === 'shove').toBe(true);
  });
});

describe('dismemberment', () => {
  const count = (mask: number) => Object.values(LIMB).filter((b) => (mask & b) !== 0).length;
  const draw = (f: number, power: number, n = 400) =>
    Array.from({ length: n }, (_, i) => {
      const r = makeRng(i, 'sever');
      return severed(f, power, () => r.next());
    });

  it('only the very close lose limbs: nothing beyond 30% of the blast reach, and more and more toward the middle', () => {
    expect(draw(0.3, 1).every((m) => m === 0)).toBe(true);
    expect(draw(0.6, 3).every((m) => m === 0)).toBe(true);
    const share = (f: number) => draw(f, 1).filter((m) => m !== 0).length / 400;
    expect(share(0.25)).toBeLessThan(share(0.15));
    expect(share(0.15)).toBeLessThan(share(0.04));
    expect(share(0.02)).toBeGreaterThan(0.85);
    // a weak blast takes fewer than a strong one
    expect(draw(0.1, 0.2).filter((m) => m !== 0).length).toBeLessThan(draw(0.1, 1.5).filter((m) => m !== 0).length);
  });

  it('which limbs and how many are different every time (one to four, never twice the same limb)', () => {
    const list = draw(0.03, 1.2).filter((m) => m !== 0);
    expect(new Set(list).size).toBeGreaterThan(14);
    const sizes = new Set(list.map(count));
    expect([...sizes].every((n) => n >= 1 && n <= 4)).toBe(true);
    expect(sizes.size).toBeGreaterThanOrEqual(3);
    for (const key of Object.keys(LIMB) as (keyof typeof LIMB)[]) expect(list.some((m) => (m & LIMB[key]) !== 0)).toBe(true);
    // the head is the least likely to go
    const heads = list.filter((m) => (m & LIMB.head) !== 0).length;
    const legs = list.filter((m) => (m & LIMB.legL) !== 0).length;
    expect(heads).toBeLessThan(legs);
  });

  it('only a person the blast kills can lose limbs, and a lethal fling near the middle often does', () => {
    const rolls = Array.from({ length: 300 }, (_, i) => {
      const r = makeRng(i, 'person-sever');
      return reactionTo(0.04, 1, 1, 0.2, 75, () => r.next());
    });
    expect(rolls.every((x) => x.lethal)).toBe(true);
    expect(rolls.filter((x) => x.sever !== 0).length).toBeGreaterThan(200);
    const mid = Array.from({ length: 300 }, (_, i) => {
      const r = makeRng(i, 'person-mid');
      return reactionTo(0.45, 1, 1, 0.2, 75, () => r.next());
    });
    expect(mid.every((x) => x.sever === 0)).toBe(true);
  });
});

describe('how a person reacts to a blast', () => {
  const people = (n: number, f: number, mass = 75, power = 1) =>
    Array.from({ length: n }, (_, i) => {
      const r = makeRng(i, 'person');
      return reactionTo(f, power, 1, 0.2, mass, () => r.next());
    });
  const mean = (list: number[]) => list.reduce((t, v) => t + v, 0) / list.length;

  it('nobody flies the same way twice: the push, angle, spin and limbs all differ', () => {
    const list = people(40, 0.15);
    expect(list.every((r) => r.kind === 'launch')).toBe(true);
    const speeds = new Set(list.map((r) => Math.round(Math.hypot(r.push.x, r.push.z) * 10)));
    const angles = new Set(list.map((r) => Math.round(Math.atan2(r.push.z, r.push.x) * 20)));
    const spins = new Set(list.map((r) => Math.round(Math.hypot(r.spin.x, r.spin.y, r.spin.z))));
    expect(speeds.size).toBeGreaterThan(20);
    expect(angles.size).toBeGreaterThan(15);
    expect(spins.size).toBeGreaterThan(15);
    expect(new Set(list.map((r) => r.flail.toFixed(2))).size).toBeGreaterThan(20);
  });

  it('the nearer they are the farther and higher they fly; the far ones only stumble, duck, crawl or run', () => {
    const speed = (f: number) => mean(people(60, f).map((r) => Math.hypot(r.push.x, r.push.z)));
    const lift = (f: number) => mean(people(60, f).map((r) => r.push.y));
    expect(speed(0.1)).toBeGreaterThan(speed(0.35));
    expect(speed(0.35)).toBeGreaterThan(speed(0.6));
    expect(lift(0.1)).toBeGreaterThan(lift(0.5));
    const far = people(200, 0.93);
    expect(far.every((r) => r.kind !== 'launch' && !r.lethal)).toBe(true);
    const kinds = new Set(far.map((r) => r.kind));
    for (const k of ['panic', 'cover', 'stagger', 'crawl']) expect(kinds.has(k as never)).toBe(true);
    expect(people(5, 1.2)[0].kind).toBe('none');
    // right at the middle it kills; further out they survive
    expect(people(30, 0.03).every((r) => r.lethal)).toBe(true);
    expect(people(30, 0.5).some((r) => r.lethal)).toBe(false);
  });

  it('a heavy person is thrown less far than a light one', () => {
    const speed = (mass: number) => mean(people(80, 0.4, mass).map((r) => Math.hypot(r.push.x, r.push.z)));
    expect(speed(30)).toBeGreaterThan(speed(70));
    expect(speed(70)).toBeGreaterThan(speed(110));
    expect(massOf(8, 0.5)).toBeLessThan(massOf(30, 0.1) + 1);
    expect(massOf(30, 1)).toBeGreaterThan(massOf(30, 0));
    expect(massOf(3, 0.5)).toBeLessThan(massOf(12, 0.5));
  });
});
