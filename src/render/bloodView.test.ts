import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Ground } from '../sim/ground';
import { RagdollWorld, type Splash } from '../sim/physics';
import { BloodView, MAX_DECALS } from './bloodView';
import { VehicleSet } from './vehicleSet';

const ground = { y: () => 0 } as unknown as Ground;
const wall = (amount: number, x = 0): Splash => ({ id: 1, x, y: 1.2, z: 0, nx: -1, ny: 0, nz: 0, amount, surface: 'wall' });
const look = { shirt: '#335577', pants: '#222222', hat: null, skin: 0 };

describe('blood', () => {
  it('a hit sprays drops the way it was thrown, marks the surface it hit, and a harder hit makes more and bigger marks', () => {
    const light = new BloodView();
    light.splash(wall(0.15), ground);
    const hard = new BloodView();
    hard.splash(wall(1), ground);
    expect(light.counts.drops).toBeGreaterThan(5);
    expect(hard.counts.drops).toBeGreaterThan(light.counts.drops * 3);
    expect(light.counts.decals).toBe(1);
    expect(hard.counts.decals).toBeGreaterThan(1);
    // the marks are different from one another (never copy-pasted): size, turn and shape
    const many = new BloodView();
    for (let i = 0; i < 30; i++) many.splash(wall(0.6, i * 3), ground);
    const decals = (many as unknown as { decals: { size: number; rot: number; tile: number }[] }).decals;
    expect(new Set(decals.map((d) => d.size.toFixed(2))).size).toBeGreaterThan(20);
    expect(new Set(decals.map((d) => d.rot.toFixed(2))).size).toBeGreaterThan(20);
    expect(new Set(decals.map((d) => d.tile)).size).toBeGreaterThan(4);
    // drops fly, fall and are gone, some leaving small marks on the ground
    hard.sync(0.1, null, ground);
    const flying = hard.counts.drops;
    expect(flying).toBeGreaterThan(0);
    for (let t = 0; t < 4; t += 0.1) hard.sync(0.1, null, ground);
    expect(hard.counts.drops).toBe(0);
    // a spray in the air (a body torn by a blast) marks only the ground round it, and only when it is a big one
    const air = new BloodView();
    air.splash({ ...wall(0.1), surface: 'air' }, ground);
    expect(air.counts.decals).toBe(0);
    air.splash({ ...wall(1), surface: 'air' }, ground);
    expect(air.counts.decals).toBeGreaterThan(0);
  });

  it('with blood off nothing bleeds, and turning it off clears what was there', () => {
    const b = new BloodView();
    b.splash(wall(1), ground);
    expect(b.counts.decals).toBeGreaterThan(0);
    b.enabled = false;
    expect(b.counts.decals).toBe(0);
    expect(b.counts.drops).toBe(0);
    b.splash(wall(1), ground);
    expect(b.counts.decals + b.counts.drops).toBe(0);
    b.enabled = true;
    b.splash(wall(1), ground);
    expect(b.counts.decals).toBeGreaterThan(0);
  });

  it('there is a hard limit on how many marks there are, the oldest go first, and every mark fades away in the end', () => {
    const b = new BloodView();
    for (let i = 0; i < MAX_DECALS + 120; i++) b.splash({ ...wall(0.3, i), surface: 'ground' }, ground);
    expect(b.counts.decals).toBeLessThanOrEqual(MAX_DECALS);
    expect(b.counts.decals).toBeGreaterThan(MAX_DECALS - 10);
    b.sync(0.1, null, ground);
    const mesh = b.group.children[0] as THREE.InstancedMesh;
    expect(mesh.count).toBe(b.counts.decals);
    // they fade out (alpha falls to nothing before they are removed), and are removed
    const alpha = () => (mesh.geometry.getAttribute('aDecal') as THREE.InstancedBufferAttribute).getX(0);
    expect(alpha()).toBe(1);
    for (let t = 0; t < 75; t += 1) b.sync(1, null, ground);
    expect(alpha()).toBeLessThan(1);
    for (let t = 0; t < 130; t += 1) b.sync(1, null, ground);
    expect(b.counts.decals).toBe(0);
  });

  it('a pool spreads slowly under a hurt body that lies still and does not get up, and not under one that is unhurt', () => {
    const world = new RagdollWorld(() => 0);
    world.spawn(5, look, 'dead', 0, 0, 0, 0, { x: 1, y: 2, z: 0 }, { wound: 0.9 });
    world.spawn(6, look, 'dead', 6, 0, 0, 0, { x: 1, y: 2, z: 0 }, { wound: 0 });
    const b = new BloodView();
    for (let t = 0; t < 6; t += 1 / 30) {
      world.step(1 / 30);
      b.sync(1 / 30, world, ground);
    }
    expect(b.counts.pools).toBe(1);
    const pool = [...(b as unknown as { pools: Map<number, { size: number; age: number }> }).pools.values()][0];
    const size = (p: { size: number; age: number }) => p.size * (0.15 + 0.85 * (1 - Math.exp(-p.age / (28 / 3))));
    const early = size(pool);
    for (let t = 0; t < 20; t += 1) b.sync(1, world, ground);
    expect(size(pool)).toBeGreaterThan(early * 1.5);
    expect(b.counts.pools).toBe(1);
  });
});

describe('parked motorcycles', () => {
  it('a motorcycle on the road has its rider on it; a parked or wrecked one is drawn without, on a mesh of its own with fewer triangles', () => {
    const set = new VehicleSet();
    set.begin(0);
    const m = new THREE.Matrix4();
    set.add({ kind: 'motorcycle', color: 0x2255aa }, m, {});
    set.add({ kind: 'motorcycle', color: 0x2255aa }, m, { empty: true });
    set.add({ kind: 'sedan', color: 0x2255aa }, m, { empty: true });
    set.end();
    const meshes = set.group.children.filter((c) => (c as THREE.InstancedMesh).count === 1) as THREE.InstancedMesh[];
    const tris = meshes.map((x) => x.geometry.getAttribute('position').count);
    const bike = meshes.filter((x) => x.geometry.getAttribute('position').count < 1000).sort((a, b) => a.geometry.getAttribute('position').count - b.geometry.getAttribute('position').count);
    expect(bike.length).toBeGreaterThanOrEqual(2);
    expect(bike[0].geometry.getAttribute('position').count).toBeLessThan(bike[1].geometry.getAttribute('position').count); // (no rider)
    expect(tris.length).toBe(3);
    expect(set.drawn().motorcycle).toBe(1);
    expect(set.drawn()['motorcycle-empty']).toBe(1);
  });
});

describe('damaged vehicles', () => {
  it('carry their damage, the parts torn off, the scorching and a seed to the shader, and an undamaged one carries none', () => {
    const set = new VehicleSet();
    set.begin(0);
    const m = new THREE.Matrix4();
    set.add({ kind: 'sedan', color: 0x3366aa }, m, { damage: 0.7, parts: 5, scorch: 0.4, seed: 2 });
    set.add({ kind: 'sedan', color: 0x3366aa }, m, {});
    set.end();
    const mesh = set.group.children.find((c) => (c as THREE.InstancedMesh).count === 2) as THREE.InstancedMesh;
    const a = mesh.geometry.getAttribute('aDmg') as THREE.InstancedBufferAttribute;
    expect([a.getX(0), a.getY(0), a.getZ(0), a.getW(0)].map((v) => Math.round(v * 10) / 10)).toEqual([0.7, 5, 0.4, 2]);
    expect([a.getX(1), a.getY(1), a.getZ(1)]).toEqual([0, 0, 0]);
    // and the material patches the shader (cracked glass, missing panels, soot)
    const mat = mesh.material as THREE.MeshStandardMaterial;
    const shader = { uniforms: {} as Record<string, unknown>, vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader: '#include <common>\n#include <color_fragment>' };
    mat.onBeforeCompile(shader as never, {} as never);
    expect(shader.vertexShader).toContain('aDmg');
    expect(shader.fragmentShader).toContain('pm & 32');
    expect(shader.fragmentShader).toContain('gone = true');
    expect(shader.uniforms.uDim).toBeDefined();
  });
});
