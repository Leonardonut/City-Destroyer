import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Flight } from './flight';

export type CameraMode = 'free' | 'orbit' | 'chase';

const MIN_CLEARANCE = 2;
/** Radians of turn for each pixel of mouse movement (times the sensitivity setting). */
const LOOK_RATE = 0.0022;

/**
 * Free-fly (WASD + right-drag look), orbit, and chase (third person behind a possessed citizen) cameras sharing one
 * THREE camera; switching keeps the view. Orbit can also follow a moving target.
 */
export class CameraRig {
  mode: CameraMode = 'orbit';
  /** Turn off while a menu is open so typing doesn't fly the camera. */
  inputEnabled = true;
  /** Orbit mode: keep the orbit target on this moving point (e.g. a citizen). */
  follow: (() => { x: number; y: number; z: number } | null) | null = null;
  /** True while the mouse is captured (pointer lock) and turns the free camera; Esc lets go. */
  mouseLook = false;
  /** Called when mouse look turns on or off. */
  onMouseLook: ((on: boolean) => void) | null = null;

  /** 0..1: how hard the ground is shaking under the camera (a building coming down nearby); set each frame. */
  shake = 0;
  private shaken = false;
  private readonly shakeMove = new THREE.Vector3();
  private readonly shakeTurn = new THREE.Quaternion();
  private orbit: OrbitControls;
  private keys = new Set<string>();
  private yaw = 0;
  private pitch = 0;
  private looking = false;
  private readonly chaseTarget = new THREE.Vector3();
  private chaseYaw = 0;
  private chasePitch = 0.4;
  private chaseDist = 6;
  private chasePrimed = false;
  private readonly flight = new Flight();
  private readonly lookDir = new THREE.Vector3();

  constructor(
    private camera: THREE.PerspectiveCamera,
    private readonly dom: HTMLElement,
    private groundAt: (x: number, z: number) => number,
    private readonly sensitivity: () => number = () => 1,
  ) {
    this.orbit = new OrbitControls(camera, dom);
    this.orbit.enableDamping = true;
    this.orbit.maxPolarAngle = Math.PI / 2 - 0.03;
    this.orbit.minDistance = 10;
    this.orbit.maxDistance = 2600;

    addEventListener('keydown', (e) => {
      if (!this.inputEnabled || (e.target instanceof HTMLElement && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName))) return;
      if (e.code === 'KeyC' && !e.repeat && this.mode !== 'chase') this.setMode(this.mode === 'free' ? 'orbit' : 'free');
      if (e.code === 'Tab' && !e.repeat && this.mode !== 'chase') {
        e.preventDefault();
        this.toggleMouseLook();
      }
      if (e.code === 'Space' && this.mouseLook) e.preventDefault(); // (it jumps; the page must not scroll)
      this.keys.add(e.code);
    });
    // mouse look: the pointer is captured, and each movement turns the camera
    document.addEventListener('pointerlockchange', () => {
      const on = document.pointerLockElement === dom;
      if (on === this.mouseLook) return;
      this.mouseLook = on;
      if (!on) this.keys.clear();
      this.onMouseLook?.(on);
    });
    document.addEventListener('mousemove', (e) => {
      if (!this.mouseLook || this.mode !== 'free') return;
      const k = LOOK_RATE * this.sensitivity();
      this.yaw -= e.movementX * k;
      this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch - e.movementY * k));
      this.applyLook();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.addEventListener('pointerdown', (e) => {
      if (this.mode === 'free' && e.button === 2) {
        this.looking = true;
        dom.setPointerCapture(e.pointerId);
      }
    });
    dom.addEventListener('pointerup', () => (this.looking = false));
    dom.addEventListener('pointermove', (e) => {
      if (!this.looking) return;
      const k = 0.003 * this.sensitivity();
      this.yaw -= e.movementX * k;
      this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch - e.movementY * k));
      this.applyLook();
    });
    dom.addEventListener(
      'wheel',
      (e) => {
        if (this.mode === 'free') this.flight.speed = Math.max(5, Math.min(600, this.flight.speed * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
        else if (this.mode === 'chase') this.chaseDist = Math.max(2.5, Math.min(30, this.chaseDist * (e.deltaY < 0 ? 0.9 : 1.1)));
      },
      { passive: true },
    );
    this.setMode('orbit');
  }

  /** Captures the mouse to look around with (switching to the free camera), or lets it go. Needs a click or key press to start. */
  toggleMouseLook(): void {
    if (this.mouseLook) {
      document.exitPointerLock();
      return;
    }
    if (this.mode !== 'free') this.setMode('free');
    try {
      (this.dom.requestPointerLock?.() as unknown as Promise<void> | undefined)?.catch?.(() => undefined);
    } catch {
      /* the browser refused: right-drag still looks */
    }
  }

  setMode(mode: CameraMode): void {
    if (mode !== 'free') {
      if (document.pointerLockElement === this.dom) document.exitPointerLock();
      this.flight.reset();
    }
    this.mode = mode;
    this.orbit.enabled = mode === 'orbit';
    if (mode === 'orbit') {
      // aim the orbit target at the ground point the camera is looking at
      const fwd = this.camera.getWorldDirection(new THREE.Vector3());
      const p = this.camera.position;
      const ground = this.groundAt(p.x, p.z);
      const dist = fwd.y < -0.05 ? Math.min(800, (p.y - ground) / -fwd.y) : 150;
      this.orbit.target.copy(p).addScaledVector(fwd, Math.max(dist, 30));
    } else if (mode === 'free') {
      const e = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
      this.yaw = e.y;
      this.pitch = e.x;
    }
  }

  /** Overview shot looking at (x, y, z) from `dist` away. */
  frame(x: number, y: number, z: number, dist: number): void {
    this.camera.position.set(x, y + dist * 0.7, z + dist * 0.8);
    this.orbit.target.set(x, y, z);
    this.camera.lookAt(this.orbit.target);
    this.follow = null;
    this.setMode('orbit');
  }

  /** Smoothly bring the orbit view to a point, keeping the current viewing angle (used by "locate"). */
  focusOn(x: number, y: number, z: number, dist = 90): void {
    if (this.mode !== 'orbit') this.setMode('orbit');
    const dir = this.camera.position.clone().sub(this.orbit.target).normalize();
    this.orbit.target.set(x, y, z);
    this.camera.position.set(x, y, z).addScaledVector(dir, dist);
  }

  /** Third-person camera behind a target; call chaseLook each frame to steer it. */
  enterChase(x: number, y: number, z: number, yaw: number): void {
    this.follow = null;
    this.mode = 'chase';
    this.orbit.enabled = false;
    this.chaseTarget.set(x, y, z);
    this.chaseYaw = yaw;
    this.chasePitch = 0.4;
    this.chasePrimed = false;
  }

  /** Points the chase camera: `yaw` is the direction the camera looks (radians, atan2(z, x)); `target` is what it follows. */
  chaseLook(target: { x: number; y: number; z: number }, yaw: number, pitch: number): void {
    this.chaseTarget.set(target.x, target.y, target.z);
    this.chaseYaw = yaw;
    this.chasePitch = Math.max(0.05, Math.min(1.3, pitch));
  }

  exitChase(): void {
    this.orbit.target.copy(this.chaseTarget);
    this.setMode('orbit');
    this.orbit.target.copy(this.chaseTarget);
  }

  /** While true, left-drag no longer rotates the orbit view (it is used for box selection); middle-drag rotates instead. */
  setLeftDragRotates(on: boolean): void {
    this.orbit.mouseButtons.LEFT = on ? THREE.MOUSE.ROTATE : (null as never);
    this.orbit.mouseButtons.MIDDLE = on ? THREE.MOUSE.DOLLY : THREE.MOUSE.ROTATE;
  }

  update(dt: number): void {
    // take last frame's shake off again, so it never builds up in the camera's real position
    if (this.shaken) {
      this.camera.position.sub(this.shakeMove);
      this.camera.quaternion.premultiply(this.shakeTurn.invert());
      this.shaken = false;
    }
    if (this.mode === 'orbit') {
      const f = this.follow?.();
      if (f) {
        const k = Math.min(1, 6 * dt);
        const dx = (f.x - this.orbit.target.x) * k;
        const dy = (f.y - this.orbit.target.y) * k;
        const dz = (f.z - this.orbit.target.z) * k;
        this.orbit.target.add(new THREE.Vector3(dx, dy, dz));
        this.camera.position.add(new THREE.Vector3(dx, dy, dz));
      }
      this.orbit.update();
    } else if (this.mode === 'chase') {
      const cp = Math.cos(this.chasePitch);
      // the camera sits behind the target, looking along yaw
      const want = new THREE.Vector3(
        this.chaseTarget.x - Math.cos(this.chaseYaw) * cp * this.chaseDist,
        this.chaseTarget.y + 1.5 + Math.sin(this.chasePitch) * this.chaseDist,
        this.chaseTarget.z - Math.sin(this.chaseYaw) * cp * this.chaseDist,
      );
      if (!this.chasePrimed) {
        this.camera.position.copy(want);
        this.chasePrimed = true;
      } else this.camera.position.lerp(want, Math.min(1, 14 * dt));
      this.camera.lookAt(this.chaseTarget.x, this.chaseTarget.y + 2.4, this.chaseTarget.z);
    } else if (this.inputEnabled) this.fly(dt);
    else {
      this.flight.reset();
      if (this.mouseLook) document.exitPointerLock(); // (a menu is open)
    }
    const p = this.camera.position;
    p.y = Math.max(p.y, this.groundAt(p.x, p.z) + MIN_CLEARANCE);
    if (this.shake > 0.003) {
      const a = this.shake;
      this.shakeMove.set((Math.random() - 0.5) * 1.4 * a, (Math.random() - 0.5) * 1.1 * a, (Math.random() - 0.5) * 1.4 * a);
      this.shakeTurn.setFromEuler(new THREE.Euler((Math.random() - 0.5) * 0.016 * a, (Math.random() - 0.5) * 0.016 * a, (Math.random() - 0.5) * 0.01 * a));
      p.add(this.shakeMove);
      this.camera.quaternion.premultiply(this.shakeTurn);
      this.shaken = true;
    }
  }

  /**
   * Free flight. W/S go the way the camera faces (along the ground when the mouse is not captured), A/D sideways, Q/E down and
   * up; Shift sprints. See `Flight` for the easing, the diagonals and the jump (with the mouse captured, Space jumps).
   */
  private fly(dt: number): void {
    const k = (c: string) => (this.keys.has(c) ? 1 : 0);
    if (this.mouseLook) this.camera.getWorldDirection(this.lookDir);
    else this.lookDir.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.flight.step(
      dt,
      this.camera.position,
      this.lookDir,
      { forward: k('KeyW') - k('KeyS'), strafe: k('KeyD') - k('KeyA'), vertical: k('KeyE') - k('KeyQ'), sprint: this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'), jump: this.mouseLook && this.keys.has('Space') },
      (x, z) => this.groundAt(x, z) + MIN_CLEARANCE,
      !this.mouseLook,
    );
  }

  private applyLook(): void {
    this.camera.quaternion.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
  }
}
