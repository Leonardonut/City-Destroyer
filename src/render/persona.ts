import * as THREE from 'three';
import { unit, type Persona } from '../sim/personas';
import type { Npc } from '../sim/npc';
import { ACCESSORY, HAT_KIND, POSE, type HumanLook } from './human';

/** What a person carries and wears beyond their outfit, worked out once from who they are. */
export interface Dress {
  acc: number;
  accColor: THREE.Color | null;
  hatKind: number;
  /** A hat colour that replaces the outfit's (a hard hat is yellow whatever the factory worker's outfit says), or null. */
  hat: THREE.Color | null;
  stoop: boolean;
  /** A shirt colour that replaces the outfit's (a tourist's holiday shirt), or null. */
  shirt: THREE.Color | null;
  /** Grey hair. */
  grey: boolean;
}

const SUITS = ['#22252b', '#2b3340', '#3b3b40', '#33261f', '#1f2a36'].map((c) => new THREE.Color(c));
const VESTS = ['#ff7a00', '#ffb000', '#c8e600'].map((c) => new THREE.Color(c));
const HARD_HATS = ['#f2c230', '#ffffff', '#e8e8e8', '#ff8a1a'].map((c) => new THREE.Color(c));
const FIRE_COATS = ['#d9a520', '#c98a1a', '#b8860b'].map((c) => new THREE.Color(c));
const PACKS = ['#c0392b', '#2c6fb0', '#2e8b57', '#e39a1b', '#6a3fa0', '#2a2d33', '#d9468f'].map((c) => new THREE.Color(c));
const HOLIDAY = ['#ff8a3d', '#1fb5a8', '#ff5d8f', '#ffd23f', '#5aa9ff', '#9be15d'].map((c) => new THREE.Color(c));
const CANES = ['#5a3a24', '#2a2a2a', '#7a5a3a'].map((c) => new THREE.Color(c));
const APRONS = ['#f2f2ee', '#c8b79a', '#8fb0c8', '#d9c7a0'].map((c) => new THREE.Color(c));
const NAVY = new THREE.Color('#1a2a5a');

const pick = <T>(list: readonly T[], id: number, salt: number): T => list[Math.floor(unit(id, salt) * list.length) % list.length];

/** What a person wears and carries, from their trade, age and habits (the same for life). */
export function dressFor(npc: Npc, p: Persona): Dress {
  const id = npc.id;
  const d: Dress = { acc: ACCESSORY.none, accColor: null, hatKind: HAT_KIND.brimmed, hat: null, stoop: false, shirt: null, grey: false };
  if (p.duty === 'office') {
    d.accColor = pick(SUITS, id, 71);
    // (suits with a briefcase, suits, or shirtsleeves)
    const r = unit(id, 72);
    d.acc = r < 0.55 ? ACCESSORY.suitCase : r < 0.8 ? ACCESSORY.suit : ACCESSORY.none;
  } else if (p.duty === 'construction') {
    d.acc = ACCESSORY.vest;
    d.accColor = pick(VESTS, id, 73);
    d.hatKind = HAT_KIND.hard;
    d.hat = pick(HARD_HATS, id, 74);
  } else if (p.duty === 'police') {
    d.acc = ACCESSORY.policeGear;
    d.hatKind = HAT_KIND.cap;
    d.hat = NAVY;
  } else if (p.duty === 'firefighter') {
    d.acc = ACCESSORY.fireCoat;
    d.accColor = pick(FIRE_COATS, id, 75);
    d.hatKind = HAT_KIND.fire;
    d.hat = new THREE.Color(unit(id, 76) < 0.5 ? '#f2c230' : '#d33a2a');
  } else if (p.duty === 'vendor') {
    d.acc = ACCESSORY.apron;
    d.accColor = pick(APRONS, id, 77);
    if (unit(id, 78) < 0.5) {
      d.hatKind = HAT_KIND.cap;
      d.hat = pick(PACKS, id, 79);
    }
  } else if (p.age === 'teen' || p.age === 'child') {
    // school bags
    if (unit(id, 80) < (p.age === 'teen' ? 0.7 : 0.6)) {
      d.acc = ACCESSORY.backpack;
      d.accColor = pick(PACKS, id, 81);
    }
  } else if (p.age === 'elder') {
    if (unit(id, 82) < 0.55) {
      d.acc = ACCESSORY.cane;
      d.accColor = pick(CANES, id, 83);
    }
  } else if (p.habit === 'tourist') {
    d.acc = ACCESSORY.camera;
    d.shirt = pick(HOLIDAY, id, 84);
    d.hatKind = HAT_KIND.brimmed;
    d.hat = unit(id, 85) < 0.7 ? pick(HOLIDAY, id, 86) : null;
  } else if (unit(id, 87) < 0.1) {
    d.acc = ACCESSORY.backpack;
    d.accColor = pick(PACKS, id, 88);
  }
  if (p.age === 'elder') {
    d.stoop = unit(id, 89) < 0.75;
    d.grey = unit(id, 90) < 0.85;
  }
  return d;
}

/** Applies a persona's dress to the look built from the outfit. */
export function dressed(look: HumanLook, d: Dress): HumanLook {
  return {
    ...look,
    shirt: d.shirt ?? look.shirt,
    hat: d.hat ?? look.hat,
    hatKind: d.hatKind,
    acc: d.acc,
    accColor: d.accColor,
    stoop: d.stoop,
  };
}

/** The shopping bags a person carries home: only people whose hands are free carry them (not a suit with a briefcase, or a worker in a vest). */
export const carriesBags = (d: Dress): boolean => d.acc === ACCESSORY.none || d.acc === ACCESSORY.backpack || d.acc === ACCESSORY.cane;

/** True now and then, for about `share` of the time, for a person: a habit like looking at a phone comes and goes over a minute or so. */
export function now_and_then(id: number, seconds: number, salt: number, share: number): boolean {
  const period = 16 + 40 * unit(id, salt);
  return unit(id * 13 + Math.floor((seconds + 97 * unit(id, salt + 1)) / period), salt + 2) < share;
}

export { POSE };
