import * as THREE from 'three';
import type { Ground } from '../sim/ground';
import type { ParkedCars } from '../sim/parking';
import type { VehicleSet } from './vehicleSet';
import { carMatrix } from './carPose';

const m = new THREE.Matrix4();
const sphere = new THREE.Sphere();

/** Parked cars are not drawn beyond this far from the camera (a car is still plain to see well out). */
export const PARKED_RADIUS = 650;

/**
 * Draws the parked cars that are in front of the camera (call between `begin` and `end` of the vehicle set): each rests on the
 * ground under it, wrecked ones are dented and dark. Returns how many were drawn.
 */
export function drawParked(parked: ParkedCars, vehicles: VehicleSet, ground: Ground, frustum: THREE.Frustum, camera: THREE.Vector3): number {
  let n = 0;
  const r2 = PARKED_RADIUS * PARKED_RADIUS;
  for (const car of parked.all()) {
    if ((car.x - camera.x) ** 2 + (car.z - camera.z) ** 2 > r2) continue;
    if (!frustum.intersectsSphere(sphere.set(sphere.center.set(car.x, ground.y(car.x, car.z) + 1, car.z), 4))) continue;
    carMatrix(m, ground, car.x, car.z, car.heading);
    vehicles.add(car.look, m, { empty: true, doorOpen: car.doorOpen, damage: car.damage, parts: car.parts, scorch: Math.min(1, car.heat / 5 + (car.damage > 0.3 ? 0.3 : 0)), seed: car.id * 0.21 });
    n++;
  }
  return n;
}
