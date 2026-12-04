import type { DesignBlock, DesignConfig } from '../themes/schema';

/** A design block turned into metres, in the building's local frame (x along the street, +z to the road's left). */
export interface PlacedBlock {
  cx: number;
  cz: number;
  w: number;
  d: number;
  /** Metres above floor level. */
  y0: number;
  y1: number;
  src: DesignBlock;
  /** Where the top ends up relative to the bottom centre (a lean), metres. */
  topDx: number;
  topDz: number;
  /** Footprint at the top after taper. */
  topW: number;
  topD: number;
}

/**
 * Lays a design out on a footprint of `w` x `d` metres and total `height` metres. `doorSide` is the sign of the local-z
 * normal of the street face, so designs written with "+z toward the street" come out facing the right way.
 */
export function layoutDesign(design: DesignConfig, w: number, d: number, height: number, doorSide: number): PlacedBlock[] {
  return design.blocks.map((b) => {
    const bw = b.w * w;
    const bd = b.d * d;
    const taper = b.taper ?? 1;
    return {
      cx: b.x * w,
      cz: b.z * d * doorSide,
      w: bw,
      d: bd,
      y0: b.y0 * height,
      y1: b.y1 * height,
      src: b,
      topDx: (b.lean?.[0] ?? 0) * bw,
      topDz: (b.lean?.[1] ?? 0) * bd * doorSide,
      topW: bw * taper,
      topD: bd * taper,
    };
  });
}

/** Largest reach of a design beyond the footprint centre, as a fraction of the footprint (0.5 = exactly the footprint). */
export function designReach(design: DesignConfig): { x: number; z: number } {
  let x = 0;
  let z = 0;
  for (const b of design.blocks) {
    const taper = Math.max(1, b.taper ?? 1);
    x = Math.max(x, Math.abs(b.x) + (b.w * taper) / 2 + Math.abs(b.lean?.[0] ?? 0) * b.w);
    z = Math.max(z, Math.abs(b.z) + (b.d * taper) / 2 + Math.abs(b.lean?.[1] ?? 0) * b.d);
  }
  return { x, z };
}

/** One box of a building's body in its local frame (x along the street), metres above floor level. */
export interface ShapeBlock {
  cx: number;
  cz: number;
  w: number;
  d: number;
  y0: number;
  y1: number;
  /** Carries the style's roof (other blocks get a flat ledge). */
  crown: boolean;
  /** The front door is on this block. */
  door: boolean;
}

/** The boxes a plain building shape is made of at a given number of floors (one for most; a podium, setbacks or two wings for others). */
export function shapeBlocks(shape: string, w: number, d: number, floors: number, fh: number, doorSide: number): ShapeBlock[] {
  const H = floors * fh;
  const single: ShapeBlock[] = [{ cx: 0, cz: 0, w, d, y0: 0, y1: H, crown: true, door: true }];
  switch (shape) {
    case 'podium': {
      const base = Math.min(floors, 3) * fh;
      if (floors <= 3.5) return single;
      return [
        { cx: 0, cz: 0, w, d, y0: 0, y1: base, crown: false, door: true },
        { cx: 0, cz: 0, w: w * 0.62, d: d * 0.62, y0: base, y1: H, crown: true, door: false },
      ];
    }
    case 'stepped': {
      if (floors < 4) return single;
      const cuts = [0, H * 0.42, H * 0.74, H];
      return [1, 0.78, 0.56].map((k, i) => ({ cx: 0, cz: 0, w: w * k, d: d * k, y0: cuts[i], y1: cuts[i + 1], crown: i === 2, door: i === 0 }));
    }
    case 'ell': {
      if (floors < 2) return single;
      return [
        { cx: 0, cz: doorSide * d * 0.25, w, d: d * 0.5, y0: 0, y1: Math.max(fh, H * 0.65), crown: true, door: true },
        { cx: w * 0.25, cz: -doorSide * d * 0.25, w: w * 0.5, d: d * 0.5, y0: 0, y1: H, crown: true, door: false },
      ];
    }
    default:
      return single;
  }
}
