import { VEHICLES, type VehicleKind } from './vehicles';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * A blast that reaches things: a rocket going off, a vehicle exploding, a meteor. `radius` is how far it reaches (metres), `power`
 * how hard it hits at its middle (1 is a rocket). Vehicles and people near it are shoved, thrown or hurt according to how far they are
 * and how heavy (see `vehicleHit` and `reactionTo`).
 */
export interface Blast {
  id: number;
  x: number;
  y: number;
  z: number;
  radius: number;
  power: number;
  kind: 'rocket' | 'vehicle' | 'meteor';
}

/** How heavy each kind of vehicle is (kg): a motorcycle is thrown like a toy, a bus or a fire engine barely moves. */
export const MASS: Record<VehicleKind, number> = {
  motorcycle: 220, hatchback: 1100, sports: 1300, sedan: 1400, taxi: 1500, police: 1900, suv: 2000, pickup: 2200, van: 2500, truck: 7500, bus: 12000, firetruck: 14000,
};

/** How far a rocket of this size (the radius of the hole it makes, metres) reaches with its blast wave. */
export const rocketReach = (radius: number): number => 7 + 2.2 * radius;

/** The parts a hit can take off a vehicle (a bit set). */
export const PART = { doorL: 1, doorR: 2, bumperF: 4, bumperR: 8, hood: 16, glass: 32 } as const;
const PARTS = [PART.doorL, PART.doorR, PART.bumperF, PART.bumperR, PART.hood, PART.glass];

export interface VehicleHit {
  /** Nothing much, shoved and dented where it stands, or lifted off the road and thrown (a wreck from then on). */
  kind: 'none' | 'shove' | 'thrown';
  /** How far it is pushed along the ground (a shove), or its launch velocity (m/s) and spin (rad/s) when thrown. */
  v: Vec3;
  spin: Vec3;
  /** Damage this adds, 0..1 (a vehicle thrown is a wreck whatever this says), and the parts torn off. */
  damage: number;
  parts: number;
  /** Seconds it burns afterwards (0 = it does not catch fire), and the seconds before it blows up (0 = it does not). */
  burn: number;
  fuse: number;
  /** Near enough to the middle of the blast to be flipped and spun whatever it weighs. */
  direct: boolean;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * What a blast does to a vehicle of `kind` whose middle is `dx`, `dz` (metres, from the blast) and `dy` above it. The push falls with
 * distance and is shared out by weight: the lighter, the harder it is thrown (a motorcycle flies, a car is lifted, a bus or a fire engine
 * is only dented and scorched unless the blast is right on it, when it is thrown whatever it weighs). `rnd` gives numbers in [0, 1).
 */
export function vehicleHit(kind: VehicleKind, dx: number, dz: number, dy: number, blast: Pick<Blast, 'radius' | 'power'>, rnd: () => number): VehicleHit {
  const none: VehicleHit = { kind: 'none', v: { x: 0, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 0 }, damage: 0, parts: 0, burn: 0, fuse: 0, direct: false };
  // (true distance in three dimensions: a rocket high up a wall is as far from the street below as the height says)
  const dist = Math.hypot(dx, dz, dy);
  const f = dist / blast.radius;
  if (f >= 1) return none;
  const mass = MASS[kind] ?? MASS.sedan;
  // the push at this distance on a 1.4 tonne car, then shared out by weight
  const near = Math.pow(1 - f, 1.6);
  const light = clamp(Math.pow(1400 / mass, 0.75), 0.1, 3.2);
  const direct = dist < 2.2 + 0.11 * blast.radius;
  const load = Math.max(42 * blast.power * near * light, direct ? 11 + 4 * blast.power : 0) * (0.85 + 0.3 * rnd());
  const ux = dx / (Math.hypot(dx, dz) || 1);
  const uz = dz / (Math.hypot(dx, dz) || 1);
  const scorch = 0.12 * blast.power * (1 - f);
  if (load < 1.2) return { ...none, damage: f < 0.65 ? scorch : 0 };
  // torn-off parts: more of them the harder the hit
  let parts = 0;
  const lose = Math.min(PARTS.length, Math.floor(load / 4.5 + rnd() * 1.4));
  const pool = [...PARTS];
  for (let i = 0; i < lose && pool.length; i++) parts |= pool.splice(Math.floor(rnd() * pool.length), 1)[0];
  if (load < 6) {
    // shoved, dented, scorched; the heavy ones stand their ground
    const shove = Math.min(2.6, load * 0.45);
    const damage = clamp(0.12 + 0.07 * load, 0, 0.8);
    const burn = damage > 0.45 && rnd() < 0.15 ? 20 + 20 * rnd() : 0;
    return { kind: 'shove', v: { x: ux * shove, y: 0, z: uz * shove }, spin: { x: 0, y: 0, z: 0 }, damage, parts: damage > 0.3 ? parts : 0, burn, fuse: burn > 0 ? 6 + 6 * rnd() : 0, direct };
  }
  // thrown: the harder, the farther and the higher, with a tumble that flips it over
  const speed = load * (0.8 + 0.3 * rnd());
  const side = (rnd() - 0.5) * 2;
  const tumble = (a: number) => (rnd() - 0.5) * a * (1 + (direct ? 1.2 : 0.4));
  const hot = rnd() < clamp(0.3 + 0.5 * (1 - f) * blast.power, 0, 0.9);
  return {
    kind: 'thrown',
    v: { x: ux * speed + side * 2, y: 3 + load * 0.3 * (0.7 + 0.6 * rnd()), z: uz * speed - side * 2 * 0 + (rnd() - 0.5) * 3 },
    spin: { x: tumble(0.55 * load), y: tumble(0.4 * load), z: tumble(0.6 * load) },
    damage: 1,
    parts: parts | (load > 10 ? PARTS[Math.floor(rnd() * 4)] : 0),
    burn: hot ? 40 + 30 * rnd() : 0,
    fuse: hot && rnd() < 0.75 ? 3 + 6 * rnd() : 0,
    direct,
  };
}

/** The kinds of vehicle there are, heaviest first (for tests). */
export const BY_WEIGHT = (Object.keys(MASS) as VehicleKind[]).filter((k) => VEHICLES[k]).sort((a, b) => MASS[b] - MASS[a]);
