import * as THREE from 'three';
import type { Building } from './sim/growth';
import type { DistrictType, Theme } from './themes/schema';
import { BuildingsView, type BuildingSource } from './render/buildingsView';

export interface Gallery {
  group: THREE.Group;
  buildings: BuildingsView;
  /** Where to point the camera: centre of the grid and a distance that fits it. */
  center: { x: number; z: number; dist: number };
  /** Screen positions of the name labels (call each frame). */
  updateLabels(camera: THREE.PerspectiveCamera): void;
  dispose(): void;
}

const COLUMNS = 9;
const SPACING = 46;

/**
 * Every building style of a theme, standing on a flat lawn in rows (designed towers first), so all designs can be
 * looked at side by side. Uses the real BuildingsView with hand-made finished buildings.
 */
export function buildGallery(theme: Theme, host: HTMLElement): Gallery {
  const entries: { type: DistrictType; index: number; name: string; designed: boolean }[] = [];
  for (const type of Object.keys(theme.buildings.styles) as DistrictType[])
    theme.buildings.styles[type].forEach((s, index) => {
      if (s.shape !== 'park') entries.push({ type, index, name: s.name, designed: !!s.design });
    });
  entries.sort((a, b) => Number(b.designed) - Number(a.designed));

  const rows = Math.ceil(entries.length / COLUMNS);
  const buildings: Building[] = entries.map((e, i) => {
    const style = theme.buildings.styles[e.type][e.index];
    const floors = Math.round((style.floors[0] + style.floors[1]) / 2);
    const col = i % COLUMNS;
    const row = Math.floor(i / COLUMNS);
    return {
      id: i + 1,
      lot: i,
      type: e.type,
      style: e.index,
      x: (col - (COLUMNS - 1) / 2) * SPACING,
      z: (row - (rows - 1) / 2) * SPACING,
      angle: 0,
      w: 14,
      d: 14,
      baseY: 0,
      groundY: 0,
      floors,
      targetFloors: floors,
      state: 'complete',
      progress: 1,
      buildDays: 1,
      fresh: false,
      condition: 1,
      abandonedAt: 0,
      abandonDays: 0,
      wall: style.walls[0],
      roof: style.roofs[0],
      roofKind: style.roof,
    };
  });

  const source: BuildingSource = {
    buildings,
    version: 1,
    styleOf: (b) => theme.buildings.styles[b.type][b.style],
    city: { lots: buildings.map(() => ({ side: -1 as const })) }, // fronts face +z, toward the camera
  };

  const group = new THREE.Group();
  const width = COLUMNS * SPACING + 60;
  const depth = rows * SPACING + 60;
  const lawn = new THREE.Mesh(
    new THREE.PlaneGeometry(width, depth).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: theme.terrain.palette.grass, roughness: 1 }),
  );
  lawn.position.y = -0.05;
  const paving = new THREE.MeshStandardMaterial({ color: '#8d8f93', roughness: 1 });
  const padGeo = new THREE.PlaneGeometry(SPACING - 8, SPACING - 8).rotateX(-Math.PI / 2);
  group.add(lawn);
  for (const b of buildings) {
    const pad = new THREE.Mesh(padGeo, paving);
    pad.position.set(b.x, 0.02, b.z);
    group.add(pad);
  }
  const view = new BuildingsView(theme);
  view.sync(source);
  group.add(view.group);

  const labels = entries.map((e) => {
    const el = document.createElement('div');
    el.className = 'gallery-label';
    el.textContent = e.name;
    host.append(el);
    return el;
  });
  const v = new THREE.Vector3();

  return {
    group,
    buildings: view,
    center: { x: 0, z: 0, dist: Math.max(width, depth) * 0.75 },
    updateLabels(camera) {
      buildings.forEach((b, i) => {
        v.set(b.x, 0, b.z + 9).project(camera);
        const visible = v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05;
        labels[i].style.display = visible ? 'block' : 'none';
        if (visible) labels[i].style.transform = `translate(${((v.x + 1) / 2) * innerWidth}px, ${((1 - v.y) / 2) * innerHeight}px) translate(-50%, 0)`;
      });
    },
    dispose() {
      view.dispose();
      lawn.geometry.dispose();
      (lawn.material as THREE.Material).dispose();
      padGeo.dispose();
      paving.dispose();
      labels.forEach((l) => l.remove());
    },
  };
}
