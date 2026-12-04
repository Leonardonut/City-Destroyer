import * as THREE from 'three';
import type { Surface } from '../sim/surface';

/** What an explosion throws up from one kind of ground: the dust, and the colours and mix of the solid bits. */
export interface SurfaceLook {
  dust: THREE.Color[];
  chunk: THREE.Color[];
  chip: THREE.Color[];
  plate: THREE.Color[];
  /** Whole bricks (only where the ground is brick). */
  brick?: THREE.Color[];
  /** The share of the bits that are chunks, chips, plates and bricks (the rest are chips). */
  mix: { chunk: number; plate: number; brick: number };
  /** How fiercely it thrown (earth and sand are lighter than concrete). */
  fling: number;
}

const c = (list: string[]): THREE.Color[] => list.map((h) => new THREE.Color(h));

/** Debris and dust by what the ground is: dark asphalt chunks and gravel, pale concrete, dirt clods and turf, sand, stone, brick. (Water throws up spray, not debris.) */
export const LOOKS: Record<Exclude<Surface, 'water'>, SurfaceLook> = {
  asphalt: { dust: c(['#6f7074', '#5f6064', '#7c7d81', '#55565a']), chunk: c(['#2f3033', '#3b3c40', '#47484c', '#26272a']), chip: c(['#55565a', '#6a6b70', '#3c3d41']), plate: c(['#303135', '#3a3b3f']), mix: { chunk: 0.36, plate: 0.2, brick: 0 }, fling: 1 },
  concrete: { dust: c(['#cbc9c2', '#bbb9b2', '#d8d6cf', '#aba9a2']), chunk: c(['#a9a7a1', '#b8b6b0', '#9a9893']), chip: c(['#cfcdc6', '#b6b4ae']), plate: c(['#bdbbb4', '#aeaca6']), mix: { chunk: 0.34, plate: 0.28, brick: 0 }, fling: 1 },
  grass: { dust: c(['#7d6a52', '#6e5c46', '#8a7659', '#5f4f3b']), chunk: c(['#5b4531', '#6a513a', '#4c3a29']), chip: c(['#4a7a35', '#5b8a3f', '#3f6a2e']), plate: c(['#4f7f3a', '#3e6b2c']), mix: { chunk: 0.42, plate: 0.22, brick: 0 }, fling: 0.8 },
  dirt: { dust: c(['#8a6c4c', '#7a5e40', '#97785a', '#6a5036']), chunk: c(['#6b5238', '#5a432d', '#7a5f42']), chip: c(['#7d6444', '#6a5238']), plate: c(['#5e4630']), mix: { chunk: 0.6, plate: 0.05, brick: 0 }, fling: 0.8 },
  sand: { dust: c(['#d8c79a', '#cdbb8a', '#e2d3a8', '#bfae80']), chunk: c(['#c9b77f', '#bfab72']), chip: c(['#e0cf9d', '#d3c18a']), plate: c(['#c7b57c']), mix: { chunk: 0.15, plate: 0.02, brick: 0 }, fling: 0.7 },
  rock: { dust: c(['#9a9890', '#8a8880', '#a9a79f', '#77756e']), chunk: c(['#7d7b75', '#6b6963', '#8c8a84']), chip: c(['#9b9992', '#85837d']), plate: c(['#75736d']), mix: { chunk: 0.5, plate: 0.1, brick: 0 }, fling: 1 },
  brick: { dust: c(['#b08a78', '#9c7866', '#c09a86', '#8a6a58']), chunk: c(['#8e5240', '#7a4638']), chip: c(['#a4604a', '#8a4f3c']), plate: c(['#7d6a5e']), brick: c(['#9a4f3a', '#8c4636', '#a85a44']), mix: { chunk: 0.2, plate: 0.05, brick: 0.45 }, fling: 1 },
};

/** The colours of spray and mist where a blast falls on water. */
export const WATER = c(['#dff0ff', '#bfe0f7', '#ffffff', '#9fd0f0']);

/** What a broken street object or tree leaves: the colours, how many of the bits are long and thin (bars, splinters, branches; the rest are flat), their sizes and how far they fly. */
export const LITTER: Record<'metal' | 'wood' | 'branch' | 'leaf', { colors: THREE.Color[]; long: number; len: [number, number]; thin: [number, number]; flat: number; fling: number }> = {
  metal: { colors: c(['#5a5e64', '#7a7e84', '#3a3d42', '#8a8e94']), long: 0.4, len: [0.4, 1.1], thin: [0.04, 0.08], flat: 0.04, fling: 1 },
  wood: { colors: c(['#8a5a3a', '#a07a4a', '#6a4426', '#c9a56c']), long: 0.7, len: [0.3, 0.9], thin: [0.04, 0.1], flat: 0.05, fling: 1 },
  branch: { colors: c(['#5b4030', '#4a3326', '#6a4a36']), long: 0.9, len: [0.7, 1.8], thin: [0.05, 0.1], flat: 0.05, fling: 0.8 },
  leaf: { colors: c(['#4f9a45', '#5aa84f', '#47893f', '#8a9a3a']), long: 0, len: [0.1, 0.2], thin: [0.02, 0.03], flat: 0.02, fling: 0.5 },
};

/** The dry surface a bit comes from, drawn at random from the mix (the commoner a surface is in the list, the likelier). Null if the whole mix is water. */
export function pickSurface(surfaces: readonly Surface[], roll: number): Exclude<Surface, 'water'> | null {
  const dry = surfaces.filter((s): s is Exclude<Surface, 'water'> => s !== 'water');
  if (dry.length === 0) return null;
  return dry[Math.min(dry.length - 1, Math.floor(roll * dry.length))];
}
