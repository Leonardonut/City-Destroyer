import { formatClock } from './clock';
import type { Building } from './growth';
import { ageOf, fullName, moodOf, type Npc } from './npc';
import { hourOf } from './npcsim';
import { habitOf } from './personas';
import type { Simulation } from './simulation';

export interface Related {
  id: number;
  name: string;
  /** e.g. "34, nurse" */
  note: string;
  self?: boolean;
}

export interface ScheduleBlock {
  from: number;
  to: number;
  label: string;
}

export interface NpcProfile {
  id: number;
  name: string;
  age: number;
  profession: string;
  className: string;
  tags: string[];
  mood: number;
  health: number;
  cash: number;
  home: { id: number; label: string } | null;
  job: { id: number; label: string } | null;
  school: { id: number; label: string } | null;
  activity: string;
  order: string | null;
  controlled: boolean;
  needs: { label: string; value: number }[];
  schedule: ScheduleBlock[];
  hour: number;
  /** Rows of the household tree, oldest generation first. */
  tree: { label: string; members: Related[] }[];
  friends: Related[];
  enemies: Related[];
  /** Latest first. */
  memory: { when: string; text: string }[];
  /** Life story, oldest first. */
  story: { when: string; text: string }[];
}

export interface BuildingProfile {
  id: number;
  name: string;
  type: string;
  role?: string;
  state: string;
  floors: number;
  targetFloors: number;
  /** 0..1 */
  condition: number;
  residents: number;
  workers: number;
  students: number;
  inside: number;
  /** Human-readable lines for the panel. */
  lines: string[];
}

const CLASS_NAMES = { poor: 'working class', middle: 'middle class', rich: 'wealthy' } as const;
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

const fmtHour = (h: number) => `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;

function buildingLabel(sim: Simulation, id: number): string {
  const b = sim.growth.building(id);
  return b ? sim.growth.styleOf(b).name : 'a building that no longer exists';
}

/** One human-readable sentence about what the citizen is doing right now. */
export function activityText(sim: Simulation, n: Npc): string {
  if (n.labour) return 'Clearing away the wreckage';
  if (n.controlled) return 'Possessed by you';
  const label = (id: number) => lower(buildingLabel(sim, id));
  if (n.phase === 'travel') {
    const habit = habitOf(n.id, ageOf(n, sim.npcs.time));
    const verb = n.drive
      ? !n.hasCar ? 'Taking the bus' : 'Driving'
      : n.jog ? 'Out for a run'
      : n.escort >= 0 ? 'Walking with a parent'
      : habit === 'dogwalker' && (n.activity === 'socialize' || n.activity === 'idle') ? 'Walking the dog'
      : habit === 'tourist' && (n.activity === 'socialize' || n.activity === 'idle') ? 'Sightseeing'
      : n.bags ? 'Carrying shopping'
      : 'Walking';
    return n.destKind === 'building' ? `${verb} to the ${label(n.dest)}` : `${verb} to the town square`;
  }
  if (n.phase === 'inside') {
    switch (n.activity) {
      case 'sleep':
        return n.at === n.home ? 'Sleeping at home' : `Sleeping at the ${label(n.at)}`;
      case 'work':
        return `Working as a ${lower(n.profession)} at the ${label(n.at)}`;
      case 'school':
        return `In class at the ${label(n.at)}`;
      case 'treatment':
        return `Being treated at the ${label(n.at)}`;
      case 'eat':
        return n.at === n.home ? 'Eating at home' : `Eating at the ${label(n.at)}`;
      case 'shop':
        return `Shopping at the ${label(n.at)}`;
      case 'socialize':
        return n.at === n.home ? 'Relaxing at home' : `Out at the ${label(n.at)}`;
      case 'party':
        return `At a party in the ${label(n.at)}`;
      case 'goto':
        return `Waiting in the ${label(n.at)}`;
      case 'cleanup':
        return `Called out of the ${label(n.at)} to clear wreckage`;
      default:
        return n.at === n.home ? 'At home' : `Resting at the ${label(n.at)}`;
    }
  }
  switch (n.activity) {
    case 'riot':
      return 'Rioting!';
    case 'party':
      return 'Partying outdoors';
    case 'goto':
      return 'Standing where a god sent them';
    case 'cleanup':
      return 'Waiting to clear away wreckage';
    case 'socialize':
      return 'Chatting with others in the square';
    case 'sleep':
      return 'Sleeping rough';
    default:
      return n.home < 0 ? 'Wandering the streets with nowhere to live' : 'Loitering outside';
  }
}

/** A typical day for the citizen, as blocks covering 24 hours (derived from their shift, school and sleep habits). */
export function scheduleFor(sim: Simulation, n: Npc): ScheduleBlock[] {
  const prof = sim.theme.npcs.professions.find((p) => p.name === n.profession);
  const age = ageOf(n, sim.npcs.time);
  const slots = new Array<string>(48).fill('Free time');
  const fill = (from: number, to: number, label: string) => {
    for (let h = from; h < to; h += 0.5) slots[Math.floor((h % 24) * 2)] = label;
  };
  const night = !!prof && n.job >= 0 && prof.shift === 'night';
  if (night) fill(10, 18, 'Sleep');
  else {
    fill(22, 30, 'Sleep');
  }
  if (n.job >= 0 && prof && age >= 18) {
    const { start, end } = { day: { start: 8, end: 16 }, evening: { start: 14, end: 22 }, night: { start: 22, end: 30 } }[prof.shift];
    fill(start - 1, start, 'Commute');
    fill(start, end, 'Work');
  } else if (n.school >= 0 && age >= 5 && age < 18) {
    fill(7.5, 8, 'Commute');
    fill(8, 15, 'School');
  }
  const blocks: ScheduleBlock[] = [];
  for (let i = 0; i < 48; i++) {
    const last = blocks[blocks.length - 1];
    if (last && last.label === slots[i]) last.to = (i + 1) / 2;
    else blocks.push({ from: i / 2, to: (i + 1) / 2, label: slots[i] });
  }
  return blocks;
}

function related(sim: Simulation, id: number): Related | null {
  const o = sim.npcs.npc(id);
  if (!o) return null;
  const age = Math.floor(ageOf(o, sim.npcs.time));
  return { id, name: fullName(o), note: `${age}, ${lower(o.profession)}` };
}

const relatedList = (sim: Simulation, ids: number[]): Related[] => ids.map((id) => related(sim, id)).filter((r): r is Related => !!r);

/** Household tree: parents/partners on top, then the citizen and their siblings, or the citizen's children. */
export function familyTree(sim: Simulation, n: Npc): NpcProfile['tree'] {
  const now = sim.npcs.time;
  const self: Related = { ...(related(sim, n.id) as Related), self: true };
  const kin = relatedList(sim, n.family);
  const age = (r: Related) => ageOf(sim.npcs.npc(r.id)!, now);
  const adults = kin.filter((r) => age(r) >= 18);
  const minors = kin.filter((r) => age(r) < 18);
  if (kin.length === 0) return [{ label: 'Lives alone', members: [self] }];
  if (age(self) < 18) return [{ label: 'Parents', members: adults }, { label: 'Children', members: [self, ...minors] }];
  return [
    { label: adults.length ? 'Partner' : 'Household', members: [self, ...adults] },
    ...(minors.length ? [{ label: 'Children', members: minors }] : []),
  ];
}

export function describeNpc(sim: Simulation, n: Npc): NpcProfile {
  const now = sim.npcs.time;
  const stamp = (e: { t: number; text: string }) => ({ when: formatClock(e.t), text: e.text });
  const order = n.order && n.order.until > now ? `${n.order.kind === 'goto' ? 'Sent somewhere' : n.order.kind === 'riot' ? 'Ordered to riot' : n.order.kind === 'cleanup' ? 'Called to clear wreckage' : 'Ordered to a party'} until ${formatClock(n.order.until)}` : null;
  const { needs } = n;
  return {
    id: n.id,
    name: fullName(n),
    age: Math.floor(ageOf(n, now)),
    profession: n.profession,
    className: CLASS_NAMES[n.class],
    tags: n.tags,
    mood: moodOf(needs, n.health),
    health: n.health,
    cash: Math.round(n.cash),
    home: n.home >= 0 ? { id: n.home, label: buildingLabel(sim, n.home) } : null,
    job: n.job >= 0 ? { id: n.job, label: buildingLabel(sim, n.job) } : null,
    school: n.school >= 0 ? { id: n.school, label: buildingLabel(sim, n.school) } : null,
    activity: activityText(sim, n),
    order,
    controlled: n.controlled,
    needs: [
      { label: 'Hunger', value: needs.hunger },
      { label: 'Sleep', value: needs.sleep },
      { label: 'Social', value: needs.social },
      { label: 'Safety', value: needs.safety },
      { label: 'Money', value: needs.money },
      { label: 'Health', value: n.health },
    ],
    schedule: scheduleFor(sim, n),
    hour: hourOf(now),
    tree: familyTree(sim, n),
    friends: relatedList(sim, n.friends),
    enemies: relatedList(sim, n.enemies),
    memory: [...n.memory].reverse().map(stamp),
    story: n.log.map(stamp),
  };
}

export function describeBuilding(sim: Simulation, b: Building): BuildingProfile {
  const style = sim.growth.styleOf(b);
  const occ = sim.npcs.occupants(b.id);
  const lines: string[] = [];
  const stateText = b.state === 'building' ? (b.fresh ? 'Under construction' : 'Being extended') : b.state === 'abandoned' ? 'Abandoned' : 'Open';
  lines.push(`${stateText}, ${b.floors} floor${b.floors === 1 ? '' : 's'}${b.state === 'building' ? ` (building to ${b.targetFloors}, ${Math.round(b.progress * 100)}% done)` : ''}`);
  lines.push(`Condition ${Math.round(b.condition * 100)}%`);
  if (occ.residents.length) lines.push(`${occ.residents.length} resident${occ.residents.length === 1 ? '' : 's'}`);
  if (occ.workers.length) lines.push(`${occ.workers.length} employee${occ.workers.length === 1 ? '' : 's'}`);
  if (occ.students.length) lines.push(`${occ.students.length} student${occ.students.length === 1 ? '' : 's'}`);
  lines.push(`${occ.inside.length} inside right now`);
  return {
    id: b.id,
    name: style.name,
    type: b.type,
    role: style.role,
    state: b.state,
    floors: b.floors,
    targetFloors: b.targetFloors,
    condition: b.condition,
    residents: occ.residents.length,
    workers: occ.workers.length,
    students: occ.students.length,
    inside: occ.inside.length,
    lines,
  };
}

export { fmtHour };
