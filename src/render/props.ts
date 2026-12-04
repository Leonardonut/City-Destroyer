import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ChunkedInstances } from './chunked';

export type Part = { geo: THREE.BufferGeometry; color: string };

/** Merges parts into one geometry with their colours baked into vertex colours. */
export function bake(parts: Part[]): THREE.BufferGeometry {
  const geos = parts.map(({ geo, color }) => {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.deleteAttribute('uv');
    const c = new THREE.Color(color);
    const n = g.getAttribute('position').count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  });
  return mergeGeometries(geos)!;
}

export const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: string): Part => ({
  geo: new THREE.BoxGeometry(w, h, d).translate(x, y, z),
  color,
});
export const cyl = (rt: number, rb: number, h: number, x: number, y: number, z: number, color: string, seg = 8): Part => ({
  geo: new THREE.CylinderGeometry(rt, rb, h, seg).translate(x, y, z),
  color,
});
export const ball = (r: number, x: number, y: number, z: number, color: string, detail = 1): Part => ({
  geo: new THREE.IcosahedronGeometry(r, detail).translate(x, y, z),
  color,
});
/** A wheel: a cylinder whose axle runs along z. */
export const wheel = (x: number, y: number, z: number, r: number, w: number, color: string): Part => ({
  geo: new THREE.CylinderGeometry(r, r, w, 12).rotateX(Math.PI / 2).translate(x, y, z),
  color,
});
export const cone = (r: number, h: number, x: number, y: number, z: number, color: string, seg = 8): Part => ({
  geo: new THREE.ConeGeometry(r, h, seg).translate(x, y, z),
  color,
});

const WOOD = '#8a5a3a';
const DARK_WOOD = '#5a3a24';
const METAL = '#3a3d42';
const STONE = '#a8a49a';

/** All prop geometries. Origin is on the ground; the prop faces local +x (toward the road). */
export const propGeometry = {
  bench: () =>
    bake([
      box(0.55, 0.08, 1.8, 0, 0.5, 0, WOOD),
      box(0.08, 0.55, 1.8, -0.25, 0.85, 0, WOOD),
      box(0.4, 0.5, 0.1, 0, 0.25, 0.75, METAL),
      box(0.4, 0.5, 0.1, 0, 0.25, -0.75, METAL),
    ]),
  bin: () => bake([cyl(0.3, 0.26, 0.9, 0, 0.45, 0, '#2f5f3a'), cyl(0.33, 0.33, 0.08, 0, 0.94, 0, '#24482d')]),
  hydrant: () =>
    bake([
      cyl(0.16, 0.19, 0.7, 0, 0.35, 0, '#c0392b'),
      ball(0.19, 0, 0.75, 0, '#c0392b', 1),
      cyl(0.08, 0.08, 0.16, 0.2, 0.5, 0, '#a93226'),
      cyl(0.08, 0.08, 0.16, -0.2, 0.5, 0, '#a93226'),
    ]),
  busstop: () =>
    bake([
      box(0.1, 2.4, 0.1, -0.5, 1.2, 1.5, METAL),
      box(0.1, 2.4, 0.1, -0.5, 1.2, -1.5, METAL),
      box(1.7, 0.1, 3.3, 0, 2.45, 0, '#3a6ea5'),
      box(0.05, 1.7, 3.0, -0.55, 1.25, 0, '#9fc4d8'),
      box(0.5, 0.08, 2.2, -0.2, 0.55, 0, WOOD),
    ]),
  barrel: () =>
    bake([
      cyl(0.36, 0.36, 0.9, 0, 0.45, 0, '#8a5a3a'),
      cyl(0.38, 0.38, 0.05, 0, 0.25, 0, '#3a3a3a'),
      cyl(0.38, 0.38, 0.05, 0, 0.65, 0, '#3a3a3a'),
    ]),
  crate: () => bake([box(0.85, 0.85, 0.85, 0, 0.43, 0, '#a07a4a'), box(0.55, 0.55, 0.55, 0.05, 1.13, 0.05, '#8a6a3c')]),
  planter: () =>
    bake([
      box(0.7, 0.55, 1.5, 0, 0.28, 0, STONE),
      ball(0.5, 0, 0.85, 0.3, '#4f9a4a', 1),
      ball(0.42, 0, 0.8, -0.35, '#5aa84f', 1),
      ball(0.14, 0.15, 1.2, 0.3, '#e86a8a', 0),
      ball(0.14, -0.1, 1.15, -0.4, '#f0d040', 0),
    ]),
  /** A hydraulic excavator, boom and bucket to +x. */
  excavator: () => {
    const boom = { a: 0.62, l: 3.6 };
    const tipX = 1.1 + Math.cos(boom.a) * boom.l;
    const tipY = 1.7 + Math.sin(boom.a) * boom.l;
    return bake([
      box(3.9, 0.7, 0.85, 0, 0.42, 1.0, '#26262a'),
      box(3.9, 0.7, 0.85, 0, 0.42, -1.0, '#26262a'),
      box(2.7, 0.35, 2.4, 0, 0.95, 0, '#3a3a3e'),
      box(2.6, 1.1, 2.1, -0.1, 1.65, 0, '#e0a91c'),
      box(1.2, 1.15, 1.2, 0.5, 2.6, 0.4, '#e0a91c'),
      box(0.06, 0.8, 1.0, 1.1, 2.65, 0.4, '#9fc4d8'),
      box(0.9, 0.9, 1.4, -1.25, 1.85, 0, '#4a4a50'),
      { geo: new THREE.BoxGeometry(boom.l, 0.4, 0.42).translate(boom.l / 2, 0, 0).rotateZ(boom.a).translate(1.1, 1.7, 0), color: '#e0a91c' },
      { geo: new THREE.BoxGeometry(2.5, 0.32, 0.36).translate(1.25, 0, 0).rotateZ(-0.95).translate(tipX, tipY, 0), color: '#e0a91c' },
      box(0.95, 0.7, 1.05, tipX + 1.15, tipY - 1.85, 0, '#4a4a50'),
    ]);
  },
  /** A bulldozer, blade to +x. */
  bulldozer: () =>
    bake([
      box(3.5, 0.9, 0.75, 0, 0.5, 1.15, '#26262a'),
      box(3.5, 0.9, 0.75, 0, 0.5, -1.15, '#26262a'),
      box(2.5, 1.2, 1.9, 0, 1.45, 0, '#e0a91c'),
      box(1.3, 1.2, 1.5, -0.45, 2.6, 0, '#e0a91c'),
      box(0.06, 0.7, 1.2, 0.22, 2.65, 0, '#9fc4d8'),
      box(0.45, 1.25, 3.5, 2.35, 1.0, 0, '#4a4a50'),
      box(1.4, 0.2, 0.2, 1.7, 1.0, 1.2, '#3a3a3e'),
      box(1.4, 0.2, 0.2, 1.7, 1.0, -1.2, '#3a3a3e'),
    ]),
  /** A dump truck (cab to +x, a tipping bed behind). */
  dumptruck: () =>
    bake([
      box(6.6, 0.5, 2.3, 0, 1.05, 0, '#3a3a3e'),
      box(1.9, 1.8, 2.3, 2.5, 2.15, 0, '#e07a18'),
      box(0.06, 0.8, 1.9, 3.46, 2.4, 0, '#9fc4d8'),
      box(4.4, 1.5, 2.5, -0.9, 2.1, 0, '#d9a020'),
      wheel(2.4, 0.6, 1.15, 0.6, 0.45, '#1a1a1c'),
      wheel(2.4, 0.6, -1.15, 0.6, 0.45, '#1a1a1c'),
      wheel(-1.2, 0.6, 1.15, 0.6, 0.45, '#1a1a1c'),
      wheel(-1.2, 0.6, -1.15, 0.6, 0.45, '#1a1a1c'),
      wheel(-2.3, 0.6, 1.15, 0.6, 0.45, '#1a1a1c'),
      wheel(-2.3, 0.6, -1.15, 0.6, 0.45, '#1a1a1c'),
    ]),
  /** A concrete mixer truck (cab to +x, tilted drum behind). */
  mixer: () =>
    bake([
      box(6.4, 0.5, 2.3, 0, 1.0, 0, '#3a3a3e'),
      box(1.8, 1.7, 2.3, 2.4, 2.05, 0, '#e8e4dc'),
      box(0.06, 0.8, 1.9, 3.34, 2.3, 0, '#9fc4d8'),
      { geo: new THREE.CylinderGeometry(1.25, 0.95, 4.2, 14).rotateZ(Math.PI / 2 + 0.16).translate(-0.9, 2.55, 0), color: '#e8e4dc' },
      { geo: new THREE.CylinderGeometry(1.27, 1.27, 0.3, 14).rotateZ(Math.PI / 2 + 0.16).translate(-0.6, 2.6, 0), color: '#e07a18' },
      wheel(2.4, 0.6, 1.15, 0.6, 0.45, '#1a1a1c'),
      wheel(2.4, 0.6, -1.15, 0.6, 0.45, '#1a1a1c'),
      wheel(-1.4, 0.6, 1.15, 0.6, 0.45, '#1a1a1c'),
      wheel(-1.4, 0.6, -1.15, 0.6, 0.45, '#1a1a1c'),
      wheel(-2.4, 0.6, 1.15, 0.6, 0.45, '#1a1a1c'),
      wheel(-2.4, 0.6, -1.15, 0.6, 0.45, '#1a1a1c'),
    ]),
  /** A construction worker: hi-vis vest, hard hat. */
  worker: () =>
    bake([
      box(0.15, 0.55, 0.17, 0, 0.28, 0.1, '#3a4a5a'),
      box(0.15, 0.55, 0.17, 0, 0.28, -0.1, '#3a4a5a'),
      box(0.26, 0.58, 0.46, 0, 0.85, 0, '#ff7a18'),
      box(0.1, 0.5, 0.1, 0, 0.85, 0.3, '#ff7a18'),
      box(0.1, 0.5, 0.1, 0, 0.85, -0.3, '#ff7a18'),
      ball(0.13, 0, 1.3, 0, '#d9a074', 1),
      cyl(0.16, 0.16, 0.12, 0, 1.44, 0, '#f2d02a', 8),
    ]),
  /** Heaps of spoil, steel and bricks left about a site. */
  dirtPile: () => bake([cone(2.6, 1.6, 0, 0.8, 0, '#7a5a3a', 8), cone(1.5, 1.0, 1.7, 0.5, 0.6, '#6f5236', 7)]),
  beams: () =>
    bake([
      box(4.4, 0.25, 0.3, 0, 0.15, -0.4, '#8a5038'),
      box(4.4, 0.25, 0.3, 0, 0.15, 0, '#7a4632'),
      box(4.4, 0.25, 0.3, 0, 0.15, 0.4, '#8a5038'),
      box(4.4, 0.25, 0.3, 0, 0.42, -0.2, '#7a4632'),
      box(4.4, 0.25, 0.3, 0, 0.42, 0.2, '#8a5038'),
      box(4.4, 0.25, 0.3, 0, 0.69, 0, '#7a4632'),
      box(0.3, 0.1, 1.2, -1.2, 0.03, 0, '#5a5e64'),
      box(0.3, 0.1, 1.2, 1.2, 0.03, 0, '#5a5e64'),
    ]),
  bricks: () => bake([box(1.5, 0.15, 1.2, 0, 0.08, 0, '#8a6a48'), box(1.3, 0.9, 1.0, 0, 0.6, 0, '#a84a3a'), box(1.3, 0.05, 1.0, 0, 1.08, 0, '#c8c4bc')]),
  /** A traffic cone. */
  cone: () => bake([box(0.42, 0.05, 0.42, 0, 0.03, 0, '#2a2a2e'), cone(0.17, 0.7, 0, 0.4, 0, '#ff6a18', 8), cyl(0.12, 0.13, 0.1, 0, 0.42, 0, '#ffffff', 8)]),
  /** A palm: a leaning ringed trunk and a crown of drooping fronds. */
  palm: () => {
    const parts: Part[] = [];
    let x = 0;
    for (let k = 0; k < 6; k++) {
      x = 0.05 * k * k;
      parts.push(cyl(0.2 - 0.02 * k, 0.22 - 0.02 * k, 1.25, x, 0.62 + 1.15 * k, 0, k % 2 ? '#7a5a3a' : '#8a6a48', 7));
    }
    const y = 0.62 + 1.15 * 5 + 0.7;
    for (let k = 0; k < 9; k++)
      parts.push({
        geo: new THREE.BoxGeometry(2.7, 0.04, 0.55).translate(1.35, 0, 0).rotateZ(-0.5).rotateY((k * Math.PI * 2) / 9).translate(x, y, 0),
        color: k % 2 ? '#3f9a45' : '#4aa84f',
      });
    parts.push(ball(0.17, x + 0.15, y - 0.1, 0.1, '#5a3a24', 0), ball(0.17, x - 0.1, y - 0.12, -0.1, '#5a3a24', 0));
    return bake(parts);
  },
  /** A beach umbrella (tinted per instance): a pole and a wide shallow canopy. */
  umbrella: () => bake([cyl(0.04, 0.04, 2.3, 0, 1.15, 0, '#f4f4f0', 6), cone(1.55, 0.5, 0, 2.4, 0, '#ffffff', 10)]),
  towel: () => bake([box(0.9, 0.03, 1.9, 0, 0.02, 0, '#ffffff'), box(0.9, 0.035, 0.18, 0, 0.022, 0.55, '#f0ece0')]),
  /** A sunbather lying on a towel (head toward +x): swimsuit and skin are separate meshes so each can be tinted. */
  lyingSuit: () => bake([box(0.34, 0.16, 0.4, -0.3, 0.13, 0, '#ffffff'), box(0.42, 0.17, 0.42, 0.1, 0.14, 0, '#ffffff')]),
  lyingSkin: () =>
    bake([
      box(0.62, 0.12, 0.32, -0.78, 0.1, 0, '#ffffff'),
      ball(0.13, 0.5, 0.15, 0, '#ffffff', 1),
      box(0.5, 0.09, 0.09, 0.06, 0.1, 0.3, '#ffffff'),
      box(0.5, 0.09, 0.09, 0.06, 0.1, -0.3, '#ffffff'),
    ]),
  /** A person standing (wading): suit and skin, tinted separately. */
  standSuit: () => bake([box(0.42, 0.6, 0.26, 0, 1.05, 0, '#ffffff'), box(0.4, 0.32, 0.26, 0, 0.62, 0, '#ffffff')]),
  standSkin: () =>
    bake([
      ball(0.14, 0, 1.58, 0, '#ffffff', 1),
      box(0.14, 0.5, 0.16, 0, 0.25, 0.1, '#ffffff'),
      box(0.14, 0.5, 0.16, 0, 0.25, -0.1, '#ffffff'),
      box(0.1, 0.55, 0.1, 0, 1.05, 0.28, '#ffffff'),
      box(0.1, 0.55, 0.1, 0, 1.05, -0.28, '#ffffff'),
    ]),
  /** A lifeguard tower on stilts, facing +x (the sea), with a ladder behind and a flag. */
  lifeguard: () =>
    bake([
      box(0.12, 2.2, 0.12, 0.85, 1.1, 0.85, '#8a6a48'),
      box(0.12, 2.2, 0.12, 0.85, 1.1, -0.85, '#8a6a48'),
      box(0.12, 2.2, 0.12, -0.85, 1.1, 0.85, '#8a6a48'),
      box(0.12, 2.2, 0.12, -0.85, 1.1, -0.85, '#8a6a48'),
      box(2.3, 0.14, 2.3, 0, 2.25, 0, '#a07a52'),
      box(1.7, 1.25, 1.7, -0.15, 2.95, 0, '#f4f2ea'),
      box(0.05, 0.55, 1.2, 0.72, 3.05, 0, '#3a4a5a'),
      box(2.4, 0.12, 2.4, -0.1, 3.65, 0, '#d63a2a'),
      box(0.05, 1.7, 0.05, -0.9, 4.5, 0.9, '#8a6a48'),
      box(0.02, 0.4, 0.7, -0.9, 5.2, 1.25, '#d63a2a'),
      box(0.06, 2.3, 0.06, -1.25, 1.15, 0.35, '#8a6a48'),
      box(0.06, 2.3, 0.06, -1.25, 1.15, -0.35, '#8a6a48'),
      box(0.06, 0.06, 0.7, -1.25, 0.5, 0, '#8a6a48'),
      box(0.06, 0.06, 0.7, -1.25, 1.1, 0, '#8a6a48'),
      box(0.06, 0.06, 0.7, -1.25, 1.7, 0, '#8a6a48'),
    ]),
  /** A beach volleyball court: two posts, a net and the lines in the sand. The net runs along z. */
  volleyball: () =>
    bake([
      box(0.09, 2.5, 0.09, 0, 1.25, 4.3, '#8a929c'),
      box(0.09, 2.5, 0.09, 0, 1.25, -4.3, '#8a929c'),
      box(0.03, 0.95, 8.4, 0, 2.0, 0, '#e8e8e4'),
      box(0.03, 0.08, 8.5, 0, 2.5, 0, '#f4f4f0'),
      box(18, 0.03, 0.08, 0, 0.03, 4.5, '#f4f4f0'),
      box(18, 0.03, 0.08, 0, 0.03, -4.5, '#f4f4f0'),
      box(0.08, 0.03, 9, 9, 0.03, 0, '#f4f4f0'),
      box(0.08, 0.03, 9, -9, 0.03, 0, '#f4f4f0'),
    ]),
  /** Two café tables with chairs (+x is toward the road). The parasols are a separate, tinted mesh. */
  cafeSet: () =>
    bake([
      cyl(0.5, 0.5, 0.05, 0, 0.76, -0.95, '#ece8e0', 14),
      cyl(0.05, 0.05, 0.74, 0, 0.37, -0.95, '#5a5e64', 6),
      cyl(0.5, 0.5, 0.05, 0, 0.76, 0.95, '#ece8e0', 14),
      cyl(0.05, 0.05, 0.74, 0, 0.37, 0.95, '#5a5e64', 6),
      box(0.42, 0.05, 0.42, 0.75, 0.46, -0.95, '#3a3d42'),
      box(0.42, 0.05, 0.42, -0.75, 0.46, -0.95, '#3a3d42'),
      box(0.42, 0.05, 0.42, 0.75, 0.46, 0.95, '#3a3d42'),
      box(0.42, 0.05, 0.42, -0.75, 0.46, 0.95, '#3a3d42'),
      box(0.05, 0.4, 0.4, 0.96, 0.7, -0.95, '#3a3d42'),
      box(0.05, 0.4, 0.4, -0.96, 0.7, -0.95, '#3a3d42'),
      box(0.05, 0.4, 0.4, 0.96, 0.7, 0.95, '#3a3d42'),
      box(0.05, 0.4, 0.4, -0.96, 0.7, 0.95, '#3a3d42'),
    ]),
  /** Café parasols over the two tables: a pole and a shallow cone canopy, tinted per instance. */
  parasol: () =>
    bake([
      cyl(0.035, 0.035, 2.4, 0, 1.2, -0.95, '#d8d4cc', 6),
      cone(1.35, 0.42, 0, 2.55, -0.95, '#ffffff', 10),
      cyl(0.035, 0.035, 2.4, 0, 1.2, 0.95, '#d8d4cc', 6),
      cone(1.35, 0.42, 0, 2.55, 0.95, '#ffffff', 10),
    ]),
  /** A sign post; the plate is separate so it can be tinted (street-name blue, stop red, speed-limit white...). */
  signPost: () => bake([cyl(0.045, 0.05, 2.7, 0, 1.35, 0, '#6a6e74', 6)]),
  signPlate: () => bake([box(0.04, 0.55, 0.7, 0.08, 2.35, 0, '#ffffff'), box(0.045, 0.22, 0.5, 0.07, 2.02, 0, '#ffffff')]),
  mailbox: () => bake([cyl(0.05, 0.05, 1.0, 0, 0.5, 0, '#4a4d52', 6), box(0.42, 0.36, 0.55, 0, 1.15, 0, '#2a5aa0'), cyl(0.2, 0.2, 0.55, 0, 1.33, 0, '#2a5aa0', 10)]),
  bikerack: () =>
    bake([
      box(0.05, 0.75, 0.05, 0, 0.38, -0.9, '#5a5e64'),
      box(0.05, 0.75, 0.05, 0, 0.38, 0, '#5a5e64'),
      box(0.05, 0.75, 0.05, 0, 0.38, 0.9, '#5a5e64'),
      box(0.05, 0.05, 2.0, 0, 0.75, 0, '#5a5e64'),
      // two parked bicycles
      wheel(0.55, 0.33, -0.45, 0.33, 0.04, '#222'),
      wheel(-0.55, 0.33, -0.45, 0.33, 0.04, '#222'),
      box(1.0, 0.05, 0.05, 0, 0.6, -0.45, '#c0392b'),
      wheel(0.55, 0.33, 0.45, 0.33, 0.04, '#222'),
      wheel(-0.55, 0.33, 0.45, 0.33, 0.04, '#222'),
      box(1.0, 0.05, 0.05, 0, 0.6, 0.45, '#2c7a7b'),
    ]),
  /** A newsstand / coffee kiosk with a striped awning. */
  kiosk: () =>
    bake([
      box(1.4, 2.2, 2.0, -0.2, 1.1, 0, '#3a4a5a'),
      box(0.06, 1.0, 1.6, 0.52, 1.35, 0, '#9fc4d8'),
      box(1.5, 0.08, 2.4, 0.2, 2.25, 0, '#c0392b'),
      box(0.5, 0.08, 2.2, 0.85, 2.05, 0, '#f4f0e6'),
      box(0.5, 0.05, 1.6, 0.6, 1.0, 0, '#8a5a3a'),
    ]),
  fountain: () =>
    bake([
      cyl(2.4, 2.5, 0.6, 0, 0.3, 0, '#b8b4aa', 16),
      cyl(2.1, 2.1, 0.08, 0, 0.62, 0, '#4a86b8', 16),
      cyl(0.35, 0.5, 1.1, 0, 0.9, 0, '#c8c4ba', 10),
      cyl(1.1, 1.1, 0.12, 0, 1.5, 0, '#b8b4aa', 12),
      cyl(0.1, 0.1, 0.8, 0, 1.9, 0, '#8ac4e8', 6),
    ]),
  /** Street light post; the lamp head is a separate emissive mesh. */
  lightPole: () => bake([cyl(0.09, 0.13, 6.2, 0, 3.1, 0, '#4a4d52', 6), box(1.5, 0.08, 0.1, 0.7, 6.15, 0, '#4a4d52')]),
  lightLamp: () => new THREE.BoxGeometry(0.7, 0.14, 0.32).translate(1.35, 6.05, 0),
  /** The lamp head once it has broken: the same shape, unlit (the lit one is hidden). */
  lampDead: () => bake([box(0.7, 0.14, 0.32, 1.35, 6.05, 0, '#2a2c30')]),
  /** Traffic signal pole on a corner: a mast arm reaching over the junction, a controller cabinet and a push button. */
  signalPole: () =>
    bake([
      cyl(0.1, 0.15, 5.7, 0, 2.85, 0, '#3a3d42', 8),
      box(3.2, 0.13, 0.13, 1.6, 5.55, 0, '#3a3d42'),
      box(0.12, 0.5, 0.12, 3.0, 5.3, 0, '#3a3d42'),
      box(0.42, 1.05, 0.55, -0.45, 0.53, 0, '#5a5e64'),
      box(0.1, 0.16, 0.1, 0.13, 1.15, 0.05, '#e8c547'),
    ]),
  /** The vehicle head, hung off the end of the arm; +x is the way it faces (toward approaching drivers). */
  signalHead: () =>
    bake([
      box(0.42, 1.38, 0.46, 0, 5.0, 0, '#1b1d20'),
      box(0.05, 1.75, 0.78, -0.24, 5.0, 0, '#0f1012'),
      box(0.36, 0.05, 0.42, 0.22, 5.55, 0, '#0f1012'),
      box(0.36, 0.05, 0.42, 0.22, 5.13, 0, '#0f1012'),
      box(0.36, 0.05, 0.42, 0.22, 4.71, 0, '#0f1012'),
    ]),
  lampRed: () => new THREE.CylinderGeometry(0.14, 0.14, 0.07, 16).rotateZ(Math.PI / 2).translate(0.21, 5.42, 0),
  lampYellow: () => new THREE.CylinderGeometry(0.14, 0.14, 0.07, 16).rotateZ(Math.PI / 2).translate(0.21, 5.0, 0),
  lampGreen: () => new THREE.CylinderGeometry(0.14, 0.14, 0.07, 16).rotateZ(Math.PI / 2).translate(0.21, 4.58, 0),
  /** The pedestrian signal box on the pole (+x is the way it faces). */
  pedHead: () => bake([box(0.3, 0.62, 0.46, 0.05, 2.55, 0, '#1b1d20'), box(0.34, 0.05, 0.5, 0.06, 2.9, 0, '#0f1012')]),
  pedLamp: () => new THREE.BoxGeometry(0.03, 0.44, 0.32).translate(0.21, 2.55, 0),
  /** A tree stripped of its leaves, or burnt (the colours are given): a trunk and a few bare branches, and a few ragged scraps of crown. */
  treeBare: (trunk: string, branch: string, scrap: string | null) => {
    const parts: Part[] = [cyl(0.15, 0.24, 3.2, 0, 1.6, 0, trunk, 5)];
    for (let k = 0; k < 6; k++)
      parts.push({ geo: new THREE.BoxGeometry(1.5, 0.1, 0.1).translate(0.75, 0, 0).rotateZ(0.7 + 0.15 * (k % 3)).rotateY(k * 1.05).translate(0, 2.4 + 0.35 * (k % 3), 0), color: branch });
    if (scrap) for (let k = 0; k < 3; k++) parts.push(ball(0.45, Math.cos(k * 2.1) * 0.9, 3.5 + 0.3 * k, Math.sin(k * 2.1) * 0.9, scrap, 0));
    return bake(parts);
  },
  /** What is left of a snapped tree: a short ragged trunk. */
  treeStump: () => bake([cyl(0.2, 0.28, 1.1, 0, 0.55, 0, '#5b4030', 5), cone(0.22, 0.4, 0, 1.25, 0, '#c9a56c', 5)]),
  /** A conifer for a forest tree that has been thrown down: a trunk and three tiers of needles. */
  pine: () => bake([cyl(0.2, 0.3, 2.4, 0, 1.2, 0, '#5b4030', 5), cone(2.0, 3.2, 0, 3.0, 0, '#3f7a3a', 6), cone(1.55, 3.0, 0, 4.5, 0, '#45853f', 6), cone(1.05, 2.8, 0, 5.9, 0, '#4d9044', 6)]),
  treeRound: () =>
    bake([
      cyl(0.16, 0.24, 2.6, 0, 1.3, 0, '#5b4030', 6),
      ball(1.7, 0, 3.7, 0, '#4f9a45', 1),
      ball(1.2, 0.9, 3.2, 0.3, '#5aa84f', 1),
      ball(1.1, -0.7, 3.4, -0.6, '#47893f', 1),
    ]),
  /** The street tree for lining a road: the same look with fewer triangles (the middle ball is fine, the two small ones are rough). */
  treeRoundLite: () =>
    bake([
      cyl(0.16, 0.24, 2.6, 0, 1.3, 0, '#5b4030', 5),
      ball(1.7, 0, 3.7, 0, '#4f9a45', 1),
      ball(1.2, 0.9, 3.2, 0.3, '#5aa84f', 0),
      ball(1.1, -0.7, 3.4, -0.6, '#47893f', 0),
    ]),
  /** The same tree seen from far off: a trunk and one rough ball. */
  treeRoundFar: () =>
    bake([
      cyl(0.16, 0.24, 2.6, 0, 1.3, 0, '#5b4030', 4),
      ball(2.0, 0.1, 3.7, 0, '#50984a', 0),
    ]),
  car: () =>
    bake([
      box(4.2, 0.65, 1.8, 0, 0.7, 0, '#ffffff'),
      box(2.3, 0.6, 1.62, -0.25, 1.28, 0, '#ffffff'),
      box(1.9, 0.42, 1.66, -0.25, 1.32, 0, '#1c2530'),
      wheel(1.3, 0.36, 0.9, 0.36, 0.26, '#15151a'),
      wheel(1.3, 0.36, -0.9, 0.36, 0.26, '#15151a'),
      wheel(-1.3, 0.36, 0.9, 0.36, 0.26, '#15151a'),
      wheel(-1.3, 0.36, -0.9, 0.36, 0.26, '#15151a'),
      box(0.08, 0.2, 0.4, 2.12, 0.75, 0.55, '#fff3c0'),
      box(0.08, 0.2, 0.4, 2.12, 0.75, -0.55, '#fff3c0'),
      box(0.08, 0.2, 0.4, -2.12, 0.75, 0.55, '#c0392b'),
      box(0.08, 0.2, 0.4, -2.12, 0.75, -0.55, '#c0392b'),
    ]),
  /** A street vendor's stall: a counter with goods on it and a striped awning (tinted by the instance colour), facing +x. */
  stall: () =>
    bake([
      box(0.9, 0.9, 1.7, 0, 0.45, 0, '#8a5a3a'),
      box(1.0, 0.06, 1.8, 0, 0.93, 0, '#6a4426'),
      box(0.06, 2.1, 0.06, -0.42, 1.05, 0.82, DARK_WOOD),
      box(0.06, 2.1, 0.06, -0.42, 1.05, -0.82, DARK_WOOD),
      box(0.06, 1.9, 0.06, 0.42, 0.95, 0.82, DARK_WOOD),
      box(0.06, 1.9, 0.06, 0.42, 0.95, -0.82, DARK_WOOD),
      box(1.3, 0.05, 2.0, 0, 2.1, 0, '#ffffff'),
      box(0.12, 0.28, 2.0, 0.68, 1.96, 0, '#ffffff'),
      box(0.3, 0.14, 0.3, 0.2, 1.03, 0.45, '#d9b04a'),
      box(0.26, 0.12, 0.26, 0.15, 1.02, -0.1, '#c0392b'),
      ball(0.13, 0.25, 1.1, -0.55, '#e67e22', 1),
      ball(0.12, 0.05, 1.08, -0.6, '#7fbf4f', 1),
      wheel(-0.45, 0.28, 0.95, 0.28, 0.06, '#3a2a1a'),
      wheel(-0.45, 0.28, -0.95, 0.28, 0.06, '#3a2a1a'),
    ]),
};

export type PropGeometryName = keyof typeof propGeometry;

/** Anything that holds numbered instances of named shapes and can say or change where one is. */
export interface Instanced {
  matrixAt(name: string, i: number, out: THREE.Matrix4): THREE.Matrix4;
  setMatrixAt(name: string, i: number, m: THREE.Matrix4): void;
}

/**
 * Street furniture that stands still, in squares of ground: each kind of thing is sorted into chunks (see `ChunkedInstances`), so the
 * renderer skips every chunk outside the view and nothing is drawn beyond `reach(name)` metres (a bin at that range is a speck). A single
 * instanced mesh per kind is drawn whole wherever the camera looks. The calls are those of `PropSet`: `add` before `build`, the number it
 * returns names the thing after.
 */
export class PropChunks implements Instanced {
  readonly group = new THREE.Group();
  private readonly sets = new Map<string, ChunkedInstances>();
  private readonly owned: (THREE.BufferGeometry | THREE.Material)[] = [];
  private static readonly WHITE = new THREE.Color(1, 1, 1);

  constructor(
    defs: Record<string, { geo: THREE.BufferGeometry; material?: THREE.Material }>,
    cell: number,
    reach: (name: string) => number,
  ) {
    const plain = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
    this.owned.push(plain);
    for (const [name, def] of Object.entries(defs)) {
      const mat = def.material ?? plain;
      this.owned.push(def.geo);
      if (def.material) this.owned.push(def.material);
      // (no far model: past `reach` the thing is not drawn at all)
      this.sets.set(name, new ChunkedInstances({ near: [{ geo: def.geo, mat }], far: [] }, cell, reach(name), reach(name)));
    }
  }

  add(name: string, x: number, y: number, z: number, rotY: number, scale = 1, tint: THREE.Color = PropChunks.WHITE): number {
    return this.sets.get(name)?.add(x, y, z, rotY, scale, tint) ?? -1;
  }

  /** Sorts what was added into chunks. Call once, after the last `add`. */
  build(): void {
    for (const set of this.sets.values()) {
      set.build();
      this.group.add(set.group);
    }
  }

  matrixAt(name: string, i: number, out: THREE.Matrix4): THREE.Matrix4 {
    return this.sets.get(name)?.matrixAt(i, out) ?? out;
  }

  setMatrixAt(name: string, i: number, m: THREE.Matrix4): void {
    this.sets.get(name)?.setMatrixAt(i, m);
  }

  setColor(name: string, i: number, color: THREE.Color): void {
    this.sets.get(name)?.setColor(i, color);
  }

  /** Chooses which chunks are drawn from where the camera is (call each frame). */
  update(camera: THREE.Vector3): void {
    for (const set of this.sets.values()) set.update(camera);
  }

  /** How many chunks are drawn now, over all kinds. */
  get drawn(): number {
    let n = 0;
    for (const set of this.sets.values()) n += set.drawn.near + set.drawn.far;
    return n;
  }

  dispose(): void {
    for (const set of this.sets.values()) set.dispose();
    for (const o of this.owned) o.dispose();
  }
}

/** A set of instanced meshes, one per named geometry, refilled each build (begin / add... / end). */
export class PropSet implements Instanced {
  readonly group = new THREE.Group();
  private readonly meshes = new Map<string, THREE.InstancedMesh>();
  private readonly counts = new Map<string, number>();
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private static readonly UP = new THREE.Vector3(0, 1, 0);
  private static readonly WHITE = new THREE.Color(1, 1, 1);

  constructor(
    defs: Record<string, { geo: THREE.BufferGeometry; material?: THREE.Material }>,
    private readonly capacity: number,
  ) {
    for (const [name, def] of Object.entries(defs)) {
      const mesh = new THREE.InstancedMesh(
        def.geo,
        def.material ?? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }),
        capacity,
      );
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.meshes.set(name, mesh);
      this.counts.set(name, 0);
      this.group.add(mesh);
    }
  }

  begin(): void {
    for (const k of this.counts.keys()) this.counts.set(k, 0);
  }

  /** Remembers how many instances of each kind there are now, so a later `rewind` can drop what was added after. */
  mark(): Map<string, number> {
    return new Map(this.counts);
  }

  rewind(mark: Map<string, number>): void {
    for (const [k, v] of mark) this.counts.set(k, v);
  }

  /** Adds an instance; returns its number among those of `name` (-1 if there is no room). */
  add(name: string, x: number, y: number, z: number, rotY: number, scale = 1, tint: THREE.Color = PropSet.WHITE): number {
    const mesh = this.meshes.get(name);
    const i = this.counts.get(name)!;
    if (!mesh || i >= this.capacity) return -1;
    this.m.compose(this.p.set(x, y, z), this.q.setFromAxisAngle(PropSet.UP, rotY), this.s.setScalar(scale));
    mesh.setMatrixAt(i, this.m);
    mesh.setColorAt(i, tint);
    this.counts.set(name, i + 1);
    return i;
  }

  /** The matrix of instance `i` of `name`. */
  matrixAt(name: string, i: number, out: THREE.Matrix4): THREE.Matrix4 {
    this.meshes.get(name)?.getMatrixAt(i, out);
    return out;
  }

  /** Moves instance `i` of `name` after the set was published; only that instance is uploaded. */
  setMatrixAt(name: string, i: number, m: THREE.Matrix4): void {
    const mesh = this.meshes.get(name);
    if (!mesh) return;
    mesh.setMatrixAt(i, m);
    mesh.instanceMatrix.addUpdateRange(i * 16, 16);
    mesh.instanceMatrix.needsUpdate = true;
  }

  /** Publishes the instances; with `from` (a mark), only those added since it are uploaded to the GPU. */
  end(from?: Map<string, number>): void {
    for (const [name, mesh] of this.meshes) {
      const to = this.counts.get(name)!;
      mesh.count = to;
      for (const a of [mesh.instanceMatrix, mesh.instanceColor!]) {
        a.clearUpdateRanges();
        if (from) {
          const start = from.get(name) ?? 0;
          if (to <= start) continue;
          a.addUpdateRange(start * a.itemSize, (to - start) * a.itemSize);
        }
        a.needsUpdate = true;
      }
    }
  }

  mesh(name: string): THREE.InstancedMesh | undefined {
    return this.meshes.get(name);
  }

  dispose(): void {
    for (const mesh of this.meshes.values()) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
  }
}
