import type { Dent } from './dents';
import type { Solid } from './physics';

/**
 * What a hole shows inside a building. Buildings are drawn as plain shells, so a hole would show nothing but the far wall; this builds
 * the insides of just the storeys a hole reaches, as boxes: the floor slabs (with the hole bitten out of them, ragged at the edge),
 * the columns and beams, the walls dividing the rooms, furniture to suit what the building is used for, and at the hole itself bent
 * reinforcing bars, steel stubs, lumps of concrete and scorch marks. It is deterministic (the same building and holes give the same
 * rooms) and cheap: storeys that no hole reaches cost nothing.
 */
export type Use = 'home' | 'office' | 'shop' | 'factory';

export type PieceKind = 'slab' | 'column' | 'beam' | 'wall' | 'furniture' | 'bar' | 'rubble' | 'scorch';

export interface Piece {
  kind: PieceKind;
  /** Centre, in the world. */
  x: number;
  y: number;
  z: number;
  /** Size along its own axes. */
  sx: number;
  sy: number;
  sz: number;
  /** Turns (radians) about the vertical, then about its own x, then its own z (three.js 'YXZ'). */
  yaw: number;
  pitch: number;
  roll: number;
  color: number;
}

/** What a building of this district type is used for inside. */
export function useOf(type: string, id: number): Use {
  return type === 'industrial' ? 'factory' : type === 'commercial' ? (id % 3 === 0 ? 'shop' : 'office') : type === 'civic' ? 'office' : 'home';
}

/** Thickness of a floor slab, and how far in from the outer wall the insides stop (so they do not poke through the facade). */
export const SLAB = 0.28;
const INSET = 0.03;
const TILE = 1.25;
const WALL = 0.14;
const COLUMN = 0.45;
const BAY = 6;

const CONCRETE = 0x8e8b85;
const PLASTER = [0xd9d3c5, 0xcfd6d4, 0xdcc9b0, 0xc9ccd6];
const STEEL = 0x55565a;
const RUST = 0x6d4630;
const SOOT = 0x16130f;

/** A repeatable number in [0, 1) from up to three numbers. */
const hash = (a: number, b = 0, c = 0): number => {
  const x = Math.sin(a * 127.1 + b * 311.7 + c * 74.7 + 1.3) * 43758.5453;
  return x - Math.floor(x);
};

/** How ragged the edge of a hole is at a point: the same wobble the wall shader uses, so the slabs are bitten out where the wall is. */
const ragged = (d: Dent, dx: number, dy: number, dz: number): number =>
  1 + 0.16 * Math.sin(dx * 2.9 + d.y) * Math.sin(dy * 3.3 + d.z) * Math.sin(dz * 2.5 + d.x) + 0.2 * (Math.abs((((dx * 0.9 + dz * 0.8 + dy * 0.4) * 1.7) % 1 + 1) % 1 * 2 - 1) - 0.5);

/** Whether a point is inside a hole (`grow` makes the holes that much bigger). */
export function bitten(dents: readonly Dent[], x: number, y: number, z: number, grow = 0): boolean {
  for (const d of dents) {
    const dx = x - d.x;
    const dy = y - d.y;
    const dz = z - d.z;
    const r = d.r * ragged(d, dx, dy, dz) + grow;
    if (dx * dx + dy * dy + dz * dz < r * r) return true;
  }
  return false;
}

/** The ranges `[first, last]` of consecutive indices below `n` for which `alive` holds. */
function runs(n: number, alive: (i: number) => boolean): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const a = i < n && alive(i);
    if (a && start < 0) start = i;
    else if (!a && start >= 0) {
      out.push([start, i - 1]);
      start = -1;
    }
  }
  return out;
}

interface Part {
  /** Offset from the item's origin, in the item's frame, and size. */
  p: [number, number, number];
  s: [number, number, number];
  c: number;
}

const WOOD = [0x8a6a48, 0x6e5238, 0xa88660];
const FABRIC = [0x56708a, 0x8a5656, 0x5f7f62, 0x8d7a56];
const PAINT = [0xd0a030, 0x3a6aa0, 0xb04a3a, 0x4a8a5a];

/** The boxes of a piece of furniture, in its own frame (x across, z along, y up from the floor). */
function furniture(name: string, r: number): Part[] {
  const wood = WOOD[Math.floor(r * 3) % 3];
  const fabric = FABRIC[Math.floor(r * 7) % 4];
  const paint = PAINT[Math.floor(r * 11) % 4];
  switch (name) {
    case 'desk':
      return [
        { p: [0, 0.74, 0], s: [1.6, 0.05, 0.8], c: wood },
        { p: [-0.75, 0.36, 0], s: [0.05, 0.72, 0.75], c: wood },
        { p: [0.75, 0.36, 0], s: [0.05, 0.72, 0.75], c: wood },
        { p: [0.3, 0.95, -0.15], s: [0.5, 0.32, 0.04], c: 0x1b1d22 },
        { p: [0, 0.22, 0.85], s: [0.07, 0.44, 0.07], c: STEEL },
        { p: [0, 0.46, 0.85], s: [0.46, 0.06, 0.46], c: 0x2b2f3a },
        { p: [0, 0.74, 1.08], s: [0.46, 0.5, 0.05], c: 0x2b2f3a },
      ];
    case 'table':
      return [
        { p: [0, 0.74, 0], s: [1.3, 0.05, 0.85], c: wood },
        { p: [-0.58, 0.36, 0], s: [0.06, 0.72, 0.7], c: wood },
        { p: [0.58, 0.36, 0], s: [0.06, 0.72, 0.7], c: wood },
        { p: [-0.3, 0.44, 0.72], s: [0.42, 0.05, 0.42], c: fabric },
        { p: [-0.3, 0.22, 0.72], s: [0.06, 0.44, 0.06], c: wood },
        { p: [0.3, 0.44, -0.72], s: [0.42, 0.05, 0.42], c: fabric },
        { p: [0.3, 0.22, -0.72], s: [0.06, 0.44, 0.06], c: wood },
      ];
    case 'shelf':
      return [
        { p: [0, 0.95, -0.58], s: [0.4, 1.9, 0.04], c: wood },
        { p: [0, 0.95, 0.58], s: [0.4, 1.9, 0.04], c: wood },
        { p: [0, 0.3, 0], s: [0.4, 0.04, 1.2], c: wood },
        { p: [0, 0.8, 0], s: [0.4, 0.04, 1.2], c: wood },
        { p: [0, 1.3, 0], s: [0.4, 0.04, 1.2], c: wood },
        { p: [0, 1.88, 0], s: [0.4, 0.04, 1.2], c: wood },
        { p: [0, 0.46, -0.2], s: [0.28, 0.28, 0.5], c: paint },
        { p: [0, 0.96, 0.25], s: [0.28, 0.28, 0.45], c: fabric },
        { p: [0, 1.46, -0.3], s: [0.28, 0.28, 0.4], c: 0xc9c2b0 },
      ];
    case 'bed':
      return [
        { p: [0, 0.22, 0], s: [1.05, 0.3, 2.05], c: wood },
        { p: [0, 0.46, 0.02], s: [0.96, 0.2, 1.92], c: 0xe6e2d8 },
        { p: [0, 0.6, -0.75], s: [0.55, 0.1, 0.32], c: 0xf6f4ef },
        { p: [0, 0.58, 0.35], s: [0.98, 0.07, 1.2], c: fabric },
        { p: [0, 0.65, -1.03], s: [1.05, 0.9, 0.06], c: wood },
      ];
    case 'sofa':
      return [
        { p: [0, 0.25, 0], s: [1.9, 0.5, 0.85], c: fabric },
        { p: [0, 0.68, -0.34], s: [1.9, 0.5, 0.2], c: fabric },
        { p: [-0.93, 0.5, 0], s: [0.2, 0.55, 0.85], c: fabric },
        { p: [0.93, 0.5, 0], s: [0.2, 0.55, 0.85], c: fabric },
      ];
    case 'wardrobe':
      return [{ p: [0, 1.0, 0], s: [0.6, 2.0, 1.25], c: wood }, { p: [0.31, 1.0, 0], s: [0.02, 1.9, 0.02], c: STEEL }];
    case 'crate':
      return [{ p: [0, 0.5, 0], s: [1, 1, 1], c: wood }, { p: [0.1, 1.35, 0.05], s: [0.8, 0.7, 0.8], c: 0x9a7a54 }];
    case 'machine':
      return [
        { p: [0, 0.7, 0], s: [2.0, 1.4, 1.2], c: paint },
        { p: [0, 1.55, 0], s: [1.2, 0.3, 0.8], c: 0x2a2c30 },
        { p: [0.7, 1.9, 0.3], s: [0.18, 0.8, 0.18], c: STEEL },
      ];
    case 'rack':
      return [
        { p: [-1.4, 1.4, -0.4], s: [0.08, 2.8, 0.08], c: PAINT[1] },
        { p: [1.4, 1.4, -0.4], s: [0.08, 2.8, 0.08], c: PAINT[1] },
        { p: [-1.4, 1.4, 0.4], s: [0.08, 2.8, 0.08], c: PAINT[1] },
        { p: [1.4, 1.4, 0.4], s: [0.08, 2.8, 0.08], c: PAINT[1] },
        { p: [0, 0.4, 0], s: [2.9, 0.06, 0.9], c: PAINT[0] },
        { p: [0, 1.4, 0], s: [2.9, 0.06, 0.9], c: PAINT[0] },
        { p: [0, 2.4, 0], s: [2.9, 0.06, 0.9], c: PAINT[0] },
        { p: [-0.6, 0.75, 0], s: [0.9, 0.6, 0.7], c: 0x9a7a54 },
        { p: [0.7, 1.75, 0], s: [1.0, 0.6, 0.7], c: 0x9a7a54 },
      ];
    case 'counter':
      return [
        { p: [0, 0.5, 0], s: [3, 1.0, 0.7], c: wood },
        { p: [0.8, 1.15, 0], s: [0.5, 0.3, 0.4], c: 0x1b1d22 },
      ];
    case 'aisle':
      return [
        { p: [0, 1.0, 0], s: [0.5, 2.0, 3.0], c: 0xbfc4c8 },
        { p: [0.28, 0.6, 0], s: [0.1, 0.25, 2.6], c: paint },
        { p: [0.28, 1.2, 0], s: [0.1, 0.25, 2.6], c: fabric },
      ];
    default:
      return [];
  }
}

/** What goes in a room of this use: the items, as [name, offset across, offset along (both as a share of the room's half size), turn]. */
function roomItems(use: Use, r: number): [string, number, number, number][] {
  if (use === 'home') {
    if (r < 0.34) return [['bed', -0.35, -0.4, 0], ['wardrobe', 0.8, 0.5, Math.PI / 2], ['table', 0.5, -0.55, 0]];
    if (r < 0.7) return [['sofa', 0, 0.55, Math.PI], ['table', 0, -0.2, 0], ['shelf', -0.85, -0.5, 0]];
    return [['table', 0, 0, 0], ['wardrobe', -0.8, 0.6, -Math.PI / 2], ['sofa', 0.5, -0.7, 0]];
  }
  if (use === 'office') {
    if (r < 0.7) return [['desk', -0.45, -0.45, 0], ['desk', 0.45, -0.45, 0], ['desk', -0.45, 0.35, Math.PI], ['desk', 0.45, 0.35, Math.PI], ['shelf', 0.9, 0.8, Math.PI / 2]];
    return [['table', 0, 0, 0], ['shelf', -0.9, 0.5, 0], ['desk', 0.5, 0.7, Math.PI]];
  }
  if (use === 'shop') {
    if (r < 0.7) return [['aisle', -0.55, 0, 0], ['aisle', 0, 0, 0], ['aisle', 0.55, 0, 0]];
    return [['counter', 0, -0.7, Math.PI / 2], ['aisle', 0.6, 0.2, 0]];
  }
  return r < 0.5 ? [['machine', -0.3, -0.3, 0], ['crate', 0.6, 0.5, 0.3], ['crate', 0.2, 0.7, 0]] : [['rack', 0, -0.5, 0], ['rack', 0, 0.5, 0], ['crate', 0.7, 0, 0.4]];
}

/**
 * The insides to draw for the storeys the holes of a building reach (storey `k` stands between level `k` and level `k + 1`, level `k`
 * being `groundY + k * fh`). `solids` are the boxes the building is made of; `cap` bounds how many pieces come back.
 */
export function interiorPieces(b: { id: number; groundY: number }, solids: readonly Solid[], dents: readonly Dent[], fh: number, use: Use, cap = 1800): Piece[] {
  const out: Piece[] = [];
  if (!dents.length) return out;
  const push = (p: Piece): void => {
    if (out.length < cap) out.push(p);
  };
  /** A bar (or steel stub) from a point, along a direction, bent however that direction says. */
  const bar = (x: number, y: number, z: number, dx: number, dy: number, dz: number, len: number, thick: number, color: number): void => {
    const l = Math.hypot(dx, dy, dz) || 1;
    push({ kind: 'bar', x: x + (dx / l) * len * 0.5, y: y + (dy / l) * len * 0.5, z: z + (dz / l) * len * 0.5, sx: thick, sy: thick, sz: len, yaw: Math.atan2(dx, dz), pitch: -Math.asin(dy / l), roll: 0, color });
  };
  const inSolid = (x: number, z: number): boolean =>
    solids.some((s) => {
      const dx = x - s.x;
      const dz = z - s.z;
      return Math.abs(dx * Math.cos(s.angle) + dz * Math.sin(s.angle)) < s.w / 2 && Math.abs(-dx * Math.sin(s.angle) + dz * Math.cos(s.angle)) < s.d / 2;
    });
  const storeys = new Set<number>();
  for (const d of dents) {
    const lo = Math.max(0, Math.floor((d.y - d.r - b.groundY) / fh));
    const hi = Math.max(lo, Math.floor((d.y + d.r - b.groundY) / fh));
    for (let k = lo; k <= hi; k++) storeys.add(k);
  }
  const levels = new Set<number>();
  for (const k of storeys) {
    levels.add(k);
    levels.add(k + 1);
  }
  const hgt = fh - SLAB;
  for (const s of solids) {
    const ca = Math.cos(s.angle);
    const sa = Math.sin(s.angle);
    const iw = s.w - 2 * INSET;
    const id = s.d - 2 * INSET;
    if (iw < 2 || id < 2) continue;
    const world = (lx: number, lz: number): [number, number] => [s.x + lx * ca - lz * sa, s.z + lx * sa + lz * ca];
    const yaw0 = -s.angle;
    /** A box placed in the building's own frame (`turn` is a turn about the vertical in that frame). */
    const put = (kind: PieceKind, lx: number, y: number, lz: number, sx: number, sy: number, sz: number, turn: number, color: number, pitch = 0, roll = 0): void => {
      const [x, z] = world(lx, lz);
      push({ kind, x, y, z, sx, sy, sz, yaw: yaw0 - turn, pitch, roll, color });
    };
    // --- the floor slabs, with the holes bitten out of them
    const nx = Math.max(1, Math.ceil(iw / TILE));
    const nz = Math.max(1, Math.ceil(id / TILE));
    const tw = iw / nx;
    const td = id / nz;
    for (const k of levels) {
      const yk = b.groundY + k * fh;
      if (yk < s.y0 - 0.05 || yk > s.y1 + 0.05) continue;
      const ym = yk - SLAB / 2;
      const solid = (i: number, j: number): boolean => {
        const [x, z] = world(-iw / 2 + (i + 0.5) * tw, -id / 2 + (j + 0.5) * td);
        return !bitten(dents, x, ym, z);
      };
      let open = new Map<string, { i0: number; i1: number; j0: number }>();
      const close = (m: { i0: number; i1: number; j0: number }, j1: number): void => {
        put('slab', -iw / 2 + ((m.i0 + m.i1 + 1) / 2) * tw, ym, -id / 2 + ((m.j0 + j1 + 1) / 2) * td, (m.i1 - m.i0 + 1) * tw, SLAB, (j1 - m.j0 + 1) * td, 0, CONCRETE);
      };
      for (let j = 0; j < nz; j++) {
        const row = runs(nx, (i) => solid(i, j));
        const now = new Map<string, { i0: number; i1: number; j0: number }>();
        for (const [i0, i1] of row) {
          const key = `${i0}-${i1}`;
          now.set(key, open.get(key) ?? { i0, i1, j0: j });
          // reinforcing bars stick out of the cut edge of a slab, bent down
          for (const [edge, dir] of [[i0 - 1, -1], [i1 + 1, 1]] as const) {
            if (edge < 0 || edge >= nx || hash(b.id, k * 7 + j, edge) > 0.55) continue;
            const lz = -id / 2 + (j + 0.2 + 0.6 * hash(b.id, j, k)) * td;
            const lx = -iw / 2 + (dir < 0 ? i0 : i1 + 1) * tw;
            const len = 0.5 + 0.8 * hash(k, j, i0);
            const bend = 0.25 + 0.7 * hash(j, k, i1);
            // along the slab, pointing out over the hole and drooping
            const [wx, wz] = world(lx, lz);
            bar(wx, ym, wz, dir * ca * Math.cos(bend), -Math.sin(bend), dir * sa * Math.cos(bend), len, 0.045, RUST);
          }
        }
        for (const [key, m] of open) if (!now.has(key)) close(m, j - 1);
        open = now;
      }
      for (const m of open.values()) close(m, nz - 1);
    }
    // --- the rooms of the storeys a hole reaches
    for (const k of storeys) {
      const yk = b.groundY + k * fh;
      if (yk < s.y0 - 0.05 || yk + fh > s.y1 + 0.05) continue;
      const mid = yk + hgt / 2;
      const alive = (lx: number, lz: number, grow: number): boolean => {
        const [x, z] = world(lx, lz);
        return !bitten(dents, x, mid, z, grow);
      };
      // columns on a grid, and the beams between them along the ceiling
      const cols = Math.max(1, Math.round(iw / BAY));
      const rows = Math.max(1, Math.round(id / BAY));
      const colX = (i: number): number => -iw / 2 + COLUMN / 2 + (i * (iw - COLUMN)) / cols;
      const rowZ = (j: number): number => -id / 2 + COLUMN / 2 + (j * (id - COLUMN)) / rows;
      for (let i = 0; i <= cols; i++)
        for (let j = 0; j <= rows; j++) if (alive(colX(i), rowZ(j), 0.4)) put('column', colX(i), yk + hgt / 2, rowZ(j), COLUMN, hgt, COLUMN, 0, CONCRETE);
      for (let j = 0; j <= rows; j++) {
        const segs = Math.max(1, Math.ceil(iw / 1.5));
        for (const [a, c] of runs(segs, (q) => alive(-iw / 2 + ((q + 0.5) * iw) / segs, rowZ(j), 0.3)))
          put('beam', -iw / 2 + ((a + c + 1) / 2) * (iw / segs), yk + hgt - 0.2, rowZ(j), ((c - a + 1) * iw) / segs, 0.4, 0.3, 0, CONCRETE);
      }
      // walls dividing the storey into rooms, each with a doorway
      const roomsX = Math.max(1, Math.round(iw / (6.5 + 3 * hash(b.id, k, 1))));
      const roomsZ = Math.max(1, Math.round(id / (6.5 + 3 * hash(b.id, k, 2))));
      const plaster = PLASTER[Math.floor(hash(b.id, k, 3) * PLASTER.length)];
      const wallRun = (fixed: number, from: number, to: number, alongX: boolean, seed: number): void => {
        // (the doorway is a metre and a bit wide, somewhere along the stretch)
        const len = to - from;
        const gapAt = from + len * (0.25 + 0.5 * hash(b.id, k * 13 + seed, 5));
        for (const [a, z] of [[from, gapAt - 0.55], [gapAt + 0.55, to]]) {
          const n = Math.max(1, Math.ceil((z - a) / 1.2));
          const step = (z - a) / n;
          for (const [q0, q1] of runs(n, (q) => (alongX ? alive(a + (q + 0.5) * step, fixed, 0.5) : alive(fixed, a + (q + 0.5) * step, 0.5)))) {
            const c0 = a + q0 * step;
            const c1 = a + (q1 + 1) * step;
            if (alongX) put('wall', (c0 + c1) / 2, yk + hgt / 2, fixed, c1 - c0, hgt, WALL, 0, plaster);
            else put('wall', fixed, yk + hgt / 2, (c0 + c1) / 2, WALL, hgt, c1 - c0, 0, plaster);
          }
        }
      };
      for (let i = 1; i < roomsX; i++)
        for (let j = 0; j < roomsZ; j++) wallRun(-iw / 2 + (i * iw) / roomsX, -id / 2 + (j * id) / roomsZ + 0.1, -id / 2 + ((j + 1) * id) / roomsZ - 0.1, false, i * 31 + j);
      for (let j = 1; j < roomsZ; j++)
        for (let i = 0; i < roomsX; i++) wallRun(-id / 2 + (j * id) / roomsZ, -iw / 2 + (i * iw) / roomsX + 0.1, -iw / 2 + ((i + 1) * iw) / roomsX - 0.1, true, 500 + j * 31 + i);
      // furniture in each room
      for (let i = 0; i < roomsX; i++)
        for (let j = 0; j < roomsZ; j++) {
          const cw = iw / roomsX;
          const cd = id / roomsZ;
          const ccx = -iw / 2 + (i + 0.5) * cw;
          const ccz = -id / 2 + (j + 0.5) * cd;
          const rr = hash(b.id, k * 17 + i, j + 9);
          for (const [name, ox, oz, turn] of roomItems(use, rr)) {
            const lx = ccx + ox * Math.max(0, cw / 2 - 1.4);
            const lz = ccz + oz * Math.max(0, cd / 2 - 1.4);
            if (!alive(lx, lz, 0.6)) continue;
            // (a room half blown away has things knocked over)
            const hurt = !alive(lx, lz, 3.2);
            const tip = hash(b.id, lx, lz) * 0.9 + 0.3;
            const spin = turn + (hash(b.id, lx * 3, lz) - 0.5) * 0.3;
            const cs = Math.cos(spin);
            const sn = Math.sin(spin);
            for (const part of furniture(name, hash(b.id, k, i * 7 + j))) {
              const px = lx + part.p[0] * cs - part.p[2] * sn;
              const pz = lz + part.p[0] * sn + part.p[2] * cs;
              put('furniture', px, yk + part.p[1] + (hurt ? 0.05 : 0), pz, part.s[0], part.s[1], part.s[2], spin, part.c, hurt ? tip * (hash(px, pz) - 0.5) : 0, hurt ? tip * (hash(pz, px) - 0.5) : 0);
            }
          }
        }
    }
  }
  // --- at each hole: bars and stubs bent out of the broken rim, lumps of concrete and scorch marks on the floor
  for (const [n, d] of dents.entries()) {
    const sol = solids.find((s) => d.x >= s.x - s.w && d.x <= s.x + s.w && d.z >= s.z - s.d && d.z <= s.z + s.d) ?? solids[0];
    if (!sol) continue;
    const nrm = d.n ?? (() => {
      const hx = d.x - sol.x;
      const hz = d.z - sol.z;
      const l = Math.hypot(hx, hz) || 1;
      return { x: hx / l, y: 0, z: hz / l };
    })();
    // two directions across the face of the hole
    const ax = Math.abs(nrm.y) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let ux = ax[1] * nrm.z - ax[2] * nrm.y;
    let uy = ax[2] * nrm.x - ax[0] * nrm.z;
    let uz = ax[0] * nrm.y - ax[1] * nrm.x;
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul;
    uy /= ul;
    uz /= ul;
    const vx = nrm.y * uz - nrm.z * uy;
    const vy = nrm.z * ux - nrm.x * uz;
    const vz = nrm.x * uy - nrm.y * ux;
    const rho = d.r * 0.93;
    const bars = Math.round(8 + d.r * 1.6);
    for (let q = 0; q < bars; q++) {
      const a = hash(b.id, n, q) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const px = d.x + nrm.x * 0.35 * d.r + rho * (ca * ux + sa * vx);
      const py = d.y + nrm.y * 0.35 * d.r + rho * (ca * uy + sa * vy);
      const pz = d.z + nrm.z * 0.35 * d.r + rho * (ca * uz + sa * vz);
      const steel = hash(b.id, q, n + 3) < 0.25;
      // pointing in over the hole and out, bent down by its own weight
      bar(px, py, pz, -(ca * ux + sa * vx) * 0.5 + nrm.x * 0.6, -(ca * uy + sa * vy) * 0.5 + nrm.y * 0.6 - 0.45, -(ca * uz + sa * vz) * 0.5 + nrm.z * 0.6, (steel ? 0.9 : 0.5) + 0.9 * hash(q, n, b.id), steel ? 0.16 : 0.045, steel ? STEEL : RUST);
    }
    // on the floor: broken concrete and scorch marks, on the first floor that is still there under the spot (the one the hole took has fallen)
    const k0 = Math.max(0, Math.floor((d.y - b.groundY) / fh));
    for (let q = 0; q < 14; q++) {
      const a = hash(b.id, q, n + 40) * Math.PI * 2;
      const rad = d.r * (0.15 + 1.0 * hash(q, b.id, n + 41));
      const x = d.x + Math.cos(a) * rad;
      const z = d.z + Math.sin(a) * rad;
      if (!inSolid(x, z)) continue;
      let floorY = -1;
      for (let kk = k0; kk >= Math.max(0, k0 - 3) && floorY < 0; kk--) if (!bitten(dents, x, b.groundY + kk * fh - SLAB / 2, z)) floorY = b.groundY + kk * fh;
      if (floorY < 0) continue;
      const size = 0.25 + 0.55 * hash(q, n, 77);
      if (q < 9) push({ kind: 'rubble', x, y: floorY + size * 0.3, z, sx: size, sy: size * 0.6, sz: size * (0.6 + hash(q, 5, n)), yaw: hash(q, 8, n) * 6.28, pitch: (hash(q, 9, n) - 0.5) * 0.9, roll: (hash(q, 10, n) - 0.5) * 0.9, color: CONCRETE });
      else push({ kind: 'scorch', x, y: floorY + 0.012, z, sx: 1 + 1.4 * hash(q, n, 12), sy: 0.01, sz: 1 + 1.4 * hash(q, n, 13), yaw: hash(q, 14, n) * 6.28, pitch: 0, roll: 0, color: SOOT });
    }
  }
  return out;
}
