import { describe, expect, it } from 'vitest';
import type { Dent } from './dents';
import { bitten, interiorPieces, SLAB, useOf, type Piece } from './interior';
import type { Solid } from './physics';

const FH = 3.4;
const b = { id: 7, groundY: 10 };
/** A 24 by 18 metre block, 20 storeys tall, turned a little. */
const tower: Solid = { id: 7, x: 100, z: -50, w: 24, d: 18, y0: 10, y1: 10 + 20 * FH, angle: 0.4 };
/** A hole a rocket blew in the +x face (in the building's own frame) about the sixth storey. */
const hole = (r = 4): Dent => {
  const c = Math.cos(tower.angle);
  const s = Math.sin(tower.angle);
  return { x: tower.x + (tower.w / 2 - 0.35 * r) * c, y: 10 + 6.5 * FH, z: tower.z + (tower.w / 2 - 0.35 * r) * s, r, n: { x: c, y: 0, z: s } };
};
const of = (kind: Piece['kind'], pieces: Piece[]) => pieces.filter((p) => p.kind === kind);

describe('the insides shown through a hole', () => {
  it('a building with no holes has nothing inside it drawn', () => {
    expect(interiorPieces(b, [tower], [], FH, 'office')).toEqual([]);
  });

  it('only the storeys the hole reaches are filled in: floors, columns, walls and furniture there, nothing a few storeys away', () => {
    const d = hole();
    const pieces = interiorPieces(b, [tower], [d], FH, 'office');
    expect(of('slab', pieces).length).toBeGreaterThan(1);
    expect(of('column', pieces).length).toBeGreaterThan(3);
    expect(of('wall', pieces).length).toBeGreaterThan(2);
    expect(of('furniture', pieces).length).toBeGreaterThan(10);
    // nothing lower than the lowest storey the ball touches, nothing higher than the slab above the highest
    const lo = 10 + Math.floor((d.y - d.r - 10) / FH) * FH - SLAB;
    const hi = 10 + (Math.floor((d.y + d.r - 10) / FH) + 2) * FH;
    for (const p of pieces) {
      expect(p.y).toBeGreaterThan(lo - 0.5);
      expect(p.y).toBeLessThan(hi + 0.5);
    }
    // a second hole on another storey fills in that one too
    const more = interiorPieces(b, [tower], [d, { ...hole(), y: 10 + 14.5 * FH }], FH, 'office');
    expect(more.length).toBeGreaterThan(pieces.length * 1.5);
  });

  it('the hole is bitten out of the floor slabs, which are whole elsewhere, and nothing is left standing in the middle of the hole', () => {
    const d = hole(4.5);
    const area = (ps: Piece[]) => of('slab', ps).reduce((t, p) => t + p.sx * p.sz, 0);
    const whole = interiorPieces(b, [tower], [{ ...d, x: 1000, z: 1000 }], FH, 'home'); // (a hole that is not in the building)
    const cut = interiorPieces(b, [tower], [d], FH, 'home');
    expect(area(cut)).toBeLessThan(area(interiorPieces(b, [{ ...tower, x: tower.x, z: tower.z }], [d], FH, 'home')) + 1e-6);
    // a slab through the middle of the ball has a hole in it: less than a full slab
    const full = (tower.w - 0.06) * (tower.d - 0.06);
    const levels = new Set(of('slab', cut).map((p) => Math.round(p.y * 100)));
    expect(levels.size).toBeGreaterThanOrEqual(2);
    expect(area(cut) / levels.size).toBeLessThan(full);
    expect(area(whole)).toBeGreaterThan(area(cut));
    for (const p of [...of('column', cut), ...of('wall', cut), ...of('furniture', cut).filter((q) => q.pitch === 0)]) expect(bitten([d], p.x, p.y, p.z)).toBe(false);
  });

  it('slabs, walls and furniture stay inside the building', () => {
    const c = Math.cos(tower.angle);
    const s = Math.sin(tower.angle);
    for (const p of interiorPieces(b, [tower], [hole(5)], FH, 'home')) {
      if (p.kind === 'bar') continue;
      const dx = p.x - tower.x;
      const dz = p.z - tower.z;
      expect(Math.abs(dx * c + dz * s)).toBeLessThan(tower.w / 2 + 0.3);
      expect(Math.abs(-dx * s + dz * c)).toBeLessThan(tower.d / 2 + 0.3);
    }
  });

  it('the rim of the hole shows bent bars and steel stubs, concrete on the floor and scorch marks; the bars lean out of the wall', () => {
    const d = hole();
    const pieces = interiorPieces(b, [tower], [d], FH, 'office');
    const bars = of('bar', pieces);
    expect(bars.length).toBeGreaterThanOrEqual(8);
    expect(of('rubble', pieces).length).toBeGreaterThan(2);
    expect(of('scorch', pieces).length).toBeGreaterThan(0);
    // the bars start on the rim (within the ball's reach of its centre) and the stubs are thicker than bars
    const rim = bars.filter((p) => p.sx < 0.1);
    expect(rim.length).toBeGreaterThan(0);
    for (const p of bars) expect(Math.hypot(p.x - d.x, p.y - d.y, p.z - d.z)).toBeLessThan(d.r * 1.6 + 1.5);
    expect(bars.some((p) => p.sx > 0.1)).toBe(true);
  });

  it('what is inside suits what the building is for, and the same building always gets the same insides', () => {
    const d = hole();
    const sizes = (u: 'home' | 'office' | 'shop' | 'factory') => of('furniture', interiorPieces(b, [tower], [d], FH, u)).map((p) => `${p.sx.toFixed(2)}x${p.sy.toFixed(2)}x${p.sz.toFixed(2)}`);
    const home = new Set(sizes('home'));
    const factory = new Set(sizes('factory'));
    expect([...home].some((k) => !factory.has(k))).toBe(true);
    expect([...factory].some((k) => !home.has(k))).toBe(true);
    expect(interiorPieces(b, [tower], [d], FH, 'shop')).toEqual(interiorPieces(b, [tower], [d], FH, 'shop'));
    expect(useOf('residential', 4)).toBe('home');
    expect(useOf('slums', 1)).toBe('home');
    expect(useOf('industrial', 1)).toBe('factory');
    expect(useOf('civic', 1)).toBe('office');
    expect(['office', 'shop']).toContain(useOf('commercial', 5));
  });

  it('a pile of big holes cannot make an unbounded number of pieces', () => {
    const many: Dent[] = [];
    for (let i = 0; i < 14; i++) many.push({ ...hole(6), y: 10 + (2 + i) * FH });
    const pieces = interiorPieces(b, [tower], many, FH, 'factory', 900);
    expect(pieces.length).toBeLessThanOrEqual(900);
    expect(interiorPieces(b, [tower], many, FH, 'factory').length).toBeLessThanOrEqual(1800);
  });
});
