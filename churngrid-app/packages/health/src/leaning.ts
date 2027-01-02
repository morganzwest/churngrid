import type { ColumnType, DataMap, Fact, Recipe, Step } from '@churngrid/contract';

/** What a fact is worked out from. Without a column it is the rows of the table themselves. */
export interface From {
  table: string;
  column: string | null;
}
/** One fact, and how much of all the answers comes from it. Together they weigh 1. */
export interface Lean {
  from: From[];
  weight: number;
}

/** The steps that make something. One about a joined table does so only while the step that joins it is on. */
export function stepsOf(recipe: Recipe | null, map: DataMap): Step[] {
  const on = (recipe?.steps ?? []).filter((s) => s.on);
  const joined = on.flatMap((s) => (s.kind === 'join' ? [s.table] : []));
  return on.filter((s) => !('table' in s) || s.table === map.main || joined.includes(s.table));
}
export function fromStep(step: Step, map: DataMap): From[] {
  const main = (...columns: (string | null)[]) => columns.map((column) => ({ table: map.main, column }));
  switch (step.kind) {
    case 'tenure':
      return main(map.start);
    case 'renewal':
      return main(map.start, map.term);
    case 'ratio':
      return main(step.over, step.under);
    case 'companies':
      return main(step.column);
    case 'late':
      return [step.due, step.paid, step.status ?? []].flat().map((column) => ({ table: step.table, column }));
    case 'mean':
    case 'lookup':
    case 'jev':
      return [{ table: step.table, column: step.column }];
    case 'count':
    case 'trend':
    case 'since':
      return [{ table: step.table, column: null }];
    default:
      return [];
  }
}

/** By how far each fact pushes the scores of the version, up or down. The recipe and the map are the version's own. */
export function leaning(
  facts: Pick<Fact, 'key' | 'table' | 'column' | 'step'>[],
  drives: { fact: string; points: number }[],
  { steps }: Recipe,
  map: DataMap,
): Lean[] {
  const points = new Map(drives.map((d) => [d.fact, d.points]));
  const all = drives.reduce((sum, d) => sum + d.points, 0) || 1;
  return facts.map(({ key, table, column, step }) => {
    const by = steps.find((s) => s.id === step);
    return {
      from: by ? fromStep(by, map) : [{ table: table ?? map.main, column }],
      weight: (points.get(key) ?? 0) / all,
    };
  });
}

/** Before there is a version nobody knows what it will lean on, so each fact counts the same (FR-148). */
export function evenly(map: DataMap, recipe: Recipe | null, main: { name: string; type: ColumnType }[]): Lean[] {
  const on = [map.main, ...map.joins.filter((j) => j.on).map((j) => j.table)];
  // A date is no fact by itself, only what is worked out from it
  const dates = main.filter((c) => c.type === 'date').map((c) => c.name);
  const columns = map.columns
    .filter((c) => c.use === 'use' && !dates.includes(c.name))
    .map((c) => [{ table: map.main, column: c.name }]);
  // Without a recipe nobody has said yet what becomes of the joined tables, so each is one fact
  const joined = map.joins.filter((j) => j.on).map((j) => [{ table: j.table, column: null }]);
  const steps = recipe ? stepsOf(recipe, map).map((s) => fromStep(s, map)) : joined;
  const all = [...columns, ...steps].filter((from) => from.length > 0 && from.every((f) => on.includes(f.table)));
  return all.map((from) => ({ from, weight: 1 / all.length }));
}

/** How much leans on a table, or on one column of it. */
export const weightOf = (leans: Lean[], table: string, column?: string): number =>
  leans
    .filter((l) => l.from.some((f) => f.table === table && (column === undefined || f.column === column)))
    .reduce((sum, l) => sum + l.weight, 0);
