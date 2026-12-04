import type { Vec3 } from './blast';

/**
 * How one person reacts to a blast that reaches them. Nobody reacts the same way twice: the push, its angle, the spin and how the
 * limbs flail are all drawn at random, but they depend on how far the person is from the blast (the nearer, the harder and higher
 * they fly; the far ones only stumble, duck, crawl or run) and how heavy they are (a child is thrown farther than a big man).
 */
/** The limbs a blast can tear off a body (a bit set). */
export const LIMB = { head: 1, legL: 2, legR: 4, armL: 8, armR: 16 } as const;
export type LimbKey = keyof typeof LIMB;
const LIMB_KEYS = Object.keys(LIMB) as LimbKey[];

/**
 * Which limbs a blast tears off someone it kills. Only the very close are torn: nothing beyond 30% of the blast's reach, and
 * within it the chance and the number of limbs (up to four) grow toward the middle, where a direct hit nearly always takes some. Which
 * ones is drawn at random every time (the head a little less often than the arms and legs).
 */
export function severed(f: number, power: number, rnd: () => number): number {
  const close = 1 - f / 0.3;
  if (close <= 0) return 0;
  if (rnd() > Math.pow(close, 0.8) * Math.min(1, 0.4 + power)) return 0;
  const count = Math.min(4, 1 + Math.floor(rnd() * (1 + 3 * close)));
  const pool = LIMB_KEYS.map((k) => ({ k, w: k === 'head' ? 0.7 : 1 }));
  let mask = 0;
  for (let i = 0; i < count && pool.length; i++) {
    let r = rnd() * pool.reduce((t, p) => t + p.w, 0);
    let at = 0;
    for (; at < pool.length - 1; at++) {
      r -= pool[at].w;
      if (r <= 0) break;
    }
    mask |= LIMB[pool[at].k];
    pool.splice(at, 1);
  }
  return mask;
}

export type ReactionKind = 'launch' | 'fall' | 'stagger' | 'cover' | 'crawl' | 'panic' | 'none';

export interface Reaction {
  kind: ReactionKind;
  /** Launch velocity (m/s), spin (rad/s) and how violently the limbs flail (0..1) for the ones who are sent to the ground. */
  push: Vec3;
  spin: Vec3;
  flail: number;
  /** The blast alone kills them. */
  lethal: boolean;
  /** How badly they are hurt, 0..1 (how much they bleed). */
  hurt: number;
  /** The limbs torn off (see `LIMB`): only for those the blast kills, and only the very close. */
  sever: number;
  /** How long (s) the stagger, crouch, crawl or panic lasts. */
  seconds: number;
}

/** Mass of a person (kg) from their age in years and a number that is theirs for life. */
export function massOf(age: number, unit: number): number {
  if (age < 6) return 15 + 5 * unit;
  if (age < 13) return 25 + 15 * unit;
  if (age < 18) return 45 + 25 * unit;
  return 55 + 45 * unit;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * `f` is the distance from the blast over its reach (0 at the middle, 1 at the edge), `power` how hard it hits there (1 is a rocket),
 * (`dx`, `dz`) points from the blast to the person, `mass` is the person's in kg, and `rnd` gives numbers in [0, 1).
 */
export function reactionTo(f: number, power: number, dx: number, dz: number, mass: number, rnd: () => number): Reaction {
  const calm: Reaction = { kind: 'none', push: { x: 0, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 0 }, flail: 0, lethal: false, hurt: 0, sever: 0, seconds: 0 };
  if (f >= 1) return calm;
  const energy = power * Math.pow(1 - f, 1.5);
  const light = clamp(Math.pow(75 / mass, 0.7), 0.55, 1.7);
  const speed = energy * 21 * light * (0.65 + 0.7 * rnd());
  const away = Math.atan2(dz, dx) + (rnd() - 0.5) * (0.95 + 1.1 * Math.max(0, 1 - speed / 8));
  if (speed >= 2) {
    const up = 1.8 + speed * (0.22 + 0.4 * rnd());
    const tumble = (a: number) => (rnd() - 0.5) * a;
    const push = { x: Math.cos(away) * speed, y: up, z: Math.sin(away) * speed };
    // end over end about the axis across the way they are flying, with some twist and roll on top
    const across = { x: -Math.sin(away), z: Math.cos(away) };
    const rate = (0.4 + 0.6 * rnd()) * speed * 0.9 * (rnd() < 0.5 ? 1 : -1);
    const spin = { x: across.x * rate + tumble(speed * 0.6), y: tumble(speed * 0.9), z: across.z * rate + tumble(speed * 0.6) };
    const lethal = speed >= 15.5 || f < 0.1;
    const flail = clamp(0.3 + 0.5 * rnd() + 0.2 * Math.min(1, speed / 15), 0, 1);
    return { kind: speed >= 5 ? 'launch' : 'fall', push, spin, flail, lethal, hurt: clamp(speed / 14, 0.15, 1), sever: lethal ? severed(f, power, rnd) : 0, seconds: 0 };
  }
  // too far to be thrown: they stumble, duck with their arms over their head, crawl away, or run
  const r = rnd();
  const kid = mass < 45;
  const kind: ReactionKind = r < (kid ? 0.55 : 0.3) ? 'panic' : r < 0.55 ? 'cover' : r < 0.82 ? 'stagger' : 'crawl';
  return { ...calm, kind, seconds: kind === 'panic' ? 9 + 8 * rnd() : kind === 'cover' ? 2.5 + 3 * rnd() : kind === 'stagger' ? 3 + 3 * rnd() : 4 + 4 * rnd(), hurt: kind === 'crawl' ? 0.3 + 0.3 * rnd() : 0 };
}
