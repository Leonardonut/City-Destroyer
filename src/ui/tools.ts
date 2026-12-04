import * as THREE from 'three';
import type { CameraRig } from '../render/cameraRig';
import type { NpcView } from '../render/npcView';
import type { PowersView } from '../render/powersView';
import type { BodyDirector } from '../sim/bodies';
import { pointRectDist } from '../sim/geom';
import type { BodyExtra } from '../sim/npc';
import type { Building } from '../sim/growth';
import { describeBuilding, describeNpc } from '../sim/inspect';
import type { CommandResult } from '../sim/npcsim';
import type { Simulation } from '../sim/simulation';
import { heightAt, type Terrain } from '../sim/terrain';
import type { Theme } from '../themes/schema';
import { Panel } from './panel';
import { PowerUi } from './powerUi';
import { settings } from './settings';

export type ToolId = 'look' | 'inspect' | 'select' | 'possess' | 'smite' | 'fling' | 'meteor' | 'rocket' | 'nuke' | 'disaster' | 'revive' | 'spawn' | 'nature';
type OrderId = 'goto' | 'riot' | 'party' | 'work' | 'movein' | 'build';

interface ToolWorld {
  sim: Simulation;
  terrain: Terrain;
  theme: Theme;
  npcView: NpcView;
  bodies: BodyDirector;
  powers: PowersView;
}

export interface ToolsDeps {
  canvas: HTMLCanvasElement;
  camera: THREE.PerspectiveCamera;
  rig: CameraRig;
  world: () => ToolWorld | null;
  /** Change the sim speed (possession drops it to a watchable pace). */
  setSpeed: (v: number) => void;
}

const TOOLS: { id: ToolId; label: string; key: string; hint: string }[] = [
  { id: 'inspect', label: 'Inspect', key: 'I', hint: 'Click a citizen or a building to see who or what it is.' },
  { id: 'select', label: 'Command', key: 'B', hint: 'Drag a box around citizens, then give them orders.' },
  { id: 'possess', label: 'Possess', key: 'P', hint: 'Click a citizen to take control of them.' },
  { id: 'look', label: 'Look', key: 'V', hint: 'Just move the camera.' },
  { id: 'smite', label: 'Smite', key: 'Z', hint: 'Click a citizen (or the ground) to strike it with lightning.' },
  { id: 'fling', label: 'Fling', key: 'F', hint: 'Press on a citizen, drag to carry them, let go to throw them. A hard landing kills.' },
  { id: 'meteor', label: 'Meteor', key: 'M', hint: 'Click the ground to call down a meteor.' },
  { id: 'rocket', label: 'Rocket', key: 'J', hint: 'Click a building to fire a rocket at it: it blows a hole about 4 m wide in the wall and the rest stays up. Keep firing to chip it away; take out enough of a floor and everything above it falls.' },
  { id: 'nuke', label: 'Nuke', key: 'K', hint: 'Click the ground to call down a nuclear bomb: a 6 second warning, then everything within about 400 m is flattened. It takes a while to be ready again.' },
  { id: 'disaster', label: 'Disaster', key: 'X', hint: 'Click the ground to send a disaster sweeping across the city.' },
  { id: 'revive', label: 'Revive', key: 'R', hint: 'Pick the fallen from the list, or click a body, to bring them back.' },
  { id: 'spawn', label: 'Spawn', key: 'N', hint: 'Fill in the form, then click a street to create citizens there.' },
  { id: 'nature', label: 'Nature', key: 'H', hint: 'Change the weather and the time of day, set fires, flood a district.' },
];
/** Tools from this one on are the powers that act on the world (shown after a gap in the toolbar). */
const FIRST_POWER = 'smite';
/** Tools whose clicks act on the ground or a citizen. */
const POWER_CLICK: ReadonlySet<ToolId> = new Set<ToolId>(['smite', 'fling', 'meteor', 'rocket', 'nuke', 'disaster', 'revive', 'spawn']);
/** Hand-held weapons a possessed citizen can swap between, besides their fists. */
const FISTS = { name: 'Fists', range: 1.9, lethal: false };

const ORDERS: { id: OrderId; label: string; hint: (n: number) => string; needsCitizens: boolean }[] = [
  { id: 'goto', label: 'Go here', hint: (n) => `Click the ground to send ${n} citizen${n === 1 ? '' : 's'} there.`, needsCitizens: true },
  { id: 'work', label: 'Work here', hint: (n) => `Click a building to put ${n} to work in it.`, needsCitizens: true },
  { id: 'movein', label: 'Move in', hint: (n) => `Click a house to move ${n} into it.`, needsCitizens: true },
  { id: 'riot', label: 'Riot', hint: (n) => `Click the ground where ${n} should riot.`, needsCitizens: true },
  { id: 'party', label: 'Party', hint: (n) => `Click the ground or a building to throw a party with ${n} host${n === 1 ? '' : 's'}.`, needsCitizens: true },
  { id: 'build', label: 'Build', hint: () => 'Click a free lot to choose what to build there.', needsCitizens: false },
];

/** Diameter of the power wheel (px). */
const WHEEL = 330;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { id?: string; className?: string } = {}, parent: HTMLElement = document.body) => {
  const e = Object.assign(document.createElement(tag), props);
  parent.append(e);
  return e;
};

/** Inspect, command (box-select + orders), possess, and the UI that goes with them. */
export class GodTools {
  tool: ToolId = 'inspect';
  readonly selection = new Set<number>();
  possessed = -1;

  private readonly panel: Panel;
  private readonly toolbar: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly cmdbar: HTMLElement;
  private readonly cmdCount: HTMLElement;
  private readonly selbox: HTMLElement;
  private readonly wheel: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly buildMenu: HTMLElement;
  private readonly possessHud: HTMLElement;
  private readonly powerUi: PowerUi;
  /** A nature power the next clicks on the ground apply. */
  private natureAim: 'fire' | 'flood' | 'collapse' | null = null;
  /** The citizen the god is carrying (fling): where the hand has been lately, for the throw. */
  private flinging: { id: number; hand: { t: number; x: number; y: number; z: number }[] } | null = null;
  /** Possessed: fists (0) or the theme's weapon (1). */
  private weapon = 1;
  private nextAttack = 0;
  private nextRocket = 0;
  private theme: Theme | null = null;
  private pending: OrderId | null = null;
  private inspectedNpc = -1;
  private inspectedBuilding = -1;
  private following = -1;
  private down: { x: number; y: number; t: number } | null = null;
  /** The citizen under the cursor when the button went down: people keep walking while you click, so use what was aimed at. */
  private downNpc = -1;
  private mouse = { x: 0, y: 0 };
  private wheelOpen = false;
  private panelClock = 0;
  private toastTimer = 0;
  private lastView: NpcView | null = null;
  private selectionDirty = true;
  private readonly keys = new Set<string>();
  private yaw = 0;
  private pitch = 0.4;
  private readonly ray = new THREE.Raycaster();
  private readonly v = new THREE.Vector3();

  constructor(private readonly d: ToolsDeps) {
    this.panel = new Panel({
      onNpc: (id) => {
        this.inspectNpc(id);
        const n = this.sim()?.npcs.npc(id);
        if (n) this.d.rig.focusOn(n.x, heightAt(this.d.world()!.terrain, n.x, n.z), n.z, 70);
      },
      onLocateBuilding: (id) => {
        const b = this.sim()?.growth.building(id);
        if (b) this.d.rig.focusOn(b.x, b.groundY, b.z, 110);
      },
      onFollow: (id) => this.toggleFollow(id),
      onPossess: (id) => this.startPossess(id),
      onClose: () => this.closePanel(),
    });

    this.powerUi = new PowerUi({
      world: () => this.d.world(),
      toast: (text) => this.toast(text),
      aim: (kind) => this.aimNature(kind),
      focus: (x, z) => {
        const w = this.d.world();
        if (w) this.d.rig.focusOn(x, heightAt(w.terrain, x, z), z, 60);
      },
    });
    // the bottom dock stacks its bars upward from the toolbar, so they never overlap however tall each one gets
    const dock = el('div', { id: 'dock' });
    this.toolbar = el('div', { id: 'toolbar' }, dock);
    for (const t of TOOLS) {
      if (t.id === FIRST_POWER) el('i', { className: 'sep' }, this.toolbar);
      const b = el('button', { textContent: t.label, title: `${t.hint} (${t.key})` }, this.toolbar);
      b.dataset.tool = t.id;
      b.dataset.key = t.key;
      b.onclick = () => this.setTool(t.id);
    }
    // the gore settings live in the top-left panel, not among the tools
    const gore = el('div', { className: 'row buttons' }, document.getElementById('hud-more')!);
    gore.append(this.powerUi.violence, this.powerUi.blood, this.powerUi.dismember);
    this.hint = el('div', { id: 'tool-hint' }, dock);
    this.cmdbar = el('div', { id: 'cmdbar' }, dock);
    dock.append(document.getElementById('nature-bar')!);
    this.cmdCount = el('span', { className: 'count' }, this.cmdbar);
    for (const o of ORDERS) {
      const b = el('button', { textContent: o.label }, this.cmdbar);
      b.dataset.cmd = o.id;
      b.onclick = () => this.beginOrder(o.id);
    }
    el('button', { textContent: 'Clear orders', onclick: () => this.clearOrders() }, this.cmdbar);
    el('button', { textContent: 'Deselect', onclick: () => this.deselect() }, this.cmdbar);
    this.selbox = el('div', { id: 'selbox', hidden: true });
    this.toastEl = el('div', { id: 'toast' });
    this.buildMenu = el('div', { id: 'build-menu', hidden: true });
    this.possessHud = el('div', { id: 'possess-hud', hidden: true });
    this.wheel = el('div', { id: 'wheel', hidden: true });
    TOOLS.forEach((t, i) => {
      const a = (i / TOOLS.length) * Math.PI * 2 - Math.PI / 2;
      const s = el('div', { className: 'slice', textContent: t.label }, this.wheel);
      s.dataset.tool = t.id;
      s.style.left = `${WHEEL / 2 + Math.cos(a) * (WHEEL / 2 - 38)}px`;
      s.style.top = `${WHEEL / 2 + Math.sin(a) * (WHEEL / 2 - 38)}px`;
    });

    const canvas = d.canvas;
    canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerup', (e) => this.onUp(e));
    canvas.addEventListener('contextmenu', () => {
      this.cancelPending();
      if (this.natureAim) this.endAim();
    });
    document.addEventListener('mousemove', (e) => {
      if (this.possessed >= 0 && document.pointerLockElement === canvas) this.look(e.movementX, e.movementY);
      if (this.wheelOpen) this.highlightWheel(e.clientX, e.clientY);
    });
    addEventListener('keydown', (e) => this.onKey(e, true));
    addEventListener('keyup', (e) => this.onKey(e, false));
    addEventListener('blur', () => this.keys.clear());
    this.setTool('inspect');
  }

  private sim(): Simulation | null {
    return this.d.world()?.sim ?? null;
  }

  // ------------------------------------------------------------------ tools

  setTool(t: ToolId): void {
    if (this.possessed >= 0) return;
    this.tool = t;
    this.cancelPending();
    if (t !== 'select') this.selbox.hidden = true;
    this.d.rig.setLeftDragRotates(t !== 'select' && t !== 'fling');
    this.cmdbar.hidden = t !== 'select';
    this.powerUi.show(t);
    this.natureAim = null;
    for (const b of this.toolbar.querySelectorAll<HTMLElement>('button')) b.classList.toggle('active', b.dataset.tool === t);
    this.d.canvas.style.cursor = t === 'look' ? 'grab' : POWER_CLICK.has(t) ? 'crosshair' : 'default';
    this.hint.textContent = this.hintFor(t);
    this.refreshCmdbar();
  }

  private hintFor(t: ToolId): string {
    const w = this.d.world();
    if (t === 'disaster' && w) return `Click the ground to send an ${w.theme.powers.disaster.name.toLowerCase()} sweeping across the city.`;
    return TOOLS.find((x) => x.id === t)!.hint;
  }

  private aimNature(kind: 'fire' | 'flood' | 'collapse' | null): void {
    this.natureAim = kind;
    this.hint.classList.toggle('urgent', !!kind);
    this.hint.textContent = kind ? `Click ${kind === 'collapse' ? 'a building to bring it down' : kind === 'fire' ? 'the ground to set a fire' : 'the ground to flood the district'}; click again for more. (Esc or right-click to stop)` : this.hintFor(this.tool);
    this.d.canvas.style.cursor = kind ? 'crosshair' : 'default';
  }

  /** New game: forget everything that referred to the old world. */
  reset(): void {
    if (this.possessed >= 0) this.stopPossess();
    this.selection.clear();
    this.selectionDirty = true;
    this.closePanel();
    this.following = -1;
    this.d.rig.follow = null;
    this.cancelPending();
    this.buildMenu.hidden = true;
    this.flinging = null;
    this.natureAim = null;
    this.theme = null;
    this.powerUi.aimEnded();
    this.refreshCmdbar();
  }

  toast(text: string): void {
    this.toastEl.textContent = text;
    this.toastEl.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('show'), 3800);
  }

  // ------------------------------------------------------------------ input

  private onKey(e: KeyboardEvent, down: boolean): void {
    if (e.target instanceof HTMLElement && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if (down) this.keys.add(e.code);
    else this.keys.delete(e.code);
    if (e.code === 'Tab') {
      e.preventDefault();
      if (down && !e.repeat && this.possessed < 0) this.openWheel();
      else if (!down) this.closeWheel(true);
      return;
    }
    if (!down || e.repeat) return;
    if (this.possessed >= 0) {
      if (e.code === 'KeyE') this.stopPossess();
      else if (e.code === 'KeyF') this.attack();
      else if (e.code === 'KeyQ') this.switchWeapon();
      return;
    }
    const tool = TOOLS.find((t) => e.code === `Key${t.key}`);
    if (tool && !e.ctrlKey && !e.metaKey) this.setTool(tool.id);
    else if (e.code === 'Escape') {
      if (!this.buildMenu.hidden) this.buildMenu.hidden = true;
      else if (this.natureAim) this.endAim();
      else if (this.pending) this.cancelPending();
      else if (this.selection.size) this.deselect();
      else if (this.following >= 0) this.toggleFollow(this.following);
      else this.closePanel();
    }
  }

  private onDown(e: PointerEvent): void {
    this.buildMenu.hidden = true;
    if (e.button !== 0) return;
    if (this.possessed >= 0) {
      this.attack();
      return;
    }
    const at = this.aim(e);
    this.down = { x: at.x, y: at.y, t: performance.now() };
    this.downNpc = this.pickNpc(at.x, at.y);
    if (this.tool === 'fling' && this.downNpc >= 0) this.startFling(this.downNpc);
  }

  /** Where a pointer event is aimed: where the cursor is, or, with the mouse captured for flying, the crosshair in the middle of the view. */
  private aim(e: PointerEvent): { x: number; y: number } {
    if (this.possessed < 0 && document.pointerLockElement === this.d.canvas) {
      const r = this.d.canvas.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return { x: e.clientX, y: e.clientY };
  }

  private onMove(e: PointerEvent): void {
    const at = this.aim(e);
    this.mouse = at;
    if (this.possessed >= 0 && document.pointerLockElement !== this.d.canvas && e.buttons & 2) this.look(e.movementX, e.movementY);
    if (!this.down) return;
    if (this.tool === 'select' && !this.pending && Math.hypot(at.x - this.down.x, at.y - this.down.y) > 5) {
      const x0 = Math.min(this.down.x, at.x);
      const y0 = Math.min(this.down.y, at.y);
      Object.assign(this.selbox.style, { left: `${x0}px`, top: `${y0}px`, width: `${Math.abs(at.x - this.down.x)}px`, height: `${Math.abs(at.y - this.down.y)}px` });
      this.selbox.hidden = false;
    }
  }

  private onUp(e: PointerEvent): void {
    if (this.flinging && e.button === 0) {
      this.throwHeld();
      this.down = null;
      return;
    }
    const d = this.down;
    this.down = null;
    this.selbox.hidden = true;
    if (e.button !== 0 || !d) return;
    const at = this.aim(e);
    const dragged = Math.hypot(at.x - d.x, at.y - d.y) > 5;
    if (this.tool === 'select' && dragged && !this.pending) this.boxSelect(d.x, d.y, at.x, at.y, e.shiftKey);
    else if (!dragged && performance.now() - d.t < 500) this.click(at.x, at.y, e.shiftKey);
  }

  private click(x: number, y: number, shift: boolean): void {
    const w = this.d.world();
    if (!w) return;
    if (this.pending) {
      this.resolvePending(x, y);
      return;
    }
    const npc = this.downNpc >= 0 && this.d.world()?.sim.npcs.npc(this.downNpc) ? this.downNpc : this.pickNpc(x, y);
    if (this.natureAim) {
      this.aimClick(x, y);
      return;
    }
    switch (this.tool) {
      case 'smite':
      case 'meteor':
      case 'rocket':
      case 'nuke':
      case 'disaster':
      case 'revive':
      case 'spawn':
        this.powerClick(this.tool, npc, x, y);
        break;
      case 'inspect':
        if (npc >= 0) this.inspectNpc(npc);
        else {
          const b = this.buildingAt(this.pickGround(x, y));
          if (b) this.inspectBuilding(b);
          else this.closePanel();
        }
        break;
      case 'select':
        if (npc >= 0) {
          if (!shift) this.selection.clear();
          if (shift && this.selection.has(npc)) this.selection.delete(npc);
          else this.selection.add(npc);
          this.selectionDirty = true;
          this.refreshCmdbar();
          if (this.selection.size === 1) this.inspectNpc(npc);
        } else if (!shift) this.deselect();
        break;
      case 'possess':
        if (npc >= 0) this.startPossess(npc);
        else this.toast('Click a citizen to possess them.');
        break;
      default:
    }
  }

  // ---------------------------------------------------------------- picking

  private pickNpc(x: number, y: number): number {
    const w = this.d.world();
    return w ? w.npcView.pick(x, y, this.d.camera, innerWidth, innerHeight) : -1;
  }

  /** Where the mouse ray meets the terrain. */
  private pickGround(x: number, y: number): { x: number; y: number; z: number } | null {
    const w = this.d.world();
    if (!w) return null;
    this.ray.setFromCamera(new THREE.Vector2((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1), this.d.camera);
    const { origin, direction } = this.ray.ray;
    const above = (t: number) => {
      const px = origin.x + direction.x * t;
      const pz = origin.z + direction.z * t;
      return origin.y + direction.y * t - heightAt(w.terrain, px, pz);
    };
    let lo = 0;
    for (let t = 2; t < 6000; t += 3) {
      if (above(t) <= 0) {
        let hi = t;
        for (let i = 0; i < 14; i++) {
          const mid = (lo + hi) / 2;
          if (above(mid) > 0) lo = mid;
          else hi = mid;
        }
        const px = origin.x + direction.x * hi;
        const pz = origin.z + direction.z * hi;
        return { x: px, y: heightAt(w.terrain, px, pz), z: pz };
      }
      lo = t;
    }
    return null;
  }

  private lotAt(g: { x: number; z: number } | null) {
    const sim = this.sim();
    if (!g || !sim) return undefined;
    return sim.growth.city.lots.find((l) => !l.dead && pointRectDist(l, g.x, g.z) === 0);
  }

  private buildingAt(g: { x: number; z: number } | null): Building | undefined {
    const lot = this.lotAt(g);
    return lot ? this.sim()!.growth.buildingOnLot(lot.id) : undefined;
  }

  private boxSelect(x0: number, y0: number, x1: number, y1: number, additive: boolean): void {
    const w = this.d.world();
    if (!w) return;
    if (!additive) this.selection.clear();
    const [minX, maxX] = [Math.min(x0, x1), Math.max(x0, x1)];
    const [minY, maxY] = [Math.min(y0, y1), Math.max(y0, y1)];
    let added = 0;
    for (const n of w.sim.npcs.npcs) {
      if (n.controlled || this.selection.size >= 800) continue;
      this.v.set(n.x, heightAt(w.terrain, n.x, n.z) + 2, n.z).project(this.d.camera);
      if (this.v.z > 1) continue;
      const px = ((this.v.x + 1) / 2) * innerWidth;
      const py = ((1 - this.v.y) / 2) * innerHeight;
      if (px >= minX && px <= maxX && py >= minY && py <= maxY && !this.selection.has(n.id)) {
        this.selection.add(n.id);
        added++;
      }
    }
    this.selectionDirty = true;
    this.refreshCmdbar();
    this.toast(added ? `${this.selection.size} citizen${this.selection.size === 1 ? '' : 's'} selected` : 'Nobody in that box');
    if (this.selection.size === 1) this.inspectNpc([...this.selection][0]);
  }

  private deselect(): void {
    this.selection.clear();
    this.selectionDirty = true;
    this.cancelPending();
    this.refreshCmdbar();
  }

  // ---------------------------------------------------------------- inspect

  inspectNpc(id: number): void {
    const sim = this.sim();
    const n = sim?.npcs.npc(id);
    if (!sim || !n) return;
    this.inspectedNpc = id;
    this.inspectedBuilding = -1;
    this.panel.showNpc(describeNpc(sim, n), this.following === id);
  }

  inspectBuilding(b: Building): void {
    const sim = this.sim();
    if (!sim) return;
    this.inspectedBuilding = b.id;
    this.inspectedNpc = -1;
    this.panel.showBuilding(describeBuilding(sim, b));
  }

  private closePanel(): void {
    this.inspectedNpc = -1;
    this.inspectedBuilding = -1;
    this.panel.hide();
  }

  private toggleFollow(id: number): void {
    if (this.following === id) {
      this.following = -1;
      this.d.rig.follow = null;
    } else {
      this.following = id;
      this.d.rig.follow = () => {
        const w = this.d.world();
        const n = w?.sim.npcs.npc(id);
        return w && n ? { x: n.x, y: heightAt(w.terrain, n.x, n.z) + 2, z: n.z } : null;
      };
    }
    if (this.inspectedNpc >= 0) this.inspectNpc(this.inspectedNpc);
  }

  // ---------------------------------------------------------------- orders

  private refreshCmdbar(): void {
    const n = this.selection.size;
    this.cmdCount.textContent = `${n} selected`;
    for (const b of this.cmdbar.querySelectorAll<HTMLButtonElement>('button[data-cmd]')) {
      const o = ORDERS.find((x) => x.id === b.dataset.cmd)!;
      b.disabled = o.needsCitizens && n === 0;
      b.classList.toggle('active', this.pending === o.id);
    }
  }

  private beginOrder(id: OrderId): void {
    const o = ORDERS.find((x) => x.id === id)!;
    if (o.needsCitizens && this.selection.size === 0) return this.toast('Select some citizens first.');
    this.pending = id;
    this.hint.textContent = `${o.hint(this.selection.size)} (Esc or right-click to cancel)`;
    this.hint.classList.add('urgent');
    this.d.canvas.style.cursor = 'crosshair';
    this.refreshCmdbar();
  }

  private cancelPending(): void {
    if (!this.pending) return;
    this.pending = null;
    this.hint.classList.remove('urgent');
    this.hint.textContent = TOOLS.find((x) => x.id === this.tool)!.hint;
    this.d.canvas.style.cursor = this.tool === 'look' ? 'grab' : 'default';
    this.refreshCmdbar();
  }

  private report(what: string, r: CommandResult): void {
    if (r.ok === 0) this.toast(`Nobody ${what}${r.reason ? `: ${r.reason}` : ''}.`);
    else if (r.failed > 0) this.toast(`${r.ok} ${what}; ${r.failed} couldn't${r.reason ? ` (${r.reason})` : ''}.`);
    else this.toast(`${r.ok} ${what}.${r.guests ? ` ${r.guests} neighbours came along.` : ''}`);
  }

  private resolvePending(x: number, y: number): void {
    const sim = this.sim();
    const order = this.pending;
    if (!sim || !order) return;
    const g = this.pickGround(x, y);
    if (!g) return this.toast('Click on the ground.');
    const ids = [...this.selection];
    const building = this.buildingAt(g);
    switch (order) {
      case 'goto':
        this.report('are heading there', sim.npcs.orderGoto(ids, g.x, g.z));
        break;
      case 'riot':
        this.report('are rioting', sim.npcs.orderRiot(ids, g.x, g.z));
        break;
      case 'party':
        this.report('are throwing a party', sim.npcs.orderParty(ids, g.x, g.z, building?.id ?? -1));
        break;
      case 'work':
        if (!building) return this.toast('Click a building.');
        this.report('started work there', sim.npcs.orderWork(ids, building.id));
        break;
      case 'movein':
        if (!building) return this.toast('Click a house.');
        this.report('moved in', sim.npcs.orderMoveIn(ids, building.id));
        break;
      case 'build': {
        const lot = this.lotAt(g);
        if (!lot) return this.toast('Click a lot.');
        if (!sim.growth.freeLot(lot.id)) return this.toast('That lot is already built on.');
        this.openBuildMenu(lot.id, x, y);
        break;
      }
    }
    if (order !== 'build') this.cancelPending();
  }

  private openBuildMenu(lotId: number, x: number, y: number): void {
    const sim = this.sim()!;
    this.buildMenu.replaceChildren();
    el('h4', { textContent: 'Build what?' }, this.buildMenu);
    for (const o of sim.growth.styleOptions(lotId)) {
      const b = el('button', { textContent: `${o.name}${o.role ? ` (${o.role})` : ''}, ${o.floors[0] === o.floors[1] ? o.floors[0] : `${o.floors[0]}-${o.floors[1]}`} fl` }, this.buildMenu);
      b.onclick = () => {
        this.buildMenu.hidden = true;
        this.cancelPending();
        this.toast(sim.growth.buildOn(lotId, o.index) ? `Construction of a ${o.name.toLowerCase()} has begun.` : 'That lot cannot be built on any more.');
      };
    }
    Object.assign(this.buildMenu.style, { left: `${Math.min(x, innerWidth - 260)}px`, top: `${Math.min(y, innerHeight - 40 - sim.growth.styleOptions(lotId).length * 34)}px` });
    this.buildMenu.hidden = false;
  }

  private clearOrders(): void {
    this.sim()?.npcs.clearOrder([...this.selection]);
    this.toast('Orders cancelled.');
  }

  // ------------------------------------------------------------ power wheel

  private openWheel(): void {
    this.wheelOpen = true;
    this.wheel.hidden = false;
    this.wheel.style.left = `${this.mouse.x - WHEEL / 2}px`;
    this.wheel.style.top = `${this.mouse.y - WHEEL / 2}px`;
    this.highlightWheel(this.mouse.x, this.mouse.y);
  }

  private wheelChoice(x: number, y: number): ToolId | null {
    const cx = parseFloat(this.wheel.style.left) + WHEEL / 2;
    const cy = parseFloat(this.wheel.style.top) + WHEEL / 2;
    if (Math.hypot(x - cx, y - cy) < 30) return null;
    const a = (Math.atan2(y - cy, x - cx) + Math.PI / 2 + Math.PI * 2) % (Math.PI * 2);
    return TOOLS[Math.round((a / (Math.PI * 2)) * TOOLS.length) % TOOLS.length].id;
  }

  private highlightWheel(x: number, y: number): void {
    const c = this.wheelChoice(x, y);
    for (const s of this.wheel.querySelectorAll<HTMLElement>('.slice')) s.classList.toggle('active', s.dataset.tool === c);
  }

  private closeWheel(choose: boolean): void {
    if (!this.wheelOpen) return;
    this.wheelOpen = false;
    this.wheel.hidden = true;
    if (choose) {
      const c = this.wheelChoice(this.mouse.x, this.mouse.y);
      if (c) this.setTool(c);
    }
  }

  // --------------------------------------------------------------- possess

  startPossess(id: number): void {
    const w = this.d.world();
    if (!w || this.possessed >= 0 || !w.sim.npcs.possess(id)) return;
    this.cancelPending();
    this.possessed = id;
    this.following = -1;
    this.d.rig.follow = null;
    this.d.setSpeed(1);
    const n = w.sim.npcs.npc(id)!;
    const dir = this.d.camera.getWorldDirection(new THREE.Vector3());
    this.yaw = Math.atan2(dir.z, dir.x);
    this.pitch = 0.4;
    n.heading = this.yaw;
    this.d.rig.enterChase(n.x, heightAt(w.terrain, n.x, n.z), n.z, this.yaw);
    w.npcView.possessed = id;
    this.possessHud.hidden = false;
    this.paintPossessHud(n.name, n.surname);
    this.toolbar.hidden = true;
    this.cmdbar.hidden = true;
    this.hint.hidden = true;
    try {
      // browsers may refuse (no gesture / unsupported): mouse look then falls back to right-drag
      (this.d.canvas.requestPointerLock?.() as unknown as Promise<void> | undefined)?.catch?.(() => undefined);
    } catch {
      /* ignore */
    }
    this.inspectNpc(id);
  }

  /** A car has run into a citizen: they are knocked down (and if you were possessing them, you lose them). */
  carHit(id: number, push: { x: number; y: number; z: number }, what = 'A car', extra?: BodyExtra): void {
    const w = this.d.world();
    if (!w) return;
    if (this.possessed === id) {
      this.stopPossess();
      this.toast(`${what} hit you: you lose hold of them.`);
    }
    w.sim.npcs.knockDown(id, push, true, extra);
  }

  private weaponNow(w: ToolWorld): { name: string; range: number; lethal: boolean; kind: 'fists' | 'pistol' } {
    const wp = w.theme.powers.weapon;
    return this.weapon === 0 ? { ...FISTS, kind: 'fists' } : { name: wp.name, range: wp.range, lethal: true, kind: wp.kind };
  }

  private paintPossessHud(name: string, surname: string): void {
    const w = this.d.world();
    const wp = w ? this.weaponNow(w) : FISTS;
    this.possessHud.innerHTML = `Possessing <b>${name} ${surname}</b> &nbsp; WASD move &middot; Shift run &middot; mouse look (click to capture) &middot; <kbd>F</kbd> or click attack &middot; <kbd>Q</kbd> weapon: <b>${wp.name}</b> &middot; <kbd>E</kbd> release`;
  }

  private switchWeapon(): void {
    this.weapon = this.weapon === 0 ? 1 : 0;
    const n = this.d.world()?.sim.npcs.npc(this.possessed);
    if (n) this.paintPossessHud(n.name, n.surname);
  }

  /**
   * A possessed citizen strikes whoever is in front of them: fists knock them down (they get up again); the theme's weapon kills.
   * Fists need them within reach; a pistol hits whoever is in a narrow line ahead.
   */
  private attack(): void {
    const w = this.d.world();
    const me = w?.sim.npcs.npc(this.possessed);
    if (!w || !me) return;
    const now = performance.now();
    if (now < this.nextAttack) return;
    const wp = this.weaponNow(w);
    this.nextAttack = now + (wp.kind === 'pistol' ? 380 : 480);
    const fx = Math.cos(this.yaw);
    const fz = Math.sin(this.yaw);
    const y = heightAt(w.terrain, me.x, me.z) + 1.1;
    const cone = wp.kind === 'pistol' ? 0.985 : 0.5;
    let best: { id: number; x: number; z: number } | null = null;
    let bestD = Infinity;
    for (const t of w.sim.npcs.outdoorsNear(me.x, me.z, wp.range + 1)) {
      if (t.npc.id === me.id) continue;
      const dx = t.x - me.x;
      const dz = t.z - me.z;
      const d = Math.hypot(dx, dz);
      const ahead = dx * fx + dz * fz;
      if (ahead <= 0.2 || d > wp.range || ahead / d < cone) continue;
      if (d < bestD) {
        bestD = d;
        best = { id: t.npc.id, x: t.x, z: t.z };
      }
    }
    if (wp.kind === 'pistol') {
      const reach = best ? bestD : wp.range;
      w.powers.tracer(new THREE.Vector3(me.x + fx * 0.6, y, me.z + fz * 0.6), new THREE.Vector3(me.x + fx * reach, y - 0.1, me.z + fz * reach));
    } else w.powers.slash(me.x, y, me.z, this.yaw);
    if (!best) return;
    const power = wp.lethal ? 9 : 6;
    const shove = { x: fx * power, y: wp.lethal ? 4 : 3, z: fz * power };
    if (wp.lethal) {
      w.sim.npcs.eliminate([best.id], 'shot', () => shove);
      this.toast('You shot someone.');
    } else w.sim.npcs.knockDown(best.id, shove);
  }

  stopPossess(): void {
    const w = this.d.world();
    if (this.possessed < 0) return;
    const id = this.possessed;
    this.possessed = -1;
    w?.sim.npcs.release(id);
    if (w) w.npcView.possessed = -1;
    this.d.rig.exitChase();
    if (document.pointerLockElement) document.exitPointerLock();
    this.possessHud.hidden = true;
    this.toolbar.hidden = false;
    this.hint.hidden = false;
    this.setTool(this.tool);
    this.toast('Released. They carry on with their life.');
  }

  private look(dx: number, dy: number): void {
    this.yaw += dx * 0.003 * settings.mouseSensitivity;
    this.pitch = Math.max(0.05, Math.min(1.3, this.pitch + dy * 0.003 * settings.mouseSensitivity));
  }

  private updatePossess(dt: number): void {
    const w = this.d.world();
    const n = w?.sim.npcs.npc(this.possessed);
    if (!w || !n || !n.controlled) return this.stopPossess();
    const k = (c: string) => (this.keys.has(c) ? 1 : 0);
    const fwd = k('KeyW') - k('KeyS');
    const side = k('KeyD') - k('KeyA');
    const fx = Math.cos(this.yaw);
    const fz = Math.sin(this.yaw);
    let mx = fx * fwd - fz * side;
    let mz = fz * fwd + fx * side;
    const len = Math.hypot(mx, mz);
    let x = n.x;
    let z = n.z;
    let heading = n.heading;
    const moving = len > 0;
    if (moving) {
      const speed = (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 9 : 4.5) * dt;
      mx = (mx / len) * speed;
      mz = (mz / len) * speed;
      if (w.sim.walkable(x + mx, z + mz)) {
        x += mx;
        z += mz;
      } else if (w.sim.walkable(x + mx, z)) x += mx;
      else if (w.sim.walkable(x, z + mz)) z += mz;
      let diff = Math.atan2(mz, mx) - heading;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      heading += diff * Math.min(1, 14 * dt);
    }
    w.sim.npcs.steer(n.id, x, z, heading, moving && (x !== n.x || z !== n.z));
    this.d.rig.chaseLook({ x, y: heightAt(w.terrain, x, z), z }, this.yaw, this.pitch);
  }

  // ---------------------------------------------------------------- powers

  /** Names the theme's disaster on its button and in the wheel. */
  private relabel(theme: Theme): void {
    this.theme = theme;
    this.powerUi.setTheme(theme);
    const name = theme.powers.disaster.name;
    for (const e of [...this.toolbar.querySelectorAll<HTMLElement>('button[data-tool="disaster"]'), ...this.wheel.querySelectorAll<HTMLElement>('.slice[data-tool="disaster"]')])
      e.textContent = name;
    if (this.tool === 'disaster') this.hint.textContent = this.hintFor('disaster');
  }

  private endAim(): void {
    this.natureAim = null;
    this.powerUi.aimEnded();
    this.aimNature(null);
  }

  private aimClick(x: number, y: number): void {
    const w = this.d.world();
    const g = this.pickGround(x, y);
    if (!w || !g) return void this.toast('Click on the ground.');
    if (this.natureAim === 'fire') {
      w.sim.hazards.ignite(g.x, g.z);
      this.toast('A fire takes hold.');
    } else if (this.natureAim === 'flood') {
      w.sim.hazards.flood(g.x, g.z);
      this.toast('The water rises...');
    } else if (this.natureAim === 'collapse') {
      const b = this.buildingAt(g) ?? w.sim.growth.buildings.find((o) => pointRectDist(o, g.x, g.z) < 1);
      if (!b) return void this.toast('Click a building.');
      const way = w.sim.collapses.begin(b, { cause: 'crushed when a god brought the building down' });
      this.toast(way === 'queued' ? 'The building shudders: it will come down in a moment.' : way === 'rubble' ? 'The building crumbles.' : `The building falls: ${way === 'base' ? 'its base gives way' : way === 'implosion' ? 'an implosion' : way === 'partial' ? 'the top comes away' : way === 'topple' ? 'it topples' : way === 'blast' ? 'a blast' : 'a pancake collapse'}.`);
    }
  }

  private powerClick(tool: ToolId, npc: number, x: number, y: number): void {
    const w = this.d.world();
    if (!w) return;
    const g = this.pickGround(x, y);
    const hz = w.sim.hazards;
    switch (tool) {
      case 'smite':
        if (npc >= 0 && hz.smite(npc)) this.toast('Struck down.');
        else if (g) hz.lightning(g.x, g.z);
        break;
      case 'meteor':
        if (g) {
          hz.meteor(g.x, g.z);
          this.toast('A meteor is falling...');
        }
        break;
      case 'rocket':
        this.fireRocket(x, y);
        break;
      case 'nuke': {
        if (!g) break;
        const bomb = hz.nuke(g.x, g.z);
        this.toast(bomb ? `Nuclear strike called: ${Math.ceil(bomb.warning)} seconds. Take cover!` : `The launch system is still cooling: ${Math.ceil(hz.nukeCooldown)} s until it is ready.`);
        break;
      }
      case 'disaster': {
        if (!g) break;
        // sweep across the view, left to right through the point
        const dir = this.d.camera.getWorldDirection(new THREE.Vector3());
        const fl = Math.hypot(dir.x, dir.z) || 1;
        hz.disaster(g.x, g.z, Math.atan2(dir.x / fl, -dir.z / fl));
        this.toast(`${w.theme.powers.disaster.name} unleashed.`);
        break;
      }
      case 'revive': {
        const dead = g ? w.bodies.ragdolls.list.filter((r) => r.kind === 'dead').map((r) => ({ r, p: w.bodies.ragdolls.positionOf(r) })).sort((a, b) => Math.hypot(a.p.x - g.x, a.p.z - g.z) - Math.hypot(b.p.x - g.x, b.p.z - g.z))[0] : undefined;
        if (dead && g && Math.hypot(dead.p.x - g.x, dead.p.z - g.z) < 4) {
          const n = w.bodies.revive(dead.r.id);
          this.toast(n ? `${n.name} ${n.surname} lives again.` : 'They cannot be revived (the town is full).');
        } else this.toast('Pick someone from the list, or click a fallen body.');
        break;
      }
      case 'spawn': {
        if (!g) break;
        const { spec, count } = this.powerUi.spawnSpec();
        let made = 0;
        let homeless = 0;
        for (let i = 0; i < count; i++) {
          // a group stands on a sunflower spiral, so nobody appears inside anybody else
          const a = i * 2.399;
          const r = 0.9 * Math.sqrt(i);
          const n = w.sim.npcs.spawnNpc({ ...spec, name: i === 0 ? spec.name : undefined }, g.x + Math.cos(a) * r, g.z + Math.sin(a) * r);
          if (!n) break;
          made++;
          if (n.home < 0) homeless++;
        }
        if (made === 0) this.toast('The town is full: nobody more can be made.');
        else {
          w.powers.stars(g.x, g.y + 2, g.z);
          this.toast(`${made} citizen${made === 1 ? '' : 's'} appeared${homeless ? ` (${homeless} without a home: they will leave if none turns up)` : ''}.`);
        }
        break;
      }
      default:
    }
  }

  /** Fires a rocket from the god's hand at whatever is under the cursor: the nearest face of a building along the line of sight, else the ground. */
  private fireRocket(x: number, y: number): void {
    const w = this.d.world();
    if (!w || performance.now() < this.nextRocket) return;
    this.ray.setFromCamera(new THREE.Vector2((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1), this.d.camera);
    const { origin, direction } = this.ray.ray;
    const hit = w.sim.collapses.raycast(origin.x, origin.y, origin.z, direction.x, direction.y, direction.z);
    const ground = this.pickGround(x, y);
    const toGround = ground ? Math.hypot(ground.x - origin.x, ground.y - origin.y, ground.z - origin.z) : Infinity;
    // (it leaves from just beside and below the camera, so it can be seen going)
    const cam = this.d.camera;
    cam.updateMatrixWorld();
    const from = this.v.set(0.9, -0.8, -1.5).applyMatrix4(cam.matrixWorld);
    const start = { x: from.x, y: from.y, z: from.z };
    if (hit && hit.t <= toGround + 1) w.sim.hazards.rocket(start, { x: hit.x, y: hit.y, z: hit.z }, hit.building.id, { x: hit.nx, y: hit.ny, z: hit.nz }, 4);
    else if (ground) w.sim.hazards.rocket(start, { x: ground.x, y: ground.y + 0.2, z: ground.z }, -1, { x: 0, y: 1, z: 0 }, 3.5);
    else return void this.toast('Aim at a building or the ground.');
    this.nextRocket = performance.now() + 420;
  }

  private startFling(id: number): void {
    const w = this.d.world();
    if (!w) return;
    const zero = { x: 0, y: 0, z: 0 };
    const e = w.sim.npcs.knockDown(id, zero, false);
    if (!e) return void this.toast('They are out of reach.');
    const y = heightAt(w.terrain, e.x, e.z);
    w.bodies.ragdolls.spawn(id, e.look, 'held', e.x, y, e.z, e.heading, zero);
    w.bodies.ragdolls.grab(id, e.x, y + 2.4, e.z);
    this.flinging = { id, hand: [] };
    this.d.canvas.style.cursor = 'grabbing';
  }

  /** The hand follows the cursor over the ground (carrying the held body about two metres up). */
  private updateFling(w: ToolWorld): void {
    const f = this.flinging!;
    const g = this.pickGround(this.mouse.x, this.mouse.y);
    if (!g || !w.bodies.ragdolls.get(f.id)) {
      if (!w.bodies.ragdolls.get(f.id)) this.flinging = null;
      return;
    }
    const now = performance.now();
    w.bodies.ragdolls.moveHold(f.id, g.x, g.y + 2.4, g.z);
    f.hand.push({ t: now, x: g.x, y: g.y + 2.4, z: g.z });
    while (f.hand.length > 2 && now - f.hand[0].t > 220) f.hand.shift();
  }

  /** Lets go: the body leaves with the hand's velocity (a flick throws hard). */
  private throwHeld(): void {
    const w = this.d.world();
    const f = this.flinging;
    this.flinging = null;
    if (!w || !f) return;
    const a = f.hand[0];
    const b = f.hand[f.hand.length - 1];
    let v = { x: 0, y: 2, z: 0 };
    if (a && b && b.t > a.t) {
      const dt = (b.t - a.t) / 1000;
      const k = 1.3;
      let vx = ((b.x - a.x) / dt) * k;
      let vz = ((b.z - a.z) / dt) * k;
      const sp = Math.hypot(vx, vz);
      if (sp > 34) {
        vx *= 34 / sp;
        vz *= 34 / sp;
      }
      v = { x: vx, y: Math.max(-4, Math.min(15, ((b.y - a.y) / dt) * k + 3.5)), z: vz };
    }
    w.bodies.ragdolls.release(f.id, v);
    this.d.canvas.style.cursor = 'crosshair';
  }

  // ------------------------------------------------------------------- tick

  /** Per-frame work: possession steering, hover/selection markers, live panel refresh. */
  update(dt: number): void {
    const w = this.d.world();
    if (!w) return;
    const nv = w.npcView;
    if (nv !== this.lastView) {
      this.lastView = nv;
      this.selectionDirty = true;
    }
    if (this.selectionDirty) {
      nv.selected.clear();
      for (const id of this.selection) nv.selected.add(id);
      this.selectionDirty = false;
    }
    if (w.theme !== this.theme) this.relabel(w.theme);
    this.powerUi.update(dt);
    if (this.flinging) this.updateFling(w);
    if (this.possessed >= 0) this.updatePossess(dt);
    else if (!this.down && !this.wheelOpen && this.tool !== 'look') {
      nv.hover = this.pickNpc(this.mouse.x, this.mouse.y);
      this.d.canvas.style.cursor = this.pending ? 'crosshair' : nv.hover >= 0 ? 'pointer' : 'default';
    } else nv.hover = -1;

    this.panelClock += dt;
    if (this.panelClock > 0.4) {
      this.panelClock = 0;
      if (this.inspectedNpc >= 0) {
        if (w.sim.npcs.npc(this.inspectedNpc)) this.inspectNpc(this.inspectedNpc);
        else this.closePanel();
      } else if (this.inspectedBuilding >= 0) {
        const b = w.sim.growth.building(this.inspectedBuilding);
        if (b) this.inspectBuilding(b);
        else this.closePanel();
      }
      // forget selected citizens who have left town
      for (const id of this.selection) if (!w.sim.npcs.npc(id)) this.selection.delete(id);
      this.selectionDirty = true;
      this.refreshCmdbar();
    }
  }
}
