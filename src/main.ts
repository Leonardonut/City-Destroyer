import * as THREE from 'three';
import './ui/style.css';
import { BuildingsView } from './render/buildingsView';
import { InteriorView } from './render/interiorView';
import { CameraRig } from './render/cameraRig';
import { AmbientTraffic, type TrafficHints } from './render/traffic';
import { VehicleSet } from './render/vehicleSet';
import { Sky } from './render/sky';
import { EventsView } from './render/eventsView';
import { TerraformView } from './render/terraformView';
import { DebrisView } from './render/debrisView';
import { FireView } from './render/fireView';
import { CrashSound } from './render/crash';
import { trimUploads } from './render/uploads';
import { BloodView } from './render/bloodView';
import { CraterView } from './render/craterView';
import { StreetDamage } from './sim/streetdamage';
import { surfaceMix } from './sim/surface';
import { PoliceView } from './render/policeView';
import { ViewGuard } from './render/viewGuard';
import { Siren } from './render/siren';
import { PowersView } from './render/powersView';
import { NukeView } from './render/nukeView';
import { drawWrecks } from './render/wreckView';
import { BodyDirector } from './sim/bodies';
import { settings } from './ui/settings';
import { buildInfillView, buildLotsView, buildRoadsView, buildStreetView, type StreetView } from './render/cityView';
import { NpcView } from './render/npcView';
import { buildGallery, type Gallery } from './gallery';
import { buildTerrainView, disposeGroup, type TerrainView } from './render/terrainView';
import { urbanMask } from './sim/urban';
import { DAY_SECONDS, WEEKDAYS, dayOfWeek, dayOnlySpeed, formatClock, hoursUntilDay, isDark } from './sim/clock';
import { generateName } from './sim/names';
import { hourOf } from './sim/npcsim';
import { makeRng } from './sim/rng';
import { Simulation } from './sim/simulation';
import { Fleet, type Drive } from './sim/vehicle';
import { NUKE } from './sim/hazards';
import { vehicleHit, MASS, PART, type VehicleHit } from './sim/blast';
import type { Obstacle } from './sim/physics';
import { ParkedCars, type ParkedCar } from './sim/parking';
import { drawParked } from './render/parkedView';
import { parkedVehicle, VEHICLES, type VehicleLook } from './sim/vehicles';
import { Burn } from './sim/burn';
import { FireSound } from './render/fireSound';
import { NukeUi } from './ui/nukeUi';
import { generateBeach } from './sim/beach';
import { inCrater, survives } from './sim/crater';
import { generateInfill } from './sim/infill';
import { Ground } from './sim/ground';
import { generateRoadside } from './sim/roadside';
import { generateStreetscape, type Prop } from './sim/streetscape';
import { generateTerrain, heightAt, type Terrain } from './sim/terrain';
import type { Theme } from './themes/schema';
import { getTheme, themes } from './themes';
import { GodTools } from './ui/tools';
import { initUi } from './ui/ui';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 2, 6500); // (a nearer far plane and a farther near one keep coplanar layers from flickering at a distance)
const hemi = new THREE.HemisphereLight('#ffffff', '#445544', 1);
const sun = new THREE.DirectionalLight('#ffffff', 1);
sun.position.set(300, 500, 200);
const moon = new THREE.DirectionalLight('#9fb4e8', 0);
scene.add(hemi, sun, moon);
/** The sky: a dome round the camera (sun, moon, stars, clouds, weather), whose horizon colour is the fog's. */
const sky = new Sky();
scene.add(sky.group);

/** Everything that exists for the current game; replaced wholesale by New game. */
interface World {
  terrain: Terrain;
  theme: Theme;
  seed: string;
  sim: Simulation;
  root: THREE.Group;
  terrainView: TerrainView;
  buildings: BuildingsView;
  npcView: NpcView;
  street: StreetView;
  /** Ground of the filled gaps between plots (parks, plazas, parking lots). */
  ground: THREE.Mesh;
  /** Height of the pavement (or bare ground) under any point: what people, cars and street furniture stand on. */
  surface: Ground;
  events: EventsView;
  traffic: AmbientTraffic;
  /** Draws every vehicle on the road: the citizens' cars and the through traffic share it. */
  vehicles: VehicleSet;
  /** Drives every car on the road (the citizens' own and the through traffic), so they keep a gap and obey the lights. */
  fleet: Fleet;
  /** Turns kills and knock-downs into ragdolls (or cartoon poofs) and keeps flung people's bodies and the sim in step. */
  bodies: BodyDirector;
  /** Lightning, meteors, the theme's disaster, fire, flood, weather and death effects. */
  powers: PowersView;
  /** The nuclear bomb: countdown, fireball, mushroom cloud and shock ring. */
  nuke: NukeView;
  /** Vehicles a blast has thrown off the road. */
  wrecks: Simulation['wrecks'];
  /** Cars standing at the kerb and in the lots (the scenery's, and the citizens' own once they have driven there). */
  parked: ParkedCars;
  /** What burns besides buildings and ground: wrecked cars and furniture, and how the fire spreads to them. */
  burn: Burn;
  /** The wrecks of fallen buildings: pieces, rubble, dust and glass. */
  debris: DebrisView;
  /** Fire engines, firefighters and their water. */
  fire: FireView;
  /** Blood: sprays, splatters on the ground and walls, pools. */
  blood: BloodView;
  /** The holes explosions leave in the road and the ground. */
  crater: CraterView;
  /** What blasts have done to the street furniture and the trees. */
  damage: StreetDamage;
  /** Which wrecks were last told to the traffic and walkers as obstacles. */
  wreckSig: string;
  /** What shows through the holes in buildings: floors, walls, furniture, bent bars. */
  interior: InteriorView;
  /** Police cars, officers, cones and barriers. */
  police: PoliceView;
  /** collapses.version when the fleet and walkers were last told where debris lies. */
  blockVersion: number;
  terraform: TerraformView;
  roads: THREE.Mesh;
  lots: THREE.Mesh;
  cityVersion: number;
  /** growth.version and time (ms) of the last ground repaving; the mask is costly, so it is throttled. */
  paved: { version: number; at: number };
}
let world: World | null = null;
/** Development only: pins the time of day for screenshots. */
let debugHour: number | null = null;
/** How far the announcements about the landmark have got: 0 none, 1 construction started, 2 finished. */
let landmarkNews = 0;
let gallery: Gallery | null = null;
let galleryTheme: Theme | null = null;
let galleryNight = false;
let speed = 1;
/** The speed the player chose, while day-only play is timelapsing through a night (null otherwise), and whether the game itself is the one changing the speed. */
let resumeSpeed: number | null = null;
let autoSpeed = false;
let menuOpen = true;

/** The fire engines' sirens, and the crash of heavy debris. */
const siren = new Siren();
const policeSiren = new Siren('hilo');
const crashSound = new CrashSound();
const fireSound = new FireSound();
const rig = new CameraRig(camera, canvas, (x, z) => (world ? heightAt(world.terrain, x, z) : 0), () => settings.mouseSensitivity);
const ui = initUi(themes, {
  onStart: startGame,
  onToggleCamera: () => rig.setMode(rig.mode === 'free' ? 'orbit' : 'free'),
  onMouseLook: () => rig.toggleMouseLook(),
  mouseLookActive: () => rig.mouseLook,
  onToggleRoads: (v) => world && (world.roads.visible = v),
  onToggleLots: (v) => world && (world.lots.visible = v),
  onSpeed: (v) => {
    speed = v;
    if (!autoSpeed) resumeSpeed = null; // (a speed the player picks replaces the one a night would give back)
  },
  onDayOnly: (on) => {
    if (!on && resumeSpeed !== null) {
      // (the night is no longer being skipped: back to the speed the player chose)
      const back = resumeSpeed;
      resumeSpeed = null;
      setSpeedBy(back);
    }
  },
  onGallery: (id) => startGallery(id),
  onMenuToggle: (open) => {
    menuOpen = open;
    rig.inputEnabled = !open;
  },
});
rig.onMouseLook = (on) => ui.setMouseLook(on);

const tools = new GodTools({
  canvas,
  camera,
  rig,
  world: () => world,
  setSpeed: (v) => ui.setSpeed(v),
});

/** Changes the speed (and its button) on the game's own account, as opposed to the player's. */
function setSpeedBy(v: number): void {
  autoSpeed = true;
  ui.setSpeed(v);
  autoSpeed = false;
}

function disposeMesh(m: THREE.Mesh): void {
  m.geometry.dispose();
  (m.material as THREE.Material).dispose();
}

/** What the through traffic has business with: the bus stops along the streets, and the shops. */
function trafficHints(growth: Simulation['growth'], terrain: Terrain, theme: Theme, seed: string): TrafficHints {
  return {
    busStops: generateStreetscape(terrain, growth.city, theme, seed).filter((p) => p.kind === 'busstop'),
    shops: growth.buildings.filter((b) => b.state === 'complete' && (b.type === 'commercial' || growth.styleOf(b).role === 'store' || growth.styleOf(b).role === 'market')),
  };
}

function makeStreet(w: { sim: Simulation; terrain: Terrain; theme: Theme; seed: string; damage: StreetDamage }): { street: StreetView; ground: THREE.Mesh; surface: Ground; benches: Prop[]; stops: Prop[]; cars: Parameters<ParkedCars['syncScenery']>[0] } {
  const city = w.sim.growth.city;
  const infill = generateInfill(w.terrain, city, w.theme, w.seed);
  const impacts = w.sim.growth.impacts;
  // no paving or planting is left in a crater
  infill.cells = infill.cells.filter((c) => !inCrater(impacts, c.x, c.z));
  infill.lines = infill.lines.filter((l) => !inCrater(impacts, l.x, l.z));
  const props = [...generateStreetscape(w.terrain, city, w.theme, w.seed), ...generateRoadside(w.terrain, city, w.theme, w.seed), ...infill.props, ...generateBeach(w.terrain, city, w.theme, w.seed).props].filter((p) => survives(impacts, p.x, p.z, p.kind === 'tree' || p.kind === 'palm'));
  const surface = new Ground(w.terrain, city, w.theme, infill);
  w.damage.setProps(props);
  w.damage.setForest(w.terrain.trees, city.treeCleared);
  // the cars at the kerb are not painted on: they are real cars that can be hit, burnt, thrown and driven away
  const cars = props.filter((p) => p.kind === 'parked').map((p) => ({ key: `${Math.round(p.x * 2)}:${Math.round(p.z * 2)}`, x: p.x, z: p.z, heading: p.angle, look: parkedVehicle(Math.round(p.x * 7.3 + p.z * 13.1) + p.variant * 101) }));
  return { street: buildStreetView(props, surface, w.theme), ground: buildInfillView(infill, w.terrain), surface, benches: props.filter((p) => p.kind === 'bench'), stops: props.filter((p) => p.kind === 'busstop'), cars };
}

function disposeWorld(): void {
  tools.reset();
  if (world) {
    scene.remove(world.root);
    disposeGroup(world.root);
    world.buildings.dispose();
    world.interior.dispose();
    world.police.dispose();
    world.blood.dispose();
    world.crater.dispose();
    world.npcView.dispose();
    world.street.dispose();
    disposeMesh(world.ground);
    world.events.dispose();
    world.powers.dispose();
    world.nuke.dispose();
    world.wrecks.clear();
    world.bodies.clear();
    world = null;
  }
  if (gallery) {
    scene.remove(gallery.group);
    gallery.dispose();
    gallery = null;
  }
}

/** Every building style of a theme on a lawn, to compare designs side by side (N toggles night). */
function startGallery(themeId: string): void {
  disposeWorld();
  const theme = getTheme(themeId);
  gallery = buildGallery(theme, document.body);
  galleryNight = false;
  galleryTheme = theme;
  scene.add(gallery.group);
  scene.fog = new THREE.FogExp2(theme.mood.fogColor, theme.mood.fogDensity * 0.4);
  rig.frame(gallery.center.x, 0, gallery.center.z, gallery.center.dist);
  ui.setHud({ city: 'Building gallery', theme: theme.name, seed: '-', legend: [] });
  ui.setClock('N toggles night. New game returns to the menu.');
  ui.setPop('');
  ui.setStats('');
}

function startGame(themeId: string, seed: string): void {
  resumeSpeed = null;
  disposeWorld();
  landmarkNews = 0;
  const theme = getTheme(themeId);
  const terrain = generateTerrain(theme.terrain, seed);
  const sim = new Simulation(terrain, theme, seed);
  sim.npcs.watched = watched;
  const growth = sim.growth;
  const terrainView = buildTerrainView(terrain, theme, sky.uniforms);
  const buildings = new BuildingsView(theme);
  const vehicles = new VehicleSet();
  const npcView = new NpcView(vehicles);
  const damage = new StreetDamage();
  const { street, ground, surface, benches, stops, cars } = makeStreet({ sim, terrain, theme, seed, damage });
  const parked = new ParkedCars();
  parked.syncScenery(cars);
  npcView.parked = parked;
  npcView.guard = guard;
  parked.canVanish = (x, y, z) => guard.canChange(x, y, z);
  const events = new EventsView(terrain);
  const terraform = new TerraformView(terrain);
  npcView.setPlaces(benches, stops);
  const traffic = new AmbientTraffic(theme, vehicles);
  traffic.guard = guard;
  const fleet = new Fleet(() => world?.sim.npcs.signals ?? null);
  const powers = new PowersView(terrain);
  const nuke = new NukeView(terrain);
  const debris = new DebrisView(buildings.makeFacade);
  const fire = new FireView(vehicles);
  const policeView = new PoliceView(vehicles);
  const interior = new InteriorView(theme.buildings.floorHeight, (b) => sim.collapses.shell(b));
  const blood = new BloodView();
  const crater = new CraterView();
  const bodies = new BodyDirector(sim, () => world!.surface, { poof: (x, y, z) => powers.poof(x, y, z), stars: (x, y, z) => powers.stars(x, y, z), blood: (s) => blood.splash(s, surface) }, () => settings.violence, theme.buildings.floorHeight);
  bodies.vehicles = (x, z, r) => obstaclesAround(x, z, r);
  bodies.ragdolls.canVanish = (x, y, z) => guard.canChange(x, y, z);
  sim.wrecks.canVanish = (x, y, z) => guard.canChange(x, y, z);
  sim.collapses.surfaces = (x, z, r) => surfaceMix(terrain, world?.surface ?? surface, x, z, r);
  bodies.bleed = () => settings.blood;
  bodies.gore = () => settings.dismember;
  traffic.rebuild(growth.city, seed, trafficHints(growth, terrain, theme, seed));
  const layers = ui.layerState();
  const roads = buildRoadsView(growth.city, terrain, theme);
  const lots = buildLotsView(growth.city, terrain, theme);
  roads.visible = layers.roads;
  lots.visible = layers.lots;
  terrainView.setCleared(growth.city.treeCleared);
  terrainView.setUrban(urbanMask(terrain, growth, theme.districts.coreRadius));

  const root = new THREE.Group();
  root.add(terrainView.group, roads, lots, ground, street.group, buildings.group, interior.group, npcView.group, events.group, traffic.group, vehicles.group, terraform.group, powers.group, nuke.group, debris.group, fire.group, policeView.group, blood.group, crater.group);
  scene.add(root);
  sim.collapses.knockHook = (id, push) => tools.carHit(id, push, 'Falling debris');
  const wrecks = sim.wrecks;
  const burn = new Burn(sim.hazards, wrecks, sim.collapses, growth, seed);
  world = { terrain, theme, seed, sim, root, terrainView, buildings, npcView, street, ground, surface, events, traffic, vehicles, fleet, bodies, powers, nuke, wrecks, parked, burn, debris, fire, interior, police: policeView, blood, crater, damage, wreckSig: '', blockVersion: -1, terraform, roads, lots, cityVersion: growth.city.version, paved: { version: growth.version, at: performance.now() } };

  // fallen buildings land on the paved ground, and dent and shove the cars they fall on
  sim.collapses.ground = (x, z) => world?.surface.y(x, z) ?? heightAt(terrain, x, z);
  sim.collapses.carHook = (s) => {
    world?.fleet.strike(s, (x, z) => world!.surface.y(x, z));
    world?.parked.strike(s, (x, z) => world!.surface.y(x, z));
  };
  // a disaster frightens the drivers near it; a frightened person keeps out of the traffic and hides behind parked cars
  sim.panic.carAlarm = (a) => void world?.fleet.frighten(a);
  sim.panic.traffic = (x, z) => world?.fleet.near(x, z, 7).some((d) => d.v > 2.5) ?? false;
  sim.panic.cover = (x, z, tx, tz) => {
    let best: { x: number; z: number } | null = null;
    let bestD = 18;
    const mine = Math.hypot(x - tx, z - tz);
    for (const c of world?.parked.near(x, z, 18) ?? []) {
      const away = Math.hypot(c.x - tx, c.z - tz) || 1;
      const d = Math.hypot(c.x - x, c.z - z);
      if (away < mine - 1 || d >= bestD) continue;
      // (the far side of the car from the danger)
      best = { x: c.x + ((c.x - tx) / away) * 2.6, z: c.z + ((c.z - tz) / away) * 2.6 };
      bestD = d;
    }
    return best;
  };
  // a car that falling debris wrecks in the road may burn where it stands
  fleet.wreckHook = (x, z) => world?.burn.igniteCrashed(x, world.surface.y(x, z) + 0.6, z);
  parked.wreckHook = (c) => world?.burn.igniteCrashed(c.x, world.surface.y(c.x, c.z) + 0.6, c.z);

  scene.fog = new THREE.FogExp2(theme.mood.fogColor, theme.mood.fogDensity);
  applyLighting(world);

  const c = growth.city;
  rig.frame(c.center.x, c.center.y, c.center.z, c.radius * 2);
  ui.setHud({
    city: generateName(makeRng(seed, 'city'), theme.names.city),
    theme: theme.name,
    seed,
    legend: Object.entries(theme.districts.types).map(([label, t]) => ({ label, color: t.color })),
  });
}

const tmpB = new THREE.Color();
const NIGHT_HEMI = new THREE.Color('#2a3a6a');
const NIGHT_SKY = new THREE.Color('#0b1226');

/** Sun path, sky/fog colour and lit windows/lamps from the time of day (held at noon during fast-forward). */
function applyLighting(w: World): void {
  const wx = w.sim.weather;
  const h = debugHour ?? (speed > 30 ? 12 : hourOf(Math.max(w.sim.npcs.smooth, w.sim.time)));
  // (in day-only play the sky stays bright, even while paused in the dark)
  const blast = w.sim.hazards.nukeFlashAt(camera.position.x, camera.position.y, camera.position.z);
  applyLightingFor(w.theme, settings.dayOnly && isDark(h) ? 12 : h, w.buildings, w.street, { gloom: Math.max(wx.gloom, w.nuke.gloom), fog: wx.fog, rain: wx.rain, flash: Math.max(w.powers.flash, blast * 0.9) }, w.sim.time);
}

/** What the weather does to the light: cloud (gloom), fog, rain, and a lightning flash. */
interface SkyFx {
  gloom: number;
  fog: number;
  rain: number;
  flash: number;
}

function applyLightingFor(theme: Theme, h: number, buildings: BuildingsView, street: StreetView | null, fx: SkyFx = { gloom: 0, fog: 0, rain: 0, flash: 0 }, day = 0): void {
  const m = theme.mood;
  // 0 = day, 1 = night, with two-hour dawn and dusk ramps
  const night = h < 5 || h >= 20 ? 1 : h < 7 ? 1 - (h - 5) / 2 : h >= 18 ? (h - 18) / 2 : 0;
  const warm = 4 * night * (1 - night);

  // the sky paints itself from the hour, the day (the moon's phase) and the weather; its horizon colour is the fog's
  const horizon = sky.set({ hour: h, day, night, warm, skyColor: m.skyColor, fogColor: m.fogColor, sunColor: m.sunColor, gloom: fx.gloom, fog: fx.fog, rain: fx.rain, flash: fx.flash });
  // the sun is where the sky draws it (never lower than a few degrees, so a facade is lit at all hours) and reddens and dims as it sinks
  const sd = sky.sunDirection;
  sun.position.set(sd.x * 500, Math.max(sd.y * 500, 35), sd.z * 500);
  const low = THREE.MathUtils.smoothstep(sd.y, 0, 0.3);
  sun.intensity = m.sunIntensity * (1 - 0.93 * night) * (1 - 0.75 * fx.gloom) * (0.6 + 0.4 * low);
  sun.color.copy(sky.uniforms.uSunColor.value);
  // and the moon lights the night: cool, soft, by its phase
  const md = sky.moonDirection;
  moon.position.set(md.x * 500, Math.max(md.y * 500, 60), md.z * 500);
  moon.intensity = 0.7 * night * sky.moonLit * THREE.MathUtils.smoothstep(md.y, -0.05, 0.25) * (1 - 0.7 * fx.gloom);
  hemi.intensity = m.ambientIntensity * (1 - 0.68 * night) * (1 - 0.25 * fx.gloom) + fx.flash * 1.5 + 0.05 * night * (0.4 + 0.6 * sky.moonLit);
  hemi.color.set(m.skyColor).lerp(NIGHT_HEMI, night);

  scene.background = horizon;
  (scene.fog as THREE.FogExp2).color.copy(horizon);
  // (a mist lies on the land at dawn and burns off by mid-morning)
  const mist = THREE.MathUtils.smoothstep(h, 4.5, 6.5) * (1 - THREE.MathUtils.smoothstep(h, 7, 9.5));
  (scene.fog as THREE.FogExp2).density = m.fogDensity * (theme === galleryTheme ? 0.4 : 1) * (1 + 4.5 * fx.fog + 1.2 * fx.rain + 1.1 * mist);
  buildings.setNight(night);
  buildings.setHour(h);
  buildings.setSky(tmpB.set(m.skyColor).lerp(NIGHT_SKY, night));
  street?.setNight(night);
}

/** Rebuilds roads/lots/street furniture/trees when the city expanded, and redraws buildings. */
function syncWorld(w: World): void {
  const city = w.sim.growth.city;
  if (city.version !== w.cityVersion) {
    w.cityVersion = city.version;
    w.root.remove(w.roads, w.lots, w.ground, w.street.group);
    disposeMesh(w.ground);
    disposeMesh(w.roads);
    disposeMesh(w.lots);
    w.street.dispose();
    const layers = ui.layerState();
    w.roads = buildRoadsView(city, w.terrain, w.theme);
    w.lots = buildLotsView(city, w.terrain, w.theme);
    const layers2 = makeStreet(w);
    w.street = layers2.street;
    w.ground = layers2.ground;
    w.surface = layers2.surface;
    w.npcView.setPlaces(layers2.benches, layers2.stops);
    w.parked.syncScenery(layers2.cars);
    w.roads.visible = layers.roads;
    w.lots.visible = layers.lots;
    w.root.add(w.roads, w.lots, w.ground, w.street.group);
    w.terrainView.setCleared(city.treeCleared);
    w.traffic.rebuild(city, w.seed, trafficHints(w.sim.growth, w.terrain, w.theme, w.seed));
  }
  w.buildings.sync(w.sim.growth, performance.now());
  const now = performance.now();
  if (w.sim.growth.version !== w.paved.version && now - w.paved.at > 1500) {
    w.paved = { version: w.sim.growth.version, at: now };
    w.terrainView.setUrban(urbanMask(w.terrain, w.sim.growth, w.theme.districts.coreRadius));
  }
}

function updateHud(w: World): void {
  const g = w.sim.growth;
  const c = g.counts();
  const s = w.sim.npcs.summary();
  const now = w.sim.time; // (the citizens' clock, in quarter hours: the city's own moves in quarter days)
  ui.setClock(`${WEEKDAYS[dayOfWeek(now)]} · ${formatClock(now)}`);
  ui.setPop(
    `Population ${s.count.toLocaleString()} | mood ${Math.round(s.mood * 100)}% | ${s.employed.toLocaleString()} employed, ` +
      `${s.unemployed} jobless, ${s.students.toLocaleString()} students${s.sick ? `, ${s.sick} sick` : ''}${s.homeless ? `, ${s.homeless} homeless` : ''}`,
  );
  ui.setStats(
    `${w.npcView.drawn.toLocaleString()} people in view | ${c.complete} buildings, ${c.building} under construction, ${c.abandoned} abandoned | ` +
      `${c.freeLots} free lots | ${g.city.roads.edges.length} road segments${g.expansionDone ? '' : ' (expanding)'}`,
  );
}

const viewFrustum = new THREE.Frustum();
const viewProj = new THREE.Matrix4();
const viewSphere = new THREE.Sphere();
/**
 * Whether the player could see a spot on the ground: what the camera looks at (a margin round it so a person at the edge of the
 * screen counts), and everything close to the camera even behind it. The simulation takes nobody out of the world where this is true.
 */
function watched(x: number, z: number): boolean {
  const p = camera.position;
  const d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
  if (d2 > 700 * 700) return false;
  if (d2 < 150 * 150) return true;
  return viewFrustum.intersectsSphere(viewSphere.set(viewSphere.center.set(x, world ? heightAt(world.terrain, x, z) + 1 : 0, z), 12));
}

/**
 * Whether the line from the eye to a spot is blocked by a building or by the ground, so a thing there cannot be seen. This decides, with
 * the camera's view and how far off it is, where cars, people, wrecks and bodies may appear or disappear unseen (see `ViewGuard`).
 */
function sightBlocked(ex: number, ey: number, ez: number, tx: number, ty: number, tz: number): boolean {
  const w = world;
  if (!w) return false;
  const dx = tx - ex;
  const dy = ty - ey;
  const dz = tz - ez;
  const d = Math.hypot(dx, dy, dz);
  if (d < 1) return false;
  for (let k = 1; k < 8; k++) {
    const f = k / 8;
    if (heightAt(w.terrain, ex + dx * f, ez + dz * f) > ey + dy * f + 0.3) return true;
  }
  const hit = w.sim.collapses.raycast(ex, ey, ez, dx / d, dy / d, dz / d, d);
  return !!hit && hit.t < d - 2;
}
const guard = new ViewGuard(sightBlocked);

/** Rockets already heard leaving. */
const launched = new Set<number>();

/** The whoosh of a rocket leaving, and the fireball where one has landed. */
function rocketEffects(w: World): void {
  for (const r of w.sim.hazards.rockets)
    if (!launched.has(r.id)) {
      launched.add(r.id);
      if (launched.size > 200) launched.delete(launched.values().next().value as number);
      const d = Math.hypot(camera.position.x - r.from.x, camera.position.y - r.from.y, camera.position.z - r.from.z);
      crashSound.whoosh(Math.min(1, 0.9 / (1 + (d / 120) ** 2)), r.dur);
    }
  for (const b of w.sim.hazards.rocketBlasts.splice(0)) w.powers.explosion(b.x, b.y, b.z, b.size);
}

/** The nuclear bomb's sounds already made: the last countdown second beeped for each bomb, and the bombs whose boom has been scheduled. */
const beeped = new Map<number, number>();
const boomed = new Set<number>();
const nukeUi = new NukeUi();

/** The warning beeps of the countdown, and the boom (which takes a moment to cross the distance, so a far bomb is heard later and lower). */
function nukeSounds(w: World, seconds: number): void {
  for (const n of w.sim.hazards.nukes) {
    if (!n.detonated) {
      const left = Math.ceil(n.warning);
      if (beeped.get(n.id) !== left) {
        beeped.set(n.id, left);
        crashSound.beep(520 + 160 * (NUKE.warning - left), 0.2);
      }
    } else if (!boomed.has(n.id)) {
      boomed.add(n.id);
      const d = Math.hypot(camera.position.x - n.x, camera.position.y - n.y, camera.position.z - n.z);
      crashSound.boom(CrashSound.boomLoudness(d), Math.min(4.5, Math.max(0.4, d / 320)));
    }
  }
  void seconds;
}

/**
 * Takes a car off the road and throws it from a blast at (cx, cz): it flies, tumbles, bounces off buildings and the ground and lies
 * where it comes down (see `Wrecks`). `f` is how far from the blast it was, 0 (at the middle) to 1 (the edge): the nearer, the harder.
 * `burn` is the seconds it burns for afterwards (0 = not at all). Its driver was killed with the people in range.
 */
function throwCar(w: World, d: Drive, cx: number, cz: number, f: number, burn: number, speedAt: (f: number) => number, liftAt: (f: number) => number): void {
  w.fleet.drop(d.key);
  if (d.key >= 1_000_000) w.traffic.destroy(d.key);
  const look = d.key >= 1_000_000 ? w.traffic.lookOf(d.key) : w.npcView.carLook(d.key);
  launchWreck(w, look ?? { kind: d.spec.kind, color: 0x8a8d92 }, d.spec.len, d.x, d.z, d.heading, cx, cz, f, burn, speedAt, liftAt);
}

/** The same for a car that was standing parked: it is taken off the kerb and thrown. */
function throwParked(w: World, c: ParkedCar, cx: number, cz: number, f: number, burn: number, speedAt: (f: number) => number, liftAt: (f: number) => number): void {
  w.parked.remove(c.id);
  launchWreck(w, c.look, (VEHICLES[c.look.kind] ?? VEHICLES.sedan).len, c.x, c.z, c.heading, cx, cz, f, burn, speedAt, liftAt);
}

/** The vehicles a ragdoll can bounce off near a point: the cars on the road, parked cars, wrecks and the service vehicles, as boxes. */
function obstaclesAround(x: number, z: number, r: number): Obstacle[] {
  const w = world;
  if (!w) return [];
  const out: Obstacle[] = [];
  const box = (px: number, pz: number, heading: number, len: number, wid: number, moving: boolean) =>
    out.push({ x: px, y: w.surface.y(px, pz) + 0.85, z: pz, hx: len / 2, hy: 0.85, hz: wid / 2, yaw: -heading, moving });
  for (const d of w.fleet.near(x, z, r)) box(d.x, d.z, d.heading, d.spec.len, d.spec.width, d.v > 1);
  for (const c of w.parked.near(x, z, r)) box(c.x, c.z, c.heading, (VEHICLES[c.look.kind] ?? VEHICLES.sedan).len, (VEHICLES[c.look.kind] ?? VEHICLES.sedan).width, false);
  for (const k of w.wrecks.list) if (Math.hypot(k.x - x, k.z - z) < r) out.push({ x: k.x, y: k.y, z: k.z, hx: k.hx, hy: k.hy, hz: k.hz, yaw: 0, moving: k.still < 0.5 });
  for (const t of w.sim.fireService.trucks) if (t.state !== 'waiting' && Math.hypot(t.x - x, t.z - z) < r) box(t.x, t.z, t.heading, 9.2, 2.5, t.v > 1);
  for (const c of w.sim.police.cars) if (c.state !== 'waiting' && Math.hypot(c.x - x, c.z - z) < r) box(c.x, c.z, c.heading, 4.4, 1.9, c.v > 1);
  return out;
}

/** The look (and so the paint) of a car in the fleet, if it is known. */
function lookOfDrive(w: World, d: Drive): VehicleLook {
  return (d.key >= 1_000_000 ? w.traffic.lookOf(d.key) : w.npcView.carLook(d.key)) ?? { kind: d.spec.kind, color: 0x8a8d92 };
}

/** Throws a car that a blast has hit: it leaves the road as a wreck with the velocity and spin the hit gave it, and may burn and blow up. */
function throwHit(w: World, d: Drive, h: VehicleHit): void {
  const look = lookOfDrive(w, d);
  const gy = w.surface.y(d.x, d.z);
  w.fleet.drop(d.key);
  if (d.key >= 1_000_000) w.traffic.destroy(d.key);
  w.wrecks.launch(look, d.x, gy, d.z, d.heading, h.v, h.spin, h.burn, { fuse: h.fuse, parts: d.parts | h.parts });
  if (h.parts) w.sim.collapses.carParts(d.x, gy + 1, d.z, look.color, h.parts, h.v);
}

/**
 * Carries out the blasts that have gone off (a rocket, a vehicle exploding) on everything near them. Cars on the road, parked cars, the
 * fire engines and police cars: each is hit according to its distance and weight (see `vehicleHit`), so a motorcycle is thrown across the
 * street, a car is lifted and flipped, a bus or a fire engine is dented, scorched and stripped of a door or a bumper unless the blast is right
 * on it. A thrown vehicle is a wreck that may burn and, after a fuse, blow up in its turn: that is a new blast, which hits the vehicles,
 * people and buildings round it (a chain reaction). Burnt-out hulks stay in the road as obstacles.
 */
function carryOutBlasts(w: World, seconds: number): void {
  const hz = w.sim.hazards;
  // vehicles that have just blown up: a fireball, a thump, a blast of their own, and a fire on the ground
  for (const x of w.wrecks.explosions.splice(0)) {
    const mass = MASS[x.kind] ?? 1400;
    w.powers.explosion(x.x, x.y + 0.6, x.z, 1.8 + Math.sqrt(mass) * 0.03);
    crashSound.play(Math.min(1, 0.45 + mass / 20000), Math.hypot(x.x - camera.position.x, x.y - camera.position.y, x.z - camera.position.z), seconds);
    hz.shock({ x: x.x, y: x.y, z: x.z, radius: 7 + 0.12 * Math.sqrt(mass), power: 0.45 + 0.3 * Math.min(1, mass / 14000), kind: 'vehicle' });
    hz.ignite(x.x, x.z, null, 3);
    // (it scars the ground it stood on: a pothole in the road, a scorched hollow in the grass)
    w.sim.collapses.surfaceBurst(x.x, w.surface.y(x.x, x.z), x.z, 2 + Math.sqrt(mass) * 0.03, 0.35 + 0.3 * Math.min(1, mass / 14000));
    const b = w.sim.growth.buildings.find((o) => Math.hypot(o.x - x.x, o.z - x.z) < Math.hypot(o.w, o.d) / 2 + 3);
    if (b) hz.ignite(b.x, b.z, b);
  }
  for (const b of hz.shocks.splice(0)) {
    const ground = (px: number, pz: number) => w.surface.y(px, pz);
    for (const d of w.fleet.near(b.x, b.z, b.radius)) {
      const h = vehicleHit(d.spec.kind, d.x - b.x, d.z - b.z, ground(d.x, d.z) + 0.9 - b.y, b, Math.random);
      if (h.kind === 'none' && h.damage <= 0) continue;
      if (h.kind === 'thrown' || (h.kind === 'shove' && h.burn > 0) || d.damage + h.damage >= 0.85) {
        // thrown, or set alight where it stands, or battered past saving: a wreck
        throwHit(w, d, h.kind === 'thrown' ? h : { ...h, v: { x: 0, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 0 }, burn: h.burn || 40, fuse: h.burn > 0 ? h.fuse : 0 });
        continue;
      }
      d.damage = Math.min(0.84, d.damage + h.damage);
      d.parts |= h.parts;
      d.scorch = Math.min(1, d.scorch + 0.9 * h.damage);
      d.sx = Math.max(-3, Math.min(3, d.sx + h.v.x));
      d.sz = Math.max(-3, Math.min(3, d.sz + h.v.z));
      if (h.kind === 'shove') d.v = 0;
      if (h.parts) w.sim.collapses.carParts(d.x, ground(d.x, d.z) + 1, d.z, lookOfDrive(w, d).color, h.parts, { x: h.v.x * 2, y: 3, z: h.v.z * 2 });
    }
    for (const c of w.parked.near(b.x, b.z, b.radius)) {
      const h = vehicleHit(c.look.kind, c.x - b.x, c.z - b.z, ground(c.x, c.z) + 0.9 - b.y, b, Math.random);
      if (h.kind === 'none' && h.damage <= 0) continue;
      if (h.kind === 'thrown' || (h.kind === 'shove' && h.burn > 0) || c.damage + h.damage >= 0.85) {
        w.parked.remove(c.id);
        const thrown = h.kind === 'thrown';
        w.wrecks.launch(c.look, c.x, ground(c.x, c.z), c.z, c.heading, thrown ? h.v : { x: 0, y: 0, z: 0 }, thrown ? h.spin : { x: 0, y: 0, z: 0 }, h.burn || (thrown ? 0 : 40), { fuse: h.burn > 0 || !thrown ? h.fuse : 0, parts: (c.parts ?? 0) | h.parts });
        if (h.parts) w.sim.collapses.carParts(c.x, ground(c.x, c.z) + 1, c.z, c.look.color, h.parts, h.v);
        continue;
      }
      c.damage = Math.min(0.84, c.damage + h.damage);
      c.parts = (c.parts ?? 0) | h.parts;
      c.heat = Math.max(c.heat, 1.5 * h.damage);
      if (h.parts) w.sim.collapses.carParts(c.x, ground(c.x, c.z) + 1, c.z, c.look.color, h.parts, { x: h.v.x * 2, y: 3, z: h.v.z * 2 });
    }
    // the fire engines and police cars: a destroyed one is replaced by another (see `FireService.blast`)
    w.sim.fireService.blast(b, w.wrecks, ground);
    w.sim.police.blast(b, ground);
    // a vehicle blast hurts the people round it like any other (a rocket's is done where it lands)
    if (b.kind === 'vehicle') w.sim.collapses.blastPeople(b.x, b.y, b.z, b.radius, b.power, 'killed in an explosion');
    // the street furniture and the trees: leaned, toppled, thrown or smashed, and the bits they leave
    const hurt = w.damage.blast(b, ground, Math.random);
    const push = (x: number, z: number) => ({ x: (x - b.x) * 0.25, y: 0, z: (z - b.z) * 0.25 });
    for (const h of hurt.props) {
      for (const p of h.pieces) w.sim.collapses.litter(p.kind, h.x, h.y + 0.6, h.z, p.n, push(h.x, h.z));
      if (h.dead !== undefined) w.sim.npcs.signals.dead.add(h.dead);
    }
    for (const t of hurt.trees) {
      for (const p of t.pieces) w.sim.collapses.litter(p.kind, t.rec.x, ground(t.rec.x, t.rec.z) + 2, t.rec.z, p.n, push(t.rec.x, t.rec.z));
      if (t.ignite) hz.ignite(t.rec.x, t.rec.z, null, 2.5);
    }
  }
}

function launchWreck(w: World, look: VehicleLook, length: number, x: number, z: number, heading: number, cx: number, cz: number, f: number, burn: number, speedAt: (f: number) => number, liftAt: (f: number) => number): void {
  const dist = Math.hypot(x - cx, z - cz);
  const ux = (x - cx) / Math.max(1, dist);
  const uz = (z - cz) / Math.max(1, dist);
  const light = 4.4 / Math.max(4.4, length); // (a bus is thrown less far than a hatchback)
  const speed = speedAt(f) * (0.55 + 0.45 * light) * (0.8 + 0.4 * Math.random());
  const spin = (a: number) => (Math.random() - 0.5) * a * (1 + 2 * (1 - f));
  w.wrecks.launch(
    look, x, w.surface.y(x, z), z, heading,
    { x: ux * speed + (Math.random() - 0.5) * 4, y: liftAt(f) * (0.7 + 0.6 * Math.random()), z: uz * speed + (Math.random() - 0.5) * 4 },
    { x: spin(5), y: spin(6), z: spin(8) },
    burn,
  );
}

/**
 * Cars that a blast has reached are thrown. A nuclear shock front reaches the cars as it runs out (those in the fireball are simply
 * gone, those at the very edge are left alone); a meteor that has just landed throws every car in its blast at once, the nearer
 * the harder: those in the crater are blown up (a fireball, then a burning wreck), the rest tumble away, many of them on fire.
 */
function flingCars(w: World): void {
  for (const n of w.sim.hazards.nukes) {
    if (!n.detonated) continue;
    for (const d of w.fleet.near(n.x, n.z, Math.min(n.front, n.radius * 0.85))) {
      const dist = Math.hypot(d.x - n.x, d.z - n.z);
      if (dist < NUKE.fireball) {
        w.fleet.drop(d.key);
        if (d.key >= 1_000_000) w.traffic.destroy(d.key);
        continue;
      }
      const f = dist / n.radius;
      throwCar(w, d, n.x, n.z, f, f < 0.5 ? 40 : 0, (g) => 18 + 46 * (1 - g), (g) => 9 + 16 * (1 - g));
    }
    // and the cars standing at the kerb: those in the fireball are gone, the rest are thrown like the others
    for (const c of w.parked.near(n.x, n.z, Math.min(n.front, n.radius * 0.85))) {
      const dist = Math.hypot(c.x - n.x, c.z - n.z);
      if (dist < NUKE.fireball) {
        w.parked.remove(c.id);
        continue;
      }
      const f = dist / n.radius;
      throwParked(w, c, n.x, n.z, f, f < 0.5 ? 40 : 0, (g) => 18 + 46 * (1 - g), (g) => 9 + 16 * (1 - g));
    }
  }
  for (const m of w.sim.hazards.strikes.splice(0)) {
    const reach = m.radius * 1.15;
    for (const d of w.fleet.near(m.x, m.z, reach)) {
      const dist = Math.hypot(d.x - m.x, d.z - m.z);
      const f = dist / reach;
      const crater = dist < m.radius * 0.55;
      // in the crater a car blows up; further out about half burn, for a good while
      const burn = crater ? 60 : f < 0.8 && Math.random() < 0.6 ? 25 + Math.random() * 30 : 0;
      if (crater) w.powers.explosion(d.x, w.surface.y(d.x, d.z) + 1, d.z, 3.4);
      throwCar(w, d, m.x, m.z, f, burn, (g) => 10 + 44 * (1 - g) ** 1.3, (g) => 6 + 22 * (1 - g));
    }
    for (const c of w.parked.near(m.x, m.z, reach)) {
      const dist = Math.hypot(c.x - m.x, c.z - m.z);
      const f = dist / reach;
      const crater = dist < m.radius * 0.55;
      const burn = crater ? 60 : f < 0.8 && Math.random() < 0.6 ? 25 + Math.random() * 30 : 0;
      if (crater) w.powers.explosion(c.x, w.surface.y(c.x, c.z) + 1, c.z, 3.4);
      throwParked(w, c, m.x, m.z, f, burn, (g) => 10 + 44 * (1 - g) ** 1.3, (g) => 6 + 22 * (1 - g));
    }
  }
}

/** Horns of frightened drivers are sounded, and drivers who have had enough get out and run, leaving the door open. */
function frightenedDrivers(w: World): void {
  for (const h of w.fleet.honks.splice(0)) crashSound.honk(CrashSound.loudness(0.8, Math.hypot(h.x - camera.position.x, h.z - camera.position.z, camera.position.y * 0.5)), Math.abs(Math.sin(h.x * 7.3 + h.z * 3.1)));
  for (const a of w.fleet.abandoned.splice(0)) {
    const npc = w.sim.npcs.npc(a.key);
    const look = w.npcView.carLook(a.key);
    if (!npc || !look || npc.controlled) continue;
    // the driver is on foot, at the driver's door, and in a fright; the car stands where it was left
    w.sim.panic.adopt(npc.id, a.threat, a.threat.radius);
    npc.x = a.x - Math.sin(a.heading) * 1.4;
    npc.z = a.z + Math.cos(a.heading) * 1.4;
    const car = w.parked.add({ owner: npc.id, x: a.x, z: a.z, heading: a.heading, look }, true);
    if (car) {
      car.doorOpen = true;
      car.parts = (car.parts ?? 0) | PART.doorL;
    }
  }
}

const groundDir = new THREE.Vector3();
/** The ground point the camera is looking at, so the sim knows which citizens to simulate in detail. */
function updateFocus(w: World): void {
  camera.getWorldDirection(groundDir);
  const p = camera.position;
  const ground = heightAt(w.terrain, p.x, p.z);
  const t = groundDir.y < -0.05 ? Math.min(900, (p.y - ground) / -groundDir.y) : 150;
  w.sim.npcs.focus = { x: p.x + groundDir.x * t, z: p.z + groundDir.z * t, radius: 300 };
}

function resize(): void {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

/**
 * Keeps the frame rate up on a slow graphics card or a big, sharp screen: when frames take too long the picture is drawn at a lower
 * resolution (the browser scales it up) and when there is time to spare it goes back up, a step at a time. It looks at the average
 * over a second and a half so that a hitch does not move it, and waits for several good seconds before it raises the resolution, so it
 * does not flip between two settings.
 */
const quality = { ratio: renderer.getPixelRatio(), max: renderer.getPixelRatio(), min: 0.55, time: 0, frames: 0, good: 0, adaptive: true };
function adaptQuality(seconds: number): void {
  if (!quality.adaptive || seconds > 0.5) return; // (a frame that long was the tab being hidden, not the picture being heavy)
  quality.time += seconds;
  quality.frames++;
  if (quality.time < 1.5) return;
  const average = quality.time / quality.frames;
  quality.time = 0;
  quality.frames = 0;
  let ratio = quality.ratio;
  if (average > 1 / 36) {
    quality.good = 0;
    ratio = Math.max(quality.min, ratio * 0.86);
  } else if (average < 1 / 54 && ++quality.good >= 4) {
    quality.good = 0;
    ratio = Math.min(quality.max, ratio * 1.1);
  } else if (average >= 1 / 54) quality.good = 0;
  if (Math.abs(ratio - quality.ratio) > 0.02) {
    quality.ratio = ratio;
    renderer.setPixelRatio(ratio);
    resize();
  }
}

let last = performance.now();
let frames = 0;
let hudClock = 0;
renderer.setAnimationLoop((now) => {
  const dt = Math.min(0.1, (now - last) / 1000); // also bounds how much sim time one frame may run (hidden tabs)
  adaptQuality((now - last) / 1000);
  last = now;
  rig.update(dt);
  camera.updateMatrixWorld();
  viewFrustum.setFromProjectionMatrix(viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  guard.update(camera, now / 1000);
  ui.setCamera(rig.mode);
  if (gallery && galleryTheme) {
    applyLightingFor(galleryTheme, galleryNight ? 23 : 12, gallery.buildings, null);
    gallery.updateLabels(camera);
  }
  if (world) {
    tools.update(dt);
    updateFocus(world);
    const hour = hourOf(Math.max(world.sim.npcs.smooth, world.sim.time));
    // (smoke is not lit by the sun: it is dimmed at night by hand)
    world.debris.light = world.powers.light = isDark(hour) ? 0.12 : 1;
    if (settings.dayOnly && !menuOpen) {
      // day-only play skips the night: the clock timelapses through it, then goes back to the speed the player chose
      const next = dayOnlySpeed(hour, speed, resumeSpeed);
      resumeSpeed = next.resume;
      if (next.speed !== speed) setSpeedBy(next.speed);
    }
    let days = (dt * speed) / DAY_SECONDS;
    // (and a skipped night ends at dawn, not partway through the morning)
    const wait = settings.dayOnly ? hoursUntilDay(hour) : 0;
    if (wait > 0) days = Math.min(days, wait / 24 + 1e-6);
    if (!menuOpen && speed > 0) world.sim.step(days);
    applyLighting(world);
    syncWorld(world);
    // the cars' clock is game time (they drive as fast as the game runs), and stands still when it is paused
    const gameDt = menuOpen || speed <= 0 ? 0 : Math.min(2, dt * Math.min(speed, 30));
    world.fleet.begin(gameDt, Math.max(world.sim.npcs.smooth, world.sim.npcs.time));
    world.vehicles.begin(now / 1000);
    // fire engines: the traffic pulls over for the ones with sirens on, and goes round the ones parked at a fire
    world.fleet.setEmergency([...FireView.sirens(world.sim.fireService), ...world.sim.police.sirens]);
    world.fleet.setParked([...FireView.parked(world.sim.fireService), ...world.sim.police.parked]);
    // at fast-forward speeds people would be a blur (and are simulated in aggregate), so don't draw them
    world.npcView.group.visible = speed <= 30;
    const fxDt = menuOpen || speed <= 0 ? 0 : dt;
    world.bodies.update(fxDt);
    const collapses = world.sim.collapses;
    collapses.step(fxDt);
    // the nuclear bomb runs in real time (paused with the game): its countdown, its shock front, the cars it throws
    world.sim.hazards.stepNukes(fxDt);
    world.sim.hazards.stepRockets(fxDt);
    rocketEffects(world);
    flingCars(world);
    carryOutBlasts(world, now / 1000);
    world.sim.panic.step(fxDt);
    // what a blast threw down keeps falling until it lies still; a broken hydrant throws up water
    world.damage.step(Math.min(fxDt, 0.05), (x, z) => world!.surface.y(x, z));
    for (const s of world.damage.sprays) if (Math.random() < fxDt * 9) collapses.jet(s.x, s.y, s.z);
    world.wrecks.step(fxDt, (x, z) => world!.surface.y(x, z), (x, y, z) => world!.sim.wallAt(x, y, z));
    // fire spreads to the furniture and cars lying near it, and what burns is handed to the flames to draw
    world.burn.step(fxDt, world.sim.weather.rain);
    world.burn.torches(world.powers.torches);
    nukeSounds(world, now / 1000);
    world.debris.sync(collapses, world.surface, fxDt, world.buildings.clock);
    for (const e of world.debris.crashes.splice(0)) crashSound.play(e.power, Math.hypot(e.x - camera.position.x, e.y - camera.position.y, e.z - camera.position.z), now / 1000);
    // (a bomb shakes the view three times harder than the hardest building falling)
    rig.shake = fxDt > 0 ? Math.max(collapses.shakeAt(camera.position.x, camera.position.y, camera.position.z), 3 * world.sim.hazards.nukeShakeAt(camera.position.x, camera.position.y, camera.position.z)) : 0;
    // debris lying on the ground, and wrecked vehicles lying still: cars go round them or stop, walkers go round them
    const wreckBlocks = world.wrecks.blockers();
    const pitBlocks = world.sim.hazards.pitBlockers();
    const wreckSig = `${wreckBlocks.length}:${wreckBlocks.reduce((t, b) => t + b.x + b.z, 0).toFixed(1)}:${pitBlocks.length}`;
    if (collapses.version !== world.blockVersion || wreckSig !== world.wreckSig) {
      world.blockVersion = collapses.version;
      world.wreckSig = wreckSig;
      world.fleet.setBlockers([...collapses.blockers, ...wreckBlocks, ...pitBlocks]);
      world.npcView.blocks.set([...collapses.blockers, ...wreckBlocks, ...pitBlocks]);
    }
    world.crater.setLight(isDark(hour) ? 0.2 : 1);
    world.crater.sync(world.sim.hazards.pits, world.surface);
    world.blood.enabled = settings.blood;
    world.npcView.bloody = settings.blood;
    world.blood.setLight(isDark(hour) ? 0.2 : 1);
    world.blood.sync(fxDt, world.bodies.ragdolls, world.surface);
    world.npcView.hidden = world.bodies.hidden;
    if (world.npcView.group.visible) world.npcView.sync(world.sim.npcs, camera, now, dt, world.surface, world.fleet, world.bodies.ragdolls);
    // a car that has run into someone knocks them down (and a citizen you were possessing is let go)
    for (const h of world.npcView.hits) {
      const power = h.speed * 0.45 + 3;
      // (a car's victim is hurt in proportion to its speed, and thrown with a spin that is never the same twice)
      tools.carHit(h.id, { x: h.dx * power, y: 3 + h.speed * 0.15, z: h.dz * power }, 'A car', {
        wound: Math.min(1, 0.15 + h.speed * 0.045), flail: 0.4 + 0.5 * Math.random(),
        spin: { x: (Math.random() - 0.5) * h.speed, y: (Math.random() - 0.5) * h.speed * 0.8, z: (Math.random() - 0.5) * h.speed },
      });
    }
    world.powers.sync(world.sim.hazards, world.sim.weather, world.sim.growth, world.surface, camera, now, fxDt);
    world.nuke.sync(world.sim.hazards, camera, fxDt, isDark(hour) ? 0.1 : 1);
    // the crackle and roar of fire: louder the nearer and bigger the fires are
    fireSound.update(FireSound.loudness(world.powers.noise), now / 1000, dt);
    world.events.sync(world.sim.npcs.events, now);
    world.terrainView.refresh();
    world.terrainView.animate(now / 1000);
    world.terrainView.cull(camera.position);
    world.street.cull(camera.position);
    world.street.sync(world.damage, (i) => {
      // (a forest tree a blast has taken out is no longer standing: the city's own clearing mask is how the forest hides one)
      world!.sim.growth.city.treeCleared[i] = 1;
      world!.terrainView.setCleared(world!.sim.growth.city.treeCleared);
    });
    world.terraform.sync(world.sim.growth.projects, now);
    world.buildings.update(now);
    world.interior.setNight(isDark(hour) ? 1 : 0);
    world.interior.sync(world.sim.growth.buildings, world.sim.growth.version, camera.position);
    announceLandmark(world);
    world.street.update(Math.max(world.sim.npcs.smooth, world.sim.npcs.time), world.sim.npcs.signals, now);
    // through traffic drives at the game's pace and stands still when it is paused; at fast-forward it is not drawn
    world.traffic.group.visible = speed <= 30;
    if (world.traffic.group.visible) {
      const npcs = world.sim.npcs;
      world.traffic.update(camera, world.fleet, world.surface, (x, z, to, heading) => npcs.detour(x, z, to, heading), now);
    }
    frightenedDrivers(world);
    world.fire.sync(world.sim.fireService, world.surface, fxDt);
    world.police.sync(world.sim.police, world.surface, fxDt);
    world.parked.scorch(world.sim.hazards.fires, fxDt);
    drawParked(world.parked, world.vehicles, world.surface, viewFrustum, camera.position);
    drawWrecks(world.wrecks, world.vehicles);
    world.vehicles.end();
    world.vehicles.group.visible = speed <= 30;
    const wail = FireView.sirens(world.sim.fireService).reduce((d, t) => Math.min(d, Math.hypot(t.x - camera.position.x, t.z - camera.position.z, camera.position.y * 0.5)), Infinity);
    siren.update(speed > 0 && speed <= 30 ? wail : Infinity, now / 1000);
    const hilo = world.sim.police.sirens.reduce((d, c) => Math.min(d, Math.hypot(c.x - camera.position.x, c.z - camera.position.z, camera.position.y * 0.5)), Infinity);
    policeSiren.update(speed > 0 && speed <= 30 ? hilo : Infinity, now / 1000);
    world.fleet.end();
    sky.drift(dt * (1 + Math.min(speed, 12)));
  }
  if (!world) fireSound.update(0, now / 1000, dt);
  nukeUi.update(world?.sim.hazards ?? null, world ? world.sim.hazards.nukeFlashAt(camera.position.x, camera.position.y, camera.position.z) : 0);
  sky.follow(camera);
  if (!world) sky.drift(dt);
  trimUploads(scene);
  renderer.render(scene, camera);
  frames++;
  hudClock += dt;
  if (hudClock >= 0.25) {
    ui.setFps(frames / hudClock);
    if (world) updateHud(world);
    frames = 0;
    hudClock = 0;
  }
});

// dev-only handle for automated browser checks
if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__godtown = { quality, tools, world: () => world, camera, setHour: (h: number | null) => (debugHour = h), triangleBreakdown: () => {
      const rows: { name: string; instances: number; triangles: number }[] = [];
      scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh) || !o.visible) return;
        const g = o.geometry as THREE.BufferGeometry;
        const per = (g.index ? g.index.count : g.getAttribute('position').count) / 3;
        const n = o instanceof THREE.InstancedMesh ? o.count : 1;
        rows.push({ name: `${g.getAttribute('position').count}v ${o.parent?.type ?? ''}${o.parent?.children.length ?? ''}`, instances: n, triangles: Math.round(per * n) });
      });
      return rows.sort((a, b) => b.triangles - a.triangles).slice(0, 30);
    },
    renderInfo: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, geometries: renderer.info.memory.geometries }),
    /** Renders the scene `n` times back to back and waits for the GPU: the cost of drawing a frame, in ms (no game logic). */
    drawCost: (n = 20) => {
      const gl = renderer.getContext();
      trimUploads(scene);
      gl.finish();
      const t0 = performance.now();
      for (let i = 0; i < n; i++) renderer.render(scene, camera);
      gl.finish();
      return (performance.now() - t0) / n;
    } };

/** Tells the player when the landmark goes up and when it is finished. */
function announceLandmark(w: World): void {
  const b = w.sim.growth.landmark();
  if (!b) return;
  const stage = b.state === 'complete' ? 2 : 1;
  if (stage <= landmarkNews) return;
  landmarkNews = stage;
  const name = w.sim.growth.styleOf(b).name;
  tools.toast(stage === 1 ? `The ${name} is going up in the heart of the city. Press L to see it.` : `The ${name} is complete: the city's landmark. Press L to fly to it.`);
}

/** L flies the camera to the landmark. */
function flyToLandmark(w: World): void {
  const b = w.sim.growth.landmark();
  if (!b) {
    tools.toast('No landmark yet: the city builds one once it is big enough.');
    return;
  }
  const h = Math.max(b.floors, b.targetFloors) * w.theme.buildings.floorHeight;
  rig.frame(b.x, b.groundY + h * 0.42, b.z, Math.max(160, h * 1.15));
}

addEventListener('keydown', (e) => {
  if (world && e.code === 'KeyL' && !e.repeat && !(e.target instanceof HTMLElement && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName))) flyToLandmark(world);
  if (gallery && e.code === 'KeyN' && !e.repeat && !(e.target instanceof HTMLElement && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName))) galleryNight = !galleryNight;
});
