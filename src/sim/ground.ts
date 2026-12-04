import type { City } from './city';
import { CELL, type Infill } from './infill';
import { roadWidth } from './roads';
import { junctionRadius } from './streetscape';
import { heightAt, type Terrain } from './terrain';
import type { Theme } from '../themes/schema';

/** How far each paved surface is raised above the bare terrain when drawn (the renderer and Ground share these). */
export const SURFACE = { road: 0.3, avenue: 0.06, sidewalk: 0.5, plot: 0.35, infill: 0.32 } as const;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * The height of whatever surface is under a point: the terrain, plus the thickness of the road, kerb, sidewalk or paved
 * gap drawn over it. Everything that stands or moves outdoors (streetlights, benches, parked cars, walkers, drivers) is set
 * down at `y(x, z)`, so nothing floats above the pavement or sinks into it, and a walker stepping off the kerb is lowered
 * smoothly rather than popping.
 */
export class Ground {
  private readonly cell = 48;
  private readonly grid = new Map<number, number[]>();
  private readonly half: number[];
  private readonly pad: number[];
  private readonly len: number[];
  /** Each road's start point, its direction, and its squared length, laid end to end (for `lift`). */
  private readonly line: Float64Array;
  private readonly sidewalk: number;
  private readonly fill = new Set<number>();
  private readonly cos: number;
  private readonly sin: number;
  private uRef = 0;
  private vRef = 0;

  constructor(
    readonly terrain: Terrain,
    private readonly city: City,
    theme: Theme,
    infill?: Infill,
  ) {
    const { nodes, edges } = city.roads;
    this.sidewalk = theme.streetscape.sidewalkWidth;
    this.half = edges.map((e) => roadWidth(theme.roads, e) / 2);
    this.pad = junctionRadius(city, theme);
    this.len = edges.map((e) => Math.hypot(nodes[e.b].x - nodes[e.a].x, nodes[e.b].z - nodes[e.a].z));
    this.line = new Float64Array(edges.length * 5);
    edges.forEach((e, i) => {
      const A = nodes[e.a];
      const B = nodes[e.b];
      this.line.set([A.x, A.z, B.x - A.x, B.z - A.z, (B.x - A.x) ** 2 + (B.z - A.z) ** 2], i * 5);
    });
    const reach = Math.max(...this.half, 0) + this.sidewalk + 2;
    edges.forEach((e, i) => {
      const A = nodes[e.a];
      const B = nodes[e.b];
      const c = this.cell;
      for (let gx = Math.floor((Math.min(A.x, B.x) - reach) / c); gx <= Math.floor((Math.max(A.x, B.x) + reach) / c); gx++)
        for (let gz = Math.floor((Math.min(A.z, B.z) - reach) / c); gz <= Math.floor((Math.max(A.z, B.z) + reach) / c); gz++) {
          const k = gx * 100003 + gz;
          const list = this.grid.get(k);
          if (list) list.push(i);
          else this.grid.set(k, [i]);
        }
    });
    this.cos = Math.cos(infill?.angle ?? 0);
    this.sin = Math.sin(infill?.angle ?? 0);
    if (infill && infill.cells.length > 0) {
      const [u, v] = this.lattice(infill.cells[0].x, infill.cells[0].z);
      this.uRef = u;
      this.vRef = v;
      for (const c of infill.cells) this.fill.add(this.key(...this.lattice(c.x, c.z)));
    }
  }

  private lattice(x: number, z: number): [number, number] {
    return [x * this.cos + z * this.sin, -x * this.sin + z * this.cos];
  }

  private key(u: number, v: number): number {
    return Math.round((u - this.uRef) / CELL) * 100003 + Math.round((v - this.vRef) / CELL);
  }

  /** The thickness of the paving at (x, z): 0 on bare ground. */
  lift(x: number, z: number): number {
    const { edges } = this.city.roads;
    const line = this.line;
    let lift = 0;
    const list = this.grid.get(Math.floor(x / this.cell) * 100003 + Math.floor(z / this.cell));
    if (list)
      for (const i of list) {
        const o = i * 5;
        const dx = line[o + 2];
        const dz = line[o + 3];
        const L2 = line[o + 4];
        const s = L2 > 0 ? Math.min(1, Math.max(0, ((x - line[o]) * dx + (z - line[o + 1]) * dz) / L2)) : 0;
        const px = x - (line[o] + dx * s);
        const pz = z - (line[o + 1] + dz * s);
        const hw = this.half[i];
        const reach = hw + this.sidewalk + 0.6;
        const d2 = px * px + pz * pz;
        if (d2 > reach * reach) continue;
        const d = Math.sqrt(d2);
        const e = edges[i];
        const road = (SURFACE.road + (e.main ? SURFACE.avenue : 0)) * (1 - smooth(hw - 0.4, hw + 0.4, d));
        // the sidewalk runs between the junction pads, and is a band beside the road
        const along = s * this.len[i];
        const inside = smooth(this.pad[e.a] - 0.3, this.pad[e.a] + 0.9, along) * smooth(this.pad[e.b] - 0.3, this.pad[e.b] + 0.9, this.len[i] - along);
        const band = smooth(hw - 0.4, hw + 0.4, d) * (1 - smooth(hw + this.sidewalk - 0.2, hw + this.sidewalk + 0.6, d));
        lift = Math.max(lift, road, SURFACE.sidewalk * band * inside);
      }
    if (lift < SURFACE.infill && this.fill.size > 0 && this.fill.has(this.key(...this.lattice(x, z)))) lift = SURFACE.infill;
    return lift;
  }

  /** True on the roadway itself (clear of its kerb): where people walking are not meant to be nudged to. */
  onRoad(x: number, z: number): boolean {
    const { nodes, edges } = this.city.roads;
    const list = this.grid.get(Math.floor(x / this.cell) * 100003 + Math.floor(z / this.cell));
    if (!list) return false;
    for (const i of list) {
      const e = edges[i];
      const A = nodes[e.a];
      const B = nodes[e.b];
      const dx = B.x - A.x;
      const dz = B.z - A.z;
      const L2 = dx * dx + dz * dz;
      const s = L2 > 0 ? Math.min(1, Math.max(0, ((x - A.x) * dx + (z - A.z) * dz) / L2)) : 0;
      if (Math.hypot(x - (A.x + dx * s), z - (A.z + dz * s)) < this.half[i] - 0.4) return true;
    }
    return false;
  }

  /** Terrain height plus the paving on it. */
  y(x: number, z: number): number {
    return heightAt(this.terrain, x, z) + this.lift(x, z);
  }
}
