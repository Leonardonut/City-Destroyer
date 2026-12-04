import * as THREE from 'three';
import { DAY_SECONDS } from '../sim/clock';
import { BlockerGrid } from '../sim/collapse';
import { Crowd, type Person } from '../sim/crowd';
import type { Ground } from '../sim/ground';
import { ageOf, type Npc } from '../sim/npc';
import { hourOf, type NpcSim, type Stance } from '../sim/npcsim';
import { personaOf, unit, type Persona } from '../sim/personas';
import { heightAt } from '../sim/terrain';
import type { RagdollWorld } from '../sim/physics';
import { KERB, type Fleet, type Pose } from '../sim/vehicle';
import type { ParkedCars } from '../sim/parking';
import { PARKING_SPACE } from '../sim/roadside';
import { pointAlong } from '../sim/routing';
import { ownedVehicle, VEHICLES, type VehicleLook } from '../sim/vehicles';
import { carMatrix } from './carPose';
import type { Path } from '../sim/routing';
import { DogCrowd } from './dog';
import { ACCESSORY, HAIR_STYLES, HUMAN_HEIGHT, HumanCrowd, POSE, ragdollGeometry, type HumanLook } from './human';
import type { ViewGuard } from './viewGuard';
import { carriesBags, dressed, dressFor, now_and_then, type Dress } from './persona';
import { propGeometry } from './props';
import { Seating, type Furniture } from './seating';
import { MAX_PARTS, MAX_RAGDOLLS } from '../sim/physics';
import { LIMB } from '../sim/reaction';
import type { VehicleSet } from './vehicleSet';

/** Instance capacity. */
const CAP = 8000;
/** Ragdolls in view at once (every body the physics keeps). */
/** Bodies drawn at once: the people who are down and the limbs torn off them (a limb takes a slot of its own). */
const RAG_CAP = MAX_RAGDOLLS + MAX_PARTS;
/** Stumps drawn at once (the cut ends of limbs, on the body and on the limb). */
const STUMP_CAP = MAX_RAGDOLLS * 2 + MAX_PARTS;
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const WHITE = new THREE.Color('#ffffff');
/** The cut end of a limb: red when there is blood, bare flesh when there is not. */
const CUT = new THREE.Color('#8a0f13');
const FLESH = new THREE.Color('#b9877c');
/** Where each limb joins the torso, in the torso's frame, and where the torn-off limb's own cut end is in its frame. */
const JOINT: Record<keyof typeof LIMB, [number, number, number]> = { head: [0, 0.3, 0], legL: [0, -0.27, 0.095], legR: [0, -0.27, -0.095], armL: [0, 0.24, 0.225], armR: [0, 0.24, -0.225] };
const CUT_END: Record<keyof typeof LIMB, [number, number, number]> = { head: [0, -0.11, 0], legL: [0, 0.45, 0], legR: [0, 0.45, 0], armL: [0, 0.28, 0], armR: [0, 0.28, 0] };
const BLOOD = new THREE.Color('#6a0c10');
/** Beyond this distance from the camera walkers are not drawn (at this range a person is a few pixels), and beyond the second one cars are not (a car is still plain to see further out). */
const DRAW_RADIUS = 380;
/** People nearer than this (metres) are drawn with the full model, the rest with the simple one. */
const LOD_NEAR = 70;
const CAR_RADIUS = 900;
/** Seconds a car stands in front of debris or a roadblock before it looks for another way, and seconds it stands still for no reason before it does. */
const JAM_WAIT = 5;
const STALL_WAIT = 14;
/** Seconds a rider takes to walk from a parked motorcycle to the door at least, and how fast they walk (m/s). */
const DISMOUNT_MIN = 1.5;
const WALK = 1.5;
const SKIN = ['#f1c9a5', '#e0ac82', '#c68863', '#8d5a3c', '#5a3a26'].map((c) => new THREE.Color(c));
/** Hair: dark shades for most, with some brown, auburn, fair and grey. */
const HAIR = ['#1b1512', '#2a1f18', '#3a2a1e', '#56391f', '#7a4a26', '#a8551f', '#c9a25a', '#e0cc8a', '#8d8d8a'].map((c) => new THREE.Color(c));
const Y = new THREE.Vector3(0, 1, 0);

/** A person on foot this frame. `crossing` is true while they are crossing a road on a signal's say-so (see `crossing`). */
type Slot = Person & { npc: Npc; moving: boolean; crossing: boolean; /** Where the person is fixed by a seat, a place at a bus stop or a stall: they do not walk or get nudged. */ spot: boolean; seated: boolean; chat: boolean; vendor: boolean };

/** Who a person is: their persona, how they dress, and the look that results (kept until something about them changes). */
interface Identity {
  /** What this was worked out from, so the next frame can tell nothing has changed without building anything: the game day, the trade, the outfit. */
  day: number;
  labour: boolean;
  profession: string;
  shirt: string;
  pants: string;
  hat: string | null;
  skin: number;
  sig: string;
  persona: Persona;
  dress: Dress;
  look: HumanLook;
  /** The same person carrying shopping bags (for the walk home from the shops). */
  bagged: HumanLook;
}

/** Coats for dogs. */
const COATS = ['#8a5a32', '#2a2420', '#e8e0d0', '#c9a05a', '#6b6b68', '#a0653a'].map((c) => new THREE.Color(c));
const BAG_COLORS = ['#d9453a', '#2f7fb8', '#e8b923', '#3a9a5a', '#a04fb0', '#f08a4b'].map((c) => new THREE.Color(c));
const STALL_TINTS = ['#c0392b', '#2f7fb8', '#e8b923', '#3a9a5a', '#e67e22'].map((c) => new THREE.Color(c));

/**
 * True while a walker is inside one of the signalled crossings of their route (from a little before the kerb to a little
 * after the far side): they are there because the signal let them, so a car that still runs into them has not been
 * modelled as their fault. They are not knocked down; the car is made to stop for them instead.
 */
function crossing(path: Path | null | undefined, s: number | undefined): boolean {
  if (!path?.gates || s === undefined) return false;
  for (const g of path.gates) if (g.kind === 'ped' && s >= g.stop - 2.5 && s <= g.clear + 2.5) return true;
  return false;
}

/** A person's own pose state, kept between frames so they turn, start and stop smoothly. */
interface Anim {
  heading: number;
  phase: number;
  /** 0 standing .. 1 walking: eased, so standing blends into walking and back. */
  walk: number;
  idle: number;
  /** Speed (m/s) and where they were last frame, for measuring it. */
  v: number;
  lx: number;
  lz: number;
  seen: number;
}

/** Stable pseudo-random numbers from an id, for a person's build and looks. */
const rnd = (id: number, k: number) => {
  const x = Math.sin(id * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Draws the citizens that are outdoors as instanced people (see human.ts): a full body with head and hair, torso, arms and
 * legs, walking with a natural swing, breathing when they stand, turning smoothly, each with their own height, build, skin,
 * hair and clothes. Indoor NPCs cost nothing; walkers beyond the draw radius or outside the view are skipped.
 */
export class NpcView {
  readonly group = new THREE.Group();
  private readonly humans: HumanCrowd;
  /** The people far from the camera: the same people, drawn with a simpler model. */
  private readonly humansFar: HumanCrowd;
  private readonly rTorso: THREE.InstancedMesh;
  private readonly rHead: THREE.InstancedMesh;
  private readonly rLegL: THREE.InstancedMesh;
  private readonly rLegR: THREE.InstancedMesh;
  private readonly rArmL: THREE.InstancedMesh;
  private readonly rArmR: THREE.InstancedMesh;
  private readonly stumps: THREE.InstancedMesh;
  /** Whether the cut ends of torn-off limbs bleed (the blood setting). */
  bloody = true;
  private readonly stained = new THREE.Color();
  private readonly fade = new THREE.Vector3();
  private readonly pt = new THREE.Vector3();
  private stance: ReadonlyMap<number, Stance> | null = null;
  private readonly anim = new Map<number, Anim>();
  private readonly identities = new Map<number, Identity>();
  private seating = new Seating();
  private readonly dogs: DogCrowd;
  private readonly stalls: THREE.InstancedMesh;
  private readonly stallList: { x: number; z: number; rot: number; tint: number }[] = [];
  private readonly standing = new Set<number>();
  private frame = 0;
  private readonly looksOfCars = new Map<number, VehicleLook>();
  /** Cars that found their way shut (debris, a roadblock) and took another road or turned round: the trip they were on, and the new route. */
  private readonly detours = new Map<number, { base: Path; path: Path }>();
  /** What may appear or vanish unseen (set by the game; unset: anywhere). */
  guard: ViewGuard | null = null;
  /** Cars taken off the road out of sight because they were stuck: the trip they were on (they are not put back on it). */
  private readonly gone = new Map<number, Path>();
  /** Riders walking from a parked motorcycle to the door they were bound for. */
  private readonly dismounts: { id: number; x: number; z: number; tx: number; tz: number; age: number; dur: number }[] = [];
  private readonly lastCam = new THREE.Vector3(1e9, 0, 0);
  private jumpUntil = 0;
  /** When (wall clock, ms) a jammed car may look for a way round again. */
  private readonly retry = new Map<number, number>();
  private readonly colors = new Map<string, THREE.Color>();
  private readonly frustum = new THREE.Frustum();
  private readonly sphere = new THREE.Sphere();
  private readonly proj = new THREE.Matrix4();
  private readonly base = new THREE.Matrix4();
  private readonly dogBase = new THREE.Matrix4();
  private readonly part = new THREE.Matrix4();
  private readonly local = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly out: { x: number; z: number; heading: number; vehicle?: boolean; moving?: boolean; s?: number; path?: Path | null } = { x: 0, z: 0, heading: 0 };
  private readonly pose: Pose = { x: 0, z: 0, heading: 0 };
  private ground: Ground | null = null;
  private readonly crowd = new Crowd((x, z) => this.ground?.onRoad(x, z) ?? false);
  /** Debris on the ground that walkers go round (set by the world when it changes). */
  readonly blocks = new BlockerGrid();
  private readonly slots: Slot[] = [];
  private readonly pool: Slot[] = [];
  /** How many NPCs were drawn last sync. */
  drawn = 0;
  /** Citizens shown as ragdolls instead (so they are not also drawn standing). */
  hidden: ReadonlySet<number> = new Set();
  /** Citizens to mark with a gold marker, the one under the cursor (white), and the possessed one (magenta). */
  readonly selected = new Set<number>();
  hover = -1;
  possessed = -1;
  private readonly marker: THREE.InstancedMesh;
  private readonly markerColors = { selected: new THREE.Color('#ffd23f'), hover: new THREE.Color('#ffffff'), possessed: new THREE.Color('#ff4fd8') };
  // what was drawn last sync, for picking: citizen id and ground position, with the height of what was drawn
  private readonly drawnId: number[] = [];
  private readonly drawnPos = new Float32Array(CAP * 3);
  private readonly drawnTall: number[] = [];

  constructor(private readonly vehicles: VehicleSet) {
    const make = (geo: THREE.BufferGeometry, cap = CAP) => {
      const m = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.8 }), cap);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.count = 0;
      m.frustumCulled = false;
      this.group.add(m);
      return m;
    };
    this.humans = new HumanCrowd(CAP);
    this.humansFar = new HumanCrowd(CAP, true);
    this.group.add(this.humans.mesh, this.humansFar.mesh);
    this.dogs = new DogCrowd(400);
    this.group.add(this.dogs.mesh);
    this.stalls = make(propGeometry.stall(), 120);
    (this.stalls.material as THREE.MeshStandardMaterial).vertexColors = true;
    // a ragdoll's parts are rigid, each one colour
    const rag = ragdollGeometry();
    this.rTorso = make(rag.torso, RAG_CAP);
    this.rHead = make(rag.head, RAG_CAP);
    this.rLegL = make(rag.leg, RAG_CAP);
    this.rLegR = make(rag.leg.clone(), RAG_CAP);
    this.rArmL = make(rag.arm, RAG_CAP);
    this.rArmR = make(rag.arm.clone(), RAG_CAP);
    this.stumps = make(new THREE.IcosahedronGeometry(0.085, 0), STUMP_CAP);
    // markers float above marked citizens and show through walls of crowd
    this.marker = new THREE.InstancedMesh(
      new THREE.ConeGeometry(0.55, 1.1, 6).rotateX(Math.PI).translate(0, 0.55, 0),
      new THREE.MeshBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true, opacity: 0.95 }),
      CAP,
    );
    this.marker.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 3), 3);
    this.marker.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.marker.count = 0;
    this.marker.frustumCulled = false;
    this.marker.renderOrder = 20;
    this.group.add(this.marker);
  }

  /**
   * The citizen drawn nearest to a screen point (pixels, origin top-left), or -1. Only citizens drawn last frame can
   * be picked, i.e. outdoors and in view.
   */
  pick(mx: number, my: number, camera: THREE.PerspectiveCamera, width: number, height: number): number {
    let best = -1;
    let bestD = Infinity;
    const v = this.p;
    const ppu = height / 2 / Math.tan((camera.fov * Math.PI) / 360); // pixels per unit at distance 1
    for (let i = 0; i < this.drawnId.length; i++) {
      const x = this.drawnPos[i * 3];
      const y = this.drawnPos[i * 3 + 1];
      const z = this.drawnPos[i * 3 + 2];
      const tall = this.drawnTall[i];
      const dist = camera.position.distanceTo(v.set(x, y + tall / 2, z));
      v.project(camera);
      const px = ((v.x + 1) / 2) * width;
      const py = ((1 - v.y) / 2) * height;
      const r = Math.min(46, Math.max(14, ((tall * ppu) / dist) * 0.7));
      const d = Math.hypot(px - mx, py - my);
      if (d < r && d < bestD) {
        bestD = d;
        best = this.drawnId[i];
      }
    }
    return best;
  }

  private color(hex: string): THREE.Color {
    let c = this.colors.get(hex);
    if (!c) this.colors.set(hex, (c = new THREE.Color(hex)));
    return c;
  }

  /**
   * Recomputes which NPCs are visible and where; `timeMs` drives the walk cycle and `dt` (real seconds) the crowd. Walkers
   * are nudged apart so no two stand inside each other; cars are driven by the shared `fleet` (following distance, signals,
   * curves) and rest on the slope under them.
   */
  sync(sim: NpcSim, camera: THREE.PerspectiveCamera, timeMs: number, dt: number, ground: Ground, fleet: Fleet, ragdolls?: RagdollWorld): void {
    this.ground = ground;
    this.stance = sim.stance;
    // (when the camera jumps across the city the cars round the new spot have to be there at once)
    if (camera.position.distanceTo(this.lastCam) > 250) this.jumpUntil = timeMs + 2500;
    this.lastCam.copy(camera.position);
    const step = Math.min(dt, 0.1);
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.proj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    sim.pathBudget = 150;
    const cam = camera.position;
    const reach2 = (CAR_RADIUS + 250) ** 2; // NPC.x/z can be stale for distant NPCs, so cull coarsely first
    const t = sim.smooth;
    const hour = hourOf(sim.time);
    this.standing.clear();
    this.stallList.length = 0;
    let cars = 0;
    let marks = 0;
    let people = 0;
    let nearPeople = 0;
    let farPeople = 0;
    this.drawnId.length = 0;
    this.drawnTall.length = 0;
    const pose = this.pose;
    const mark = (npc: Npc, x: number, y: number, z: number, tall: number) => {
      if (this.drawnId.length < CAP) {
        this.drawnPos.set([x, y, z], this.drawnId.length * 3);
        this.drawnId.push(npc.id);
        this.drawnTall.push(tall);
      }
      const m = npc.id === this.possessed ? 'possessed' : npc.id === this.hover ? 'hover' : this.selected.has(npc.id) ? 'selected' : null;
      if (m && marks < CAP) {
        const md = Math.min(3, Math.max(0.3, cam.distanceTo(this.p.set(x, y, z)) / 60));
        this.base.compose(this.p.set(x, y + tall + 0.8 * md + Math.sin(timeMs * 0.006) * 0.25, z), this.q.identity(), this.s.setScalar(1.3 * md));
        this.marker.setMatrixAt(marks, this.base);
        this.marker.setColorAt(marks, this.markerColors[m]);
        marks++;
      }
    };
    // (a thing is in view if any part of it is, not only its middle: a car half over the edge of the screen is still drawn)
    const inView = (x: number, y: number, z: number, radius: number) => this.frustum.intersectsSphere(this.sphere.set(this.p.set(x, y, z), radius));
    const drawCar = (npc: Npc, x: number, z: number, heading: number) => {
      if (!inView(x, heightAt(ground.terrain, x, z) + 1.2, z, 4) || cars >= CAP) return;
      const y = carMatrix(this.base, ground, x, z, heading);
      const drive = fleet.get(npc.id);
      cars++;
      this.vehicles.add(this.vehicleOf(npc), this.base, { damage: drive?.damage, dwelling: drive?.dwelling, parts: drive?.parts, scorch: drive?.scorch, seed: npc.id * 0.13 });
      mark(npc, x, y, z, 1.6);
    };

    // pass 1: the people on foot (their route points), and the cars, which are driven right away
    this.slots.length = 0;
    for (const npc of sim.npcs) {
      if ((npc.x - cam.x) ** 2 + (npc.z - cam.z) ** 2 > reach2) continue;
      if (this.hidden.has(npc.id)) continue;
      if (npc.phase === 'outside' && !npc.controlled) this.standing.add(npc.id);
      let vendor = false;
      if (!sim.locate(npc, t, this.out)) {
        if (!this.vendorSpot(npc, sim, hour)) continue;
        vendor = true;
      }
      const { x, z, heading } = this.out;
      const away2 = (x - cam.x) ** 2 + (z - cam.z) ** 2;
      if (away2 > (this.out.vehicle ? CAR_RADIUS : DRAW_RADIUS) ** 2) continue;
      if (this.out.vehicle && this.out.path) {
        const planned = this.out.path;
        // (a car taken off the road because it was stuck stays off it for the rest of that trip)
        if (this.gone.get(npc.id) === planned) continue;
        if (this.gone.has(npc.id)) this.gone.delete(npc.id);
        // (a car's route has been replaced by another way round)
        const around = this.detours.get(npc.id);
        if (around && around.base !== planned) this.detours.delete(npc.id);
        const path = around && around.base === planned ? around.path : planned;
        const secs = Math.max(1, (npc.arrive - npc.depart) * DAY_SECONDS);
        const plan: Parameters<Fleet['drive']>[2] = { from: around && around.base === planned ? 0 : this.out.s ?? 0, cruise: Math.min(19, Math.max(9, (1.15 * path.len) / secs)), color: npc.id, ends: true, spec: VEHICLES[this.vehicleOf(npc).kind] };
        // a car new to the road: it parks at the kerb where its trip ends, and leaves from the place it was parked in
        const fresh = fleet.get(npc.id)?.path !== path;
        const mine = fresh ? this.parked?.carOf(npc.id) : undefined;
        if (fresh) {
          // a car is not put on the road in the middle of a street where the player is looking (except when the view has just jumped here)
          if ((this.out.s ?? 0) > 10 && !around && timeMs > this.jumpUntil && this.guard?.seen(pose.x, ground.y(x, z), z, 3) && away2 < 420 * 420) continue;
          plan.stopAt = this.parkingSpot(path, plan.spec!);
          pointAlong(path, 0, this.start);
          if (mine && (this.out.s ?? 0) < 6 && Math.hypot(mine.x - this.start.x, mine.z - this.start.z) < 30) plan.start = { x: mine.x, z: mine.z, heading: mine.heading };
          else if (!mine && (this.out.s ?? 0) < 6 && npc.fromDoor && this.guard && !this.guard.canChange(this.start.x, ground.y(this.start.x, this.start.z), this.start.z)) {
            // no car of theirs is parked here and the street is in view: it comes out of the drive or garage beside the building and swings onto the road
            const n = Math.hypot(npc.fromDoor.x - npc.fromDoor.cx, npc.fromDoor.z - npc.fromDoor.cz) || 1;
            const ux = (npc.fromDoor.x - npc.fromDoor.cx) / n;
            const uz = (npc.fromDoor.z - npc.fromDoor.cz) / n;
            plan.start = { x: npc.fromDoor.x + ux * 7.5, z: npc.fromDoor.z + uz * 7.5, heading: Math.atan2(-uz, -ux) };
          }
        }
        if (around && around.base === planned && fresh) plan.start = { x: this.last.x, z: this.last.z, heading: this.last.heading };
        if (fleet.drive(npc.id, path, plan, pose)) {
          drawCar(npc, pose.x, pose.z, pose.heading);
          if (mine) this.parked?.remove(mine.id); // (it has pulled out)
          // held up in front of debris or a roadblock for a while, or standing still for no reason: another road to where it is going, else back the way it came
          const d = fleet.get(npc.id);
          if (d && (d.jam > JAM_WAIT || d.stall > STALL_WAIT) && !around && timeMs >= (this.retry.get(npc.id) ?? 0)) {
            const way = (npc.toDoor && sim.detour(d.x, d.z, { door: npc.toDoor }, d.heading)) || (npc.fromDoor && sim.detour(d.x, d.z, { door: npc.fromDoor }, d.heading));
            if (way) {
              this.detours.set(npc.id, { base: planned, path: way });
              this.last.x = d.x;
              this.last.z = d.z;
              this.last.heading = d.heading;
            } else {
              this.retry.set(npc.id, timeMs + 6000);
              // no way round, and stuck a good while: taken off the road where nobody can see it go (and not put back for the rest of the trip)
              if (d.stall > 2 * STALL_WAIT && this.guard?.canChange(d.x, ground.y(d.x, d.z), d.z)) {
                fleet.drop(npc.id);
                this.gone.set(npc.id, planned);
              }
            }
          }
        }
        continue;
      }
      if (this.out.vehicle) continue;
      if (!inView(x, ground.y(x, z) + 1, z, 1.8)) continue;
      if (this.slots.length >= CAP) continue;
      let slot = this.pool[this.slots.length];
      if (!slot) this.pool.push((slot = { key: 0, x: 0, z: 0, heading: 0, npc, moving: false, crossing: false, spot: false, seated: false, chat: false, vendor: false }));
      slot.key = npc.id;
      slot.x = x;
      slot.z = z;
      slot.heading = heading;
      slot.fixed = npc.controlled || vendor;
      slot.npc = npc;
      slot.moving = !!this.out.moving;
      slot.crossing = !npc.controlled && crossing(this.out.path, this.out.s);
      slot.spot = vendor;
      slot.seated = false;
      slot.chat = false;
      slot.vendor = vendor;
      this.slots.push(slot);
    }
    // a rider who has left a parked motorcycle walks to the door as a person, and goes in
    for (let i = this.dismounts.length - 1; i >= 0; i--) {
      const dm = this.dismounts[i];
      dm.age += step;
      const npc = sim.npc(dm.id);
      if (!npc || dm.age >= dm.dur) {
        this.dismounts.splice(i, 1);
        continue;
      }
      const f = dm.age / dm.dur;
      const hx = dm.tx - dm.x;
      const hz = dm.tz - dm.z;
      let slot = this.pool[this.slots.length];
      if (!slot) this.pool.push((slot = { key: 0, x: 0, z: 0, heading: 0, npc, moving: true, crossing: false, spot: false, seated: false, chat: false, vendor: false }));
      if (this.slots.length >= CAP) continue;
      slot.key = npc.id;
      slot.x = dm.x + hx * f;
      slot.z = dm.z + hz * f;
      slot.heading = Math.atan2(hz, hx);
      slot.fixed = true;
      slot.npc = npc;
      slot.moving = true;
      slot.crossing = false;
      slot.spot = false;
      slot.seated = false;
      slot.chat = false;
      slot.vendor = false;
      this.slots.push(slot);
    }
    this.arrange(sim.time);
    // cars that have come to the end of their trip park where they stopped, at the kerb
    for (const a of fleet.arrivals.splice(0)) {
      const look = this.looksOfCars.get(a.key);
      if (!look || !this.parked) continue;
      this.park(a, look, sim, ground);
    }
    // cars whose trip is over but which have not reached the end of the road yet carry on to it
    for (const d of fleet.leftovers()) {
      const npc = sim.npc(d.key);
      const around = this.detours.get(d.key);
      if (!npc || !npc.drive || (around ? around.path : npc.path) !== d.path) {
        // a car whose trip is over (or whose owner is gone) that the player can see is left standing at the kerb, not made to vanish
        const look = this.looksOfCars.get(d.key);
        if (look && this.parked && this.guard && !this.guard.canChange(d.x, ground.y(d.x, d.z), d.z)) this.park({ key: d.key, x: d.x, z: d.z, heading: d.heading }, look, sim, ground);
        fleet.drop(d.key);
      }
      else if (t >= npc.arrive && (d.x - cam.x) ** 2 + (d.z - cam.z) ** 2 < CAR_RADIUS ** 2)
        if (fleet.drive(d.key, d.path, { from: d.s, cruise: 12, color: d.key, ends: true, spec: d.spec }, pose)) drawCar(npc, pose.x, pose.z, pose.heading);
    }

    // pass 2: walkers go round debris lying on their way (their route point is moved out to the edge of it), then are kept a body width apart
    if (this.blocks.count > 0) for (const slot of this.slots) if (!slot.fixed && this.blocks.near(slot.x, slot.z)) this.blocks.pushOut(slot, 0.45);
    this.crowd.resolve(dt, this.slots);
    this.frame++;
    const now = sim.time;
    const seconds = timeMs / 1000;
    let dogs = 0;
    for (const slot of this.slots) {
      const npc = slot.npc;
      const { x, z } = slot;
      const y = ground.y(x, z);
      const who = this.identityOf(npc, now);
      const age = ageOf(npc, now);
      const cadence = npc.jog ? 1.3 : who.persona.age === 'child' ? 1.35 : who.persona.age === 'elder' ? 0.85 : 1;
      this.step(npc.id, x, z, slot.heading, slot.moving && !slot.spot, step, cadence, slot.spot);
      const st = this.anim.get(npc.id)!;
      const { h, w } = this.buildOf(npc.id, age);
      const pose = this.poseOf(slot, who, st, seconds);
      const bags = npc.bags && npc.phase === 'travel' && carriesBags(who.dress) && pose !== POSE.sit;
      const look = bags ? who.bagged : who.look;
      mark(npc, x, y, z, HUMAN_HEIGHT * h + (look.hat ? 0.05 : 0));
      this.base.compose(this.p.set(x, y, z), this.q.setFromAxisAngle(Y, -st.heading), this.s.set(w, h, w));
      // children take short quick steps, the old shorter slow ones, runners long ones
      const gait = npc.jog ? 1.3 : who.persona.age === 'child' ? 0.72 : who.persona.age === 'elder' ? 0.8 : 1;
      const stride = Math.min(1.45, Math.max(0.7, 0.55 + st.v * 0.2)) * (0.92 + 0.16 * rnd(npc.id, 11)) * gait;
      // (people beyond a short way from the camera are a few pixels tall: they get the simple model)
      const far = (x - cam.x) ** 2 + (z - cam.z) ** 2 > LOD_NEAR * LOD_NEAR;
      if (far) this.humansFar.set(farPeople++, this.base, look, st.phase, st.walk, st.idle, stride, pose);
      else this.humans.set(nearPeople++, this.base, look, st.phase, st.walk, st.idle, stride, pose);
      people++;
      // a dog walker's dog trots alongside (and sits when its owner does)
      if (who.persona.habit === 'dogwalker' && !slot.seated && dogs < 400) {
        const hd = st.heading + 0.12 * Math.sin(seconds * 0.9 + npc.id);
        const dx = x + Math.cos(st.heading) * 0.5 - Math.sin(st.heading) * 0.75;
        const dz = z + Math.sin(st.heading) * 0.5 + Math.cos(st.heading) * 0.75;
        const dy = ground.y(dx, dz);
        const size = 0.85 + 0.35 * rnd(npc.id, 13);
        this.dogBase.compose(this.p.set(dx, dy, dz), this.q.setFromAxisAngle(Y, -hd), this.s.set(size, size, size));
        this.dogs.set(dogs++, this.dogBase, COATS[Math.floor(rnd(npc.id, 14) * COATS.length)], st.phase * 1.6 + npc.id, st.walk);
      }
    }
    this.dogs.finish(dogs);
    let stalls = 0;
    for (const st of this.stallList) {
      this.base.compose(this.p.set(st.x, ground.y(st.x, st.z), st.z), this.q.setFromAxisAngle(Y, st.rot), this.s.set(1, 1, 1));
      this.put(this.stalls, stalls++, this.base, STALL_TINTS[st.tint % STALL_TINTS.length]);
    }
    this.stalls.count = stalls;
    this.stalls.instanceMatrix.needsUpdate = true;
    this.stalls.instanceColor!.needsUpdate = true;
    this.humans.finish(nearPeople);
    this.humansFar.finish(farPeople);
    this.drawn = people;
    // the people cars must stop for: anyone standing on the roadway now, and anyone lying on it
    fleet.setWalkers();
    for (const slot of this.slots) if (ground.onRoad(slot.x, slot.z)) fleet.addWalker(slot.x, slot.z);
    // a moving car that has run into someone knocks them down (the director turns that into a ragdoll)
    this.hits.length = 0;
    for (const slot of this.slots) {
      if (slot.crossing || !ground.onRoad(slot.x, slot.z)) continue;
      const car = fleet.hit(slot.x, slot.z);
      if (car) this.hits.push({ id: slot.npc.id, speed: car.speed, dx: car.dx, dz: car.dz });
    }
    // the fallen, tossed and flung: each bone is drawn where its physics body is
    let bodies = 0;
    let stumps = 0;
    if (ragdolls)
      for (const r of ragdolls.list) {
        if (bodies >= RAG_CAP) break;
        const skin = SKIN[r.look.skin % SKIN.length];
        const shirt = this.color(r.look.shirt);
        const pants = this.color(r.look.pants);
        // (a hurt person's bones that took hard knocks are stained with blood)
        const st = (c: THREE.Color, k: number): THREE.Color => (k > 0.02 ? this.stained.copy(c).lerp(BLOOD, Math.min(0.85, k)) : c);
        this.bone(this.rTorso, bodies, r.torso, -1.16, st(shirt, r.stain[0]));
        // (a limb that has been torn off is drawn where it flew to, below; here a stump is left)
        const limbs: [keyof typeof LIMB, THREE.InstancedMesh, { position: { x: number; y: number; z: number }; quaternion: { x: number; y: number; z: number; w: number } }, number, THREE.Color][] = [
          ['head', this.rHead, r.head, -1.655, st(skin, r.stain[1])],
          ['legL', this.rLegL, r.legL, 0.46, st(pants, r.stain[2])],
          ['legR', this.rLegR, r.legR, 0.46, st(pants, r.stain[3])],
          ['armL', this.rArmL, r.armL, 0.29, st(shirt, r.stain[4])],
          ['armR', this.rArmR, r.armR, 0.29, st(shirt, r.stain[5])],
        ];
        for (const [key, mesh, body, off, colour] of limbs) {
          if ((r.lost & LIMB[key]) === 0) this.bone(mesh, bodies, body, off, colour);
          else {
            this.put(mesh, bodies, ZERO, WHITE);
            stumps = this.stump(r.torso, JOINT[key], stumps, 1);
          }
        }
        bodies++;
        const p = r.torso.position;
        if (ground.onRoad(p.x, p.z)) fleet.addWalker(p.x, p.z);
      }
    // limbs torn off by a blast, lying or flying where they are, with the cut end showing
    if (ragdolls)
      for (const p of ragdolls.parts) {
        if (bodies >= RAG_CAP) break;
        const skin = SKIN[p.look.skin % SKIN.length];
        const tint = (c: THREE.Color): THREE.Color => (this.bloody && p.wound > 0.02 ? this.stained.copy(c).lerp(BLOOD, Math.min(0.7, p.wound * 0.5)) : c);
        for (const m of [this.rTorso, this.rHead, this.rLegL, this.rLegR, this.rArmL, this.rArmR]) this.put(m, bodies, ZERO, WHITE);
        const k = Math.max(0.01, p.fade);
        if (p.limb === 'head') this.bone(this.rHead, bodies, p.body, -1.655, tint(skin), k);
        else if (p.limb === 'legL') this.bone(this.rLegL, bodies, p.body, 0.46, tint(this.color(p.look.pants)), k);
        else if (p.limb === 'legR') this.bone(this.rLegR, bodies, p.body, 0.46, tint(this.color(p.look.pants)), k);
        else if (p.limb === 'armL') this.bone(this.rArmL, bodies, p.body, 0.29, tint(this.color(p.look.shirt)), k);
        else this.bone(this.rArmR, bodies, p.body, 0.29, tint(this.color(p.look.shirt)), k);
        stumps = this.stump(p.body, CUT_END[p.limb], stumps, k);
        bodies++;
      }
    this.stumps.count = stumps;
    this.stumps.instanceMatrix.needsUpdate = true;
    this.stumps.instanceColor!.needsUpdate = true;
    for (const m of [this.rTorso, this.rHead, this.rLegL, this.rLegR, this.rArmL, this.rArmR]) {
      m.count = bodies;
      m.instanceMatrix.needsUpdate = true;
      m.instanceColor!.needsUpdate = true;
    }
    if (this.frame % 240 === 0) for (const [id, a] of this.anim) if (this.frame - a.seen > 120) this.anim.delete(id);
    this.marker.count = marks;
    this.marker.instanceMatrix.needsUpdate = true;
    this.marker.instanceColor!.needsUpdate = true;
    this.drawnCars = cars;
  }

  /** Cars drawn last sync. */
  drawnCars = 0;

  /**
   * Parks a car that has come to the end of its trip where it stopped, at the kerb: on the road and clear of the cars already
   * parked, and (when it is a motorcycle, which is small enough to be squeezed in) clear of the people standing about. A spot a few
   * metres either way is tried; if there is none the vehicle stays exactly where it stopped, which is at the kerb. A motorcycle is
   * parked without its rider: they get off and walk to the door as a person.
   */
  private park(a: { key: number; x: number; z: number; heading: number }, look: VehicleLook, sim: NpcSim, ground: Ground): void {
    const parked = this.parked;
    if (!parked) return;
    const spec = VEHICLES[look.kind] ?? VEHICLES.sedan;
    const bike = look.kind === 'motorcycle';
    const steps = bike ? [0, -1.5, 1.5, -3, 3, -4.5, 4.5, -6, 6] : [0, -3.2, 3.2, -6.4, 6.4];
    let car: ReturnType<ParkedCars['add']> = null;
    for (const nudge of steps) {
      const x = a.x + Math.cos(a.heading) * nudge;
      const z = a.z + Math.sin(a.heading) * nudge;
      // on the road (not the pavement, not a crowd of people standing there)
      if (nudge !== 0 && !ground.onRoad(x, z)) continue;
      if (bike && this.slots.filter((s) => Math.hypot(s.x - x, s.z - z) < 2.5).length > 1) continue;
      car = parked.add({ owner: a.key, x, z, heading: a.heading, look });
      if (car) break;
    }
    // (nowhere free: it stands where it stopped)
    if (!car) car = parked.add({ owner: a.key, x: a.x, z: a.z, heading: a.heading, look }, true);
    if (car && bike) {
      const npc = sim.npc(a.key);
      const door = npc?.toDoor;
      if (npc && door) {
        const dist = Math.hypot(door.x - car.x, door.z - car.z);
        this.dismounts.push({ id: npc.id, x: car.x, z: car.z, tx: door.x, tz: door.z, age: 0, dur: Math.max(DISMOUNT_MIN, dist / WALK) });
      }
    }
    void spec;
  }

  /** The parked cars (set by the game): a citizen's car stops at the kerb and stays there until its owner drives off. */
  parked: ParkedCars | null = null;
  private readonly start = { x: 0, z: 0, heading: 0 };
  /** Where a car was when it set off on a detour. */
  private readonly last = { x: 0, z: 0, heading: 0 };

  /**
   * Where along a route a car stops to park: at its end, or up to four spaces short of it if the kerb there is taken by a parked
   * car (and never in a junction). Returns the distance along the route.
   */
  private parkingSpot(path: Path, spec: { len: number; width: number }): number {
    const parked = this.parked;
    if (!parked || path.len < 14) return path.len;
    const at = this.start;
    for (let k = 0; k < 5; k++) {
      const s = path.len - k * PARKING_SPACE;
      if (s < 10) break;
      if (path.gates?.some((g) => s > g.stop - 7 && s < g.clear + 4)) continue;
      // (where the middle of the car will stand: a little short of the stopping point, over at the kerb)
      pointAlong(path, s - 1.4 - (spec.len - 4.4) / 2, at);
      if (parked.free(at.x - Math.sin(at.heading) * KERB, at.z + Math.cos(at.heading) * KERB, at.heading, spec.len, spec.width)) return s;
    }
    return path.len;
  }

  /** How the car of a citizen (by the fleet's key, their id) looks, if they have been seen driving it. */
  carLook(key: number): VehicleLook | undefined {
    return this.looksOfCars.get(key);
  }

  /** The vehicle a citizen drives: by their class, the same every time. */
  private vehicleOf(npc: Npc): VehicleLook {
    let look = this.looksOfCars.get(npc.id);
    if (!look) this.looksOfCars.set(npc.id, (look = ownedVehicle(npc.id, npc.class)));
    return look;
  }

  /** People run into by a car this frame (for the simulation to knock down). */
  readonly hits: { id: number; speed: number; dx: number; dz: number }[] = [];

  /**
   * Advances a person's pose by `dt` seconds: their speed is measured from how far they moved, their stride follows it, they
   * ease between standing and walking, and they turn towards where they are going rather than snapping round.
   */
  private step(id: number, x: number, z: number, heading: number, moving: boolean, dt: number, cadence = 1, spot = false): void {
    let st = this.anim.get(id);
    if (!st) {
      st = { heading, phase: rnd(id, 1) * 6.28, walk: moving ? 1 : 0, idle: rnd(id, 2) * 100, v: moving ? 1.5 : 0, lx: x, lz: z, seen: this.frame };
      this.anim.set(id, st);
    }
    st.seen = this.frame;
    // someone put on a seat or at a stall is not walking: do not read their jump there as speed
    const moved = spot ? 0 : Math.hypot(x - st.lx, z - st.lz);
    st.lx = x;
    st.lz = z;
    const v = dt > 1e-4 ? Math.min(14, moved / dt) : 0;
    st.v += (v - st.v) * (1 - Math.exp(-dt * 8));
    const going = moving && st.v > 0.25;
    st.walk += ((going ? 1 : 0) - st.walk) * (1 - Math.exp(-dt * 6));
    st.idle += dt;
    // a full cycle (two steps) for every couple of metres
    st.phase += Math.PI * 2 * Math.min(3.4, st.v / 2.3) * dt * cadence;
    if (moved > 0.02 || moving || spot) st.heading += wrap(heading - st.heading) * (1 - Math.exp(-dt * (going ? 9 : 4)));
  }

  /** A person's height and width factors: adults vary a little, children are smaller by age. */
  private buildOf(id: number, age: number): { h: number; w: number } {
    const grown = age >= 18;
    const h = grown ? 0.94 + 0.12 * rnd(id, 3) : 0.56 + 0.43 * Math.pow(Math.max(0, age) / 18, 0.8);
    const w = (0.9 + 0.22 * rnd(id, 4)) * (grown ? 1 : 0.85 + 0.15 * (age / 18));
    return { h, w };
  }

  /** Who a person is, and so how they dress: their outfit with their trade's clothes and what they carry (rebuilt if their trade or age group changes). */
  private identityOf(npc: Npc, now: number): Identity {
    const o = npc.outfit;
    let who = this.identities.get(npc.id);
    // (the same day, trade and clothes as last time: the same person, and nothing is built to find that out)
    const day = Math.floor(now);
    if (who && who.day === day && who.labour === !!npc.labour && who.profession === npc.profession && who.shirt === o.shirt && who.pants === o.pants && who.hat === o.hat && who.skin === o.skin) return who;
    const persona = personaOf(npc, now);
    const sig = `${o.shirt}|${o.pants}|${o.hat}|${o.skin}|${persona.age}|${persona.duty}|${persona.habit}`;
    if (who && who.sig === sig) {
      Object.assign(who, { day, labour: !!npc.labour, profession: npc.profession, shirt: o.shirt, pants: o.pants, hat: o.hat, skin: o.skin });
      return who;
    }
    const id = npc.id;
    const skinIdx = o.skin % SKIN.length;
    const dark = skinIdx >= 3;
    // darker hair goes with darker skin; fair hair is for fair skin only
    const hairIdx = dark ? Math.floor(rnd(id, 5) * 4) : Math.floor(rnd(id, 5) * HAIR.length);
    const style = rnd(id, 6);
    const base: HumanLook = {
      shirt: this.color(o.shirt),
      pants: this.color(o.pants),
      skin: SKIN[skinIdx],
      hair: HAIR[hairIdx],
      hat: o.hat ? this.color(o.hat) : null,
      hairStyle: style < 0.06 ? 0 : style < 0.42 ? 1 : style < 0.68 ? 2 : style < 0.86 ? 3 : dark ? 4 : 1,
      longSleeves: rnd(id, 7) < 0.5,
      skirt: rnd(id, 8) < 0.13 && rnd(id, 9) < 0.9,
      acc: ACCESSORY.none,
      accColor: null,
      hatKind: 0,
      stoop: false,
    };
    if (base.hairStyle >= HAIR_STYLES) base.hairStyle = 1;
    const dress = dressFor(npc, persona);
    const look = dressed(base, dress);
    if (dress.grey) look.hair = HAIR[8];
    // (a uniform or a suit is not worn with a skirt)
    if (dress.acc !== ACCESSORY.none && dress.acc !== ACCESSORY.backpack && dress.acc !== ACCESSORY.cane) look.skirt = false;
    const bagged: HumanLook = { ...look, acc: ACCESSORY.bags, accColor: BAG_COLORS[Math.floor(rnd(id, 15) * BAG_COLORS.length)] };
    who = { day, labour: !!npc.labour, profession: npc.profession, shirt: o.shirt, pants: o.pants, hat: o.hat, skin: o.skin, sig, persona, dress, look, bagged };
    this.identities.set(id, who);
    return who;
  }

  /** The pose a person takes now: sitting, running, talking, on the phone, taking photographs, or none. */
  private poseOf(slot: Slot, who: Identity, st: Anim, seconds: number): number {
    const npc = slot.npc;
    if (npc.controlled) {
      const stance = this.stance?.get(npc.id); // (ducking, staggering or crawling after a blast)
      return stance ? POSE[stance] : npc.labour ? POSE.carry : POSE.none; // (a clearance worker carries and hauls)
    }
    if (slot.seated) return POSE.sit;
    if (npc.jog && st.walk > 0.4) return POSE.run;
    const still = st.walk < 0.3;
    const id = npc.id;
    if (who.persona.habit === 'tourist' && still) return now_and_then(id, seconds, 100, 0.6) ? POSE.photo : POSE.none;
    if (slot.vendor) return now_and_then(id, seconds, 105, 0.35) ? POSE.talk : POSE.none;
    if (still) {
      if (slot.chat) return POSE.talk;
      if (now_and_then(id, seconds, 110, who.persona.age === 'teen' ? 0.5 : 0.28)) return unit(id, 111) < 0.45 ? POSE.phone : POSE.text;
      return POSE.none;
    }
    // walking with the eyes on a phone
    if (st.walk > 0.5 && who.persona.age !== 'child' && who.persona.duty === null && now_and_then(id, seconds, 120, who.persona.age === 'teen' ? 0.32 : 0.13)) return POSE.text;
    return POSE.none;
  }

  /** The place a street vendor works from during the day: a stall on the pavement beside their workplace's door, and where they stand behind it. */
  private vendorSpot(npc: Npc, sim: NpcSim, hour: number): boolean {
    if (npc.phase !== 'inside' || npc.at !== npc.job || npc.activity !== 'work' || npc.controlled || hour < 9 || hour >= 18) return false;
    if (this.identityOf(npc, sim.time).persona.duty !== 'vendor') return false;
    const door = sim.doorOf(npc.job);
    if (!door) return false;
    const L = Math.hypot(door.x - door.cx, door.z - door.cz) || 1;
    const ux = (door.x - door.cx) / L; // from the road towards the building
    const uz = (door.z - door.cz) / L;
    const side = npc.id % 2 === 0 ? 1 : -1;
    const gap = 3.4 + 3 * ((npc.id >> 1) % 3);
    const sx = door.x - uz * side * gap;
    const sz = door.z + ux * side * gap;
    this.stallList.push({ x: sx, z: sz, rot: Math.atan2(uz, -ux), tint: npc.id });
    Object.assign(this.out, { x: sx + ux * 1.0, z: sz + uz * 1.0, heading: Math.atan2(-uz, -ux), moving: false, vehicle: false, path: null });
    return true;
  }

  /** The streets and what is on them for the people standing about: benches to sit on, bus stops to wait at. */
  setPlaces(benches: readonly Furniture[], stops: readonly Furniture[]): void {
    this.seating = new Seating(benches, stops);
  }

  /**
   * Puts the people who are standing about where people stand: some on a bench nearby, some waiting at a bus stop, and those close
   * together turned to each other, talking.
   */
  private arrange(now: number): void {
    this.seating.keepOnly(this.standing);
    const talkers: Slot[] = [];
    for (const slot of this.slots) {
      const npc = slot.npc;
      if (slot.vendor || npc.controlled || npc.phase !== 'outside' || slot.moving) continue;
      const id = npc.id;
      const spot = unit(id, 51) < 0.5 ? this.seating.take(id, slot.x, slot.z, 'bench', 28) : unit(id, 52) < 0.4 ? this.seating.take(id, slot.x, slot.z, 'stop', 24) : null;
      if (spot) {
        slot.x = spot.x;
        slot.z = spot.z;
        slot.heading = spot.heading;
        slot.fixed = true;
        slot.spot = true;
        slot.seated = spot.kind === 'bench';
        continue;
      }
      talkers.push(slot);
    }
    // two or more people standing within a couple of metres of each other are talking: each faces the nearest
    for (const a of talkers) {
      let near: Slot | null = null;
      let nearD = 2.6 * 2.6;
      for (const b of talkers) {
        if (a === b) continue;
        const d = (a.x - b.x) ** 2 + (a.z - b.z) ** 2;
        if (d < nearD) {
          nearD = d;
          near = b;
        }
      }
      if (near) {
        a.chat = true;
        a.heading = Math.atan2(near.z - a.z, near.x - a.x);
      }
    }
    void now;
  }

  /** Draws one of the body parts at the pose of a physics body (the part's geometry is modelled from the feet, so it is shifted to the body's centre). */
  private bone(mesh: THREE.InstancedMesh, i: number, body: { position: { x: number; y: number; z: number }; quaternion: { x: number; y: number; z: number; w: number } }, offY: number, c: THREE.Color, scale = 1): void {
    this.part.compose(this.p.set(body.position.x, body.position.y, body.position.z), this.q.set(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w), scale === 1 ? this.one : this.fade.setScalar(scale));
    this.local.makeTranslation(0, offY, 0);
    this.part.multiply(this.local);
    this.put(mesh, i, this.part, c);
  }

  /** Puts the red (or bare) cut end of a limb at `local` on a body: a blob where it was torn away. Returns the next free slot. */
  private stump(body: { position: { x: number; y: number; z: number }; quaternion: { x: number; y: number; z: number; w: number } }, local: [number, number, number], at: number, scale: number): number {
    if (at >= STUMP_CAP) return at;
    this.q.set(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w);
    this.p.set(local[0], local[1], local[2]).applyQuaternion(this.q).add(this.pt.set(body.position.x, body.position.y, body.position.z));
    this.part.compose(this.p, this.q, this.fade.setScalar(scale));
    this.put(this.stumps, at, this.part, this.bloody ? CUT : FLESH);
    return at + 1;
  }

  private put(mesh: THREE.InstancedMesh, i: number, m: THREE.Matrix4, c: THREE.Color): void {
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, c);
  }

  dispose(): void {
    this.humans.dispose();
    this.humansFar.dispose();
    this.dogs.dispose();
    for (const m of [this.rTorso, this.rHead, this.rLegL, this.rLegR, this.rArmL, this.rArmR, this.stumps, this.marker, this.stalls]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
      m.dispose();
    }
  }
}
