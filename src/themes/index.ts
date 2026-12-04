import { parseTheme, type Theme } from './schema';

// Every *.json in this folder is a theme: drop a file in, no code changes.
const files = import.meta.glob('./*.json', { eager: true, import: 'default' });

export const themes: Theme[] = Object.entries(files)
  .map(([path, raw]) => parseTheme(raw, path))
  .sort((a, b) => a.name.localeCompare(b.name));

const ids = new Set<string>();
for (const t of themes) {
  if (ids.has(t.id)) throw new Error(`Duplicate theme id "${t.id}"`);
  ids.add(t.id);
}

export const getTheme = (id: string): Theme => {
  const t = themes.find((x) => x.id === id);
  if (!t) throw new Error(`Unknown theme "${id}"`);
  return t;
};
