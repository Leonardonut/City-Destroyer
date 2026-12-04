import type { Rng } from './rng';

export interface NameGen {
  prefixes: string[];
  suffixes: string[];
}

export const generateName = (rng: Rng, g: NameGen) => rng.pick(g.prefixes) + rng.pick(g.suffixes);
