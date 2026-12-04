import type { Theme } from '../themes/schema';
import { pointRectDist, segmentRectDist } from './geom';
import { DAY_SECONDS } from './clock';
import { CleanupCrews } from './cleanup';
import { PoliceService } from './police';
import { PanicService } from './panic';
import { Wrecks } from './wrecks';
import { Collapses } from './collapse';
import { FireService } from './firefighting';
import { CityGrowth, type Building } from './growth';
import { Hazards } from './hazards';
import { Weather } from './weather';
import { Grid } from './spatial';
import { NpcSim, TICKS_PER_DAY } from './npcsim';
import { START_HOUR } from './clock';
import { heightAt, type Terrain } from './terrain';

/** NPC ticks per growth tick (growth ticks every 0.25 game days). */
const GROWTH_EVERY = TICKS_PER_DAY / 4;
/** More pending ticks than this in one step counts as fast-forward. */
const FAST_FORWARD = 12;

/**
 * Drives city growth and the citizens together from one integer tick counter, so a given seed evolves identically
 * however time is chunked into step() calls.
 */
export class Simulation {
  readonly growth: CityGrowth;
  readonly npcs: NpcSim;
  /** The weather a god has called. */
  readonly weather = new Weather();
  /** Buildings coming down as physics, and the rubble they leave. */
  readonly collapses: Collapses;
  /** Fires, floods, meteors and the theme's disaster. */
  readonly hazards: Hazards;
  /** Fire trucks from the stations, and the crews that put fires out. */
  readonly fireService: FireService;
  /** Vehicles thrown by blasts: flying, lying as wrecks, burning, blowing up. */
  readonly wrecks = new Wrecks();
  /** Police cars from the stations: patrols, cordons at falls and fires, and roadblocks round debris. */
  readonly police: PoliceService;
  /** The fright of people (and, through the game, of drivers) at explosions, falls and fires. */
  readonly panic: PanicService;
  /** Citizens called out to clear away the wreckage of fallen buildings. */
  readonly cleanup: CleanupCrews;
  private acc = 0;
  private footprints = new Grid<Building>(32);
  private footprintVersion = -1;

  constructor(
    readonly terrain: Terrain,
    readonly theme: Theme,
    seed: string | number,
  ) {
    this.growth = new CityGrowth(terrain, theme, seed);
    this.growth.externalPopulation = true;
    this.npcs = new NpcSim(this.growth, theme, seed);
    this.npcs.walkable = (x, z) => this.walkable(x, z);
    this.collapses = new Collapses(terrain, this.growth, this.npcs, theme, seed, (x, z) => this.walkable(x, z));
    this.hazards = new Hazards(terrain, this.growth, this.npcs, theme, this.weather, this.collapses, seed);
    this.fireService = new FireService(this.growth, this.npcs, this.hazards, this.collapses, seed);
    this.police = new PoliceService(this.growth, this.npcs, this.hazards, this.collapses, this.fireService, this.wrecks, seed);
    this.cleanup = new CleanupCrews(this.npcs, this.hazards, this.collapses, (x, z) => this.walkable(x, z), seed);
    this.panic = new PanicService(this.npcs, this.growth, {
      walkable: (x, z) => this.walkable(x, z),
      blocked: (ax, ay, az, bx, bz) => this.blocksSight(ax, ay, az, bx, bz),
      danger: (x, z) => this.dangerAt(x, z),
      fires: () => this.hazards.fires,
      busy: (id) => this.collapses.fleeing.has(id),
    });
    // every disaster sounds the alarm: a building coming down, a rocket or a car exploding, a meteor, a bomb
    const alarm = (a: Parameters<PanicService['alarm']>[0]) => void this.panic.alarm(a);
    this.collapses.alarmHook = alarm;
    this.collapses.panic = this.panic;
    this.hazards.alarmHook = alarm;
    this.npcs.syncHousing(true);
    this.growth.population = this.npcs.count;
  }

  /** Can a person stand here? Not in water, off the map, or inside a building. Used to steer possessed citizens. */
  walkable(x: number, z: number): boolean {
    const lim = this.terrain.size / 2 - 4;
    if (Math.abs(x) > lim || Math.abs(z) > lim || heightAt(this.terrain, x, z) < this.terrain.waterLevel - 0.3) return false;
    if (this.footprintVersion !== this.growth.version) {
      this.footprints = new Grid<Building>(32);
      for (const b of this.growth.buildings) {
        const r = Math.hypot(b.w, b.d) / 2 + 1;
        this.footprints.insert(b, b.x - r, b.z - r, b.x + r, b.z + r);
      }
      this.footprintVersion = this.growth.version;
    }
    return !this.footprints.query(x - 1, z - 1, x + 1, z + 1).some((b) => pointRectDist(b, x, z) < 0.6);
  }

  /** Whether a building taller than a point in the air stands between it and a person at (bx, bz): they hear what happened, they do not see it. */
  blocksSight(ax: number, ay: number, az: number, bx: number, bz: number): boolean {
    this.walkable(ax, az); // (brings the footprints up to date)
    const fh = this.theme.buildings.floorHeight;
    for (const b of this.footprints.query(Math.min(ax, bx) - 2, Math.min(az, bz) - 2, Math.max(ax, bx) + 2, Math.max(az, bz) + 2)) {
      if (b.groundY + Math.max(b.floors, b.targetFloors, 1) * fh < ay + 1.5) continue; // (lower than the event: no cover)
      if (pointRectDist(b, ax, az) < 0.6 || pointRectDist(b, bx, bz) < 0.6) continue; // (they are at its foot, or it is the building that went)
      if (segmentRectDist(b, ax, az, bx, bz) < 0.05) return true;
    }
    return false;
  }

  /** Whether a frightened person should keep out of a spot: a fire, the ground under a falling building, a crater. */
  dangerAt(x: number, z: number): boolean {
    for (const f of this.hazards.fires) if (f.phase === 'burning' && Math.hypot(f.x - x, f.z - z) < f.radius + 2.5) return true;
    for (const c of this.collapses.active) if (Math.hypot(c.x - x, c.z - z) < c.reach + 4) return true;
    for (const p of this.hazards.pits) if (p.radius >= 1.6 && Math.hypot(p.x - x, p.z - z) < p.radius * 0.9) return true;
    return false;
  }

  /** Whether a point in the air is inside a building, and which way is out of it (for wrecks thrown against the walls). */
  wallAt(x: number, y: number, z: number): { nx: number; nz: number } | null {
    this.walkable(x, z); // (brings the footprints up to date)
    for (const b of this.footprints.query(x - 1, z - 1, x + 1, z + 1)) {
      if (pointRectDist(b, x, z) > 0.5 || y > b.groundY + Math.max(b.floors, b.targetFloors, 1) * this.theme.buildings.floorHeight) continue;
      const d = Math.hypot(x - b.x, z - b.z) || 1;
      return { nx: (x - b.x) / d, nz: (z - b.z) / d };
    }
    return null;
  }

  /** Game time in days (whole ticks only). */
  get time(): number {
    return this.npcs.time;
  }

  /** Advances by `days` of game time, all of it: callers (the frame loop) bound how much they pass in per frame. */
  step(days: number): void {
    this.acc += days * TICKS_PER_DAY;
    this.npcs.forceAggregate = this.acc > FAST_FORWARD;
    while (this.acc >= 1) {
      this.acc -= 1;
      this.npcs.tick();
      if (this.npcs.ticks % GROWTH_EVERY === 0) {
        this.growth.tick();
        this.npcs.syncHousing();
        this.growth.population = this.npcs.count;
      }
    }
    this.npcs.smooth = (this.npcs.ticks + this.acc) / TICKS_PER_DAY;
    this.weather.step(days * DAY_SECONDS);
    this.hazards.step(days * DAY_SECONDS);
    this.fireService.step(days * DAY_SECONDS);
    this.police.step(days * DAY_SECONDS);
    this.cleanup.step(days * DAY_SECONDS);
  }

  /** Runs the clock forward to the next time it is `hour` (0..24), simulating everything on the way. */
  advanceToHour(hour: number): void {
    const now = (((this.time * 24 + START_HOUR) % 24) + 24) % 24;
    let hours = (((hour - now) % 24) + 24) % 24;
    if (hours < 0.01) hours = 24;
    // in chunks, so the frame that asked is not held up by a whole day in one go
    this.step(hours / 24);
  }
}
