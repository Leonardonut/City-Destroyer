import { describe, expect, it } from 'vitest';
import { inscribedBox, scatterSites, shardPool, triangulate, unitShard, voronoiFracture, type Shard, type V3 } from './fracture';
import { makeRng } from './rng';

const BOX = { w: 12, h: 3.4, d: 9 };

/** Every corner of a convex shard lies on the inner side of every one of its faces. */
function isConvex(s: Shard): boolean {
  for (const f of s.faces) {
    const a = f[0];
    const b = f[1];
    const c = f[2];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(n[0], n[1], n[2]);
    if (l < 1e-12) continue;
    for (const g of s.faces) for (const p of g) if ((n[0] * (p[0] - a[0]) + n[1] * (p[1] - a[1]) + n[2] * (p[2] - a[2])) / l > 1e-5) return false;
  }
  return true;
}

describe('voronoi fracture', () => {
  const make = (count: number, seed = 'a', focus: V3 | null = null) => {
    const sites = scatterSites(makeRng(seed, 'sites'), BOX, count, focus);
    return { sites, cells: voronoiFracture(BOX, sites) };
  };

  it('splits a box into convex cells that fill it exactly, with no gaps and no overlap', () => {
    for (const count of [2, 5, 12, 25]) {
      const { sites, cells } = make(count, `fill${count}`);
      expect(sites.length).toBe(count);
      expect(cells.length).toBe(count);
      const total = cells.reduce((t, c) => t + c.volume, 0);
      expect(total).toBeCloseTo(BOX.w * BOX.h * BOX.d, 3);
      for (const c of cells) {
        expect(isConvex(c)).toBe(true);
        for (let k = 0; k < 3; k++) {
          expect(c.min[k]).toBeGreaterThanOrEqual(-[BOX.w, BOX.h, BOX.d][k] / 2 - 1e-6);
          expect(c.max[k]).toBeLessThanOrEqual([BOX.w, BOX.h, BOX.d][k] / 2 + 1e-6);
        }
      }
    }
  });

  it('is the same every time for the same seed, and different for another', () => {
    const a = make(10, 'x');
    const b = make(10, 'x');
    const c = make(10, 'y');
    expect(a.cells.map((s) => s.volume)).toEqual(b.cells.map((s) => s.volume));
    expect(a.cells.map((s) => s.volume)).not.toEqual(c.cells.map((s) => s.volume));
  });

  it('breaks irregularly: pieces differ in size and have slanted cracks, not just axis-aligned faces', () => {
    const { cells } = make(14, 'jag');
    const vols = cells.map((c) => c.volume).sort((p, q) => p - q);
    expect(vols[vols.length - 1] / vols[0]).toBeGreaterThan(3);
    const slanted = cells.filter((c) => c.faces.some((f) => {
      const [a, b, d] = f;
      const n = [(b[1] - a[1]) * (d[2] - a[2]) - (b[2] - a[2]) * (d[1] - a[1]), (b[2] - a[2]) * (d[0] - a[0]) - (b[0] - a[0]) * (d[2] - a[2]), (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0])];
      const l = Math.hypot(n[0], n[1], n[2]) || 1;
      return Math.max(Math.abs(n[0]), Math.abs(n[1]), Math.abs(n[2])) / l < 0.9;
    }));
    expect(slanted.length).toBeGreaterThan(cells.length / 2);
  });

  it('crowds small cells round the point that was hit and leaves big ones away from it', () => {
    const focus: V3 = [-4, 0, 0];
    let near = 0;
    let nearN = 0;
    let far = 0;
    let farN = 0;
    for (let i = 0; i < 12; i++) {
      const { cells } = make(18, `hit${i}`, focus);
      for (const c of cells) {
        if (Math.hypot(c.centroid[0] - focus[0], c.centroid[1], c.centroid[2]) < 3.5) {
          near += c.volume;
          nearN++;
        } else {
          far += c.volume;
          farN++;
        }
      }
    }
    expect(nearN).toBeGreaterThan(0);
    expect(farN).toBeGreaterThan(0);
    expect(near / nearN).toBeLessThan(far / farN);
  });
});

describe('boxes for the physics', () => {
  it('a box inscribed in each cell lies inside it, so the boxes of a fracture never overlap or start inside each other', () => {
    for (let seed = 0; seed < 8; seed++) {
      const cells = voronoiFracture(BOX, scatterSites(makeRng(`ins${seed}`, 'sites'), BOX, 6 + seed * 3, [-3, 0, 1]));
      const boxes = cells.map(inscribedBox);
      boxes.forEach((b, i) => {
        // all eight corners are inside their own cell...
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
          const p: V3 = [b.x + sx * b.hx, b.y + sy * b.hy, b.z + sz * b.hz];
          for (const f of cells[i].faces) {
            const u = [f[1][0] - f[0][0], f[1][1] - f[0][1], f[1][2] - f[0][2]];
            const v = [f[2][0] - f[0][0], f[2][1] - f[0][1], f[2][2] - f[0][2]];
            const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            const l = Math.hypot(n[0], n[1], n[2]);
            if (l < 1e-12) continue;
            expect((n[0] * (p[0] - f[0][0]) + n[1] * (p[1] - f[0][1]) + n[2] * (p[2] - f[0][2])) / l).toBeLessThanOrEqual(1e-6);
          }
        }
      });
      // ...so no two boxes overlap
      for (let i = 0; i < boxes.length; i++)
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          const apart = Math.abs(a.x - b.x) >= a.hx + b.hx - 1e-6 || Math.abs(a.y - b.y) >= a.hy + b.hy - 1e-6 || Math.abs(a.z - b.z) >= a.hz + b.hz - 1e-6;
          expect(apart, `boxes ${i} and ${j} of fracture ${seed}`).toBe(true);
        }
      // and they are not tiny slivers: half the boxes keep a fair share of their cell
      const share = boxes.map((b, i) => (8 * b.hx * b.hy * b.hz) / cells[i].volume).sort((p, q) => p - q);
      expect(share[Math.floor(share.length / 2)]).toBeGreaterThan(0.2);
    }
  });
});

describe('shards for drawing', () => {
  it('unitShard fits any shard to the unit cube, and triangulate gives whole triangles with unit normals', () => {
    const { cells } = { cells: voronoiFracture(BOX, scatterSites(makeRng('u', 'sites'), BOX, 8)) };
    for (const c of cells) {
      const u = unitShard(c);
      for (let k = 0; k < 3; k++) {
        expect(u.min[k]).toBeCloseTo(-0.5, 5);
        expect(u.max[k]).toBeCloseTo(0.5, 5);
      }
      const t = triangulate(u);
      expect(t.position.length % 9).toBe(0);
      expect(t.normal.length).toBe(t.position.length);
      for (let i = 0; i < t.normal.length; i += 3) expect(Math.hypot(t.normal[i], t.normal[i + 1], t.normal[i + 2])).toBeCloseTo(1, 5);
    }
  });

  it('shardPool makes the asked number of different convex shapes of each kind, the same every time', () => {
    for (const kind of ['chunk', 'plate', 'chip', 'glass'] as const) {
      const a = shardPool(kind, 6, makeRng('pool', kind));
      const b = shardPool(kind, 6, makeRng('pool', kind));
      expect(a.length).toBe(6);
      expect(a.map((s) => s.faces.length)).toEqual(b.map((s) => s.faces.length));
      for (const s of a) {
        expect(isConvex(s)).toBe(true);
        expect(s.faces.length).toBeGreaterThanOrEqual(4);
      }
      expect(new Set(a.map((s) => s.volume.toFixed(4))).size).toBeGreaterThan(1);
    }
  });
});
