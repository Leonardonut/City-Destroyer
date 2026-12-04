import type { Theme } from '../themes/schema';
import type { City } from './city';
import { distToSegment, pointRectDist } from './geom';
import { makeRng } from './rng';
import { roadWidth } from './roads';
import { Grid } from './spatial';
import type { Prop } from './streetscape';
import { isLand, slopeAt, type Terrain } from './terrain';

/** Side of a ground-fill cell, metres. */
export const CELL = 4;
/** Ground enclosed by roads and plots that is bigger than this many cells is open country, not a gap in the city. */
const MAX_GAP = 520;
/** A gap is filled in pieces this many cells (24 m) on a side. */
const BIN = 6;

export type FillKind = 'park' | 'plaza' | 'parking';

export interface FillCell {
  /** Centre, world. */
  x: number;
  z: number;
  kind: FillKind;
  /** 0..1 to vary the colour a little from cell to cell. */
  shade: number;
}

/** A painted line on a parking lot: centre, length along `angle`. */
export interface FillLine {
  x: number;
  z: number;
  len: number;
  angle: number;
}

export interface Infill {
  /** The lattice the cells sit on is turned by this much (the street grid's own angle). */
  angle: number;
  cells: FillCell[];
  lines: FillLine[];
  /** Trees, benches, planters, fountains, lamps, bins and parked cars, as street props. */
  props: Prop[];
  /** How many separate gaps were filled, by kind. */
  gaps: Record<FillKind, number>;
}

/** The angle the street grid is turned by, from the lots' own orientation (0 for organic layouts). */
function gridAngle(city: City, theme: Theme): number {
  if (theme.roads.style !== 'grid') return 0;
  const votes = new Map<number, number>();
  for (const l of city.lots) {
    if (l.dead) continue;
    // fold to the quarter turn: lots on either axis of the grid agree
    let a = ((l.angle % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
    if (a > Math.PI / 4) a -= Math.PI / 2;
    const k = Math.round(a * 200);
    votes.set(k, (votes.get(k) ?? 0) + 1);
  }
  let best = 0;
  let n = 0;
  for (const [k, v] of votes) if (v > n) [best, n] = [k, v];
  return best / 200;
}

/**
 * Fills the gaps in a city so it never looks empty: ground enclosed by roads and plots (block interiors, corners, the
 * space a road left when it cut a plot in two) becomes a pocket park, a paved plaza or a parking lot, with trees,
 * benches, planters, fountains, lamps and parked cars to suit. Gaps are found on a lattice of 4 m cells aligned with
 * the street grid; a gap that opens out to the countryside is left as it is. Deterministic.
 */
export function generateInfill(terrain: Terrain, city: City, theme: Theme, seed: string | number): Infill {
  const out: Infill = { angle: gridAngle(city, theme), cells: [], lines: [], props: [], gaps: { park: 0, plaza: 0, parking: 0 } };
  const lots = city.lots.filter((l) => !l.dead);
  if (lots.length === 0) return out;
  const { nodes, edges } = city.roads;
  const cosA = Math.cos(out.angle);
  const sinA = Math.sin(out.angle);
  const c = city.center;
  const toWorld = (u: number, v: number): [number, number] => [c.x + u * cosA - v * sinA, c.z + u * sinA + v * cosA];
  const toLocal = (x: number, z: number): [number, number] => [(x - c.x) * cosA + (z - c.z) * sinA, -(x - c.x) * sinA + (z - c.z) * cosA];

  // the lattice covers everything that is built
  let u0 = Infinity;
  let u1 = -Infinity;
  let v0 = Infinity;
  let v1 = -Infinity;
  for (const l of lots) {
    const [u, v] = toLocal(l.x, l.z);
    const r = Math.hypot(l.w, l.d) / 2 + 12;
    u0 = Math.min(u0, u - r);
    u1 = Math.max(u1, u + r);
    v0 = Math.min(v0, v - r);
    v1 = Math.max(v1, v + r);
  }
  const nu = Math.ceil((u1 - u0) / CELL);
  const nv = Math.ceil((v1 - v0) / CELL);
  if (nu * nv > 400000) return out;
  const centre = (i: number, j: number): [number, number] => toWorld(u0 + (i + 0.5) * CELL, v0 + (j + 0.5) * CELL);

  // what is taken: roads and their sidewalks, plots, water, steep ground
  const taken = new Uint8Array(nu * nv);
  const sw = theme.streetscape.sidewalkWidth;
  const cellAt = (u: number, v: number): [number, number] => [Math.floor((u - u0) / CELL), Math.floor((v - v0) / CELL)];
  for (const e of edges) {
    const A = nodes[e.a];
    const B = nodes[e.b];
    const reach = roadWidth(theme.roads, e) / 2 + sw + 0.8;
    const [ua, va] = toLocal(A.x, A.z);
    const [ub, vb] = toLocal(B.x, B.z);
    const [i0, j0] = cellAt(Math.min(ua, ub) - reach, Math.min(va, vb) - reach);
    const [i1, j1] = cellAt(Math.max(ua, ub) + reach, Math.max(va, vb) + reach);
    for (let j = Math.max(0, j0); j <= Math.min(nv - 1, j1); j++)
      for (let i = Math.max(0, i0); i <= Math.min(nu - 1, i1); i++) {
        const [x, z] = centre(i, j);
        if (distToSegment(x, z, A.x, A.z, B.x, B.z) <= reach + CELL * 0.4) taken[j * nu + i] = 1;
      }
  }
  for (const l of lots) {
    const r = Math.hypot(l.w, l.d) / 2 + CELL;
    const [u, v] = toLocal(l.x, l.z);
    const [i0, j0] = cellAt(u - r, v - r);
    const [i1, j1] = cellAt(u + r, v + r);
    for (let j = Math.max(0, j0); j <= Math.min(nv - 1, j1); j++)
      for (let i = Math.max(0, i0); i <= Math.min(nu - 1, i1); i++) {
        const [x, z] = centre(i, j);
        if (pointRectDist(l, x, z) <= CELL * 0.35) taken[j * nu + i] = 1;
      }
  }
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      if (taken[j * nu + i]) continue;
      const [x, z] = centre(i, j);
      if (!isLand(terrain, x, z) || slopeAt(terrain, x, z) > theme.roads.maxSlope * 1.3) taken[j * nu + i] = 1;
    }

  // near a plot: gaps in the countryside far from any building are left alone
  const lotGrid = new Grid<number>(48);
  lots.forEach((l, i) => lotGrid.insert(i, l.x - 30, l.z - 30, l.x + 30, l.z + 30));
  const nearBuilt = (x: number, z: number) => lotGrid.query(x - 1, z - 1, x + 1, z + 1).length > 0;

  // connected free areas
  const seen = new Uint8Array(nu * nv);
  const rng = makeRng(seed, 'infill');
  const radius = Math.max(city.radius, 1);
  const propsFor = (kind: FillKind, comp: number[], gapId: number) => {
    const r = makeRng(seed, `infill-gap-${gapId}`);
    const n = comp.length;
    const pos = (idx: number): [number, number] => centre(idx % nu, Math.floor(idx / nu));
    /** The gap's own cell nearest its centroid (an L-shaped or ring-shaped gap has its centroid outside itself). */
    const middle = (): [number, number] => {
      let sx = 0;
      let sz = 0;
      for (const idx of comp) {
        const [x, z] = pos(idx);
        sx += x;
        sz += z;
      }
      sx /= n;
      sz /= n;
      let best = pos(comp[0]);
      let bestD = Infinity;
      for (const idx of comp) {
        const p = pos(idx);
        const d = Math.hypot(p[0] - sx, p[1] - sz);
        if (d < bestD) [best, bestD] = [p, d];
      }
      return best;
    };
    const push = (k: Prop['kind'], x: number, z: number, angle: number, scale = 1, variant = 0) => out.props.push({ kind: k, x, z, angle, scale, variant, edge: -1 });
    if (kind === 'park') {
      const trees = Math.max(1, Math.round(n / 3));
      for (let k = 0; k < trees; k++) {
        const [x, z] = pos(comp[r.int(0, n - 1)]);
        push('tree', x + r.range(-1.4, 1.4), z + r.range(-1.4, 1.4), 0, r.range(0.7, 1.25), r.int(0, 3));
      }
      for (let k = 0; k < Math.max(0, Math.floor(n / 12)); k++) {
        const [x, z] = pos(comp[r.int(0, n - 1)]);
        push('bench', x, z, out.angle + r.pick([0, Math.PI / 2, Math.PI, -Math.PI / 2]), 1);
      }
      if (n >= 30) {
        const [x, z] = middle();
        push('fountain', x, z, 0, 0.8);
      }
    } else if (kind === 'plaza') {
      for (let k = 0; k < Math.max(1, Math.floor(n / 9)); k++) {
        const [x, z] = pos(comp[r.int(0, n - 1)]);
        push(r.chance(0.6) ? 'planter' : 'bench', x, z, out.angle + r.pick([0, Math.PI / 2, Math.PI, -Math.PI / 2]), 1);
      }
      if (n >= 16) {
        const [x, z] = middle();
        push('fountain', x, z, 0, 1);
      }
      for (let k = 0; k < Math.floor(n / 14); k++) {
        const [x, z] = pos(comp[r.int(0, n - 1)]);
        push('tree', x, z, 0, r.range(0.7, 1), r.int(0, 3));
      }
      if (n >= 10) {
        const [x, z] = pos(comp[r.int(0, n - 1)]);
        push('light', x, z, out.angle, 1);
      }
    } else {
      // parking: rows of bays on the cells the gap covers, with a lamp or two
      const inGap = new Set(comp);
      const taken = (x: number, z: number) => {
        const [u, v] = toLocal(x, z);
        const [i, j] = cellAt(u, v);
        return !inGap.has(j * nu + i);
      };
      let iMin = Infinity, iMax = -Infinity, jMin = Infinity, jMax = -Infinity;
      for (const idx of comp) {
        iMin = Math.min(iMin, idx % nu);
        iMax = Math.max(iMax, idx % nu);
        jMin = Math.min(jMin, Math.floor(idx / nu));
        jMax = Math.max(jMax, Math.floor(idx / nu));
      }
      const uA = u0 + iMin * CELL;
      const uB = u0 + (iMax + 1) * CELL;
      const vA = v0 + jMin * CELL;
      const vB = v0 + (jMax + 1) * CELL;
      const bayW = 2.8;
      const bayL = 5.4;
      let placed = 0;
      // two rows of bays nose to nose, then an aisle, repeating along v
      for (let v = vA + 1; v + bayL < vB; v += bayL * 2 + 5.6)
        for (const row of [0, 1]) {
          const vc = v + bayL / 2 + row * bayL;
          if (vc + bayL / 2 > vB) continue;
          for (let u = uA + 0.9; u + bayW < uB; u += bayW) {
            const uc = u + bayW / 2;
            const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]].map(([a, b]) => toWorld(uc + (a * bayW) / 2, vc + (b * bayL) / 2));
            if (corners.some(([x, z]) => taken(x, z))) continue;
            const [x, z] = toWorld(uc, vc);
            // a painted divider between bays
            const [lx, lz] = toWorld(u, vc);
            out.lines.push({ x: lx, z: lz, len: bayL, angle: out.angle + Math.PI / 2 });
            if (r.chance(0.62)) push('parked', x, z, out.angle + Math.PI / 2 + (row === 0 ? 0 : Math.PI), r.range(0.97, 1.03), r.int(0, 7));
            placed++;
          }
        }
      if (placed === 0) return false;
      for (let k = 0; k < Math.max(1, Math.floor(n / 40)); k++) {
        const [x, z] = pos(comp[r.int(0, n - 1)]);
        push('light', x, z, out.angle, 1);
      }
    }
    return true;
  };

  let gapId = 0;
  for (let start = 0; start < nu * nv; start++) {
    if (taken[start] || seen[start]) continue;
    const comp: number[] = [];
    let open = false; // reaches the edge of the lattice or countryside
    for (const stack = [start]; stack.length; ) {
      const idx = stack.pop()!;
      if (seen[idx] || taken[idx]) continue;
      seen[idx] = 1;
      comp.push(idx);
      const i = idx % nu;
      const j = Math.floor(idx / nu);
      if (i === 0 || j === 0 || i === nu - 1 || j === nv - 1) open = true;
      if (comp.length > MAX_GAP) open = true;
      if (i > 0) stack.push(idx - 1);
      if (i < nu - 1) stack.push(idx + 1);
      if (j > 0) stack.push(idx - nu);
      if (j < nv - 1) stack.push(idx + nu);
    }
    if (open || comp.length > MAX_GAP) continue;
    const [cx, cz] = centre(comp[0] % nu, Math.floor(comp[0] / nu));
    if (!nearBuilt(cx, cz)) continue;

    // a long gap (the strip down the middle of a block) is worked in pieces about 24 m long, so a parking lot, a plaza and a
    // pocket park can follow one another along it
    const bins = new Map<number, number[]>();
    for (const idx of comp) {
      const key = Math.floor((idx % nu) / BIN) + 4096 * Math.floor(Math.floor(idx / nu) / BIN);
      (bins.get(key) ?? bins.set(key, []).get(key)!).push(idx);
    }
    for (const piece of bins.values()) {
      const [px, pz] = centre(piece[0] % nu, Math.floor(piece[0] / nu));
      // what kind of ground: big boxy pieces make parking or plazas, the rest parks; plazas cluster in the middle of town
      let iMin = Infinity, iMax = -Infinity, jMin = Infinity, jMax = -Infinity;
      for (const idx of piece) {
        iMin = Math.min(iMin, idx % nu);
        iMax = Math.max(iMax, idx % nu);
        jMin = Math.min(jMin, Math.floor(idx / nu));
        jMax = Math.max(jMax, Math.floor(idx / nu));
      }
      const w = iMax - iMin + 1;
      const h = jMax - jMin + 1;
      const boxy = piece.length / (w * h) > 0.7 && Math.min(w, h) >= 3;
      const central = Math.hypot(px - c.x, pz - c.z) < radius * 0.5;
      const roll = rng.next();
      let kind: FillKind = 'park';
      if (piece.length >= 6 && boxy) kind = roll < (central ? 0.34 : 0.42) ? 'parking' : roll < (central ? 0.85 : 0.72) ? 'plaza' : 'park';
      else if (piece.length >= 4) kind = roll < (central ? 0.42 : 0.22) ? 'plaza' : 'park';
      const id = gapId++;
      if (!propsFor(kind, piece, id)) {
        kind = 'park'; // too awkward a shape for bays
        propsFor(kind, piece, id);
      }
      out.gaps[kind]++;
      const r2 = makeRng(seed, `infill-shade-${id}`);
      for (const idx of piece) {
        const [x, z] = centre(idx % nu, Math.floor(idx / nu));
        out.cells.push({ x, z, kind, shade: kind === 'plaza' ? ((idx % nu) + Math.floor(idx / nu)) % 2 : r2.next() });
      }
      if (kind === 'park' && piece.length < 4) {
        // a tiny gap still gets a tree
        const [x, z] = centre(piece[0] % nu, Math.floor(piece[0] / nu));
        out.props.push({ kind: 'tree', x, z, angle: 0, scale: 0.8, variant: id % 4, edge: -1 });
      }
    }
  }
  return out;
}
