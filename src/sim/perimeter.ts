/**
 * Positions round the outside of a rectangular building, as one number: the distance walked along the wall from the middle of its +x
 * face, anticlockwise seen from above (up the +x face to the corner, along +z, down the -x face, back along -z). In the building's own frame.
 * The renderer puts flames in the windows of a burning floor with it, and smoke and sparks come off the same walls.
 */
export interface Edge {
  /** The point on the wall, and the way the wall faces (outward). */
  x: number;
  z: number;
  nx: number;
  nz: number;
}

/** Total distance round a building `w` wide (along x) and `d` deep (along z). */
export const girth = (w: number, d: number): number => 2 * (w + d);

/** The point `s` metres round the wall from the middle of the +x face (any `s`: it wraps). */
export function perimeterAt(w: number, d: number, s: number, out: Edge = { x: 0, z: 0, nx: 0, nz: 0 }): Edge {
  const total = girth(w, d);
  let t = ((s % total) + total) % total;
  // the walk starts at the middle of the +x face, so first half of it, then the rest
  t = (t + d / 2) % total;
  if (t < d) {
    out.x = w / 2;
    out.z = -d / 2 + t;
    out.nx = 1;
    out.nz = 0;
  } else if (t < d + w) {
    out.x = w / 2 - (t - d);
    out.z = d / 2;
    out.nx = 0;
    out.nz = 1;
  } else if (t < 2 * d + w) {
    out.x = -w / 2;
    out.z = d / 2 - (t - d - w);
    out.nx = -1;
    out.nz = 0;
  } else {
    out.x = -w / 2 + (t - 2 * d - w);
    out.z = -d / 2;
    out.nx = 0;
    out.nz = -1;
  }
  return out;
}

/** How far round the wall (see `perimeterAt`) the point on it nearest to (x, z) is. */
export function perimeterOf(w: number, d: number, x: number, z: number): number {
  // the wall nearest to the point
  const dx = Math.abs(x) - w / 2;
  const dz = Math.abs(z) - d / 2;
  let t: number;
  if (dx > dz) {
    const zc = Math.max(-d / 2, Math.min(d / 2, z));
    t = x >= 0 ? zc + d / 2 : d + w + (d / 2 - zc);
  } else {
    const xc = Math.max(-w / 2, Math.min(w / 2, x));
    t = z >= 0 ? d + (w / 2 - xc) : 2 * d + w + (xc + w / 2);
  }
  // back to a walk that starts at the middle of the +x face
  return ((t - d / 2) % girth(w, d) + girth(w, d)) % girth(w, d);
}
