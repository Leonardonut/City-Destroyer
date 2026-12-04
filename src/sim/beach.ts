import type { Theme } from '../themes/schema';
import type { City } from './city';
import { distToSegment, pointRectDist } from './geom';
import { makeRng } from './rng';
import { roadWidth } from './roads';
import { Grid } from './spatial';
import type { Prop } from './streetscape';
import { heightAt, type Terrain } from './terrain';

export interface Beach {
  /** Palm trees, umbrellas, towels, sunbathers, waders, lifeguard towers and volleyball nets, as street props. */
  props: Prop[];
  /** How many separate beaches there are (stretches of sand by the water big enough to be worth it). */
  zones: number;
  /** Sand cells that belong to a beach. */
  cells: number;
}

/** The sand: from the waterline up to the beach line the terrain is coloured sand from. */
const SAND_TOP = 0.03;
/** A stretch of sand smaller than this many vertices (16 m² each) is just a shore, not a beach. */
const MIN_BEACH = 24;

/**
 * Turns the sand along the water into beaches: rows of palms at the back, umbrellas with towels and sunbathers nearer
 * the sea, people wading in the shallows, lifeguard towers along the longer beaches and the odd volleyball court.
 * Stays clear of roads and plots. Deterministic.
 */
export function generateBeach(terrain: Terrain, city: City, theme: Theme, seed: string | number): Beach {
  const out: Beach = { props: [], zones: 0, cells: 0 };
  const n = terrain.cells + 1;
  const { heights, waterLevel, cellSize } = terrain;
  const top = waterLevel + SAND_TOP * terrain.maxHeight;
  const toWorld = (i: number, j: number): [number, number] => [(i - terrain.cells / 2) * cellSize, (j - terrain.cells / 2) * cellSize];
  const wet = (k: number) => heights[k] < waterLevel;

  // sand vertices, and how far each is from the water (in vertices)
  const sand = new Uint8Array(n * n);
  const dist = new Int16Array(n * n).fill(-1);
  const queue: number[] = [];
  for (let j = 1; j < n - 1; j++)
    for (let i = 1; i < n - 1; i++) {
      const k = j * n + i;
      const h = heights[k];
      if (h >= waterLevel && h < top) sand[k] = 1;
      else if (wet(k) && [k - 1, k + 1, k - n, k + n].some((m) => !wet(m))) {
        dist[k] = 0; // the water's edge: the wet side of the shoreline
        queue.push(k);
      }
    }
  for (let head = 0; head < queue.length; head++) {
    const k = queue[head];
    if (dist[k] >= 8) continue;
    for (const m of [k - 1, k + 1, k - n, k + n]) if (dist[m] < 0 && !wet(m)) (dist[m] = dist[k] + 1), queue.push(m);
  }

  // keep clear of roads and plots (and their sidewalks)
  const { nodes, edges } = city.roads;
  const lots = city.lots.filter((l) => !l.dead);
  const lotGrid = new Grid<number>(48);
  lots.forEach((l, i) => lotGrid.insert(i, l.x - 40, l.z - 40, l.x + 40, l.z + 40));
  const edgeGrid = new Grid<number>(96);
  edges.forEach((e, i) => {
    const A = nodes[e.a];
    const B = nodes[e.b];
    edgeGrid.insert(i, Math.min(A.x, B.x) - 20, Math.min(A.z, B.z) - 20, Math.max(A.x, B.x) + 20, Math.max(A.z, B.z) + 20);
  });
  const blocked = (x: number, z: number, margin: number): boolean => {
    for (const i of lotGrid.query(x, z, x, z)) if (pointRectDist(lots[i], x, z) < margin) return true;
    for (const i of edgeGrid.query(x, z, x, z)) {
      const e = edges[i];
      if (distToSegment(x, z, nodes[e.a].x, nodes[e.a].z, nodes[e.b].x, nodes[e.b].z) < roadWidth(theme.roads, e) / 2 + theme.streetscape.sidewalkWidth + margin) return true;
    }
    return false;
  };

  // beaches: connected sand near the water
  const seen = new Uint8Array(n * n);
  // spacing is per kind: palms keep apart from palms, lifeguard towers from towers, but a towel goes right next to an umbrella
  const placed = new Map<string, Grid<number>>();
  const byKind = (kind: string) => placed.get(kind) ?? placed.set(kind, new Grid<number>(16)).get(kind)!;
  const fits = (kind: string, x: number, z: number, gap: number) =>
    byKind(kind).query(x - gap, z - gap, x + gap, z + gap).every((i) => Math.hypot(out.props[i].x - x, out.props[i].z - z) >= gap);
  const push = (kind: Prop['kind'], x: number, z: number, angle: number, scale: number, variant: number, gap = 0): boolean => {
    if (gap > 0 && !fits(kind, x, z, gap)) return false;
    byKind(kind).insert(out.props.length, x, z, x, z);
    out.props.push({ kind, x, z, angle, scale, variant, edge: -1 });
    return true;
  };
  const dry = (x: number, z: number) => heightAt(terrain, x, z) >= waterLevel + 0.06;

  for (let start = 0; start < n * n; start++) {
    if (!sand[start] || seen[start] || dist[start] < 0 || dist[start] > 8) continue;
    const comp: number[] = [];
    for (const stack = [start]; stack.length; ) {
      const k = stack.pop()!;
      if (seen[k] || !sand[k]) continue;
      seen[k] = 1;
      comp.push(k);
      const i = k % n;
      const j = Math.floor(k / n);
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) if ((di || dj) && i + di > 0 && j + dj > 0 && i + di < n - 1 && j + dj < n - 1) stack.push(k + dj * n + di);
    }
    // the part of it that is actually by the water and free of the city
    const cells = comp.filter((k) => dist[k] >= 0 && dist[k] <= 8).filter((k) => {
      const [x, z] = toWorld(k % n, Math.floor(k / n));
      return !blocked(x, z, 6);
    });
    if (cells.length < MIN_BEACH) continue;
    out.zones++;
    out.cells += cells.length;
    const r = makeRng(seed, `beach-${start}`);
    const pos = (k: number): [number, number] => {
      const [x, z] = toWorld(k % n, Math.floor(k / n));
      return [x + r.range(-cellSize / 2, cellSize / 2), z + r.range(-cellSize / 2, cellSize / 2)];
    };
    const toSea = (x: number, z: number): number => {
      // the direction of the water: downhill, from the height gradient
      const gx = heightAt(terrain, x + 3, z) - heightAt(terrain, x - 3, z);
      const gz = heightAt(terrain, x, z + 3) - heightAt(terrain, x, z - 3);
      return Math.atan2(-gz, -gx);
    };
    const back = cells.filter((k) => dist[k] >= 4);
    const front = cells.filter((k) => dist[k] >= 1 && dist[k] <= 3);
    const density = 1;

    // palms along the back of the beach
    for (const k of back) {
      if (!r.chance(0.22 * density)) continue;
      const [x, z] = pos(k);
      if (!blocked(x, z, 4) && dry(x, z)) push('palm', x, z, r.range(0, Math.PI * 2), r.range(0.85, 1.25), r.int(0, 3), 5);
    }
    // umbrella, towels and sunbathers in the middle
    const clusters = Math.min(90, Math.round((front.length * density) / 3));
    for (let c = 0; c < clusters && front.length; c++) {
      const [x, z] = pos(front[r.int(0, front.length - 1)]);
      if (blocked(x, z, 4) || !dry(x, z) || !fits('umbrella', x, z, 8)) continue;
      const sea = toSea(x, z);
      push('umbrella', x, z, sea, r.range(0.9, 1.15), r.int(0, 20), 8);
      const people = r.int(1, 3);
      for (let p = 0; p < people; p++) {
        const a = sea + Math.PI / 2 + (p - (people - 1) / 2) * 0.95;
        const tx = x + Math.cos(a) * 1.8 + Math.cos(sea) * 0.5;
        const tz = z + Math.sin(a) * 1.8 + Math.sin(sea) * 0.5;
        if (!dry(tx, tz)) continue; // that spot is underwater
        push('towel', tx, tz, sea + Math.PI / 2, 1, r.int(0, 20));
        if (r.chance(0.8)) push('sunbather', tx, tz, sea + Math.PI / 2, r.range(0.95, 1.05), r.int(0, 60));
      }
    }
    // people wading and swimming in the shallows
    const shore = comp.filter((k) => dist[k] === 1 || dist[k] === 2);
    const waders = Math.min(45, Math.round((shore.length * density) / 8));
    for (let w = 0; w < waders; w++) {
      const k = shore[r.int(0, shore.length - 1)];
      const [x, z] = pos(k);
      // step out into the water: along the way to the sea, a few metres
      const sea = toSea(x, z);
      const d = r.range(4, 9);
      const wx = x + Math.cos(sea) * d;
      const wz = z + Math.sin(sea) * d;
      const depth = waterLevel - heightAt(terrain, wx, wz);
      if (depth > 0.05 && depth < 0.9) push('bather', wx, wz, sea + r.range(-1, 1), r.range(0.9, 1.05), r.int(0, 60), 3);
    }
    // lifeguard towers along the longer beaches, and volleyball on the big ones
    if (cells.length >= 60) {
      const towers = Math.min(4, Math.floor(cells.length / 60));
      for (let t = 0; t < towers; t++) {
        const k = front[r.int(0, Math.max(0, front.length - 1))];
        if (k === undefined) break;
        const [x, z] = pos(k);
        if (!blocked(x, z, 5) && dry(x, z)) push('lifeguard', x, z, toSea(x, z), 1, 0, 45);
      }
    }
    if (cells.length >= 90) {
      const k = back[r.int(0, Math.max(0, back.length - 1))];
      if (k !== undefined) {
        const [x, z] = pos(k);
        if (!blocked(x, z, 6) && dry(x, z)) push('volleyball', x, z, toSea(x, z) + Math.PI / 2, 1, 0, 20);
      }
    }
  }
  return out;
}
