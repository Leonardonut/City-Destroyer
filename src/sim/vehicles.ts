import type { NpcClass } from '../themes/schema';

export type VehicleKind = 'sedan' | 'hatchback' | 'suv' | 'pickup' | 'sports' | 'van' | 'taxi' | 'bus' | 'truck' | 'motorcycle' | 'police' | 'firetruck';

/** The size, speed and handling of a kind of vehicle. Lengths in metres, speeds in m/s, accelerations in m/s^2. */
export interface VehicleSpec {
  kind: VehicleKind;
  len: number;
  width: number;
  /** Cruising speed as a share of the traffic's pace (a bus is slower, a sports car quicker). */
  pace: number;
  accel: number;
  /** Comfortable braking, and the hardest it can brake. */
  comfort: number;
  brake: number;
  /** Seconds of following distance, and the bumper gap a queue settles at (m): bigger vehicles keep more room. */
  headway: number;
  gap: number;
  /** How fast it swings round (rad/s), and the share of a corner's speed it takes (long vehicles take corners slower). */
  turn: number;
  corner: number;
  /** A fixed body colour (taxis are yellow, buses green...), or null: it is painted from the usual car colours. */
  paint: number | null;
}

const spec = (kind: VehicleKind, len: number, width: number, pace: number, accel: number, comfort: number, brake: number, headway: number, gap: number, turn: number, corner: number, paint: number | null = null): VehicleSpec => ({
  kind, len, width, pace, accel, comfort, brake, headway, gap, turn, corner, paint,
});

export const VEHICLES: Record<VehicleKind, VehicleSpec> = {
  sedan: spec('sedan', 4.4, 1.85, 1.0, 2.8, 3.4, 7.5, 1.15, 2.0, 2.6, 1.0),
  hatchback: spec('hatchback', 3.8, 1.75, 0.97, 2.9, 3.4, 7.5, 1.1, 1.8, 2.9, 1.05),
  suv: spec('suv', 4.8, 1.95, 1.0, 2.7, 3.2, 7.0, 1.25, 2.2, 2.4, 0.95),
  pickup: spec('pickup', 5.3, 2.0, 0.98, 2.5, 3.1, 6.8, 1.3, 2.3, 2.2, 0.92),
  sports: spec('sports', 4.3, 1.9, 1.18, 4.2, 4.0, 9.0, 1.0, 1.8, 3.2, 1.2),
  van: spec('van', 5.4, 2.0, 0.92, 2.3, 2.9, 6.5, 1.4, 2.5, 2.1, 0.88),
  taxi: spec('taxi', 4.4, 1.85, 1.05, 2.9, 3.4, 7.5, 1.1, 2.0, 2.7, 1.0, 0xe8b923),
  bus: spec('bus', 11.5, 2.55, 0.8, 1.6, 2.2, 5.0, 1.8, 3.5, 1.4, 0.7, 0x2f7d55),
  truck: spec('truck', 7.5, 2.4, 0.85, 1.9, 2.6, 5.5, 1.7, 3.0, 1.6, 0.75),
  motorcycle: spec('motorcycle', 2.2, 0.8, 1.1, 4.5, 4.2, 8.0, 0.9, 1.2, 4.0, 1.25),
  police: spec('police', 4.7, 1.9, 1.1, 3.5, 3.8, 8.5, 1.0, 2.0, 2.8, 1.05, 0xf2f4f7),
  firetruck: spec('firetruck', 9.5, 2.5, 1.0, 2.2, 2.8, 6.0, 1.5, 3.0, 1.7, 0.8, 0xffffff),
};

/** Vehicle kinds in the order the renderer keeps meshes for them. */
export const VEHICLE_KINDS = Object.keys(VEHICLES) as VehicleKind[];

/** The colours cars really come in, with how common each is (white, black, grey and silver are about two cars in three). */
export const CAR_COLORS: readonly { color: number; weight: number }[] = [
  { color: 0xf1f1ee, weight: 24 }, // white
  { color: 0x1c1c1f, weight: 19 }, // black
  { color: 0xb8bbc0, weight: 15 }, // silver
  { color: 0x6d7176, weight: 14 }, // grey
  { color: 0x2f56a0, weight: 9 }, // blue
  { color: 0xb02a2a, weight: 8 }, // red
  { color: 0x2f6b43, weight: 2.5 }, // green
  { color: 0x6b4a2f, weight: 2 }, // brown
  { color: 0xcdbd9b, weight: 2 }, // beige
  { color: 0xe3c21f, weight: 1.5 }, // yellow
  { color: 0xd9722a, weight: 1.5 }, // orange
  { color: 0x6a3f8f, weight: 1.5 }, // purple
];
const COLOR_TOTAL = CAR_COLORS.reduce((t, c) => t + c.weight, 0);

/** Delivery vans and lorries are mostly white or a company colour. */
const WORK_COLORS: readonly { color: number; weight: number }[] = [
  { color: 0xf1f1ee, weight: 60 },
  { color: 0xb8bbc0, weight: 10 },
  { color: 0x2f56a0, weight: 10 },
  { color: 0xb02a2a, weight: 8 },
  { color: 0x2f6b43, weight: 6 },
  { color: 0xe3c21f, weight: 6 },
];
const WORK_TOTAL = WORK_COLORS.reduce((t, c) => t + c.weight, 0);

/** A repeatable number in [0, 1) from a key and a salt (so a car keeps its type and colour). */
const unit = (key: number, salt: number): number => {
  const x = Math.sin(key * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
};

const pick = <T extends { weight: number }>(list: readonly T[], total: number, u: number): T => {
  let r = u * total;
  for (const item of list) {
    r -= item.weight;
    if (r <= 0) return item;
  }
  return list[list.length - 1];
};

/** What kinds of private vehicle each class of citizen drives, and how often. */
const OWNED: Record<NpcClass, readonly { kind: VehicleKind; weight: number }[]> = {
  rich: [
    { kind: 'sports', weight: 18 }, { kind: 'suv', weight: 30 }, { kind: 'sedan', weight: 35 }, { kind: 'pickup', weight: 5 },
    { kind: 'hatchback', weight: 5 }, { kind: 'van', weight: 2 }, { kind: 'motorcycle', weight: 5 },
  ],
  middle: [
    { kind: 'sedan', weight: 34 }, { kind: 'hatchback', weight: 20 }, { kind: 'suv', weight: 20 }, { kind: 'pickup', weight: 10 },
    { kind: 'van', weight: 6 }, { kind: 'sports', weight: 3 }, { kind: 'motorcycle', weight: 7 },
  ],
  poor: [
    { kind: 'hatchback', weight: 32 }, { kind: 'sedan', weight: 30 }, { kind: 'pickup', weight: 14 }, { kind: 'van', weight: 10 },
    { kind: 'suv', weight: 6 }, { kind: 'motorcycle', weight: 8 },
  ],
};

/** What a through-traffic vehicle is: the roles (taxi, bus, delivery truck, police) next to ordinary traffic. */
const TRAFFIC: readonly { kind: VehicleKind; weight: number }[] = [
  { kind: 'sedan', weight: 24 }, { kind: 'hatchback', weight: 12 }, { kind: 'suv', weight: 12 }, { kind: 'pickup', weight: 6 },
  { kind: 'sports', weight: 3 }, { kind: 'van', weight: 4 }, { kind: 'motorcycle', weight: 5 },
  { kind: 'taxi', weight: 13 }, { kind: 'bus', weight: 7 }, { kind: 'truck', weight: 9 }, { kind: 'police', weight: 5 },
];

const choose = <T extends { kind: VehicleKind; weight: number }>(list: readonly T[], u: number): VehicleKind => {
  const total = list.reduce((t, i) => t + i.weight, 0);
  return pick(list, total, u).kind;
};

/** A vehicle as it is drawn: its kind, and the body colour (0xRRGGBB). */
export interface VehicleLook {
  kind: VehicleKind;
  color: number;
}

const paint = (kind: VehicleKind, key: number): number => {
  const fixed = VEHICLES[kind].paint;
  if (fixed !== null) return fixed;
  const list = kind === 'van' || kind === 'truck' ? WORK_COLORS : CAR_COLORS;
  return pick(list, list === WORK_COLORS ? WORK_TOTAL : COLOR_TOTAL, unit(key, 3)).color;
};

/** The vehicle a citizen owns: by their class, and the same every time for the same person. */
export function ownedVehicle(id: number, cls: NpcClass): VehicleLook {
  const kind = choose(OWNED[cls], unit(id, 1));
  return { kind, color: paint(kind, id) };
}

/** What stands parked at the kerb: private vehicles of every kind (a few taxis and delivery vans), in the usual colours. */
const PARKED: readonly { kind: VehicleKind; weight: number }[] = [
  { kind: 'sedan', weight: 30 }, { kind: 'hatchback', weight: 18 }, { kind: 'suv', weight: 18 }, { kind: 'pickup', weight: 9 },
  { kind: 'sports', weight: 4 }, { kind: 'van', weight: 7 }, { kind: 'motorcycle', weight: 8 }, { kind: 'taxi', weight: 2 }, { kind: 'truck', weight: 2 },
];

/** The vehicle standing at a parking place (the same every time for the same `key`). */
export function parkedVehicle(key: number): VehicleLook {
  const kind = choose(PARKED, unit(key, 7));
  return { kind, color: paint(kind, key) };
}

/** A through-traffic vehicle (the keys are stable per route and slot). `roles` lists the kinds the route can host (a bus needs stops). */
export function trafficVehicle(key: number, allow: (kind: VehicleKind) => boolean = () => true): VehicleLook {
  const list = TRAFFIC.filter((t) => allow(t.kind));
  const kind = choose(list.length ? list : TRAFFIC, unit(key, 5));
  return { kind, color: paint(kind, key) };
}

/** The vehicle a spec describes for a key that has no say in it (fire trucks). */
export const fixedVehicle = (kind: VehicleKind): VehicleLook => ({ kind, color: VEHICLES[kind].paint ?? 0xffffff });
