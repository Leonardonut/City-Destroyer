import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FAR_SEE, MIN_DISTANCE, ViewGuard } from './viewGuard';

const camera = () => {
  const c = new THREE.PerspectiveCamera(60, 1.6, 0.5, 3000);
  c.position.set(0, 20, 0);
  c.lookAt(0, 0, -100); // looking along -z
  return c;
};

describe('where things may appear and vanish', () => {
  it('not in front of the camera, nor close to it even behind it; yes behind it far enough, off to the side, and far away', () => {
    const g = new ViewGuard();
    g.update(camera(), 0);
    // straight ahead, 100 m: in plain sight
    expect(g.canChange(0, 0, -100)).toBe(false);
    expect(g.seen(0, 0, -100)).toBe(true);
    // behind the camera: too close to be sure (the player may turn), then far enough
    expect(g.canChange(0, 0, 10)).toBe(false);
    expect(g.canChange(0, 0, MIN_DISTANCE + 20)).toBe(true);
    // well off to the side of the view
    expect(g.canChange(300, 0, -20)).toBe(true);
    // so far off that the fog hides it
    expect(g.canChange(0, 0, -(FAR_SEE + 100))).toBe(true);
    // right under the camera
    expect(g.canChange(0, 0, 0)).toBe(false);
  });

  it('in view but hidden behind a building or a hill is fine, and the answer is not asked for again at once', () => {
    let asked = 0;
    let wall = true;
    const g = new ViewGuard(() => {
      asked++;
      return wall;
    });
    g.update(camera(), 0);
    expect(g.canChange(0, 0, -100)).toBe(true);
    expect(g.canChange(0.5, 0, -100.5)).toBe(true);
    expect(asked).toBe(1); // (the same spot, the same answer)
    wall = false;
    expect(g.canChange(0, 0, -100)).toBe(true); // (still the answer from a moment ago)
    g.update(camera(), 1);
    expect(g.canChange(0, 0, -100)).toBe(false);
    expect(asked).toBe(2);
  });

  it('follows the camera when it turns', () => {
    const g = new ViewGuard();
    const c = camera();
    g.update(c, 0);
    expect(g.canChange(-100, 0, 0)).toBe(true);
    c.lookAt(-100, 0, 0);
    g.update(c, 5);
    expect(g.canChange(-100, 0, 0)).toBe(false);
    expect(g.canChange(0, 0, -100)).toBe(true);
  });
});
