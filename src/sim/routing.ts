import type { RoadGraph } from './roads';
import type { Signals } from './signals';

/** A point on a road edge (the doorstep of a building, or a junction) that routes start and end at. */
export interface Door {
  /** Stable identity, used as the path-cache key. */
  key: string;
  edge: number;
  /** Position along the edge: 0 at node a, 1 at node b. */
  t: number;
  /** Where the doorstep is: on the sidewalk on `side` of the road (the centreline point when side is 0). */
  x: number;
  z: number;
  /** The road centreline point the door belongs to (routes are computed on the centrelines). */
  cx: number;
  cz: number;
  /** Which side of the edge the doorstep is on, in the edge's a-to-b frame: 1 = right hand, -1 = left, 0 = centreline. */
  side: -1 | 0 | 1;
}

/** Polyline as a flat [x0, z0, x1, z1, ...] array plus its length. */
export interface Path {
  pts: number[];
  len: number;
  /** For routed paths: the road edge each segment of `pts` runs along (-1 for a straight-line fallback). */
  edges?: number[];
  /** Traffic signals the traveller must obey along a followed path, in order of distance. */
  gates?: Gate[];
  /** Places where a walker stops for a few seconds to look about or take a photo (a tourist): distance along the path, and game days. */
  looks?: { s: number; dur: number }[];
  /** When the traveller is where along the path, with the waits at red lights worked in. */
  timeline?: Timeline;
  /** The curved turns of a driven path: where each starts and ends (distance along the path) and how fast a car takes it. */
  corners?: Corner[];
  /** For a route planned for a vehicle (`NpcSim.driveRoute`): the roads it runs along. */
  via?: number[];
}

/** A turn a car takes along a curve between two distances on its path, at most `speed` metres per second. */
export interface Corner {
  s0: number;
  s1: number;
  speed: number;
}

/** The longest extra walk (metres) to use a crosswalk rather than cross the street where one stands. */
const MAX_DETOUR = 60;

/** Radius of the curve a car turns through at a junction (the curve is cut from the corner this far back along each road). */
const TURN_RADIUS = 8;

/** A place on a path where a traffic signal decides whether to go: the stop line (cars) or the curb (pedestrians). */
export interface Gate {
  /** Distance along the path at which the traveller stops if the signal says wait. */
  stop: number;
  /** Distance at which the traveller is through the junction. */
  clear: number;
  node: number;
  /** Signal phase: for a car, the road it arrives on; for a pedestrian, the road being crossed. */
  group: 0 | 1;
  kind: 'car' | 'ped';
  /** Lanes a car queues in on the road it arrives by (an avenue has two each way). */
  lanes: 1 | 2;
}

/** Piecewise-linear distance along a path against game time: flat where the traveller waits at a signal. */
export interface Timeline {
  t: number[];
  s: number[];
}

/** Distance travelled along a path at game time `t`; `frac` (0..1) is the plain proportion of the trip, used with no timeline. */
export function progress(path: Path, t: number, frac: number): number {
  const tl = path.timeline;
  if (!tl) return Math.min(1, Math.max(0, frac)) * path.len;
  const { t: ts, s: ss } = tl;
  if (t <= ts[0]) return 0;
  const last = ts.length - 1;
  if (t >= ts[last]) return ss[last];
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= t) lo = mid;
    else hi = mid;
  }
  const span = ts[hi] - ts[lo];
  return span > 0 ? ss[lo] + ((ss[hi] - ss[lo]) * (t - ts[lo])) / span : ss[hi];
}

/** True while the traveller is standing at a signal (the timeline is flat at `t`). */
export function isWaiting(path: Path, t: number): boolean {
  const tl = path.timeline;
  if (!tl) return false;
  const { t: ts, s: ss } = tl;
  if (t <= ts[0] || t >= ts[ts.length - 1]) return false;
  let lo = 0;
  let hi = ts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= t) lo = mid;
    else hi = mid;
  }
  return ss[hi] - ss[lo] < 1e-9;
}

/** Road geometry the router needs to place doorsteps and sidewalks. */
export interface Curb {
  /** Half the paved width of an edge. */
  half(edge: number): number;
  sidewalk: number;
  /** When set, followed paths carry the signals along them (see Gate). */
  signals?: Signals;
}

/**
 * A* over the road graph. Doors sit mid-edge, so a route leaves its start edge through either end, and enters its
 * goal edge through either end; the search handles all four combinations at once.
 */
export class Router {
  private adj: { to: number; edge: number; len: number }[][] = [];
  private built = 0;
  // scratch buffers reused between searches (stamp avoids clearing them)
  private g = new Float64Array(0);
  private prev = new Int32Array(0);
  private seen = new Int32Array(0);
  private stamp = 0;
  private heap: [number, number][] = [];

  private prevEdge = new Int32Array(0);

  constructor(
    private readonly roads: RoadGraph,
    private readonly curb: Curb = { half: () => 4, sidewalk: 1.3 },
  ) {}

  /**
   * Distance from the road centreline to the middle of the lane a car drives in. An avenue (the roads with a double yellow
   * line) has two lanes each way, `lane` 0 next to the centre line and 1 on the outside; a side street has one lane
   * each way, clear of the parked cars at the kerb.
   */
  laneOffset(edge: number, lane: number): number {
    const half = this.curb.half(edge);
    if (!this.roads.edges[edge].main || half < 6) return half * 0.44; // (a narrow track has room for one lane each way)
    const laneWidth = (half - 1.2) / 2; // the rest is a shoulder at the kerb
    return 0.3 + laneWidth * (lane >= 0.5 ? 1.5 : 0.5);
  }

  /** Distance from the road centreline to the middle of the sidewalk. */
  private walkOffset(edge: number): number {
    return this.curb.half(edge) + this.curb.sidewalk / 2;
  }

  /** Right-hand unit normal of an edge running a to b. */
  private normalOf(edge: number): { x: number; z: number } {
    const e = this.roads.edges[edge];
    const A = this.roads.nodes[e.a];
    const B = this.roads.nodes[e.b];
    const L = Math.hypot(B.x - A.x, B.z - A.z) || 1;
    return { x: -(B.z - A.z) / L, z: (B.x - A.x) / L };
  }

  /** A door on the road edge at `t`; with a `side` it stands on that side's sidewalk (buildings) instead of the centreline. */
  doorAt(edge: number, t: number, key: string, side: -1 | 0 | 1 = 0): Door {
    const e = this.roads.edges[edge];
    const A = this.roads.nodes[e.a];
    const B = this.roads.nodes[e.b];
    const cx = A.x + (B.x - A.x) * t;
    const cz = A.z + (B.z - A.z) * t;
    if (side === 0) return { key, edge, t, x: cx, z: cz, cx, cz, side };
    const n = this.normalOf(edge);
    const o = side * this.walkOffset(edge);
    return { key, edge, t, x: cx + n.x * o, z: cz + n.z * o, cx, cz, side };
  }

  /** A door standing at a road node, or null if the node has no roads. */
  nodeDoor(node: number): Door | null {
    this.sync();
    const first = this.adj[node]?.[0];
    if (!first) return null;
    return this.doorAt(first.edge, this.roads.edges[first.edge].a === node ? 0 : 1, `n${node}`);
  }

  /** The point on the road network closest to (x, z), as a door (used to put a released citizen back on the map). */
  nearestDoor(x: number, z: number): Door | null {
    const { nodes, edges } = this.roads;
    let best = -1;
    let bestT = 0;
    let bestD = Infinity;
    for (let i = 0; i < edges.length; i++) {
      const A = nodes[edges[i].a];
      const B = nodes[edges[i].b];
      const dx = B.x - A.x;
      const dz = B.z - A.z;
      const t = Math.min(1, Math.max(0, ((x - A.x) * dx + (z - A.z) * dz) / (dx * dx + dz * dz)));
      const d = Math.hypot(x - (A.x + dx * t), z - (A.z + dz * t));
      if (d < bestD) {
        bestD = d;
        best = i;
        bestT = t;
      }
    }
    if (best < 0) return null;
    // stand on whichever sidewalk the point is nearer to
    const c = this.doorAt(best, bestT, '');
    const n = this.normalOf(best);
    const side = (x - c.cx) * n.x + (z - c.cz) * n.z >= 0 ? 1 : -1;
    return this.doorAt(best, bestT, `p${best}:${Math.round(bestT * 20)}:${side}`, side);
  }

  /**
   * A spot on the sidewalk corner of a junction: corners are the gaps between neighbouring roads, and `k` picks one
   * (people gathering at a junction spread over its corners).
   */
  nodeCorner(node: number, k: number): { x: number; z: number } {
    const c = this.cornerInfo(node, k);
    return { x: c.x, z: c.z };
  }

  /** A junction corner and the road (edge) whose approaching traffic its signal faces: the next road round from the corner. */
  cornerInfo(node: number, k: number): { x: number; z: number; arm: number } {
    this.sync();
    const { nodes } = this.roads;
    const N = nodes[node];
    const arms = (this.adj[node] ?? [])
      .map((a) => ({ ang: Math.atan2(nodes[a.to].z - N.z, nodes[a.to].x - N.x), o: this.walkOffset(a.edge), edge: a.edge }))
      .sort((p, q) => p.ang - q.ang);
    if (arms.length === 0) return { x: N.x, z: N.z, arm: -1 };
    let ang: number;
    let r: number;
    let arm: number;
    if (arms.length === 1) {
      ang = arms[0].ang + (k % 2 === 0 ? 1 : -1) * (Math.PI / 2);
      r = arms[0].o;
      arm = arms[0].edge;
    } else {
      const j = ((k % arms.length) + arms.length) % arms.length;
      const a1 = arms[j];
      const a2 = arms[(j + 1) % arms.length];
      arm = a2.edge;
      let gap = a2.ang - a1.ang;
      if (gap <= 0) gap += Math.PI * 2;
      ang = a1.ang + gap / 2;
      // far enough out to clear every road's sidewalk line, however wide it is
      r = 0;
      for (const arm of arms) {
        const delta = Math.abs(Math.atan2(Math.sin(ang - arm.ang), Math.cos(ang - arm.ang)));
        r = Math.max(r, delta < Math.PI / 2 ? arm.o / Math.max(0.35, Math.sin(delta)) : arm.o);
      }
    }
    return { x: N.x + Math.cos(ang) * r, z: N.z + Math.sin(ang) * r, arm };
  }

  edgeLength(edge: number): number {
    const e = this.roads.edges[edge];
    const A = this.roads.nodes[e.a];
    const B = this.roads.nodes[e.b];
    return Math.hypot(B.x - A.x, B.z - A.z);
  }

  /**
   * Shortest route by length, or by `weight` times length (a car prefers avenues: weight below 1 on main roads).
   * `minWeight` is the smallest weight, which keeps the A* heuristic admissible. `len` is always geometric.
   */
  route(a: Door, b: Door, weight?: (edge: number) => number, minWeight = 1): Path {
    this.sync();
    const { nodes, edges } = this.roads;
    if (a.edge === b.edge) return { pts: [a.cx, a.cz, b.cx, b.cz], len: Math.abs(a.t - b.t) * this.edgeLength(a.edge), edges: [a.edge] };

    const ea = edges[a.edge];
    const eb = edges[b.edge];
    const w = weight ?? (() => 1);
    const goalOffset = new Map<number, number>([
      [eb.a, b.t * this.edgeLength(b.edge) * w(b.edge)],
      [eb.b, (1 - b.t) * this.edgeLength(b.edge) * w(b.edge)],
    ]);
    if (this.g.length < nodes.length) {
      this.g = new Float64Array(nodes.length * 2);
      this.prev = new Int32Array(nodes.length * 2);
      this.seen = new Int32Array(nodes.length * 2);
      this.prevEdge = new Int32Array(nodes.length * 2);
    }
    const stamp = ++this.stamp;
    const h = (n: number) => Math.hypot(nodes[n].x - b.cx, nodes[n].z - b.cz) * minWeight;
    const heap = this.heap;
    heap.length = 0;
    const push = (n: number, cost: number, from: number, via: number) => {
      if (this.seen[n] === stamp && this.g[n] <= cost) return;
      this.seen[n] = stamp;
      this.g[n] = cost;
      this.prev[n] = from;
      this.prevEdge[n] = via;
      this.heapPush([cost + h(n), n]);
    };
    const la = this.edgeLength(a.edge);
    push(ea.a, a.t * la * w(a.edge), -1, a.edge);
    push(ea.b, (1 - a.t) * la * w(a.edge), -1, a.edge);

    let best = Infinity;
    let bestNode = -1;
    for (let top = this.heapPop(); top; top = this.heapPop()) {
      const [f, n] = top;
      if (f >= best) break;
      if (f > this.g[n] + h(n) + 1e-9) continue; // stale entry
      const off = goalOffset.get(n);
      if (off !== undefined && this.g[n] + off < best) {
        best = this.g[n] + off;
        bestNode = n;
      }
      for (const nb of this.adj[n]) push(nb.to, this.g[n] + nb.len * w(nb.edge), n, nb.edge);
    }
    if (bestNode < 0) return { pts: [a.cx, a.cz, b.cx, b.cz], len: Math.hypot(a.cx - b.cx, a.cz - b.cz), edges: [-1] }; // disconnected: straight line

    const chain: number[] = [];
    for (let n = bestNode; n >= 0; n = this.prev[n]) chain.push(n);
    chain.reverse();
    const pts = [a.cx, a.cz];
    const segEdges = [a.edge];
    for (const n of chain) {
      pts.push(nodes[n].x, nodes[n].z);
      if (n !== chain[0]) segEdges.push(this.prevEdge[n]);
    }
    segEdges.push(b.edge);
    pts.push(b.cx, b.cz);
    let len = best;
    if (weight) {
      len = 0;
      for (let i = 0; i + 3 < pts.length; i += 2) len += Math.hypot(pts[i + 2] - pts[i], pts[i + 3] - pts[i + 1]);
    }
    return { pts, len, edges: segEdges };
  }

  /**
   * The line people actually follow for a routed path: pedestrians on the sidewalks (starting and ending on the sidewalk
   * in front of their doors, otherwise keeping to the right), cars in the right-hand lane. Corners are mitred, so
   * walkers cut across junctions as a pedestrian would. `jitter` shifts a walker across the sidewalk, or (for cars)
   * picks the lane, 0 or 1, on a road wide enough for two; `spot` is an optional final point (a place to stand at a junction).
   */
  followPath(path: Path, from: Door, to: Door, mode: 'walk' | 'drive', jitter = 0, spot: { x: number; z: number } | null = null): Path {
    const es = path.edges;
    const straight = (): Path => ({ pts: [from.x, from.z, ...(spot ? [spot.x, spot.z] : [to.x, to.z])], len: Math.hypot(from.x - to.x, from.z - to.z) });
    if (!es) return straight();
    const { pts } = path;
    const V = [pts[0], pts[1]];
    const E: number[] = [];
    const D: number[] = [];
    for (let i = 0; i < es.length; i++) {
      const dx = pts[2 * i + 2] - pts[2 * i];
      const dz = pts[2 * i + 3] - pts[2 * i + 1];
      const len = Math.hypot(dx, dz);
      if (len < 0.05 || es[i] < 0) continue;
      E.push(es[i]);
      D.push(dx / len, dz / len);
      V.push(pts[2 * i + 2], pts[2 * i + 3]);
    }
    if (E.length === 0) return straight();

    const dir = (i: number) => ({ x: D[2 * i], z: D[2 * i + 1] });
    const forward = (i: number): 1 | -1 => {
      const e = this.roads.edges[E[i]];
      const A = this.roads.nodes[e.a];
      const B = this.roads.nodes[e.b];
      return D[2 * i] * (B.x - A.x) + D[2 * i + 1] * (B.z - A.z) >= 0 ? 1 : -1;
    };
    // a single stretch of road with doors on opposite sides: walk to the nearer junction and cross on its crosswalk (where the
    // signal and the stopped cars are), unless that is an absurd detour, and then cross where they are
    let crossNode = -1;
    if (mode === 'walk' && E.length === 1 && from.side !== 0 && to.side !== 0 && from.side !== to.side) {
      this.sync();
      const edge = this.roads.edges[E[0]];
      const na = this.roads.nodes[edge.a];
      const nb = this.roads.nodes[edge.b];
      const Le = this.edgeLength(E[0]);
      const viaA = (from.t + to.t) * Le;
      const viaB = (2 - from.t - to.t) * Le;
      const useA = viaA <= viaB;
      const detour = (useA ? viaA : viaB) - Math.abs(from.t - to.t) * Le;
      if (detour <= MAX_DETOUR && Le > 8) {
        const N = useA ? na : nb;
        const F = useA ? nb : na;
        const node = useA ? edge.a : edge.b;
        let pad = 0;
        for (const arm of this.adj[node] ?? []) pad = Math.max(pad, this.curb.half(arm.edge));
        const off = Math.min(pad + 2.5, 0.45 * Le); // the middle of the zebra crossing
        const cx = N.x + ((F.x - N.x) / Le) * off;
        const cz = N.z + ((F.z - N.z) / Le) * off;
        const unit = (ax: number, az: number, bx: number, bz: number, fx: number, fz: number): [number, number] => {
          const l = Math.hypot(bx - ax, bz - az);
          return l > 0.05 ? [(bx - ax) / l, (bz - az) / l] : [fx, fz];
        };
        const along: [number, number] = [(F.x - N.x) / Le, (F.z - N.z) / Le];
        const [d0x, d0z] = unit(V[0], V[1], cx, cz, along[0], along[1]);
        const [d1x, d1z] = unit(cx, cz, V[2], V[3], along[0], along[1]);
        const e = E[0];
        E.length = 0;
        D.length = 0;
        E.push(e, e);
        D.push(d0x, d0z, d1x, d1z);
        V.splice(2, 0, cx, cz);
        crossNode = node;
      } else {
        E.push(E[0]);
        D.push(D[0], D[1]);
        V.splice(2, 0, (V[0] + V[2]) / 2, (V[1] + V[3]) / 2);
      }
    }
    const m = E.length;
    // stay on the sidewalk of the starting door until halfway, then on the destination's: at most one crossing
    const sA = mode === 'drive' ? 1 : from.side !== 0 ? from.side * forward(0) : to.side !== 0 ? to.side * forward(m - 1) : 1;
    const sB = mode === 'drive' ? 1 : to.side !== 0 ? to.side * forward(m - 1) : sA;
    const mid = Math.floor((m - 1) / 2);
    const side = (i: number): number => (i <= mid ? sA : sB);
    const off = (i: number): number => (mode === 'walk' ? this.walkOffset(E[i]) + jitter : this.laneOffset(E[i], jitter));
    const at = (i: number, k: number): [number, number] => {
      const d = dir(i);
      const o = side(i) * off(i);
      return [V[2 * k] - d.z * o, V[2 * k + 1] + d.x * o];
    };

    const out: number[] = [...at(0, 0)];
    // first and last point of each interior junction (indices into the path's points), how far before the road's own corner the
    // first one is (a car's stop line is measured from the corner), and how sharp a turn a driven path makes there
    const joints: [number, number, number, number?][] = [];
    const turns: number[] = [];
    for (let k = 1; k < m; k++) {
      let lead = 0;
      const first = out.length / 2;
      const [p0x, p0z] = at(k - 1, k);
      const [p1x, p1z] = at(k, k);
      const d0 = dir(k - 1);
      const d1 = dir(k);
      const cross = d0.x * d1.z - d0.z * d1.x;
      let mitred = false;
      if (Math.abs(cross) >= 0.08) {
        const t = ((p1x - p0x) * d1.z - (p1z - p0z) * d1.x) / cross;
        const mx = p0x + d0.x * t;
        const mz = p0z + d0.z * t;
        if (Math.hypot(mx - V[2 * k], mz - V[2 * k + 1]) <= 2.5 * Math.max(off(k - 1), off(k)) + 3) {
          const turn = Math.acos(Math.max(-1, Math.min(1, d0.x * d1.x + d0.z * d1.z)));
          // a car turns through a smooth curve (a quadratic bezier through the corner), not a sharp angle
          const room = 0.45 * Math.min(Math.hypot(mx - out[out.length - 2], mz - out[out.length - 1]), Math.hypot(V[2 * k + 2] - V[2 * k], V[2 * k + 3] - V[2 * k + 1]));
          const back = Math.min(TURN_RADIUS * Math.tan(turn / 2), room, 10); // (the stop line stays clear of the curve)
          if (mode === 'drive' && turn > 0.12 && back > 1.5) {
            const sx = mx - d0.x * back;
            const sz = mz - d0.z * back;
            const ex = mx + d1.x * back;
            const ez = mz + d1.z * back;
            const n = Math.max(4, Math.ceil(turn / 0.22));
            for (let i = 0; i <= n; i++) {
              const u = i / n;
              out.push((1 - u) * (1 - u) * sx + 2 * (1 - u) * u * mx + u * u * ex, (1 - u) * (1 - u) * sz + 2 * (1 - u) * u * mz + u * u * ez);
            }
            lead = back;
            turns.push(turn);
          } else out.push(mx, mz);
          mitred = true;
        }
      }
      if (!mitred) {
        out.push(p0x, p0z);
        if (Math.hypot(p1x - p0x, p1z - p0z) > 0.3) out.push(p1x, p1z);
      }
      joints.push([first, out.length / 2 - 1, lead, crossNode >= 0 && k === 1 ? crossNode : undefined]);
      if (lead === 0) turns.push(0);
    }
    out.push(...at(m - 1, m));
    if (spot) out.push(spot.x, spot.z);
    const cum = [0];
    for (let i = 0; i + 3 < out.length; i += 2) cum.push(cum[cum.length - 1] + Math.hypot(out[i + 2] - out[i], out[i + 3] - out[i + 1]));
    const len = cum[cum.length - 1];
    const corners: Corner[] = [];
    joints.forEach(([first, last, lead], j) => {
      if (lead > 0) corners.push({ s0: cum[first], s1: cum[last], speed: turns[j] > 1.1 ? 5 : turns[j] > 0.6 ? 6.5 : 9 });
    });
    return {
      pts: out,
      len,
      ...(corners.length > 0 ? { corners } : {}),
      ...(this.curb.signals?.enabled ? { gates: this.gatesFor(out, cum, joints, E, mode) } : {}),
    };
  }

  /** The node two edges share, or -1. */
  private sharedNode(e1: number, e2: number): number {
    if (e1 === e2) return -1;
    const a = this.roads.edges[e1];
    const b = this.roads.edges[e2];
    return a.a === b.a || a.a === b.b ? a.a : a.b === b.a || a.b === b.b ? a.b : -1;
  }

  /**
   * The signals along a followed path. A car meets one at every signalled junction it drives through, waiting at the
   * stop line on the road it arrives by. A pedestrian meets one wherever the path crosses a road at a junction, and waits
   * at the curb to cross it.
   */
  private gatesFor(out: number[], cum: number[], joints: [number, number, number, number?][], E: number[], mode: 'walk' | 'drive'): Gate[] {
    const sig = this.curb.signals!;
    const { nodes } = this.roads;
    const gates: Gate[] = [];
    const points = out.length / 2;
    joints.forEach(([first, last, lead, crossing], j) => {
      const node = crossing ?? this.sharedNode(E[j], E[j + 1]);
      if (node < 0 || !sig.isSignalled(node)) return;
      if (mode === 'drive') {
        gates.push({ stop: cum[first] + lead - sig.stopDistance(node), clear: cum[last] + 2, node, group: sig.groupOf(node, E[j]), kind: 'car', lanes: this.roads.edges[E[j]].main && this.curb.half(E[j]) >= 6 ? 2 : 1 });
        return;
      }
      const N = nodes[node];
      for (const arm of sig.armsOf(node)) {
        const e = this.roads.edges[arm];
        const far = nodes[e.a === node ? e.b : e.a];
        const ul = Math.hypot(far.x - N.x, far.z - N.z) || 1;
        const ux = (far.x - N.x) / ul;
        const uz = (far.z - N.z) / ul;
        const reach = 2.4 * (this.walkOffset(arm) + 3);
        const halfRoad = this.curb.half(arm);
        // where the walker's line crosses this road, close to the junction (not merely running along it)
        for (let i = Math.max(0, first - 1); i <= Math.min(last, points - 2); i++) {
          const ax = out[2 * i];
          const az = out[2 * i + 1];
          const dx = out[2 * i + 2] - ax;
          const dz = out[2 * i + 3] - az;
          const sl = Math.hypot(dx, dz);
          if (sl < 0.5) continue;
          const cr = dx * uz - dz * ux;
          if (Math.abs(cr) < 0.35 * sl) continue;
          const wx = N.x - ax;
          const wz = N.z - az;
          const t = (wx * uz - wz * ux) / cr;
          const r = (wx * dz - wz * dx) / cr;
          if (t < 0 || t > 1 || r < 0.3 || r > reach) continue;
          const at = cum[i] + t * sl;
          gates.push({ stop: at - halfRoad - 0.9, clear: at + halfRoad + 0.4, node, group: sig.groupOf(node, arm), kind: 'ped', lanes: 1 });
          break;
        }
      }
    });
    gates.sort((a, b) => a.stop - b.stop);
    return gates.filter((g, i) => i === 0 || g.stop > gates[i - 1].stop + 0.25);
  }

  /** Adds newly appended edges to the adjacency lists (roads only ever grow). */
  private sync(): void {
    const { nodes, edges } = this.roads;
    while (this.adj.length < nodes.length) this.adj.push([]);
    for (; this.built < edges.length; this.built++) {
      const e = edges[this.built];
      const len = this.edgeLength(this.built);
      this.adj[e.a].push({ to: e.b, edge: this.built, len });
      this.adj[e.b].push({ to: e.a, edge: this.built, len });
    }
  }

  private heapPush(item: [number, number]): void {
    const h = this.heap;
    h.push(item);
    for (let i = h.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (h[p][0] <= h[i][0]) break;
      [h[p], h[i]] = [h[i], h[p]];
      i = p;
    }
  }

  private heapPop(): [number, number] | undefined {
    const h = this.heap;
    if (h.length === 0) return undefined;
    const top = h[0];
    const last = h.pop()!;
    if (h.length > 0) {
      h[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < h.length && h[l][0] < h[m][0]) m = l;
        if (r < h.length && h[r][0] < h[m][0]) m = r;
        if (m === i) break;
        [h[m], h[i]] = [h[i], h[m]];
        i = m;
      }
    }
    return top;
  }
}

/** Point `dist` along the path (clamped), plus the heading of the segment there, written into `out`. */
export function pointAlong(path: Path, dist: number, out: { x: number; z: number; heading: number }): void {
  const { pts } = path;
  const n = pts.length / 2;
  if (n < 2) {
    out.x = pts[0];
    out.z = pts[1];
    return;
  }
  const cum = cumOf(path);
  const d = Math.max(0, dist);
  // the first segment whose far end is at or past the distance (the last one if it is past them all)
  let lo = 0;
  let hi = n - 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid + 1] >= d) hi = mid;
    else lo = mid + 1;
  }
  const i = lo * 2;
  const dx = pts[i + 2] - pts[i];
  const dz = pts[i + 3] - pts[i + 1];
  const seg = cum[lo + 1] - cum[lo];
  const t = seg > 0 ? Math.min(1, (d - cum[lo]) / seg) : 0;
  out.x = pts[i] + dx * t;
  out.z = pts[i + 1] + dz * t;
  out.heading = Math.atan2(dz, dx);
}

const cums = new WeakMap<Path, { n: number; cum: Float64Array }>();
/** The distance along a route to each of its points (worked out once; again if the route has grown). */
function cumOf(path: Path): Float64Array {
  const n = path.pts.length / 2;
  let c = cums.get(path);
  if (!c || c.n !== n) {
    const cum = new Float64Array(n);
    for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(path.pts[2 * i] - path.pts[2 * i - 2], path.pts[2 * i + 1] - path.pts[2 * i - 1]);
    cums.set(path, (c = { n, cum }));
  }
  return c.cum;
}
