import { expect } from 'vitest';
import type { Theme } from '../themes/schema';
import { START_HOUR } from './clock';
import { ageOf } from './npc';
import { Simulation } from './simulation';
import { generateTerrain } from './terrain';

export const make = (theme: Theme, seed = 'npc') => new Simulation(generateTerrain(theme.terrain, seed), theme, seed);

/** Steps to an exact clock time on a given day (day 0 starts at 08:00). */
export function advanceTo(sim: Simulation, day: number, hour: number): void {
  const target = day + (hour - START_HOUR) / 24;
  if (target > sim.time) sim.step(target - sim.time);
}

/** Collects every invariant violation and asserts once (per-item expect() calls are far too slow at thousands of NPCs). */
export function checkNpcs(sim: Simulation): void {
  const { npcs, growth } = sim;
  const now = npcs.time;
  const bad: string[] = [];
  const check = (ok: boolean, msg: string) => {
    if (!ok && bad.length < 20) bad.push(msg);
  };
  const seen = new Set<number>();
  const residents = new Map<number, number>();
  const workers = new Map<number, number>();
  const students = new Map<number, number>();
  for (const n of npcs.npcs) {
    check(!seen.has(n.id), `duplicate npc ${n.id}`);
    seen.add(n.id);
    check(n.alive && npcs.npc(n.id) === n, `npc ${n.id} not registered`);
    for (const [k, v] of Object.entries(n.needs)) check(v >= 0 && v <= 1, `npc ${n.id} ${k}=${v}`);
    if (n.home >= 0) {
      const b = growth.building(n.home);
      check(!!b && growth.isUsable(b), `npc ${n.id} lives in a missing/unusable building`);
      check(!!b && growth.isHome(b), `npc ${n.id} lives in a ${b ? growth.styleOf(b).name : '?'}, which is not a home`);
      residents.set(n.home, (residents.get(n.home) ?? 0) + 1);
    }
    if (n.job >= 0) {
      const b = growth.building(n.job);
      check(!!b && growth.isUsable(b), `npc ${n.id} works in a missing/unusable building`);
      check(ageOf(n, now) >= 18, `child ${n.id} has a job`);
      workers.set(n.job, (workers.get(n.job) ?? 0) + 1);
    } else if (ageOf(n, now) < 18) check(n.profession === 'Child', `npc ${n.id} is a minor but a ${n.profession}`);
    if (n.school >= 0) {
      const b = growth.building(n.school);
      check(!!b && growth.isUsable(b) && growth.styleOf(b).role === 'school', `npc ${n.id} attends a missing/non-school building`);
      check(ageOf(n, now) >= 5 && ageOf(n, now) < 18, `npc ${n.id} at school but aged ${ageOf(n, now).toFixed(1)}`);
      students.set(n.school, (students.get(n.school) ?? 0) + 1);
    }
    check(n.health >= 0 && n.health <= 1, `npc ${n.id} health ${n.health}`);
    if (n.phase === 'travel') check(!!n.fromDoor && !!n.toDoor && n.arrive > n.depart && n.at === -1, `npc ${n.id} bad travel state`);
    if (n.phase === 'inside') check(n.at >= 0, `npc ${n.id} inside nowhere`);
    // relationships are mutual, never self-referential, and never both friend and enemy
    for (const [list, key] of [[n.family, 'family'], [n.friends, 'friends'], [n.enemies, 'enemies']] as const) {
      for (const id of list) {
        const other = npcs.npc(id);
        check(id !== n.id, `npc ${n.id} is their own ${key}`);
        check(!!other && other[key].includes(n.id), `${key} link ${n.id}->${id} is missing or not mutual`);
      }
    }
    for (const id of n.friends) check(!n.enemies.includes(id), `npc ${n.id} both friend and enemy of ${id}`);
  }
  for (const [id, count] of residents) {
    const b = growth.building(id)!;
    check(count <= Math.floor(growth.styleOf(b).perFloor * b.floors * 0.92), `building ${id} over-full with ${count} residents`);
  }
  for (const [id, count] of workers) {
    const b = growth.building(id)!;
    const style = growth.styleOf(b);
    check(count <= (style.staff ?? style.perFloor) * b.floors, `building ${id} has ${count} workers over capacity`);
  }
  for (const [id, count] of students) {
    const b = growth.building(id)!;
    check(count <= growth.styleOf(b).perFloor * b.floors, `school ${id} has ${count} students over capacity`);
  }
  expect(bad).toEqual([]);
}

