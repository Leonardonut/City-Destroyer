import { ageOf, type Npc } from './npc';

/** The stage of life a citizen is at. */
export type AgeGroup = 'child' | 'teen' | 'adult' | 'elder';
/** What their work puts them in (office suits, hard hats and vests, a uniform, a stall on the street). */
export type Duty = 'office' | 'construction' | 'police' | 'firefighter' | 'vendor' | null;
/** A way of spending free time that some people have: running, sightseeing, walking a dog. */
export type Habit = 'jogger' | 'tourist' | 'dogwalker' | null;

export interface Persona {
  age: AgeGroup;
  duty: Duty;
  habit: Habit;
}

const DUTY: Record<string, Duty> = {
  // offices, banks and courts: suits
  'Office worker': 'office', Executive: 'office', 'Bank teller': 'office', Clerk: 'office', Judge: 'office', 'Court clerk': 'office', Professor: 'office',
  // the trades: hard hats and high-visibility vests
  Laborer: 'construction', 'Factory worker': 'construction', Technician: 'construction', 'Warehouse hand': 'construction',
  // services in uniform
  'Police officer': 'police', 'Night patrol officer': 'police',
  Firefighter: 'firefighter', 'Night firefighter': 'firefighter',
  // people who sell from a stall in the street
  'Street vendor': 'vendor',
};

/** A repeatable number in [0, 1) from an id and a salt. */
export const unit = (id: number, salt: number): number => {
  const x = Math.sin(id * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
};

export const ageGroupOf = (age: number): AgeGroup => (age < 13 ? 'child' : age < 18 ? 'teen' : age >= 65 ? 'elder' : 'adult');

/** The habit a person has (from their id and age: the same for life). */
export function habitOf(id: number, age: number): Habit {
  if (age >= 16 && age < 55 && unit(id, 21) < 0.07) return 'jogger';
  if (age >= 16 && unit(id, 22) < 0.045) return 'tourist';
  if (age >= 20 && age < 78 && unit(id, 23) < 0.06) return 'dogwalker';
  return null;
}

/** Who a citizen is, for how they dress, how they move and what they do with their time. */
export function personaOf(n: Npc, now: number): Persona {
  const age = ageOf(n, now);
  return { age: ageGroupOf(age), duty: n.labour ? 'construction' : DUTY[n.profession] ?? null, habit: habitOf(n.id, age) };
}

/** How fast a citizen walks, relative to a walker of their own pace: the old are slower, children and teens quicker, and so on. */
export function paceFactor(p: Persona, leisure: boolean, carrying: boolean): number {
  let k = p.age === 'elder' ? 0.72 : p.age === 'child' ? 1.12 : p.age === 'teen' ? 1.05 : 1;
  if (leisure) {
    if (p.habit === 'jogger') k *= 2.3;
    else if (p.habit === 'tourist') k *= 0.8;
    else if (p.habit === 'dogwalker') k *= 0.85;
  }
  return carrying ? k * 0.95 : k;
}
