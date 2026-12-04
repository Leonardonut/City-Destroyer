import type { BodyDirector } from '../sim/bodies';
import type { SpawnSpec } from '../sim/npc';
import type { Simulation } from '../sim/simulation';
import { WEATHER_KINDS, type WeatherKind } from '../sim/weather';
import type { Theme } from '../themes/schema';
import { DAY_SECONDS } from '../sim/clock';
import { settings, setBlood, setDismember, setViolence, type Violence } from './settings';

export interface PowerWorld {
  sim: Simulation;
  theme: Theme;
  bodies: BodyDirector;
}

export interface PowerUiHost {
  world(): PowerWorld | null;
  toast(text: string): void;
  /** Start aiming a power at the ground: the next clicks apply it (Esc or right-click stops). */
  aim(kind: 'fire' | 'flood' | 'collapse' | null): void;
  /** Bring the camera to a spot. */
  focus(x: number, z: number): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, parent?: HTMLElement): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  Object.assign(e, props);
  parent?.append(e);
  return e;
};
const input = (props: Record<string, unknown>): HTMLInputElement => el('input', props);
const select = (): HTMLSelectElement => document.createElement('select');

const TIMES: { label: string; hour: number }[] = [
  { label: 'Dawn', hour: 6 },
  { label: 'Noon', hour: 12 },
  { label: 'Dusk', hour: 18 },
  { label: 'Midnight', hour: 0 },
];
const WEATHER_LABEL: Record<WeatherKind, string> = { clear: 'Clear', rain: 'Rain', storm: 'Storm', fog: 'Fog', snow: 'Snow' };
const SKINS = ['#f1c9a5', '#e0ac82', '#c68863', '#8d5a3c', '#5a3a26'];
const ago = (days: number) => {
  const m = Math.round(days * DAY_SECONDS / 60);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

/**
 * The panels for the power tools that need more than a click: the graveyard (revive), the form for making a citizen (spawn),
 * the controls for weather, time of day, fire and flood (nature), and the violence setting.
 */
export class PowerUi {
  /** The violence toggle, for the toolbar. */
  readonly violence: HTMLElement;
  /** The blood and dismemberment toggles. */
  readonly blood: HTMLElement;
  readonly dismember: HTMLElement;
  private readonly revive: HTMLElement;
  private readonly graves: HTMLElement;
  private readonly spawn: HTMLElement;
  private readonly nature: HTMLElement;
  private readonly form: Record<string, HTMLInputElement | HTMLSelectElement> = {};
  private graveKey = '';
  private clock = 0;
  private aiming: 'fire' | 'flood' | 'collapse' | null = null;
  private theme: Theme | null = null;

  constructor(private readonly host: PowerUiHost) {
    this.violence = el('button', { id: 'violence', title: 'How deaths look: Cartoon (a poof of smoke and stars) or Standard (a physics ragdoll; no gore either way)' });
    this.violence.onclick = () => {
      setViolence(settings.violence === 'cartoon' ? 'standard' : 'cartoon');
      this.paintViolence();
      host.toast(settings.violence === 'cartoon' ? 'Cartoon violence: the fallen poof into smoke and stars.' : 'Standard violence: the fallen drop as ragdolls.');
    };
    this.blood = el('button', { id: 'blood', title: 'Blood: sprays, splatters on the ground and walls, pools and stains. Off, nothing bleeds.' });
    this.blood.onclick = () => {
      setBlood(!settings.blood);
      this.paintViolence();
      host.toast(settings.blood ? 'Blood on.' : 'Blood off: nobody bleeds.');
    };
    this.dismember = el('button', { id: 'dismember', title: 'Dismemberment: a strong blast very close to someone it kills can tear off limbs and the head. Separate from the blood setting.' });
    this.dismember.onclick = () => {
      setDismember(!settings.dismember);
      this.paintViolence();
      host.toast(settings.dismember ? 'Dismemberment on: a close blast can tear limbs off.' : 'Dismemberment off.');
    };
    this.paintViolence();

    // revive: the recently dead
    this.revive = el('div', { id: 'revive-bar', hidden: true }, document.body);
    el('h4', { textContent: 'The fallen' }, this.revive);
    this.graves = el('div', { className: 'graves' }, this.revive);
    this.revive.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-revive],[data-focus],[data-all]');
      const w = host.world();
      if (!b || !w) return;
      if (b.dataset.all) {
        let n = 0;
        for (const g of [...w.sim.npcs.graveyard]) if (w.bodies.revive(g.npc.id)) n++;
        host.toast(n ? `${n} brought back to life.` : 'Nobody to revive.');
      } else if (b.dataset.revive) {
        const npc = w.bodies.revive(Number(b.dataset.revive));
        host.toast(npc ? `${npc.name} ${npc.surname} lives again.` : 'They cannot be revived (the town is full).');
      } else if (b.dataset.focus) {
        const g = w.sim.npcs.graveyard.find((x) => x.npc.id === Number(b.dataset.focus));
        if (g) host.focus(g.x, g.z);
      }
      this.graveKey = '';
    });

    // spawn: a form for a custom citizen
    this.spawn = el('div', { id: 'spawn-bar', hidden: true }, document.body);
    el('h4', { textContent: 'Create citizens' }, this.spawn);
    const field = (label: string, input: HTMLInputElement | HTMLSelectElement, key: string) => {
      const l = el('label', {}, this.spawn);
      el('span', { textContent: label }, l);
      l.append(input);
      this.form[key] = input;
      return input;
    };
    field('Name', input({ placeholder: 'random' }), 'name');
    field('Age', input({ type: 'number', min: '0', max: '90', value: '30' }), 'age');
    field('Profession', select(), 'profession');
    field('How many', input({ type: 'number', min: '1', max: '12', value: '1' }), 'count');
    const traits = el('div', { className: 'traits' }, this.spawn);
    const custom = input({ type: 'checkbox', id: 'spawn-custom' });
    const cl = el('label', { className: 'check' }, traits);
    cl.append(custom, el('span', { textContent: 'Choose traits' }));
    this.form.custom = custom;
    for (const [key, label] of [['sociability', 'Sociable'], ['diligence', 'Diligent'], ['thrift', 'Frugal'], ['courage', 'Brave']] as const) {
      const l = el('label', { className: 'slider' }, traits);
      el('span', { textContent: label }, l);
      const r = input({ type: 'range', min: '0', max: '100', value: '50' });
      l.append(r);
      this.form[key] = r;
    }
    const look = el('div', { className: 'look' }, this.spawn);
    field('Skin', select(), 'skin');
    const skin = this.form.skin as HTMLSelectElement;
    skin.append(el('option', { value: '', textContent: 'random' }));
    SKINS.forEach((_c, i) => skin.append(el('option', { value: String(i), textContent: ['Fair', 'Light', 'Tan', 'Brown', 'Dark'][i] })));
    look.append(skin.parentElement!);
    const shirt = input({ type: 'color', value: '#c0392b' });
    const sl = el('label', { className: 'check' }, look);
    sl.append(el('span', { textContent: 'Shirt' }), shirt);
    this.form.shirt = shirt;
    const useShirt = input({ type: 'checkbox' });
    sl.append(useShirt);
    this.form.useShirt = useShirt;
    const car = input({ type: 'checkbox' });
    const carLabel = el('label', { className: 'check' }, this.spawn);
    carLabel.append(car, el('span', { textContent: 'Owns a car' }));
    this.form.car = car;
    el('p', { className: 'dim', textContent: 'Then click a street to place them. They take a home and a job if the town has room.' }, this.spawn);

    // nature: weather, time of day, fire and flood
    this.nature = el('div', { id: 'nature-bar', hidden: true }, document.body);
    const row = (label: string) => {
      const r = el('div', { className: 'row' }, this.nature);
      el('b', { textContent: label }, r);
      return r;
    };
    const wr = row('Weather');
    for (const k of WEATHER_KINDS) {
      const b = el('button', { textContent: WEATHER_LABEL[k] }, wr);
      b.dataset.weather = k;
      b.onclick = () => {
        this.host.world()?.sim.weather.set(k);
        this.paintNature();
      };
    }
    const tr = row('Time of day');
    for (const t of TIMES) {
      el('button', { textContent: t.label, onclick: () => this.setTime(t) }, tr);
    }
    const hr = row('Hazards');
    const fire = el('button', { textContent: 'Set fire', onclick: () => this.aimAt('fire') }, hr);
    fire.dataset.aim = 'fire';
    const flood = el('button', { textContent: 'Flood a district', onclick: () => this.aimAt('flood') }, hr);
    flood.dataset.aim = 'flood';
    const fall = el('button', { textContent: 'Collapse a building', onclick: () => this.aimAt('collapse') }, hr);
    fall.dataset.aim = 'collapse';
    el('button', { textContent: 'Put out fires', onclick: () => this.host.world()?.sim.hazards.extinguish() }, hr);
    el('button', { textContent: 'Drain floods', onclick: () => this.host.world()?.sim.hazards.drain() }, hr);
  }

  /** Fills the profession list for a theme (once per game). */
  setTheme(theme: Theme): void {
    if (this.theme === theme) return;
    this.theme = theme;
    const p = this.form.profession as HTMLSelectElement;
    p.replaceChildren(el('option', { value: '', textContent: 'any (by need)' }));
    for (const prof of theme.npcs.professions) p.append(el('option', { value: prof.name, textContent: prof.name }));
  }

  private paintViolence(): void {
    this.violence.textContent = `Violence: ${settings.violence === 'cartoon' ? 'Cartoon' : 'Standard'}`;
    this.violence.classList.toggle('active', settings.violence === 'cartoon');
    this.blood.textContent = `Blood: ${settings.blood ? 'On' : 'Off'}`;
    this.blood.classList.toggle('off', !settings.blood);
    this.dismember.textContent = `Dismember: ${settings.dismember ? 'On' : 'Off'}`;
    this.dismember.classList.toggle('off', !settings.dismember);
  }

  private setTime(t: { label: string; hour: number }): void {
    const w = this.host.world();
    if (!w) return;
    w.sim.advanceToHour(t.hour);
    this.host.toast(`Time runs on to ${t.label.toLowerCase()}.`);
  }

  private aimAt(kind: 'fire' | 'flood' | 'collapse'): void {
    this.aiming = this.aiming === kind ? null : kind;
    this.host.aim(this.aiming);
    this.paintNature();
  }

  /** Called by the tools when aiming ends some other way (Esc, another tool). */
  aimEnded(): void {
    this.aiming = null;
    this.paintNature();
  }

  private paintNature(): void {
    const w = this.host.world();
    for (const b of this.nature.querySelectorAll<HTMLButtonElement>('button[data-weather]')) b.classList.toggle('active', w?.sim.weather.target === b.dataset.weather);
    for (const b of this.nature.querySelectorAll<HTMLButtonElement>('button[data-aim]')) b.classList.toggle('active', this.aiming === b.dataset.aim);
  }

  /** Shows the panel for a tool (hides the others). */
  show(tool: string): void {
    this.revive.hidden = tool !== 'revive';
    this.spawn.hidden = tool !== 'spawn';
    this.nature.hidden = tool !== 'nature';
    if (tool !== 'nature' && this.aiming) {
      this.aiming = null;
      this.host.aim(null);
    }
    this.graveKey = '';
    this.paintNature();
  }

  /** What the form asks for, and how many. */
  spawnSpec(): { spec: SpawnSpec; count: number } {
    const f = this.form;
    const num = (k: string, d: number) => {
      const v = Number((f[k] as HTMLInputElement).value);
      return Number.isFinite(v) ? v : d;
    };
    const spec: SpawnSpec = { age: Math.max(0, Math.min(90, num('age', 30))) };
    const name = (f.name as HTMLInputElement).value.trim();
    if (name) spec.name = name;
    const prof = (f.profession as HTMLSelectElement).value;
    if (prof) spec.profession = prof;
    if ((f.custom as HTMLInputElement).checked)
      spec.traits = { sociability: num('sociability', 50) / 100, diligence: num('diligence', 50) / 100, thrift: num('thrift', 50) / 100, courage: num('courage', 50) / 100 };
    const skin = (f.skin as HTMLSelectElement).value;
    if (skin !== '') spec.skin = Number(skin);
    if ((f.useShirt as HTMLInputElement).checked) spec.shirt = (f.shirt as HTMLInputElement).value;
    if ((f.car as HTMLInputElement).checked) spec.hasCar = true;
    return { spec, count: Math.max(1, Math.min(12, Math.round(num('count', 1)))) };
  }

  /** Per-frame: keeps the graveyard list current. */
  update(dt: number): void {
    const w = this.host.world();
    if (!w) return;
    this.clock += dt;
    if (this.revive.hidden || this.clock < 0.5) return;
    this.clock = 0;
    const list = w.sim.npcs.graveyard.slice(0, 40);
    const key = list.map((g) => g.npc.id).join(',');
    if (key === this.graveKey) return;
    this.graveKey = key;
    const now = w.sim.time;
    this.graves.replaceChildren();
    if (list.length === 0) {
      el('p', { className: 'dim', textContent: 'Nobody has died. Use Smite, Meteor or the town\'s disaster, then come back.' }, this.graves);
      return;
    }
    el('button', { textContent: `Revive all (${w.sim.npcs.graveyard.length})`, className: 'all' }, this.graves).dataset.all = '1';
    for (const g of list) {
      const row = el('div', { className: 'grave' }, this.graves);
      const who = el('span', { className: 'who' }, row);
      who.append(el('b', { textContent: `${g.npc.name} ${g.npc.surname}` }), el('small', { textContent: `${g.cause} · ${ago(now - g.at)}` }));
      el('button', { textContent: 'Find' }, row).dataset.focus = String(g.npc.id);
      el('button', { textContent: 'Revive' }, row).dataset.revive = String(g.npc.id);
    }
  }
}

export type { Violence };
