import type { Rng } from './rng';

export type V3 = [number, number, number];

/** A convex piece of a broken volume: the faces are loops of corners, counter-clockwise seen from outside. */
export interface Shard {
  faces: V3[][];
  volume: number;
  centroid: V3;
  min: V3;
  max: V3;
}

const EPS = 1e-7;

const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const lerp = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** The faces of a box centred on the origin (counter-clockwise seen from outside). */
function boxFaces(w: number, h: number, d: number): V3[][] {
  const x = w / 2;
  const y = h / 2;
  const z = d / 2;
  return [
    [[x, -y, -z], [x, y, -z], [x, y, z], [x, -y, z]],
    [[-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z]],
    [[-x, y, -z], [-x, y, z], [x, y, z], [x, y, -z]],
    [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z]],
    [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]],
    [[-x, -y, -z], [-x, y, -z], [x, y, -z], [x, -y, -z]],
  ];
}

/**
 * Cuts a convex solid with a plane and keeps the side where `n . p <= d`; the cut is closed with a new face. Returns null when
 * nothing is left. (Sutherland-Hodgman on every face, then the cut edges are joined into the cap.)
 */
function clip(faces: V3[][], n: V3, d: number): V3[][] | null {
  const out: V3[][] = [];
  const cut: V3[] = [];
  let any = false;
  for (const f of faces) {
    const poly: V3[] = [];
    for (let i = 0; i < f.length; i++) {
      const a = f[i];
      const b = f[(i + 1) % f.length];
      const sa = dot(n, a) - d;
      const sb = dot(n, b) - d;
      const ain = sa <= EPS;
      const bin = sb <= EPS;
      if (ain) poly.push(a);
      if (ain !== bin && Math.abs(sa) > EPS && Math.abs(sb) > EPS) poly.push(lerp(a, b, sa / (sa - sb)));
    }
    if (poly.length >= 3) {
      out.push(poly);
      any = true;
    }
    for (const p of poly) if (Math.abs(dot(n, p) - d) <= 10 * EPS) cut.push(p);
  }
  if (!any) return null;
  if (cut.length < 3) return out;
  // the cap: the cut points without repeats, ordered round their middle, wound so it faces along +n
  const pts: V3[] = [];
  for (const p of cut) if (!pts.some((q) => Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]) + Math.abs(q[2] - p[2]) < 1e-6)) pts.push(p);
  if (pts.length < 3) return out;
  const c: V3 = [0, 0, 0];
  for (const p of pts) {
    c[0] += p[0] / pts.length;
    c[1] += p[1] / pts.length;
    c[2] += p[2] / pts.length;
  }
  const u = sub(pts[0], c);
  const ul = Math.hypot(...u) || 1;
  const ux: V3 = [u[0] / ul, u[1] / ul, u[2] / ul];
  const uy = cross(n, ux);
  pts.sort((p, q) => Math.atan2(dot(sub(p, c), uy), dot(sub(p, c), ux)) - Math.atan2(dot(sub(q, c), uy), dot(sub(q, c), ux)));
  out.push(pts);
  return out;
}

/** Volume, centroid and bounds of a convex solid from its faces. */
function measure(faces: V3[][]): Shard {
  let volume = 0;
  const cx = [0, 0, 0];
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (const f of faces) {
    for (const p of f)
      for (let k = 0; k < 3; k++) {
        if (p[k] < min[k]) min[k] = p[k];
        if (p[k] > max[k]) max[k] = p[k];
      }
    for (let i = 1; i + 1 < f.length; i++) {
      const a = f[0];
      const b = f[i];
      const c = f[i + 1];
      const v = dot(a, cross(b, c)) / 6;
      volume += v;
      for (let k = 0; k < 3; k++) cx[k] += (v * (a[k] + b[k] + c[k])) / 4;
    }
  }
  const centroid: V3 = volume > 1e-12 ? [cx[0] / volume, cx[1] / volume, cx[2] / volume] : [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  return { faces, volume: Math.abs(volume), centroid, min, max };
}

/**
 * Breaks a box (centred on the origin, `w` x `h` x `d`) into the cells of the Voronoi diagram of `sites`: every cell is the part of
 * the box closer to its site than to any other, so the cells fit together with no gaps and the cracks run along the planes half way
 * between neighbouring sites, like a real fracture (not a grid). Sites must be distinct and are not all required to lie in the box.
 */
export function voronoiFracture(size: { w: number; h: number; d: number }, sites: readonly V3[]): Shard[] {
  const out: Shard[] = [];
  const total = size.w * size.h * size.d;
  for (let i = 0; i < sites.length; i++) {
    let faces: V3[][] | null = boxFaces(size.w, size.h, size.d);
    for (let j = 0; j < sites.length && faces; j++) {
      if (j === i) continue;
      const dir = sub(sites[j], sites[i]);
      const len = Math.hypot(...dir);
      if (len < 1e-9) continue;
      const n: V3 = [dir[0] / len, dir[1] / len, dir[2] / len];
      const mid: V3 = [(sites[i][0] + sites[j][0]) / 2, (sites[i][1] + sites[j][1]) / 2, (sites[i][2] + sites[j][2]) / 2];
      faces = clip(faces, n, dot(n, mid));
    }
    if (!faces) continue;
    const s = measure(faces);
    if (s.volume > total * 1e-5) out.push(s);
  }
  return out;
}

/**
 * Where to put the break points of a box: spread out, but crowded round `focus` (where something hit) so the cells there are small
 * and the ones further away big. That gives a few large pieces, more medium ones and many small ones.
 */
export function scatterSites(rng: Rng, size: { w: number; h: number; d: number }, count: number, focus?: V3 | null): V3[] {
  const sites: V3[] = [];
  const volume = size.w * size.h * size.d;
  const reach = 0.45 * Math.max(size.w, size.h, size.d);
  let apart = 0.55 * Math.cbrt(volume / Math.max(1, count)) * 0.6;
  for (let tries = 0; sites.length < count && tries < count * 60; tries++) {
    if (tries > 0 && tries % (count * 20) === 0) apart *= 0.6; // (a crowded box relaxes its spacing rather than giving up)
    const p: V3 = [(rng.next() - 0.5) * size.w * 0.96, (rng.next() - 0.5) * size.h * 0.96, (rng.next() - 0.5) * size.d * 0.96];
    if (focus) {
      const dist = Math.hypot(p[0] - focus[0], p[1] - focus[1], p[2] - focus[2]);
      if (rng.next() > 0.2 + 0.8 * Math.exp(-((dist / reach) ** 2))) continue;
    }
    if (sites.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < apart)) continue;
    sites.push(p);
  }
  return sites;
}

/**
 * The biggest box (aligned with the axes, in the proportions of the shard's bounds, centred on its centroid) that fits inside the
 * shard. The cells of a fracture never overlap each other, so neither do the boxes inscribed in them: pieces of physics made from
 * them start clear of each other, where boxes round the cells would start inside each other and be thrown apart.
 */
export function inscribedBox(s: Shard): { x: number; y: number; z: number; hx: number; hy: number; hz: number } {
  const planes: { n: V3; a: V3; d: number }[] = [];
  for (const f of s.faces) {
    const nrm = cross(sub(f[1], f[0]), sub(f[2], f[0]));
    const l = Math.hypot(nrm[0], nrm[1], nrm[2]);
    if (l < 1e-12) continue;
    const n: V3 = [nrm[0] / l, nrm[1] / l, nrm[2] / l];
    planes.push({ n, a: [Math.abs(n[0]), Math.abs(n[1]), Math.abs(n[2])], d: dot(n, f[0]) });
  }
  const bound: V3 = [(s.max[0] - s.min[0]) / 2, (s.max[1] - s.min[1]) / 2, (s.max[2] - s.min[2]) / 2];
  /** The biggest box centred at `c` (starting in the proportions of the bounds, then growing a side at a time). */
  const fit = (c: V3): V3 => {
    const room = planes.map((p) => p.d - dot(p.n, c));
    if (room.some((r) => r < 0)) return [0, 0, 0];
    const h: V3 = [bound[0], bound[1], bound[2]];
    let k = 1;
    planes.forEach((p, i) => {
      const reach = p.a[0] * h[0] + p.a[1] * h[1] + p.a[2] * h[2];
      if (reach > 1e-9) k = Math.min(k, room[i] / reach);
    });
    h[0] *= k;
    h[1] *= k;
    h[2] *= k;
    for (let pass = 0; pass < 3; pass++)
      for (let j = 0; j < 3; j++) {
        let best = bound[j];
        planes.forEach((p, i) => {
          if (p.a[j] < 1e-6) return;
          best = Math.min(best, (room[i] - (p.a[0] * h[0] + p.a[1] * h[1] + p.a[2] * h[2] - p.a[j] * h[j])) / p.a[j]);
        });
        h[j] = Math.max(h[j], best);
      }
    return h;
  };
  const vol = (h: V3) => h[0] * h[1] * h[2];
  let c: V3 = [s.centroid[0], s.centroid[1], s.centroid[2]];
  let h = fit(c);
  // let the box slide about inside the cell to find more room (a cell is rarely deepest at its centroid)
  for (let step = Math.min(...bound) * 0.5; step > Math.min(...bound) * 0.02; step *= 0.6)
    for (let pass = 0; pass < 3; pass++)
      for (let j = 0; j < 3; j++)
        for (const dir of [-1, 1]) {
          const t: V3 = [c[0], c[1], c[2]];
          t[j] += dir * step;
          const g = fit(t);
          if (vol(g) > vol(h)) {
            c = t;
            h = g;
          }
        }
  return { x: c[0], y: c[1], z: c[2], hx: Math.max(0.02, h[0]), hy: Math.max(0.02, h[1]), hz: Math.max(0.02, h[2]) };
}

/** A shard scaled and moved so that its bounds are exactly the unit cube centred on the origin (to be stretched to any box). */
export function unitShard(s: Shard): Shard {
  const c: V3 = [(s.min[0] + s.max[0]) / 2, (s.min[1] + s.max[1]) / 2, (s.min[2] + s.max[2]) / 2];
  const k: V3 = [1 / Math.max(1e-6, s.max[0] - s.min[0]), 1 / Math.max(1e-6, s.max[1] - s.min[1]), 1 / Math.max(1e-6, s.max[2] - s.min[2])];
  const faces = s.faces.map((f) => f.map((p): V3 => [(p[0] - c[0]) * k[0], (p[1] - c[1]) * k[1], (p[2] - c[2]) * k[2]]));
  return measure(faces);
}

/** Flat-shaded triangles for drawing a shard: corner positions and one normal per corner (the face's). */
export function triangulate(s: Shard): { position: number[]; normal: number[] } {
  const position: number[] = [];
  const normal: number[] = [];
  for (const f of s.faces) {
    const nrm = cross(sub(f[1], f[0]), sub(f[2], f[0]));
    const l = Math.hypot(...nrm) || 1;
    for (let i = 1; i + 1 < f.length; i++)
      for (const p of [f[0], f[i], f[i + 1]]) {
        position.push(p[0], p[1], p[2]);
        normal.push(nrm[0] / l, nrm[1] / l, nrm[2] / l);
      }
  }
  return { position, normal };
}

/** The kinds of jagged piece the renderer keeps a set of shapes for. */
export type ShardKind = 'chunk' | 'plate' | 'chip' | 'glass';

/**
 * A set of `n` different jagged shapes of a kind, each fitted to the unit cube: lumps of concrete (`chunk`), broken floor plates
 * (`plate`: flat, with a ragged outline), small wedges (`chip`) and thin splinters of glass (`glass`). Made by fracturing a box and
 * keeping cells of a sensible size, so they are the same every time for the same `seed`.
 */
export function shardPool(kind: ShardKind, n: number, rng: Rng): Shard[] {
  const box = kind === 'plate' ? { w: 1, h: 0.2, d: 1 } : kind === 'glass' ? { w: 1, h: 0.05, d: 1 } : { w: 1, h: 1, d: 1 };
  const flat = kind === 'plate' || kind === 'glass';
  const out: Shard[] = [];
  for (let guard = 0; out.length < n && guard < n * 40; guard++) {
    const count = kind === 'chip' ? rng.int(3, 5) : flat ? rng.int(4, 8) : rng.int(5, 9);
    const sites = scatterSites(rng, box, count).map((p): V3 => (flat ? [p[0], 0, p[2]] : p));
    const cells = voronoiFracture(box, sites).filter((c) => {
      const share = c.volume / (box.w * box.h * box.d);
      const faces = c.faces.length;
      return flat ? share > 0.05 && share < 0.4 && faces >= 6 : kind === 'chip' ? share > 0.1 && share < 0.45 : share > 0.1 && share < 0.4 && faces >= 6;
    });
    if (cells.length === 0) continue;
    out.push(unitShard(cells[rng.int(0, cells.length - 1)]));
  }
  // (a box is always a fallback, so a pool is never short)
  while (out.length < n) out.push(unitShard(measure(boxFaces(1, 1, 1))));
  return out;
}
