import type { DistrictType } from '../themes/schema';

/** What a building is used for, which decides the furniture inside it. */
export type Use = 'home' | 'office' | 'shop' | 'civic' | 'industrial';

/** The kinds of furniture there are, with the size of each (metres: along x, up, along z). */
export const FURNITURE: Record<string, { w: number; h: number; d: number; colors: readonly number[] }> = {
  bed: { w: 2.0, h: 0.6, d: 1.5, colors: [0xd8d2c4, 0x8a9fb8, 0xb8a090] },
  sofa: { w: 2.0, h: 0.85, d: 0.9, colors: [0x6a7a8c, 0x8c6a5a, 0x5a6a5a] },
  table: { w: 1.4, h: 0.75, d: 0.9, colors: [0x8a6a4a, 0xb89a72, 0x5a4a3a] },
  chair: { w: 0.5, h: 0.9, d: 0.5, colors: [0x7a5a3a, 0x3a4a5a, 0x9a3a3a] },
  shelf: { w: 1.0, h: 1.9, d: 0.35, colors: [0x8a6a4a, 0x6a5a4a, 0xb0b0a8] },
  cabinet: { w: 0.9, h: 1.1, d: 0.5, colors: [0x9a9a92, 0x7a6a5a, 0x6a7a7a] },
  desk: { w: 1.5, h: 0.75, d: 0.75, colors: [0x8a8a82, 0x9a7a52, 0x5a5a5a] },
  counter: { w: 2.4, h: 1.0, d: 0.7, colors: [0xa8a49a, 0x7a5a3a] },
  crate: { w: 0.9, h: 0.9, d: 0.9, colors: [0xa07a4a, 0x8a6a3a] },
  barrel: { w: 0.6, h: 0.9, d: 0.6, colors: [0x3a5a8a, 0x8a3a2a, 0x5a5a5a] },
  bench: { w: 1.8, h: 0.5, d: 0.5, colors: [0x8a6a4a, 0x6a6a62] },
  machine: { w: 1.6, h: 1.4, d: 1.0, colors: [0x4a6a8a, 0x8a8a3a, 0x6a6a72] },
};

/** What fills the rooms of each kind of building (more of the first kinds). */
export const KITS: Record<Use, readonly string[]> = {
  home: ['bed', 'sofa', 'table', 'chair', 'chair', 'shelf', 'cabinet'],
  office: ['desk', 'chair', 'desk', 'chair', 'shelf', 'cabinet', 'table'],
  shop: ['shelf', 'shelf', 'counter', 'crate', 'crate', 'cabinet'],
  civic: ['desk', 'chair', 'bench', 'shelf', 'table', 'chair'],
  industrial: ['crate', 'crate', 'barrel', 'machine', 'shelf', 'barrel'],
};

/** What a building of a district type is used for. */
export const useOf = (type: DistrictType): Use =>
  type === 'residential' || type === 'rich' || type === 'slums' ? 'home' : type === 'commercial' ? 'office' : type === 'civic' ? 'civic' : 'industrial';
