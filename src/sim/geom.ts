export interface Pt {
  x: number;
  z: number;
}

/** Oriented rectangle: `w` extends along `angle` (radians, atan2(z, x)), `d` perpendicular to it. */
export interface Rect extends Pt {
  w: number;
  d: number;
  angle: number;
}

export function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

/** True only when the segments cross at interior points; touching endpoints or overlapping collinearly is not a crossing. */
export function segmentsCross(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number,
): boolean {
  const o = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) =>
    (qx - px) * (rz - pz) - (qz - pz) * (rx - px);
  const d1 = o(cx, cz, dx, dz, ax, az);
  const d2 = o(cx, cz, dx, dz, bx, bz);
  const d3 = o(ax, az, bx, bz, cx, cz);
  const d4 = o(ax, az, bx, bz, dx, dz);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** Distance from a point to the rectangle (0 when inside). */
export function pointRectDist(r: Rect, px: number, pz: number): number {
  const c = Math.cos(r.angle);
  const s = Math.sin(r.angle);
  const dx = px - r.x;
  const dz = pz - r.z;
  const lx = dx * c + dz * s;
  const lz = -dx * s + dz * c;
  return Math.hypot(Math.max(Math.abs(lx) - r.w / 2, 0), Math.max(Math.abs(lz) - r.d / 2, 0));
}

export function rectCorners(r: Rect): Pt[] {
  const c = Math.cos(r.angle);
  const s = Math.sin(r.angle);
  const hw = r.w / 2;
  const hd = r.d / 2;
  return [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ].map(([lx, lz]) => ({ x: r.x + lx * c - lz * s, z: r.z + lx * s + lz * c }));
}

/** Separating-axis test; `margin` requires that much clear space between the rectangles to count as not overlapping. */
export function rectsOverlap(a: Rect, b: Rect, margin = 0): boolean {
  const ca = rectCorners(a);
  const cb = rectCorners(b);
  for (const r of [a, b]) {
    for (const ang of [r.angle, r.angle + Math.PI / 2]) {
      const ax = Math.cos(ang);
      const az = Math.sin(ang);
      const pa = ca.map((p) => p.x * ax + p.z * az);
      const pb = cb.map((p) => p.x * ax + p.z * az);
      if (Math.max(...pa) + margin < Math.min(...pb) || Math.max(...pb) + margin < Math.min(...pa)) return false;
    }
  }
  return true;
}

/** Exact min distance from a segment to a rectangle (0 if they touch or intersect). */
export function segmentRectDist(r: Rect, ax: number, az: number, bx: number, bz: number): number {
  const c = Math.cos(r.angle);
  const s = Math.sin(r.angle);
  const local = (px: number, pz: number): Pt => ({ x: (px - r.x) * c + (pz - r.z) * s, z: -(px - r.x) * s + (pz - r.z) * c });
  const A = local(ax, az);
  const B = local(bx, bz);
  const hw = r.w / 2;
  const hd = r.d / 2;

  // Liang-Barsky clip of the segment against the box: any surviving piece means intersection.
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of [
    [-(B.x - A.x), A.x + hw],
    [B.x - A.x, hw - A.x],
    [-(B.z - A.z), A.z + hd],
    [B.z - A.z, hd - A.z],
  ]) {
    if (p === 0) {
      if (q < 0) t0 = 2;
    } else if (p < 0) t0 = Math.max(t0, q / p);
    else t1 = Math.min(t1, q / p);
  }
  if (t0 <= t1) return 0;

  const toBox = (p: Pt) => Math.hypot(Math.max(Math.abs(p.x) - hw, 0), Math.max(Math.abs(p.z) - hd, 0));
  let best = Math.min(toBox(A), toBox(B));
  for (const [cx, cz] of [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]])
    best = Math.min(best, distToSegment(cx, cz, A.x, A.z, B.x, B.z));
  return best;
}
