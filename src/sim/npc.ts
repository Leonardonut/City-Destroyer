import type { NpcClass } from '../themes/schema';
import type { Door, Path } from './routing';

export type Activity = 'sleep' | 'work' | 'school' | 'treatment' | 'eat' | 'shop' | 'socialize' | 'idle' | 'goto' | 'riot' | 'party' | 'cleanup';

/** What a god-order asks a citizen to do (see NpcSim.order*). */
export type OrderKind = 'goto' | 'riot' | 'party' | 'cleanup';
export interface Order {
  kind: OrderKind;
  /** Where (world units). `building` >= 0 means inside that building. */
  x: number;
  z: number;
  building: number;
  /** Game day the order expires. */
  until: number;
}
/** inside: within a building (hidden). travel: walking a route. outside: standing at a social spot. */
export type Phase = 'inside' | 'travel' | 'outside';

/** Every need is a satisfaction level: 1 = fully met, 0 = desperate. */
export interface Needs {
  hunger: number;
  sleep: number;
  social: number;
  safety: number;
  money: number;
}

export interface Traits {
  sociability: number;
  diligence: number;
  thrift: number;
  courage: number;
}

export interface MemoryEntry {
  /** Game day the thing happened. */
  t: number;
  text: string;
}

/** An arrangement to meet a friend at a place: both attend, then it lapses. */
export interface Plan {
  building: number;
  /** Game day the arrangement lapses. */
  until: number;
  /** The friend. */
  with: number;
}

export interface Npc {
  id: number;
  name: string;
  surname: string;
  /** Game day of birth (negative for people already alive at the start); age = (now - born) / 365. */
  born: number;
  profession: string;
  class: NpcClass;
  /** Building ids; -1 = homeless / unemployed. */
  home: number;
  job: number;
  /** School building for children aged 5-17 (-1 = none). */
  school: number;
  cash: number;
  /** 1 = healthy; below 0.8 = ill (stays home from work/school, seeks a hospital). */
  health: number;
  /** Owns a car and uses it for longer trips. */
  hasCar: boolean;
  /** The current trip is by vehicle. */
  drive: boolean;
  /** The current trip is a run (a jogger out for exercise), and whether they are carrying shopping home. */
  jog: boolean;
  bags: boolean;
  /** A child out with a parent: the parent's id (on the child), and the child's id (on the parent); -1 for none. */
  escort: number;
  escortee: number;
  /** A meeting arranged with a friend. */
  plan: Plan | null;
  /** Day index of the last lunch break taken at work. */
  lunchDay: number;
  /** A god's standing order; overrides the citizen's own decisions until it expires. */
  order: Order | null;
  /** Under direct player control (possession): the AI is suspended and x/z/heading come from the player. */
  controlled: boolean;
  heading: number;
  moving: boolean;
  /** Clearing wreckage with their hands (in the cleanup crews' charge: see CleanupCrews): drawn in a hard hat and vest, carrying. */
  labour?: boolean;
  traits: Traits;
  tags: string[];
  outfit: { shirt: string; pants: string; hat: string | null; skin: number };
  needs: Needs;
  family: number[];
  friends: number[];
  enemies: number[];
  /** The last few notable things that happened to them. */
  memory: MemoryEntry[];
  /** Longer life story, notable events only. */
  log: MemoryEntry[];

  activity: Activity;
  phase: Phase;
  /** Building the NPC is in (-1 when travelling or at a social spot) and the social-spot road node (-1 otherwise). */
  at: number;
  node: number;
  destKind: 'building' | 'plaza';
  dest: number;
  fromDoor: Door | null;
  toDoor: Door | null;
  /** Game days: when the current trip started/ends and when the current activity ends. */
  depart: number;
  arrive: number;
  until: number;
  path: Path | null;

  /** Last known position (world units). */
  x: number;
  z: number;
  /** Sideways offset from the middle of the sidewalk, so walkers spread across it. */
  lane: number;
  /** Where a citizen waiting on the street stands, if somebody has picked a spot for them (spread out from the others); else they wait at the door or the corner. */
  stand?: { x: number; z: number } | null;
  lastTick: number;
  homelessSince: number;
  alive: boolean;
}

/** A push given to a body: a velocity in metres per second. */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Someone has just been killed, or knocked down: the renderer shows it as a ragdoll, or (in the cartoon violence setting,
 * or if they were indoors or in a car) as a puff of smoke and stars. Queued on NpcSim.bodies.
 */
/** How hard a person was hit and how they were sent flying, beyond the shove itself (see `reactionTo`). */
export interface BodyExtra {
  /** Spin (rad/s about each world axis) and how violently the limbs flail (0..1). */
  spin?: Vec3;
  flail?: number;
  /** How badly they are hurt, 0..1: they bleed, and their clothes are stained. */
  wound?: number;
  /** Their weight (kg). */
  mass?: number;
  /** The limbs a blast tore off them (see `LIMB`). */
  sever?: number;
}

export interface BodyEvent extends BodyExtra {
  kind: 'dead' | 'knocked';
  id: number;
  name: string;
  x: number;
  z: number;
  heading: number;
  /** The shove that sent them flying. */
  push: Vec3;
  /** Not out in the open (in a building or a car): no body to show. */
  hidden: boolean;
  /** How far above the ground the body starts (someone on an upper floor of a building that comes down). */
  lift?: number;
  cause: string;
  look: { shirt: string; pants: string; hat: string | null; skin: number };
  /** Game time. */
  at: number;
}

/** A dead citizen who can be brought back. */
export interface Grave {
  npc: Npc;
  x: number;
  z: number;
  cause: string;
  at: number;
}

/** What a god asks for when making a citizen: anything left out is chosen at random. */
export interface SpawnSpec {
  name?: string;
  surname?: string;
  age?: number;
  profession?: string;
  traits?: Partial<Traits>;
  shirt?: string;
  pants?: string;
  hat?: string | null;
  skin?: number;
  hasCar?: boolean;
}

export const ageOf = (n: Npc, now: number): number => (now - n.born) / 365;
export const fullName = (n: Npc): string => `${n.name} ${n.surname}`;

/** Overall mood 0..1 from the needs (safety and money matter as much as comfort). */
export const moodOf = (n: Needs, health = 1): number =>
  (0.25 * n.hunger + 0.2 * n.sleep + 0.15 * n.social + 0.2 * n.safety + 0.2 * n.money) * (0.8 + 0.2 * health);

export function traitTags(t: Traits): string[] {
  const tags: string[] = [];
  if (t.sociability > 0.66) tags.push('Sociable');
  else if (t.sociability < 0.34) tags.push('Reserved');
  if (t.diligence > 0.66) tags.push('Diligent');
  else if (t.diligence < 0.34) tags.push('Lazy');
  if (t.thrift > 0.66) tags.push('Frugal');
  else if (t.thrift < 0.34) tags.push('Spendthrift');
  if (t.courage > 0.66) tags.push('Brave');
  else if (t.courage < 0.34) tags.push('Timid');
  return tags.slice(0, 3);
}
