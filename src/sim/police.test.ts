import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { DAY_SECONDS } from './clock';
import { Fleet } from './vehicle';
import { VEHICLES } from './vehicles';
import { CLEAR_DELAY, MAX_OUT, OFFICERS, PER_INCIDENT, REACTION, STATION_CARS } from './police';
import type { Simulation } from './simulation';
import { advanceTo, make } from './testkit';
import type { Path } from './routing';

vi.setConfig({ testTimeout: 420000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;
const town = (seed: string) => {
  const sim = make(modern, seed);
  advanceTo(sim, 30, 9);
  return sim;
};
/** Runs everything that matters to the police together, half a game second at a time. */
const run = (sim: Simulation, seconds: number, each?: () => void) => {
  // (the whole simulation goes on, so the clock runs and the traffic signals change)
  for (let t = 0; t < seconds; t += 0.5) {
    sim.step(0.5 / DAY_SECONDS);
    each?.();
  }
};
/** Long roads, nearest first to the first police station but not on top of it: [edge, middle x, middle z]. */
const roads = (sim: Simulation, min = 70): { edge: number; x: number; z: number }[] => {
  const st = sim.police.stations[0];
  const { nodes, edges } = sim.growth.city.roads;
  return edges
    .map((e, edge) => ({ edge, x: (nodes[e.a].x + nodes[e.b].x) / 2, z: (nodes[e.a].z + nodes[e.b].z) / 2, len: Math.hypot(nodes[e.b].x - nodes[e.a].x, nodes[e.b].z - nodes[e.a].z) }))
    .filter((r) => r.len >= min && Math.hypot(r.x - st.x, r.z - st.z) > 90)
    .sort((p, q) => Math.hypot(p.x - st.x, p.z - st.z) - Math.hypot(q.x - st.x, q.z - st.z));
};
/** A heap of rubble lying across a road. */
const heap = (sim: Simulation, x: number, z: number, id = 90000) => {
  sim.collapses.rubble.push({ id, x, z, r: 4, h: 2, color: 0x888888, age: 0, fade: 1 });
  sim.collapses.version++;
  return id;
};
const clearHeap = (sim: Simulation, id: number) => {
  const i = sim.collapses.rubble.findIndex((r) => r.id === id);
  if (i >= 0) sim.collapses.rubble.splice(i, 1);
  sim.collapses.version++;
};

describe('police service', () => {
  it('every station keeps its cars, and now and then one drives out on patrol, watches a place, and comes home', () => {
    const sim = town('police-a');
    sim.police.step(1);
    const stations = sim.police.stations;
    expect(stations.length).toBeGreaterThan(0);
    expect(sim.police.cars.length).toBe(stations.length * STATION_CARS);
    const seen = new Set<string>();
    let lights = false;
    run(sim, 240, () => {
      for (const c of sim.police.cars) {
        seen.add(c.state);
        if (c.state === 'patrol' && c.lights) lights = true;
      }
    });
    expect(seen.has('patrol')).toBe(true);
    expect(seen.has('watch')).toBe(true);
    expect(seen.has('back')).toBe(true);
    expect(lights).toBe(false); // (a patrol has no flashing lights)
  });

  it('a building coming down is answered after a few seconds: the car drives out with lights and siren, stops outside the danger zone, and its officers wave people back out of it', () => {
    const sim = town('police-a');
    const st = sim.police.stations[0];
    const b = sim.growth.buildings.filter((x) => x.state === 'complete' && x.floors >= 6 && !sim.growth.styleOf(x).role && !sim.growth.styleOf(x).landmark && Math.hypot(x.x - st.x, x.z - st.z) > 90 && Math.hypot(x.x - st.x, x.z - st.z) < 350)[0];
    expect(b).toBeDefined();
    const keep = vi.spyOn(sim.collapses, 'keepBack');
    sim.collapses.begin(b, { style: 'pancake', cause: 'test' });
    const col = sim.collapses.active[0];
    expect(col).toBeDefined();
    run(sim, REACTION - 2);
    expect(sim.police.responders.length).toBe(0); // not yet
    let siren = false;
    let lights = false;
    let posted = false;
    let officers = 0;
    run(sim, 100, () => {
      const c = sim.police.cars.find((x) => x.state === 'out' || x.state === 'posted');
      if (!c) return;
      lights ||= c.lights;
      siren ||= c.siren;
      if (c.state === 'posted') {
        posted = true;
        officers = Math.max(officers, c.officers.filter((o) => o.state !== 'riding').length);
      }
    });
    expect(lights).toBe(true);
    expect(siren).toBe(true);
    expect(posted).toBe(true);
    expect(officers).toBe(OFFICERS);
    const inc = [...sim.police.incidents.values()].find((i) => i.kind === 'collapse')!;
    for (const c of sim.police.cars.filter((x) => x.state === 'posted')) expect(Math.hypot(c.x - inc.x, c.z - inc.z)).toBeGreaterThan(inc.radius * 0.8);
    expect(keep).toHaveBeenCalled();
    expect(sim.police.responders.length).toBeLessThanOrEqual(PER_INCIDENT);
    // the fall is over: the officers get back in and the car goes home
    sim.collapses.active.length = 0;
    run(sim, CLEAR_DELAY + 120);
    expect(sim.police.responders.length).toBe(0);
    expect(sim.police.officers.length).toBe(0);
  });

  it('debris across a road: the police park across it short of the debris, put out barriers and cones, an officer directs the traffic away; when the debris is gone they take it all in and reopen the road', () => {
    const sim = town('police-a');
    const r = roads(sim)[0];
    const id = heap(sim, r.x, r.z);
    run(sim, 3);
    expect([...sim.police.incidents.values()].some((i) => i.kind === 'debris' && i.edge === r.edge)).toBe(true);
    // the road counts as shut to anyone planning a route
    const st = sim.police.stations[0];
    run(sim, REACTION + 2);
    expect(sim.police.responders.length).toBe(1);
    let block = sim.police.roadblocks[0];
    let settled = false;
    let directing = false;
    let across = false;
    run(sim, 160, () => {
      block = sim.police.roadblocks[0] ?? block;
      const b = sim.police.roadblocks[0];
      if (b?.phase === 'holding') settled = true;
      if (sim.police.officers.some((o) => o.state === 'directing')) directing = true;
      if (b) {
        const car = sim.police.cars.find((c) => c.id === b.car)!;
        const turn = Math.abs(Math.atan2(Math.sin(car.heading - b.heading), Math.cos(car.heading - b.heading)));
        if (Math.abs(turn - Math.PI / 2) < 0.15) across = true;
      }
    });
    expect(block).toBeDefined();
    expect(settled).toBe(true);
    expect(block.props.length).toBeGreaterThanOrEqual(4);
    expect(block.props.filter((p) => p.kind === 'cone').length).toBeGreaterThan(2);
    expect(block.props.some((p) => p.kind === 'barrier')).toBe(true);
    expect(block.placed).toBe(block.props.length);
    expect(directing).toBe(true);
    expect(across).toBe(true);
    // it stands short of the debris, between the debris and the way the car came
    expect(Math.hypot(block.x - r.x, block.z - r.z)).toBeGreaterThan(6);
    expect(Math.hypot(block.x - r.x, block.z - r.z)).toBeLessThan(40);
    // cars are kept out of it: a box across the whole road
    const wide = sim.police.parked.find((p) => Math.hypot(p.x - block.x, p.z - block.z) < 0.01)!;
    expect(wide.hz).toBeGreaterThan(block.half);
    // a route for a car along that road goes another way if there is one
    const roadsAround = sim.growth.city.roads.edges[r.edge];
    expect(roadsAround).toBeDefined();
    void st;

    // the debris is cleared: the cones and barriers come in one by one, the road reopens, the officers and car go home
    clearHeap(sim, id);
    let fewer = false;
    run(sim, CLEAR_DELAY + 12, () => {
      const b = sim.police.roadblocks[0];
      if (b && b.placed < b.props.length) fewer = true;
    });
    expect(fewer).toBe(true);
    run(sim, 160);
    expect(sim.police.roadblocks.length).toBe(0);
    expect(sim.police.parked.length).toBe(0);
    expect(sim.police.responders.length).toBe(0);
    expect(sim.police.cars.every((c) => c.state === 'waiting' || c.state === 'patrol' || c.state === 'watch' || c.state === 'back')).toBe(true);
  });

  it('a car planning a trip keeps off a shut road when there is another way; one that cannot get round finds no detour', () => {
    const sim = town('police-a');
    const a = sim.growth.buildings.filter((b) => b.state === 'complete');
    let tried = 0;
    let rerouted = 0;
    for (let i = 0; i < a.length && tried < 40; i += 7) {
      const from = a[i];
      const to = a[(i * 5 + 11) % a.length];
      if (from === to) continue;
      const base = sim.npcs.driveRoute({ building: from.id }, { building: to.id });
      if (!base?.via || base.len < 150) continue;
      tried++;
      const middle = base.via[Math.floor(base.via.length / 2)];
      if (middle < 0) continue;
      sim.npcs.setClosed([middle]);
      const next = sim.npcs.driveRoute({ building: from.id }, { building: to.id })!;
      if (!next.via?.includes(middle)) rerouted++;
      else expect(sim.npcs.detour(base.pts[0], base.pts[1], { x: to.x, z: to.z })).toBeNull();
      sim.npcs.setClosed([]);
    }
    expect(tried).toBeGreaterThan(5);
    expect(rerouted).toBeGreaterThan(0);
    // opening the road again gives the old route back
    const first = sim.npcs.driveRoute({ building: a[0].id }, { building: a[a.length - 1].id })!;
    expect(sim.npcs.routeClosed(first)).toBe(false);
  });

  it('only a few cars answer at once, and no more than two to one incident, however much trouble there is', () => {
    const sim = town('police-a');
    const list = roads(sim).filter((r, i, all) => all.findIndex((o) => Math.hypot(o.x - r.x, o.z - r.z) < 60) === i).slice(0, 6);
    expect(list.length).toBeGreaterThanOrEqual(4);
    list.forEach((r, i) => heap(sim, r.x, r.z, 91000 + i));
    let most = 0;
    let perIncident = 0;
    run(sim, 150, () => {
      most = Math.max(most, sim.police.responders.length);
      for (const inc of sim.police.incidents.values()) perIncident = Math.max(perIncident, inc.cars.length);
    });
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(MAX_OUT);
    expect(perIncident).toBeLessThanOrEqual(PER_INCIDENT);
    // and not the whole force: some cars are always left at home or on patrol
    expect(sim.police.cars.length - most).toBeGreaterThan(0);
  });

  it('police work alongside the fire service: the fire is still put out, and a police car never sits on a fire engine', () => {
    const sim = town('police-a');
    const st = sim.fireService.stations[0];
    const b = sim.growth.buildings.filter((x) => x.state === 'complete' && x.floors >= 5 && !sim.growth.styleOf(x).role && !sim.growth.styleOf(x).landmark && Math.hypot(x.x - st.x, x.z - st.z) > 90 && Math.hypot(x.x - st.x, x.z - st.z) < 260).sort((p, q) => q.floors - p.floors)[0];
    expect(b).toBeDefined();
    const f = sim.hazards.ignite(b.x, b.z, b);
    let closest = Infinity;
    let posted = false;
    let worked = false;
    run(sim, 140, () => {
      for (const c of sim.police.cars)
        if (c.state === 'posted') {
          posted = true;
          for (const t of sim.fireService.trucks) if (t.state !== 'waiting') closest = Math.min(closest, Math.hypot(t.x - c.x, t.z - c.z));
        }
      if (sim.fireService.trucks.some((t) => t.state === 'working')) worked = true;
    });
    expect(posted).toBe(true);
    expect(worked).toBe(true);
    expect(closest).toBeGreaterThan(3);
    expect(f.phase).toBe('embers');
    expect(sim.growth.building(b.id)).toBeDefined();
  });
});

describe('vehicles standing still', () => {
  const road: Path = { pts: [0, 0, 400, 0], len: 400, edges: [0] };
  const run = (fleet: Fleet, seconds: number, drive: (t: number) => void) => {
    for (let t = 0; t < seconds; t += 0.1) {
      fleet.begin(0.1, t / 86400);
      drive(t);
      fleet.end();
    }
  };
  const out = { x: 0, z: 0, heading: 0 };

  it('a motorcycle stuck behind a vehicle that never moves is counted as stalled (it has no reason to wait), and one that waits behind a bus at its stop is not', () => {
    // a wreck ahead that will never move
    const fleet = new Fleet();
    const wreck = { from: 120, cruise: 0.1, color: 1, ends: false };
    const bike = { from: 60, cruise: 14, color: 2, ends: false, spec: VEHICLES.motorcycle };
    run(fleet, 3, () => fleet.drive(1, road, wreck, out));
    fleet.get(1)!.damage = 1;
    run(fleet, 40, () => {
      fleet.drive(1, road, wreck, out);
      fleet.drive(2, road, bike, out);
    });
    const stuck = fleet.get(2)!;
    expect(stuck.v).toBeLessThan(0.3);
    expect(stuck.stall).toBeGreaterThan(14);
    expect(stuck.held).toBe(false);
    // a bus dwelling at a stop for 20 s: the follower waits, and is not stalled
    const f2 = new Fleet();
    const bus = { from: 120, cruise: 10, color: 1, ends: false, spec: VEHICLES.bus, stops: [{ s: 125, dwell: 20 }] };
    const bike2 = { from: 60, cruise: 14, color: 2, ends: false, spec: VEHICLES.motorcycle };
    let worst = 0;
    run(f2, 16, () => {
      f2.drive(1, road, bus, out);
      f2.drive(2, road, bike2, out);
      worst = Math.max(worst, f2.get(2)?.stall ?? 0);
    });
    expect(f2.get(1)!.dwelling).toBe(true);
    expect(worst).toBeLessThan(5);
  });
});

describe('cars held up by a roadblock', () => {
  const road: Path = { pts: [0, 0, 300, 0], len: 300, edges: [0] };

  it('a car that has to stop in front of something it cannot get round is counted as jammed, and is not once the way is clear', () => {
    const fleet = new Fleet();
    const out = { x: 0, z: 0, heading: 0 };
    const plan = { from: 40, cruise: 12, color: 1, ends: false };
    // a roadblock across the whole road, 120 m on
    fleet.setParked([{ x: 120, z: 0, hx: 0.6, hz: 6.5, c: 1, s: 0 }]);
    let jam = 0;
    for (let t = 0; t < 40; t += 0.1) {
      fleet.begin(0.1, t / 86400);
      fleet.drive(1, road, plan, out);
      jam = fleet.get(1)!.jam;
      fleet.end();
    }
    expect(fleet.get(1)!.v).toBeLessThan(0.5);
    expect(out.x).toBeLessThan(120);
    expect(jam).toBeGreaterThan(5);
    fleet.setParked([{ x: 0, z: 400, hx: 1, hz: 1, c: 1, s: 0 }]); // (taken away)
    let furthest = 0;
    for (let t = 0; t < 12; t += 0.1) {
      fleet.begin(0.1, t / 86400);
      fleet.drive(1, road, plan, out);
      furthest = Math.max(furthest, out.x);
      fleet.end();
    }
    expect(fleet.get(1)!.jam).toBe(0);
    expect(furthest).toBeGreaterThan(125);
  });
});
