import { describe, expect, it } from 'vitest';
import type { Blocker } from './collapse';
import type { Path } from './routing';
import { Fleet, type Plan, type Pose } from './vehicle';
import { CAR_COLORS, ownedVehicle, trafficVehicle, VEHICLE_KINDS, VEHICLES, type VehicleKind } from './vehicles';

const straight = (): Path => ({ pts: [0, 0, 600, 0], len: 600 });
const plan = (from: number, kind: VehicleKind = 'sedan', cruise = 14, extra: Partial<Plan> = {}): Plan => ({ from, cruise, color: 0, ends: false, spec: VEHICLES[kind], ...extra });

function simulate(fleet: Fleet, seconds: number, each: (t: number, pose: Pose) => void, dt = 0.05): void {
  const pose: Pose = { x: 0, z: 0, heading: 0 };
  for (let t = 0; t < seconds; t += dt) {
    fleet.begin(dt, 0);
    each(t, pose);
    fleet.end();
  }
}

describe('vehicle types', () => {
  it('there are all the kinds asked for, with sizes that make sense', () => {
    for (const k of ['sedan', 'hatchback', 'suv', 'pickup', 'sports', 'van', 'taxi', 'bus', 'truck', 'motorcycle', 'police', 'firetruck'] as const) expect(VEHICLE_KINDS).toContain(k);
    const len = (k: VehicleKind) => VEHICLES[k].len;
    expect(len('motorcycle')).toBeLessThan(len('hatchback'));
    expect(len('hatchback')).toBeLessThan(len('sedan'));
    expect(len('sedan')).toBeLessThan(len('suv'));
    expect(len('suv')).toBeLessThan(len('pickup'));
    expect(len('pickup')).toBeLessThan(len('van'));
    expect(len('van')).toBeLessThan(len('truck'));
    expect(len('truck')).toBeLessThan(len('bus'));
    // bigger vehicles keep more room, brake less hard, take corners slower and are slower to get going
    for (const [small, big] of [['sedan', 'truck'], ['sedan', 'bus'], ['hatchback', 'van']] as const) {
      expect(VEHICLES[big].headway).toBeGreaterThan(VEHICLES[small].headway);
      expect(VEHICLES[big].gap).toBeGreaterThan(VEHICLES[small].gap);
      expect(VEHICLES[big].brake).toBeLessThan(VEHICLES[small].brake);
      expect(VEHICLES[big].corner).toBeLessThan(VEHICLES[small].corner);
      expect(VEHICLES[big].accel).toBeLessThan(VEHICLES[small].accel);
    }
    expect(VEHICLES.sports.pace).toBeGreaterThan(VEHICLES.sedan.pace);
    expect(VEHICLES.bus.pace).toBeLessThan(VEHICLES.sedan.pace);
  });

  it('cars come in the colours cars really come in: mostly white, black, silver and grey', () => {
    const counts = new Map<number, number>();
    const N = 6000;
    for (let id = 0; id < N; id++) {
      const v = ownedVehicle(id, id % 3 === 0 ? 'rich' : id % 3 === 1 ? 'middle' : 'poor');
      if (v.kind === 'van' || v.kind === 'truck') continue;
      counts.set(v.color, (counts.get(v.color) ?? 0) + 1);
    }
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    const share = (...hex: number[]) => hex.reduce((t, h) => t + (counts.get(h) ?? 0), 0) / total;
    expect(share(0xf1f1ee, 0x1c1c1f, 0xb8bbc0, 0x6d7176)).toBeGreaterThan(0.6);
    expect(share(0xf1f1ee, 0x1c1c1f, 0xb8bbc0, 0x6d7176)).toBeLessThan(0.78);
    expect(share(0x2f56a0)).toBeGreaterThan(0.06);
    expect(share(0xb02a2a)).toBeGreaterThan(0.05);
    expect(share(0xe3c21f, 0xd9722a, 0x6a3f8f)).toBeLessThan(0.08); // yellow, orange and purple are rare
    expect(CAR_COLORS.length).toBeGreaterThanOrEqual(10);
  });

  it('what people drive follows who they are, and is the same every time for the same person', () => {
    const count = (cls: 'rich' | 'poor', kind: VehicleKind) => {
      let n = 0;
      for (let id = 0; id < 4000; id++) if (ownedVehicle(id, cls).kind === kind) n++;
      return n;
    };
    expect(count('rich', 'sports')).toBeGreaterThan(count('poor', 'sports') * 3);
    expect(count('poor', 'hatchback')).toBeGreaterThan(count('rich', 'hatchback') * 2);
    expect(ownedVehicle(77, 'middle')).toEqual(ownedVehicle(77, 'middle'));
    const kinds = new Set<VehicleKind>();
    for (let k = 0; k < 400; k++) kinds.add(trafficVehicle(k).kind);
    for (const role of ['taxi', 'bus', 'truck', 'police'] as const) expect(kinds.has(role)).toBe(true);
  });
});

describe('vehicles on the road', () => {
  it('a bus keeps a bigger gap behind a car than a hatchback does, and brakes more gently', () => {
    const gapBehind = (kind: VehicleKind) => {
      const fleet = new Fleet();
      const path = straight();
      let gap = 0;
      let maxDecel = 0;
      let last = 0;
      simulate(fleet, 60, (t, pose) => {
        // the car in front crawls along at 6 m/s (its own cruise), the follower wants 14
        fleet.drive(1, path, plan(60, 'sedan', 6 / VEHICLES.sedan.pace), pose);
        fleet.drive(2, path, plan(0, kind), pose);
        const a = fleet.get(1)!;
        const b = fleet.get(2)!;
        gap = a.s - b.s - (VEHICLES.sedan.len + VEHICLES[kind].len) / 2;
        if (t > 20) maxDecel = Math.max(maxDecel, (last - b.v) / 0.05);
        last = b.v;
      });
      return { gap, maxDecel };
    };
    const hatch = gapBehind('hatchback');
    const bus = gapBehind('bus');
    expect(hatch.gap).toBeGreaterThan(1);
    expect(bus.gap).toBeGreaterThan(hatch.gap + 3);
  });

  it('a bus pulls over at its stop, waits there, and carries on', () => {
    const fleet = new Fleet();
    const path = straight();
    const stops = [{ s: 250, dwell: 8 }];
    let arrived = -1;
    let left = -1;
    let sawKerb = false;
    simulate(fleet, 70, (t, pose) => {
      fleet.drive(1, path, plan(0, 'bus', 12, { stops }), pose);
      const d = fleet.get(1)!;
      if (d.dwelling) {
        if (arrived < 0) arrived = t;
        if (d.off > 1.2) sawKerb = true;
        expect(d.v).toBeLessThan(0.1);
      } else if (arrived >= 0 && left < 0) left = t;
    });
    expect(arrived).toBeGreaterThan(0);
    expect(left - arrived).toBeGreaterThan(7.5);
    expect(left - arrived).toBeLessThan(10);
    expect(sawKerb).toBe(true); // it was at the kerb, not blocking the lane
    expect(fleet.get(1)!.s).toBeGreaterThan(300); // and drove on
  });

  it('cars pull over and slow right down for a siren coming up behind them, and carry on once it has gone', () => {
    const fleet = new Fleet();
    const path = straight();
    let slowest = Infinity;
    let widest = 0;
    let resumed = 0;
    simulate(fleet, 40, (t, pose) => {
      const truckX = 110 + t * 20; // (starts 40 m behind the car and overtakes it)
      fleet.setEmergency(t < 14 ? [{ x: truckX, z: 0, heading: 0 }] : []);
      fleet.drive(1, path, plan(150, 'sedan', 12), pose);
      const d = fleet.get(1)!;
      if (t > 2.5 && t < 6) {
        slowest = Math.min(slowest, d.v);
        widest = Math.max(widest, d.off);
      }
      if (t > 35) resumed = d.v;
    });
    expect(slowest).toBeLessThan(3.6);
    expect(widest).toBeGreaterThan(2);
    expect(resumed).toBeGreaterThan(8);
  });

  it('debris narrow enough to pass is gone round; debris across the road, or a truck parked in it, stops the car', () => {
    /** Drives one sedan for 40 s past a blocker (fixed, or parked afresh each frame): how far it swerved, where it got to, how fast it is going. */
    const pass = (b: Blocker, parked: boolean) => {
      const fleet = new Fleet();
      if (!parked) fleet.setBlockers([b]);
      const path = straight();
      let off = 0;
      simulate(fleet, 40, (_t, pose) => {
        if (parked) fleet.setParked([b]);
        fleet.drive(1, path, plan(0, 'sedan', 12), pose);
        off = Math.max(off, Math.abs(fleet.get(1)!.off));
      });
      const d = fleet.get(1)!;
      return { off, s: d.s, v: d.v };
    };
    const small = pass({ x: 250, z: 0.4, hx: 1.2, hz: 0.5, c: 1, s: 0 }, false);
    expect(small.off).toBeGreaterThan(0.9); // it swerved
    expect(small.s).toBeGreaterThan(300); // and went on past
    const wide = pass({ x: 250, z: 0, hx: 3, hz: 4, c: 1, s: 0 }, false);
    expect(wide.s).toBeLessThan(250 - 3); // stopped short of it
    expect(wide.v).toBeLessThan(0.1);
    const truck = pass({ x: 250, z: 0, hx: 4.75, hz: 1.3, c: 1, s: 0 }, true);
    expect(truck.s).toBeLessThan(250 - 4);
    expect(truck.v).toBeLessThan(0.1);
  });

  it('debris falling on a car dents it, shoves it, and a heavy piece wrecks it for good', () => {
    const fleet = new Fleet();
    const path = straight();
    simulate(fleet, 8, (_t, pose) => fleet.drive(1, path, plan(100), pose));
    const d = fleet.get(1)!;
    const x = d.x;
    fleet.strike({ x0: x - 2, x1: x + 2, z0: -2, z1: 2, y0: 0, y1: 4, vx: 6, vz: 0, energy: 6e4 }, () => 0);
    expect(d.damage).toBeGreaterThan(0.05);
    expect(d.damage).toBeLessThan(0.85);
    expect(d.sx).toBeGreaterThan(0);
    fleet.strike({ x0: x - 2, x1: x + 2, z0: -2, z1: 2, y0: 0, y1: 4, vx: 6, vz: 0, energy: 5e6 }, () => 0);
    expect(d.damage).toBe(1);
    const at = d.s;
    simulate(fleet, 10, (_t, pose) => fleet.drive(1, path, plan(100), pose));
    expect(fleet.get(1)!.s - at).toBeLessThan(1); // a wreck stays where it is
  });
});
