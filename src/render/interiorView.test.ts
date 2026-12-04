import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Building } from '../sim/growth';
import type { Solid } from '../sim/physics';
import { InteriorView } from './interiorView';

const FH = 3.4;
const shell = (b: Building): Solid[] => [{ id: b.id, x: b.x, z: b.z, w: b.w, d: b.d, y0: b.groundY, y1: b.groundY + b.floors * FH, angle: b.angle }];
const building = (id: number, x: number, hit: boolean): Building =>
  ({ id, x, z: 0, w: 20, d: 16, angle: 0, groundY: 0, floors: 12, targetFloors: 12, state: 'complete', type: 'commercial', dents: hit ? [{ x: x + 9, y: 14, z: 0, r: 4, n: { x: 1, y: 0, z: 0 } }] : undefined }) as unknown as Building;

describe('the insides drawn through holes', () => {
  it('draw nothing for whole buildings, fill in the damaged ones near the camera, and leave far ones alone', () => {
    const view = new InteriorView(FH, shell);
    const cam = new THREE.Vector3(0, 10, 60);
    view.sync([building(1, 0, false)], 1, cam);
    expect(view.count).toBe(0);
    view.sync([building(1, 0, true)], 2, cam);
    const one = view.count;
    expect(one).toBeGreaterThan(100);
    // the same holes again change nothing; a second damaged building adds its own
    view.sync([building(1, 0, true)], 3, cam);
    expect(view.count).toBe(one);
    view.sync([building(1, 0, true), building(2, 60, true)], 4, cam);
    expect(view.count).toBeGreaterThan(one);
    // a damaged building a long way off is not worth drawing
    const far = new InteriorView(FH, shell);
    far.sync([building(3, 5000, true)], 1, cam);
    expect(far.count).toBe(0);
    // night lights the rooms
    view.setNight(1);
    expect((view.group.children[0] as THREE.InstancedMesh).material as THREE.MeshStandardMaterial).toHaveProperty('emissiveIntensity', 0.55);
    view.dispose();
    far.dispose();
  });
});
