import { randomBytes } from 'node:crypto';
import { type Db, eq, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { tableNames } from '@churngrid/maps';
import { live } from '@churngrid/settings';
import {
  DamagedFile,
  decrypt,
  encrypt,
  HEADER,
  NOTE_KINDS,
  type NoteKind,
  type NoteName,
  type NoteShelf,
  nameOfNote,
  readHeader,
} from '@churngrid/storage';
import { CannotOpen, type Vault } from '@churngrid/vault';
import { z } from 'zod';
import type { Said } from './said.ts';
import { again, invited, list, Note, SYSTEM, type Undone } from './undone.ts';

const { notesKept, notesWaiting } = schema;
/** One after the other, in one transaction, so they have to be written well within half a minute. */
const AT_ONCE = 20;
/** Whatever writes here or compares waits for the other. */
const ALONE = sql`select pg_advisory_xact_lock(hashtextextended('churngrid:notes', 0))`;

/** The list outside knows more than the database. Nothing may go on before the two were compared. */
export class WentBack extends Error {
  override readonly name = 'WentBack';
  constructor() {
    super('The database went back to an earlier moment');
  }
}
/** Why the two cannot be compared. Somebody has to read docs/RUNNING.md, and then say to go on. */
export class CannotCompare extends Error {
  override readonly name = 'CannotCompare';
  readonly why: 'missing' | 'unreadable';
  constructor(why: 'missing' | 'unreadable') {
    super(why === 'missing' ? 'Some of the list is not there' : 'Some of the list cannot be opened');
    this.why = why;
  }
}

export interface Compared extends Undone {
  /** Whether there was anything to compare. */
  back: boolean;
  /** How many could not be read, when somebody said to go on without them. */
  unread: number;
}
export interface NotesParts {
  db: Db;
  keeper: Db;
  vault: Vault;
  shelf: NoteShelf;
  log?: (entry: { event: string } & Record<string, unknown>) => void;
}
type Listed = NoteName & { name: string };

/**
 * What a restore may not undo is written down outside the database too (issue 3): who was erased, who was shut out, and
 * what was being deleted. Only the worker writes there. After a restore it compares the two and does again whatever is
 * missing, before it does anything else.
 *
 * The database comes first: a row there says what happened, in the same transaction, and goes once it is outside. So a
 * worker that dies in between leaves either a row that is still to be written, or a note whose row is still there.
 */
export class Notes {
  readonly #o: NotesParts;
  #turn: Promise<unknown> = Promise.resolve();
  constructor(options: NotesParts) {
    this.#o = options;
  }

  /** Writes down whatever waits. Everything that had happened before this was called is outside afterwards. */
  write(): Promise<void> {
    // One at a time here as well, or those that wait for each other would hold every connection
    const mine = this.#turn.then(async () => {
      while (await this.#some());
    });
    this.#turn = mine.catch(() => {});
    return mine;
  }
  /** The oldest ones. Gives whether there can be more. */
  async #some(): Promise<boolean> {
    const { keeper, shelf } = this.#o;
    const more = await keeper.withoutTenant(async (tx) => {
      await tx.execute(ALONE);
      const { last, back } = await kept(tx);
      if (back) return undefined;
      const due = await tx.execute<{ id: string; org_id: string }>(
        sql`select id, org_id from churngrid.notes_due(${AT_ONCE})`,
      );
      if (due.length === 0) return false;
      // Written by an earlier try, which did not get to say so here
      const ahead = await shelf.after(last);
      if (ahead.length > 0) {
        const ids = await this.#known(ahead, last);
        if (!ids) {
          await tx.execute(sql`select churngrid.notes_hold()`);
          return undefined;
        }
        await shelf.setLast(last + ids.length);
        await written(tx, ids, last + ids.length);
        return true;
      }
      let number = last;
      for (const { id, org_id: org } of due) {
        const note = await this.#waiting(org, id);
        // Its workspace went a moment ago, and its row with it. The others are for the next round
        if (!note) break;
        number++;
        await this.#put(number, note);
      }
      const ids = due.slice(0, number - last).map((d) => d.id);
      if (ids.length > 0) {
        await shelf.setLast(number);
        await written(tx, ids, number);
      }
      return ids.length < due.length || due.length === AT_ONCE;
    });
    if (more === undefined) throw new WentBack();
    return more;
  }

  /** The events of these notes, if this database still has all of them waiting. Nobody has gone back then. */
  async #known(ahead: Listed[], last: number): Promise<string[] | undefined> {
    const ids: string[] = [];
    for (const [i, one] of ahead.entries()) {
      if (one.number !== last + 1 + i) return undefined;
      const id = await this.#open(one)
        .then((note) => note.id)
        .catch((error) => {
          if (error instanceof CannotCompare) return undefined;
          throw error;
        });
      if (!id || !(await this.#waiting(one.org, id))) return undefined;
      ids.push(id);
    }
    return ids;
  }

  async #waiting(org: string, id: string): Promise<Note | undefined> {
    const [row] = await this.#allWaiting(org, id);
    return row;
  }
  #allWaiting(org: string, id?: string): Promise<Note[]> {
    return this.#o.keeper.withTenant({ orgId: org, actor: SYSTEM }, async (tx) => {
      const rows = await tx
        .select({
          ...{ id: notesWaiting.id, org: notesWaiting.orgId, workspace: notesWaiting.workspaceId },
          ...{ kind: notesWaiting.kind, ref: notesWaiting.ref, body: notesWaiting.body },
          at: sql<string>`to_char(${notesWaiting.at} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        })
        .from(notesWaiting)
        .where(id === undefined ? undefined : eq(notesWaiting.id, id))
        .orderBy(notesWaiting.seq);
      return rows.map((r) => ({ ...r, kind: r.kind as NoteKind }));
    });
  }

  /** Sealed with the organisation's own key, for this very name. */
  async #put(number: number, note: Note): Promise<void> {
    const { db, vault, shelf } = this.#o;
    const { org, kind } = note;
    const name = nameOfNote({ number, at: new Date(), org, kind, request: kind === 'erasure' ? note.ref : null });
    const tenant: Tenant = { orgId: org, actor: SYSTEM };
    const body = kind === 'erasure' ? await this.#whole(note) : note.body;
    const file = await db.withTenant(tenant, async (tx) => {
      const version = await vault.currentVersion(tx, org);
      const salt = randomBytes(32);
      return { version, salt, key: await vault.fileKey(tx, org, version, pathOf(name), salt) };
    });
    const text = Buffer.from(JSON.stringify({ ...note, body }));
    await shelf.put(name, await whole(encrypt(once(text), file)));
  }
  /** With the table and the column that the ID is in, for whoever has to do it by hand one day. No names are needed. */
  #whole({ org, workspace, body }: Note): Promise<Note['body']> {
    const alike = (body.alike as Said[] | null)?.map((s) => ({ ...s, name: null })) ?? null;
    const tenant: Tenant = { orgId: org, actor: SYSTEM, ...(workspace ? { workspaceId: workspace } : {}) };
    return this.#o.db.withTenant(tenant, async (tx) => {
      const map = (await live(tx, String(body.goal), 'map'))?.body.map;
      const table = map && (await tableNames(tx)).get(map.main);
      return { ...body, alike, table: table ?? null, column: map?.id ?? null };
    });
  }

  async #open({ name, org, kind, request }: Listed): Promise<Note> {
    const { db, vault, shelf } = this.#o;
    const bytes = await shelf.get(name);
    if (!bytes) throw new CannotCompare('missing');
    try {
      const { version, salt } = readHeader(bytes.subarray(0, HEADER));
      const key = await db.withTenant({ orgId: org, actor: SYSTEM }, (tx) =>
        vault.fileKey(tx, org, version, pathOf(name), salt),
      );
      const text = await whole(decrypt(once(bytes.subarray(HEADER)), key));
      const note = Note.parse(JSON.parse(text.toString('utf8')));
      if (note.org !== org || note.kind !== kind || (request !== null && note.ref !== request)) throw new DamagedFile();
      return { ...note, kind };
    } catch (error) {
      // Anything else, such as a key service that does not answer, can be another thing in a minute
      if (unreadable(error)) throw new CannotCompare('unreadable');
      throw error;
    }
  }

  /**
   * Compares the list outside with the database, and does again what a restore has undone. Done twice, the second time
   * finds nothing. `anyway` goes on with what can be read, once somebody has said so.
   */
  async compare({ anyway } = { anyway: false }): Promise<Compared> {
    try {
      return await this.#compare(anyway);
    } catch (error) {
      // Nobody else may go on either, also where the database itself could not know that it went back
      if (error instanceof CannotCompare)
        await this.#o.keeper.withoutTenant((tx) => tx.execute(sql`select churngrid.notes_hold()`));
      throw error;
    }
  }
  async #compare(anyway: boolean): Promise<Compared> {
    const { keeper, shelf } = this.#o;
    const none: Compared = {
      ...{ back: false, unread: 0 },
      ...{ erasures: 0, members: 0, keys: 0, tokens: 0, deletions: 0 },
    };
    const { last, back } = await keeper.withoutTenant(kept);
    const [missing, highest, ahead] = [await shelf.isMissing(), await shelf.last(), await shelf.after(last)];
    if (!back && !missing && ahead.length === 0 && (highest ?? 0) <= last) {
      // Somebody has emptied the bucket. Here the database knows more, so that takes nothing away from it
      if (highest !== last && last > 0) this.#o.log?.({ event: 'notes-gone', last, found: highest ?? null });
      if (highest !== last) await shelf.setLast(last);
      return none;
    }

    // Each number that the database does not know has to be there
    const top = Math.max(last, highest ?? 0, ahead.at(-1)?.number ?? 0);
    const complete = ahead.length === top - last && ahead.every((one, i) => one.number === last + 1 + i);
    const lost = missing || !complete || (highest ?? -1) < last;
    if (lost && !anyway) throw new CannotCompare('missing');

    const organisations = await keeper.withoutTenant((tx) =>
      tx.execute<{ org_id: string }>(sql`select org_id from churngrid.organisations_all()`),
    );
    const known = new Set(organisations.map((o) => o.org_id));
    const waiting = new Map<string, Note[]>();
    for (const org of known) waiting.set(org, await this.#allWaiting(org));
    let unread = 0;
    const notes: Note[] = [];
    // One of an organisation that is not in this database says nothing about it
    for (const one of ahead.filter((a) => known.has(a.org)))
      await this.#open(one)
        .then((note) => notes.push(note))
        .catch((error) => {
          if (!(error instanceof CannotCompare) || !anyway) throw error;
          unread++;
        });
    // Written by a worker that died before it could say so here
    const settled = new Set([...waiting.values()].flat().map((w) => w.id));
    const fresh = notes.filter((note) => !settled.has(note.id));
    const ids = notes.filter((note) => settled.has(note.id)).map((note) => note.id);

    if (fresh.length > 0 && !back) await keeper.withoutTenant((tx) => tx.execute(sql`select churngrid.notes_hold()`));
    const done: Compared = { ...none, back: fresh.length > 0 || lost || unread > 0, unread };
    for (const note of newest(fresh, [...waiting.values()].flat())) {
      const kind = await again(this.#o, note).catch((error) => {
        if (!unreadable(error)) throw error;
        if (!anyway) throw new CannotCompare('unreadable');
        done.unread++;
        return undefined;
      });
      if (kind) done[kind]++;
    }
    if (back || done.back) for (const org of known) await invited(this.#o.db, org);
    if (anyway && (lost || done.unread > 0)) for (const org of known) await this.#say(org);
    await shelf.setLast(top);
    await shelf.setMissing(false);
    const ended = await keeper.withoutTenant(async (tx) => {
      await tx.execute(ALONE);
      // Another worker may still have been writing
      if ((await shelf.after(top)).length > 0) return false;
      await tx.execute(sql`select churngrid.notes_compared(${textArray(ids)}, ${top})`);
      return true;
    });
    if (!ended) throw new WentBack();
    return done;
  }

  /** Tells each organisation that the list was not whole, in its trail and on the page where its Owners decide. */
  #say(org: string): Promise<void> {
    const tenant: Tenant = { orgId: org, actor: SYSTEM };
    return this.#o.db.withTenant(tenant, async (tx) => {
      const [made] = await list(tx, tenant, { kind: 'notes', ref: org, what: 'lost' }).returning();
      if (!made) return;
      await append(tx, tenant, {
        type: 'security.changed',
        text: 'ChurnGrid went back to an earlier backup, and the list of what had happened since could not be read in full. Whoever runs it said to go on. Somebody has to check who was erased, removed or shut out since',
        ref: org,
      });
    });
  }
}

const pathOf = (name: string) => `notes/${name}`;
async function* once(bytes: Uint8Array) {
  yield bytes;
}
async function whole(parts: AsyncIterable<Buffer>): Promise<Buffer> {
  const all: Buffer[] = [];
  for await (const part of parts) all.push(part);
  return Buffer.concat(all);
}
const unreadable = (error: unknown) =>
  error instanceof CannotOpen ||
  error instanceof DamagedFile ||
  error instanceof SyntaxError ||
  error instanceof z.ZodError;
const textArray = (ids: string[]) => sql`array(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`;
const written = (tx: Tx, ids: string[], last: number) =>
  tx.execute(sql`select churngrid.notes_written(${textArray(ids)}, ${last})`);
async function kept(tx: Tx): Promise<{ last: number; back: boolean }> {
  const [row] = await tx.select({ last: notesKept.last, back: sql<boolean>`churngrid.went_back()` }).from(notesKept);
  if (!row) throw new Error('The database does not say how far the list outside has come');
  return row;
}

/**
 * The last word about each person, key, request and so on. Somebody can have been removed and let in again since, and
 * what this database itself still has to write down can be newer than all of it.
 */
function newest(fresh: Note[], waiting: Note[]): Note[] {
  const about = ({ kind, ref }: Note) => `${kind.split('-')[0]} ${ref}`;
  const last = new Map<string, { note: Note; fresh: boolean }>();
  const all = [
    ...waiting.map((note) => ({ note, fresh: false })),
    ...fresh.map((note) => ({ note, fresh: true })),
  ].sort((a, b) => (a.note.at < b.note.at ? -1 : a.note.at > b.note.at ? 1 : 0));
  for (const one of all) last.set(`${one.note.org} ${about(one.note)}`, one);
  // In the order in which it happened, so that what is listed first is done first
  return [...last.values()]
    .filter((one) => one.fresh)
    .map((one) => one.note)
    .sort((a, b) => NOTE_KINDS.indexOf(a.kind) - NOTE_KINDS.indexOf(b.kind));
}
