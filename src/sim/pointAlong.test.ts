import { describe, expect, it } from 'vitest';
import { makeRng } from './rng';
import { pointAlong, type Path } from './routing';

/** The plain way: walk the segments from the start, taking each one's length off the distance. */
function reference(path: Path, dist: number): { x: number; z: number; heading: number } {
  const { pts } = path;
  let d = Math.max(0, dist);
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const dx = pts[i + 2] - pts[i];
    const dz = pts[i + 3] - pts[i + 1];
    const seg = Math.hypot(dx, dz);
    if (d <= seg || i + 4 >= pts.length) {
      const t = seg > 0 ? Math.min(1, d / seg) : 0;
      return { x: pts[i] + dx * t, z: pts[i + 1] + dz * t, heading: Math.atan2(dz, dx) };
    }
    d -= seg;
  }
  return { x: pts[0], z: pts[1], heading: 0 };
}

describe('a point along a route', () => {
  it('is where walking the segments one by one would put you, anywhere along it, before it and past its end, with doubled-back and zero-length segments', () => {
    const rng = makeRng('pointAlong');
    for (let k = 0; k < 40; k++) {
      const n = 2 + Math.floor(rng.next() * 60);
      const pts: number[] = [];
      let x = rng.range(-200, 200);
      let z = rng.range(-200, 200);
      for (let i = 0; i < n; i++) {
        pts.push(x, z);
        if (rng.next() > 0.12) {
          x += rng.range(-30, 30);
          z += rng.range(-30, 30);
        } // (else the next point is the same: a segment of no length)
      }
      const path: Path = { pts, len: 1, gates: [] };
      let total = 0;
      for (let i = 2; i < pts.length; i += 2) total += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
      const out = { x: 0, z: 0, heading: 0 };
      for (let q = 0; q < 60; q++) {
        const d = q === 0 ? -5 : q === 1 ? 0 : q === 2 ? total : q === 3 ? total + 40 : rng.range(0, total);
        const want = reference(path, d);
        pointAlong(path, d, out);
        expect(out.x).toBeCloseTo(want.x, 6);
        expect(out.z).toBeCloseTo(want.z, 6);
        // (at the joint between two segments either one's heading is right)
        if (Math.hypot(out.x - want.x, out.z - want.z) < 1e-6 && q > 3) expect(Math.cos(out.heading - want.heading)).toBeGreaterThan(0.99999);
      }
    }
  });
});
