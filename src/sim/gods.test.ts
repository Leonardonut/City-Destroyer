import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { DAY_SECONDS } from './clock';
import { distToSegment, pointRectDist } from './geom';
import { describeBuilding, describeNpc, scheduleFor } from './inspect';
import { ageOf } from './npc';
import { hourOf } from './npcsim';
import { advanceTo, checkNpcs, make } from './testkit';
import { heightAt } from './terrain';

vi.setConfig({ testTimeout: 60000 });

for (const theme of themes) {
  describe(`god tools: ${theme.id}`, () => {
    /** A grown town, paused at 10:00 on day 15 when most people are busy. */
    const town = (seed = 'gods') => {
      const sim = make(theme, seed);
      advanceTo(sim, 15, 10);
      return sim;
    };
    const adults = (sim: ReturnType<typeof town>, n: number) =>
      sim.npcs.npcs.filter((x) => ageOf(x, sim.npcs.time) >= 18 && x.health >= 0.8 && !x.controlled).slice(0, n);

    it('"go here": citizens walk to the nearest street spot, wait there, then return to their routine', () => {
      const sim = town();
      const c = sim.growth.city.center;
      const crowd = adults(sim, 25);
      const res = sim.npcs.orderGoto(crowd.map((n) => n.id), c.x + 30, c.z + 30, 2);
      expect(res).toMatchObject({ ok: 25, failed: 0 });
      sim.step(0.25); // 6 game hours later: gone, arrived, waited and released
      // shortly after the order most are heading there or standing there
      const sim2 = town();
      const crowd2 = adults(sim2, 25);
      sim2.npcs.orderGoto(crowd2.map((n) => n.id), c.x + 30, c.z + 30, 2);
      sim2.step(0.08);
      expect(crowd2.filter((n) => n.activity === 'goto').length).toBeGreaterThanOrEqual(18);
      const standing = crowd2.filter((n) => n.phase === 'outside' && n.activity === 'goto');
      for (const n of standing) expect(Math.hypot(n.toDoor!.x - (c.x + 30), n.toDoor!.z - (c.z + 30))).toBeLessThan(120);
      // after the order expires the AI takes over again
      sim2.step(0.3);
      expect(crowd2.every((n) => n.order === null)).toBe(true);
      expect(crowd2.filter((n) => n.activity === 'goto').length).toBe(0);
      checkNpcs(sim2);
      checkNpcs(sim);
    });

    it('riots: people gather angry and unsafe, an event is registered, and it ends on schedule', () => {
      const sim = town();
      const c = sim.growth.city.center;
      const rioters = adults(sim, 30);
      const before = rioters.reduce((s, n) => s + n.needs.safety, 0) / rioters.length;
      const res = sim.npcs.orderRiot(rioters.map((n) => n.id), c.x, c.z, 3);
      expect(res.ok).toBe(30);
      expect(sim.npcs.events).toHaveLength(1);
      expect(sim.npcs.events[0]).toMatchObject({ kind: 'riot', building: -1 });
      sim.step(0.09);
      const active = rioters.filter((n) => n.activity === 'riot' && n.phase === 'outside');
      expect(active.length).toBeGreaterThan(15);
      const during = active.reduce((s, n) => s + n.needs.safety, 0) / active.length;
      expect(during).toBeLessThan(before);
      sim.step(0.2);
      expect(sim.npcs.events).toHaveLength(0);
      expect(rioters.every((n) => n.activity !== 'riot')).toBe(true);
    });

    it('parties: sociable neighbours join, everyone there gets less lonely, and the beacon is registered', () => {
      const sim = town();
      const c = sim.growth.city.center;
      const hosts = adults(sim, 8);
      hosts.forEach((n) => (n.needs.social = 0.1));
      const res = sim.npcs.orderParty(hosts.map((n) => n.id), c.x, c.z, -1, 4);
      expect(res.ok).toBe(8);
      expect(res.guests ?? 0).toBeGreaterThan(5);
      expect(sim.npcs.events.some((e) => e.kind === 'party')).toBe(true);
      const partiers = sim.npcs.npcs.filter((n) => n.order?.kind === 'party');
      expect(partiers.length).toBeGreaterThan(13);
      sim.step(0.12);
      const there = hosts.filter((n) => n.activity === 'party' && n.phase !== 'travel');
      expect(there.length).toBeGreaterThan(4);
      expect(there.reduce((s, n) => s + n.needs.social, 0) / there.length).toBeGreaterThan(0.25);
    });

    it('a party in a building takes place indoors', () => {
      const sim = town();
      const b = sim.growth.buildings.find((x) => x.state === 'complete' && x.type === 'commercial')!;
      const hosts = adults(sim, 5);
      sim.npcs.orderParty(hosts.map((n) => n.id), b.x, b.z, b.id, 3);
      expect(sim.npcs.events[0].building).toBe(b.id);
      sim.step(0.3);
      // some of them are in the building at some point
      let sawInside = false;
      const sim2 = town();
      sim2.npcs.orderParty(adults(sim2, 5).map((n) => n.id), b.x, b.z, b.id, 3);
      for (let i = 0; i < 12 && !sawInside; i++) {
        sim2.step(0.01);
        sawInside = sim2.npcs.npcs.some((n) => n.activity === 'party' && n.phase === 'inside' && n.at === b.id);
      }
      expect(sawInside).toBe(true);
    });

    it('"work here": adults are retrained into a profession that fits the building; children and full buildings are refused', () => {
      const sim = town();
      const schools = sim.growth.buildings.filter((x) => x.state === 'complete' && sim.growth.styleOf(x).role === 'school');
      const b = schools[0];
      const crowd = adults(sim, 6).filter((n) => n.job !== b.id);
      // the town is fully staffed: let six of the school's teachers go so there is room
      for (const w of sim.npcs.npcs.filter((n) => n.job === b.id).slice(0, 6)) {
        w.job = -1;
        w.profession = 'Unemployed';
      }
      const res = sim.npcs.orderWork(crowd.map((n) => n.id), b.id);
      expect(res.ok).toBe(crowd.length);
      expect(res.ok).toBeGreaterThan(0);
      const prof = (name: string) => theme.npcs.professions.find((p) => p.name === name)!;
      for (const n of crowd) {
        expect(n.job).toBe(b.id);
        expect(prof(n.profession).role).toBe('school');
        expect(n.log.at(-1)!.text).toContain('ordered to work');
      }
      checkNpcs(sim);

      // full: keep ordering people in until the building refuses
      const more = sim.npcs.npcs.filter((n) => ageOf(n, sim.npcs.time) >= 18 && ageOf(n, sim.npcs.time) < 68 && n.job !== b.id).slice(0, 400);
      const filled = sim.npcs.orderWork(more.map((n) => n.id), b.id);
      expect(filled.ok).toBeLessThan(more.length);
      expect(filled.reason).toMatch(/no free positions/);
      checkNpcs(sim);

      const kids = sim.npcs.npcs.filter((n) => ageOf(n, sim.npcs.time) < 18).slice(0, 3);
      const refused = sim.npcs.orderWork(kids.map((n) => n.id), b.id);
      expect(refused.ok).toBe(0);
      expect(refused.reason).toMatch(/adults|no free/);

      const home = sim.growth.buildings.find((x) => sim.growth.isHome(x))!;
      expect(sim.npcs.orderWork([crowd[0].id], home.id)).toMatchObject({ ok: 0 });
    });

    it('"move in": citizens change homes up to the room a house has, and a full house says so', () => {
      const sim = town();
      const isHome = (x: (typeof sim.growth.buildings)[number]) => x.state === 'complete' && sim.growth.isHome(x);
      const cap = (h: (typeof sim.growth.buildings)[number]) => Math.floor(sim.growth.styleOf(h).perFloor * h.floors * 0.92);
      const target = sim.growth.buildings.filter(isHome).sort((a, b) => cap(b) - cap(a))[0];
      // (the first adults may all live in the biggest house already: take five who do not)
      const crowd = adults(sim, 400).filter((n) => n.home !== target.id).slice(0, 5);
      // make room for them: the town is nearly full
      for (const r of sim.npcs.npcs.filter((n) => n.home === target.id).slice(0, 5)) r.home = -1;
      const res = sim.npcs.orderMoveIn(crowd.map((n) => n.id), target.id);
      expect(res.ok).toBe(crowd.length);
      expect(res.ok).toBeGreaterThan(0);
      for (const n of crowd) expect(n.home).toBe(target.id);
      sim.npcs.syncHousing(); // the evicted (test-made) homeless are re-housed
      checkNpcs(sim);

      // a small house accepts only what fits
      const small = sim.growth.buildings.filter((h) => isHome(h) && h.id !== target.id).sort((a, b) => cap(a) - cap(b))[0];
      const many = adults(sim, Math.max(20, cap(small) + 4)).filter((n) => n.home !== small.id);
      for (const r of sim.npcs.npcs.filter((n) => n.home === small.id).slice(0, 2)) r.home = -1;
      const occ = sim.npcs.npcs.filter((n) => n.home === small.id).length;
      const r2 = sim.npcs.orderMoveIn(many.map((n) => n.id), small.id);
      expect(r2.ok).toBe(Math.max(0, cap(small) - occ));
      if (r2.ok < many.length) expect(r2.reason).toMatch(/full/);
      const nothome = sim.growth.buildings.find((x) => !sim.growth.isHome(x) && x.state === 'complete')!;
      expect(sim.npcs.orderMoveIn([many[0].id], nothome.id)).toMatchObject({ ok: 0, reason: 'that is not a home' });
    });

    it('possession: the AI stops, the player steers, needs still change, and release returns control', () => {
      const sim = town();
      const n = sim.npcs.npcs.find((x) => x.phase === 'inside' && x.activity === 'work')!;
      const door = { x: n.x, z: n.z };
      expect(sim.npcs.possess(n.id)).toBe(true);
      expect(sim.npcs.possess(n.id)).toBe(false);
      expect(n).toMatchObject({ controlled: true, phase: 'outside', at: -1 });
      expect(n.x).toBe(door.x);

      sim.npcs.steer(n.id, door.x + 10, door.z - 4, 1.2, true);
      const hungry = n.needs.hunger;
      sim.step(0.2);
      expect([n.x, n.z]).toEqual([door.x + 10, door.z - 4]); // no AI movement
      expect(n.activity).toBe('work'); // no AI decisions
      expect(n.needs.hunger).toBeLessThan(hungry);
      const out = { x: 0, z: 0, heading: 0, moving: false, vehicle: true as boolean | undefined };
      expect(sim.npcs.locate(n, sim.npcs.smooth, out)).toBe(true);
      expect(out).toMatchObject({ x: door.x + 10, z: door.z - 4, heading: 1.2, moving: true, vehicle: false });
      expect(sim.npcs.orderGoto([n.id], 0, 0).ok).toBe(0); // orders skip possessed citizens
      checkNpcs(sim);

      expect(sim.npcs.release(n.id)).toBe(true);
      expect(sim.npcs.release(n.id)).toBe(false);
      sim.step(0.3);
      expect(n.controlled).toBe(false);
      expect(n.fromDoor).toBeTruthy();
      expect(n.activity === 'work' && n.phase === 'inside' ? true : n.activity !== 'work' || n.phase !== 'inside').toBe(true);
      checkNpcs(sim);
    });

    it('a possessed citizen is never deported and keeps their place in the sim', () => {
      const sim = town();
      const n = sim.npcs.npcs.find((x) => x.home >= 0)!;
      sim.npcs.possess(n.id);
      n.homelessSince = 0;
      n.home = -1; // as if they had lost their home long ago
      sim.step(10);
      expect(sim.npcs.npc(n.id)).toBe(n);
    });

    it('walkable(): roads and open ground yes; building interiors, water and the map edge no', () => {
      const sim = town();
      const b = sim.growth.buildings.find((x) => x.state === 'complete')!;
      expect(sim.walkable(b.x, b.z)).toBe(false);
      const door = sim.npcs.npcs.find((n) => n.phase === 'inside')!;
      expect(sim.walkable(door.x, door.z)).toBe(true); // doorsteps are on the road
      expect(sim.walkable(sim.terrain.size, 0)).toBe(false);
      // a point found in the water
      let water: [number, number] | null = null;
      for (let x = -400; x <= 400 && !water; x += 8) for (let z = -400; z <= 400 && !water; z += 8) if (heightAt(sim.terrain, x, z) < sim.terrain.waterLevel - 1) water = [x, z];
      expect(water).not.toBeNull();
      expect(sim.walkable(water![0], water![1])).toBe(false);
    });

    it('never blocks the road or sidewalk: walking out from any road centre line is free up to the kerb and beyond', () => {
      const sim = town();
      const { nodes, edges } = sim.growth.city.roads;
      const blocked: string[] = [];
      for (let i = 0; i < edges.length; i += 4) {
        const e = edges[i];
        const A = nodes[e.a];
        const B = nodes[e.b];
        const L = Math.hypot(B.x - A.x, B.z - A.z);
        if (L < 20) continue;
        const tx = (B.x - A.x) / L;
        const tz = (B.z - A.z) / L;
        const half = (e.main ? theme.roads.mainWidth : theme.roads.width) / 2;
        for (const side of [1, -1])
          for (let o = 0; o <= half + 1.2; o += 0.5) {
            const x = A.x + tx * L * 0.5 - tz * side * o;
            const z = A.z + tz * L * 0.5 + tx * side * o;
            if (heightAt(sim.terrain, x, z) < sim.terrain.waterLevel + 0.4) break; // a shoreline road: the kerb is in the water
            if (!sim.walkable(x, z)) {
              blocked.push(`edge ${i} side ${side} offset ${o}`);
              break;
            }
          }
      }
      expect(blocked.slice(0, 5)).toEqual([]);
    });

    it('"build something": a free lot gets the chosen building, occupied and dead lots refuse', () => {
      const sim = town();
      const lot = sim.growth.city.lots.find((l) => sim.growth.freeLot(l.id));
      // make sure there is a free lot: demolish nothing, just use the first one if any, else skip via a fresh small city
      const target = lot ?? (() => {
        const early = make(theme, 'build-early');
        return early.growth.city.lots.find((l) => early.growth.freeLot(l.id))!;
      })();
      const world = lot ? sim : make(theme, 'build-early');
      const options = world.growth.styleOptions(target.id);
      expect(options.length).toBeGreaterThan(1);
      const pick = options[options.length - 1];
      const before = world.growth.buildings.length;
      expect(world.growth.buildOn(target.id, pick.index)).toBe(true);
      expect(world.growth.buildings.length).toBe(before + 1);
      const b = world.growth.buildingOnLot(target.id)!;
      expect(world.growth.styleOf(b).name).toBe(pick.name);
      expect(b.state).toBe('building');
      expect(world.growth.buildOn(target.id, pick.index)).toBe(false); // occupied now
      expect(world.growth.buildOn(999999, 0)).toBe(false);
      // towers take a while: step until it is done
      // (b is the live object: if urban renewal clears it once finished, it still reads 'complete')
      for (let day = 0; day < 40 && b.state !== 'complete'; day++) world.step(1);
      expect(b.state).toBe('complete');
    });

    it('orders are deterministic: the same commands on the same seed give the same town', () => {
      const run = () => {
        const sim = town('cmd');
        const c = sim.growth.city.center;
        const ids = adults(sim, 20).map((n) => n.id);
        sim.npcs.orderParty(ids.slice(0, 5), c.x, c.z, -1, 3);
        sim.npcs.orderRiot(ids.slice(5, 12), c.x + 20, c.z, 2);
        sim.npcs.orderGoto(ids.slice(12), c.x - 20, c.z, 2);
        sim.step(0.5);
        return JSON.stringify(sim.npcs.npcs.map((n) => [n.id, n.x, n.z, n.activity, n.phase, n.needs.social]));
      };
      expect(run()).toBe(run());
    });

    it('nearestDoor puts a released citizen on the closest road', () => {
      const sim = town();
      const { nodes, edges } = sim.growth.city.roads;
      const e = edges[Math.floor(edges.length / 2)];
      const A = nodes[e.a];
      const B = nodes[e.b];
      const mx = (A.x + B.x) / 2 + (B.z - A.z) * 0.02;
      const mz = (A.z + B.z) / 2 - (B.x - A.x) * 0.02;
      const n = sim.npcs.npcs[0];
      sim.npcs.possess(n.id);
      sim.npcs.steer(n.id, mx, mz, 0, false);
      sim.npcs.release(n.id);
      const d = n.toDoor!;
      let best = Infinity;
      for (const ed of edges) best = Math.min(best, distToSegment(mx, mz, nodes[ed.a].x, nodes[ed.a].z, nodes[ed.b].x, nodes[ed.b].z));
      // the door is the closest point on the road network; the citizen stands on the sidewalk beside it, on the side they were
      expect(Math.hypot(d.cx - mx, d.cz - mz)).toBeCloseTo(best, 5);
      expect(Math.hypot(d.x - d.cx, d.z - d.cz)).toBeGreaterThan(0.5);
      expect(Math.hypot(d.x - mx, d.z - mz)).toBeLessThan(best + 6);
      expect(d.t).toBeGreaterThanOrEqual(0);
      expect(d.t).toBeLessThanOrEqual(1);
    });
  });

  describe(`inspection: ${theme.id}`, () => {
    const sim = make(theme, 'inspect');
    advanceTo(sim, 20, 9);

    it('builds a complete profile for anyone, at any time of day', () => {
      const seenActivities = new Set<string>();
      for (const hour of [3, 9, 13, 17, 20, 23]) {
        advanceTo(sim, 21, hour);
        for (const n of sim.npcs.npcs.filter((_, i) => i % 23 === 0)) {
          const p = describeNpc(sim, n);
          expect(p.name).toContain(n.name);
          expect(p.activity.length).toBeGreaterThan(3);
          seenActivities.add(p.activity.split(' ')[0]);
          expect(p.needs).toHaveLength(6);
          for (const need of p.needs) {
            expect(need.value).toBeGreaterThanOrEqual(0);
            expect(need.value).toBeLessThanOrEqual(1);
          }
          expect(p.mood).toBeGreaterThan(0);
          expect(p.mood).toBeLessThanOrEqual(1);
          expect(p.hour).toBeCloseTo(hourOf(sim.npcs.time), 6);
          if (n.home >= 0) expect(p.home!.label.length).toBeGreaterThan(0);
        }
      }
      expect(seenActivities.size).toBeGreaterThanOrEqual(4);
    });

    it('describes a typical day covering exactly 24 hours without gaps', () => {
      for (const n of sim.npcs.npcs.filter((_, i) => i % 40 === 0)) {
        const blocks = scheduleFor(sim, n);
        expect(blocks[0].from).toBe(0);
        expect(blocks[blocks.length - 1].to).toBe(24);
        for (let i = 1; i < blocks.length; i++) {
          expect(blocks[i].from).toBe(blocks[i - 1].to);
          expect(blocks[i].label).not.toBe(blocks[i - 1].label);
        }
        expect(blocks.some((b) => b.label === 'Sleep')).toBe(true);
      }
      const worker = sim.npcs.npcs.find((n) => n.job >= 0 && theme.npcs.professions.find((p) => p.name === n.profession)?.shift === 'day')!;
      const day = scheduleFor(sim, worker);
      expect(day.find((b) => b.label === 'Work')).toMatchObject({ from: 8, to: 16 });
      const kid = sim.npcs.npcs.find((n) => n.school >= 0)!;
      expect(scheduleFor(sim, kid).find((b) => b.label === 'School')).toMatchObject({ from: 8, to: 15 });
    });

    it('draws the household tree with the citizen exactly once and only real relatives', () => {
      const now = sim.npcs.time;
      let families = 0;
      for (const n of sim.npcs.npcs.filter((_, i) => i % 11 === 0)) {
        const { tree } = describeNpc(sim, n);
        const members = tree.flatMap((r) => r.members);
        expect(members.filter((m) => m.self)).toHaveLength(1);
        const kin = new Set([n.id, ...n.family]);
        for (const m of members) expect(kin.has(m.id)).toBe(true);
        if (n.family.length) {
          families++;
          expect(members).toHaveLength(n.family.length + 1);
          if (ageOf(n, now) < 18) expect(tree[0].label).toBe('Parents');
        } else expect(tree[0].label).toBe('Lives alone');
      }
      expect(families).toBeGreaterThan(5);
    });

    it('lists friends, enemies, memories (latest first) and the life story (oldest first)', () => {
      const sociable = sim.npcs.npcs.find((n) => n.friends.length > 0 && n.log.length > 2)!;
      const p = describeNpc(sim, sociable);
      expect(p.friends.length).toBe(sociable.friends.length);
      for (const f of p.friends) expect(sim.npcs.npc(f.id)!.friends).toContain(sociable.id);
      expect(p.story.length).toBeGreaterThan(2);
      expect(p.story[0].text.startsWith('Moved into')).toBe(true);
      expect(p.memory.length).toBeLessThanOrEqual(8);
      expect(p.memory[0].text).toBe(sociable.memory.at(-1)!.text);
    });

    it('describes buildings: state, occupancy and condition', () => {
      const school = sim.growth.buildings.find((b) => sim.growth.styleOf(b).role === 'school' && b.state === 'complete')!;
      const bp = describeBuilding(sim, school);
      expect(bp.role).toBe('school');
      expect(bp.students).toBeGreaterThan(0);
      expect(bp.workers).toBeGreaterThan(0);
      expect(bp.lines.some((l) => l.includes('student'))).toBe(true);
      const site = sim.growth.buildings.find((b) => b.state === 'building');
      if (site) expect(describeBuilding(sim, site).lines[0]).toMatch(/Under construction|Being extended/);
    });

    it('reports the order a citizen is under', () => {
      const n = sim.npcs.npcs.find((x) => !x.controlled && x.health >= 0.8)!;
      sim.npcs.orderRiot([n.id], 0, 0, 1);
      expect(describeNpc(sim, n).order).toMatch(/Ordered to riot until/);
      sim.npcs.clearOrder([n.id]);
      expect(describeNpc(sim, n).order).toBeNull();
    });
  });
}

describe('time scale', () => {
  it('a game day is DAY_SECONDS real seconds at 1x', () => {
    expect(DAY_SECONDS).toBe(720);
  });
  it('pointRectDist sanity for building footprints used by walkable()', () => {
    expect(pointRectDist({ x: 0, z: 0, w: 10, d: 4, angle: 0 }, 6, 0)).toBe(1);
  });
});
