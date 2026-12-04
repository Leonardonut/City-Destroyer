import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { generateTerrain } from '../sim/terrain';
import { themes } from '../themes';
import { LUNAR, Sky, skyUniforms, sunVector, type SkyParams } from './sky';
import { buildWater } from './water';

const modern = themes.find((t) => t.id === 'modern-metropolis')!;
const base = (hour: number, extra: Partial<SkyParams> = {}): SkyParams => {
  const night = hour < 5 || hour >= 20 ? 1 : hour < 7 ? 1 - (hour - 5) / 2 : hour >= 18 ? (hour - 18) / 2 : 0;
  return { hour, day: 3, night, warm: 4 * night * (1 - night), skyColor: modern.mood.skyColor, fogColor: modern.mood.fogColor, sunColor: modern.mood.sunColor, gloom: 0, fog: 0, rain: 0, flash: 0, ...extra };
};
const lum = (c: THREE.Color) => 0.3 * c.r + 0.59 * c.g + 0.11 * c.b;

describe('the sun and moon', () => {
  it('the sun rises in the east, is high at noon, sets in the west and is below the horizon at night', () => {
    const at = (h: number) => sunVector(h);
    expect(at(6).y).toBeCloseTo(0, 1);
    expect(at(6).x).toBeGreaterThan(0.9); // east
    expect(at(12).y).toBeGreaterThan(0.8);
    expect(at(18).y).toBeCloseTo(0, 1);
    expect(at(18).x).toBeLessThan(-0.9); // west
    expect(at(0).y).toBeLessThan(-0.5);
    expect(at(23).y).toBeLessThan(0);
    for (const h of [0, 3, 6, 9, 12, 15, 18, 21]) expect(at(h).length()).toBeCloseTo(1, 5);
  });

  it('a full moon is opposite the sun, a new moon is with it, and the moon is lit by its phase', () => {
    const sky = new Sky();
    sky.set(base(12, { day: LUNAR / 2 })); // full
    expect(sky.moonDirection.dot(sky.sunDirection)).toBeLessThan(-0.95);
    expect(sky.moonLit).toBeGreaterThan(0.99);
    sky.set(base(12, { day: 0 })); // new
    expect(sky.moonDirection.dot(sky.sunDirection)).toBeGreaterThan(0.95);
    expect(sky.moonLit).toBeLessThan(0.01);
    sky.set(base(12, { day: LUNAR / 4 })); // first quarter: half lit
    expect(sky.moonLit).toBeCloseTo(0.5, 1);
    sky.dispose();
  });
});

describe('the colour of the sky', () => {
  it('is blue and bright by day, orange at the horizon at dusk, and dark at night, with stars only at night', () => {
    const sky = new Sky();
    const u = sky.uniforms;
    sky.set(base(12));
    const noon = { z: u.uZenith.value.clone(), h: u.uHorizon.value.clone() };
    expect(noon.z.b).toBeGreaterThan(noon.z.r); // blue overhead
    expect(lum(noon.h)).toBeGreaterThan(lum(noon.z)); // paler at the horizon
    expect(u.uStars.value).toBe(0);
    expect(u.uSunUp.value).toBeGreaterThan(0.99);
    sky.set(base(18.9));
    const dusk = u.uHorizon.value.clone();
    expect(dusk.r).toBeGreaterThan(dusk.b * 0.9); // warm
    expect(dusk.r).toBeGreaterThan(noon.h.r * 0.8);
    expect(u.uTwilight.value).toBeGreaterThan(0.5);
    sky.set(base(23));
    expect(lum(u.uZenith.value)).toBeLessThan(0.03);
    expect(lum(u.uHorizon.value)).toBeLessThan(0.1);
    expect(u.uStars.value).toBeGreaterThan(0.9);
    expect(u.uSunUp.value).toBe(0);
    sky.dispose();
  });

  it('turns grey and dark in a storm, hides the stars and the sun, covers more of the sky, and the lightning lights it', () => {
    const sky = new Sky();
    const u = sky.uniforms;
    sky.set(base(13));
    const clearZ = lum(u.uZenith.value);
    const clearCover = u.uCover.value;
    sky.set(base(13, { gloom: 0.9, rain: 1 }));
    expect(lum(u.uZenith.value)).toBeLessThan(clearZ);
    expect(u.uCover.value).toBeGreaterThan(clearCover + 0.3);
    expect(u.uGloom.value).toBeGreaterThan(0.7);
    const grey = u.uHorizon.value;
    expect(Math.abs(grey.r - grey.b)).toBeLessThan(0.12); // colourless
    const stormLight = lum(u.uCloudLight.value);
    sky.set(base(13, { gloom: 0.9, rain: 1, flash: 1 }));
    expect(lum(u.uCloudLight.value)).toBeGreaterThan(stormLight);
    sky.set(base(23, { gloom: 0.9, rain: 1 }));
    expect(u.uStars.value).toBeLessThan(0.3);
    sky.dispose();
  });

  it('returns the horizon colour for the fog to take, which is the colour the dome shows at the horizon', () => {
    const sky = new Sky();
    for (const h of [3, 7, 12, 18.5, 22]) {
      const fog = sky.set(base(h));
      expect(fog.equals(sky.uniforms.uHorizon.value)).toBe(true);
    }
    sky.dispose();
  });
});

describe('the sea', () => {
  const terrain = generateTerrain(modern.terrain, 'sky-sea');
  const sea = () => buildWater(terrain, skyUniforms(), new THREE.Color('#4fb3c0'), new THREE.Color('#0b3a5c'));

  it('lies at the water level, knows how deep it is, and shares the sky it reflects', () => {
    const w = sea();
    expect(w.mesh.position.y).toBe(terrain.waterLevel);
    const mat = w.mesh.material as THREE.ShaderMaterial;
    const tex = mat.uniforms.uDepthTex.value as THREE.DataTexture;
    const n = terrain.cells + 1;
    expect(tex.image.width).toBe(n);
    // the height under water is stored relative to the water: negative where it is deep, positive on land
    let deep = 0;
    let land = 0;
    for (let k = 0; k < n * n; k += 37) {
      const h = THREE.DataUtils.fromHalfFloat((tex.image.data as Uint16Array)[k]);
      expect(h).toBeCloseTo(terrain.heights[k] - terrain.waterLevel, 1);
      if (h < -1) deep++;
      else if (h > 1) land++;
    }
    expect(deep).toBeGreaterThan(0);
    expect(land).toBeGreaterThan(0);
    // (the sky's own uniforms, so the sea changes with the sky)
    const u = skyUniforms();
    const shared = buildWater(terrain, u, new THREE.Color('#4fb3c0'), new THREE.Color('#0b3a5c'));
    expect((shared.mesh.material as THREE.ShaderMaterial).uniforms.uHorizon).toBe(u.uHorizon);
    w.dispose();
    shared.dispose();
  });

  it('follows the terrain when it is dug: the depth texture is read again', () => {
    const w = sea();
    const tex = (w.mesh.material as THREE.ShaderMaterial).uniforms.uDepthTex.value as THREE.DataTexture;
    const k = Math.floor((terrain.cells + 1) ** 2 / 2);
    const before = terrain.heights[k];
    terrain.heights[k] = terrain.waterLevel - 6;
    w.refresh();
    expect(THREE.DataUtils.fromHalfFloat((tex.image.data as Uint16Array)[k])).toBeCloseTo(-6, 1);
    terrain.heights[k] = before;
    w.dispose();
  });
});
