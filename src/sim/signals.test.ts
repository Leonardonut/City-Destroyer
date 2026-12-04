import { describe, expect, it } from 'vitest';
import { themes } from '../themes';
import { CityGrowth } from './growth';
import { makeRng } from './rng';
import { roadWidth } from './roads';
import { Router, progress, isWaiting, pointAlong, type Door } from './routing';
import { SIGNAL_CYCLE, Signals } from './signals';
import { generateTerrain } from './terrain';
import { advanceTo, make } from './testkit';

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

describe('signal phases', () => {
  const terrain = generateTerrain(modern.terrain, 'sig');
  const growth = new CityGrowth(terrain, modern, 'sig');
  growth.step(15);
  const { roads } = growth.city;
  const half = (e: number) => roadWidth(modern.roads, roads.edges[e]) / 2;
  const sig = new Signals(roads, true, half);
  const nodes = roads.nodes.filter((n) => sig.isSignalled(n.id));
  const rng = makeRng('phases');

  it('only signals junctions where three or more roads meet, and only when the theme has them', () => {
    expect(nodes.length).toBeGreaterThan(5);
    for (const n of roads.nodes) expect(sig.isSignalled(n.id)).toBe(sig.armsOf(n.id).length >= 3);
    const off = new Signals(roads, false, half);
    expect(roads.nodes.some((n) => off.isSignalled(n.id))).toBe(false);
    expect(modern.streetscape.signals).toBe(true);
  });

  it('never shows green to both phases, always yellow before red, and gives each phase a fair share', () => {
    const counts = { green: [0, 0], yellow: [0, 0], red: [0, 0] };
    for (let i = 0; i < 4000; i++) {
      const n = rng.pick(nodes).id;
      const t = rng.range(0, 40);
      const a = sig.light(n, 0, t);
      const b = sig.light(n, 1, t);
      expect(a === 'green' && b === 'green').toBe(false);
      if (a === 'green') expect(b).toBe('red'); // the other phase is stopped while one is green
      if (b === 'green') expect(a).toBe('red');
      counts[a][0]++;
      counts[b][1]++;
    }
    for (const g of [0, 1]) {
      expect(counts.green[g] / 4000).toBeGreaterThan(0.35);
      expect(counts.green[g] / 4000).toBeLessThan(0.45);
      expect(counts.yellow[g] / 4000).toBeGreaterThan(0.03);
      expect(counts.yellow[g] / 4000).toBeLessThan(0.09);
    }
    // a light goes green -> yellow -> red in that order, never green straight to red
    const n = nodes[0].id;
    let last = sig.light(n, 0, 0);
    for (let t = 0; t < SIGNAL_CYCLE * 3; t += SIGNAL_CYCLE / 400) {
      const now = sig.light(n, 0, t);
      if (now !== last) expect(`${last}>${now}`).toMatch(/green>yellow|yellow>red|red>green/);
      last = now;
    }
  });

  it('lets pedestrians walk only across a road whose traffic is stopped, while the cross street has green', () => {
    for (let i = 0; i < 4000; i++) {
      const n = rng.pick(nodes).id;
      const t = rng.range(0, 40);
      const g = rng.int(0, 1);
      if (sig.walk(n, g, t) === 'walk') {
        expect(sig.light(n, g, t)).toBe('red');
        expect(sig.light(n, 1 - g, t)).toBe('green');
      }
    }
  });

  it('finds the next green and next walk exactly', () => {
    for (let i = 0; i < 1000; i++) {
      const n = rng.pick(nodes).id;
      const t = rng.range(0, 40);
      const g = rng.int(0, 1) as 0 | 1;
      const go = sig.nextGreen(n, g, t);
      expect(go).toBeGreaterThanOrEqual(t);
      expect(go - t).toBeLessThanOrEqual(SIGNAL_CYCLE);
      expect(sig.light(n, g, go)).toBe('green');
      if (sig.light(n, g, t) === 'green') expect(go).toBe(t);
      else expect(sig.light(n, g, go - 1e-6)).not.toBe('green');
      const w = sig.nextWalk(n, g, t);
      expect(sig.walk(n, g, w)).toBe('walk');
      expect(w - t).toBeLessThanOrEqual(SIGNAL_CYCLE);
    }
  });

  it('puts opposite roads in one phase and crossing roads in the other', () => {
    let checked = 0;
    for (const n of nodes) {
      const arms = sig.armsOf(n.id);
      const dir = arms.map((e) => {
        const o = roads.nodes[roads.edges[e].a === n.id ? roads.edges[e].b : roads.edges[e].a];
        return Math.atan2(o.z - n.z, o.x - n.x);
      });
      for (let i = 0; i < arms.length; i++)
        for (let j = i + 1; j < arms.length; j++) {
          const d = Math.abs(Math.atan2(Math.sin(dir[i] - dir[j]), Math.cos(dir[i] - dir[j])));
          if (Math.abs(d - Math.PI) < 0.2) expect(sig.groupOf(n.id, arms[i])).toBe(sig.groupOf(n.id, arms[j]));
          if (Math.abs(d - Math.PI / 2) < 0.1) {
            expect(sig.groupOf(n.id, arms[i])).not.toBe(sig.groupOf(n.id, arms[j]));
            checked++;
          }
        }
    }
    expect(checked).toBeGreaterThan(5);
  });

  it('stops cars short of the crosswalk, clear of the junction', () => {
    for (const n of nodes) {
      const widest = Math.max(...sig.armsOf(n.id).map(half));
      expect(sig.stopDistance(n.id)).toBeGreaterThan(widest + 5);
      expect(sig.stopDistance(n.id)).toBeLessThan(widest + 12);
    }
  });
});

describe('signals along routes', () => {
  const terrain = generateTerrain(modern.terrain, 'gates');
  const growth = new CityGrowth(terrain, modern, 'gates');
  growth.step(20);
  const { roads, lots } = growth.city;
  const half = (e: number) => roadWidth(modern.roads, roads.edges[e]) / 2;
  const sig = new Signals(roads, true, half);
  const router = new Router(roads, { half, sidewalk: modern.streetscape.sidewalkWidth, signals: sig });
  const live = lots.filter((l) => !l.dead);
  const rng = makeRng('routes');
  const doorOfLot = (id: number): Door => {
    const l = lots[id];
    const e = roads.edges[l.edge];
    const A = roads.nodes[e.a];
    const B = roads.nodes[e.b];
    const L2 = (B.x - A.x) ** 2 + (B.z - A.z) ** 2;
    const t = Math.min(1, Math.max(0, ((l.x - A.x) * (B.x - A.x) + (l.z - A.z) * (B.z - A.z)) / L2));
    return router.doorAt(l.edge, t, `l${id}`, l.side);
  };

  it('gives a car a gate at every signalled junction it drives through, in order, on the road it arrives by', () => {
    let junctions = 0;
    for (let i = 0; i < 80; i++) {
      const a = doorOfLot(rng.pick(live).id);
      const b = doorOfLot(rng.pick(live).id);
      if (a.edge === b.edge) continue;
      const base = router.route(a, b);
      const path = router.followPath(base, a, b, 'drive');
      const gates = path.gates!;
      expect(gates).toBeDefined();
      const crossed = base.edges!.slice(1).map((e, k) => {
        const prev = base.edges![k];
        const ea = roads.edges[prev];
        const eb = roads.edges[e];
        return prev === e ? -1 : ea.a === eb.a || ea.a === eb.b ? ea.a : ea.b === eb.a || ea.b === eb.b ? ea.b : -1;
      });
      const want = crossed.filter((n) => n >= 0 && sig.isSignalled(n));
      expect(gates.map((g) => g.node)).toEqual(want);
      junctions += want.length;
      gates.forEach((g, k) => {
        expect(g.kind).toBe('car');
        expect(g.clear).toBeGreaterThan(g.stop);
        if (k > 0) expect(g.stop).toBeGreaterThan(gates[k - 1].stop);
        expect(g.stop).toBeLessThan(path.len);
      });
    }
    expect(junctions).toBeGreaterThan(30);
  });

  it('gives a walker a gate wherever the sidewalk route crosses a road at a signalled junction, and none mid-block', () => {
    let crossings = 0;
    for (let i = 0; i < 80; i++) {
      const a = doorOfLot(rng.pick(live).id);
      const b = doorOfLot(rng.pick(live).id);
      if (a.edge === b.edge) continue;
      const path = router.followPath(router.route(a, b), a, b, 'walk');
      for (const g of path.gates!) {
        expect(g.kind).toBe('ped');
        expect(sig.isSignalled(g.node)).toBe(true);
        expect(g.stop).toBeGreaterThanOrEqual(-3);
        expect(g.clear).toBeGreaterThan(g.stop);
        expect(g.clear).toBeLessThanOrEqual(path.len + 3);
        crossings++;
      }
    }
    expect(crossings).toBeGreaterThan(20);
  });

  it('adds no gates when signals are off', () => {
    const off = new Router(roads, { half, sidewalk: 3 });
    const a = doorOfLot(live[0].id);
    const b = doorOfLot(live[live.length - 1].id);
    expect(off.followPath(off.route(a, b), a, b, 'drive').gates).toBeUndefined();
  });
});

describe('citizens obey the signals', () => {
  const sim = make(modern, 'obey');
  advanceTo(sim, 24, 7.5);
  sim.npcs.pathBudget = 100000;
  const out = { x: 0, z: 0, heading: 0 };
  const travellers = sim.npcs.npcs.filter((n) => n.phase === 'travel' && sim.npcs.locate(n, sim.npcs.smooth, out));
  const withSignals = travellers.filter((n) => n.path?.timeline);

  it('has drivers and walkers whose routes meet signals', () => {
    expect(withSignals.length).toBeGreaterThan(20);
    expect(withSignals.some((n) => n.drive && n.hasCar)).toBe(true);
    expect(withSignals.some((n) => !n.drive)).toBe(true);
  });

  it('never starts through a junction on red or "don\'t walk"', () => {
    const bad: string[] = [];
    for (const n of withSignals) {
      const path = n.path!;
      const { t, s } = path.timeline!;
      for (const g of path.gates!) {
        if (g.stop <= 1e-6) continue; // they set off from a doorstep already past the curb: nothing to wait for
        // the moment the traveller leaves the stop line / curb: the last moment they are at or before it
        let pass = -1;
        for (let i = 0; i < s.length; i++) if (s[i] <= g.stop + 1e-9) pass = i;
        if (pass < 0 || pass === s.length - 1) continue;
        const i = pass;
        pass = s[i] >= g.stop - 1e-9 ? t[i] : t[i] + ((t[i + 1] - t[i]) * (g.stop - s[i])) / (s[i + 1] - s[i]);
        if (pass < 0) continue;
        const state = g.kind === 'car' ? sim.npcs.signals.light(g.node, g.group, pass + 1e-7) : sim.npcs.signals.walk(g.node, g.group, pass + 1e-7);
        // a car released on green may reach the line as it turns yellow (the tail of a long queue); nobody goes on red or don't-walk
        const allowed = g.kind === 'car' ? state !== 'red' : state === 'walk';
        if (!allowed) bad.push(`npc ${n.id} passes a ${g.kind} gate on ${state}`);
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });

  it('keeps timelines sane: monotone in time and distance, from the start to the end of the route', () => {
    for (const n of withSignals) {
      const { t, s } = n.path!.timeline!;
      expect(s[0]).toBe(0);
      expect(s[s.length - 1]).toBeCloseTo(n.path!.len, 6);
      for (let i = 1; i < t.length; i++) {
        expect(t[i]).toBeGreaterThanOrEqual(t[i - 1] - 1e-12);
        expect(s[i]).toBeGreaterThanOrEqual(s[i - 1] - 1e-12);
      }
    }
  });

  it('queues cars at a red light one behind another, not all on one spot', () => {
    const at = new Map<string, { x: number; z: number }[]>();
    for (const n of withSignals) {
      if (!n.drive) continue;
      const path = n.path!;
      const { t, s } = path.timeline!;
      for (let i = 1; i < t.length; i++) {
        if (!(s[i] === s[i - 1] && t[i] - t[i - 1] > 1e-6)) continue;
        const gate = path.gates!.find((g) => g.stop >= s[i] - 1e-9 && g.stop - s[i] < 70 && sim.npcs.signals.nextGreen(g.node, g.group, t[i - 1] + 1e-9) <= t[i] + 1e-6);
        if (!gate) continue;
        const o = { x: 0, z: 0, heading: 0 };
        pointAlong(path, s[i], o);
        const key = `${gate.node}:${gate.group}:${Math.round(t[i] * 1e5)}:${n.id % 2}`;
        const list = at.get(key) ?? [];
        list.push({ x: o.x, z: o.z });
        at.set(key, list);
      }
    }
    // (a queue longer than a block can hold spills into the previous stretch and its tail must overlap; look at ones that fit)
    const queues = [...at.values()].filter((l) => l.length >= 3 && l.length <= 9);
    expect(queues.length).toBeGreaterThan(0);
    let overlapping = 0;
    let pairs = 0;
    for (const list of queues)
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
          pairs++;
          if (Math.hypot(list[i].x - list[j].x, list[i].z - list[j].z) < 2) overlapping++;
        }
    expect(overlapping / pairs, 'queued cars standing on top of each other').toBeLessThan(0.33); // (a statistical check: the queue limit of 13 places puts the tail of a very long queue on one spot)
  });

  it('really waits: some travellers stand still at a red light, and a waiting walker is not "moving"', () => {
    let waiting = 0;
    for (const n of withSignals) {
      const { t, s } = n.path!.timeline!;
      for (let i = 1; i < t.length; i++)
        if (s[i] === s[i - 1] && t[i] - t[i - 1] > 1e-6) {
          waiting++;
          const mid = (t[i] + t[i - 1]) / 2;
          expect(isWaiting(n.path!, mid)).toBe(true);
          expect(progress(n.path!, mid, 0)).toBeCloseTo(s[i], 9);
          break;
        }
    }
    expect(waiting).toBeGreaterThan(3);
  });
});
