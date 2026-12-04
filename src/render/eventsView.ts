import * as THREE from 'three';
import type { WorldEvent } from '../sim/npcsim';
import { heightAt, type Terrain } from '../sim/terrain';

const MAX = 24;

/** Beacons for parties (pulsing rainbow lights) and riots (flickering red glow) so the player can see where they are. */
export class EventsView {
  readonly group = new THREE.Group();
  private readonly beams: THREE.Mesh[] = [];
  private readonly rings: THREE.Mesh[] = [];
  private readonly color = new THREE.Color();

  constructor(private readonly terrain: Terrain) {
    const beam = new THREE.CylinderGeometry(1, 1, 1, 20, 1, true).translate(0, 0.5, 0);
    const ring = new THREE.RingGeometry(0.8, 1, 32).rotateX(-Math.PI / 2);
    const mat = () => new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    for (let i = 0; i < MAX; i++) {
      const b = new THREE.Mesh(beam, mat());
      const r = new THREE.Mesh(ring, mat());
      b.visible = r.visible = false;
      this.beams.push(b);
      this.rings.push(r);
      this.group.add(b, r);
    }
  }

  /** `timeMs` drives the pulsing. */
  sync(events: WorldEvent[], timeMs: number): void {
    for (let i = 0; i < MAX; i++) {
      const e = events[i];
      const beam = this.beams[i];
      const ring = this.rings[i];
      beam.visible = ring.visible = !!e;
      if (!e) continue;
      const y = heightAt(this.terrain, e.x, e.z);
      const party = e.kind === 'party';
      const pulse = 0.5 + 0.5 * Math.sin(timeMs * (party ? 0.006 : 0.02) + e.id);
      const radius = party ? 14 : 11;
      this.color.setHSL(party ? (timeMs * 0.0004 + e.id * 0.3) % 1 : 0.0 + 0.03 * pulse, 1, party ? 0.55 : 0.5);
      (beam.material as THREE.MeshBasicMaterial).color.copy(this.color);
      (ring.material as THREE.MeshBasicMaterial).color.copy(this.color);
      (beam.material as THREE.MeshBasicMaterial).opacity = 0.12 + 0.2 * pulse;
      beam.position.set(e.x, y, e.z);
      beam.scale.set(radius * (0.8 + 0.2 * pulse), party ? 60 : 40, radius * (0.8 + 0.2 * pulse));
      ring.position.set(e.x, y + 0.6, e.z);
      ring.scale.setScalar(radius * (1 + 0.15 * pulse));
    }
  }

  dispose(): void {
    for (const m of [...this.beams, ...this.rings]) (m.material as THREE.Material).dispose();
    this.beams[0]?.geometry.dispose();
    this.rings[0]?.geometry.dispose();
  }
}
