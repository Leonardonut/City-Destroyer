import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { Fleet, type Pose } from './vehicle';
import { MAX_OWNED, overlaps, ParkedCars, WRECK } from './parking';
import { pointAlong } from './routing';
import { advanceTo, make } from './testkit';
import { VEHICLES } from './vehicles';

vi.setConfig({ testTimeout: 420000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;
const sedan = { kind: 'sedan' as const, color: 0x2f56a0 };
const spec = VEHICLES.sedan;

describe('parked cars', () => {
  it('two cars overlap when they touch, whichever way they face, and not when they are apart', () => {
    expect(overlaps(0, 0, 0, 4.4, 1.85, 3, 0, 0, 4.4, 1.85)).toBe(true); // nose to tail, half a car too close
    expect(overlaps(0, 0, 0, 4.4, 1.85, 5.2, 0, 0, 4.4, 1.85)).toBe(false);
    expect(overlaps(0, 0, 0, 4.4, 1.85, 0, 1.5, 0, 4.4, 1.85)).toBe(true); // side by side, too close
    expect(overlaps(0, 0, 0, 4.4, 1.85, 0, 2.3, 0, 4.4, 1.85)).toBe(false);
    expect(overlaps(0, 0, 0, 4.4, 1.85, 2.5, 2.5, Math.PI / 2, 4.4, 1.85)).toBe(true); // across each other
    expect(overlaps(0, 0, Math.PI / 4, 4.4, 1.85, 4, 4, Math.PI / 4, 4.4, 1.85)).toBe(false);
  });

  it('keeps cars apart: a spot that is taken is refused, a free one is accepted, and a citizen has one parked car at a time', () => {
    const p = new ParkedCars();
    expect(p.add({ x: 0, z: 0, heading: 0, look: sedan })).not.toBeNull();
    expect(p.add({ x: 2, z: 0.3, heading: 0, look: sedan })).toBeNull();
    expect(p.add({ x: 6, z: 0, heading: 0, look: sedan })).not.toBeNull();
    expect(p.free(12, 0, 0, spec.len, spec.width)).toBe(true);
    expect(p.free(6.5, 0, 0, spec.len, spec.width)).toBe(false);
    const a = p.add({ owner: 7, x: 30, z: 0, heading: 0, look: sedan })!;
    expect(p.carOf(7)).toBe(a);
    const b = p.add({ owner: 7, x: 60, z: 0, heading: 0, look: sedan })!;
    expect(p.carOf(7)).toBe(b);
    expect(p.get(a.id)).toBeUndefined(); // (it drove away from the first place to the second)
    expect(p.count).toBe(3);
    p.remove(b.id);
    expect(p.carOf(7)).toBeUndefined();
    expect(p.near(0, 0, 8).length).toBe(2);
  });

  it('the street\'s scenery cars are put out once, a destroyed one stays destroyed, and one whose place has gone from the street is taken away', () => {
    const p = new ParkedCars();
    const spots = [0, 1, 2, 3].map((i) => ({ key: `s${i}`, x: i * 8, z: 0, heading: 0, look: sedan }));
    p.syncScenery(spots);
    expect(p.count).toBe(4);
    p.syncScenery(spots); // (the street is rebuilt: nothing doubles)
    expect(p.count).toBe(4);
    const victim = [...p.all()].find((c) => c.spot === 's1')!;
    p.remove(victim.id); // a blast takes it
    p.syncScenery(spots);
    expect(p.count).toBe(3); // it does not come back
    p.syncScenery(spots.slice(0, 2)); // a road moved: two places are no longer part of the street
    expect(p.count).toBe(1);
    expect([...p.all()][0].spot).toBe('s0');
    p.syncScenery(spots); // (and a place that returns gets its car again, being only taken away, not destroyed)
    expect(p.count).toBe(3);
  });

  it('falling debris dents the cars it lands on and wrecks them, and a fire burns them out; cars further away are not touched', () => {
    const p = new ParkedCars();
    const wrecked: number[] = [];
    p.wreckHook = (c) => wrecked.push(c.id);
    const under = p.add({ x: 0, z: 0, heading: 0, look: sedan })!;
    const far = p.add({ x: 40, z: 0, heading: 0, look: sedan })!;
    const high = p.add({ x: -20, z: 0, heading: 0, look: sedan })!;
    const flat = () => 0;
    p.strike({ x0: -3, x1: 3, z0: -3, z1: 3, y0: 0, y1: 4, vx: 6, vz: 0, energy: 1e5 }, flat);
    expect(under.damage).toBeGreaterThan(0.1);
    expect(under.damage).toBeLessThan(WRECK);
    expect(under.x).toBeGreaterThan(0); // shoved the way the piece was going
    expect(far.damage).toBe(0);
    p.strike({ x0: -3, x1: 3, z0: -3, z1: 3, y0: 0, y1: 4, vx: 6, vz: 0, energy: 5e6 }, flat);
    expect(under.damage).toBe(1);
    expect(wrecked).toEqual([under.id]);
    // a piece high above the road passes over the car
    p.strike({ x0: -23, x1: -17, z0: -3, z1: 3, y0: 12, y1: 16, vx: 0, vz: 0, energy: 5e6 }, flat);
    expect(high.damage).toBe(0);
    // a fire beside a car burns it out, but only once it has stood in it a while
    for (let t = 0; t < 3; t += 0.5) p.scorch([{ x: 38, z: 0, radius: 4, heat: 1 }], 0.5);
    expect(far.damage).toBe(0);
    for (let t = 0; t < 5; t += 0.5) p.scorch([{ x: 38, z: 0, radius: 4, heat: 1 }], 0.5);
    expect(far.damage).toBe(1);
    expect(wrecked).toContain(far.id);
  });

  it('keeps the cars of citizens to a limit, giving up the oldest first', () => {
    const p = new ParkedCars();
    for (let i = 0; i < MAX_OWNED + 30; i++) p.add({ owner: i, x: (i % 40) * 8, z: Math.floor(i / 40) * 8, heading: 0, look: sedan });
    expect(p.count).toBe(MAX_OWNED);
    expect(p.carOf(0)).toBeUndefined();
    expect(p.carOf(MAX_OWNED + 29)).toBeDefined();
  });
});

describe('cars that finish a trip park instead of vanishing', () => {
  const town = (seed: string) => {
    const sim = make(modern, seed);
    advanceTo(sim, 30, 9);
    return sim;
  };
  /** Two buildings with a drivable route between them that is long enough to have some road to it. */
  const route = (sim: ReturnType<typeof town>) => {
    const homes = sim.growth.buildings.filter((b) => b.state === 'complete' && sim.growth.styleOf(b).shape !== 'park');
    for (const a of homes.slice(0, 40))
      for (const b of homes.slice(40, 120)) {
        const path = sim.npcs.driveRoute({ building: a.id }, { building: b.id });
        if (path && path.len > 120 && path.len < 400) return path;
      }
    throw new Error('no route');
  };
  const drive = (fleet: Fleet, path: NonNullable<ReturnType<typeof route>>, plan: Record<string, unknown>, seconds: number) => {
    const pose: Pose = { x: 0, z: 0, heading: 0 };
    let t = 0;
    let alive = true;
    for (; t < seconds && alive; t += 0.1) {
      fleet.begin(0.1, 0.4);
      alive = fleet.drive(1, path, { from: 0, cruise: 12, color: 1, ends: true, spec, ...plan }, pose);
      fleet.end();
    }
    return { t, alive, pose };
  };

  it('the car pulls over to the kerb, stops at the end of its route (or short of it), and is handed over as an arrival with where it stood', () => {
    const sim = town('park-arrive');
    const path = route(sim);
    const fleet = new Fleet(() => null);
    const r = drive(fleet, path, {}, 120);
    expect(r.alive).toBe(false);
    expect(fleet.arrivals.length).toBe(1);
    const a = fleet.arrivals[0];
    expect(a.key).toBe(1);
    // it is at the end of the route, a kerb's width over from the lane
    const end = { x: 0, z: 0, heading: 0 };
    pointAlong(path, path.len, end);
    const gap = Math.hypot(a.x - end.x, a.z - end.z);
    expect(gap).toBeGreaterThan(0.8);
    expect(gap).toBeLessThan(4);
    expect(a.spec.kind).toBe('sedan');
  });

  it('stops short of the end when told to, and a car leaving a parking place starts from where it stood, not from the door', () => {
    const sim = town('park-short');
    const path = route(sim);
    const fleet = new Fleet(() => null);
    const r = drive(fleet, path, { stopAt: path.len - 13 }, 120);
    expect(r.alive).toBe(false);
    const a = fleet.arrivals[0];
    const end = { x: 0, z: 0, heading: 0 };
    pointAlong(path, path.len, end);
    expect(Math.hypot(a.x - end.x, a.z - end.z)).toBeGreaterThan(10);
    // it pulls out: the first pose is the parking place, and it ends up in its lane going the way of the route
    const back = new Fleet(() => null);
    const out: Pose = { x: 0, z: 0, heading: 0 };
    const first = { x: 0, z: 0, heading: 0 };
    pointAlong(path, 0, first);
    const stand = { x: first.x + 2 * Math.sin(first.heading) * -1, z: first.z + 2 * Math.cos(first.heading), heading: first.heading + Math.PI };
    back.begin(0.1, 0.4);
    expect(back.drive(2, path, { from: 0, cruise: 12, color: 2, ends: true, spec, start: stand }, out)).toBe(true);
    expect(Math.hypot(out.x - stand.x, out.z - stand.z)).toBeLessThan(1.2);
    let last = { x: out.x, z: out.z };
    for (let t = 0; t < 8; t += 0.1) {
      back.end();
      back.begin(0.1, 0.4);
      back.drive(2, path, { from: 0, cruise: 12, color: 2, ends: true, spec, start: stand }, out);
      last = { x: out.x, z: out.z };
    }
    const d = back.get(2)!;
    expect(Math.abs(d.off)).toBeLessThan(0.1); // eased across into its lane
    expect(Math.hypot(last.x - stand.x, last.z - stand.z)).toBeGreaterThan(15); // and away
    expect(d.s).toBeGreaterThan(5);
  });
});
