import { describe, expect, it } from 'vitest';
import { walkPace } from '../sim/npcsim';
import { ACCESSORY, HAIR_STYLES, HAT_KIND, HUMAN_HEIGHT, HumanCrowd, humanGeometry, POSE, ragdollGeometry } from './human';
import * as THREE from 'three';

describe('the human model', () => {
  const g = humanGeometry();
  const pos = g.getAttribute('position');
  const tag = Array.from(g.getAttribute('aTag').array as Float32Array);
  const attr = (name: string) => tag.filter((_, i) => i % 3 === { aPart: 0, aBone: 1, aFeat: 2 }[name as 'aPart']);

  it('stands about 1.8 m tall on the ground, facing +x, and is a sensible size for thousands of instances', () => {
    g.computeBoundingBox();
    const box = g.boundingBox!;
    expect(box.min.y).toBeGreaterThanOrEqual(-0.001);
    expect(box.min.y).toBeLessThan(0.02); // the soles
    expect(box.max.y).toBeGreaterThan(1.75);
    expect(box.max.y).toBeLessThan(HUMAN_HEIGHT + 0.08); // the hat
    expect(box.max.x - box.min.x).toBeLessThan(0.7);
    expect(box.max.z - box.min.z).toBeGreaterThan(0.45); // shoulders wider than the chest is deep
    expect(pos.count).toBeGreaterThan(400);
    expect(pos.count).toBeLessThan(3500);
  });

  it('every vertex is tagged with a bone, a colour slot and a feature, from the slots the shader knows', () => {
    const bones = new Set(attr('aBone'));
    for (const b of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) expect(bones.has(b), `bone ${b}`).toBe(true);
    for (const b of bones) expect(b >= 0 && b <= 9 && Number.isInteger(b)).toBe(true);
    const parts = new Set(attr('aPart'));
    for (const p of parts) expect(p >= 0 && p <= 13 && Number.isInteger(p)).toBe(true);
    const feats = new Set(attr('aFeat'));
    for (let s = 1; s < HAIR_STYLES; s++) expect(feats.has(s), `hair style ${s}`).toBe(true);
    expect(feats.has(7)).toBe(true); // skirt
    expect(feats.has(9)).toBe(true); // hat
    for (const hat of [40, 41, 42]) expect(feats.has(hat), `hat kind ${hat}`).toBe(true); // cap, hard hat, fire helmet
    for (const acc of Object.values(ACCESSORY)) if (acc > 0) expect(feats.has(20 + acc), `accessory ${acc}`).toBe(true);
    expect(feats.has(0)).toBe(true);
  });

  it('the limbs hang where their joints are: legs from the hip, arms from the shoulder, each side on its own side', () => {
    const bone = attr('aBone');
    const y = Array.from(pos.array as Float32Array).filter((_, i) => i % 3 === 1);
    const z = Array.from(pos.array as Float32Array).filter((_, i) => i % 3 === 2);
    for (let i = 0; i < bone.length; i++) {
      if (bone[i] === 6 || bone[i] === 8) expect(z[i]).toBeGreaterThan(0); // the +z legs
      if (bone[i] === 7 || bone[i] === 9) expect(z[i]).toBeLessThan(0);
      if (bone[i] === 2 || bone[i] === 4) expect(z[i]).toBeGreaterThan(0.15);
      if (bone[i] === 3 || bone[i] === 5) expect(z[i]).toBeLessThan(-0.15);
      if (bone[i] >= 6) expect(y[i]).toBeLessThan(0.93); // nothing in a leg above the hip
      if (bone[i] === 8 || bone[i] === 9) expect(y[i]).toBeLessThan(0.5); // a shin is below the knee
    }
  });

  it('the crowd mesh takes per-person looks and poses, and a ragdoll has matching rigid parts', () => {
    const crowd = new HumanCrowd(8);
    const look = { shirt: new THREE.Color('#ff0000'), pants: new THREE.Color('#0000ff'), skin: new THREE.Color('#e0ac82'), hair: new THREE.Color('#222222'), hat: null, hairStyle: 2, longSleeves: true, skirt: false, acc: 0, accColor: null, hatKind: 0, stoop: false };
    crowd.set(0, new THREE.Matrix4(), look, 1.2, 0.8, 5, 1);
    crowd.set(1, new THREE.Matrix4().makeTranslation(3, 0, 0), { ...look, hairStyle: 0, hat: new THREE.Color('#00ff00'), skirt: true, acc: ACCESSORY.vest, accColor: new THREE.Color('#ff00ff'), hatKind: HAT_KIND.hard, stoop: true }, 0, 0, 7, 1, POSE.photo);
    crowd.finish(2);
    expect(crowd.mesh.count).toBe(2);
    const a = crowd.mesh.geometry.getAttribute('aAnim');
    expect(a.getX(0)).toBeCloseTo(1.2);
    expect(a.getY(0)).toBeCloseTo(0.8);
    const l = crowd.mesh.geometry.getAttribute('aLook');
    expect([l.getX(0), l.getY(0), l.getZ(0), l.getW(0)]).toEqual([2, 1, 0, 0]);
    expect([l.getX(1), l.getY(1), l.getW(1)]).toEqual([0, 1, 1]);
    expect(l.getZ(0)).toBe(0); // no hat
    expect(l.getZ(1) - 1).toBe(0x00ff00); // a hat, and its colour
    const e = crowd.mesh.geometry.getAttribute('aExtra');
    expect([e.getX(0), e.getY(0), e.getZ(0), e.getW(0)]).toEqual([0, 0, 0, 0]);
    expect(e.getX(1)).toBe(POSE.photo + 32); // a photo pose, and stooped
    expect(e.getY(1)).toBe(ACCESSORY.vest);
    expect(e.getZ(1) - 1).toBe(0xff00ff); // the colour of the vest
    expect(e.getW(1)).toBe(HAT_KIND.hard);
    const r = ragdollGeometry();
    for (const geo of [r.torso, r.head, r.leg]) expect(geo.getAttribute('position').count).toBeGreaterThan(20);
    crowd.dispose();
  });

  it('people walk at their own pace, within about a tenth of the standard one', () => {
    const paces = Array.from({ length: 400 }, (_, id) => walkPace(id));
    expect(Math.min(...paces)).toBeGreaterThanOrEqual(0.88);
    expect(Math.max(...paces)).toBeLessThanOrEqual(1.12);
    expect(new Set(paces.map((p) => p.toFixed(2))).size).toBeGreaterThan(15);
    const mean = paces.reduce((s, p) => s + p, 0) / paces.length;
    expect(mean).toBeGreaterThan(0.95);
    expect(mean).toBeLessThan(1.05);
  });

  it('the model for people far away has far fewer triangles but still has a body, a head and legs', () => {
    const full = humanGeometry();
    const far = humanGeometry(true);
    const tris = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute('position').count) / 3;
    expect(tris(far)).toBeLessThan(tris(full) * 0.5);
    const tag = far.getAttribute('aTag');
    const bones = new Set<number>();
    for (let i = 0; i < tag.count; i++) bones.add(tag.getY(i));
    for (const b of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) expect(bones.has(b)).toBe(true); // body, head, both arms, forearms, thighs and shins
    // nothing optional but the short hair (no hats, bags or other hairstyles)
    for (let i = 0; i < tag.count; i++) expect([0, 1]).toContain(tag.getZ(i));
    // and asking for the far model does not change the full one made afterwards
    expect(tris(humanGeometry())).toBe(tris(full));
  });
});
