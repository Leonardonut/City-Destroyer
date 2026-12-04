import * as THREE from 'three';

/** Nothing appears or vanishes closer than this to the camera (m), even behind it: the player may turn round. */
export const MIN_DISTANCE = 28;
/** Beyond this the fog hides everything (m). */
export const FAR_SEE = 900;
/** How long an answer is good for (s): the camera does not move far in that time, and asking is not free. */
const FRESH = 0.4;

/**
 * Whether the player could see a spot, so that nothing is made to appear or disappear there. A spot is safe to change only when it is
 * far enough from the camera, and out of the camera's view or hidden from it behind a building or a hill (a line from the eye to the
 * spot is blocked by `blocked`) or too far off to be seen at all. Used wherever the game would pop something in or take it away: cars and
 * people being put on the road, wrecks, bodies and limbs being cleared, parked cars being given up.
 */
export class ViewGuard {
  private readonly frustum = new THREE.Frustum();
  private readonly eye = new THREE.Vector3();
  private readonly proj = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere();
  private readonly p = new THREE.Vector3();
  private readonly cache = new Map<string, boolean>();
  private stamp = -1e9;

  /** `blocked(from, to)` says whether a line between two points runs into a building or the ground. */
  constructor(private readonly blocked: (ex: number, ey: number, ez: number, tx: number, ty: number, tz: number) => boolean = () => false) {}

  /** Brings the guard up to date with the camera (call each frame, with the wall clock in seconds). */
  update(camera: THREE.Camera, seconds: number): void {
    camera.updateMatrixWorld();
    this.proj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.proj);
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    if (seconds - this.stamp > FRESH || seconds < this.stamp) {
      this.cache.clear();
      this.stamp = seconds;
    }
  }

  /** Whether something at (x, y, z) (about `radius` metres across) is in front of the camera, close enough and in plain sight. */
  seen(x: number, y: number, z: number, radius = 3): boolean {
    return !this.canChange(x, y, z, radius);
  }

  /** Whether something may appear or vanish here without the player seeing it (see above). */
  canChange(x: number, y: number, z: number, radius = 3): boolean {
    const e = this.eye;
    const d = Math.hypot(x - e.x, y - e.y, z - e.z);
    if (d < MIN_DISTANCE) return false;
    if (d > FAR_SEE) return true;
    if (!this.frustum.intersectsSphere(this.sphere.set(this.p.set(x, y, z), radius))) return true;
    const key = `${Math.round(x / 3)},${Math.round(y / 3)},${Math.round(z / 3)}`;
    let hidden = this.cache.get(key);
    if (hidden === undefined) {
      hidden = this.blocked(e.x, e.y, e.z, x, y + 1, z);
      this.cache.set(key, hidden);
    }
    return hidden;
  }
}
