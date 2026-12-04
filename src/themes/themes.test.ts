import { describe, expect, it } from 'vitest';
import { getTheme, themes } from '.';
import { parseTheme } from './schema';

describe('theme loader', () => {
  it('discovers the starter themes with unique ids', () => {
    expect(themes.map((t) => t.id)).toEqual(['modern-metropolis']);
    expect(new Set(themes.map((t) => t.id)).size).toBe(themes.length);
    expect(getTheme('modern-metropolis').name).toBe('Modern Metropolis');
    expect(() => getTheme('medieval-kingdom')).toThrow(/Unknown theme/);
    expect(() => getTheme('nope')).toThrow(/Unknown theme/);
  });

  it('rejects malformed themes and names the bad field', () => {
    const good = structuredClone(themes[0]);
    expect(() => parseTheme(good, 't')).not.toThrow();

    const badColor = structuredClone(good);
    badColor.terrain.palette.sand = 'yellow';
    expect(() => parseTheme(badColor, 't')).toThrow(/terrain\.palette\.sand/);

    const badRange = structuredClone(good);
    badRange.terrain.seaLevel = 2;
    expect(() => parseTheme(badRange, 't')).toThrow(/terrain\.seaLevel/);

    const missing: Record<string, unknown> = { ...good };
    delete missing.mood;
    expect(() => parseTheme(missing, 't')).toThrow(/mood/);
    expect(() => parseTheme(null, 't')).toThrow(/root/);

    const badStyle = structuredClone(good) as unknown as { roads: { style: string } };
    badStyle.roads.style = 'spiral';
    expect(() => parseTheme(badStyle, 't')).toThrow(/roads\.style/);

    const badLot = structuredClone(good);
    badLot.districts.types.slums.lotWidth = [20, 10];
    expect(() => parseTheme(badLot, 't')).toThrow(/districts\.types\.slums\.lotWidth/);

    const noType = structuredClone(good) as unknown as { districts: { types: Record<string, unknown> } };
    delete noType.districts.types.civic;
    expect(() => parseTheme(noType, 't')).toThrow(/districts\.types\.civic/);
  });

  it('validates NPC professions: known shift/workplace, and every class must have a job', () => {
    type Raw = { npcs: { professions: Record<string, unknown>[] } };
    const clone = () => structuredClone(themes[0]) as unknown as Raw;

    const badShift = clone();
    badShift.npcs.professions[0].shift = 'weekend';
    expect(() => parseTheme(badShift, 't')).toThrow(/npcs\.professions\[0\]\.shift/);

    const badWork = clone();
    badWork.npcs.professions[0].workplace = 'moon';
    expect(() => parseTheme(badWork, 't')).toThrow(/workplace/);

    const noRich = clone();
    for (const p of noRich.npcs.professions) p.classes = [...new Set((p.classes as string[]).map((c) => (c === 'rich' ? 'middle' : c)))];
    expect(() => parseTheme(noRich, 't')).toThrow(/class "rich"/);

    const badHat = clone();
    badHat.npcs.professions[0].hat = 'red';
    expect(() => parseTheme(badHat, 't')).toThrow(/hat/);

    const noNames = structuredClone(themes[0]) as unknown as { npcs: { names: { first: string[] } } };
    noNames.npcs.names.first = [];
    expect(() => parseTheme(noNames, 't')).toThrow(/npcs\.names\.first/);
  });

  it('validates building design fields (role, facade, shape, extras, serves) and their defaults', () => {
    type Raw = { buildings: { styles: Record<string, Record<string, unknown>[]> } };
    const clone = () => structuredClone(themes[0]) as unknown as Raw;

    const badRole = clone();
    badRole.buildings.styles.civic[0].role = 'spaceport';
    expect(() => parseTheme(badRole, 't')).toThrow(/civic\[0\]\.role/);

    const badFacade = clone();
    badFacade.buildings.styles.commercial[0].facade = 'glitter';
    expect(() => parseTheme(badFacade, 't')).toThrow(/facade/);

    const badExtra = clone();
    badExtra.buildings.styles.residential[0].extras = ['chimney', 'jacuzzi'];
    expect(() => parseTheme(badExtra, 't')).toThrow(/extras\[1\]/);

    const badServes = clone();
    badServes.buildings.styles.civic[0].serves = { per: 3, minPop: 0 };
    expect(() => parseTheme(badServes, 't')).toThrow(/serves\.per/);

    const defaults = clone();
    for (const k of ['facade', 'shape', 'extras', 'bay']) delete defaults.buildings.styles.slums[0][k];
    const t = parseTheme(defaults, 't');
    expect(t.buildings.styles.slums[0]).toMatchObject({ facade: 'punched', shape: 'box', extras: [], bay: 3.2 });

    // every theme ships the services a town needs
    for (const theme of themes) {
      const roles = new Set(Object.values(theme.buildings.styles).flatMap((l) => l.map((st) => st.role).filter(Boolean)));
      for (const r of ['school', 'hospital', 'police', 'park', 'store', 'library', 'church']) expect(roles.has(r as never), `${theme.id} has ${r}`).toBe(true);
    }
  });

  it('validates building designs: block ranges, facades, roofs, lean, and references from styles', () => {
    type Raw = { designs: Record<string, { blocks: Record<string, unknown>[] }>; buildings: { styles: Record<string, Record<string, unknown>[]> } };
    const clone = () => structuredClone(themes[0]) as unknown as Raw;
    const design = (t: Raw) => t.designs['dome-tower'] ?? Object.values(t.designs)[0];
    const modern = themes.find((t) => t.id === 'modern-metropolis')!;
    const mk = () => structuredClone(modern) as unknown as Raw;

    const backwards = mk();
    Object.values(backwards.designs)[0].blocks[0].y1 = 0;
    expect(() => parseTheme(backwards, 't')).toThrow(/y1/);

    const badFacade = mk();
    design(badFacade).blocks[0].facade = 'glitter';
    expect(() => parseTheme(badFacade, 't')).toThrow(/facade/);

    const badRoof = mk();
    design(badRoof).blocks[0].roof = 'onion';
    expect(() => parseTheme(badRoof, 't')).toThrow(/roof/);

    const badLean = mk();
    design(badLean).blocks[0].lean = [0.9, 0];
    expect(() => parseTheme(badLean, 't')).toThrow(/lean/);

    const tooBig = mk();
    design(tooBig).blocks[0].w = 4;
    expect(() => parseTheme(tooBig, 't')).toThrow(/\.w/);

    const empty = mk();
    design(empty).blocks = [];
    expect(() => parseTheme(empty, 't')).toThrow(/blocks/);

    const dangling = mk();
    dangling.buildings.styles.commercial[0].design = 'does-not-exist';
    expect(() => parseTheme(dangling, 't')).toThrow(/unknown "does-not-exist"/);

    // themes without designs are fine
    const bare = clone();
    for (const [k, list] of Object.entries(bare.buildings.styles)) bare.buildings.styles[k] = list.filter((s) => s.design === undefined);
    delete (bare as { designs?: unknown }).designs;
    expect(parseTheme(bare as unknown as Record<string, unknown>, 't').designs).toEqual({});
  });

  it('validates streetscape and vehicles', () => {
    type Raw = { streetscape: Record<string, unknown>; npcs: { vehicle: { chance: Record<string, unknown> } } };
    const clone = () => structuredClone(themes[0]) as unknown as Raw;
    const badLight = clone();
    badLight.streetscape.lightStyle = 'neon';
    expect(() => parseTheme(badLight, 't')).toThrow(/lightStyle/);
    const badWidth = clone();
    badWidth.streetscape.sidewalkWidth = 9;
    expect(() => parseTheme(badWidth, 't')).toThrow(/sidewalkWidth/);
    const badChance = clone();
    badChance.npcs.vehicle.chance.rich = 2;
    expect(() => parseTheme(badChance, 't')).toThrow(/vehicle\.chance\.rich/);
    const badProp = clone();
    badProp.streetscape.props = [{ kind: 'gazebo', weight: 1 }];
    expect(() => parseTheme(badProp, 't')).toThrow(/props\[0\]\.kind/);
  });

  it('applies defaults for optional road and terrain fields', () => {
    const raw = structuredClone(themes[0]) as unknown as { roads: Record<string, unknown>; terrain: Record<string, unknown> };
    delete raw.roads.mainEvery;
    delete raw.roads.branchChance;
    delete raw.terrain.gain;
    const t = parseTheme(raw, 't');
    expect(t.roads.mainEvery).toBe(4);
    expect(t.roads.branchChance).toBe(0.3);
    expect(t.terrain.gain).toBe(0.5);
  });
});
