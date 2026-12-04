import { beforeAll, describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { BodyDirector, type BodyFx, type Violence } from './bodies';
import { Ground } from './ground';
import { heightAt } from './terrain';
import { LETHAL_IMPACT, MAX_RAGDOLLS, RagdollWorld, CORPSE_SECONDS } from './physics';
import type { Simulation } from './simulation';
import { advanceTo, checkNpcs, make } from './testkit';
import { Weather } from './weather';
import { DAY_SECONDS } from './clock';

vi.setConfig({ testTimeout: 240000, hookTimeout: 240000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

/** People walking about out of doors at a busy hour. */
function walkers(sim: Simulation, n: number) {
  const out: { id: number; x: number; z: number }[] = [];
  for (const npc of sim.npcs.npcs) {
    const w = sim.npcs.whereabouts(npc);
    if (w.outdoors && !npc.controlled && npc.phase === 'travel' && !npc.drive) out.push({ id: npc.id, x: w.x, z: w.z });
    if (out.length >= n) break;
  }
  return out;
}

/** Runs the hazards forward `seconds` of game time, in frame-sized steps. */
const run = (sim: Simulation, seconds: number, dt = 0.25) => {
  for (let t = 0; t < seconds; t += dt) sim.hazards.step(dt);
};

describe('themes dress the powers', () => {
  it('the city sends an orbital laser, and a possessed citizen carries a pistol', () => {
    expect(modern.powers.disaster.kind).toBe('laser');
    expect(modern.powers.weapon.kind).toBe('pistol');
    expect(modern.powers.weapon.range).toBeGreaterThan(10);
  });
});

describe('killing, reviving and making citizens', () => {
  let sim: Simulation;
  beforeAll(() => {
    sim = make(modern, 'powers');
    advanceTo(sim, 24, 9);
  });

  it('eliminate takes people out of the simulation, cleans up after them, queues bodies and lists them for revival', () => {
    const before = sim.npcs.count;
    const victims = walkers(sim, 6);
    expect(victims.length).toBe(6);
    const ids = victims.map((v) => v.id);
    const friend = sim.npcs.npcs.find((n) => n.friends.includes(ids[0]) && !ids.includes(n.id));
    const died = sim.npcs.eliminate(ids, 'a test', () => ({ x: 1, y: 2, z: 3 }));
    expect(died).toBe(6);
    expect(sim.npcs.count).toBe(before - 6);
    for (const id of ids) expect(sim.npcs.npc(id)).toBeUndefined();
    if (friend) expect(friend.friends.some((f) => ids.includes(f))).toBe(false);
    const events = sim.npcs.bodies.splice(0);
    expect(events.map((e) => e.id).sort()).toEqual([...ids].sort());
    expect(events.every((e) => e.kind === 'dead' && !e.hidden && e.push.y === 2 && e.look.shirt)).toBe(true);
    expect(sim.npcs.graveyard.slice(0, 6).map((g) => g.npc.id).sort()).toEqual([...ids].sort());
    checkNpcs(sim);
  });

  it('a citizen killed indoors leaves no body to show', () => {
    const inside = sim.npcs.npcs.find((n) => n.phase === 'inside');
    expect(inside).toBeDefined();
    sim.npcs.eliminate([inside!.id], 'indoors');
    const [e] = sim.npcs.bodies.splice(0);
    expect(e.hidden).toBe(true);
    checkNpcs(sim);
  });

  it('revive brings them back where they fell, with their relationships restored, and the simulation stays consistent', () => {
    const grave = sim.npcs.graveyard[0];
    const id = grave.npc.id;
    const family = [...grave.npc.family, ...grave.npc.friends].filter((f) => sim.npcs.npc(f));
    const before = sim.npcs.count;
    const n = sim.npcs.revive(id);
    expect(n).not.toBeNull();
    expect(sim.npcs.count).toBe(before + 1);
    expect(sim.npcs.npc(id)).toBe(n);
    expect(n!.alive).toBe(true);
    expect(n!.health).toBe(1);
    for (const f of family) expect(sim.npcs.npc(f)!.family.includes(id) || sim.npcs.npc(f)!.friends.includes(id)).toBe(true);
    expect(sim.npcs.graveyard.some((g) => g.npc.id === id)).toBe(false);
    expect(sim.npcs.revive(id)).toBeNull(); // only the dead can be revived
    checkNpcs(sim);
    advanceTo(sim, 25, 10); // and they carry on with life
    checkNpcs(sim);
  });

  it('knocking someone down takes them out of the AI until they stand up, where they lie', () => {
    const [w] = walkers(sim, 1);
    const n = sim.npcs.npc(w.id)!;
    const e = sim.npcs.knockDown(w.id, { x: 3, y: 2, z: 0 });
    expect(e?.kind).toBe('knocked');
    expect(n.controlled).toBe(true);
    expect(sim.npcs.bodies.splice(0)[0].id).toBe(w.id);
    expect(sim.npcs.knockDown(w.id, { x: 0, y: 0, z: 0 })).toBeNull(); // already down
    expect(sim.npcs.standUp(w.id, w.x + 1, w.z)).toBe(true);
    expect(n.controlled).toBe(false);
    checkNpcs(sim);
    advanceTo(sim, 25, 12);
    checkNpcs(sim);
  });

  it('spawnNpc makes a citizen to order: name, age, traits, profession, home and a place on the street', () => {
    const c = sim.growth.city.center;
    const prof = modern.npcs.professions.find((p) => p.classes.includes('middle') && p.name !== 'Unemployed')!;
    const before = sim.npcs.count;
    const n = sim.npcs.spawnNpc({ name: 'Zed', age: 41, profession: prof.name, traits: { courage: 1, sociability: 0 }, hasCar: true, skin: 3, shirt: '#123456' }, c.x, c.z);
    expect(n).not.toBeNull();
    expect(sim.npcs.count).toBe(before + 1);
    expect(n!.name).toBe('Zed');
    expect(n!.traits.courage).toBe(1);
    expect(n!.traits.sociability).toBe(0);
    expect(n!.outfit.skin).toBe(3);
    expect(n!.outfit.shirt).toBe('#123456');
    expect(n!.hasCar).toBe(true);
    expect(Math.round((sim.npcs.time - n!.born) / 365)).toBe(41);
    expect(n!.phase).toBe('outside');
    expect(Math.hypot(n!.x - c.x, n!.z - c.z)).toBeLessThan(120);
    checkNpcs(sim);
    advanceTo(sim, 26, 9);
    checkNpcs(sim);
  });

  it('a child can be made, and gets no job and no car', () => {
    const c = sim.growth.city.center;
    const n = sim.npcs.spawnNpc({ age: 9, hasCar: true }, c.x, c.z)!;
    expect(n.profession).toBe('Child');
    expect(n.job).toBe(-1);
    expect(n.hasCar).toBe(false);
    checkNpcs(sim);
  });

  it('outdoorsNear finds people out of doors within a radius, and nobody indoors', () => {
    const [w] = walkers(sim, 1);
    const near = sim.npcs.outdoorsNear(w.x, w.z, 12);
    expect(near.some((r) => r.npc.id === w.id)).toBe(true);
    for (const r of near) {
      expect(Math.hypot(r.x - w.x, r.z - w.z)).toBeLessThanOrEqual(12 + 1e-6);
      expect(r.npc.phase).not.toBe('inside');
    }
  });
});

describe('hazards', () => {
  it('lightning kills the people it hits; smite kills one citizen', () => {
    const sim = make(modern, 'bolt');
    advanceTo(sim, 24, 9);
    const [a, b] = walkers(sim, 2);
    const before = sim.npcs.count;
    expect(sim.hazards.smite(a.id)).toBe(true);
    expect(sim.npcs.npc(a.id)).toBeUndefined();
    expect(sim.hazards.bolts.length).toBe(1);
    expect(sim.hazards.lightning(b.x, b.z)).toBeGreaterThanOrEqual(1);
    expect(sim.npcs.count).toBeLessThan(before);
    expect(sim.hazards.smite(a.id)).toBe(false); // already gone
    run(sim, 2);
    expect(sim.hazards.bolts.length).toBe(0); // the flash passes
    checkNpcs(sim);
  });

  it('a meteor lands after its fall: people in the blast die, buildings in the crater are flattened, the ring beyond burns', () => {
    const sim = make(modern, 'meteor');
    advanceTo(sim, 24, 9);
    const [w] = walkers(sim, 1);
    const target = sim.growth.buildings[Math.floor(sim.growth.buildings.length / 2)];
    const before = sim.growth.buildings.length;
    const pop = sim.npcs.count;
    sim.hazards.meteor(target.x, target.z);
    run(sim, 1);
    expect(sim.hazards.meteors.length).toBe(1); // still falling
    expect(sim.growth.buildings.length).toBe(before);
    run(sim, 2);
    expect(sim.hazards.meteors.length).toBe(0);
    expect(sim.hazards.craters.length).toBe(1);
    expect(sim.growth.buildings.find((b) => b.id === target.id)).toBeUndefined();
    expect(sim.growth.buildings.length).toBeLessThan(before);
    expect(sim.npcs.count).toBeLessThan(pop);
    expect(sim.hazards.fires.length).toBeGreaterThan(0);
    void w;
    // the city goes on: the flattened lots fill again
    advanceTo(sim, 40, 9);
    checkNpcs(sim);
  });

  it('a flood rises over the low ground, stands, drains and goes; water depth is height over the ground', () => {
    const sim = make(modern, 'flood');
    const c = sim.growth.city.center;
    // the lowest ground in the district is where the water collects
    let low = { x: c.x, z: c.z, h: Infinity };
    for (let a = 0; a < 360; a += 15)
      for (const r of [0, 25, 50, 75]) {
        const x = c.x + Math.cos((a * Math.PI) / 180) * r;
        const z = c.z + Math.sin((a * Math.PI) / 180) * r;
        const h = heightAt(sim.terrain, x, z);
        if (h < low.h) low = { x, z, h };
      }
    const f = sim.hazards.flood(c.x, c.z, 90);
    expect(sim.hazards.waterDepthAt(low.x, low.z)).toBe(0);
    run(sim, 12);
    const rising = sim.hazards.waterDepthAt(low.x, low.z);
    expect(rising).toBeGreaterThan(0);
    run(sim, 20);
    expect(sim.hazards.waterDepthAt(low.x, low.z)).toBeGreaterThan(rising);
    expect(f.depth).toBeCloseTo(1.8, 1);
    expect(sim.hazards.waterDepthAt(c.x + 400, c.z)).toBe(0); // far away is dry
    run(sim, 90);
    expect(sim.hazards.floods.length).toBe(0);
    expect(sim.hazards.waterDepthAt(low.x, low.z)).toBe(0);
  });

  it('people caught in deep flood water drown; those on high ground do not', () => {
    const sim = make(modern, 'drown');
    advanceTo(sim, 24, 9);
    const [w] = walkers(sim, 1);
    // flood centred on them: the water is deepest where the ground is lowest, so check the model directly
    const f = sim.hazards.flood(w.x, w.z, 70);
    f.age = 30; // standing at full depth
    f.depth = 1.8;
    const here = sim.hazards.waterDepthAt(w.x, w.z);
    for (let t = 0; t < 8; t += 0.25) {
      f.age = 30;
      f.depth = 1.8;
      sim.hazards.step(0.25);
    }
    if (here > 1) expect(sim.npcs.npc(w.id)).toBeUndefined();
    else expect(sim.npcs.npc(w.id)).toBeDefined(); // (on ground the water does not reach deeply: they wade, they do not drown)
  });

  it('the orbital laser sweeps across the town and kills what it passes over', () => {
    const sim = make(modern, 'sweep');
    advanceTo(sim, 24, 9);
    const [w] = walkers(sim, 1);
    const s = sim.hazards.disaster(w.x, w.z, 0.4);
    expect(s.kind).toBe(modern.powers.disaster.kind);
    const pop = sim.npcs.count;
    run(sim, 12);
    expect(sim.hazards.sweeps.length).toBe(0);
    expect(sim.npcs.count).toBeLessThan(pop);
    checkNpcs(sim);
  });
});

describe('weather and time of day', () => {
  it('weather fades the old kind out and the new one in, and rain and storms count as rain', () => {
    const w = new Weather();
    expect(w.kind).toBe('clear');
    w.set('rain');
    w.step(4);
    expect(w.kind).toBe('rain'); // nothing to fade out: straight to the new kind
    for (let i = 0; i < 20; i++) w.step(1);
    expect(w.intensity).toBe(1);
    expect(w.rain).toBeCloseTo(0.7);
    w.set('snow');
    w.step(2);
    expect(w.kind).toBe('rain'); // the rain is easing off
    expect(w.intensity).toBeLessThan(1);
    for (let i = 0; i < 40; i++) w.step(1);
    expect(w.kind).toBe('snow');
    expect(w.snow).toBe(1);
    expect(w.rain).toBe(0);
    expect(w.gloom).toBeGreaterThan(0);
    w.set('clear');
    for (let i = 0; i < 40; i++) w.step(1);
    expect(w.gloom).toBe(0);
  });

  it('the god can run the clock on to a time of day', () => {
    const sim = make(modern, 'clock');
    const hourNow = () => (((sim.time * 24 + 8) % 24) + 24) % 24;
    sim.advanceToHour(18);
    expect(Math.abs(hourNow() - 18)).toBeLessThan(0.3);
    sim.advanceToHour(6);
    expect(Math.abs(hourNow() - 6)).toBeLessThan(0.3);
    checkNpcs(sim);
  });
});

describe('ragdoll physics', () => {
  const flat = () => new RagdollWorld(() => 0);
  const look = { shirt: '#ff0000', pants: '#0000ff', hat: null, skin: 1 };
  const still = { x: 0, y: 0, z: 0 };
  const run = (w: RagdollWorld, seconds: number) => {
    for (let t = 0; t < seconds; t += 1 / 60) w.step(1 / 60);
  };

  it('a body dropped from height falls, hits the ground and lies there, all its parts together', () => {
    const w = flat();
    const r = w.spawn(1, look, 'dead', 0, 8, 0, 0, still);
    run(w, 0.3);
    expect(r.torso.position.y).toBeLessThan(9.05); // falling (it started 1.1 m up, at the waist)
    run(w, 6);
    expect(r.torso.position.y).toBeLessThan(1.0);
    expect(r.torso.position.y).toBeGreaterThan(-0.05);
    expect(w.settled(r, 0.5)).toBe(true);
    expect(r.torso.position.distanceTo(r.head.position)).toBeLessThan(0.8); // still joined at the neck
    expect(r.torso.position.distanceTo(r.legL.position)).toBeLessThan(1.1);
    expect(r.impact).toBeGreaterThan(5); // it fell hard
  });

  it('stands on uneven ground: it lies on a slope at the slope height', () => {
    const w = new RagdollWorld((x) => x * 0.3);
    const r = w.spawn(2, look, 'dead', 20, 6 + 20 * 0.3, 0, 0, still);
    run(w, 7);
    expect(Math.abs(r.torso.position.y - r.torso.position.x * 0.3)).toBeLessThan(0.7);
  });

  it('a thrown body flies, lands and skids to a stop; a hard landing is lethal', () => {
    const w = flat();
    const r = w.spawn(3, look, 'knocked', 0, 0, 0, 0, { x: 14, y: 6, z: 0 });
    let far = 0;
    for (let t = 0; t < 6; t += 1 / 60) {
      w.step(1 / 60);
      far = Math.max(far, r.torso.position.x);
    }
    expect(far).toBeGreaterThan(8);
    expect(r.impact).toBeLessThan(LETHAL_IMPACT); // a short throw is survivable
    const h = flat().spawn(4, look, 'knocked', 0, 30, 0, 0, still);
    const w2 = new RagdollWorld(() => 0);
    const hard = w2.spawn(5, look, 'knocked', 0, 30, 0, 0, still);
    run(w2, 4);
    expect(hard.impact).toBeGreaterThan(LETHAL_IMPACT);
    void h;
  });

  it('bounces off buildings instead of passing through them', () => {
    const w = flat();
    w.setSolids([{ id: 1, x: 12, z: 0, w: 6, d: 20, y0: 0, y1: 30, angle: 0 }]);
    const r = w.spawn(6, look, 'knocked', 0, 0, 0, 0, { x: 26, y: 5, z: 0 });
    let far = -Infinity;
    for (let t = 0; t < 5; t += 1 / 60) {
      w.step(1 / 60);
      far = Math.max(far, r.torso.position.x);
    }
    expect(far).toBeLessThan(10.5); // the wall's face is at x = 9
  });

  it('the god can hold a body in the air, and throw it', () => {
    const w = flat();
    const r = w.spawn(7, look, 'knocked', 0, 0, 0, 0, still);
    expect(w.grab(7, 5, 3, 0)).toBe(true);
    expect(r.kind).toBe('held');
    run(w, 3);
    expect(Math.abs(r.torso.position.x - 5)).toBeLessThan(0.8);
    expect(r.torso.position.y).toBeGreaterThan(1.8); // carried up off the ground
    w.moveHold(7, -5, 3, 4);
    run(w, 3);
    expect(Math.abs(r.torso.position.x + 5)).toBeLessThan(0.8);
    w.release(7, { x: 0, y: 6, z: 18 });
    run(w, 3);
    expect(r.torso.position.z).toBeGreaterThan(14);
    expect(r.kind).toBe('knocked');
  });

  it('corpses are cleared away after a while and the number of bodies is capped', () => {
    const w = flat();
    const r = w.spawn(8, look, 'dead', 0, 0, 0, 0, still);
    run(w, 8);
    expect(w.list.length).toBe(1);
    for (let t = 0; t < CORPSE_SECONDS; t += 1) w.step(1);
    expect(w.list.length).toBe(0);
    void r;
    for (let i = 0; i < MAX_RAGDOLLS + 30; i++) w.spawn(100 + i, look, 'dead', i * 2, 0, 0, 0, still);
    expect(w.list.length).toBeLessThanOrEqual(MAX_RAGDOLLS);
  });
});

describe('the body director', () => {
  const setup = (violence: Violence) => {
    const sim = make(modern, 'bodies');
    advanceTo(sim, 24, 9);
    const fx: BodyFx & { poofs: number; bursts: number } = { poofs: 0, bursts: 0, poof() { this.poofs++; }, stars() { this.bursts++; } };
    const ground = new Ground(sim.terrain, sim.growth.city, modern);
    const mode = { v: violence };
    const dir = new BodyDirector(sim, () => ground, fx, () => mode.v, modern.buildings.floorHeight);
    return { sim, fx, dir, mode, ground };
  };
  const frames = (dir: BodyDirector, seconds: number) => {
    for (let t = 0; t < seconds; t += 1 / 30) dir.update(1 / 30);
  };

  it('standard violence: a death becomes a ragdoll that lies as a corpse, and the citizen is hidden from the walker renderer only while it is a live body', () => {
    const { sim, dir, fx } = setup('standard');
    const [w] = walkers(sim, 1);
    sim.hazards.smite(w.id);
    dir.update(1 / 30);
    const r = dir.ragdolls.get(w.id);
    expect(r?.kind).toBe('dead');
    expect(fx.poofs).toBe(0);
    frames(dir, 6);
    expect(r!.stillFor).toBeGreaterThan(0.5);
    // it can be revived: the ragdoll goes and the citizen is back
    expect(dir.revive(w.id)?.id).toBe(w.id);
    expect(dir.ragdolls.get(w.id)).toBeUndefined();
    expect(sim.npcs.npc(w.id)).toBeDefined();
    checkNpcs(sim);
  });

  it('cartoon violence: a death is a poof of smoke and stars, with no body left', () => {
    const { sim, dir, fx } = setup('cartoon');
    const [w] = walkers(sim, 1);
    sim.hazards.smite(w.id);
    dir.update(1 / 30);
    expect(fx.poofs).toBe(1);
    expect(dir.ragdolls.list.length).toBe(0);
    expect(sim.npcs.graveyard[0].npc.id).toBe(w.id); // but they can still be revived
  });

  it('the setting can change between deaths', () => {
    const { sim, dir, fx, mode } = setup('standard');
    const [a, b] = walkers(sim, 2);
    sim.hazards.smite(a.id);
    dir.update(1 / 30);
    mode.v = 'cartoon';
    sim.hazards.smite(b.id);
    dir.update(1 / 30);
    expect(dir.ragdolls.list.map((r) => r.id)).toEqual([a.id]);
    expect(fx.poofs).toBe(1);
  });

  it('someone knocked down lies as a ragdoll, is hidden while they do, and gets up where they lie', () => {
    const { sim, dir } = setup('standard');
    const [w] = walkers(sim, 1);
    sim.npcs.knockDown(w.id, { x: 4, y: 3, z: 0 });
    dir.update(1 / 30);
    expect(dir.hidden.has(w.id)).toBe(true);
    expect(sim.npcs.npc(w.id)!.controlled).toBe(true);
    frames(dir, 12);
    expect(dir.ragdolls.get(w.id)).toBeUndefined();
    expect(sim.npcs.npc(w.id)!.controlled).toBe(false);
    expect(dir.hidden.has(w.id)).toBe(false);
    checkNpcs(sim);
  });

  it('in cartoon violence a knock-down is a dizzy spell (stars), then they carry on', () => {
    const { sim, dir, fx } = setup('cartoon');
    const [w] = walkers(sim, 1);
    sim.npcs.knockDown(w.id, { x: 4, y: 3, z: 0 });
    dir.update(1 / 30);
    expect(fx.bursts).toBe(1);
    expect(dir.ragdolls.list.length).toBe(0);
    expect(sim.npcs.npc(w.id)!.controlled).toBe(true);
    frames(dir, 4);
    expect(sim.npcs.npc(w.id)!.controlled).toBe(false);
  });

  it('a person flung hard into the ground dies, and one set down gently lives', () => {
    const { sim, dir, ground } = setup('standard');
    const [a, b] = walkers(sim, 2);
    for (const [w, height] of [[a, 25], [b, 0.3]] as const) {
      const e = sim.npcs.knockDown(w.id, { x: 0, y: 0, z: 0 }, false)!;
      const y = ground.y(e.x, e.z);
      dir.ragdolls.spawn(w.id, e.look, 'held', e.x, y + height, e.z, e.heading, { x: 0, y: 0, z: 0 });
      dir.ragdolls.grab(w.id, e.x, y + height, e.z);
      dir.ragdolls.release(w.id, { x: 0, y: 0, z: 0 });
    }
    frames(dir, 14);
    expect(sim.npcs.npc(a.id)).toBeUndefined(); // fell 25 m
    expect(sim.npcs.graveyard[0].cause).toContain('flung');
    expect(sim.npcs.npc(b.id)).toBeDefined(); // set down
    expect(sim.npcs.npc(b.id)!.controlled).toBe(false);
    checkNpcs(sim);
  });
});

describe('the day in seconds', () => {
  it('game seconds are the unit the hazards run in', () => {
    expect(DAY_SECONDS).toBe(720);
  });
});
