import * as THREE from 'three';

/** How quickly flying speed follows the keys: per second (higher is snappier). Speeding up is a little slower than slowing down. */
export const SPEED_UP = 7;
export const SLOW_DOWN = 10;
/** Sprint multiplier, and a jump: launch speed (m/s) and gravity (m/s^2). */
export const SPRINT = 3;
export const JUMP = 7.5;
export const GRAVITY = 22;

/** What the player is asking for: each axis -1..1 (W/S, D/A, E/Q), whether Shift is down, and whether Space is. */
export interface FlightInput {
  forward: number;
  strafe: number;
  vertical: number;
  sprint: boolean;
  jump: boolean;
}

/**
 * The movement of the free camera, apart from the keyboard and the mouse: its velocity eases towards what the keys ask for
 * (a short run-up and run-out instead of starting and stopping dead), two keys at once are no faster than one, Shift sprints,
 * and Space jumps when the camera is at ground level (and rises when it is well above it).
 */
export class Flight {
  readonly vel = new THREE.Vector3();
  /** Cruising speed, metres per second (the mouse wheel changes it). */
  speed = 60;
  private jumping = false;
  private jumpSpeed = 0;
  private readonly right = new THREE.Vector3();
  private readonly wish = new THREE.Vector3();

  /** True while a jump is in the air. */
  get airborne(): boolean {
    return this.jumping;
  }

  /** Stops dead (a new mode, a menu). */
  reset(): void {
    this.vel.set(0, 0, 0);
    this.jumping = false;
    this.jumpSpeed = 0;
  }

  /**
   * Moves `pos` for `dt` seconds. `look` is the direction the camera faces (its length is 1; with `level` set only its direction
   * along the ground is used), `floor(x, z)` the lowest height the camera may be at over a point.
   */
  step(dt: number, pos: THREE.Vector3, look: THREE.Vector3, input: FlightInput, floor: (x: number, z: number) => number, level = false): void {
    const low = floor(pos.x, pos.z);
    const grounded = pos.y - low < 0.15;
    const ahead = level ? this.wish.set(look.x, 0, look.z).normalize() : this.wish.copy(look);
    this.right.set(-look.z, 0, look.x).normalize();
    const dirX = ahead.x;
    const dirY = ahead.y;
    const dirZ = ahead.z;
    const rise = input.vertical + (input.jump && !grounded && !this.jumping && pos.y - low > 1.5 ? 1 : 0);
    this.wish.set(dirX * input.forward + this.right.x * input.strafe, dirY * input.forward + rise, dirZ * input.forward + this.right.z * input.strafe);
    if (this.wish.lengthSq() > 1) this.wish.normalize();
    const asked = this.wish.lengthSq() > 0;
    this.wish.multiplyScalar(this.speed * (input.sprint ? SPRINT : 1));
    this.vel.lerp(this.wish, 1 - Math.exp(-(asked ? SPEED_UP : SLOW_DOWN) * dt));
    if (this.vel.lengthSq() < 1e-4) this.vel.set(0, 0, 0);
    pos.addScaledVector(this.vel, dt);
    // a jump: up with a push, back down under gravity to where the ground holds the camera
    if (input.jump && grounded && !this.jumping) {
      this.jumping = true;
      this.jumpSpeed = JUMP;
    }
    if (this.jumping) {
      this.jumpSpeed -= GRAVITY * dt;
      pos.y += this.jumpSpeed * dt;
      if (this.jumpSpeed < 0 && pos.y <= floor(pos.x, pos.z)) this.jumping = false;
    }
  }
}
