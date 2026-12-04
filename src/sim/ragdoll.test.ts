import { describe, expect, it } from 'vitest';
import { CORPSE_SECONDS, MAX_PARTS, PART_SECONDS, RagdollWorld, type Ragdoll, type RagdollLook } from './physics';
import { LIMB } from './reaction';

const look: RagdollLook = { shirt: '#3366aa', pants: '#222222', hat: null, skin: 1 };
const flat = () => 0;
const run = (w: RagdollWorld, seconds: number) => {
  for (let t = 0; t < seconds; t += 1 / 30) w.step(1 / 30);
};
const where = (r: Ragdoll) => ({ x: r.torso.position.x, y: r.torso.position.y, z: r.torso.position.z });

describe('ragdolls', () => {
  it('have arms as well as legs, and every throw is different: spin, flailing limbs and weight all show in the way they fly', () => {
    const w = new RagdollWorld(flat);
    const a = w.spawn(1, look, 'knocked', 0, 0, 0, 0, { x: 8, y: 6, z: 0 }, { spin: { x: 0, y: 0, z: 14 }, flail: 1, mass: 75 });
    const b = w.spawn(2, look, 'knocked', 0, 0, 20, 0, { x: 8, y: 6, z: 0 }, { spin: { x: 0, y: 0, z: 0 }, flail: 0, mass: 75 });
    expect(a.armL).toBeDefined();
    expect(a.armR).toBeDefined();
    // the spin they were given is the spin they leave with, and the limbs of the flailing one are turning each their own way
    expect(a.torso.angularVelocity.z).toBeCloseTo(14, 3);
    const turn = (r: Ragdoll) => [r.legL, r.legR, r.armL, r.armR].map((x) => Math.hypot(x.angularVelocity.x, x.angularVelocity.y, x.angularVelocity.z));
    expect(Math.max(...turn(a))).toBeGreaterThan(Math.max(...turn(b)));
    expect(new Set(turn(a).map((v) => v.toFixed(2))).size).toBe(4);
    // their arms swing relative to the torso as they fly (the shoulders are joints, not fixed)
    run(w, 0.4);
    const rel = (r: Ragdoll) => Math.hypot(r.armL.position.x - r.torso.position.x, r.armL.position.y - r.torso.position.y, r.armL.position.z - r.torso.position.z);
    expect(rel(a)).toBeGreaterThan(0.1);
    // and they all come down and settle
    run(w, 8);
    expect(w.settled(a, 1)).toBe(true);
    expect(where(a).y).toBeLessThan(1);
  });

  it('bounce off a vehicle in the way instead of passing through it, and a hurt body leaves blood on what it hits', () => {
    const w = new RagdollWorld(flat);
    // a car (a box) 4 m ahead across the line of flight, and a person thrown at it
    w.setObstacles([{ x: 4, y: 0.85, z: 0, hx: 1, hy: 0.85, hz: 3, yaw: 0 }]);
    const r = w.spawn(7, look, 'knocked', 0, 0, 0, 0, { x: 12, y: 1.5, z: 0 }, { wound: 0.8, flail: 0.5 });
    let furthest = 0;
    for (let t = 0; t < 3; t += 1 / 60) {
      w.step(1 / 60);
      furthest = Math.max(furthest, r.torso.position.x);
    }
    expect(furthest).toBeLessThan(4.1);
    const onCar = w.splashes.filter((s) => s.surface === 'vehicle');
    expect(onCar.length).toBeGreaterThan(0);
    // the mark is on the face that was hit (the normal points back at where they came from), and bigger for a harder hit
    expect(onCar[0].nx).toBeLessThan(0);
    expect(onCar[0].amount).toBeGreaterThan(0);
    // somebody who is not hurt leaves none, and a moving car takes no mark
    const clean = new RagdollWorld(flat);
    clean.setObstacles([{ x: 4, y: 0.85, z: 0, hx: 1, hy: 0.85, hz: 3, yaw: 0 }]);
    clean.spawn(8, look, 'knocked', 0, 0, 0, 0, { x: 12, y: 1.5, z: 0 }, { wound: 0 });
    run(clean, 3);
    expect(clean.splashes.length).toBe(0);
    const moving = new RagdollWorld(flat);
    moving.setObstacles([{ x: 4, y: 0.85, z: 0, hx: 1, hy: 0.85, hz: 3, yaw: 0, moving: true }]);
    moving.spawn(9, look, 'knocked', 0, 0, 0, 0, { x: 12, y: 1.5, z: 0 }, { wound: 0.8 });
    run(moving, 3);
    expect(moving.splashes.some((s) => s.surface === 'vehicle')).toBe(false);
  });

  it('a hurt body that lands hard leaves blood on the ground, and the bones that took the knocks are stained', () => {
    const w = new RagdollWorld(flat);
    const r = w.spawn(3, look, 'dead', 0, 0, 0, 0, { x: 4, y: 9, z: 0 }, { wound: 1, flail: 0.6 });
    run(w, 5);
    const ground = w.splashes.filter((s) => s.surface === 'ground');
    expect(ground.length).toBeGreaterThan(0);
    expect(ground.every((s) => s.ny === 1 && s.amount > 0 && s.amount <= 1)).toBe(true);
    expect(w.splashes.length).toBeLessThanOrEqual(80);
    expect(r.wound).toBe(1);
  });

  it('a limb torn off by a blast flies the way the blast was going, bounces and lies where it lands, leaving blood and a clean stump on the body', () => {
    const w = new RagdollWorld(flat);
    const r = w.spawn(40, look, 'dead', 0, 0, 0, 0, { x: 6, y: 5, z: 0 }, { wound: 0.6 });
    const n = w.dismember(r, LIMB.armL | LIMB.legR | LIMB.head, { x: 1, y: 0, z: 0 });
    expect(n).toBe(3);
    expect(w.parts.map((p) => p.limb).sort()).toEqual(['armL', 'head', 'legR']);
    expect(r.lost).toBe(LIMB.armL | LIMB.legR | LIMB.head);
    expect(r.wound).toBe(1);
    // asking again for a limb that is already off does nothing
    expect(w.dismember(r, LIMB.head, { x: 1, y: 0, z: 0 })).toBe(0);
    // a burst from each cut
    expect(w.splashes.filter((s) => s.surface === 'air').length).toBeGreaterThanOrEqual(3);
    const start = w.parts.map((p) => ({ x: p.body.position.x, z: p.body.position.z }));
    run(w, 1);
    // they have flown off in the blast direction, each its own way (not together with the body)
    const flung = w.parts.map((p, i) => p.body.position.x - start[i].x);
    expect(flung.every((d) => d > 0.5)).toBe(true);
    expect(new Set(flung.map((d) => d.toFixed(1))).size).toBe(3);
    // the torso no longer drags them: it is not tied to them any more
    const torso = r.torso.position;
    expect(w.parts.some((p) => Math.hypot(p.body.position.x - torso.x, p.body.position.z - torso.z) > 1.5)).toBe(true);
    run(w, 8);
    // they have come to rest on the ground, and left blood on it
    expect(w.parts.every((p) => p.body.position.y < 0.7 && p.still > 0)).toBe(true);
    expect(w.splashes.some((s) => s.surface === 'ground')).toBe(true);
    // the person's body is taken away: the limbs stay
    w.remove(40);
    expect(w.parts.length).toBe(3);
  });

  it('there is a limit on how many limbs lie about, they are cleared away after a while, and not where anyone could see them go', () => {
    const w = new RagdollWorld(flat);
    for (let i = 0; i < MAX_PARTS; i++) {
      const r = w.spawn(100 + i, look, 'dead', i * 2, 0, 0, 0, { x: 0, y: 0, z: 0 }, { wound: 1 });
      w.dismember(r, LIMB.armL | LIMB.armR, { x: 0, y: 0, z: 1 });
      w.remove(100 + i);
    }
    expect(w.parts.length).toBe(MAX_PARTS);
    const r = w.spawn(500, look, 'dead', 0, 0, 5, 0, { x: 0, y: 0, z: 0 }, { wound: 1 });
    w.dismember(r, LIMB.head, { x: 0, y: 0, z: 1 });
    expect(w.parts.length).toBeLessThanOrEqual(MAX_PARTS);
    // they lie, and while someone is looking they stay
    w.canVanish = () => false;
    for (let t = 0; t < PART_SECONDS + 40; t += 0.5) w.step(0.5);
    expect(w.parts.length).toBeGreaterThan(0);
    expect(w.parts.every((p) => p.fade === 1)).toBe(true);
    // out of sight they shrink and are gone
    w.canVanish = () => true;
    for (let t = 0; t < 12; t += 0.5) w.step(0.5);
    expect(w.parts.length).toBe(0);
  });

  it('a corpse is cleared away only where nobody sees it go; a body in view is the last to be made room from', () => {
    const w = new RagdollWorld(flat);
    let seen = true;
    w.canVanish = () => !seen;
    const r = w.spawn(60, look, 'dead', 0, 0, 0, 0, { x: 0, y: 0, z: 0 });
    for (let t = 0; t < CORPSE_SECONDS + 20; t += 0.5) w.step(0.5);
    expect(w.list).toContain(r);
    seen = false;
    for (let t = 0; t < 2; t += 0.5) w.step(0.5);
    expect(w.list).not.toContain(r);
    // making room: the corpse nobody can see goes, not the one in view
    const w2 = new RagdollWorld(flat);
    w2.canVanish = (x) => x > 100;
    const inView = w2.spawn(1, look, 'dead', 0, 0, 0, 0, { x: 0, y: 0, z: 0 });
    run(w2, 2);
    const hidden = w2.spawn(2, look, 'dead', 200, 0, 0, 0, { x: 0, y: 0, z: 0 });
    for (let i = 3; i < 122; i++) w2.spawn(i, look, 'knocked', 300 + i, 0, 0, 0, { x: 0, y: 0, z: 0 });
    expect(w2.list).toContain(inView);
    expect(w2.list).not.toContain(hidden);
  });

  it('people differ in how hard a knock kills them', () => {
    const w = new RagdollWorld(flat);
    const limits = new Set(Array.from({ length: 12 }, (_, i) => w.spawn(i + 20, look, 'knocked', i * 3, 0, 0, 0, { x: 0, y: 0, z: 0 }).lethalAt.toFixed(2)));
    expect(limits.size).toBeGreaterThan(8);
  });
});
