import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Flight, JUMP, SPRINT, type FlightInput } from './flight';

const none: FlightInput = { forward: 0, strafe: 0, vertical: 0, sprint: false, jump: false };
const flat = () => 0;
const north = new THREE.Vector3(0, 0, -1);

/** Runs `seconds` of 60 frames a second with a fixed input and returns the speed (horizontal and vertical) after each frame. */
function run(f: Flight, pos: THREE.Vector3, look: THREE.Vector3, input: FlightInput, seconds: number, floor: (x: number, z: number) => number = flat, level = false) {
  const speeds: number[] = [];
  for (let t = 0; t < seconds; t += 1 / 60) {
    f.step(1 / 60, pos, look, input, floor, level);
    speeds.push(f.vel.length());
  }
  return speeds;
}

describe('free camera flight', () => {
  it('speeds up smoothly instead of starting at full speed, and eases to a stop instead of halting dead', () => {
    const f = new Flight();
    const pos = new THREE.Vector3(0, 50, 0);
    const up = run(f, pos, north, { ...none, forward: 1 }, 1);
    expect(up[0]).toBeLessThan(f.speed * 0.2); // the first frame is a gentle start
    for (let i = 1; i < up.length; i++) expect(up[i]).toBeGreaterThanOrEqual(up[i - 1] - 1e-9); // and it only ever builds
    expect(up[up.length - 1]).toBeGreaterThan(f.speed * 0.95); // and gets to full speed within a second
    const down = run(f, pos, north, none, 1);
    expect(down[0]).toBeGreaterThan(f.speed * 0.5); // it carries on a moment
    for (let i = 1; i < down.length; i++) expect(down[i]).toBeLessThanOrEqual(down[i - 1] + 1e-9);
    expect(down[down.length - 1]).toBe(0);
    expect(pos.z).toBeLessThan(-30); // (it went the way it faced)
  });

  it('is no faster going diagonally than straight on', () => {
    const straight = new Flight();
    const diagonal = new Flight();
    run(straight, new THREE.Vector3(0, 50, 0), north, { ...none, forward: 1 }, 2);
    run(diagonal, new THREE.Vector3(0, 50, 0), north, { ...none, forward: 1, strafe: 1 }, 2);
    expect(diagonal.vel.length()).toBeLessThanOrEqual(straight.vel.length() + 1e-6);
    expect(diagonal.vel.x).toBeGreaterThan(5); // it does go sideways too (to the right of north)
    expect(diagonal.vel.z).toBeLessThan(-5);
    // forward, sideways and up together are still no faster than one
    const all = new Flight();
    run(all, new THREE.Vector3(0, 50, 0), north, { ...none, forward: 1, strafe: 1, vertical: 1 }, 2);
    expect(all.vel.length()).toBeLessThanOrEqual(straight.vel.length() + 1e-6);
  });

  it('moves relative to where the camera faces: forward is the look direction (with pitch), sideways is level', () => {
    const f = new Flight();
    const pos = new THREE.Vector3(0, 100, 0);
    const down = new THREE.Vector3(0, -1, -1).normalize();
    run(f, pos, down, { ...none, forward: 1 }, 1);
    expect(pos.y).toBeLessThan(100 - 10); // looking down and pressing W flies down
    const east = new THREE.Vector3(1, 0, 0);
    const g = new Flight();
    const p2 = new THREE.Vector3(0, 50, 0);
    run(g, p2, east, { ...none, strafe: 1 }, 1);
    expect(p2.z).toBeGreaterThan(10); // the right of east is south (+z)
    expect(Math.abs(p2.y - 50)).toBeLessThan(1e-6);
    // and with `level`, looking down does not make W dive
    const h = new Flight();
    const p3 = new THREE.Vector3(0, 100, 0);
    run(h, p3, down, { ...none, forward: 1 }, 1, flat, true);
    expect(p3.y).toBeCloseTo(100, 6);
    expect(p3.z).toBeLessThan(-10);
  });

  it('sprint is faster, by the sprint factor', () => {
    const a = new Flight();
    const b = new Flight();
    run(a, new THREE.Vector3(0, 50, 0), north, { ...none, forward: 1 }, 2);
    run(b, new THREE.Vector3(0, 50, 0), north, { ...none, forward: 1, sprint: true }, 2);
    expect(b.vel.length() / a.vel.length()).toBeCloseTo(SPRINT, 1);
  });

  it('jumps from the ground, comes back down to it, and cannot jump again in mid-air', () => {
    const f = new Flight();
    const floor = () => 2; // the camera is held 2 m above the ground
    const pos = new THREE.Vector3(0, 2, 0);
    let top = 2;
    let lifted = 0;
    for (let t = 0; t < 2; t += 1 / 60) {
      f.step(1 / 60, pos, north, { ...none, jump: true }, floor);
      pos.y = Math.max(pos.y, floor()); // (the rig holds it above the ground)
      top = Math.max(top, pos.y);
      if (pos.y > 2.05) lifted++;
    }
    expect(top).toBeGreaterThan(2 + (JUMP * JUMP) / (2 * 22) * 0.9); // the height v^2 / 2g
    expect(lifted).toBeGreaterThan(20);
    // holding Space keeps it jumping on the ground, one hop after another, never rising off for ever
    expect(top).toBeLessThan(2 + 3);
    // high up there is no jump: Space is just "up"
    const g = new Flight();
    const high = new THREE.Vector3(0, 80, 0);
    run(g, high, north, { ...none, jump: true }, 1, flat);
    expect(high.y).toBeGreaterThan(80); // (it rises)
    expect(g.airborne).toBe(false);
  });

  it('a reset stops it dead', () => {
    const f = new Flight();
    run(f, new THREE.Vector3(0, 50, 0), north, { ...none, forward: 1 }, 1);
    expect(f.vel.length()).toBeGreaterThan(10);
    f.reset();
    expect(f.vel.length()).toBe(0);
  });
});
