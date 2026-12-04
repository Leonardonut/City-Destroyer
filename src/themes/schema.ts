import type { NameGen } from '../sim/names';

export interface TerrainConfig {
  /** Max height in world units. */
  elevation: number;
  /** Noise frequency per world unit. */
  frequency: number;
  octaves: number;
  /** Per-octave amplitude falloff: lower = smoother ground with less fine bumpiness (default 0.5). */
  gain: number;
  /** Water surface as a fraction of `elevation`. */
  seaLevel: number;
  /** 0 = continent-filling noise, 1 = strong island falloff. */
  islandFalloff: number;
  /** 0..1 chance scale for tree cover. */
  forestDensity: number;
  palette: { deepWater: string; water: string; sand: string; grass: string; rock: string; snow: string; pavement: string };
  treeColor: string;
  trunkColor: string;
}

export interface Mood {
  skyColor: string;
  fogColor: string;
  fogDensity: number;
  sunColor: string;
  sunIntensity: number;
  ambientIntensity: number;
}

export const DISTRICT_TYPES = ['civic', 'commercial', 'residential', 'rich', 'industrial', 'slums'] as const;
export type DistrictType = (typeof DISTRICT_TYPES)[number];

export interface RoadsConfig {
  /** grid: rotated lattice with avenues. organic: agent growth on a flow field. */
  style: 'grid' | 'organic';
  /** Radius of the initial city around its founding site, in world units. */
  radius: number;
  /** grid: block spacing. organic: segment length. */
  spacing: number;
  /** grid only: every Nth line is a wide avenue. */
  mainEvery: number;
  /** organic only: chance each new node spawns a side street. */
  branchChance: number;
  width: number;
  mainWidth: number;
  /** Max rise/run for road segments and the relief across a lot. */
  maxSlope: number;
  color: string;
  mainColor: string;
}

export interface DistrictTypeConfig {
  color: string;
  lotWidth: [number, number];
  lotDepth: [number, number];
}

export interface DistrictsConfig {
  /** Maximum district seeds in the starting city (the actual number scales with network size). */
  count: number;
  /** Within this distance of the founding site, every block is dense mixed-use (commercial, residential towers, a little luxury). 0 = none. */
  coreRadius: number;
  types: Record<DistrictType, DistrictTypeConfig>;
}

export const ROOF_KINDS = ['flat', 'gable', 'pyramid', 'spire', 'dome'] as const;
/** What a building is *for*, beyond its district type: drives who works there, where people go, and how many get built. */
export const ROLES = [
  'townhall', 'court', 'school', 'university', 'hospital', 'police', 'fire', 'museum', 'library', 'church', 'park',
  'restaurant', 'cafe', 'tavern', 'store', 'market', 'mall', 'cinema', 'hotel', 'bank', 'utility',
] as const;
export type Role = (typeof ROLES)[number];
export const FACADES = ['punched', 'ribbon', 'curtain', 'shopfront', 'stone', 'industrial', 'plain', 'stripes', 'arched', 'grid'] as const;
export type Facade = (typeof FACADES)[number];
export const SHAPES = ['box', 'podium', 'stepped', 'ell', 'park'] as const;
export type Shape = (typeof SHAPES)[number];
export const EXTRAS = ['chimney', 'antenna', 'awning', 'rooftop', 'porch'] as const;
export type Extra = (typeof EXTRAS)[number];
export const PROP_KINDS = ['bench', 'bin', 'hydrant', 'busstop', 'barrel', 'crate', 'planter', 'cafe', 'sign', 'mailbox', 'bikerack', 'kiosk'] as const;
export type PropKind = (typeof PROP_KINDS)[number];
export type RoofKind = (typeof ROOF_KINDS)[number];

/**
 * One volume of a building design. Everything is relative to the building's footprint and height, so one design fits any
 * lot and any number of floors. Coordinates: x runs along the street, z is toward the street (+) or away from it (-).
 */
export interface DesignBlock {
  x: number;
  z: number;
  /** Size as a fraction of the footprint's width and depth. */
  w: number;
  d: number;
  /** Vertical range as a fraction of the building's height. */
  y0: number;
  y1: number;
  facade?: Facade;
  /** '#rrggbb', or omitted/'wall' to take the style's wall palette. */
  color?: string;
  bay?: number;
  /** Fraction of windows lit at night (default 0.62). */
  lit?: number;
  /** Scale of the top relative to the bottom (>1 flares outward). */
  taper?: number;
  /** Where the top ends up, as a fraction of the block's own width/depth (a lean). */
  lean?: [number, number];
  /** Twist of the top relative to the bottom, radians. */
  twist?: number;
  /** 0..1: how far the top drops toward -x, in a curve (a sail or blade top). */
  sail?: number;
  roof?: RoofKind | 'none';
  roofColor?: string;
  /** Needle on top, metres. */
  spire?: number;
  /** A round volume (balcony pods, drums) instead of a box. */
  cylinder?: boolean;
  /** Balcony slabs down the front and back. */
  balconies?: boolean;
  /** Entrance door on the street face. */
  door?: boolean;
}

export interface DesignConfig {
  blocks: DesignBlock[];
}

export interface BuildingStyle {
  name: string;
  /** Key into the theme's `designs`: build this style as that multi-volume design instead of a plain shape. */
  design?: string;
  /** Inclusive floor range; new buildings start near the bottom and get upgraded toward the top. */
  floors: [number, number];
  /** Fraction of the lot's width/depth the footprint covers (min, max). */
  coverage: [number, number];
  roof: RoofKind;
  walls: string[];
  roofs: string[];
  /** Residents (housing districts), students/patients/visitors (services) or workers (everything else) per floor. */
  perFloor: number;
  /** Jobs per floor when that differs from perFloor (a school has 120 seats but only a few teachers). */
  staff?: number;
  /** Function of the building; professions with the same role work here. */
  role?: Role;
  /** Build roughly one of these per `per` residents once the town has `minPop`. */
  serves?: { per: number; minPop: number };
  facade: Facade;
  shape: Shape;
  extras: Extra[];
  /** Window bay width in metres. */
  bay: number;
  /** Minimum land value (0..1) for this style to be built. */
  minValue: number;
  /** Maximum land value: low-rise styles set this so they don't take the most expensive ground. Default 1. */
  maxValue: number;
  /** Relative pick weight among eligible styles. */
  weight: number;
  /** A one-of-a-kind landmark: the city builds exactly one, in its heart, once it has this many people; never picked at random. */
  landmark?: { minPop: number };
}

export interface BuildingsConfig {
  floorHeight: number;
  styles: Record<DistrictType, BuildingStyle[]>;
}

export const SHIFTS = ['day', 'evening', 'night'] as const;
export type Shift = (typeof SHIFTS)[number];
export const NPC_CLASSES = ['poor', 'middle', 'rich'] as const;
export type NpcClass = (typeof NPC_CLASSES)[number];

export interface ProfessionConfig {
  name: string;
  /** Which classes of resident take this job (a resident's class comes from where they live). */
  classes: NpcClass[];
  /** District type of the buildings this profession works in (ignored when `role` is set). */
  workplace: DistrictType;
  /** If set, works only in buildings with this role, whatever their district. Without it: in role-less buildings of `workplace`. */
  role?: Role;
  shift: Shift;
  /** Pay per game hour worked. */
  wage: number;
  weight: number;
  shirt: string[];
  pants: string[];
  hat?: string;
}

export interface NpcsConfig {
  names: { first: string[]; last: string[] };
  professions: ProfessionConfig[];
  childColors: string[];
  /** People with a vehicle use it for longer trips (3x walking speed). */
  vehicle: { kind: 'car'; chance: Record<NpcClass, number>; colors: string[] };
}

export interface StreetscapeConfig {
  sidewalk: string;
  sidewalkWidth: number;
  /** Centre lines on roads. */
  markings: boolean;
  /** Zebra crossings at junctions. */
  crosswalks: boolean;
  lightStyle: 'pole';
  lightSpacing: number;
  lampColor: string;
  propSpacing: number;
  props: { kind: PropKind; weight: number }[];
  /** 0 = no street trees. */
  treeSpacing: number;
  treeStyle: 'round';
  /** Traffic signals at junctions. */
  signals: boolean;
  /** Chance (0..1) that a kerbside parking space on a side street is taken by a parked car. */
  parked: number;
}

export const DISASTER_KINDS = ['laser'] as const;
export type DisasterKind = (typeof DISASTER_KINDS)[number];
export const WEAPON_KINDS = ['pistol'] as const;
export type WeaponKind = (typeof WEAPON_KINDS)[number];

/** The god powers a theme dresses up in its own way: the disaster a god calls down, and the weapon a possessed citizen carries. */
export interface PowersConfig {
  disaster: { kind: DisasterKind; name: string };
  weapon: { kind: WeaponKind; name: string; /** How far it reaches (metres). */ range: number };
}

export interface Theme {
  id: string;
  name: string;
  description: string;
  terrain: TerrainConfig;
  mood: Mood;
  roads: RoadsConfig;
  districts: DistrictsConfig;
  buildings: BuildingsConfig;
  /** Named multi-volume building designs that styles can reference. */
  designs: Record<string, DesignConfig>;
  npcs: NpcsConfig;
  streetscape: StreetscapeConfig;
  /** The disaster and weapon (defaults: an orbital laser and a pistol). */
  powers: PowersConfig;
  names: { city: NameGen };
}

type Obj = Record<string, unknown>;

/** Validates untrusted theme JSON. Throws with the offending path so bad theme files are easy to fix. */
export function parseTheme(raw: unknown, source: string): Theme {
  const fail = (path: string, want: string): never => {
    throw new Error(`Theme ${source}: "${path}" must be ${want}`);
  };
  const obj = (v: unknown, path: string): Obj =>
    typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : fail(path, 'an object');
  const str = (v: unknown, path: string): string => (typeof v === 'string' && v ? v : fail(path, 'a non-empty string'));
  const num = (v: unknown, path: string, min: number, max: number, dflt?: number): number =>
    v === undefined && dflt !== undefined
      ? dflt
      : typeof v === 'number' && v >= min && v <= max
        ? v
        : fail(path, `a number in [${min}, ${max}]`);
  const pair = (v: unknown, path: string, min: number, max: number): [number, number] =>
    Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && n >= min && n <= max) && v[0] <= v[1]
      ? [v[0], v[1]]
      : fail(path, `[min, max] numbers in [${min}, ${max}] with min <= max`);
  const oneOf = <T extends string>(v: unknown, path: string, options: readonly T[], dflt?: T): T =>
    v === undefined && dflt !== undefined ? dflt : (options.find((o) => o === v) ?? fail(path, `one of ${options.join(', ')}`));
  const intPair = (v: unknown, path: string, min: number, max: number): [number, number] => {
    const p = pair(v, path, min, max);
    return Number.isInteger(p[0]) && Number.isInteger(p[1]) ? p : fail(path, 'a pair of integers');
  };
  const color = (v: unknown, path: string): string =>
    typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : fail(path, 'a #rrggbb color');
  const colors = (v: unknown, path: string): string[] =>
    Array.isArray(v) && v.length > 0 ? v.map((c, i) => color(c, `${path}[${i}]`)) : fail(path, 'a non-empty array of #rrggbb colors');
  const strs = (v: unknown, path: string): string[] =>
    Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === 'string' && s)
      ? (v as string[])
      : fail(path, 'a non-empty string array');

  const r = obj(raw, 'root');
  const t = obj(r.terrain, 'terrain');
  const p = obj(t.palette, 'terrain.palette');
  const m = obj(r.mood, 'mood');
  const c = obj(obj(r.names, 'names').city, 'names.city');
  const ro = obj(r.roads, 'roads');
  const di = obj(r.districts, 'districts');
  const dt = obj(di.types, 'districts.types');
  const np = obj(r.npcs, 'npcs');
  const nn = obj(np.names, 'npcs.names');
  const bu = obj(r.buildings, 'buildings');
  const bs = obj(bu.styles, 'buildings.styles');
  const designs: Record<string, DesignConfig> = {};
  for (const [key, raw] of Object.entries(r.designs === undefined ? {} : obj(r.designs, 'designs'))) {
    const path = `designs.${key}`;
    const blocksRaw = obj(raw, path).blocks;
    if (!Array.isArray(blocksRaw) || blocksRaw.length === 0 || blocksRaw.length > 16) fail(`${path}.blocks`, 'an array of 1 to 16 blocks');
    const optColor = (v: unknown, p: string) => (v === undefined || v === 'wall' ? undefined : color(v, p));
    designs[key] = {
      blocks: (blocksRaw as unknown[]).map((rb, i): DesignBlock => {
        const bp = `${path}.blocks[${i}]`;
        const b = obj(rb, bp);
        const y0 = num(b.y0, `${bp}.y0`, 0, 1);
        const y1 = num(b.y1, `${bp}.y1`, 0, 1);
        if (y1 <= y0) fail(`${bp}.y1`, 'greater than y0');
        const lean: [number, number] | undefined =
          b.lean === undefined
            ? undefined
            : Array.isArray(b.lean) && b.lean.length === 2 && b.lean.every((n) => typeof n === 'number' && n >= -0.6 && n <= 0.6)
              ? [b.lean[0], b.lean[1]]
              : fail(`${bp}.lean`, '[x, z] numbers in [-0.6, 0.6]');
        return {
          x: num(b.x, `${bp}.x`, -1, 1, 0),
          z: num(b.z, `${bp}.z`, -1, 1, 0),
          w: num(b.w, `${bp}.w`, 0.02, 1.3),
          d: num(b.d, `${bp}.d`, 0.02, 1.3),
          y0,
          y1,
          ...(b.facade === undefined ? {} : { facade: oneOf(b.facade, `${bp}.facade`, FACADES) }),
          ...(optColor(b.color, `${bp}.color`) ? { color: optColor(b.color, `${bp}.color`) } : {}),
          ...(b.bay === undefined ? {} : { bay: num(b.bay, `${bp}.bay`, 1, 8) }),
          ...(b.lit === undefined ? {} : { lit: num(b.lit, `${bp}.lit`, 0, 1) }),
          ...(b.taper === undefined ? {} : { taper: num(b.taper, `${bp}.taper`, 0.3, 2) }),
          ...(lean ? { lean } : {}),
          ...(b.twist === undefined ? {} : { twist: num(b.twist, `${bp}.twist`, -Math.PI, Math.PI) }),
          ...(b.sail === undefined ? {} : { sail: num(b.sail, `${bp}.sail`, 0, 0.9) }),
          ...(b.roof === undefined ? {} : { roof: b.roof === 'none' ? ('none' as const) : oneOf(b.roof, `${bp}.roof`, ROOF_KINDS) }),
          ...(optColor(b.roofColor, `${bp}.roofColor`) ? { roofColor: optColor(b.roofColor, `${bp}.roofColor`) } : {}),
          ...(b.spire === undefined ? {} : { spire: num(b.spire, `${bp}.spire`, 0, 200) }),
          ...(b.cylinder === true ? { cylinder: true } : {}),
          ...(b.balconies === true ? { balconies: true } : {}),
          ...(b.door === true ? { door: true } : {}),
        };
      }),
    };
  }
  const style = ro.style === 'grid' || ro.style === 'organic' ? ro.style : fail('roads.style', '"grid" or "organic"');
  return {
    id: str(r.id, 'id'),
    name: str(r.name, 'name'),
    description: str(r.description, 'description'),
    terrain: {
      elevation: num(t.elevation, 'terrain.elevation', 1, 500),
      frequency: num(t.frequency, 'terrain.frequency', 0.0005, 0.1),
      octaves: num(t.octaves, 'terrain.octaves', 1, 8),
      gain: num(t.gain, 'terrain.gain', 0.1, 0.9, 0.5),
      seaLevel: num(t.seaLevel, 'terrain.seaLevel', 0, 1),
      islandFalloff: num(t.islandFalloff, 'terrain.islandFalloff', 0, 1),
      forestDensity: num(t.forestDensity, 'terrain.forestDensity', 0, 1),
      palette: {
        deepWater: color(p.deepWater, 'terrain.palette.deepWater'),
        water: color(p.water, 'terrain.palette.water'),
        sand: color(p.sand, 'terrain.palette.sand'),
        grass: color(p.grass, 'terrain.palette.grass'),
        rock: color(p.rock, 'terrain.palette.rock'),
        snow: color(p.snow, 'terrain.palette.snow'),
        pavement: p.pavement === undefined ? '#8f9190' : color(p.pavement, 'terrain.palette.pavement'),
      },
      treeColor: color(t.treeColor, 'terrain.treeColor'),
      trunkColor: color(t.trunkColor, 'terrain.trunkColor'),
    },
    mood: {
      skyColor: color(m.skyColor, 'mood.skyColor'),
      fogColor: color(m.fogColor, 'mood.fogColor'),
      fogDensity: num(m.fogDensity, 'mood.fogDensity', 0, 0.01),
      sunColor: color(m.sunColor, 'mood.sunColor'),
      sunIntensity: num(m.sunIntensity, 'mood.sunIntensity', 0, 10),
      ambientIntensity: num(m.ambientIntensity, 'mood.ambientIntensity', 0, 10),
    },
    roads: {
      style,
      radius: num(ro.radius, 'roads.radius', 40, 400),
      spacing: num(ro.spacing, 'roads.spacing', 10, 200),
      mainEvery: num(ro.mainEvery, 'roads.mainEvery', 1, 20, 4),
      branchChance: num(ro.branchChance, 'roads.branchChance', 0, 1, 0.3),
      width: num(ro.width, 'roads.width', 2, 30),
      mainWidth: num(ro.mainWidth, 'roads.mainWidth', 2, 40),
      maxSlope: num(ro.maxSlope, 'roads.maxSlope', 0.05, 2),
      color: color(ro.color, 'roads.color'),
      mainColor: color(ro.mainColor, 'roads.mainColor'),
    },
    districts: {
      count: num(di.count, 'districts.count', 2, 40),
      coreRadius: num(di.coreRadius, 'districts.coreRadius', 0, 800, 0),
      types: Object.fromEntries(
        DISTRICT_TYPES.map((k) => {
          const t = obj(dt[k], `districts.types.${k}`);
          return [
            k,
            {
              color: color(t.color, `districts.types.${k}.color`),
              lotWidth: pair(t.lotWidth, `districts.types.${k}.lotWidth`, 4, 80),
              lotDepth: pair(t.lotDepth, `districts.types.${k}.lotDepth`, 4, 80),
            },
          ];
        }),
      ) as Record<DistrictType, DistrictTypeConfig>,
    },
    designs,
    buildings: {
      floorHeight: num(bu.floorHeight, 'buildings.floorHeight', 2, 6),
      styles: Object.fromEntries(
        DISTRICT_TYPES.map((k) => {
          const list = bs[k];
          if (!Array.isArray(list) || list.length === 0) fail(`buildings.styles.${k}`, 'a non-empty array of styles');
          return [
            k,
            (list as unknown[]).map((raw, i): BuildingStyle => {
              const path = `buildings.styles.${k}[${i}]`;
              const b = obj(raw, path);
              const roof = ROOF_KINDS.find((x) => x === b.roof) ?? fail(`${path}.roof`, `one of ${ROOF_KINDS.join(', ')}`);
              const design = b.design === undefined ? undefined : str(b.design, `${path}.design`);
              if (design !== undefined && !designs[design]) fail(`${path}.design`, `the name of a design in "designs" (unknown "${design}")`);
              return {
                name: str(b.name, `${path}.name`),
                ...(design === undefined ? {} : { design }),
                floors: intPair(b.floors, `${path}.floors`, 1, 200),
                coverage: pair(b.coverage, `${path}.coverage`, 0.3, 1),
                roof,
                walls: colors(b.walls, `${path}.walls`),
                roofs: colors(b.roofs, `${path}.roofs`),
                perFloor: num(b.perFloor, `${path}.perFloor`, 1, 1200),
                ...(b.staff === undefined ? {} : { staff: num(b.staff, `${path}.staff`, 1, 600) }),
                ...(b.role === undefined ? {} : { role: oneOf(b.role, `${path}.role`, ROLES) }),
                ...(b.serves === undefined
                  ? {}
                  : {
                      serves: {
                        per: num(obj(b.serves, `${path}.serves`).per, `${path}.serves.per`, 50, 100000),
                        minPop: num(obj(b.serves, `${path}.serves`).minPop, `${path}.serves.minPop`, 0, 100000, 0),
                      },
                    }),
                facade: oneOf(b.facade, `${path}.facade`, FACADES, 'punched'),
                shape: oneOf(b.shape, `${path}.shape`, SHAPES, 'box'),
                extras: Array.isArray(b.extras) ? b.extras.map((x, j) => oneOf(x, `${path}.extras[${j}]`, EXTRAS)) : [],
                bay: num(b.bay, `${path}.bay`, 1.5, 8, 3.2),
                minValue: num(b.minValue, `${path}.minValue`, 0, 1, 0),
                maxValue: num(b.maxValue, `${path}.maxValue`, 0, 1, 1),
                weight: num(b.weight, `${path}.weight`, 0.01, 100, 1),
                ...(b.landmark === undefined ? {} : { landmark: { minPop: num(obj(b.landmark, `${path}.landmark`).minPop, `${path}.landmark.minPop`, 0, 100000, 0) } }),
              };
            }),
          ];
        }),
      ) as Record<DistrictType, BuildingStyle[]>,
    },
    npcs: (() => {
      const professions = Array.isArray(np.professions) && np.professions.length > 0
        ? (np.professions as unknown[]).map((raw, i): ProfessionConfig => {
            const path = `npcs.professions[${i}]`;
            const p = obj(raw, path);
            const classes = Array.isArray(p.classes) && p.classes.length > 0
              ? p.classes.map((c, j) => NPC_CLASSES.find((x) => x === c) ?? fail(`${path}.classes[${j}]`, `one of ${NPC_CLASSES.join(', ')}`))
              : fail(`${path}.classes`, 'a non-empty array of classes');
            return {
              name: str(p.name, `${path}.name`),
              classes,
              workplace: DISTRICT_TYPES.find((x) => x === p.workplace) ?? fail(`${path}.workplace`, `one of ${DISTRICT_TYPES.join(', ')}`),
              ...(p.role === undefined ? {} : { role: oneOf(p.role, `${path}.role`, ROLES) }),
              shift: SHIFTS.find((x) => x === p.shift) ?? fail(`${path}.shift`, `one of ${SHIFTS.join(', ')}`),
              wage: num(p.wage, `${path}.wage`, 0, 1000),
              weight: num(p.weight, `${path}.weight`, 0.01, 100, 1),
              shirt: colors(p.shirt, `${path}.shirt`),
              pants: colors(p.pants, `${path}.pants`),
              ...(p.hat === undefined ? {} : { hat: color(p.hat, `${path}.hat`) }),
            };
          })
        : fail('npcs.professions', 'a non-empty array of professions');
      for (const c of NPC_CLASSES)
        if (!professions.some((p) => p.classes.includes(c))) fail('npcs.professions', `to include a profession for class "${c}"`);
      return {
        names: { first: strs(nn.first, 'npcs.names.first'), last: strs(nn.last, 'npcs.names.last') },
        professions,
        childColors: colors(np.childColors, 'npcs.childColors'),
        vehicle: (() => {
          const v = obj(np.vehicle, 'npcs.vehicle');
          const c = obj(v.chance, 'npcs.vehicle.chance');
          return {
            kind: oneOf(v.kind, 'npcs.vehicle.kind', ['car'] as const),
            chance: {
              poor: num(c.poor, 'npcs.vehicle.chance.poor', 0, 1),
              middle: num(c.middle, 'npcs.vehicle.chance.middle', 0, 1),
              rich: num(c.rich, 'npcs.vehicle.chance.rich', 0, 1),
            },
            colors: colors(v.colors, 'npcs.vehicle.colors'),
          };
        })(),
      };
    })(),
    streetscape: (() => {
      const st = obj(r.streetscape, 'streetscape');
      const props = Array.isArray(st.props)
        ? st.props.map((raw, i) => {
            const p = obj(raw, `streetscape.props[${i}]`);
            return { kind: oneOf(p.kind, `streetscape.props[${i}].kind`, PROP_KINDS), weight: num(p.weight, `streetscape.props[${i}].weight`, 0.01, 100, 1) };
          })
        : fail('streetscape.props', 'an array');
      return {
        sidewalk: color(st.sidewalk, 'streetscape.sidewalk'),
        sidewalkWidth: num(st.sidewalkWidth, 'streetscape.sidewalkWidth', 0.3, 4),
        markings: st.markings === true,
        crosswalks: st.crosswalks === true,
        lightStyle: oneOf(st.lightStyle, 'streetscape.lightStyle', ['pole'] as const),
        lightSpacing: num(st.lightSpacing, 'streetscape.lightSpacing', 10, 200),
        lampColor: color(st.lampColor, 'streetscape.lampColor'),
        propSpacing: num(st.propSpacing, 'streetscape.propSpacing', 8, 200),
        props,
        treeSpacing: num(st.treeSpacing, 'streetscape.treeSpacing', 0, 200, 0),
        treeStyle: oneOf(st.treeStyle, 'streetscape.treeStyle', ['round'] as const, 'round'),
        signals: st.signals === true,
        parked: num(st.parked, 'streetscape.parked', 0, 0.95, 0),
      };
    })(),
    powers: (() => {
      const pw = obj(r.powers === undefined ? {} : r.powers, 'powers');
      const dis = obj(pw.disaster === undefined ? {} : pw.disaster, 'powers.disaster');
      const wp = obj(pw.weapon === undefined ? {} : pw.weapon, 'powers.weapon');
      const dk = oneOf(dis.kind, 'powers.disaster.kind', DISASTER_KINDS, 'laser');
      const wk = oneOf(wp.kind, 'powers.weapon.kind', WEAPON_KINDS, 'pistol');
      return {
        disaster: { kind: dk, name: dis.name === undefined ? 'Orbital laser' : str(dis.name, 'powers.disaster.name') },
        weapon: {
          kind: wk,
          name: wp.name === undefined ? 'Pistol' : str(wp.name, 'powers.weapon.name'),
          range: num(wp.range, 'powers.weapon.range', 1, 80, 30),
        },
      };
    })(),
    names: {
      city: { prefixes: strs(c.prefixes, 'names.city.prefixes'), suffixes: strs(c.suffixes, 'names.city.suffixes') },
    },
  };
}
