import { describe, expect, it } from 'vitest';
import { MAX_MOVING, OBJECTS, StreetDamage, axesOf, propFate, treeFate } from './streetdamage';
import type { Prop, StreetKind } from './streetscape';

const flat = () => 0;
const rng = () => 0.5;
const prop = (kind: StreetKind, x: number, z: number, extra: Partial<Prop> = {}): Prop => ({ kind, x, z, angle: 0, scale: 1, variant: 0, edge: 0, ...extra });
const rocket = (x: number, z: number, radius = 17, power = 1) => ({ id: 1, x, y: 1.5, z, radius, power, kind: 'rocket' as const });

describe('what a blast does to street objects', () => {
  it('the nearer, the worse; light things fly while heavy anchored ones lean, snap or are destroyed', () => {
    const b = { radius: 17, power: 1 };
    // a bin thrown from close up; a lamp post, which cannot go anywhere, bends or comes down instead
    expect(propFate('bin', 3, b, rng).fate).toMatch(/moved|gone/);
    const post = propFate('light', 3, b, rng).fate;
    expect(['bent', 'down', 'gone']).toContain(post);
    expect(propFate('light', 15, b, rng).fate).toBeNull();
    expect(propFate('bin', 17, b, rng).fate).toBeNull();
    // the same distance: the lighter thing takes more (a bin goes further down the scale than a bus stop)
    const rank = { bent: 1, down: 2, moved: 2, gone: 3 } as const;
    const at = (k: StreetKind) => rank[propFate(k, 9, b, rng).fate ?? 'bent'] * (propFate(k, 9, b, rng).fate ? 1 : 0);
    expect(at('bin')).toBeGreaterThanOrEqual(at('busstop'));
    expect(propFate('kiosk', 12, { radius: 17, power: 0.3 }, rng).fate).toBeNull();
    // a weak blast does nothing to the heavy things and moves the light ones
    expect(propFate('light', 8, { radius: 17, power: 0.05 }, rng).fate).toBeNull();
    expect(propFate('umbrella', 8, { radius: 17, power: 0.1 }, rng).fate).not.toBeNull();
    // trees: stripped far out, thrown down near
    expect(treeFate(12, b, 1, rng)).toBe('shed');
    expect(treeFate(1, b, 1, rng)).toBe('snapped');
    expect(treeFate(17, b, 1, rng)).toBeNull();
  });

  it('a lamp post is knocked down, topples about its foot until it lies on the ground and stays there; a bench is thrown and settles', () => {
    const d = new StreetDamage();
    d.setProps([prop('light', 6, 0), prop('bench', 0, 6)]);
    const out = d.blast(rocket(0, 0, 17, 1.3), flat, rng);
    expect(out.props.length).toBe(2);
    const lamp = d.damaged.get(out.props.find((h) => h.index === 0)!.key)!;
    const bench = d.damaged.get(out.props.find((h) => h.index === 1)!.key)!;
    expect(lamp.fate === 'down' || lamp.fate === 'gone' || lamp.fate === 'bent').toBe(true);
    expect(d.inMotion).toBeGreaterThan(0);
    for (let t = 0; t < 20; t += 0.05) d.step(0.05, flat);
    expect(d.inMotion).toBe(0);
    if (lamp.body && lamp.fate === 'down') {
      expect(lamp.body.mode).toBe('rest');
      // lying along the ground, away from the blast, its top end where the foot was not
      const up = axesOf(lamp.body.q).y;
      expect(Math.abs(up[1])).toBeLessThan(0.1);
      expect(up[0]).toBeGreaterThan(0.5);
    }
    if (bench.body) {
      expect(bench.body.mode).toBe('rest');
      expect(bench.body.y).toBeLessThan(2);
      expect(bench.body.y).toBeGreaterThanOrEqual(0);
    }
    // what is at rest stays at rest
    const where = bench.body ? { x: bench.body.x, z: bench.body.z } : null;
    for (let t = 0; t < 5; t += 0.1) d.step(0.1, flat);
    if (where) expect(bench.body!.x).toBe(where.x);
  });

  it('a broken hydrant sprays for a while and then stops; a destroyed signal puts its junction out of order; a destroyed thing leaves pieces and is gone', () => {
    const d = new StreetDamage();
    d.setProps([prop('hydrant', 1, 0), prop('signal', 0, 1, { signal: { node: 7, arm: 0, group: 0, face: 0, cross: 0 } })]);
    const out = d.blast(rocket(0, 0, 17, 2), flat, rng);
    const h = out.props.find((p) => p.index === 0)!;
    const s = out.props.find((p) => p.index === 1)!;
    expect(h.spray).toBe(true);
    expect(d.sprays.length).toBe(1);
    expect(s.dead).toBe(7);
    expect(d.dead.has(7)).toBe(true);
    expect(h.pieces.length + s.pieces.length).toBeGreaterThan(0);
    expect(d.isGone(prop('hydrant', 1, 0))).toBe(h.fate === 'gone');
    for (let t = 0; t < 90; t += 5) d.step(5, flat);
    expect(d.sprays.length).toBe(0);
  });

  it('a second blast cannot put a damaged thing back up, nor hurt a destroyed one again; an unreached thing is untouched', () => {
    const d = new StreetDamage();
    d.setProps([prop('bin', 1, 0), prop('bench', 40, 0)]);
    const first = d.blast(rocket(0, 0, 17, 2), flat, rng);
    expect(first.props.length).toBe(1);
    const fate = d.damaged.get(first.props[0].key)!.fate;
    const again = d.blast(rocket(0, 0, 17, 0.2), flat, rng);
    expect(again.props.length).toBe(0);
    expect(d.damaged.get(first.props[0].key)!.fate).toBe(fate);
    expect(d.damaged.size).toBe(1);
  });

  it('trees: far ones lose leaves, near ones are burnt, thrown down or snapped, and a felled tree lies along the ground', () => {
    const d = new StreetDamage();
    d.setProps([prop('tree', 12, 0), prop('tree', 0, 3)]);
    d.setForest([{ x: -2, z: 0, scale: 1 }, { x: -60, z: 0, scale: 1 }]);
    const out = d.blast(rocket(0, 0, 17, 1), flat, rng);
    const fates = new Map(out.trees.map((t) => [t.rec.key, t.rec.fate]));
    expect(out.trees.length).toBe(3); // (the forest tree 60 m away is not reached)
    expect([...fates.values()]).toContain('shed');
    expect(['felled', 'snapped']).toContain(d.trees.get('forest:0')!.fate);
    expect(d.trees.has('forest:1')).toBe(false);
    for (let t = 0; t < 20; t += 0.05) d.step(0.05, flat);
    expect(d.inMotion).toBe(0);
    for (const rec of d.trees.values()) {
      if (rec.fate !== 'felled') continue;
      expect(rec.body!.mode).toBe('rest');
      expect(Math.abs(axesOf(rec.body!.q).y[1])).toBeLessThan(0.1);
    }
    // a tree already thrown down is not hurt again
    expect(d.blast(rocket(0, 0, 17, 1), flat, rng).trees.filter((t) => t.rec.fate === 'felled' || t.rec.fate === 'snapped').length).toBe(0);
  });

  it('only so many things are in the air at once: the oldest are put down where they are', () => {
    const d = new StreetDamage();
    const props: Prop[] = [];
    for (let i = 0; i < MAX_MOVING + 40; i++) props.push(prop('crate', (i % 20) * 0.9, Math.floor(i / 20) * 0.9));
    d.setProps(props);
    d.blast(rocket(8, 2, 30, 3), flat, rng);
    expect(d.inMotion).toBeLessThanOrEqual(MAX_MOVING);
    expect(Object.keys(OBJECTS).length).toBeGreaterThan(10);
  });
});
