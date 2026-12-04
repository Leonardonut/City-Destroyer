import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { walkPace } from './npcsim';
import { advanceTo, make } from './testkit';

vi.setConfig({ testTimeout: 120000 });

describe('people are spread over the town', () => {
  for (const theme of themes)
    it(`${theme.id}: no junction corner is packed, and no block is crammed, even on a busy evening`, () => {
      const sim = make(theme, 'spread');
      advanceTo(sim, 24, 20);
      const corner = new Map<number, number>();
      const block = new Map<number, number>();
      let outdoors = 0;
      for (const n of sim.npcs.npcs) {
        if (n.phase === 'outside' && n.node >= 0) corner.set(n.node, (corner.get(n.node) ?? 0) + 1);
        if (n.phase !== 'inside') outdoors++;
        const home = sim.growth.building(n.home);
        if (home) {
          const k = Math.floor(home.x / 100) * 10007 + Math.floor(home.z / 100);
          block.set(k, (block.get(k) ?? 0) + 1);
        }
      }
      expect(outdoors).toBeGreaterThan(50);
      expect(Math.max(...corner.values())).toBeLessThanOrEqual(16);
      expect(Math.max(...block.values())).toBeLessThanOrEqual(900);
      expect(block.size).toBeGreaterThan(15); // people live in a good many blocks, not a few
    });

  it('each person has their own walking pace', () => {
    const sim = make(themes[0], 'pace');
    const ids = sim.npcs.npcs.slice(0, 200).map((n) => n.id);
    const paces = ids.map(walkPace);
    expect(Math.max(...paces) - Math.min(...paces)).toBeGreaterThan(0.15);
  });
});
