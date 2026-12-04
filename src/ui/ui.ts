import type { Theme } from '../themes/schema';
import { SENSITIVITY, setDayOnly, setMouseSensitivity, settings } from './settings';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface HudInfo {
  city: string;
  theme: string;
  seed: string;
  legend: { label: string; color: string }[];
}

export interface UiHandlers {
  onStart(themeId: string, seed: string): void;
  onToggleCamera(): void;
  /** Captures the mouse for flying with W/A/S/D, or lets it go. */
  onMouseLook(): void;
  /** True while the mouse is captured (Space then jumps instead of pausing). */
  mouseLookActive(): boolean;
  onToggleRoads(visible: boolean): void;
  onToggleLots(visible: boolean): void;
  onSpeed(speed: number): void;
  /** Day-only play was turned on or off (the night is skipped while it is on). */
  onDayOnly(on: boolean): void;
  onGallery(themeId: string): void;
  onMenuToggle(open: boolean): void;
}

export function initUi(themes: Theme[], h: UiHandlers) {
  const menu = $<HTMLFormElement>('menu');
  const select = $<HTMLSelectElement>('menu-theme');
  const seed = $<HTMLInputElement>('menu-seed');
  const desc = $('menu-desc');
  const hud = $('hud');

  select.replaceChildren(...themes.map((t) => new Option(t.name, t.id)));
  const showDesc = () => (desc.textContent = themes.find((t) => t.id === select.value)?.description ?? '');
  const randomSeed = () => (seed.value = Math.random().toString(36).slice(2, 8));
  select.onchange = showDesc;
  showDesc();
  randomSeed();
  $('menu-rand').onclick = randomSeed;

  const setMenu = (open: boolean) => {
    menu.hidden = !open;
    h.onMenuToggle(open);
  };
  menu.onsubmit = (e) => {
    e.preventDefault();
    setMenu(false);
    hud.hidden = false;
    h.onStart(select.value, seed.value.trim() || '0');
  };
  $('btn-new').onclick = () => setMenu(true);
  $('menu-gallery').onclick = () => {
    setMenu(false);
    hud.hidden = false;
    h.onGallery(select.value);
  };
  $('btn-cam').onclick = h.onToggleCamera;
  $('btn-look').onclick = h.onMouseLook;
  const sens = $<HTMLInputElement>('rng-sens');
  const sensValue = $('sens-val');
  sens.min = String(SENSITIVITY.min);
  sens.max = String(SENSITIVITY.max);
  sens.step = String(SENSITIVITY.step);
  sens.value = String(settings.mouseSensitivity);
  sensValue.textContent = settings.mouseSensitivity.toFixed(1);
  sens.oninput = () => {
    setMouseSensitivity(Number(sens.value));
    sensValue.textContent = settings.mouseSensitivity.toFixed(1);
  };
  sens.onchange = () => sens.blur(); // (so the keys go back to the game)
  // time controls: buttons plus Space (pause), 1/2/3 (1x/3x/10x) and T (timelapse)
  const speedButtons = [...document.querySelectorAll<HTMLButtonElement>('#time-ctl button')];
  const speeds = speedButtons.map((b) => Number(b.dataset.speed));
  let speed = 1;
  const setSpeed = (v: number) => {
    speed = v;
    speedButtons.forEach((b) => b.classList.toggle('active', Number(b.dataset.speed) === v));
    h.onSpeed(v);
  };
  speedButtons.forEach((b) => (b.onclick = () => setSpeed(Number(b.dataset.speed))));
  const timelapse = speeds[speeds.length - 1];
  addEventListener('keydown', (e) => {
    if (!menu.hidden || e.repeat || (e.target instanceof HTMLElement && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName))) return;
    if (e.code === 'Space') {
      if (h.mouseLookActive()) return; // (Space jumps while the mouse is captured)
      setSpeed(speed === 0 ? 1 : 0);
    }
    else if (e.code === 'Digit1') setSpeed(speeds[1]);
    else if (e.code === 'Digit2') setSpeed(speeds[2]);
    else if (e.code === 'Digit3') setSpeed(speeds[3]);
    else if (e.code === 'KeyT') setSpeed(speed === timelapse ? 1 : timelapse);
    else return;
    e.preventDefault();
  });
  setSpeed(1);

  const roads = $<HTMLInputElement>('chk-roads');
  const lots = $<HTMLInputElement>('chk-lots');
  roads.onchange = () => h.onToggleRoads(roads.checked);
  lots.onchange = () => h.onToggleLots(lots.checked);
  const day = $<HTMLInputElement>('chk-day');
  day.checked = settings.dayOnly;
  day.onchange = () => {
    setDayOnly(day.checked);
    h.onDayOnly(day.checked);
    day.blur(); // (so the keys go back to the game)
  };
  // the panel folds down to its title, clock and time controls
  const fold = $('btn-fold');
  fold.onclick = () => {
    fold.textContent = hud.classList.toggle('folded') ? '+' : '–';
    fold.blur();
  };
  $('hud-help').textContent =
    'Orbit: left-drag rotate, right-drag pan, wheel zoom. Free (C): WASD fly, Q/E down/up, Shift sprint, wheel speed. Tab: capture the mouse to look around (Space jumps, click acts at the crosshair, Esc lets go). L: fly to the landmark.';

  const fps = $('hud-fps');
  const cam = $('hud-cam');
  return {
    setHud(i: HudInfo) {
      $('hud-city').textContent = i.city;
      $('hud-theme').textContent = `(${i.theme})`;
      $('hud-seed').textContent = i.seed;
      $('legend').replaceChildren(
        ...i.legend.map((l) => {
          const chip = document.createElement('span');
          chip.className = 'chip';
          const swatch = document.createElement('i');
          swatch.style.background = l.color;
          chip.append(swatch, l.label);
          return chip;
        }),
      );
    },
    /** Applies the checkbox states to freshly built layers. */
    setSpeed,
    layerState: () => ({ roads: roads.checked, lots: lots.checked }),
    setClock: (text: string) => ($('hud-clock').textContent = text),
    setPop: (text: string) => ($('hud-pop').textContent = text),
    setStats: (text: string) => ($('hud-stats').textContent = text),
    setCamera: (mode: string) => (cam.textContent = mode),
    /** Shows the crosshair and lights the button while the mouse is captured. */
    setMouseLook(on: boolean) {
      $('crosshair').hidden = !on;
      $('btn-look').classList.toggle('active', on);
    },
    setFps: (v: number) => (fps.textContent = String(Math.round(v))),
  };
}
