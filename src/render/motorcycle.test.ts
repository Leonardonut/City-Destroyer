import { describe, expect, it } from 'vitest';
import type { Ground } from '../sim/ground';
import type { NpcSim } from '../sim/npcsim';
import { ParkedCars } from '../sim/parking';
import { NpcView } from './npcView';
import { VehicleSet } from './vehicleSet';

type Parkable = { park(a: { key: number; x: number; z: number; heading: number }, look: { kind: string; color: number }, sim: NpcSim, ground: Ground): void; dismounts: { id: number; tx: number; tz: number; dur: number }[]; slots: { x: number; z: number }[] };

const setup = () => {
  const view = new NpcView(new VehicleSet());
  const parked = new ParkedCars();
  view.parked = parked;
  const ground = { onRoad: () => true } as unknown as Ground;
  const sim = { npc: (id: number) => ({ id, toDoor: { x: 40, z: 0 } }) } as unknown as NpcSim;
  return { view: view as unknown as Parkable, parked, ground, sim };
};
const bike = { kind: 'motorcycle', color: 0x2255aa };

describe('a motorcycle at the end of its trip', () => {
  it('parks at the kerb where it stopped, and its rider gets off and walks to the door as a person', () => {
    const { view, parked, ground, sim } = setup();
    view.park({ key: 5, x: 0, z: 0, heading: 0 }, bike, sim, ground);
    const mine = parked.carOf(5)!;
    expect(mine).toBeDefined();
    expect(Math.hypot(mine.x, mine.z)).toBeLessThan(0.01);
    expect(view.dismounts.length).toBe(1);
    expect(view.dismounts[0]).toMatchObject({ id: 5, tx: 40, tz: 0 });
    expect(view.dismounts[0].dur).toBeGreaterThan(20); // (forty metres at a walk)
    // a car has nobody to get off
    view.park({ key: 6, x: 100, z: 0, heading: 0 }, { kind: 'sedan', color: 1 }, sim, ground);
    expect(view.dismounts.length).toBe(1);
  });

  it('does not park on top of another vehicle, or in the middle of people standing about: a spot a little way along is found', () => {
    const { view, parked, ground, sim } = setup();
    parked.add({ owner: -1, x: 0, z: 0, heading: 0, look: { kind: 'sedan', color: 1 } }, true);
    view.park({ key: 7, x: 0.5, z: 0, heading: 0 }, bike, sim, ground);
    const b = parked.carOf(7)!;
    expect(Math.hypot(b.x - 0, b.z - 0)).toBeGreaterThan(2.5);
    // people
    const { view: v2, parked: p2, ground: g2, sim: s2 } = setup();
    v2.slots.push({ x: 0.3, z: 0.2 }, { x: -0.4, z: 0 }, { x: 0.1, z: -0.5 });
    v2.park({ key: 8, x: 0, z: 0, heading: 0 }, bike, s2, g2);
    const c = p2.carOf(8)!;
    expect(Math.hypot(c.x, c.z)).toBeGreaterThan(1.4);
  });

  it('never ends up off the road or vanishing: with nowhere free it stands where it stopped', () => {
    const { view, parked, sim } = setup();
    const ground = { onRoad: () => false } as unknown as Ground;
    parked.add({ owner: -1, x: 0, z: 0, heading: 0, look: { kind: 'sedan', color: 1 } }, true);
    view.park({ key: 9, x: 0, z: 0, heading: 0 }, bike, sim, ground);
    const b = parked.carOf(9)!;
    expect(b).toBeDefined();
    expect(Math.hypot(b.x, b.z)).toBeLessThan(0.01);
  });
});
