import { setImmediate } from 'node:timers/promises';
import type { DataMap } from '@churngrid/contract';
import { dayOf } from '@churngrid/recipes';
import type { Copies, Workspace } from '@churngrid/sources';
import type { HealthTable, Seen } from './problems.ts';

/** Every cell of a table up to this size is looked at while somebody waits. Of a larger one only what its copy says. */
const [ROWS, CELLS] = [200_000, 4_000_000];
/** What was seen in as many tables is kept, because one page asks several times. */
const KEPT = 12;
/** A storage server that never ends its answer would otherwise keep every other look waiting. */
const PATIENCE = 120_000;

export interface Who {
  name: string;
  owner: string | null;
}
export interface Looks extends Seen {
  /** Only whoever is in one of the lists. */
  who: Map<string, Who>;
}
export interface Main extends HealthTable {
  fingerprint: string;
  place: Parameters<Copies['each']>[1];
}

function giveUp(): { signal: Promise<never>; done: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const signal = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error('Reading a table took too long')), PATIENCE);
  });
  return { signal, done: () => clearTimeout(timer) };
}

/** Reads what facts are made from out of every row of a main table. One table at a time, and the same one only once. */
export class Looking {
  readonly #copies: Copies;
  readonly #seen = new Map<string, { looks: Promise<Looks>; done: boolean }>();
  #last: Promise<unknown> = Promise.resolve();
  constructor(copies: Copies) {
    this.#copies = copies;
  }

  /** Null when it is too large. */
  async at(tenant: Workspace, main: Main, map: DataMap, columns: string[], dedupes: boolean): Promise<Looks | null> {
    const { id, name, owner, start, outcome } = map;
    const read = [...new Set([id, name, owner, start, outcome.column, ...columns])].filter((c) => c !== null);
    if (main.rows > ROWS || main.rows * read.length > CELLS) return null;
    const today = dayOf(new Date());
    const { orgId, workspaceId } = tenant;
    const roles = [id, name, owner, start, outcome.kind, outcome.column];
    const key = JSON.stringify([orgId, workspaceId, main.id, main.fingerprint, today, dedupes, roles, columns]);
    let seen = this.#seen.get(key);
    if (!seen) {
      const mine = () => {
        const { signal, done } = giveUp();
        return Promise.race([this.#look(tenant, main, map, columns, read, dedupes, today), signal]).finally(done);
      };
      const next = { looks: this.#last.then(mine, mine), done: false };
      this.#last = next.looks;
      next.looks.then(
        () => {
          next.done = true;
        },
        () => this.#seen.delete(key),
      );
      seen = next;
    }
    // The one that was asked for last is forgotten last, and none that is still on its way: it would only begin again
    this.#seen.delete(key);
    this.#seen.set(key, seen);
    for (const [old, { done }] of this.#seen) if (done && this.#seen.size > KEPT) this.#seen.delete(old);
    return seen.looks;
  }

  async #look(
    tenant: Workspace,
    main: Main,
    map: DataMap,
    columns: string[],
    read: string[],
    dedupes: boolean,
    today: string,
  ): Promise<Looks> {
    const { id, name, owner, start, outcome } = map;
    const best = new Map<string, Who & { start: string; blank: string[]; active: boolean }>();
    const repeated = new Set<string>();
    let rows = 0;
    for await (const row of this.#copies.each(tenant, main.place, read)) {
      // Nobody else would get an answer meanwhile
      if (++rows % 5000 === 0) await setImmediate();
      const key = String(row[id] ?? '');
      if (!key) continue;
      const [known, over] = [best.get(key), row[outcome.column]];
      if (known) repeated.add(key);
      const began = String((start && row[start]) ?? '');
      const blank = columns.filter((c) => row[c] === null || row[c] === '');
      // As the engine does it: who came back has a row for each time, and otherwise the most complete one says most
      const worse = known && (began < known.start || (began === known.start && blank.length >= known.blank.length));
      if (worse && dedupes) continue;
      best.set(key, {
        name: String((name && row[name]) || key),
        owner: owner && row[owner] ? String(row[owner]) : null,
        ...{ start: began, blank },
        active:
          began <= today && !(outcome.kind === 'date' ? typeof over === 'string' && over <= today : over === true),
      });
    }
    const seen: Looks = { active: 0, blank: new Map(), repeated: [...repeated], who: new Map() };
    for (const [key, { name, owner, blank, active }] of best) {
      if (repeated.has(key) || (active && blank.length > 0)) seen.who.set(key, { name, owner });
      if (!active) continue;
      seen.active += 1;
      for (const column of blank) {
        const already = seen.blank.get(column);
        if (already) already.push(key);
        else seen.blank.set(column, [key]);
      }
    }
    return seen;
  }
}
