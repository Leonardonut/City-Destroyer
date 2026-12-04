import { describe, expect, it } from 'vitest';
import { themes } from '../themes';
import type { DesignBlock } from '../themes/schema';
import { designReach, layoutDesign } from './design';

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

/** Do two blocks overlap in plan (top-down), within a small margin? */
const overlapsInPlan = (a: DesignBlock, b: DesignBlock, m = 0.02) =>
  Math.abs(a.x - b.x) < (a.w + b.w) / 2 + m && Math.abs(a.z - b.z) < (a.d + b.d) / 2 + m;

describe('modern designs: the skyscraper sheets and the extra collection', () => {
  it('ships the skyscraper designs from the reference sheets, and a large collection besides', () => {
    expect(Object.keys(modern.designs).length).toBeGreaterThanOrEqual(60);
    for (const key of ['dome-tower', 'sail-blade', 'spine-pods', 'flare-tiers', 'bundle-tubes', 'crystal-lean', 'deco-brick', 'pomo-dome', 'apex-tower', 'twist-tower', 'stadium', 'stack-cubes'])
      expect(modern.designs[key], key).toBeDefined();
  });
});

for (const theme of themes.filter((t) => Object.keys(t.designs).length > 0)) {
  const entries = Object.entries(theme.designs);
  describe(`building designs (${theme.id})`, () => {
    it('every design is used by a style, and every design style points at a real design', () => {
      const used = new Set(Object.values(theme.buildings.styles).flatMap((l) => l.map((s) => s.design).filter(Boolean)));
      for (const [key] of entries) expect(used.has(key), `${key} is never used`).toBe(true);
      for (const d of used) expect(theme.designs[d!], `unknown design ${d}`).toBeDefined();
    });

    it('uses each design in a district and floor range that suits it', () => {
      for (const list of Object.values(theme.buildings.styles))
        for (const s of list) {
          if (!s.design) continue;
          expect(s.minValue, `${s.name} must be reachable`).toBeLessThanOrEqual(s.landmark ? 0 : 0.75);
          expect(s.floors[0], s.name).toBeGreaterThanOrEqual(1);
          expect(s.coverage[1], s.name).toBeLessThanOrEqual(s.landmark ? 1 : 0.95); // (a landmark fills its lot)
        }
    });

    it('has unique style names within each district', () => {
      for (const [district, list] of Object.entries(theme.buildings.styles)) {
        const names = list.map((s) => s.name);
        expect(new Set(names).size, district).toBe(names.length);
      }
    });

    for (const [key, design] of entries) {
      describe(key, () => {
        it('has an entrance door on a street-level block with real windows', () => {
          const door = design.blocks.find((b) => b.door && b.y0 === 0);
          expect(door, 'a door block at ground level').toBeDefined();
          expect(door!.facade ?? 'curtain').not.toBe('plain');
        });

        it('stays within its lot: no part reaches far beyond the footprint', () => {
          const reach = designReach(design);
          expect(reach.x).toBeLessThanOrEqual(0.6);
          expect(reach.z).toBeLessThanOrEqual(0.6);
        });

        it('is physically sensible: every raised block rests on another, and nothing is inside out', () => {
          design.blocks.forEach((b, i) => {
            expect(b.y1).toBeGreaterThan(b.y0);
            if (b.y0 === 0) return;
            const supported = design.blocks.some((o, j) => j !== i && o.y0 < b.y0 + 0.001 && o.y1 >= b.y0 - 0.001 && overlapsInPlan(b, o));
            expect(supported, `block ${i} floats`).toBe(true);
          });
          // the design reaches (nearly) the top of the building
          expect(Math.max(...design.blocks.map((b) => b.y1))).toBeGreaterThan(0.93);
        });
      });
    }
  });
}

describe('layoutDesign', () => {
  const design = { blocks: [{ x: 0.25, z: 0.1, w: 0.5, d: 0.4, y0: 0.1, y1: 0.9, taper: 1.2, lean: [0.1, 0.2] as [number, number] }] };

  it('scales blocks to the footprint and height', () => {
    const [p] = layoutDesign(design, 20, 10, 100, 1);
    expect(p).toMatchObject({ cx: 5, cz: 1, w: 10, d: 4, y0: 10, y1: 90 });
    expect(p.topW).toBeCloseTo(12);
    expect(p.topD).toBeCloseTo(4.8);
    expect(p.topDx).toBeCloseTo(1);
    expect(p.topDz).toBeCloseTo(0.8);
  });

  it('flips the street direction with the door side, so "+z" always faces the road', () => {
    const [front] = layoutDesign(design, 20, 10, 100, 1);
    const [back] = layoutDesign(design, 20, 10, 100, -1);
    expect(back.cz).toBeCloseTo(-front.cz);
    expect(back.topDz).toBeCloseTo(-front.topDz);
    expect(back.cx).toBe(front.cx);
  });

  it('designReach counts taper and lean', () => {
    const r = designReach(design);
    expect(r.x).toBeCloseTo(0.25 + (0.5 * 1.2) / 2 + 0.1 * 0.5);
    expect(r.z).toBeCloseTo(0.1 + (0.4 * 1.2) / 2 + 0.2 * 0.4);
  });
});
