import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { themes } from '../themes';
import { advanceTo, make } from '../sim/testkit';
import { BuildingsView } from './buildingsView';

vi.setConfig({ testTimeout: 420000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

/** The per-block 'power failed' times the view has written for the blocks it drew. */
const outages = (v: BuildingsView): number[] => {
  const box = (v as unknown as { box: THREE.InstancedMesh }).box;
  const a = box.geometry.getAttribute('aOutage') as THREE.InstancedBufferAttribute;
  return Array.from(a.array.slice(0, box.count));
};

describe('window lights and power', () => {
  it('a building that is damaged loses its power when the view sees it, and its lights have a time to flicker out by; healthy ones keep theirs', () => {
    const sim = make(modern, 'windows-power');
    advanceTo(sim, 30, 9);
    const g = sim.growth;
    const view = new BuildingsView(modern);
    view.update(10_000);
    view.sync(g, 10_000);
    // everything healthy: every block has power
    expect(outages(view).every((t) => t === 0)).toBe(true);
    const victim = g.buildings.find((b) => b.state === 'complete' && g.styleOf(b).shape !== 'park' && b.condition > 0.7)!;
    victim.condition = 0.3;
    g.touch();
    view.update(12_000);
    view.sync(g, 12_000);
    const failed = outages(view).filter((t) => t > 0);
    expect(failed.length).toBeGreaterThan(0);
    // (it failed now, on the window clock, not at some other time)
    for (const t of failed) expect(Math.abs(t - view.clock)).toBeLessThan(0.5);
    // later it is still the same moment (the lights do not flicker out afresh each time the city is redrawn)
    view.update(40_000);
    g.touch();
    view.sync(g, 40_000);
    for (const t of outages(view).filter((x) => x > 0)) expect(t).toBeLessThan(view.clock - 20);
    // repaired: power back
    victim.condition = 0.9;
    g.touch();
    view.sync(g, 41_000);
    expect(outages(view).every((t) => t === 0)).toBe(true);
    view.dispose();
  });

  it('a building that was already ruined when the city was first drawn has been dark for a long time', () => {
    const sim = make(modern, 'windows-ruin');
    advanceTo(sim, 30, 9);
    const g = sim.growth;
    const ruin = g.buildings.find((b) => b.state === 'complete' && g.styleOf(b).shape !== 'park')!;
    ruin.condition = 0.1;
    const view = new BuildingsView(modern);
    view.update(90_000);
    view.sync(g, 90_000);
    const times = outages(view).filter((t) => t > 0);
    expect(times.length).toBeGreaterThan(0);
    for (const t of times) expect(t).toBeLessThan(5);
    view.dispose();
  });
});
