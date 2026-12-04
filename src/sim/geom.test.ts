import { describe, expect, it } from 'vitest';
import { distToSegment, pointRectDist, rectCorners, rectsOverlap, segmentRectDist, segmentsCross, type Rect } from './geom';
import { makeRng } from './rng';
import { Grid } from './spatial';

describe('geom', () => {
  it('distToSegment handles interior, endpoints and degenerate segments', () => {
    expect(distToSegment(5, 3, 0, 0, 10, 0)).toBe(3);
    expect(distToSegment(-3, 4, 0, 0, 10, 0)).toBe(5);
    expect(distToSegment(3, 4, 0, 0, 0, 0)).toBe(5);
  });

  it('segmentsCross only counts proper interior crossings', () => {
    expect(segmentsCross(0, 0, 10, 10, 0, 10, 10, 0)).toBe(true);
    expect(segmentsCross(0, 0, 10, 0, 10, 0, 20, 5)).toBe(false); // shared endpoint
    expect(segmentsCross(0, 0, 10, 0, 0, 1, 10, 1)).toBe(false); // parallel
    expect(segmentsCross(0, 0, 4, 0, 6, -1, 6, 1)).toBe(false); // apart
  });

  const rect: Rect = { x: 10, z: 20, w: 8, d: 4, angle: 0.6 };

  it('rectCorners are consistent with pointRectDist', () => {
    for (const c of rectCorners(rect)) expect(pointRectDist(rect, c.x, c.z)).toBeCloseTo(0, 9);
    expect(pointRectDist(rect, rect.x, rect.z)).toBe(0);
    const [c0, c1] = rectCorners({ ...rect, angle: 0 });
    expect(c0).toEqual({ x: 6, z: 18 });
    expect(c1).toEqual({ x: 14, z: 18 });
    expect(pointRectDist({ ...rect, angle: 0 }, 20, 20)).toBe(6);
  });

  it('rectsOverlap: overlap, separation, rotation and margin', () => {
    const a: Rect = { x: 0, z: 0, w: 10, d: 10, angle: 0 };
    expect(rectsOverlap(a, { x: 6, z: 0, w: 10, d: 10, angle: 0 })).toBe(true);
    expect(rectsOverlap(a, { x: 11, z: 0, w: 10, d: 10, angle: 0 })).toBe(false);
    expect(rectsOverlap(a, { x: 11, z: 0, w: 10, d: 10, angle: 0 }, 2)).toBe(true); // gap 1 < margin 2
    // 45deg diamond whose bounding box overlaps a's but whose body does not
    expect(rectsOverlap(a, { x: 12, z: 12, w: 10, d: 10, angle: Math.PI / 4 })).toBe(false);
    expect(rectsOverlap(a, { x: 8, z: 8, w: 10, d: 10, angle: Math.PI / 4 })).toBe(true);
  });

  it('segmentRectDist matches brute-force sampling on random cases', () => {
    const rng = makeRng('segrect');
    for (let i = 0; i < 300; i++) {
      const r: Rect = { x: rng.range(-20, 20), z: rng.range(-20, 20), w: rng.range(4, 20), d: rng.range(4, 20), angle: rng.range(0, 6.28) };
      const [ax, az, bx, bz] = [0, 0, 0, 0].map(() => rng.range(-40, 40));
      let brute = Infinity;
      for (let k = 0; k <= 2000; k++) brute = Math.min(brute, pointRectDist(r, ax + ((bx - ax) * k) / 2000, az + ((bz - az) * k) / 2000));
      const exact = segmentRectDist(r, ax, az, bx, bz);
      expect(exact).toBeLessThanOrEqual(brute + 1e-9);
      expect(exact).toBeGreaterThan(brute - 0.1);
    }
  });
});

describe('Grid', () => {
  it('returns items whose boxes touch the query, once each', () => {
    const g = new Grid<string>(10);
    g.insert('a', 0, 0, 25, 25); // spans many cells
    g.insert('b', 100, 100, 101, 101);
    g.insert('neg', -15, -15, -12, -12);
    expect(g.query(5, 5, 6, 6)).toEqual(['a']);
    expect(g.query(0, 0, 30, 30)).toEqual(['a']);
    expect(g.query(90, 90, 110, 110)).toEqual(['b']);
    expect(g.query(-20, -20, -10, -10)).toEqual(['neg']);
    expect(g.query(50, 50, 60, 60)).toEqual([]);
  });
});
