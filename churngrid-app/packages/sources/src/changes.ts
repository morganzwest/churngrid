import { type ColumnPlan, type ColumnProfile, ColumnType, type Comparison, Writing } from '@churngrid/contract';
import type { schema } from '@churngrid/db';
import { z } from 'zod';
import { guessKeys } from './keys.ts';
import type { Manifest } from './manifest.ts';
import type { Parts, Workspace } from './parts.ts';
import { wrong } from './wrong.ts';

type Noted = schema.Noted;
const Added = z.strictObject({
  name: z.string(),
  type: ColumnType,
  writing: Writing,
  personal: z.boolean(),
  examples: z.array(z.string()),
});
/** What is different about one table, with everything a person needs to settle it (FR-46, FR-47). */
export const TableChange = z.strictObject({
  compared: z.int(),
  /** Wanted and gone. `match` is a new column that holds the same, in so many of a hundred rows. */
  missing: z.array(
    z.strictObject({
      name: z.string(),
      type: ColumnType,
      match: z.strictObject({ name: z.string(), share: z.int() }).nullable(),
    }),
  ),
  /** Still there, and `share` of a hundred values no longer fit. `now` is what they look like today. */
  retyped: z.array(z.strictObject({ name: z.string(), type: ColumnType, share: z.int(), now: Added })),
  added: z.array(Added),
});
export type TableChange = z.infer<typeof TableChange>;

const added = ({ name, type, writing, flag, examples }: ColumnProfile): z.infer<typeof Added> => ({
  name,
  // Nothing is known about a column that is still empty, and text can hold whatever comes
  type: type === 'empty' ? 'text' : type,
  writing,
  personal: flag !== null,
  examples: flag ? [] : examples,
});
export const noted = (columns: ColumnProfile[]): Noted[] =>
  columns.map((c) => {
    const { name, type, writing, personal } = added(c);
    return { name, type, writing: writing as Record<string, boolean>, personal };
  });
const nowCalled = (c: ColumnPlan) => c.called ?? c.name;

interface Fit {
  column: string;
  filled: number;
  misfits: number;
}
/** How well each column of a copy fitted its type. A value that did not is blank there. */
const fitsOf = (m: Pick<Manifest, 'rows' | 'columns' | 'misfits'>): Fit[] =>
  m.columns.map((c) => {
    const misfits = m.misfits.find((x) => x.column === c.name)?.count ?? 0;
    return { column: c.name, filled: m.rows - c.blank + misfits, misfits };
  });
const part = (f: Fit | undefined) => (f?.filled ? f.misfits / f.filled : 0);

/** A fifth more of the values not fitting than last time is another kind of column, and not a few mistakes (FR-46). */
export function retyped(
  now: Fit[] | Pick<Manifest, 'rows' | 'columns' | 'misfits'>,
  before: Manifest | undefined,
  accepted: string[] = [],
): string[] {
  if (!before) return [];
  const last = fitsOf(before);
  return (Array.isArray(now) ? now : fitsOf(now))
    .filter((f) => !accepted.includes(f.column))
    .filter((f) => part(f) - part(last.find((l) => l.column === f.column)) >= 0.2 && (f.misfits >= 5 || part(f) >= 0.5))
    .map((f) => f.column);
}

export function changeOf(
  columns: ColumnPlan[],
  found: Comparison,
  before: Manifest | undefined,
  accepted: string[],
): TableChange {
  const now = new Map(found.columns.map((c) => [c.name, c]));
  const known = new Set(columns.map(nowCalled));
  const others = retyped(found.fits, before, accepted);
  const share = (name: string) => Math.round(100 * part(found.fits.find((f) => f.column === name)));
  return {
    compared: found.compared,
    missing: columns
      .filter((c) => c.keep && !now.has(nowCalled(c)))
      .map(({ name, type }) => {
        const match = found.matches.find((m) => m.missing === name);
        return { name, type, match: match ? { name: match.added, share: match.share } : null };
      }),
    retyped: columns.flatMap((c) => {
      const profile = now.get(nowCalled(c));
      return c.keep && profile && others.includes(c.name)
        ? [{ name: c.name, type: c.type, share: share(c.name), now: added(profile) }]
        : [];
    }),
    added: found.columns.filter((c) => !known.has(c.name)).map(added),
  };
}

export async function readChange(
  store: Parts['store'],
  tenant: Workspace,
  source: string,
  number: number,
): Promise<TableChange> {
  const bytes = await store.readAll(tenant, { kind: 'look', of: source, number });
  return TableChange.parse(JSON.parse(bytes.toString('utf8')));
}

/** What a person decided about one table, for every column that is not what it was. */
export interface Decision {
  /** Each missing column, and what it is called now. Null when it has gone for good. */
  missing: { name: string; now: string | null }[];
  /** Each column that holds something else: read as what it looks like now, or as before with blanks. */
  retyped: { name: string; read: 'as-now' | 'as-before' }[];
  /** New columns to copy as well. */
  add: string[];
}
export interface Settled {
  columns: ColumnPlan[];
  key: string | null;
  /** Columns that may hold values which do not fit. */
  accepted: string[];
  words: string[];
}

/** The columns from now on. Every change needs an answer, and none may be answered twice. */
export function settle(
  label: string,
  before: { columns: ColumnPlan[]; key: string | null; name: string | null },
  change: TableChange,
  chosen: Decision,
): Settled {
  const again = () => wrong('changes', `Say what happened to every column of “${label}” that changed.`);
  const same = (a: string[], b: string[]) => [...a].sort().join('\n') === [...b].sort().join('\n');
  const names = (l: { name: string }[]) => l.map((x) => x.name);
  if (!same(names(change.missing), names(chosen.missing)) || !same(names(change.retyped), names(chosen.retyped)))
    throw again();
  const used = [...chosen.missing.flatMap((m) => m.now ?? []), ...chosen.add];
  if (new Set(used).size !== used.length)
    throw wrong('changes', `Two columns of “${label}” cannot both be the same new one.`);
  if (used.some((name) => !change.added.some((a) => a.name === name))) throw again();

  const words: string[] = [];
  const columns = before.columns.flatMap((c): ColumnPlan[] => {
    const gone = chosen.missing.find((m) => m.name === c.name);
    if (gone) {
      words.push(gone.now ? `“${nowCalled(c)}” is now called “${gone.now}”` : `“${c.name}” has gone`);
      if (!gone.now) return [];
      const { called: _, ...rest } = c;
      return [gone.now === c.name ? rest : { ...rest, called: gone.now }];
    }
    const other = change.retyped.find((r) => r.name === c.name);
    const read = chosen.retyped.find((r) => r.name === c.name)?.read;
    if (!other || read !== 'as-now') return [c];
    words.push(`“${c.name}” holds something else`);
    return [{ ...c, type: other.now.type, writing: other.now.writing }];
  });
  const more = include(
    columns,
    change.added.filter((a) => chosen.add.includes(a.name)),
  );
  words.push(...more.words);
  if (!more.columns.some((c) => c.keep)) throw wrong('changes', `Keep at least one column of “${label}”.`);
  const stays = more.columns.some((c) => c.keep && c.name === before.key);
  const [guess = null] = guessKeys([
    { name: before.name, columns: more.columns.map((c) => ({ ...c, unique: false })) },
  ]);
  const accepted = chosen.retyped.filter((r) => r.read === 'as-before').map((r) => r.name);
  return { columns: more.columns, key: stays ? before.key : guess, accepted, words };
}

/** With columns that were not copied so far. One may have a name here that another gave up in the source. */
export function include(columns: ColumnPlan[], more: { name: string; type: ColumnType; writing: unknown }[]) {
  const all = [...columns];
  const words = more.map(({ name, type, writing }) => {
    let free = name;
    for (let n = 2; all.some((c) => c.name === free); n++) free = `${name.slice(0, 74)}_${n}`;
    all.push({
      name: free,
      ...(free === name ? {} : { called: name }),
      type,
      writing: Writing.parse(writing),
      keep: true,
    });
    return `“${name}” added`;
  });
  return { columns: all, words };
}

/** What a shape is called in its history. */
export function inWords(words: string[]): string {
  const some = words.slice(0, 3).join('. ');
  return (words.length > 3 ? `${some}, and ${words.length - 3} more changes` : some).slice(0, 500);
}
