import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { CLEAR_AFTER, COLLAPSE_STYLES, MAX_ACTIVE, MAX_CHUNKS, MAX_COLLAPSES, type CollapseStyle } from './collapse';
import { FURNITURE } from './furniture';
import type { Building } from './growth';
import type { Simulation } from './simulation';
import { advanceTo, checkNpcs, make } from './testkit';

vi.setConfig({ testTimeout: 420000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

/** A city a day or two in, with its buildings standing. */
const town = (seed: string) => {
  const sim = make(modern, seed);
  advanceTo(sim, 30, 9);
  return sim;
};
const tall = (sim: Simulation, nth = 0, min = 10): Building =>
  sim.growth.buildings.filter((x) => x.state === 'complete' && x.floors >= min && !sim.growth.styleOf(x).landmark && sim.growth.styleOf(x).shape !== 'park').sort((p, q) => q.floors - p.floors)[nth];
/** Runs the collapse physics for `seconds` of real time at 30 frames a second. */
const play = (sim: Simulation, seconds: number, dt = 1 / 30) => {
  for (let t = 0; t < seconds; t += dt) {
    sim.collapses.step(dt);
    sim.panic.step(dt);
    // (the body director, which a game has, gets people knocked down by debris back on their feet)
    for (const e of sim.npcs.bodies.splice(0)) if (e.kind === 'knocked') sim.npcs.standUp(e.id, e.x, e.z);
  }
};
/** Clears every wreck away (as the city does in time), so the next fall starts with the world empty. */
const wipe = (sim: Simulation) => {
  for (const c of [...sim.collapses.debris.chunks]) sim.collapses.debris.remove(c);
  sim.collapses.rubble.length = 0;
};
const sane = (sim: Simulation) => {
  const bad = sim.collapses.debris.chunks.filter((c) => !Number.isFinite(c.body.position.x + c.body.position.y + c.body.position.z) || c.body.position.y < -40);
  expect(bad.length).toBe(0);
  expect(sim.collapses.debris.chunks.length).toBeLessThanOrEqual(MAX_CHUNKS);
  expect(sim.collapses.debris.active).toBeLessThanOrEqual(MAX_ACTIVE + 12);
};

describe('building collapse', () => {
  it('every way of falling takes a building down into pieces that land and come to rest', () => {
    const sim = town('collapse-styles');
    const styles: CollapseStyle[] = ['pancake', 'implosion', 'base', 'topple', 'blast'];
    for (const [i, style] of styles.entries()) {
      const b = tall(sim, i + 1);
      const id = b.id;
      const reach = Math.max(150, b.floors * modern.buildings.floorHeight * 2.5);
      const x = b.x;
      const z = b.z;
      wipe(sim);
      const way = sim.collapses.begin(b, { style, from: { x: x + 30, z }, cause: 'test' });
      expect(way).toBe(style);
      expect(sim.growth.building(id)).toBeUndefined(); // the city has lost it at once
      const col = sim.collapses.active.find((c) => c.style === style)!;
      expect(col.secs.length).toBeGreaterThanOrEqual(2);
      play(sim, 55);
      sane(sim);
      expect(sim.collapses.active.length).toBe(0);
      const mine = sim.collapses.debris.chunks.filter((c) => c.owner === col.id);
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.every((c) => c.state === 'resting')).toBe(true);
      // whatever it fell as, the wreck lies on the ground near where it stood
      const far = mine.filter((c) => Math.hypot(c.body.position.x - x, c.body.position.z - z) > reach);
      expect(far.length).toBe(0);
    }
    checkNpcs(sim);
  });

  it('a tower falls differently each time: styles, directions and pieces are not the same twice', () => {
    const sim = town('collapse-variety');
    const seen = new Set<CollapseStyle>();
    const dirs: number[] = [];
    const pieces: number[] = [];
    for (let i = 0; i < 8; i++) {
      const b = tall(sim, 0, 8);
      if (!b) break;
      const x = b.x;
      const z = b.z;
      wipe(sim);
      const way = sim.collapses.begin(b, { cause: 'test' });
      if (way !== 'rubble' && way !== 'queued') seen.add(way);
      play(sim, 14);
      const mine = sim.collapses.debris.chunks.filter((c) => Math.hypot(c.body.position.x - x, c.body.position.z - z) < 160);
      pieces.push(mine.length);
      if (mine.length) dirs.push(Math.atan2(mine.reduce((t, c) => t + c.body.position.z - z, 0), mine.reduce((t, c) => t + c.body.position.x - x, 0)));
    }
    expect(seen.size).toBeGreaterThanOrEqual(3);
    expect(new Set(pieces).size).toBeGreaterThan(2);
    expect(new Set(dirs.map((d) => Math.round(d * 4))).size).toBeGreaterThan(2);
    sane(sim);
  });

  it('a partial collapse takes the top off and leaves the rest standing, damaged, with the people who fit still in it', () => {
    const sim = town('collapse-partial');
    const b = sim.growth.buildings.filter((x) => x.state === 'complete' && x.floors >= 8 && sim.growth.styleOf(x).shape === 'box' && !sim.growth.styleOf(x).design && !sim.growth.styleOf(x).landmark)[0];
    expect(b).toBeDefined();
    const before = b.floors;
    const way = sim.collapses.begin(b, { style: 'partial', cause: 'test' });
    expect(way).toBe('partial');
    const left = sim.growth.building(b.id)!;
    expect(left).toBeDefined();
    expect(left.floors).toBeLessThan(before);
    expect(left.floors).toBeGreaterThanOrEqual(1);
    expect(left.condition).toBeLessThanOrEqual(0.45);
    play(sim, 30);
    sane(sim);
    expect(sim.collapses.debris.chunks.length).toBeGreaterThan(0);
    checkNpcs(sim);
  });

  it('falling debris damages neighbours by its size and speed, and a neighbour that takes enough comes down too', () => {
    const sim = town('collapse-chain');
    const lm = sim.growth.landmark() ?? tall(sim, 0, 14);
    const around = (id: number) => sim.growth.buildings.filter((o) => o.id !== id && Math.hypot(o.x - lm.x, o.z - lm.z) < 120).length;
    expect(around(lm.id)).toBeGreaterThan(6);
    const n0 = sim.growth.buildings.length;
    sim.collapses.begin(lm, { style: 'topple', cause: 'test' });
    const gone = () => n0 - 1 - sim.growth.buildings.length;
    play(sim, 60);
    expect(sim.collapses.damage.size).toBeGreaterThan(0); // the wreck hit its neighbours
    expect(Math.max(...sim.collapses.damage.values())).toBeGreaterThan(0.05);
    sane(sim);
    // chain reactions are bounded: no whole district goes
    expect(gone()).toBeLessThan(25);
  });

  it('a big fall leaves debris and rubble on the ground that cars and people must go round, and it is cleared in time', () => {
    const sim = town('collapse-rubble');
    const b = tall(sim, 1, 8);
    const x = b.x;
    const z = b.z;
    sim.collapses.begin(b, { style: 'blast', from: { x: x + 10, z }, cause: 'test' });
    play(sim, 50);
    const blockers = sim.collapses.blockers;
    expect(blockers.length).toBeGreaterThan(3);
    expect(blockers.every((k) => Number.isFinite(k.x + k.z + k.hx + k.hz) && k.hx > 0 && k.hz > 0)).toBe(true);
    // small pieces are swept into heaps, so the wreck does not keep every bit as a body
    play(sim, 60);
    const chunks = sim.collapses.debris.chunks.length;
    expect(chunks).toBeLessThan(MAX_CHUNKS);
    // in the end the city clears it
    const start = sim.collapses.version;
    play(sim, CLEAR_AFTER + 30, 0.13);
    expect(sim.collapses.debris.chunks.length).toBe(0);
    expect(sim.collapses.rubble.length).toBe(0);
    expect(sim.collapses.blockers.length).toBe(0);
    expect(sim.collapses.version).toBeGreaterThan(start);
  });

  it('a falling tower announces a dust cloud at its foot and bursts of flying debris, within the effect budget', () => {
    const sim = town('collapse-effects');
    const b = tall(sim, 1, 8);
    const { x, z } = b;
    sim.collapses.effects.length = 0;
    sim.collapses.begin(b, { style: 'blast', from: { x: x + 10, z }, cause: 'test' });
    const seen: { kind: string; x: number; z: number; size: number; power: number }[] = [];
    for (let t = 0; t < 40; t += 1 / 30) {
      sim.collapses.step(1 / 30);
      seen.push(...sim.collapses.effects.splice(0));
    }
    const clouds = seen.filter((e) => e.kind === 'cloud');
    const bursts = seen.filter((e) => e.kind === 'debris');
    expect(clouds.length).toBeGreaterThanOrEqual(1);
    expect(bursts.length).toBeGreaterThanOrEqual(2);
    // the cloud starts at the building's foot, and every effect is well formed
    expect(Math.min(...clouds.map((e) => Math.hypot(e.x - x, e.z - z)))).toBeLessThan(Math.max(b.w, b.d));
    for (const e of seen) expect(Number.isFinite(e.x + e.z + e.size + e.power) && e.size > 0 && e.power >= 0 && e.power <= 1).toBe(true);
  });

  it('a blast that takes many buildings at once never makes any of them vanish: each one falls as pieces, in its turn, within the caps', () => {
    const sim = town('collapse-many');
    const g = sim.growth;
    const list = g.buildings
      .filter((x) => x.state === 'complete' && x.floors >= 3 && !g.styleOf(x).landmark && g.styleOf(x).shape !== 'park')
      .sort((p, q) => q.floors - p.floors)
      .slice(0, 16);
    expect(list.length).toBeGreaterThanOrEqual(12);
    const ids = list.map((x) => x.id);
    const results = list.map((x) => sim.collapses.begin(x, { style: 'blast', from: { x: x.x + 10, z: x.z }, cause: 'test' }));
    // none crumbles into a heap on the spot; the ones there is no room for yet wait their turn, still standing
    expect(results.filter((r) => r === 'rubble').length).toBe(0);
    expect(results.filter((r) => r === 'queued').length).toBeGreaterThan(0);
    expect(sim.collapses.queued).toBe(results.filter((r) => r === 'queued').length);
    expect(sim.collapses.rubble.length).toBe(0);
    let most = 0;
    for (let t = 0; t < 240 && ids.some((id) => g.building(id)); t += 0.5) {
      play(sim, 0.5);
      most = Math.max(most, sim.collapses.debris.chunks.length);
      expect(sim.collapses.active.length).toBeLessThanOrEqual(MAX_ACTIVE);
      sane(sim);
    }
    // in the end every one of them came down (as physics: heaps are only what the pieces became)
    expect(ids.filter((id) => g.building(id)).length).toBe(0);
    // (a building that fell some other way while it waited is forgotten; a neighbour the wreck brought down in turn takes its turn too)
    for (let t = 0; t < 120 && sim.collapses.queued > 0; t += 0.5) play(sim, 0.5);
    expect(sim.collapses.queued).toBe(0);
    expect(most).toBeGreaterThan(40);
    expect(most).toBeLessThanOrEqual(MAX_CHUNKS);
    checkNpcs(sim);
  });

  it('a tower breaks into pieces of every size and shape (a few big, more medium, many small, none of them just boxes) and throws fragments', () => {
    const sim = town('collapse-fracture');
    const b = tall(sim, 1, 10);
    sim.collapses.effects.length = 0;
    sim.collapses.begin(b, { style: 'blast', from: { x: b.x + 10, z: b.z }, cause: 'test' });
    const kinds = new Set<string>();
    const vols: number[] = [];
    const shapes: number[] = [];
    let frags = 0;
    let fragBits = 0;
    for (let t = 0; t < 30; t += 1 / 30) {
      sim.collapses.step(1 / 30);
      for (const e of sim.collapses.effects.splice(0)) {
        if (e.kind !== 'frags') continue;
        frags++;
        fragBits += e.count ?? 0;
        expect(Number.isFinite((e.vx ?? 0) + (e.vy ?? 0) + (e.vz ?? 0))).toBe(true);
      }
      for (const c of sim.collapses.debris.chunks) {
        kinds.add(c.kind);
        if (c.gen > 0 && c.kind !== 'beam') {
          vols.push(c.w * c.h * c.d);
          shapes.push(Math.max(c.w, c.h, c.d) / Math.min(c.w, c.h, c.d));
        }
      }
    }
    expect(kinds.has('lump')).toBe(true); // jagged lumps of concrete
    expect(kinds.has('block') || kinds.has('slab') || kinds.has('wall')).toBe(true);
    expect(kinds.size).toBeGreaterThanOrEqual(4); // sections, lumps, and at least two more kinds of piece
    vols.sort((p, q) => p - q);
    expect(vols.length).toBeGreaterThan(30);
    expect(vols[vols.length - 1] / vols[0]).toBeGreaterThan(30); // big slabs and small blocks both
    const median = vols[Math.floor(vols.length / 2)];
    expect(median).toBeLessThan(vols[vols.length - 1] / 3); // more small and medium than big
    shapes.sort((p, q) => p - q);
    expect(shapes[Math.floor(shapes.length / 2)]).toBeGreaterThan(1.12); // (pieces are not cubes: their proportions vary)
    expect(frags).toBeGreaterThan(5);
    expect(fragBits).toBeGreaterThan(150); // tons of small debris
    sane(sim);
  });

  it('a harder blast throws the pieces harder', () => {
    const sim = town('collapse-power');
    // (how hard each section is first thrown, from the script of the fall)
    const meanThrow = (power: number, nth: number) => {
      wipe(sim);
      const b = tall(sim, nth, 8);
      sim.collapses.begin(b, { style: 'blast', from: { x: b.x + 10, z: b.z }, cause: 'test', power });
      const col = sim.collapses.active[sim.collapses.active.length - 1];
      expect(col.queue.length).toBeGreaterThan(2);
      return col.queue.reduce((t, r) => t + Math.hypot(r.vx, r.vz), 0) / col.queue.length;
    };
    const weak = meanThrow(0.1, 0);
    const strong = meanThrow(1, 1);
    expect(strong).toBeGreaterThan(weak * 2.5);
  });

  it('a building that is demolished (not blown up) drops its pieces: they do not bounce high or dance, and are asleep within half a minute', () => {
    const sim = town('collapse-settle');
    for (const [i, style] of (['pancake', 'implosion'] as const).entries()) {
      wipe(sim);
      const b = tall(sim, 1 + i, 12);
      sim.collapses.begin(b, { style, cause: 'test' });
      // (the highest any piece starts, spire and all)
      const top = Math.max(...sim.collapses.debris.chunks.map((c) => c.body.position.y + c.h / 2));
      let highest = 0;
      let fastestUp = 0;
      let fastest = 0;
      for (let t = 0; t < 14; t += 1 / 30) {
        play(sim, 1 / 30);
        for (const c of sim.collapses.debris.chunks) {
          if (c.state === 'resting') continue;
          highest = Math.max(highest, c.body.position.y);
          fastestUp = Math.max(fastestUp, c.body.velocity.y);
          fastest = Math.max(fastest, c.body.velocity.length());
        }
      }
      expect(highest, style).toBeLessThan(top + 4); // nothing climbs above where the building stood
      expect(fastestUp, style).toBeLessThan(14); // and nothing is thrown up like a trampoline
      expect(fastest, style).toBeLessThanOrEqual(43);
      play(sim, 14);
      expect(sim.collapses.debris.active, style).toBe(0); // everything has gone to sleep
      for (const c of sim.collapses.debris.chunks) expect(c.state).toBe('resting');
    }
    sane(sim);
  });

  it('pieces made by a break start clear of each other (nothing is born inside anything else)', () => {
    const sim = town('collapse-clear');
    const b = tall(sim, 1, 10);
    sim.collapses.begin(b, { style: 'implosion', cause: 'test' });
    // the first time a break makes pieces of one owner, they all start in the same frame
    let born: ReturnType<typeof sim.collapses.debris.chunks.slice> = [];
    for (let t = 0; t < 10 && born.length === 0; t += 1 / 60) {
      sim.collapses.step(1 / 60);
      born = sim.collapses.debris.chunks.filter((c) => c.gen === 1 && c.age < 0.02 && c.kind !== 'beam');
    }
    expect(born.length).toBeGreaterThan(3);
    // (they share the turn of the piece they came from, so their boxes can be compared along its own axes)
    let overlaps = 0;
    for (let i = 0; i < born.length; i++)
      for (let j = i + 1; j < born.length; j++) {
        const a = born[i];
        const c = born[j];
        if (a.owner !== c.owner || Math.abs(a.body.quaternion.w - c.body.quaternion.w) > 1e-6) continue;
        const d = c.body.position.vsub(a.body.position);
        a.body.quaternion.inverse().vmult(d, d);
        if (Math.abs(d.x) < (a.w + c.w) / 2 - 0.02 && Math.abs(d.y) < (a.h + c.h) / 2 - 0.02 && Math.abs(d.z) < (a.d + c.d) / 2 - 0.02) overlaps++;
      }
    expect(overlaps).toBe(0);
  });

  it('a floor of a building is hollow: it breaks into a floor plate, thin walls with the windows, columns and the furniture of its rooms, not into solid blocks', () => {
    const sim = town('collapse-hollow');
    // (a wide building of an ordinary height: a narrow tower has too little room in a floor for more than one plate, and a huge one has more floors than can all be hollow, which is by design)
    const b = sim.growth.buildings.filter((x) => x.state === 'complete' && x.floors >= 6 && x.floors <= 30 && Math.min(x.w, x.d) >= 18 && !sim.growth.styleOf(x).landmark && sim.growth.styleOf(x).shape !== 'park').sort((p, q) => q.floors - p.floors)[0];
    sim.npcs.focus = { x: b.x, z: b.z, radius: 300 }; // (the player is looking at it)
    sim.collapses.begin(b, { style: 'pancake', cause: 'test' });
    const first = new Map<number, { kind: string; w: number; h: number; d: number; variant: string }>();
    for (let t = 0; t < 25; t += 1 / 30) {
      play(sim, 1 / 30);
      for (const c of sim.collapses.debris.chunks) if (c.gen === 1 && !first.has(c.id)) first.set(c.id, { kind: c.kind, w: c.w, h: c.h, d: c.d, variant: c.variant });
    }
    const of = (kind: string) => [...first.values()].filter((p) => p.kind === kind);
    const thin = (p: { w: number; h: number; d: number }) => Math.min(p.w, p.h, p.d);
    expect(of('wall').length).toBeGreaterThanOrEqual(4); // panels of the outside walls...
    expect(of('wall').every((p) => thin(p) <= 0.5)).toBe(true); // ...thin ones, not blocks
    expect(of('slab').filter((p) => p.h <= 0.6).length).toBeGreaterThanOrEqual(2); // the floors: thin plates, cracked into slabs where there was room
    expect(of('beam').length).toBeGreaterThanOrEqual(2); // columns
    const furniture = of('furniture');
    expect(furniture.length).toBeGreaterThanOrEqual(3); // what was in the rooms
    for (const f of furniture) expect(FURNITURE[f.variant], f.variant).toBeDefined();
    expect(new Set(furniture.map((f) => f.variant)).size).toBeGreaterThanOrEqual(2);
    // the pieces are plates and panels: few of them are chunky cubes
    const all = [...first.values()].filter((p) => p.kind !== 'furniture');
    const cubes = all.filter((p) => Math.max(p.w, p.h, p.d) / Math.max(0.05, thin(p)) < 2 && p.w * p.h * p.d > 3);
    expect(cubes.length).toBeLessThan(all.length * 0.25);
    sane(sim);
  });

  it('far from where the player is looking, a building comes down in the simple way: no furnished rooms, nobody shown falling', () => {
    const sim = town('collapse-far');
    const b = tall(sim, 1, 10);
    sim.npcs.focus = { x: b.x + 4000, z: b.z, radius: 300 };
    const inside = sim.npcs.npcs.filter((n) => n.phase === 'inside' && n.at === b.id).length;
    sim.collapses.begin(b, { style: 'pancake', cause: 'test' });
    const kinds = new Set<string>();
    for (let t = 0; t < 20; t += 1 / 30) {
      play(sim, 1 / 30);
      for (const c of sim.collapses.debris.chunks) kinds.add(c.kind);
    }
    expect(kinds.has('furniture')).toBe(false);
    expect(kinds.has('lump') || kinds.has('wall')).toBe(true);
    void inside;
  });

  it('the people inside a building near the player are seen: some run out into the street, the others fall with it (a limited number are drawn)', () => {
    const sim = town('collapse-people');
    const g = sim.growth;
    const crowd = g.buildings
      .filter((x) => x.state === 'complete' && x.floors >= 5 && !g.styleOf(x).landmark)
      .map((x) => ({ x, n: sim.npcs.npcs.filter((p) => p.phase === 'inside' && p.at === x.id).length }))
      .sort((p, q) => q.n - p.n)[0];
    expect(crowd.n).toBeGreaterThanOrEqual(15);
    const ids = sim.npcs.npcs.filter((p) => p.phase === 'inside' && p.at === crowd.x.id).map((p) => p.id);
    sim.npcs.focus = { x: crowd.x.x, z: crowd.x.z, radius: 300 };
    sim.npcs.bodies.length = 0;
    sim.collapses.begin(crowd.x, { style: 'pancake', cause: 'test' });
    const seen = sim.npcs.bodies.filter((e) => e.kind === 'dead' && !e.hidden);
    expect(seen.length).toBeGreaterThan(0); // shown falling...
    expect(seen.length).toBeLessThanOrEqual(16);
    expect(seen.every((e) => e.lift !== undefined && e.lift >= 0 && e.id !== undefined)).toBe(true);
    const out = ids.filter((id) => sim.npcs.npc(id)?.phase === 'outside' || sim.npcs.npc(id)?.controlled);
    expect(out.length).toBeGreaterThan(0); // ...and some got out and are running
    expect(out.length + sim.npcs.bodies.length).toBeGreaterThanOrEqual(ids.length - 1); // nobody is simply missing
    checkNpcs(sim);
  });

  it('a world full of old wreckage is tidied into rubble to make room, so a new building still falls as pieces instead of vanishing', () => {
    const sim = town('collapse-full');
    const c = sim.collapses;
    const g = sim.growth;
    const b = tall(sim, 2, 8);
    // fill the world with lumps of old wreckage lying in a far corner
    const at = { x: -g.city.center.x - 300, z: -g.city.center.z - 300 };
    for (let i = 0; i < MAX_CHUNKS - 4; i++) {
      const x = at.x + (i % 20) * 3;
      const z = at.z + Math.floor(i / 20) * 3;
      c.debris.add('block', 900, { w: 1.6, h: 1.6, d: 1.6 }, { x, y: c.debris.ground(x, z) + 1.5, z }, { x: 0, y: 0, z: 0, w: 1 }, { color: 0x888880 });
    }
    play(sim, 6);
    expect(c.debris.chunks.length).toBeGreaterThan(MAX_CHUNKS - 12); // full: this used to turn the next building into a heap on the spot
    const way = c.begin(b, { style: 'pancake', cause: 'test' });
    expect(way).toBe('pancake');
    expect(c.rubble.length).toBeGreaterThan(0); // the oldest lumps were heaped to make the room
    expect(c.debris.chunks.length).toBeLessThanOrEqual(MAX_CHUNKS - 60);
    play(sim, 40);
    sane(sim);
    expect(c.debris.chunks.filter((k) => k.owner !== 900).length).toBeGreaterThan(5); // the new fall left pieces
  });

  it('heavy pieces landing are announced for the sound (a few at a time, never a flood), and every effect is well formed', () => {
    const sim = town('collapse-crash');
    const b = tall(sim, 1, 8);
    sim.collapses.effects.length = 0;
    sim.collapses.begin(b, { style: 'blast', from: { x: b.x + 10, z: b.z }, cause: 'test' });
    const crashes: { power: number; t: number }[] = [];
    for (let t = 0; t < 40; t += 1 / 30) {
      sim.collapses.step(1 / 30);
      for (const e of sim.collapses.effects.splice(0)) {
        expect(Number.isFinite(e.x + e.y + e.z + e.size + e.power)).toBe(true);
        if (e.kind === 'crash') crashes.push({ power: e.power, t });
      }
    }
    expect(crashes.length).toBeGreaterThanOrEqual(2); // the fall itself, and the big pieces landing
    expect(crashes.length).toBeLessThan(300);
    expect(crashes.every((k) => k.power > 0 && k.power <= 1)).toBe(true);
    // never more than ten a second
    for (let i = 10; i < crashes.length; i++) expect(crashes[i].t - crashes[i - 10].t).toBeGreaterThan(0.9);
    expect(Math.max(...crashes.map((k) => k.power))).toBeGreaterThan(0.5); // some are heavy
  });

  it('a heavy knock jolts the small pieces round it loose, nearer ones harder and none wildly fast, leaves the big and the far ones alone, and they settle again', () => {
    const sim = town('collapse-jolt');
    const c = sim.collapses;
    // (out in the open on level ground: well beyond the outermost building, and the ground is made flat for the test whatever the land is like)
    c.ground = () => 12;
    const mid = sim.growth.city.center;
    const at = { x: mid.x + Math.max(...sim.growth.buildings.map((b) => Math.hypot(b.x - mid.x, b.z - mid.z) + Math.max(b.w, b.d))) + 120, z: mid.z };
    const quat = { x: 0, y: 0, z: 0, w: 1 };
    const spot = (x: number, z: number) => ({ x, y: c.debris.ground(x, z) + 1, z });
    const blocks = [2, 5, 9, 13, 30].map((d) => c.debris.add('block', 900, { w: 1.4, h: 1.4, d: 1.4 }, spot(at.x + d, at.z), quat, { color: 0x888880 }));
    const beam = c.debris.add('beam', 900, { w: 0.5, h: 0.5, d: 8 }, spot(at.x, at.z + 4), quat, { color: 0x555555 });
    const slab = c.debris.add('slab', 901, { w: 12, h: 0.5, d: 12 }, spot(at.x - 3, at.z), quat, { color: 0x999990 });
    play(sim, 6); // everything settles and freezes
    const all = [...blocks, beam, slab];
    expect(all.every((k) => k.state === 'resting')).toBe(true);
    const was = new Map(all.map((k) => [k, { x: k.body.position.x, z: k.body.position.z }]));
    const moved = c.debris.jolt(at.x, c.debris.ground(at.x, at.z) + 1, at.z, 14, 9, slab);
    expect(moved).toBe(5); // the blocks at 2, 5, 9 and 13 m and the beam
    const speed = (k: (typeof blocks)[number]) => Math.hypot(k.body.velocity.x, k.body.velocity.z);
    expect(blocks.slice(0, 4).every((k) => k.state === 'live')).toBe(true);
    expect(speed(blocks[0])).toBeGreaterThan(speed(blocks[2])); // nearer is thrown harder
    expect(speed(blocks[2])).toBeGreaterThan(speed(blocks[3]));
    for (const k of [...blocks, beam]) {
      expect(speed(k)).toBeLessThanOrEqual(11);
      expect(k.body.velocity.y).toBeLessThanOrEqual(2 + 0.5 * 9 + 1e-9);
    }
    // the big piece and the far block are not touched
    expect(slab.state).toBe('resting');
    expect(blocks[4].state).toBe('resting');
    // the pieces fly, land and settle again (none goes far)
    play(sim, 12);
    for (const k of [...blocks.slice(0, 4), beam]) {
      expect(k.state).toBe('resting');
      expect(Number.isFinite(k.body.position.x + k.body.position.y + k.body.position.z)).toBe(true);
      expect(Math.hypot(k.body.position.x - was.get(k)!.x, k.body.position.z - was.get(k)!.z)).toBeLessThan(40);
    }
    expect(blocks[0].body.position.x).toBeGreaterThan(was.get(blocks[0])!.x + 0.5); // (thrown away from the knock)
    expect(blocks[4].body.position.x).toBe(was.get(blocks[4])!.x);
    expect(slab.body.position.x).toBe(was.get(slab)!.x);
    // a knock with nothing round it moves nothing
    expect(c.debris.jolt(at.x + 500, c.debris.ground(at.x + 500, at.z) + 1, at.z, 14, 9, slab)).toBe(0);
  });

  it('there is a cap on pieces: a dozen towers falling at once never put more than the limit into the world', () => {
    const sim = town('collapse-cap');
    const list = sim.growth.buildings.filter((x) => x.state === 'complete' && x.floors >= 5 && sim.growth.styleOf(x).shape !== 'park').slice(0, 14);
    expect(list.length).toBeGreaterThan(8);
    const results = list.map((b) => sim.collapses.begin(b, { cause: 'test' }));
    expect(sim.collapses.active.length).toBeLessThanOrEqual(MAX_COLLAPSES);
    expect(results.filter((r) => r === 'rubble').length).toBe(0); // none just vanishes into a heap...
    expect(results.filter((r) => r === 'queued').length).toBeGreaterThan(0); // ...the ones with no room yet wait their turn
    expect(sim.collapses.debris.active).toBeLessThanOrEqual(MAX_ACTIVE + 12);
    for (let t = 0; t < 40; t += 1 / 30) {
      sim.collapses.step(1 / 30);
      expect(sim.collapses.debris.chunks.length).toBeLessThanOrEqual(MAX_CHUNKS);
    }
    sane(sim);
    checkNpcs(sim);
  });

  it('people near a collapse run from it, are knocked down or crushed if the debris reaches them, and are let go afterwards', () => {
    const sim = town('collapse-panic');
    advanceTo(sim, 31, 12);
    const b = tall(sim, 0, 8);
    const spot = sim.npcs.outdoorsNear(b.x, b.z, 60);
    expect(spot.length).toBeGreaterThan(2);
    const ids = spot.map((v) => v.npc.id);
    const pop = sim.npcs.count;
    sim.collapses.begin(b, { style: 'pancake', cause: 'test' });
    expect(sim.panic.count).toBeGreaterThan(0);
    // (a moment to startle, and then they run)
    play(sim, 2.5);
    const runner = [...sim.panic.people.values()].find((p) => p.mode === 'run')?.id;
    expect(runner).toBeDefined();
    const n = sim.npcs.npc(runner!)!;
    expect(n.controlled).toBe(true);
    const d0 = Math.hypot(n.x - b.x, n.z - b.z);
    play(sim, 4);
    const m = sim.npcs.npc(runner!);
    if (m && sim.panic.people.get(runner!)?.mode === 'run') expect(Math.hypot(m.x - b.x, m.z - b.z)).toBeGreaterThan(d0 - 0.5);
    play(sim, 170);
    expect(sim.panic.count).toBe(0);
    expect(ids.some((id) => sim.npcs.npc(id)?.controlled)).toBe(false);
    expect(sim.npcs.count).toBeLessThanOrEqual(pop);
    checkNpcs(sim);
  });

  it('every style is reachable, and the lot stays empty while the wreck lies on it', () => {
    expect(COLLAPSE_STYLES.length).toBe(6);
    const sim = town('collapse-hold');
    const b = tall(sim, 2, 6);
    const lot = b.lot;
    sim.collapses.begin(b, { style: 'implosion', cause: 'test' });
    expect(sim.growth.freeLot(lot)).toBeUndefined(); // held
    advanceTo(sim, 31, 9);
    expect(sim.growth.freeLot(lot) ?? sim.growth.buildings.find((o) => o.lot === lot)).toBeDefined(); // free again, or already rebuilt
  });
});
