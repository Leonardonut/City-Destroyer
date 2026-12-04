import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import type { Npc } from './npc';
import { MAX_RAGDOLLS, RagdollWorld } from './physics';
import { BodyDirector } from './bodies';
import { advanceTo, make } from './testkit';

vi.setConfig({ testTimeout: 240000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

describe('people never vanish where the player can see them', () => {
  it('homeless citizens leave the city only once they are out of sight', () => {
    const sim = make(modern, 'vanish-homeless');
    advanceTo(sim, 4, 12);
    // nowhere to live: nobody can be re-housed, so the homeless are only waiting to leave
    (sim.npcs as unknown as { findHome: () => null }).findHome = () => null;
    let out: Npc[] = [];
    for (let h = 12; out.length < 6 && h < 40; h += 0.5) {
      advanceTo(sim, 4 + Math.floor(h / 24), h % 24);
      out = sim.npcs.npcs.filter((n) => n.phase !== 'inside' && !n.controlled && n.home >= 0 && sim.npcs.whereabouts(n).outdoors).slice(0, 6);
    }
    expect(out.length).toBeGreaterThanOrEqual(3);
    const ids = out.map((n) => n.id);
    const evict = () => {
      for (const n of out) {
        n.home = -1;
        n.homelessSince = sim.npcs.time - 20;
      }
    };

    // watched: they stay, however long they have been homeless
    sim.npcs.watched = () => true;
    evict();
    sim.npcs.syncHousing();
    expect(ids.filter((id) => !sim.npcs.npc(id)).length).toBe(0);

    // only the ones in view are kept (two who are not standing on the same spot as anyone else, so a spot tells them apart)
    const where = new Map(out.map((n) => [n.id, sim.npcs.whereabouts(n)]));
    const alone = out.filter((n) => out.every((o) => o === n || Math.hypot(where.get(o.id)!.x - where.get(n.id)!.x, where.get(o.id)!.z - where.get(n.id)!.z) > 3));
    expect(alone.length).toBeGreaterThanOrEqual(1);
    const keep = new Set(alone.slice(0, 2).map((n) => n.id));
    sim.npcs.watched = (x, z) => [...keep].some((id) => Math.hypot(where.get(id)!.x - x, where.get(id)!.z - z) < 1.5);
    sim.npcs.syncHousing();
    for (const id of ids) expect(!!sim.npcs.npc(id), `person ${id}`).toBe(keep.has(id));

    // and with nobody looking, anyone else still homeless goes
    evict();
    sim.npcs.watched = () => false;
    const left = ids.filter((id) => sim.npcs.npc(id));
    sim.npcs.syncHousing();
    expect(left.length).toBeGreaterThan(0);
    expect(left.filter((id) => sim.npcs.npc(id)).length).toBe(0);
  });
});

describe('a body is only taken away when there is nothing better to lose', () => {
  const look = { shirt: '#ff0000', pants: '#0000ff', hat: null, skin: 1 };
  const still = { x: 0, y: 0, z: 0 };

  it('makes room by taking the oldest corpse, not a living person who has been knocked down', () => {
    const w = new RagdollWorld(() => 0);
    w.spawn(1, look, 'knocked', 0, 0, 0, 0, still); // the oldest of all, and alive
    for (let i = 0; i < MAX_RAGDOLLS - 1; i++) w.spawn(100 + i, look, 'dead', i, 0, 0, 0, still);
    for (const r of w.list) r.age = r.id === 1 ? 50 : 10 + (r.id % 7); // (the knocked-down person is the oldest body)
    w.spawn(999, look, 'dead', 0, 0, 5, 0, still);
    expect(w.list.length).toBe(MAX_RAGDOLLS);
    expect(w.get(1)).toBeDefined(); // still there
    expect(w.get(999)).toBeDefined();
    expect(w.evicted.length).toBe(0);
  });

  it('when only the living are left, the person who loses their body is listed so they can be stood up', () => {
    const w = new RagdollWorld(() => 0);
    for (let i = 0; i < MAX_RAGDOLLS; i++) w.spawn(i, look, 'knocked', i, 0, 0, 0, still);
    w.get(7)!.age = 99; // (the longest down)
    w.spawn(500, look, 'knocked', 0, 0, 3, 0, still);
    expect(w.get(7)).toBeUndefined();
    expect(w.evicted.map((e) => e.id)).toEqual([7]);
  });

  it('the director stands such a person up again where they lay', () => {
    const sim = make(modern, 'vanish-evict');
    advanceTo(sim, 3, 12);
    const director = new BodyDirector(sim, () => ({ y: () => 0 }) as never, { poof: () => {}, stars: () => {} }, () => 'standard', modern.buildings.floorHeight);
    const [victim] = sim.npcs.npcs.filter((n) => n.phase === 'outside' && !n.controlled);
    if (!victim) return; // (nobody out in the open at this hour)
    const e = sim.npcs.knockDown(victim.id, { x: 0, y: 0, z: 0 })!;
    expect(e).not.toBeNull();
    director.update(1 / 30);
    expect(director.ragdolls.get(victim.id)).toBeDefined();
    director.ragdolls.remove(victim.id); // (taken away to make room)
    director.ragdolls.evicted.push({ id: victim.id, x: e.x, y: 0, z: e.z });
    director.update(1 / 30);
    expect(sim.npcs.npc(victim.id)?.controlled).toBe(false);
  });
});
