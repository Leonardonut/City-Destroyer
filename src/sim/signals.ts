import type { RoadGraph } from './roads';

/**
 * Length of a full signal cycle in game days: 18 seconds at 1x, so a red light is a short wait for a car crossing town.
 * Time here is game time, so the lights speed up and slow down with the game like everything else.
 */
export const SIGNAL_CYCLE = 0.025;
export type Light = 'green' | 'yellow' | 'red';
/** What a pedestrian signal shows: walk, flashing (finish crossing, don't start), or stop. */
export type Walk = 'walk' | 'flash' | 'stop';

// fractions of the cycle: each of the two phases gets green, then yellow, then red while the other phase runs
const GREEN = 0.4;
const YELLOW = 0.06;
const WALK = 0.24;

/** Bar of the stop line and the gap to the crosswalk, measured out from the junction pad. */
export const STOP_LINE = 5;
/** Where a car's centre stops: the line, plus its own half length. */
const STOP_CENTRE = STOP_LINE + 2.7;

/**
 * Traffic signals at every junction where three or more roads meet (when the theme has signals). Roads at a junction fall
 * into two phases by their direction (the two axes of the street grid), which take turns: green, yellow, red, with a
 * short all-red gap. Pedestrians crossing a road walk while the other phase has green. Every junction runs the same
 * cycle at its own offset, so the lights across a district are not in lockstep.
 */
export class Signals {
  private arms: number[][] = [];
  private built = 0;
  /** Junctions whose signals have been destroyed: nobody waits at them, the lights show nothing. */
  readonly dead = new Set<number>();

  constructor(
    private readonly roads: RoadGraph,
    readonly enabled: boolean,
    /** Half the paved width of an edge. */
    private readonly half: (edge: number) => number,
  ) {}

  /** Roads only ever grow, so the incident-edge lists just catch up with new edges. */
  private sync(): void {
    const { nodes, edges } = this.roads;
    while (this.arms.length < nodes.length) this.arms.push([]);
    for (; this.built < edges.length; this.built++) {
      this.arms[edges[this.built].a].push(this.built);
      this.arms[edges[this.built].b].push(this.built);
    }
  }

  /** The roads meeting at a node. */
  armsOf(node: number): number[] {
    this.sync();
    return this.arms[node] ?? [];
  }

  isSignalled(node: number): boolean {
    return this.enabled && this.armsOf(node).length >= 3;
  }

  /** Which phase (0 or 1) traffic coming in along `edge` belongs to: by the road's direction at the junction. */
  groupOf(node: number, edge: number): 0 | 1 {
    const { nodes, edges } = this.roads;
    const e = edges[edge];
    const other = nodes[e.a === node ? e.b : e.a];
    let a = Math.atan2(other.z - nodes[node].z, other.x - nodes[node].x);
    a = ((a % Math.PI) + Math.PI) % Math.PI;
    return a >= Math.PI / 4 && a < (3 * Math.PI) / 4 ? 1 : 0;
  }

  /** How far before the middle of a junction a car waits at the stop line (the centre of the car). */
  stopDistance(node: number): number {
    let pad = 0;
    for (const e of this.armsOf(node)) pad = Math.max(pad, this.half(e));
    return pad + STOP_CENTRE;
  }

  /** Where in its cycle (0..1) a junction is at game time `t`. */
  private cycle(node: number, t: number): number {
    const v = t / SIGNAL_CYCLE + ((node * 0.6180339887) % 1);
    return v - Math.floor(v);
  }

  /** The vehicle signal for a phase. */
  light(node: number, group: number, t: number): Light {
    const u = (this.cycle(node, t) - group * 0.5 + 1) % 1;
    return u < GREEN ? 'green' : u < GREEN + YELLOW ? 'yellow' : 'red';
  }

  /** The pedestrian signal for crossing a road of `group`: walking is allowed while the other phase starts its green. */
  walk(node: number, group: number, t: number): Walk {
    const u = (this.cycle(node, t) - (1 - group) * 0.5 + 1) % 1;
    return u < WALK ? 'walk' : u < GREEN + YELLOW ? 'flash' : 'stop';
  }

  /** The moment vehicles of a phase next get a green, at or after `t`. */
  nextGreen(node: number, group: number, t: number): number {
    if (this.dead.has(node)) return t;
    const u = (this.cycle(node, t) - group * 0.5 + 1) % 1;
    return u < GREEN ? t : t + (1 - u) * SIGNAL_CYCLE + 1e-9;
  }

  /** The moment pedestrians may next start crossing a road of `group`, at or after `t`. */
  nextWalk(node: number, group: number, t: number): number {
    if (this.dead.has(node)) return t;
    const u = (this.cycle(node, t) - (1 - group) * 0.5 + 1) % 1;
    return u < WALK ? t : t + (1 - u) * SIGNAL_CYCLE + 1e-9;
  }
}
