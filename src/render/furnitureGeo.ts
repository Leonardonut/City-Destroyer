import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { FURNITURE } from '../sim/furniture';

/** A box of size (w, h, d) with its middle at (x, y, z). */
const box = (x: number, y: number, z: number, w: number, h: number, d: number): THREE.BufferGeometry => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

/**
 * What a piece of furniture looks like: a table with its legs, a bed with its headboard and pillow, a shelf with its boards. A few boxes
 * (and a cylinder for a barrel) merged into one shape, then fitted to the unit cube centred on the origin, so it can be stretched to the
 * size of the piece of physics that stands for it. (Every kind is in `FURNITURE`.)
 */
export function furnitureGeometry(kind: string): THREE.BufferGeometry {
  const f = FURNITURE[kind];
  const { w, h, d } = f;
  const y0 = -h / 2; // the floor it stands on
  const parts: THREE.BufferGeometry[] = [];
  const legs = (inset: number, thick: number, height: number, centre: number) => {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) parts.push(box(sx * (w / 2 - inset), centre, sz * (d / 2 - inset), thick, height, thick));
  };
  switch (kind) {
    case 'table':
      parts.push(box(0, h / 2 - 0.03, 0, w, 0.06, d));
      legs(0.07, 0.07, h - 0.06, -0.03);
      break;
    case 'chair':
      parts.push(box(0, y0 + 0.45, 0, w, 0.05, d), box(0, y0 + 0.7, -d / 2 + 0.025, w, 0.45, 0.05));
      legs(0.04, 0.05, 0.45, y0 + 0.225);
      break;
    case 'bed':
      parts.push(box(0, y0 + 0.15, 0, w, 0.3, d), box(0, y0 + 0.4, 0, w - 0.1, 0.2, d - 0.1), box(-w / 2 + 0.34, y0 + 0.54, 0, 0.45, 0.1, d * 0.6), box(-w / 2 + 0.04, y0 + 0.3, 0, 0.08, 0.6, d));
      break;
    case 'sofa':
      parts.push(box(0, y0 + 0.2, 0, w, 0.4, d), box(0, y0 + 0.62, -d / 2 + 0.13, w, 0.45, 0.26));
      for (const sx of [-1, 1]) parts.push(box(sx * (w / 2 - 0.1), y0 + 0.45, 0, 0.2, 0.5, d));
      break;
    case 'shelf':
      for (const sx of [-1, 1]) parts.push(box(sx * (w / 2 - 0.02), 0, 0, 0.04, h, d));
      parts.push(box(0, 0, -d / 2 + 0.01, w, h, 0.02));
      for (let k = 0; k <= 4; k++) parts.push(box(0, y0 + 0.015 + (k * (h - 0.03)) / 4, 0, w, 0.03, d));
      break;
    case 'cabinet':
      parts.push(box(0, 0.03, 0, w, h - 0.06, d), box(0, y0 + 0.03, 0, w - 0.06, 0.06, d - 0.06), box(0, h / 2 - 0.02, 0, w + 0.03, 0.04, d + 0.03));
      break;
    case 'desk':
      parts.push(box(0, h / 2 - 0.03, 0, w, 0.06, d), box(-w / 2 + 0.25, -0.03, 0, 0.5, h - 0.06, d - 0.1), box(w / 2 - 0.03, -0.03, 0, 0.05, h - 0.06, d - 0.1));
      break;
    case 'counter':
      parts.push(box(0, -0.04, 0, w - 0.1, h - 0.08, d - 0.1), box(0, h / 2 - 0.04, 0, w, 0.08, d));
      break;
    case 'crate':
      parts.push(box(0, 0, 0, w, h, d));
      for (const sy of [-1, 0, 1]) parts.push(box(0, sy * h * 0.36, 0, w + 0.03, 0.1, d + 0.03));
      break;
    case 'barrel':
      parts.push(new THREE.CylinderGeometry(w / 2, w / 2, h, 10), new THREE.CylinderGeometry(w / 2 + 0.02, w / 2 + 0.02, 0.06, 10).translate(0, h * 0.25, 0), new THREE.CylinderGeometry(w / 2 + 0.02, w / 2 + 0.02, 0.06, 10).translate(0, -h * 0.25, 0));
      break;
    case 'bench':
      parts.push(box(0, h / 2 - 0.03, 0, w, 0.06, d));
      for (const sx of [-1, 1]) parts.push(box(sx * (w / 2 - 0.1), -0.03, 0, 0.06, h - 0.06, d - 0.06));
      break;
    default:
      // a machine: a body, a smaller block on top and a pipe
      parts.push(box(0, y0 + 0.5, 0, w, 1.0, d), box(-0.2, y0 + 1.15, 0, w * 0.6, 0.3, d * 0.7), new THREE.CylinderGeometry(0.12, 0.12, 0.5, 8).translate(w * 0.3, y0 + 1.15, d * 0.2));
  }
  const geo = mergeGeometries(parts.map((g) => (g.index ? g : g.toNonIndexed())))!;
  parts.forEach((g) => g.dispose());
  // fitted to the unit cube centred on the origin
  geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const size = bb.getSize(new THREE.Vector3());
  geo.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, -(bb.min.z + bb.max.z) / 2);
  geo.scale(1 / Math.max(1e-6, size.x), 1 / Math.max(1e-6, size.y), 1 / Math.max(1e-6, size.z));
  return geo;
}
