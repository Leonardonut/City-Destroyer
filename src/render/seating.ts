/** A piece of street furniture people use: a bench (two seats) or a bus stop shelter (a few places to wait). */
export interface Furniture {
  x: number;
  z: number;
  /** The direction it faces (towards the road), radians. */
  angle: number;
}

/** Somewhere a person can be put: where, which way they face, and what they are doing there. */
export interface Spot {
  key: number;
  x: number;
  z: number;
  heading: number;
  kind: 'bench' | 'stop';
}

const CELL = 24;

/**
 * Seats on benches and places at bus stops for the people standing about the streets. Each person who takes one keeps it for as
 * long as they stay standing, and no two people share a spot, so nobody sits in anybody's lap or queues inside anybody else.
 */
export class Seating {
  private readonly grid = new Map<number, Spot[]>();
  private readonly taken = new Map<number, number>(); // spot key -> person
  private readonly held = new Map<number, Spot>(); // person -> spot
  private nextKey = 0;

  constructor(benches: readonly Furniture[] = [], stops: readonly Furniture[] = []) {
    for (const b of benches)
      for (const side of [-0.45, 0.45]) this.add('bench', b, -0.1, side, b.angle);
    for (const s of stops)
      for (let i = 0; i < 5; i++) this.add('stop', s, 0.2, (i - 2) * 0.55, s.angle + Math.PI / 2);
  }

  private add(kind: Spot['kind'], f: Furniture, along: number, across: number, heading: number): void {
    // (along: toward the road; across: along the bench or shelter)
    const c = Math.cos(f.angle);
    const s = Math.sin(f.angle);
    const spot: Spot = { key: this.nextKey++, x: f.x + along * c - across * s, z: f.z + along * s + across * c, heading, kind };
    const k = Math.floor(spot.x / CELL) * 100003 + Math.floor(spot.z / CELL);
    const cell = this.grid.get(k);
    if (cell) cell.push(spot);
    else this.grid.set(k, [spot]);
  }

  /** The spot a person has, if any. */
  of(id: number): Spot | undefined {
    return this.held.get(id);
  }

  /** Gives a standing person the nearest free spot of this kind within `reach` metres (or the one they already have). */
  take(id: number, x: number, z: number, kind: Spot['kind'], reach: number): Spot | null {
    const have = this.held.get(id);
    if (have) return have.kind === kind ? have : null;
    let best: Spot | null = null;
    let bestD = reach * reach;
    const c0x = Math.floor((x - reach) / CELL);
    const c1x = Math.floor((x + reach) / CELL);
    const c0z = Math.floor((z - reach) / CELL);
    const c1z = Math.floor((z + reach) / CELL);
    for (let cx = c0x; cx <= c1x; cx++)
      for (let cz = c0z; cz <= c1z; cz++)
        for (const spot of this.grid.get(cx * 100003 + cz) ?? []) {
          if (spot.kind !== kind || this.taken.has(spot.key)) continue;
          const d = (spot.x - x) ** 2 + (spot.z - z) ** 2;
          if (d < bestD) {
            bestD = d;
            best = spot;
          }
        }
    if (best) {
      this.taken.set(best.key, id);
      this.held.set(id, best);
    }
    return best;
  }

  /** Frees the spots of everyone who is not among `standing` any more (they walked off, or went indoors). */
  keepOnly(standing: ReadonlySet<number>): void {
    for (const [id, spot] of this.held)
      if (!standing.has(id)) {
        this.held.delete(id);
        this.taken.delete(spot.key);
      }
  }

  get count(): number {
    return this.held.size;
  }
}
