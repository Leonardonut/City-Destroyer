import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { CREW, MAX_OUT, REACTION, STATION_TRUCKS } from './firefighting';
import type { Building } from './growth';
import type { Simulation } from './simulation';
import { advanceTo, make } from './testkit';

vi.setConfig({ testTimeout: 420000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;
const town = (seed: string) => {
  const sim = make(modern, seed);
  advanceTo(sim, 30, 9);
  return sim;
};
/** Runs fires and the fire service together, half a game second at a time. */
const run = (sim: Simulation, seconds: number, each?: () => void) => {
  for (let t = 0; t < seconds; t += 0.5) {
    sim.hazards.step(0.5);
    sim.fireService.step(0.5);
    each?.();
  }
};
/** The tallest building (at least `floors` high, not a station or the landmark) between `min` and `max` metres from a fire station. */
const near = (sim: Simulation, min: number, max: number, floors = 4): { b: Building; station: Building } => {
  let best: { b: Building; station: Building } | null = null;
  for (const st of sim.fireService.stations)
    for (const b of sim.growth.buildings) {
      const d = Math.hypot(b.x - st.x, b.z - st.z);
      if (d >= min && d <= max && b.state === 'complete' && b.floors >= floors && !sim.growth.styleOf(b).role && !sim.growth.styleOf(b).landmark && (!best || b.floors > best.b.floors)) best = { b, station: st };
    }
  if (!best) throw new Error('no building in range');
  return best;
};

describe('fire service', () => {
  it('every station keeps its trucks, each with a crew', () => {
    const sim = town('fs-stations');
    sim.fireService.step(1);
    const stations = sim.fireService.stations;
    expect(stations.length).toBeGreaterThan(0);
    expect(sim.fireService.trucks.length).toBe(stations.length * STATION_TRUCKS);
    expect(sim.fireService.trucks.every((t) => t.state === 'waiting')).toBe(true);
  });

  it('a fire is answered after a few seconds: the truck drives out, the crew sprays, and the building is saved', () => {
    const sim = town('fs-fight');
    const { b, station } = near(sim, 60, 200, 12);
    const f = sim.hazards.ignite(b.x, b.z, b);
    run(sim, REACTION - 2);
    expect(sim.fireService.out.length).toBe(0); // not yet
    let left = false;
    let worked = false;
    let crew = 0;
    let siren = false;
    run(sim, 120, () => {
      const t = sim.fireService.trucks.find((x) => x.station === station.id && x.state !== 'waiting');
      if (t) {
        left = true;
        siren ||= t.siren;
        if (t.state === 'working') {
          worked = true;
          crew = Math.max(crew, t.crew.filter((m) => m.state === 'spraying').length);
        }
      }
    });
    expect(left).toBe(true);
    expect(siren).toBe(true);
    expect(worked).toBe(true);
    expect(crew).toBe(CREW);
    expect(f.phase).toBe('embers'); // put out
    expect(sim.growth.building(b.id)).toBeDefined(); // saved from burning down
    // and they go home
    run(sim, 120);
    expect(sim.fireService.out.length).toBe(0);
    const home = sim.fireService.trucks.filter((t) => t.station === station.id);
    expect(home.every((t) => t.state === 'waiting' && t.crew.length === 0)).toBe(true);
  });

  it('the biggest, closest fire is dealt with first, and at most a few trucks are out at once, leaving one at a time', () => {
    const sim = town('fs-priority');
    // (the fire to be dealt with first is a tower that is as near a station as any: how big and how close a fire is decides, so the small ones are no nearer)
    const away = (x: Building) => Math.min(...sim.fireService.stations.map((st) => Math.hypot(x.x - st.x, x.z - st.z)));
    const tallest = sim.growth.buildings.filter((x) => x.state === 'complete' && x.floors >= 20 && !sim.growth.styleOf(x).role && !sim.growth.styleOf(x).landmark && away(x) < 400).sort((p, q) => q.floors - p.floors)[0];
    const smalls = sim.growth.buildings.filter((x) => x.state === 'complete' && x.floors <= 2 && !sim.growth.styleOf(x).role && away(x) >= away(tallest)).slice(0, 12);
    for (const s of smalls) sim.hazards.ignite(s.x, s.z, s);
    const big = sim.hazards.ignite(tallest.x, tallest.z, tallest);
    const leftAt: number[] = [];
    let first = -1;
    let most = 0;
    const seen = new Set<number>();
    let t = 0;
    run(sim, 90, () => {
      t += 0.5;
      const out = sim.fireService.out;
      most = Math.max(most, out.length);
      for (const tr of out)
        if (!seen.has(tr.id)) {
          seen.add(tr.id);
          leftAt.push(t);
          if (first < 0) first = tr.fire;
        }
    });
    expect(most).toBeLessThanOrEqual(MAX_OUT);
    expect(leftAt.length).toBeGreaterThanOrEqual(2);
    expect(first).toBe(big.id);
    for (let i = 1; i < leftAt.length; i++) expect(leftAt[i] - leftAt[i - 1]).toBeGreaterThanOrEqual(4.5);
  });

  it('trucks stay away from a building that is coming down, and the crew does not go in until it is over', () => {
    const sim = town('fs-collapse');
    const { b, station } = near(sim, 60, 260, 6);
    const neighbour = sim.growth.buildings.filter((o) => o.id !== b.id && o.state === 'complete' && !sim.growth.styleOf(o).role && o.floors >= 3).sort((p, q) => Math.hypot(p.x - b.x, p.z - b.z) - Math.hypot(q.x - b.x, q.z - b.z))[0];
    sim.hazards.ignite(b.x, b.z, b);
    sim.collapses.begin(neighbour, { style: 'pancake', cause: 'test' });
    expect(sim.collapses.active.length).toBe(1);
    run(sim, 20); // (the collapse is not being stepped, so it is still coming down)
    expect(sim.fireService.out.filter((t) => t.station === station.id).length).toBe(0);
    for (let t = 0; t < 40; t += 1 / 30) sim.collapses.step(1 / 30);
    run(sim, 30);
    expect(sim.fireService.out.length + sim.fireService.trucks.filter((t) => t.state === 'waiting' && t.fire < 0).length).toBeGreaterThan(0);
    expect(sim.fireService.out.length).toBeGreaterThan(0);
  });
});
