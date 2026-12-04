import * as THREE from 'three';
import type { City } from '../sim/city';
import { rectCorners } from '../sim/geom';
import { roadWidth } from '../sim/roads';
import type { Signals } from '../sim/signals';
import { STOP_LINE } from '../sim/signals';
import { SURFACE, type Ground } from '../sim/ground';
import { CELL, type Infill } from '../sim/infill';
import { junctionRadius, type Prop } from '../sim/streetscape';
import { keyOf, OBJECTS, type Body, type StreetDamage } from '../sim/streetdamage';
import { heightAt, type Terrain } from '../sim/terrain';
import type { Theme } from '../themes/schema';
import { ChunkedInstances } from './chunked';
import { PropChunks, PropSet, propGeometry, type Instanced } from './props';
import { isBroadleaf } from './terrainView';

/** Small helper that accumulates coloured triangles into one BufferGeometry. */
class MeshBuilder {
  private pos: number[] = [];
  private col: number[] = [];
  private idx: number[] = [];

  vertex(x: number, y: number, z: number, c: THREE.Color): number {
    this.pos.push(x, y, z);
    this.col.push(c.r, c.g, c.b);
    return this.pos.length / 3 - 1;
  }

  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
  }

  build(): THREE.Mesh {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    geo.setIndex(this.idx);
    geo.computeVertexNormals();
    return new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 1,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
  }
}

const LIFT = SURFACE.road;

/** Road ribbons draped over the terrain (each vertex sits on the ground under it), plus round junction pads. */
export function buildRoadsView(city: City, terrain: Terrain, theme: Theme): THREE.Mesh {
  const cfg = theme.roads;
  const street = new THREE.Color(cfg.color);
  const main = new THREE.Color(cfg.mainColor);
  const b = new MeshBuilder();
  const at = (x: number, z: number, c: THREE.Color, lift: number) => b.vertex(x, heightAt(terrain, x, z) + lift, z, c);
  const { nodes, edges } = city.roads;

  // junction pads hide the seams where ribbons meet
  const padRadius = new Map<number, { r: number; main: boolean }>();
  for (const e of edges)
    for (const id of [e.a, e.b]) {
      const cur = padRadius.get(id);
      padRadius.set(id, { r: Math.max(cur?.r ?? 0, roadWidth(cfg, e) / 2), main: (cur?.main ?? false) || e.main });
    }
  for (const [id, { r, main: isMain }] of padRadius) {
    const n = nodes[id];
    const c = isMain ? main : street;
    const lift = LIFT + (isMain ? 0.06 : 0);
    const center = at(n.x, n.z, c, lift);
    const rim = Array.from({ length: 14 }, (_, k) => at(n.x + Math.cos((k / 14) * Math.PI * 2) * r, n.z + Math.sin((k / 14) * Math.PI * 2) * r, c, lift));
    rim.forEach((v, k) => b.tri(center, rim[(k + 1) % rim.length], v));
  }

  for (const e of edges) {
    const A = nodes[e.a];
    const B = nodes[e.b];
    const L = Math.hypot(B.x - A.x, B.z - A.z);
    const tx = (B.x - A.x) / L;
    const tz = (B.z - A.z) / L;
    const hw = roadWidth(cfg, e) / 2;
    const c = e.main ? main : street;
    const lift = LIFT + (e.main ? 0.06 : 0);
    const steps = Math.max(1, Math.ceil(L / 4));
    // (three vertices across: the surface follows ground that curves across the road, as it does on the slope of a crater)
    let prev: [number, number, number] | null = null;
    for (let k = 0; k <= steps; k++) {
      const x = A.x + (B.x - A.x) * (k / steps);
      const z = A.z + (B.z - A.z) * (k / steps);
      const cur: [number, number, number] = [at(x + tz * hw, z - tx * hw, c, lift), at(x, z, c, lift), at(x - tz * hw, z + tx * hw, c, lift)];
      if (prev) {
        b.tri(prev[0], prev[1], cur[0]);
        b.tri(prev[1], cur[1], cur[0]);
        b.tri(prev[1], prev[2], cur[1]);
        b.tri(prev[2], cur[2], cur[1]);
      }
      prev = cur;
    }
  }

  // sidewalks, centre lines and zebra crossings, trimmed back from junctions
  const st = theme.streetscape;
  const pad = junctionRadius(city, theme);
  const sidewalk = new THREE.Color(st.sidewalk);
  const white = new THREE.Color('#f0efe8');
  const yellow = new THREE.Color('#e8c547');
  const degree = nodes.map(() => 0);
  for (const e of edges) {
    degree[e.a]++;
    degree[e.b]++;
  }
  /** Flat strip along an edge from distance s0 to s1, spanning offsets o0..o1 to the side of the centre line. */
  const strip = (A: { x: number; z: number }, tx: number, tz: number, s0: number, s1: number, o0: number, o1: number, color: THREE.Color, lift: number) => {
    const steps = Math.max(1, Math.ceil((s1 - s0) / 4));
    let prev: [number, number] | null = null;
    for (let k = 0; k <= steps; k++) {
      const s = s0 + ((s1 - s0) * k) / steps;
      const x = A.x + tx * s;
      const z = A.z + tz * s;
      const cur: [number, number] = [at(x + tz * o0, z - tx * o0, color, lift), at(x + tz * o1, z - tx * o1, color, lift)];
      if (prev) {
        b.tri(prev[0], prev[1], cur[0]);
        b.tri(prev[1], cur[1], cur[0]);
      }
      prev = cur;
    }
  };
  for (const e of edges) {
    const A = nodes[e.a];
    const B = nodes[e.b];
    const L = Math.hypot(B.x - A.x, B.z - A.z);
    const tx = (B.x - A.x) / L;
    const tz = (B.z - A.z) / L;
    const hw = roadWidth(cfg, e) / 2;
    const roadLift = LIFT + (e.main ? 0.06 : 0);
    const s0 = pad[e.a] + 0.2;
    const s1 = L - pad[e.b] - 0.2;
    if (s1 - s0 < 3) continue;
    const sw = st.sidewalkWidth;
    strip(A, tx, tz, s0, s1, hw, hw + sw, sidewalk, SURFACE.sidewalk);
    strip(A, tx, tz, s0, s1, -hw - sw, -hw, sidewalk, SURFACE.sidewalk);
    if (st.markings) {
      const m0 = s0 + 0.6;
      const m1 = s1 - 0.6;
      if (m1 - m0 < 3) continue;
      if (e.main) {
        strip(A, tx, tz, m0, m1, 0.14, 0.26, yellow, roadLift + 0.05);
        strip(A, tx, tz, m0, m1, -0.26, -0.14, yellow, roadLift + 0.05);
        // four lanes: a dashed white line between the two lanes each way
        const laneLine = 0.3 + (hw - 1.2) / 2;
        for (let s = m0; s + 2.6 < m1; s += 7)
          for (const side of [1, -1]) strip(A, tx, tz, s, s + 2.6, side * laneLine - 0.1, side * laneLine + 0.1, white, roadLift + 0.05);
      } else for (let s = m0; s + 2.4 < m1; s += 6) strip(A, tx, tz, s, s + 2.4, -0.1, 0.1, white, roadLift + 0.05);
    }
    if (st.signals && s1 - s0 > 14)
      // stop bars across the right-hand lane of each approach to a signalled junction, short of the crosswalk
      for (const [end, near] of [[e.a, true], [e.b, false]] as const) {
        if (degree[end] < 3) continue;
        const d = pad[end] + STOP_LINE;
        if (near) strip(A, tx, tz, d, d + 0.5, 0.25, hw - 0.1, white, roadLift + 0.05);
        else strip(A, tx, tz, L - d - 0.5, L - d, -hw + 0.1, -0.25, white, roadLift + 0.05);
      }
    if (st.crosswalks && s1 - s0 > 12)
      for (const [end, near] of [[e.a, true], [e.b, false]] as const) {
        if (degree[end] < 3) continue;
        const z0 = near ? s0 + 1.2 : s1 - 1.2 - 2.2;
        for (let o = -hw + 0.7; o < hw - 0.5; o += 1.3) strip(A, tx, tz, z0, z0 + 2.2, o - 0.35, o + 0.35, white, roadLift + 0.05);
      }
  }
  return b.build();
}

export interface StreetView {
  group: THREE.Group;
  /** 0 = day, 1 = night: lamps glow. */
  setNight(n: number): void;
  /** Shows every traffic signal as it is at game time `time` (call each frame; `nowMs` is a wall clock for the flashing hand). */
  update(time: number, signals: Signals | null, nowMs: number): void;
  /** Chooses which street trees are drawn in full, simple or not at all, from where the camera is (call each frame). */
  cull(camera: THREE.Vector3): void;
  /**
   * Draws the street objects and trees as blasts have left them: leaning, toppled, thrown, smashed away, trees stripped, burnt, felled or
   * snapped. Call each frame (it only touches what has changed). `hideForest` is told of each forest tree taken out of the forest.
   */
  sync(damage: StreetDamage, hideForest: (index: number) => void): void;
  dispose(): void;
}

/** Where an instance of a street object sits in its mesh, and where it began (for moving it). */
interface Slot {
  set: Instanced;
  name: string;
  i: number;
  m0?: THREE.Matrix4;
  /** It has been swapped for another (the lit lamp head for a dark one). */
  off?: boolean;
}
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

/** Instanced street furniture: lights (with glowing lamp heads), trees, benches, bins, hydrants, bus stops... */
export function buildStreetView(props: Prop[], ground: Ground, theme: Theme): StreetView {
  const cfg = theme.streetscape;
  const lamp = new THREE.MeshStandardMaterial({ color: cfg.lampColor, emissive: cfg.lampColor, emissiveIntensity: 0.1, roughness: 0.4 });
  const set = new PropChunks(
    {
      pole: { geo: propGeometry.lightPole() },
      lamp: { geo: propGeometry.lightLamp(), material: lamp },
      bench: { geo: propGeometry.bench() },
      bin: { geo: propGeometry.bin() },
      hydrant: { geo: propGeometry.hydrant() },
      busstop: { geo: propGeometry.busstop() },
      barrel: { geo: propGeometry.barrel() },
      crate: { geo: propGeometry.crate() },
      planter: { geo: propGeometry.planter() },
      fountain: { geo: propGeometry.fountain() },
      palm: { geo: propGeometry.palm() },
      umbrella: { geo: propGeometry.umbrella() },
      towel: { geo: propGeometry.towel() },
      lyingSuit: { geo: propGeometry.lyingSuit() },
      lyingSkin: { geo: propGeometry.lyingSkin() },
      standSuit: { geo: propGeometry.standSuit() },
      standSkin: { geo: propGeometry.standSkin() },
      lifeguard: { geo: propGeometry.lifeguard() },
      volleyball: { geo: propGeometry.volleyball() },
      cafeSet: { geo: propGeometry.cafeSet() },
      parasol: { geo: propGeometry.parasol() },
      signPost: { geo: propGeometry.signPost() },
      signPlate: { geo: propGeometry.signPlate() },
      mailbox: { geo: propGeometry.mailbox() },
      bikerack: { geo: propGeometry.bikerack() },
      kiosk: { geo: propGeometry.kiosk() },
      signalPole: { geo: propGeometry.signalPole() },
      signalHead: { geo: propGeometry.signalHead() },
      lampRed: { geo: propGeometry.lampRed(), material: new THREE.MeshBasicMaterial({ color: '#ffffff' }) },
      lampYellow: { geo: propGeometry.lampYellow(), material: new THREE.MeshBasicMaterial({ color: '#ffffff' }) },
      lampGreen: { geo: propGeometry.lampGreen(), material: new THREE.MeshBasicMaterial({ color: '#ffffff' }) },
      pedHead: { geo: propGeometry.pedHead() },
      pedLamp: { geo: propGeometry.pedLamp(), material: new THREE.MeshBasicMaterial({ color: '#ffffff' }) },
    },
    PROP_CELL,
    (name) => (TALL_PROPS.has(name) ? 700 : PROP_REACH),
  );
  // street trees are many: chunked, so those off screen cost nothing, and simpler at a distance
  const treeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
  const treeNear = propGeometry.treeRoundLite();
  const treeFar = propGeometry.treeRoundFar();
  const trees = new ChunkedInstances({ near: [{ geo: treeNear, mat: treeMat }], far: [{ geo: treeFar, mat: treeMat }] }, 128, 260, 1100);
  const tint = new THREE.Color();
  const signalRecs: { node: number; group: number }[] = []; // each traffic signal, in instance order
  // where each street object that a blast could hurt is, and each tree (to take it away); and the things that blasts have made: dark lamps, felled and burnt trees
  const slots = new Map<string, Slot[]>();
  const treeHandle = new Map<string, number>();
  const loose = new PropSet(
    {
      lampDead: { geo: propGeometry.lampDead() },
      treeFull: { geo: propGeometry.treeRoundLite() },
      pine: { geo: propGeometry.pine() },
      treeShed: { geo: propGeometry.treeBare('#5b4030', '#4a3326', '#8a9a3a') },
      treeBurnt: { geo: propGeometry.treeBare('#1c1a18', '#26221f', null) },
      treeStump: { geo: propGeometry.treeStump() },
    },
    320,
  );
  for (let pi = 0; pi < props.length; pi++) {
    const p = props[pi];
    const y = ground.y(p.x, p.z); // on the pavement, not in it
    const rot = -p.angle;
    const mine: Slot[] | null = OBJECTS[p.kind] ? [] : null;
    const put = (name: string, x: number, py: number, z: number, r: number, scale?: number, color?: THREE.Color): void => {
      const i = set.add(name, x, py, z, r, scale, color);
      if (mine && i >= 0) mine.push({ set, name, i });
    };
    if (mine) slots.set(keyOf(p), mine);
    if (p.kind === 'light') {
      put('pole', p.x, y, p.z, rot);
      put('lamp', p.x, y, p.z, rot);
    } else if (p.kind === 'signal' && p.signal) {
      const sg = p.signal;
      // the head hangs from the end of the mast arm and faces the drivers it controls; the pedestrian signal is on the pole
      const hx = p.x + Math.cos(p.angle) * 3.0;
      const hz = p.z + Math.sin(p.angle) * 3.0;
      put('signalPole', p.x, y, p.z, rot);
      put('signalHead', hx, y, hz, -sg.face);
      put('lampRed', hx, y, hz, -sg.face, 1, LAMP.redOff);
      put('lampYellow', hx, y, hz, -sg.face, 1, LAMP.yellowOff);
      put('lampGreen', hx, y, hz, -sg.face, 1, LAMP.greenOff);
      put('pedHead', p.x, y, p.z, -sg.cross);
      put('pedLamp', p.x, y, p.z, -sg.cross, 1, LAMP.stop);
      signalRecs.push({ node: sg.node, group: sg.group });
    } else if (p.kind === 'palm') {
      set.add('palm', p.x, y, p.z, p.angle, p.scale, PALM_TINTS[p.variant % PALM_TINTS.length]);
    } else if (p.kind === 'umbrella') {
      put('umbrella', p.x, y, p.z, -p.angle, p.scale, BEACH_BRIGHT[p.variant % BEACH_BRIGHT.length]);
    } else if (p.kind === 'towel') {
      set.add('towel', p.x, y + 0.02, p.z, -p.angle, p.scale, BEACH_BRIGHT[(p.variant + 3) % BEACH_BRIGHT.length]);
    } else if (p.kind === 'sunbather' || p.kind === 'bather') {
      // suit colour and skin tone come from one number, so a person is the same every time
      const suit = BEACH_BRIGHT[p.variant % BEACH_BRIGHT.length];
      const skin = SKIN_TONES[Math.floor(p.variant / BEACH_BRIGHT.length) % SKIN_TONES.length];
      const [a, b] = p.kind === 'sunbather' ? ['lyingSuit', 'lyingSkin'] : ['standSuit', 'standSkin'];
      const lift = p.kind === 'sunbather' ? 0.04 : 0;
      set.add(a, p.x, y + lift, p.z, -p.angle, p.scale, suit);
      set.add(b, p.x, y + lift, p.z, -p.angle, p.scale, skin);
    } else if (p.kind === 'cafe') {
      put('cafeSet', p.x, y, p.z, rot, p.scale);
      put('parasol', p.x, y, p.z, rot, p.scale, PARASOLS[p.variant % PARASOLS.length]);
    } else if (p.kind === 'sign') {
      put('signPost', p.x, y, p.z, rot, p.scale);
      put('signPlate', p.x, y, p.z, rot, p.scale, SIGN_PLATES[p.variant % SIGN_PLATES.length]);
    } else if (p.kind === 'parked') {
      // (parked cars are real cars now, drawn with the others: see `ParkedCars`)
    } else if (p.kind === 'tree') {
      const v = 0.86 + 0.06 * p.variant;
      treeHandle.set(`street:${keyOf(p)}`, trees.add(p.x, y, p.z, p.variant * 1.7, p.scale, tint.setRGB(v, v + 0.04, v - 0.02)));
    } else put(p.kind, p.x, y, p.z, rot, p.scale);
  }
  set.build();
  trees.build();
  const group = new THREE.Group();
  group.add(set.group, trees.group);
  group.add(loose.group);
  const shown = new Int16Array(signalRecs.length).fill(-1);

  // ---- what blasts have done: each thing is drawn again only when its record has changed
  const seen = new Map<string, number>();
  const treeLook = new Map<string, { fate: string; slot: Slot | null }>();
  const mat = new THREE.Matrix4();
  const move = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  /** Puts a slot where its thing has got to: turned about `origin` by the body's rotation, then carried to the body. */
  const place = (s: Slot, origin: { x: number; y: number; z: number }, b: Body | null): void => {
    if (s.i < 0) return;
    s.m0 ??= s.set.matrixAt(s.name, s.i, new THREE.Matrix4());
    if (!b) {
      s.set.setMatrixAt(s.name, s.i, ZERO);
      return;
    }
    mat.copy(s.m0).premultiply(move.makeTranslation(-origin.x, -origin.y, -origin.z)).premultiply(move.makeRotationFromQuaternion(quat.set(b.q.x, b.q.y, b.q.z, b.q.w))).premultiply(move.makeTranslation(b.x, b.y, b.z));
    s.set.setMatrixAt(s.name, s.i, mat);
  };
  const sync = (damage: StreetDamage, hideForest: (index: number) => void): void => {
    for (const rec of damage.damaged.values()) {
      if (seen.get(rec.key) === rec.rev) continue;
      seen.set(rec.key, rec.rev);
      const mine = slots.get(rec.key);
      if (!mine) continue;
      if (rec.prop.kind === 'light' && rec.fate !== 'bent') {
        // the lamp goes out: the lit head is swapped for a dark one that goes where the post goes
        const lamp = mine.find((s) => s.name === 'lamp' && !s.off);
        if (lamp) {
          lamp.m0 ??= lamp.set.matrixAt('lamp', lamp.i, new THREE.Matrix4());
          lamp.off = true;
          lamp.set.setMatrixAt('lamp', lamp.i, ZERO);
          const i = loose.add('lampDead', 0, 0, 0, 0);
          loose.end();
          if (i >= 0) mine.push({ set: loose, name: 'lampDead', i, m0: lamp.m0 });
        }
      }
      for (const s of mine) if (!s.off) place(s, rec.origin, rec.body);
    }
    for (const rec of damage.trees.values()) {
      if (seen.get(rec.key) === rec.rev) continue;
      seen.set(rec.key, rec.rev);
      let look = treeLook.get(rec.key);
      if (!look) {
        look = { fate: '', slot: null };
        treeLook.set(rec.key, look);
        // (the whole tree is taken out of the standing ones; what is left of it is drawn here)
        if (rec.where === 'street') {
          const h = treeHandle.get(rec.key);
          if (h !== undefined) trees.hide(h);
        } else hideForest(rec.index);
      }
      if (look.fate !== rec.fate) {
        if (look.slot) loose.setMatrixAt(look.slot.name, look.slot.i, ZERO);
        const street = rec.where === 'street';
        const name = rec.fate === 'shed' ? 'treeShed' : rec.fate === 'burnt' ? 'treeBurnt' : !street && !isBroadleaf(rec.index) ? 'pine' : 'treeFull';
        const y = ground.y(rec.x, rec.z);
        const rotY = street ? rec.variant * 1.7 : 0;
        const v = street ? 0.86 + 0.06 * rec.variant : 1;
        const i = loose.add(name, rec.x, y, rec.z, rotY, rec.scale, name === 'treeFull' || name === 'pine' ? tint.setRGB(v, v + 0.04, v - 0.02) : undefined);
        if (rec.fate === 'snapped') loose.add('treeStump', rec.x, y, rec.z, rotY, rec.scale);
        loose.end();
        look.fate = rec.fate;
        look.slot = i >= 0 ? { set: loose, name, i } : null;
      }
      if (look.slot && rec.body) place(look.slot, rec.origin, rec.body);
    }
  };
  return {
    group,
    sync,
    cull: (camera) => {
      trees.update(camera);
      set.update(camera);
    },
    setNight: (n) => (lamp.emissiveIntensity = 0.1 + 2.4 * n),
    update(time, signals, nowMs) {
      if (!signals || signalRecs.length === 0) return;
      const blink = Math.floor(nowMs / 280) % 2; // the flashing hand
      for (let i = 0; i < signalRecs.length; i++) {
        const r = signalRecs[i];
        if (signals.dead.has(r.node)) {
          // out of order: every lamp dark
          if (shown[i] === -2) continue;
          shown[i] = -2;
          set.setColor('lampRed', i, LAMP.redOff);
          set.setColor('lampYellow', i, LAMP.yellowOff);
          set.setColor('lampGreen', i, LAMP.greenOff);
          set.setColor('pedLamp', i, LAMP.dark);
          continue;
        }
        const light = signals.light(r.node, r.group, time);
        const walk = signals.walk(r.node, r.group, time);
        const code = (light === 'green' ? 0 : light === 'yellow' ? 1 : 2) * 6 + (walk === 'walk' ? 0 : walk === 'flash' ? 2 + blink : 4);
        if (code === shown[i]) continue;
        shown[i] = code;
        set.setColor('lampRed', i, light === 'red' ? LAMP.red : LAMP.redOff);
        set.setColor('lampYellow', i, light === 'yellow' ? LAMP.yellow : LAMP.yellowOff);
        set.setColor('lampGreen', i, light === 'green' ? LAMP.green : LAMP.greenOff);
        set.setColor('pedLamp', i, walk === 'walk' ? LAMP.walk : walk === 'flash' ? (blink ? LAMP.walk : LAMP.dark) : LAMP.stop);
      }
    },
    dispose: () => {
      set.dispose();
      loose.dispose();
      trees.dispose();
      treeNear.dispose();
      treeFar.dispose();
      treeMat.dispose();
    },
  };
}

/** Street furniture is sorted into squares this wide (m) and not drawn beyond `PROP_REACH` metres (tall things, which can be seen from further, beyond 700). */
const PROP_CELL = 288;
const PROP_REACH = 420;
const TALL_PROPS = new Set(['pole', 'lamp', 'signalPole', 'signalHead', 'lampRed', 'lampYellow', 'lampGreen', 'palm', 'lifeguard', 'fountain', 'busstop']);

/** Beach colours: swimsuits, umbrellas and towels; skin tones; a little variety in the palms' green. */
const BEACH_BRIGHT = ['#e8483a', '#f0a020', '#2f9ad8', '#3fb37a', '#e86aa8', '#f4f0e4', '#7a55c8', '#f2d43a'].map((c) => new THREE.Color(c));
const SKIN_TONES = ['#f1c9a5', '#e0ac82', '#c68863', '#8d5a3c', '#5a3a26'].map((c) => new THREE.Color(c));
const PALM_TINTS = ['#ffffff', '#e8f4e0', '#f4ffe8', '#dcebd0'].map((c) => new THREE.Color(c));

/** Café parasol and street-sign plate colours (a sign is street-name blue, stop red, speed-limit white, parking blue...). */
const PARASOLS = ['#c0392b', '#2c7a7b', '#d4a017', '#3b5998', '#6a4c93', '#e8e4dc', '#e07a2f'].map((c) => new THREE.Color(c));
const SIGN_PLATES = ['#2a5aa0', '#d63a2a', '#f2f2f2', '#1e6bc4', '#2f8a4a'].map((c) => new THREE.Color(c));

/** Signal lamp colours: lit, and unlit (a dim tint of the same colour). The pedestrian lamp is a white walker or an orange hand. */
const LAMP = {
  red: new THREE.Color('#ff2b1c'),
  redOff: new THREE.Color('#3a0e0b'),
  yellow: new THREE.Color('#ffc61a'),
  yellowOff: new THREE.Color('#3a2d09'),
  green: new THREE.Color('#2dff6e'),
  greenOff: new THREE.Color('#0b2f17'),
  walk: new THREE.Color('#f4fbff'),
  stop: new THREE.Color('#ff7a18'),
  dark: new THREE.Color('#1a1a1c'),
};

/** The ground of every gap the city filled (see generateInfill): grass, paving, and asphalt with painted bay lines. */
export function buildInfillView(infill: Infill, terrain: Terrain): THREE.Mesh {
  const b = new MeshBuilder();
  const grass = new THREE.Color('#6da150');
  const paving = [new THREE.Color('#c8c1b2'), new THREE.Color('#c4bdae')];
  const asphalt = new THREE.Color('#3c3f45');
  const line = new THREE.Color('#e9e7df');
  const tint = new THREE.Color();
  const cos = Math.cos(infill.angle);
  const sin = Math.sin(infill.angle);
  const quad = (x: number, z: number, hx: number, hz: number, color: THREE.Color, lift: number, cosA: number, sinA: number) => {
    const corner = (dx: number, dz: number) => {
      const px = x + dx * cosA - dz * sinA;
      const pz = z + dx * sinA + dz * cosA;
      return b.vertex(px, heightAt(terrain, px, pz) + lift, pz, color);
    };
    const p0 = corner(-hx, -hz);
    const p1 = corner(hx, -hz);
    const p2 = corner(hx, hz);
    const p3 = corner(-hx, hz);
    b.tri(p0, p2, p1);
    b.tri(p0, p3, p2);
  };
  // tiles meet exactly (corners share positions, so heights match): overlapping edges would z-fight
  const half = CELL / 2;
  for (const c of infill.cells) {
    const color =
      c.kind === 'park' ? tint.copy(grass).offsetHSL(0, 0, (c.shade - 0.5) * 0.06) : c.kind === 'plaza' ? paving[c.shade | 0] : asphalt;
    quad(c.x, c.z, half, half, color, LIFT + 0.02, cos, sin);
  }
  for (const l of infill.lines) quad(l.x, l.z, l.len / 2, 0.07, line, LIFT + 0.08, Math.cos(l.angle), Math.sin(l.angle));
  return b.build();
}

/** One coloured quad per lot, tinted by district type and inset slightly so neighbours read as separate plots. */
export function buildLotsView(city: City, terrain: Terrain, theme: Theme): THREE.Mesh {
  const b = new MeshBuilder();
  const colors = Object.fromEntries(Object.entries(theme.districts.types).map(([k, v]) => [k, new THREE.Color(v.color)]));
  for (const lot of city.lots) {
    if (lot.dead) continue;
    const c = colors[lot.type];
    const [p0, p1, p2, p3] = rectCorners({ ...lot, w: lot.w - 1.2, d: lot.d - 1.2 }).map((p) =>
      b.vertex(p.x, heightAt(terrain, p.x, p.z) + LIFT + 0.05, p.z, c),
    );
    b.tri(p0, p2, p1);
    b.tri(p0, p3, p2);
  }
  return b.build();
}
