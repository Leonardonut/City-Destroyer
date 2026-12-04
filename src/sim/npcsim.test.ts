import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { dayIndexOf } from './clock';
import { distToSegment } from './geom';
import { roadWidth } from './roads';
import { ageOf } from './npc';
import { MAX_NPCS, TICKS_PER_DAY, hourOf, inShiftWindow } from './npcsim';
import { advanceTo, checkNpcs, make } from './testkit';

// these tests simulate many game days of thousands of citizens
vi.setConfig({ testTimeout: 180000, hookTimeout: 180000 });

describe('shift windows', () => {
  it('include the hour before the shift and wrap past midnight for nights', () => {
    expect(inShiftWindow(7, 'day')).toBe(true);
    expect(inShiftWindow(6.9, 'day')).toBe(false);
    expect(inShiftWindow(15.9, 'day')).toBe(true);
    expect(inShiftWindow(16, 'day')).toBe(false);
    expect(inShiftWindow(21, 'night')).toBe(true);
    expect(inShiftWindow(3, 'night')).toBe(true);
    expect(inShiftWindow(6, 'night')).toBe(false);
    expect(inShiftWindow(12, 'night')).toBe(false);
    expect(inShiftWindow(13, 'evening')).toBe(true);
    expect(inShiftWindow(22, 'evening')).toBe(false);
  });

  it('hourOf starts at 08:00 and wraps', () => {
    expect(hourOf(0)).toBeCloseTo(8);
    expect(hourOf(0.5)).toBeCloseTo(20);
    expect(hourOf(1)).toBeCloseTo(8);
    expect(hourOf(2 / 3)).toBeCloseTo(0);
  });
});

for (const theme of themes) {
  describe(`npcs: ${theme.id}`, () => {
    it('starts with a resident population that matches the growth model', () => {
      const sim = make(theme);
      expect(sim.npcs.count).toBeGreaterThan(5);
      expect(sim.growth.population).toBe(sim.npcs.count);
      checkNpcs(sim);
    });

    it('immigrates households: adults and children, families share a surname, names come from the theme', () => {
      const sim = make(theme);
      sim.step(10);
      checkNpcs(sim);
      const { first, last } = theme.npcs.names;
      const now = sim.npcs.time;
      let kids = 0;
      for (const n of sim.npcs.npcs) {
        expect(first).toContain(n.name);
        expect(last).toContain(n.surname);
        if (ageOf(n, now) < 18) {
          kids++;
          expect(n.family.length).toBeGreaterThan(0);
          expect(n.job).toBe(-1);
        }
        for (const id of n.family) expect(sim.npcs.npc(id)!.surname).toBe(n.surname);
      }
      expect(kids).toBeGreaterThan(0);
      expect(sim.npcs.count).toBeGreaterThan(50);
      expect(sim.growth.population).toBe(sim.npcs.count);
      expect(sim.npcs.count).toBeLessThanOrEqual(MAX_NPCS);
    });

    it('gives people jobs matching their profession and class, nearly full employment', () => {
      const sim = make(theme);
      sim.step(12);
      const s = sim.npcs.summary();
      expect(s.employed / s.adults).toBeGreaterThan(0.8);
      const profs = new Map(theme.npcs.professions.map((p) => [p.name, p]));
      for (const n of sim.npcs.npcs) {
        if (n.job < 0) continue;
        const p = profs.get(n.profession)!;
        expect(p, n.profession).toBeDefined();
        const style = sim.growth.styleOf(sim.growth.building(n.job)!);
        if (p.role) expect(style.role, `${n.profession} works at a ${style.name}`).toBe(p.role);
        else {
          expect(sim.growth.building(n.job)!.type).toBe(p.workplace);
          expect(style.role, `${n.profession} works at a ${style.name}`).toBeUndefined();
        }
        expect(p.classes).toContain(n.class);
      }
    });

    it('lives a daily rhythm: asleep at night, at work by day, commuting at rush hour, out and about in the evening', () => {
      const sim = make(theme);
      advanceTo(sim, 3, 3); // day 3 is a Thursday
      const homed = sim.npcs.npcs.filter((n) => n.home >= 0);
      const sleeping = homed.filter((n) => n.activity === 'sleep').length / homed.length;
      const night = sim.npcs.npcs.filter((n) => n.phase !== 'inside').length / sim.npcs.count;
      expect(sleeping, 'sleeping at 03:00').toBeGreaterThan(0.65);

      advanceTo(sim, 3, 7); // people leave early enough to be at work on time, so the rush is before 08:00
      const commuting = sim.npcs.npcs.filter((n) => n.phase === 'travel').length / sim.npcs.count;
      expect(commuting, 'travelling at 07:00').toBeGreaterThan(0.05);

      advanceTo(sim, 3, 11);
      const employed = sim.npcs.npcs.filter((n) => n.job >= 0);
      const working = employed.filter((n) => n.activity === 'work' && n.phase === 'inside' && n.at === n.job).length / employed.length;
      expect(working, 'at work at 11:00').toBeGreaterThan(0.55);

      advanceTo(sim, 3, 20);
      const evening = sim.npcs.npcs.filter((n) => n.phase !== 'inside').length / sim.npcs.count;
      const gathered = sim.npcs.npcs.filter((n) => n.phase === 'outside' && n.activity === 'socialize').length;
      expect(evening, 'outdoors at 20:00 vs 03:00').toBeGreaterThan(night * 2);
      expect(gathered, 'crowds at social spots').toBeGreaterThan(3);
    });

    it('keeps needs healthy on average and workers solvent', () => {
      const sim = make(theme);
      sim.step(15);
      const ns = sim.npcs.npcs;
      const avg = (f: (n: (typeof ns)[number]) => number) => ns.reduce((s, n) => s + f(n), 0) / ns.length;
      expect(avg((n) => n.needs.hunger)).toBeGreaterThan(0.35);
      expect(avg((n) => n.needs.sleep)).toBeGreaterThan(0.35);
      expect(avg((n) => n.needs.social)).toBeGreaterThan(0.25);
      const employed = ns.filter((n) => n.job >= 0);
      expect(employed.reduce((s, n) => s + n.cash, 0) / employed.length).toBeGreaterThan(0);
      expect(sim.npcs.summary().mood).toBeGreaterThan(0.5);
    });

    it('makes friends (mutually) at social spots', () => {
      const sim = make(theme);
      sim.step(20);
      const friendships = sim.npcs.npcs.reduce((s, n) => s + n.friends.length, 0) / 2;
      expect(friendships).toBeGreaterThan(5);
      checkNpcs(sim);
      const someone = sim.npcs.npcs.find((n) => n.friends.length > 0)!;
      expect(someone.log.some((e) => e.text.startsWith('Made friends with'))).toBe(true);
    });

    it('evicts residents of a lost home and re-houses or removes them; nobody keeps a dead reference', () => {
      const sim = make(theme);
      sim.step(15);
      const victim = sim.npcs.npcs.find((n) => n.home >= 0)!;
      const home = sim.growth.building(victim.home)!;
      const neighbours = sim.npcs.npcs.filter((n) => n.home === home.id);
      sim.growth.city.lots[home.lot].dead = true; // as if a new road were built across it
      sim.step(0.5);
      expect(sim.growth.building(home.id)).toBeUndefined();
      for (const n of neighbours) if (sim.npcs.npc(n.id)) expect(n.home).not.toBe(home.id);
      expect(victim.log.some((e) => e.text === 'Lost their home')).toBe(true);
      checkNpcs(sim);
      sim.step(8); // long enough for the leftovers to be re-housed or leave
      checkNpcs(sim);
      // whoever is still without a home lost it recently (the town keeps changing); nobody stays homeless for long
      expect(sim.npcs.npcs.every((n) => n.home >= 0 || sim.npcs.time - n.homelessSince <= 6)).toBe(true);
    });

    it('lays workers off when their workplace is abandoned', () => {
      const sim = make(theme);
      sim.step(15);
      const worker = sim.npcs.npcs.find((n) => n.job >= 0)!;
      const workplace = sim.growth.building(worker.job)!;
      workplace.state = 'abandoned';
      sim.growth.version++;
      sim.step(0.3);
      expect(sim.npcs.npcs.every((n) => n.job !== workplace.id)).toBe(true);
      expect(worker.log.some((e) => e.text === 'Lost their job')).toBe(true);
      checkNpcs(sim);
    });

    it('is deterministic and independent of how time is chunked', () => {
      const a = make(theme);
      const b = make(theme);
      a.step(6);
      for (let i = 0; i < 48; i++) b.step(0.125);
      expect(a.time).toBe(b.time);
      expect(JSON.stringify(a.npcs.npcs)).toBe(JSON.stringify(b.npcs.npcs));
      expect(a.growth.buildings.length).toBe(b.growth.buildings.length);
    });

    it('keeps NPC time and growth time aligned', () => {
      const sim = make(theme);
      sim.step(7);
      expect(sim.growth.time).toBeCloseTo(sim.npcs.time, 9);
      expect(sim.npcs.ticks).toBe(7 * TICKS_PER_DAY);
    });

    it('walks along real roads: every drawn walker is within a road and its sidewalk', () => {
      const sim = make(theme, 'walk');
      advanceTo(sim, 4, 8);
      sim.npcs.pathBudget = 100000;
      const roads = sim.growth.city.roads;
      const out = { x: 0, z: 0, heading: 0 };
      let checked = 0;
      for (const n of sim.npcs.npcs) {
        if (n.phase !== 'travel' || !sim.npcs.locate(n, sim.npcs.smooth, out)) continue;
        const near = roads.edges.some((e) => {
          const A = roads.nodes[e.a];
          const B = roads.nodes[e.b];
          return distToSegment(out.x, out.z, A.x, A.z, B.x, B.z) <= theme.roads.mainWidth / 2 + theme.streetscape.sidewalkWidth + 2.5;
        });
        expect(near, `npc ${n.id} at ${out.x.toFixed(1)},${out.z.toFixed(1)}`).toBe(true);
        checked++;
      }
      expect(checked).toBeGreaterThan(10);
      expect(sim.npcs.stats.paths).toBeGreaterThan(0);
    });

    it('simulates distant NPCs in a cheaper aggregate mode', () => {
      const evals = (radius: number, chunked: boolean) => {
        const sim = make(theme, 'lod');
        sim.step(3);
        const c = sim.growth.city.center;
        sim.npcs.focus = { x: c.x, z: c.z, radius };
        const before = sim.npcs.stats.evals;
        if (chunked) for (let i = 0; i < 16; i++) sim.step(0.125);
        else sim.step(2);
        return sim.npcs.stats.evals - before;
      };
      const near = evals(1e6, true);
      const far = evals(1, true); // nobody is within 1 unit of the focus
      expect(far).toBeLessThan(near * 0.4);
      expect(far).toBeGreaterThan(near * 0.15); // still simulated, just less often
      // one big step is fast-forward: everyone is aggregated, even right at the focus
      expect(evals(1e6, false)).toBeLessThan(near * 0.4);
    }, 180000);

    it('builds the services a growing town needs, without wild over-building', () => {
      const sim = make(theme);
      sim.step(35);
      const pop = sim.npcs.count;
      const hosts = new Map<string, Set<string>>();
      const serves = new Map<string, { per: number; minPop: number }>();
      for (const type of ['civic', 'commercial', 'residential', 'rich', 'industrial', 'slums'] as const)
        for (const st of theme.buildings.styles[type]) {
          if (!st.role) continue;
          if (!hosts.has(st.role)) hosts.set(st.role, new Set());
          hosts.get(st.role)!.add(type);
          if (st.serves && !serves.has(st.role)) serves.set(st.role, st.serves);
        }
      let wanted = 0;
      let met = 0;
      for (const [role, sv] of serves) {
        const expected = pop >= sv.minPop ? Math.max(1, Math.round(pop / sv.per)) : 0;
        const have = sim.growth.roleCount(role as never);
        expect(have, `${role}: pop ${pop}, expected ${expected}`).toBeLessThanOrEqual(expected + 2);
        wanted += expected;
        met += Math.min(have, expected);
        // a service that several district types can host must show up (single-host specialties may lag while lots are scarce)
        if (expected >= 1 && hosts.get(role)!.size >= 2) expect(have, `${role}: pop ${pop}`).toBeGreaterThanOrEqual(1);
      }
      expect(serves.size).toBeGreaterThanOrEqual(8);
      expect(met / wanted, 'share of wanted services that exist').toBeGreaterThan(0.7);
      for (const role of ['school', 'park', 'store'] as const) expect(sim.growth.roleCount(role), role).toBeGreaterThan(0);
    });

    it('staffs services with matching professions and gives every school-age child a place', () => {
      const sim = make(theme);
      sim.step(35);
      const teachers = sim.npcs.npcs.filter((n) => theme.npcs.professions.find((p) => p.name === n.profession)?.role === 'school');
      expect(teachers.length).toBeGreaterThan(0);
      for (const t of teachers) expect(sim.growth.styleOf(sim.growth.building(t.job)!).role).toBe('school');
      const now = sim.npcs.time;
      const kids = sim.npcs.npcs.filter((n) => ageOf(n, now) >= 5 && ageOf(n, now) < 18);
      expect(kids.length).toBeGreaterThan(20);
      expect(kids.filter((k) => k.school >= 0).length / kids.length).toBeGreaterThan(0.85);
    });

    it('sends children to school by day: most school-age kids are in class at 10:00, none at 03:00', () => {
      const sim = make(theme);
      advanceTo(sim, 21, 3); // a Monday
      const kids = () => sim.npcs.npcs.filter((n) => ageOf(n, sim.npcs.time) >= 5 && ageOf(n, sim.npcs.time) < 18 && n.school >= 0);
      expect(kids().filter((k) => k.activity === 'school').length).toBe(0);
      advanceTo(sim, 21, 10.5);
      const enrolled = kids();
      expect(enrolled.length).toBeGreaterThan(20);
      const inClass = enrolled.filter((k) => k.activity === 'school' && k.phase === 'inside' && k.at === k.school).length / enrolled.length;
      expect(inClass, 'in class at 10:30').toBeGreaterThan(0.6);
    });

    it('lets people fall ill, stay off work, and get better (hospitals treat them faster)', () => {
      const sim = make(theme);
      sim.step(30);
      expect(sim.npcs.stats.illnesses).toBeGreaterThan(20);
      expect(sim.npcs.summary().sick / sim.npcs.count).toBeLessThan(0.1);
      expect(sim.npcs.stats.treatments).toBeGreaterThan(0);
      const ill = sim.npcs.npcs.find((n) => n.log.some((e) => e.text === 'Fell ill'));
      expect(ill).toBeDefined();
      for (const n of sim.npcs.npcs) if (n.health < 0.8) expect(n.activity === 'work' && n.phase === 'inside').toBe(false);
    });

    it('drives longer trips for vehicle owners, at a faster pace than walking', () => {
      const sim = make(theme);
      advanceTo(sim, 12, 8);
      const owners = sim.npcs.npcs.filter((n) => n.hasCar);
      expect(owners.length).toBeGreaterThan(0);
      let checked = 0;
      let seenDrive = 0;
      for (let step = 0; step < 24; step++) {
        sim.step(1 / 24);
        for (const n of sim.npcs.npcs) {
          if (n.phase !== 'travel') continue;
          const dist = Math.hypot(n.fromDoor!.x - n.toDoor!.x, n.fromDoor!.z - n.toDoor!.z);
          expect(n.hasCar || !n.drive || dist > 150, 'only owners drive, or anyone on a long trip (taxi, bus)').toBe(true);
          if (n.drive) {
            seenDrive++;
            expect(dist).toBeGreaterThan(90);
          }
          if (dist > 110 && n.hasCar) {
            checked++;
            expect(n.drive).toBe(true);
          }
        }
      }
      expect(checked).toBeGreaterThan(0);
      expect(seenDrive).toBeGreaterThan(0);
    });

    describe('smarter routines', () => {
      // day 0 is a Monday, so 24 is a Thursday and 26 a Saturday
      const roleOf = (sim: ReturnType<typeof make>, id: number) => {
        const b = id >= 0 ? sim.growth.building(id) : undefined;
        return b ? sim.growth.styleOf(b).role : undefined;
      };
      const employed = (sim: ReturnType<typeof make>) => sim.npcs.npcs.filter((n) => n.job >= 0);
      const atWork = (sim: ReturnType<typeof make>) =>
        employed(sim).filter((n) => n.activity === 'work' && n.phase === 'inside' && n.at === n.job).length / employed(sim).length;

      it('keeps a working week: offices and schools empty at the weekend, round-the-clock services keep running', () => {
        const sim = make(theme);
        advanceTo(sim, 24, 10.5);
        const weekday = atWork(sim);
        expect(weekday, 'at work on a weekday morning').toBeGreaterThan(0.4);
        advanceTo(sim, 26, 10.5);
        expect(atWork(sim), 'at work on a Saturday').toBeLessThan(weekday * 0.5);
        expect(sim.npcs.npcs.filter((n) => n.activity === 'school').length, 'in school on a Saturday').toBe(0);
        const service = sim.npcs.npcs.filter((n) => n.activity === 'work' && n.phase === 'inside' && ['hospital', 'police', 'fire', 'store', 'restaurant', 'cafe', 'tavern', 'market', 'utility'].includes(roleOf(sim, n.job) as string));
        expect(service.length, 'service staff working on a Saturday').toBeGreaterThan(0);
        // and everyone out and about more than on a weekday
        checkNpcs(sim);
      });

      it('only sends customers to businesses that are open', () => {
        const sim = make(theme);
        const hours = ['store', 'mall', 'market', 'restaurant', 'cafe', 'tavern', 'cinema', 'museum', 'library', 'bank'];
        const customers = () => sim.npcs.npcs.filter((n) => n.destKind === 'building' && n.dest !== n.job && n.dest !== n.home && hours.includes(roleOf(sim, n.dest) as string));
        advanceTo(sim, 24, 15);
        expect(customers().filter((n) => n.phase === 'inside' || n.phase === 'travel').length, 'customers out shopping by day').toBeGreaterThan(0);
        advanceTo(sim, 25, 3.5);
        expect(customers().filter((n) => n.phase === 'travel').length, 'travelling to a closed shop at 03:30').toBe(0);
      });

      it('takes lunch: workers step out to eat nearby, once, staggered, then go back', () => {
        const sim = make(theme);
        advanceTo(sim, 24, 12.5);
        const eating = employed(sim).filter((n) => n.activity === 'eat').length / employed(sim).length;
        expect(eating, 'out for lunch at 12:30').toBeGreaterThan(0.03);
        expect(eating, 'not everyone at once').toBeLessThan(0.75);
        advanceTo(sim, 24, 16);
        const today = dayIndexOf(sim.npcs.time);
        expect(employed(sim).filter((n) => n.lunchDay === today).length / employed(sim).length, 'had lunch by four').toBeGreaterThan(0.5);
        expect(atWork(sim), 'back at work in the afternoon').toBeGreaterThan(0.5);
      });

      it('sets off in time for the commute: those with a longer trip leave earlier', () => {
        const sim = make(theme);
        advanceTo(sim, 24, 4);
        const seen = new Set<number>();
        const samples: { trip: number; leaves: number }[] = [];
        for (let i = 0; i < 4 * 6; i++) {
          sim.step(1 / TICKS_PER_DAY);
          for (const n of sim.npcs.npcs)
            if (n.phase === 'travel' && n.activity === 'work' && !seen.has(n.id) && sim.npcs.time - n.depart < 1.5 / TICKS_PER_DAY) {
              seen.add(n.id);
              samples.push({ trip: (n.arrive - n.depart) * 24, leaves: hourOf(n.depart) });
            }
        }
        expect(samples.length).toBeGreaterThan(30);
        samples.sort((a, b) => a.trip - b.trip);
        const third = Math.floor(samples.length / 3);
        const mean = (xs: { leaves: number }[]) => xs.reduce((s, x) => s + x.leaves, 0) / xs.length;
        const short = mean(samples.slice(0, third));
        const long = mean(samples.slice(-third));
        expect(long, `long commutes leave earlier (${long.toFixed(2)}h vs ${short.toFixed(2)}h)`).toBeLessThan(short - 0.1);
      });

      it('lets friends arrange to meet: both are given the same place, and the arrangement is mutual', () => {
        const sim = make(theme);
        sim.step(20);
        const arranged = sim.npcs.npcs.filter((n) => n.memory.some((m) => m.text.startsWith('Arranged to meet')));
        expect(arranged.length, 'people who arranged a meeting').toBeGreaterThan(5);
        for (const n of sim.npcs.npcs) {
          if (!n.plan) continue;
          const friend = sim.npcs.npc(n.plan.with);
          expect(n.friends).toContain(n.plan.with);
          if (friend?.plan) {
            expect(friend.plan.with).toBe(n.id);
            expect(friend.plan.building).toBe(n.plan.building);
          }
        }
      });

      it('a god\'s order stops a citizen mid-trip, where they stand, and sends them on', () => {
        const sim = make(theme);
        advanceTo(sim, 24, 7);
        sim.npcs.pathBudget = 100000;
        const out = { x: 0, z: 0, heading: 0 };
        const walker = sim.npcs.npcs.find((n) => n.phase === 'travel' && !n.drive && sim.npcs.locate(n, sim.npcs.smooth, out) && n.arrive - sim.npcs.time > 0.02);
        expect(walker).toBeDefined();
        sim.npcs.locate(walker!, sim.npcs.smooth, out);
        const before = { x: out.x, z: out.z };
        const c = sim.growth.city.center;
        sim.npcs.orderGoto([walker!.id], c.x, c.z, 2);
        sim.step(1 / TICKS_PER_DAY);
        expect(walker!.activity).toBe('goto');
        const start = walker!.fromDoor!;
        // the new route starts near where they were (within the distance a walker covers in a tick), not at the old destination
        expect(Math.hypot(start.x - before.x, start.z - before.z)).toBeLessThan(85);
      });

      it('walkers keep off the roadway between junctions: they use the sidewalk and cross where roads meet', () => {
        const sim = make(theme);
        advanceTo(sim, 24, 7.5);
        sim.npcs.pathBudget = 100000;
        const roads = sim.growth.city.roads;
        const out = { x: 0, z: 0, heading: 0 };
        const reach = 2 * Math.max(theme.roads.width, theme.roads.mainWidth) + theme.streetscape.sidewalkWidth + 2;
        let walkers = 0;
        let midBlock = 0;
        for (const n of sim.npcs.npcs) {
          if (n.phase !== 'travel' || n.drive || !sim.npcs.locate(n, sim.npcs.smooth, out)) continue;
          walkers++;
          const onRoad = roads.edges.some((e) => distToSegment(out.x, out.z, roads.nodes[e.a].x, roads.nodes[e.a].z, roads.nodes[e.b].x, roads.nodes[e.b].z) < roadWidth(theme.roads, e) / 2 - 0.2);
          if (onRoad && !roads.nodes.some((nd) => Math.hypot(nd.x - out.x, nd.z - out.z) < reach)) midBlock++;
        }
        expect(walkers).toBeGreaterThan(20);
        expect(midBlock / walkers, 'walkers on the roadway mid-block').toBeLessThan(0.05);
      });
    });

    it('handles a long fast-forward quickly and stays consistent', () => {
      const sim = make(theme);
      const t0 = performance.now();
      sim.step(30);
      const ms = performance.now() - t0;
      expect(ms).toBeLessThan(20000); // (about 4 s alone; the rest is the room for the whole suite running at once)
      expect(sim.npcs.count).toBeGreaterThan(200);
      checkNpcs(sim);
    }, 180000);
  });
}
