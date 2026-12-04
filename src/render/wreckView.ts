import * as THREE from 'three';
import { CENTRE, type Wrecks } from '../sim/wrecks';
import type { VehicleSet } from './vehicleSet';

const q = new THREE.Quaternion();
const off = new THREE.Vector3();
const p = new THREE.Vector3();
const s = new THREE.Vector3();
const m = new THREE.Matrix4();

/**
 * Draws the vehicles a blast has thrown (call between `begin` and `end` of the vehicle set): battered and dark, tumbling or lying where
 * they came down. (The ones on fire are drawn burning by `Burn.torches`.)
 */
export function drawWrecks(wrecks: Wrecks, vehicles: VehicleSet): void {
  for (const w of wrecks.list) {
    const f = Math.max(0.01, w.fade);
    q.set(w.q.x, w.q.y, w.q.z, w.q.w);
    // (the model stands with its origin on the road, so the origin hangs below the middle of the body by its own orientation)
    off.set(0, -CENTRE * f, 0).applyQuaternion(q);
    m.compose(p.set(w.x + off.x, w.y + off.y, w.z + off.z), q, s.setScalar(f));
    // (a burnt-out hulk is black; one still burning is scorched; the rest are dented, cracked and missing what was torn off)
    vehicles.add(w.look, m, { empty: w.still > 0.5 || w.burnt, damage: 1, parts: w.parts, scorch: w.burnt ? 1 : w.burn > 0 ? 0.65 : 0.3, seed: w.id * 0.37 });
  }
}
