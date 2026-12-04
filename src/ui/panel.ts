import type { BuildingProfile, NpcProfile, Related, ScheduleBlock } from '../sim/inspect';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const pct = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 100);
const hh = (h: number) => `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;

export interface PanelHandlers {
  /** A relative or friend was clicked: inspect them (and bring them into view). */
  onNpc(id: number): void;
  onLocateBuilding(id: number): void;
  onFollow(id: number): void;
  onPossess(id: number): void;
  onClose(): void;
}

const bar = (label: string, v: number) => {
  const cls = v < 0.25 ? 'bad' : v < 0.5 ? 'warn' : 'good';
  return `<div class="bar"><span>${label}</span><div><i class="${cls}" style="width:${pct(v)}%"></i></div><b>${pct(v)}</b></div>`;
};

const person = (r: Related) => `<a class="rel${r.self ? ' self' : ''}" data-npc="${r.id}" title="${esc(r.note)}">${esc(r.name)}<small>${esc(r.note)}</small></a>`;

function timeline(blocks: ScheduleBlock[], now: number): string {
  const segs = blocks
    .map((b) => `<i class="seg ${b.label.toLowerCase().replace(/[^a-z]/g, '')}" style="width:${((b.to - b.from) / 24) * 100}%" title="${hh(b.from)}-${hh(b.to % 24)} ${esc(b.label)}"></i>`)
    .join('');
  const legend = [...new Set(blocks.map((b) => b.label))].map((l) => `<span><i class="seg ${l.toLowerCase().replace(/[^a-z]/g, '')}"></i>${esc(l)}</span>`).join('');
  return `<div class="tl">${segs}<b class="now" style="left:${(now / 24) * 100}%"></b></div><div class="tl-legend">${legend}</div>`;
}

/** The right-hand info panel for citizens and buildings. Re-rendered from a profile; clicks are delegated. */
export class Panel {
  readonly el: HTMLElement;

  constructor(private readonly h: PanelHandlers) {
    this.el = document.createElement('aside');
    this.el.id = 'npc-panel';
    this.el.hidden = true;
    document.body.append(this.el);
    this.el.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('[data-npc],[data-act],[data-building]');
      if (!t) return;
      if (t.dataset.npc) this.h.onNpc(Number(t.dataset.npc));
      else if (t.dataset.building) this.h.onLocateBuilding(Number(t.dataset.building));
      else if (t.dataset.act === 'close') this.h.onClose();
      else if (t.dataset.act === 'follow') this.h.onFollow(Number(t.dataset.id));
      else if (t.dataset.act === 'possess') this.h.onPossess(Number(t.dataset.id));
    });
  }

  get visible(): boolean {
    return !this.el.hidden;
  }

  hide(): void {
    this.el.hidden = true;
  }

  private render(html: string): void {
    const top = this.el.scrollTop;
    this.el.hidden = false;
    this.el.innerHTML = html;
    this.el.scrollTop = top;
  }

  showNpc(p: NpcProfile, following: boolean): void {
    const place = (label: string, b: { id: number; label: string } | null) =>
      b ? `<a class="place" data-building="${b.id}">${label}: ${esc(b.label)}</a>` : `<span class="place none">${label}: none</span>`;
    this.render(`
      <header>
        <div><h2>${esc(p.name)}</h2><p>${p.age}, ${esc(p.profession.toLowerCase())} &middot; ${esc(p.className)}</p></div>
        <button data-act="close" title="Close">&times;</button>
      </header>
      <div class="tags">${p.tags.map((t) => `<span>${esc(t)}</span>`).join('')}<span class="cash">${p.cash.toLocaleString()} coins</span></div>
      <div class="now-doing"><b>${esc(p.activity)}</b>${p.order ? `<em>${esc(p.order)}</em>` : ''}</div>
      <div class="actions">
        <button data-act="possess" data-id="${p.id}"${p.controlled ? ' disabled' : ''}>Possess</button>
        <button data-act="follow" data-id="${p.id}">${following ? 'Stop following' : 'Follow'}</button>
      </div>
      <section><h3>Mood ${pct(p.mood)}%</h3>${p.needs.map((n) => bar(n.label, n.value)).join('')}</section>
      <section><h3>Typical day</h3>${timeline(p.schedule, p.hour)}</section>
      <section><h3>Places</h3>${place('Home', p.home)}${place('Work', p.job)}${p.school ? place('School', p.school) : ''}</section>
      <section><h3>Family tree</h3>${p.tree.map((r) => `<div class="tree-row"><small>${esc(r.label)}</small><div>${r.members.map(person).join('')}</div></div>`).join('')}</section>
      <section><h3>Friends (${p.friends.length})</h3><div class="rels">${p.friends.map(person).join('') || '<small>none yet</small>'}</div></section>
      ${p.enemies.length ? `<section><h3>Enemies (${p.enemies.length})</h3><div class="rels">${p.enemies.map(person).join('')}</div></section>` : ''}
      <section><h3>Recent memories</h3><ul>${p.memory.map((m) => `<li><small>${esc(m.when)}</small>${esc(m.text)}</li>`).join('') || '<li><small>nothing notable</small></li>'}</ul></section>
      <section><h3>Life story</h3><ul>${p.story.map((m) => `<li><small>${esc(m.when)}</small>${esc(m.text)}</li>`).join('') || '<li><small>just getting started</small></li>'}</ul></section>`);
  }

  showBuilding(p: BuildingProfile): void {
    this.render(`
      <header>
        <div><h2>${esc(p.name)}</h2><p>${esc(p.type)} building${p.role ? ` &middot; ${esc(p.role)}` : ''}</p></div>
        <button data-act="close" title="Close">&times;</button>
      </header>
      <section><h3>Condition</h3>${bar('Repair', p.condition)}</section>
      <section><h3>Status</h3><ul>${p.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></section>`);
  }
}
