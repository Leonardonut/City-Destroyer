import * as THREE from 'three';
import type { Ground } from '../sim/ground';
import { heightAt } from '../sim/terrain';

const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const X = new THREE.Vector3(1, 0, 0);
const q = new THREE.Quaternion();
const q2 = new THREE.Quaternion();
const p = new THREE.Vector3();
const s = new THREE.Vector3();
const tilt = (v: number) => Math.max(-0.3, Math.min(0.3, v));

/**
 * The matrix of a car standing at (x, z) and facing `heading`, resting on the ground: the ground is read under its four
 * wheels, so on a slope it is tilted along and across the slope instead of floating at one end and sinking at the other.
 * Returns the height of its middle.
 */
export function carMatrix(m: THREE.Matrix4, ground: Ground, x: number, z: number, heading: number, scale = 1): number {
  const c = Math.cos(heading);
  const n = Math.sin(heading);
  const t = ground.terrain;
  // the paving is level under a car, so the slope is read from the terrain at the four wheels and the paving added once
  const front = heightAt(t, x + c * 1.6, z + n * 1.6);
  const back = heightAt(t, x - c * 1.6, z - n * 1.6);
  const right = heightAt(t, x - n * 0.9, z + c * 0.9);
  const left = heightAt(t, x + n * 0.9, z - c * 0.9);
  const y = (front + back + right + left) / 4 + ground.lift(x, z);
  q.setFromAxisAngle(Y, -heading);
  q.multiply(q2.setFromAxisAngle(Z, tilt(Math.atan2(front - back, 3.2))));
  q.multiply(q2.setFromAxisAngle(X, tilt(-Math.atan2(right - left, 1.8))));
  m.compose(p.set(x, y, z), q, s.setScalar(scale));
  return y;
}
