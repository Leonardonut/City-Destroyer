import type { RoadsConfig } from '../themes/schema';
import { distToSegment, segmentsCross, type Pt } from './geom';
import { makeNoise2D } from './noise';
import { makeRng } from './rng';
import { Grid } from './spatial';
import { isBuildable, heightAt, type Terrain } from './terrain';

export interface RoadNode {
  id: number;
  x: number;
  z: number;
}

export interface RoadEdge {
  a: number;
  b: number;
  main: boolean;
}

export interface RoadGraph {
  nodes: RoadNode[];
  edges: RoadEdge[];
}

/** Indices (into graph.nodes / graph.edges) of what an extension appended. */
export interface RoadExtension {
  nodes: number[];
  edges: number[];
}

/** Builds the initial network on creation, then keeps growing `graph` in place as `extend` is called with larger radii. */
export interface RoadGrower {
  graph: RoadGraph;
  extend(radius: number): RoadExtension;
  /** Restarts growth from the existing roads toward a spot that has become buildable (organic layouts; a grid re-derives itself). */
  revive?(x: number, z: number, radius: number): void;
}

export const roadWidth = (cfg: RoadsConfig, e: RoadEdge): number => (e.main ? cfg.mainWidth : cfg.width);

export function createRoadGrower(terrain: Terrain, cfg: RoadsConfig, center: Pt, seed: string | number): RoadGrower {
  return cfg.style === 'grid' ? gridGrower(terrain, cfg, center, seed) : organicGrower(terrain, cfg, center, seed);
}

export const generateRoads = (terrain: Terrain, cfg: RoadsConfig, center: Pt, seed: string | number): RoadGraph =>
  createRoadGrower(terrain, cfg, center, seed).graph;

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

/** Every 8-unit sample along the segment must be buildable land. */
function segmentClear(t: Terrain, cfg: RoadsConfig, ax: number, az: number, bx: number, bz: number): boolean {
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 8));
  for (let k = 0; k <= n; k++) {
    if (!isBuildable(t, ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n, cfg.maxSlope)) return false;
  }
  return true;
}

function gridGrower(t: Terrain, cfg: RoadsConfig, center: Pt, seed: string | number): RoadGrower {
  const angle = makeRng(seed, 'roads').range(-0.3, 0.3);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const isMainLine = (k: number) => (((k % cfg.mainEvery) + cfg.mainEvery) % cfg.mainEvery) === 0;

  /** The lattice is a pure function of the radius, so a bigger radius is a superset of a smaller one. */
  const build = (radius: number): RoadGraph => {
    const n = Math.ceil(radius / cfg.spacing);
    const ids = new Map<string, number>();
    const nodes: RoadNode[] = [];
    for (let i = -n; i <= n; i++) {
      for (let j = -n; j <= n; j++) {
        const lx = i * cfg.spacing;
        const lz = j * cfg.spacing;
        if (Math.hypot(lx, lz) > radius) continue;
        const x = center.x + lx * c - lz * s;
        const z = center.z + lx * s + lz * c;
        if (!isBuildable(t, x, z, cfg.maxSlope)) continue;
        ids.set(`${i},${j}`, nodes.length);
        nodes.push({ id: nodes.length, x, z });
      }
    }
    const edges: RoadEdge[] = [];
    for (let i = -n; i <= n; i++) {
      for (let j = -n; j <= n; j++) {
        const a = ids.get(`${i},${j}`);
        if (a === undefined) continue;
        for (const [di, dj] of [[1, 0], [0, 1]]) {
          const b = ids.get(`${i + di},${j + dj}`);
          if (b === undefined || !segmentClear(t, cfg, nodes[a].x, nodes[a].z, nodes[b].x, nodes[b].z)) continue;
          edges.push({ a, b, main: di === 1 ? isMainLine(j) : isMainLine(i) });
        }
      }
    }
    return largestComponent({ nodes, edges });
  };

  const graph = build(cfg.radius);
  const key = (x: number, z: number) => `${Math.round(x * 100)},${Math.round(z * 100)}`;
  const ids = new Map(graph.nodes.map((n) => [key(n.x, n.z), n.id]));
  const edgeKey = (a: number, b: number) => `${Math.min(a, b)}-${Math.max(a, b)}`;
  const edgeKeys = new Set(graph.edges.map((e) => edgeKey(e.a, e.b)));

  return {
    graph,
    extend(radius) {
      const cand = build(radius);
      const ext: RoadExtension = { nodes: [], edges: [] };
      // The candidate is one connected piece and (normally) contains the existing network, so every
      // node/edge it adds is connected to it.
      if (!cand.nodes.some((n) => ids.has(key(n.x, n.z)))) return ext;
      const map = new Map<number, number>();
      for (const n of cand.nodes) {
        let id = ids.get(key(n.x, n.z));
        if (id === undefined) {
          id = graph.nodes.length;
          graph.nodes.push({ id, x: n.x, z: n.z });
          ids.set(key(n.x, n.z), id);
          ext.nodes.push(id);
        }
        map.set(n.id, id);
      }
      for (const e of cand.edges) {
        const a = map.get(e.a)!;
        const b = map.get(e.b)!;
        if (edgeKeys.has(edgeKey(a, b))) continue;
        edgeKeys.add(edgeKey(a, b));
        ext.edges.push(graph.edges.length);
        graph.edges.push({ a, b, main: e.main });
      }
      return ext;
    },
  };
}

interface Agent {
  from: number;
  angle: number;
  main: boolean;
}

function organicGrower(t: Terrain, cfg: RoadsConfig, center: Pt, seed: string | number): RoadGrower {
  const rng = makeRng(seed, 'roads');
  const flow = makeNoise2D(makeRng(seed, 'roadflow'));
  const nodes: RoadNode[] = [];
  const edges: RoadEdge[] = [];
  const adj: number[][] = [];
  const nodeGrid = new Grid<number>(cfg.spacing);
  const edgeGrid = new Grid<number>(cfg.spacing);
  const snap = cfg.spacing * 0.6;
  const minGap = cfg.spacing * 0.5;

  const addNode = (x: number, z: number) => {
    const id = nodes.length;
    nodes.push({ id, x, z });
    adj.push([]);
    nodeGrid.insert(id, x, z, x, z);
    return id;
  };
  const addEdge = (a: number, b: number, main: boolean) => {
    const A = nodes[a];
    const B = nodes[b];
    const i = edges.length;
    edges.push({ a, b, main });
    adj[a].push(b);
    adj[b].push(a);
    edgeGrid.insert(i, Math.min(A.x, B.x), Math.min(A.z, B.z), Math.max(A.x, B.x), Math.max(A.z, B.z));
  };
  const near = (x: number, z: number, r: number) => edgeGrid.query(x - r, z - r, x + r, z + r).map((i) => edges[i]);
  const crosses = (ax: number, az: number, bx: number, bz: number, skipA: number, skipB: number) =>
    edgeGrid
      .query(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz))
      .some((i) => {
        const e = edges[i];
        if (e.a === skipA || e.b === skipA || e.a === skipB || e.b === skipB) return false;
        return segmentsCross(ax, az, bx, bz, nodes[e.a].x, nodes[e.a].z, nodes[e.b].x, nodes[e.b].z);
      });

  const root = addNode(center.x, center.z);
  const queue: Agent[] = [];
  /** Agents that stopped only because the next step was outside the radius; resumed by extend(). */
  const frontier: Agent[] = [];
  let head = 0;
  const arms = rng.int(4, 5);
  const a0 = rng.range(0, Math.PI * 2);
  for (let k = 0; k < arms; k++) queue.push({ from: root, angle: a0 + (k * Math.PI * 2) / arms + rng.range(-0.3, 0.3), main: true });

  const run = (radius: number) => {
    for (; head < queue.length && nodes.length < 4000; head++) {
      const ag = queue[head];
      const from = nodes[ag.from];
      const len = cfg.spacing * rng.range(0.8, 1.2);
      const want = ag.angle + flow(from.x * 0.012, from.z * 0.012) * 0.7 + rng.range(-0.2, 0.2);

      // Pick the heading that stays on buildable land, hugging the desired direction and preferring gentle grades.
      let best: { a: number; x: number; z: number } | null = null;
      let bestCost = Infinity;
      let outside = false;
      const h0 = heightAt(t, from.x, from.z);
      for (const da of [0, -0.35, 0.35, -0.7, 0.7]) {
        const a = want + da;
        const x = from.x + Math.cos(a) * len;
        const z = from.z + Math.sin(a) * len;
        if (!segmentClear(t, cfg, from.x, from.z, x, z)) continue;
        if (Math.hypot(x - center.x, z - center.z) > radius) {
          outside = true;
          continue;
        }
        const cost = Math.abs(da) * 0.5 + (Math.abs(heightAt(t, x, z) - h0) / len) * 3;
        if (cost < bestCost) {
          bestCost = cost;
          best = { a, x, z };
        }
      }
      if (!best) {
        if (outside) frontier.push(ag);
        continue;
      }

      // Too sharp against an existing road at this node: stop this agent.
      const tooSharp = adj[ag.from].some((nb) => {
        let d = Math.abs(Math.atan2(nodes[nb].z - from.z, nodes[nb].x - from.x) - best!.a) % (Math.PI * 2);
        if (d > Math.PI) d = Math.PI * 2 - d;
        return d < 0.5;
      });
      if (tooSharp) continue;

      // Close to an existing node: join it (closes a block) and stop.
      let snapId = -1;
      let snapD = snap;
      for (const id of nodeGrid.query(best.x - snap, best.z - snap, best.x + snap, best.z + snap)) {
        const d = Math.hypot(nodes[id].x - best.x, nodes[id].z - best.z);
        if (id !== ag.from && d < snapD) {
          snapD = d;
          snapId = id;
        }
      }
      if (snapId >= 0) {
        const to = nodes[snapId];
        if (
          !adj[ag.from].includes(snapId) &&
          segmentClear(t, cfg, from.x, from.z, to.x, to.z) &&
          !crosses(from.x, from.z, to.x, to.z, ag.from, snapId)
        )
          addEdge(ag.from, snapId, ag.main);
        continue;
      }

      // Otherwise extend, unless it would run alongside or across another road.
      if (near(best.x, best.z, minGap).some((e) => e.a !== ag.from && e.b !== ag.from && distToSegment(best!.x, best!.z, nodes[e.a].x, nodes[e.a].z, nodes[e.b].x, nodes[e.b].z) < minGap)) continue;
      if (crosses(from.x, from.z, best.x, best.z, ag.from, -1)) continue;

      const id = addNode(best.x, best.z);
      addEdge(ag.from, id, ag.main);
      queue.push({ from: id, angle: best.a, main: ag.main && rng.chance(0.85) });
      if (rng.chance(cfg.branchChance))
        queue.push({ from: id, angle: best.a + (rng.chance(0.5) ? 1 : -1) * (Math.PI / 2 + rng.range(-0.25, 0.25)), main: false });
    }
  };
  run(cfg.radius);

  return {
    graph: { nodes, edges },
    revive(x, z, radius) {
      for (const n of nodes) {
        if (Math.hypot(n.x - x, n.z - z) > radius + cfg.spacing) continue;
        const toward = Math.atan2(z - n.z, x - n.x);
        for (const da of [0, -0.6, 0.6]) queue.push({ from: n.id, angle: toward + da, main: false });
      }
    },
    extend(radius) {
      const n0 = nodes.length;
      const e0 = edges.length;
      queue.push(...frontier.splice(0));
      run(radius);
      return { nodes: range(n0, nodes.length), edges: range(e0, edges.length) };
    },
  };
}

/** Keeps only the biggest connected piece and renumbers nodes. */
export function largestComponent(g: RoadGraph): RoadGraph {
  const adj: number[][] = g.nodes.map(() => []);
  for (const e of g.edges) {
    adj[e.a].push(e.b);
    adj[e.b].push(e.a);
  }
  const comp = new Int32Array(g.nodes.length).fill(-1);
  const sizes: number[] = [];
  for (let s = 0; s < g.nodes.length; s++) {
    if (comp[s] >= 0) continue;
    const id = sizes.length;
    let size = 0;
    for (const stack = [s]; stack.length; ) {
      const u = stack.pop()!;
      if (comp[u] >= 0) continue;
      comp[u] = id;
      size++;
      stack.push(...adj[u]);
    }
    sizes.push(size);
  }
  if (sizes.length <= 1) return g;
  const keep = sizes.indexOf(Math.max(...sizes));
  const remap = new Map<number, number>();
  const nodes: RoadNode[] = [];
  for (const n of g.nodes)
    if (comp[n.id] === keep) {
      remap.set(n.id, nodes.length);
      nodes.push({ id: nodes.length, x: n.x, z: n.z });
    }
  const edges = g.edges.filter((e) => comp[e.a] === keep).map((e) => ({ ...e, a: remap.get(e.a)!, b: remap.get(e.b)! }));
  return { nodes, edges };
}
