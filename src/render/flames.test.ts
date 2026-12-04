import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FireSound } from './fireSound';
import { FlameView, MAX_EMBERS, MAX_FIRE_LIGHTS, MAX_FLAMES } from './flames';

const camera = () => {
  const c = new THREE.PerspectiveCamera(60, 1.6, 0.5, 4000);
  c.position.set(0, 30, 100);
  c.lookAt(0, 10, 0);
  c.updateMatrixWorld();
  return c;
};

describe('flames', () => {
  it('draws as many flames as it is given, up to its limit, and no more', () => {
    const v = new FlameView();
    v.begin();
    for (let i = 0; i < MAX_FLAMES; i++) expect(v.add(i, 0, 0, 2, 4, 1, i * 0.37)).toBe(true);
    expect(v.add(0, 0, 0, 2, 4, 1, 0.5)).toBe(false);
    v.sync(1 / 60, camera(), 800);
    expect(v.flameCount).toBe(MAX_FLAMES);
    // a new frame starts empty
    v.begin();
    v.sync(1 / 60, camera(), 800);
    expect(v.flameCount).toBe(0);
    v.dispose();
  });

  it('embers rise on the wind, wander, and are gone after a few seconds; there is a limit to how many', () => {
    const v = new FlameView();
    v.spark(0, 0, 0, 3, 200, 4);
    expect(v.emberCount).toBe(200);
    v.spark(0, 0, 0, 3, MAX_EMBERS * 2, 4);
    expect(v.emberCount).toBe(MAX_EMBERS);
    const cam = camera();
    let top = 0;
    const pos = (v as unknown as { pos: Float32Array }).pos;
    for (let t = 0; t < 3; t += 1 / 60) {
      v.begin();
      v.sync(1 / 60, cam, 800);
      for (let i = 0; i < v.emberCount; i++) {
        expect(Number.isFinite(pos[i * 3] + pos[i * 3 + 1] + pos[i * 3 + 2])).toBe(true);
        top = Math.max(top, pos[i * 3 + 1]);
      }
    }
    expect(top).toBeGreaterThan(5); // they rise
    for (let t = 0; t < 12; t += 1 / 60) {
      v.begin();
      v.sync(1 / 60, cam, 800);
    }
    expect(v.emberCount).toBe(0); // and burn out
    v.dispose();
  });

  it('only ever has three lights, which go to the strongest fires near the camera, flicker, and fade out when the fire is gone', () => {
    const v = new FlameView();
    const lights = v.group.children.filter((o): o is THREE.PointLight => o instanceof THREE.PointLight);
    expect(lights.length).toBe(MAX_FIRE_LIGHTS);
    const cam = camera();
    const run = (seconds: number, fires: [number, number, number, number][]) => {
      const seen: number[] = [];
      for (let t = 0; t < seconds; t += 1 / 60) {
        v.begin();
        for (const f of fires) v.glow(f[0], f[1], f[2], f[3]);
        v.sync(1 / 60, cam, 800);
        seen.push(Math.max(...lights.map((l) => l.intensity)));
      }
      return seen;
    };
    // six fires, three of them strong and near
    const fires: [number, number, number, number][] = [[0, 3, 0, 1], [10, 3, 5, 0.9], [-12, 3, 4, 0.8], [300, 3, 0, 0.3], [-400, 3, 0, 0.4], [500, 3, 20, 0.2]];
    const seen = run(3, fires);
    const lit = lights.filter((l) => l.intensity > 50);
    expect(lit.length).toBe(MAX_FIRE_LIGHTS);
    for (const l of lit) expect(Math.hypot(l.position.x, l.position.z)).toBeLessThan(20); // (the near, strong ones)
    // it flickers: the light is not constant, and never jumps by more than a fraction from one frame to the next
    const late = seen.slice(90);
    expect(Math.max(...late) / Math.min(...late)).toBeGreaterThan(1.05);
    for (let i = 1; i < late.length; i++) expect(Math.abs(late[i] - late[i - 1]) / late[i]).toBeLessThan(0.25);
    // the fire goes out: the lights fade, then are off
    run(3, []);
    expect(lights.every((l) => l.intensity === 0)).toBe(true);
    v.dispose();
  });

  it('a light does not hop from one fire to another: it fades out where it was before it is given to a new one', () => {
    const v = new FlameView();
    const lights = v.group.children.filter((o): o is THREE.PointLight => o instanceof THREE.PointLight);
    const cam = camera();
    const step = (fires: [number, number, number, number][]) => {
      v.begin();
      for (const f of fires) v.glow(f[0], f[1], f[2], f[3]);
      v.sync(1 / 60, cam, 800);
    };
    const set = (xs: number[]) => xs.map((x) => [x, 3, 0, 1] as [number, number, number, number]);
    for (let i = 0; i < 120; i++) step(set([-30, 0, 30]));
    const before = lights.map((l) => l.position.x).sort((a, b) => a - b);
    // a fourth, nearer fire appears; the farthest fire loses its light only after that light has dimmed
    let jumped = 0;
    let last = lights.map((l) => ({ x: l.position.x, i: l.intensity }));
    for (let i = 0; i < 180; i++) {
      step(set([-30, 0, 30, 4]));
      lights.forEach((l, k) => {
        if (Math.abs(l.position.x - last[k].x) > 15 && last[k].i > 30) jumped++;
      });
      last = lights.map((l) => ({ x: l.position.x, i: l.intensity }));
    }
    expect(jumped).toBe(0);
    expect(before.length).toBe(3);
    v.dispose();
  });
});

describe('the sound of fire', () => {
  it('is louder the nearer and the bigger the fire, and silent when there is none or it is far and small', () => {
    expect(FireSound.loudness([])).toBe(0);
    const at = (distance: number, size: number) => FireSound.loudness([{ distance, size }]);
    expect(at(10, 8)).toBeGreaterThan(at(60, 8));
    expect(at(60, 8)).toBeGreaterThan(at(300, 8));
    expect(at(20, 12)).toBeGreaterThan(at(20, 2));
    expect(at(600, 1)).toBeLessThan(0.01);
    expect(at(0, 100)).toBeLessThanOrEqual(1);
    // more fires are louder than one
    expect(FireSound.loudness([{ distance: 30, size: 4 }, { distance: 30, size: 4 }])).toBeGreaterThan(at(30, 4));
  });

  it('crackles more often the louder it is, and not at all when it is out of earshot', () => {
    expect(FireSound.popRate(0)).toBe(0);
    expect(FireSound.popRate(0.01)).toBe(0);
    expect(FireSound.popRate(0.9)).toBeGreaterThan(FireSound.popRate(0.2));
  });
});
