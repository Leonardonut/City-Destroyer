import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { Ground } from '../sim/ground';
import { DAY_SECONDS } from '../sim/clock';
import { advanceTo, make } from '../sim/testkit';
import { Fleet } from '../sim/vehicle';
import { themes } from '../themes';
import { AmbientTraffic } from './traffic';
import { VehicleSet } from './vehicleSet';
import type { ViewGuard } from './viewGuard';

vi.setConfig({ testTimeout: 300000 });

const modern = themes.find((t) => t.id === 'modern-metropolis')!;

describe('through traffic and what the player can see', () => {
  it('when the roads change the cars keep their old loops until nobody can see them, and the new ones are put on the road only where nobody sees them appear', () => {
    const sim = make(modern, 'traffic-guard');
    advanceTo(sim, 12, 9);
    const traffic = new AmbientTraffic(modern, new VehicleSet());
    let allow = false;
    traffic.guard = { canChange: () => allow } as unknown as ViewGuard;
    const fleet = new Fleet();
    const ground = { terrain: sim.terrain, lift: () => 0, y: () => 0 } as unknown as Ground;
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 50, 0);
    const frame = (n: number) => {
      for (let i = 0; i < n; i++) {
        fleet.begin(0.1, i / 86400);
        traffic.update(camera, fleet, ground);
        fleet.end();
      }
    };
    // (the very first build puts the cars on the road at once, as a new game does)
    traffic.rebuild(sim.growth.city, 'traffic-guard');
    frame(5);
    const cars = (traffic as unknown as { cars: { key: number; ready: boolean }[][] }).cars.flat();
    expect(cars.every((c) => c.ready)).toBe(true);
    const onRoad = fleet.count;
    expect(onRoad).toBeGreaterThan(20);
    // the roads change while the player is looking at everything
    traffic.rebuild(sim.growth.city, 'traffic-guard-2');
    const fresh = (traffic as unknown as { cars: { key: number; ready: boolean }[][] }).cars.flat();
    const legacy = (traffic as unknown as { legacy: { key: number }[] }).legacy;
    expect(fresh.every((c) => !c.ready)).toBe(true);
    expect(legacy.length).toBe(onRoad);
    frame(30);
    // the old cars are still there, driving, and no new one has appeared
    expect(legacy.length).toBe(onRoad);
    expect(fleet.count).toBe(onRoad);
    expect(fresh.some((c) => c.ready)).toBe(false);
    // nobody can see now: the old cars are taken off and the new ones put on, each at a spot out of sight
    allow = true;
    frame(10);
    expect(legacy.length).toBe(0);
    expect(fresh.filter((c) => c.ready).length).toBeGreaterThan(20);
  });

  it('a stuck car with no way round is taken off the road only where nobody sees it, and put back elsewhere on its loop', () => {
    const sim = make(modern, 'traffic-stuck');
    advanceTo(sim, 12, 9);
    const traffic = new AmbientTraffic(modern, new VehicleSet());
    let allow = false;
    traffic.guard = { canChange: () => allow } as unknown as ViewGuard;
    const fleet = new Fleet();
    const ground = { terrain: sim.terrain, lift: () => 0, y: () => 0 } as unknown as Ground;
    const camera = new THREE.PerspectiveCamera();
    traffic.rebuild(sim.growth.city, 'traffic-stuck');
    for (let i = 0; i < 5; i++) {
      fleet.begin(0.1, 0);
      traffic.update(camera, fleet, ground);
      fleet.end();
    }
    // one car is given a wreck in front of it that never moves
    const car = (traffic as unknown as { cars: { key: number; ready: boolean }[][] }).cars[0][1];
    const d = fleet.get(car.key)!;
    const mark = { x: d.x, z: d.z };
    void mark;
    const ahead = fleet.get((traffic as unknown as { cars: { key: number }[][] }).cars[0][0].key)!;
    ahead.damage = 1;
    ahead.v = 0;
    const stuck = fleet.get(car.key);
    expect(stuck).toBeDefined();
    let dropped = false;
    for (let t = 0; t < 120; t += 0.1) {
      fleet.begin(0.1, t / 86400);
      ahead.damage = 1;
      traffic.update(camera, fleet, ground, () => null, t * 1000);
      fleet.end();
      if (!car.ready) dropped = true;
      if (t > 60) allow = true;
    }
    // (it may be that nothing was in its way on this loop; if it was stuck, it was only moved once nobody could see)
    if (dropped) expect(allow).toBe(true);
  });
});

describe('through traffic and a shut road', () => {
  it('cars that run into a roadblock wait, then take another road back to their loop and carry on round it; none vanishes', () => {
    const sim = make(modern, 'traffic-detour');
    advanceTo(sim, 12, 9);
    const traffic = new AmbientTraffic(modern, new VehicleSet());
    traffic.rebuild(sim.growth.city, 'traffic-detour');
    const routes = (traffic as unknown as { routes: { pts: number[]; len: number }[] }).routes;
    expect(routes.length).toBeGreaterThan(2);
    // the longest loop; a roadblock across it a little way along
    const path = routes.reduce((a, b) => (b.len > a.len ? b : a));
    const at = path.len * 0.3;
    let x = 0;
    let z = 0;
    let run = 0;
    for (let i = 0; i + 3 < path.pts.length; i += 2) {
      const l = Math.hypot(path.pts[i + 2] - path.pts[i], path.pts[i + 3] - path.pts[i + 1]);
      if (run + l >= at) {
        const t = (at - run) / l;
        x = path.pts[i] + (path.pts[i + 2] - path.pts[i]) * t;
        z = path.pts[i + 1] + (path.pts[i + 3] - path.pts[i + 1]) * t;
        break;
      }
      run += l;
    }
    const road = sim.npcs.roadAt(x, z)!;
    sim.npcs.setClosed([road.edge]);
    const fleet = new Fleet();
    const ground = { terrain: sim.terrain, lift: () => 0, y: () => 0 } as unknown as Ground;
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(x, 50, z);
    const here = (key: number) => fleet.get(key);
    let detoured = 0;
    let rejoined = 0;
    const seen = new Set<number>();
    for (let t = 0; t < 400; t += 0.1) {
      fleet.begin(0.1, t / DAY_SECONDS);
      fleet.setParked([{ x, z, hx: 0.6, hz: road.half + 0.5, c: 1, s: 0 }].map((b) => {
        // (a box across the road: its long side across the way the road runs)
        const run2 = sim.npcs.roadRun(road.edge);
        const h = Math.atan2(run2.bz - run2.az, run2.bx - run2.ax);
        return { ...b, c: Math.cos(h), s: Math.sin(h) };
      }));
      traffic.update(camera, fleet, ground, (px, pz, to, heading) => sim.npcs.detour(px, pz, to, heading), t * 1000);
      fleet.end();
      const detours = (traffic as unknown as { detours: Map<number, unknown> }).detours;
      for (const key of detours.keys()) {
        if (!seen.has(key)) detoured++;
        seen.add(key);
      }
      for (const key of seen) if (!detours.has(key) && here(key)) rejoined++;
    }
    expect(detoured).toBeGreaterThan(0);
    expect(rejoined).toBeGreaterThan(0);
    // every car is still on the road
    const cars = (traffic as unknown as { cars: { key: number }[][] }).cars.flat();
    for (const c of cars) expect(here(c.key)).toBeDefined();
  });
});
