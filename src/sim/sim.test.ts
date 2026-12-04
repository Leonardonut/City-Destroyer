import { describe, expect, it } from 'vitest';
import { fbm, makeNoise2D } from './noise';
import { generateName } from './names';
import { hashSeed, makeRng } from './rng';
import { generateTerrain, heightAt } from './terrain';
import { themes } from '../themes';

describe('rng', () => {
  it('is deterministic per seed+label and independent across labels', () => {
    const a = makeRng('s', 'x');
    const b = makeRng('s', 'x');
    const seq = (r: ReturnType<typeof makeRng>) => Array.from({ length: 5 }, () => r.next());
    expect(seq(a)).toEqual(seq(b));
    expect(seq(makeRng('s', 'y'))).not.toEqual(seq(makeRng('s', 'x')));
    expect(hashSeed('42')).toBe(hashSeed('42'));
  });

  it('respects ranges', () => {
    const r = makeRng(1);
    for (let i = 0; i < 1000; i++) {
      const v = r.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      const k = r.int(3, 5);
      expect(k).toBeGreaterThanOrEqual(3);
      expect(k).toBeLessThanOrEqual(5);
    }
  });
});

describe('noise', () => {
  it('is deterministic, bounded, and varies', () => {
    const n1 = makeNoise2D(makeRng(7));
    const n2 = makeNoise2D(makeRng(7));
    const vals = new Set<number>();
    for (let i = 0; i < 500; i++) {
      const x = i * 0.37;
      const y = i * 0.91;
      expect(n1(x, y)).toBe(n2(x, y));
      expect(Math.abs(n1(x, y))).toBeLessThanOrEqual(1);
      expect(Math.abs(fbm(n1, x, y, 5))).toBeLessThanOrEqual(1);
      vals.add(Math.round(n1(x, y) * 1000));
    }
    expect(vals.size).toBeGreaterThan(50);
  });
});

describe('names', () => {
  it('builds from theme parts deterministically', () => {
    const g = themes[0].names.city;
    expect(generateName(makeRng('a', 'city'), g)).toBe(generateName(makeRng('a', 'city'), g));
  });
});

describe('terrain', () => {
  for (const theme of themes) {
    describe(theme.id, () => {
      it('same seed gives identical terrain and trees; different seed differs', () => {
        const a = generateTerrain(theme.terrain, 'abc', 64);
        const b = generateTerrain(theme.terrain, 'abc', 64);
        const c = generateTerrain(theme.terrain, 'abd', 64);
        expect(a.heights).toEqual(b.heights);
        expect(a.trees).toEqual(b.trees);
        expect(a.heights).not.toEqual(c.heights);
      });

      it('has a sane land/water mix, bounded heights, and trees only on dry land', () => {
        for (const seed of ['1', '2', '3', 'godtown', 'x']) {
          const t = generateTerrain(theme.terrain, seed);
          const land = t.heights.filter((h) => h > t.waterLevel).length / t.heights.length;
          expect(land).toBeGreaterThan(0.3);
          expect(land).toBeLessThan(0.9);
          expect(t.heights.reduce((a, b) => Math.max(a, b), -Infinity)).toBeLessThanOrEqual(t.maxHeight);
          expect(t.heights.reduce((a, b) => Math.min(a, b), Infinity)).toBeGreaterThanOrEqual(0);
          for (const tree of t.trees) expect(heightAt(t, tree.x, tree.z)).toBeGreaterThan(t.waterLevel);
        }
      }, 30000);
    });
  }

  it('heightAt matches grid samples, interpolates, and clamps outside the map', () => {
    const t = generateTerrain(themes[0].terrain, 'h', 16, 4);
    const n = t.cells + 1;
    expect(heightAt(t, 0, 0)).toBeCloseTo(t.heights[8 * n + 8], 5);
    const a = t.heights[8 * n + 8];
    const b = t.heights[8 * n + 9];
    expect(heightAt(t, 2, 0)).toBeCloseTo((a + b) / 2, 5);
    expect(heightAt(t, -1e6, -1e6)).toBeCloseTo(t.heights[0], 5);
    expect(heightAt(t, 1e6, 1e6)).toBeCloseTo(t.heights[n * n - 1], 5);
  });
});
