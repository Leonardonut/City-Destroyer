/** Uniform-grid spatial hash. Items are inserted by bounding box; queries return each matching item once. */
export class Grid<T> {
  private cells = new Map<number, T[]>();

  constructor(private cell: number) {}

  private each(minX: number, minZ: number, maxX: number, maxZ: number, fn: (key: number) => void): void {
    const c = this.cell;
    for (let i = Math.floor(minX / c); i <= Math.floor(maxX / c); i++)
      for (let j = Math.floor(minZ / c); j <= Math.floor(maxZ / c); j++) fn((i + 5000) * 10007 + (j + 5000));
  }

  insert(item: T, minX: number, minZ: number, maxX: number, maxZ: number): void {
    this.each(minX, minZ, maxX, maxZ, (k) => {
      const cell = this.cells.get(k);
      if (cell) cell.push(item);
      else this.cells.set(k, [item]);
    });
  }

  query(minX: number, minZ: number, maxX: number, maxZ: number): T[] {
    const out = new Set<T>();
    this.each(minX, minZ, maxX, maxZ, (k) => this.cells.get(k)?.forEach((it) => out.add(it)));
    return [...out];
  }
}
