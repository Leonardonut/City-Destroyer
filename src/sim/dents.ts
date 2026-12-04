/**
 * Holes blown in buildings. A hit takes a ball out of the building round the point where it struck; later hits add more, and the ones
 * that overlap run together into one bigger hole. The renderer cuts the holes out of the walls, the physics cuts them out of the
 * building's solid boxes (so wreckage can fall through them), and `floorLoss` says how much of a floor's footprint they have taken,
 * which decides whether the floors above can still stand.
 */
export interface Dent {
  /** Centre of the ball, in the world. */
  x: number;
  y: number;
  z: number;
  /** Radius (metres). */
  r: number;
  /** Which way the wall it was blown in faced (outward), when it was a rocket's: the bent bars and steel at its edge point this way. */
  n?: { x: number; y: number; z: number };
}

/** Most holes one building keeps; past it the two nearest merge into one. */
export const MAX_DENTS = 14;
/** The biggest a hole grows to by running together with others (metres). */
export const MAX_RADIUS = 9;

/**
 * Adds a hole to a building's list (in place) and returns the hole that now covers it. A hole that mostly lies inside an existing one
 * enlarges that one instead of making another.
 */
export function addDent(list: Dent[], d: Dent): Dent {
  for (const e of list) {
    const gap = Math.hypot(e.x - d.x, e.y - d.y, e.z - d.z);
    if (gap < 0.55 * Math.max(e.r, d.r) + 0.3 * Math.min(e.r, d.r)) {
      // run together: the new one centred between, as big as the two balls together would be if they were the same material
      const wa = e.r * e.r * e.r;
      const wb = d.r * d.r * d.r;
      e.x = (e.x * wa + d.x * wb) / (wa + wb);
      e.y = (e.y * wa + d.y * wb) / (wa + wb);
      e.z = (e.z * wa + d.z * wb) / (wa + wb);
      e.r = Math.min(MAX_RADIUS, Math.cbrt(wa + wb * 0.75) + gap * 0.25);
      return e;
    }
  }
  const fresh = { ...d };
  list.push(fresh);
  if (list.length > MAX_DENTS) {
    // the two nearest become one
    let bi = 0;
    let bj = 1;
    let best = Infinity;
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const gap = Math.hypot(list[i].x - list[j].x, list[i].y - list[j].y, list[i].z - list[j].z) - list[i].r - list[j].r;
        if (gap < best) {
          best = gap;
          bi = i;
          bj = j;
        }
      }
    const [b] = list.splice(bj, 1);
    const a = list[bi];
    const wa = a.r ** 3;
    const wb = b.r ** 3;
    a.x = (a.x * wa + b.x * wb) / (wa + wb);
    a.y = (a.y * wa + b.y * wb) / (wa + wb);
    a.z = (a.z * wa + b.z * wb) / (wa + wb);
    a.r = Math.min(MAX_RADIUS, Math.cbrt(wa + wb));
    return list.includes(fresh) ? fresh : a;
  }
  return fresh;
}

/** Whether a point lies inside any of the holes. */
export function inDent(list: readonly Dent[] | undefined, x: number, y: number, z: number): boolean {
  if (!list) return false;
  for (const e of list) if ((e.x - x) ** 2 + (e.y - y) ** 2 + (e.z - z) ** 2 < e.r * e.r) return true;
  return false;
}

/** An axis-aligned box: low corner and high corner. */
export interface Box {
  x0: number;
  y0: number;
  z0: number;
  x1: number;
  y1: number;
  z1: number;
}

/** What is left of a box when another is taken out of it: up to six boxes round the hole (the box itself if they do not meet). */
export function subtractBox(b: Box, c: Box): Box[] {
  if (c.x0 >= b.x1 || c.x1 <= b.x0 || c.y0 >= b.y1 || c.y1 <= b.y0 || c.z0 >= b.z1 || c.z1 <= b.z0) return [b];
  const out: Box[] = [];
  const x0 = Math.max(b.x0, c.x0);
  const x1 = Math.min(b.x1, c.x1);
  const y0 = Math.max(b.y0, c.y0);
  const y1 = Math.min(b.y1, c.y1);
  const z0 = Math.max(b.z0, c.z0);
  const z1 = Math.min(b.z1, c.z1);
  if (x0 > b.x0) out.push({ ...b, x1: x0 });
  if (x1 < b.x1) out.push({ ...b, x0: x1 });
  if (z0 > b.z0) out.push({ x0, x1, y0: b.y0, y1: b.y1, z0: b.z0, z1: z0 });
  if (z1 < b.z1) out.push({ x0, x1, y0: b.y0, y1: b.y1, z0: z1, z1: b.z1 });
  if (y0 > b.y0) out.push({ x0, x1, y0: b.y0, y1: y0, z0, z1 });
  if (y1 < b.y1) out.push({ x0, x1, y0: y1, y1: b.y1, z0, z1 });
  return out;
}

/** How much of the ball counts as the hole for the physics: the box inside it that fits (a cube a little under the ball's width). */
export const CORE = 0.78;

/**
 * Cuts the holes out of a building's boxes. Each box is given in the building's own frame (`x`, `z` across the building, `y` the
 * world height) and each hole is turned into that frame by `local`. Returns the pieces left, merged where it is cheap to.
 */
export function carve(boxes: Box[], dents: readonly Dent[], local: (d: Dent) => { x: number; z: number }): Box[] {
  let out = boxes;
  for (const d of dents) {
    const p = local(d);
    const h = d.r * CORE;
    const cut = { x0: p.x - h, x1: p.x + h, y0: d.y - h, y1: d.y + h, z0: p.z - h, z1: p.z + h };
    const next: Box[] = [];
    for (const b of out) next.push(...subtractBox(b, cut));
    out = next;
  }
  // slivers thinner than a few centimetres carry nothing
  return out.filter((b) => b.x1 - b.x0 > 0.05 && b.y1 - b.y0 > 0.05 && b.z1 - b.z0 > 0.05);
}

/**
 * The share (0..1) of a floor's footprint that the holes have taken out, at heights between `y0` and `y1`: the floor plan is sampled
 * on a grid of `n` by `n` points over each box (`inside` says which of the building's boxes stand at that height) and a point is lost if a hole
 * reaches it. A floor that has lost half its footprint cannot carry the floors above it.
 */
export function floorLoss(
  boxes: readonly { x: number; z: number; w: number; d: number; y0: number; y1: number; angle: number }[],
  dents: readonly Dent[],
  y0: number,
  y1: number,
  n = 6,
): number {
  const ym = (y0 + y1) / 2;
  let total = 0;
  let lost = 0;
  for (const s of boxes) {
    if (ym < s.y0 || ym > s.y1) continue;
    const ca = Math.cos(s.angle);
    const sa = Math.sin(s.angle);
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        const lx = ((i + 0.5) / n - 0.5) * s.w;
        const lz = ((j + 0.5) / n - 0.5) * s.d;
        const wx = s.x + lx * ca - lz * sa;
        const wz = s.z + lx * sa + lz * ca;
        total++;
        for (const e of dents) {
          // (a hole reaches a point of the floor if the ball, cut at this height, covers it)
          const dy = ym - e.y;
          const rr = e.r * e.r - dy * dy;
          if (rr > 0 && (wx - e.x) ** 2 + (wz - e.z) ** 2 < rr) {
            lost++;
            break;
          }
        }
      }
  }
  return total ? lost / total : 0;
}
