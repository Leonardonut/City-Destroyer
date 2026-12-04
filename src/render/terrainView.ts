import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { maskAt } from '../sim/urban';
import { heightAt, type Terrain } from '../sim/terrain';
import type { Theme } from '../themes/schema';
import type { SkyUniforms } from './sky';
import { ChunkedInstances } from './chunked';
import { buildWater } from './water';

export interface TerrainView {
  group: THREE.Group;
  /** Hides trees whose flag is set (cleared for roads/lots). Safe to call repeatedly with a growing mask. */
  setCleared(cleared: Uint8Array): void;
  /** Paves the ground where the city is dense (mask from urbanMask) and removes trees standing on it. */
  setUrban(mask: Float32Array): void;
  /** Applies terraforming: reshapes the mesh (and its colours) where the ground was worked since the last call. */
  refresh(): void;
  /** Moves the waves on (`seconds` is a wall clock). */
  animate(seconds: number): void;
  /** Chooses which trees are drawn in full, simple or not at all, from where the camera is (call each frame). */
  cull(camera: THREE.Vector3): void;
}

/**
 * Detail the vertex colours do not have: soft patches of lusher and drier grass across the land, a fine grain, and darker wet ground at
 * the water's edge. Read from the world position, so it does not swim, and at no cost in geometry.
 */
const DETAIL_DECL = /* glsl */ `
varying vec3 vWorldPos;
uniform float uWater;
float th(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float tn(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(th(i), th(i + vec2(1.0, 0.0)), f.x), mix(th(i + vec2(0.0, 1.0)), th(i + vec2(1.0, 1.0)), f.x), f.y);
}
float tf(vec2 p) { return 0.5 * tn(p) + 0.3 * tn(p * 2.03 + 5.1) + 0.2 * tn(p * 4.1 + 9.7); }
`;
const DETAIL_MAIN = /* glsl */ `
{
  vec2 q = vWorldPos.xz;
  float broad = tf(q * 0.007);
  float mid = tf(q * 0.045 + 7.0);
  float fine = 0.5 * tn(q * 1.3) + 0.5 * tn(q * 3.9 + 3.0);
  vec3 c = diffuseColor.rgb;
  // grass is lush in some places and dry and yellow in others
  float grass = clamp((c.g - max(c.r, c.b)) * 7.0, 0.0, 1.0);
  c = mix(c, c * vec3(1.2, 1.02, 0.62), grass * smoothstep(0.5, 0.78, broad) * 0.75);
  c = mix(c, c * vec3(0.8, 0.95, 0.8), grass * (1.0 - smoothstep(0.2, 0.5, broad)) * 0.5);
  c *= 1.0 + (broad - 0.5) * 0.24 + (mid - 0.5) * 0.16 + (fine - 0.5) * 0.12;
  // wet ground just above the water
  float up = vWorldPos.y - uWater;
  c *= 1.0 - 0.3 * (1.0 - smoothstep(0.0, 1.1, up)) * step(-0.4, up);
  diffuseColor.rgb = c;
}
`;

const EARTH = new THREE.Color('#8b6b47');
const CHAR = new THREE.Color('#2a2420');

/**
 * The land is drawn in square tiles that share the one set of vertices (so reshaping the ground moves them all) but each have their own
 * index list, in three levels of detail: every cell, every second cell, every fourth. A tile is drawn at the level its distance from
 * the camera asks for, and the renderer skips the ones outside the view; one mesh of every cell was drawn in full wherever the camera
 * was looking. The levels are chosen far enough out that the small gaps where two levels meet are under a pixel wide.
 */
export const TILE_LOD = [650, 1300] as const;

/** Index list for the cells of one tile at a level of detail (every `step`th vertex). */
function tileIndex(n: number, i0: number, j0: number, cellsPerSide: number, step: number): Uint32Array {
  const q = cellsPerSide / step;
  const out = new Uint32Array(q * q * 6);
  let k = 0;
  for (let j = 0; j < q; j++)
    for (let i = 0; i < q; i++) {
      const a = (j0 + j * step) * n + (i0 + i * step);
      const d = step * n;
      out[k++] = a;
      out[k++] = a + d;
      out[k++] = a + step;
      out[k++] = a + step;
      out[k++] = a + d;
      out[k++] = a + d + step;
    }
  return out;
}

/** Whether forest tree number `i` is a broadleaf (about one in three) rather than a conifer. */
export const isBroadleaf = (i: number): boolean => Math.abs((Math.sin(i * 12.9898 + 4.1) * 43758.5453) % 1) < 0.34;

/** Builds terrain mesh, water plane and instanced trees. Call disposeGroup(group) before discarding. */
export function buildTerrainView(terrain: Terrain, theme: Theme, sky: SkyUniforms): TerrainView {
  const trees = terrain.trees;
  const { cells, cellSize, size, heights, waterLevel, maxHeight } = terrain;
  const pal = Object.fromEntries(
    Object.entries(theme.terrain.palette).map(([k, v]) => [k, new THREE.Color(v)]),
  ) as Record<keyof Theme['terrain']['palette'], THREE.Color>;
  const n = cells + 1;
  const group = new THREE.Group();

  // Terrain: vertex-coloured by height band, with steep slopes turning to rock (and bare earth where it has been worked).
  const pos = new Float32Array(n * n * 3);
  const col = new Float32Array(n * n * 3);
  const c = new THREE.Color();
  /** The natural colour of vertex (i, j) from its height and slope, into `c`. */
  const paint = (i: number, j: number): void => {
    const k = j * n + i;
    const h = heights[k];
    const dx = heights[j * n + Math.min(i + 1, cells)] - heights[j * n + Math.max(i - 1, 0)];
    const dz = heights[Math.min(j + 1, cells) * n + i] - heights[Math.max(j - 1, 0) * n + i];
    const slope = Math.hypot(dx, dz) / (2 * cellSize);
    const rel = h / maxHeight;
    const beach = waterLevel + 0.03 * maxHeight;
    if (h < waterLevel) c.copy(pal.deepWater).lerp(pal.sand, Math.min(1, h / waterLevel));
    else if (h < beach) c.copy(pal.sand);
    else c.copy(pal.grass).lerp(pal.rock, smooth(0.55, 0.8, rel)).lerp(pal.snow, smooth(0.85, 0.95, rel));
    if (h >= beach) c.lerp(pal.rock, smooth(0.35, 0.7, slope));
    const earth = terrain.earth?.[k] ?? 0;
    if (earth > 0 && h >= waterLevel - 1.5) c.lerp(EARTH, earth);
    const char = terrain.char?.[k] ?? 0;
    if (char > 0 && h >= waterLevel - 1.5) c.lerp(CHAR, 0.92 * char);
  };
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      pos.set([(i - cells / 2) * cellSize, heights[k], (j - cells / 2) * cellSize], k * 3);
      paint(i, j);
      col.set([c.r, c.g, c.b], k * 3);
    }
  }
  const baseCol = col.slice();
  // (the vertices live in this geometry, which is never drawn: the tiles share its attributes)
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const colorAttr = new THREE.BufferAttribute(col, 3);
  geo.setAttribute('color', colorAttr);
  const all = new Uint32Array(cells * cells * 6);
  {
    let k = 0;
    for (let j = 0; j < cells; j++)
      for (let i = 0; i < cells; i++) {
        const a = j * n + i;
        all.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], k); // CCW seen from above (+y)
        k += 6;
      }
  }
  geo.setIndex(new THREE.BufferAttribute(all, 1));
  geo.computeVertexNormals();
  geo.setIndex(null);
  const landMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, flatShading: false });
  landMat.onBeforeCompile = (shader) => {
    shader.uniforms.uWater = { value: waterLevel };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', ['#include <common>', 'varying vec3 vWorldPos;'].join(String.fromCharCode(10)))
      .replace('#include <begin_vertex>', ['#include <begin_vertex>', 'vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'].join(String.fromCharCode(10)));
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', ['#include <common>', DETAIL_DECL].join(String.fromCharCode(10)))
      .replace('#include <color_fragment>', ['#include <color_fragment>', DETAIL_MAIN].join(String.fromCharCode(10)));
  };
  landMat.customProgramCacheKey = () => 'godtown-land-v1';
  // the tiles: 48 cells a side where the map allows (else 32, else the whole map), three levels each
  const side = cells % 48 === 0 ? 48 : cells % 32 === 0 ? 32 : cells;
  const steps = side % 4 === 0 ? [1, 2, 4] : [1];
  const tilesPerSide = cells / side;
  const tiles: { x: number; z: number; levels: THREE.Mesh[]; shown: number }[] = [];
  // (a tile's bounds reach well above and below the ground, so reshaping it never leaves it culled by mistake)
  const lowest = -40;
  const highest = maxHeight * 1.5 + 80;
  for (let tj = 0; tj < tilesPerSide; tj++)
    for (let ti = 0; ti < tilesPerSide; ti++) {
      const cx = ((ti + 0.5) * side - cells / 2) * cellSize;
      const cz = ((tj + 0.5) * side - cells / 2) * cellSize;
      const levels = steps.map((step, level) => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', geo.getAttribute('position'));
        g.setAttribute('normal', geo.getAttribute('normal'));
        g.setAttribute('color', geo.getAttribute('color'));
        g.setIndex(new THREE.BufferAttribute(tileIndex(n, ti * side, tj * side, side, step), 1));
        g.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, (lowest + highest) / 2, cz), Math.hypot((side * cellSize) / 2, (side * cellSize) / 2, (highest - lowest) / 2));
        const mesh = new THREE.Mesh(g, landMat);
        mesh.visible = level === 0;
        group.add(mesh);
        return mesh;
      });
      tiles.push({ x: cx, z: cz, levels, shown: 0 });
    }

  // Water: oversized so the horizon fades into fog instead of showing an edge; it reflects the sky and knows how deep it is.
  const water = buildWater(terrain, sky, pal.water.clone().lerp(pal.sand, 0.2).lerp(new THREE.Color('#5fd0c8'), 0.3), pal.deepWater.clone().lerp(new THREE.Color('#1f78a0'), 0.4));
  group.add(water.mesh);

  // Seabed beyond the map edge, same colour as the terrain's deep-water edge, so the transparent sea has no visible border.
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(size * 16, size * 16).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: pal.deepWater, roughness: 1 }),
  );
  floor.position.y = -0.1;
  group.add(floor);

  // Trees: tiered conifers and rounded broadleaf trees, which sway a little in the wind. They are sorted into chunks (a chunk off screen costs
  // nothing), drawn in full near the camera and as a few triangles further off, and not at all in the far haze: the forest is thousands of trees.
  const shade = (g: THREE.BufferGeometry, top: number): THREE.BufferGeometry => {
    // darker toward the foot of the crown, lighter at the tips
    const pos = g.getAttribute('position');
    const col = new Float32Array(pos.count * 3);
    for (let v = 0; v < pos.count; v++) col.fill(0.62 + 0.38 * Math.min(1, Math.max(0, (pos.getY(v) - 1.4) / top)), v * 3, v * 3 + 3);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  };
  const strip = (g: THREE.BufferGeometry): THREE.BufferGeometry => {
    g.deleteAttribute('uv');
    return g.index ? g.toNonIndexed() : g;
  };
  const trunkGeo = new THREE.CylinderGeometry(0.3, 0.45, 2.4, 5).translate(0, 1.2, 0);
  const coniferNear = shade(
    mergeGeometries([
      strip(new THREE.ConeGeometry(2.0, 3.2, 6, 1, true).translate(0, 3.0, 0)),
      strip(new THREE.ConeGeometry(1.55, 3.0, 6, 1, true).rotateY(0.4).translate(0, 4.5, 0)),
      strip(new THREE.ConeGeometry(1.05, 2.8, 6).rotateY(0.9).translate(0, 5.9, 0)),
    ])!,
    5,
  );
  const coniferFar = shade(strip(new THREE.ConeGeometry(1.9, 6.4, 5, 1, true).translate(0, 4.4, 0)), 5);
  const broadNear = shade(
    mergeGeometries([
      strip(new THREE.IcosahedronGeometry(1, 1).scale(2.1, 1.75, 2.1).translate(0, 4.0, 0)),
      strip(new THREE.IcosahedronGeometry(1, 0).scale(1.45, 1.25, 1.45).translate(0.7, 5.1, -0.3)),
      strip(new THREE.IcosahedronGeometry(1, 0).scale(1.3, 1.1, 1.3).translate(-0.8, 4.7, 0.5)),
    ])!,
    4,
  );
  const broadFar = shade(strip(new THREE.IcosahedronGeometry(1, 0).scale(2.3, 2.1, 2.3).translate(0, 4.6, 0)), 4);
  const sway = { value: 0 };
  const crown = (key: string): THREE.MeshStandardMaterial => {
    const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, flatShading: true, roughness: 0.9 });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uSway = sway;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', ['#include <common>', 'uniform float uSway;'].join(String.fromCharCode(10)))
        .replace(
          '#include <begin_vertex>',
          [
            '#include <begin_vertex>',
            '// the crown leans with the gusts, more at the top, each tree on its own beat',
            'float ph = instanceMatrix[3].x * 0.17 + instanceMatrix[3].z * 0.11;',
            'float gust = sin(uSway * 1.3 + ph) * 0.6 + sin(uSway * 2.9 + ph * 1.7) * 0.4;',
            'transformed.x += gust * 0.07 * max(transformed.y - 2.0, 0.0);',
            'transformed.z += cos(uSway * 1.1 + ph) * 0.04 * max(transformed.y - 2.0, 0.0);',
          ].join(String.fromCharCode(10)),
        );
    };
    mat.customProgramCacheKey = () => `godtown-crown-${key}-v1`;
    return mat;
  };
  const trunkMat = new THREE.MeshStandardMaterial({ color: theme.terrain.trunkColor });
  const coniferMat = crown('conifer');
  const broadMat = crown('broad');
  const CHUNK = 160;
  const NEAR = 300;
  const FAR = 1700;
  const conifers = new ChunkedInstances({ near: [{ geo: trunkGeo, mat: trunkMat }, { geo: coniferNear, mat: coniferMat }], far: [{ geo: coniferFar, mat: coniferMat }] }, CHUNK, NEAR, FAR);
  const broads = new ChunkedInstances({ near: [{ geo: trunkGeo, mat: trunkMat }, { geo: broadNear, mat: broadMat }], far: [{ geo: broadFar, mat: broadMat }] }, CHUNK, NEAR, FAR);
  const tint = new THREE.Color();
  const base = new THREE.Color(theme.terrain.treeColor);
  /** Which set each tree is in, and its number there (for taking it away). */
  const owner: ChunkedInstances[] = [];
  const handle: number[] = [];
  trees.forEach((t, i) => {
    // (about one tree in three is a broadleaf, in a paler and more varied green)
    const kind = Math.sin(i * 12.9898 + 4.1) * 43758.5453 % 1;
    const broad = isBroadleaf(i);
    tint.copy(base).offsetHSL(broad ? 0.025 + 0.03 * Math.abs(kind) : 0, broad ? 0.04 : 0, (t.scale - 1.1) * 0.15 + (broad ? 0.05 : 0) + (Math.abs(Math.sin(i * 3.7)) - 0.5) * 0.06);
    const set = broad ? broads : conifers;
    owner[i] = set;
    handle[i] = set.add(t.x, heightAt(terrain, t.x, t.z), t.z, 0, t.scale, tint);
  });
  conifers.build();
  broads.build();
  group.add(conifers.group, broads.group);

  const hidden = new Uint8Array(trees.length);
  const pavement = new THREE.Color(theme.terrain.palette.pavement);
  const paved = new THREE.Color();
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
  const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute;
  return {
    group,
    animate: (seconds) => {
      water.animate(seconds);
      sway.value = seconds % 3600;
    },
    cull(camera) {
      conifers.update(camera);
      broads.update(camera);
      // each tile at the level its distance from the camera (measured to the nearest edge of the tile) asks for
      const half = (side * cellSize) / 2;
      for (const t of tiles) {
        if (t.levels.length === 1) continue;
        const d = Math.hypot(Math.max(0, Math.abs(camera.x - t.x) - half), Math.max(0, Math.abs(camera.z - t.z) - half));
        const want = d < TILE_LOD[0] ? 0 : d < TILE_LOD[1] ? 1 : 2;
        if (want === t.shown) continue;
        t.levels[t.shown].visible = false;
        t.levels[want].visible = true;
        t.shown = want;
      }
    },
    refresh() {
      const d = terrain.dirty;
      if (!d) return;
      terrain.dirty = null;
      water.refresh();
      const i0 = Math.max(0, d.i0 - 1);
      const i1 = Math.min(cells, d.i1 + 1);
      const j0 = Math.max(0, d.j0 - 1);
      const j1 = Math.min(cells, d.j1 + 1);
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const k = j * n + i;
          pos[k * 3 + 1] = heights[k];
          // normal from the height gradient
          const nx = (heights[j * n + Math.max(i - 1, 0)] - heights[j * n + Math.min(i + 1, cells)]) / (2 * cellSize);
          const nz = (heights[Math.max(j - 1, 0) * n + i] - heights[Math.min(j + 1, cells) * n + i]) / (2 * cellSize);
          const len = Math.hypot(nx, 1, nz);
          normAttr.setXYZ(k, nx / len, 1 / len, nz / len);
          paint(i, j);
          baseCol.set([c.r, c.g, c.b], k * 3);
          col.set([c.r, c.g, c.b], k * 3);
        }
      // upload just the rows that changed
      for (const a of [posAttr, normAttr, colorAttr]) {
        a.clearUpdateRanges();
        a.addUpdateRange(j0 * n * 3, (j1 - j0 + 1) * n * 3);
        a.needsUpdate = true;
      }
      // trees that stood on ground that changed are gone (terraforming clears them first); the mesh bounds stay valid
    },
    setUrban(mask) {
      for (let k = 0; k < mask.length; k++) {
        const w = smooth(0.25, 0.8, mask[k]) * (1 - (terrain.char?.[k] ?? 0)); // (scorched ground stays black under the town's paving)
        if (w <= 0.001 || heights[k] < waterLevel) {
          col[k * 3] = baseCol[k * 3];
          col[k * 3 + 1] = baseCol[k * 3 + 1];
          col[k * 3 + 2] = baseCol[k * 3 + 2];
          continue;
        }
        const r = Math.sin(k * 12.9898) * 43758.5453;
        paved.copy(pavement).multiplyScalar(0.93 + 0.1 * (r - Math.floor(r)));
        col[k * 3] = baseCol[k * 3] + (paved.r - baseCol[k * 3]) * w;
        col[k * 3 + 1] = baseCol[k * 3 + 1] + (paved.g - baseCol[k * 3 + 1]) * w;
        col[k * 3 + 2] = baseCol[k * 3 + 2] + (paved.b - baseCol[k * 3 + 2]) * w;
      }
      colorAttr.clearUpdateRanges(); // (a partial upload from a terraforming refresh must not linger)
      colorAttr.needsUpdate = true;
      trees.forEach((t, i) => {
        if (hidden[i] || maskAt(terrain, mask, t.x, t.z) < 0.5) return;
        hidden[i] = 1;
        owner[i].hide(handle[i]);
      });
    },
    setCleared(cleared) {
      for (let i = 0; i < hidden.length; i++)
        if (cleared[i] && !hidden[i]) {
          hidden[i] = 1;
          owner[i].hide(handle[i]);
        }
    },
  };
}

/** Frees GPU resources of everything under a group. */
export function disposeGroup(group: THREE.Group): void {
  group.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  });
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
