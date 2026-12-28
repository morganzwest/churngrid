import { type AuditGroup, auditGroup } from '@churngrid/contract';
import { inArray, schema, type Tenant, type Tx } from '@churngrid/db';
import { asPeople, users } from '@churngrid/db/people';
import {
  type AnchorStore,
  actors,
  append,
  beginning,
  check,
  compareWithAnchors,
  count,
  type Entry,
  read,
  type Wanted,
} from '@churngrid/ledger';
import type { Vault } from '@churngrid/vault';
import { addressOf } from '@churngrid/webhooks';
import type { Core, Place } from './core.ts';
import { DIRECTORY } from './directory.ts';

const PAGE = 25;
const LINES_AT_ONCE = 1000;
const DAY = 24 * 60 * 60_000;
const CUT = 'Its oldest entries were not cleared by ChurnGrid';
const { apiKeys, invitations, ledgerStarts, scimGroups, sources, webhooks, workspaces } = schema;
type Filter = Omit<Wanted, 'upTo'>;

/** The audit trail as people read it. An entry holds only IDs (FR-112), so the names are looked up each time. */
export class Trail {
  readonly #core: Core;
  readonly #anchors: AnchorStore | undefined;
  constructor(core: Core, anchors: AnchorStore | undefined) {
    this.#core = core;
    this.#anchors = anchors;
  }

  async read(place: Place, filter: Filter) {
    return this.#in(place, async (tx) => {
      const found = await read(tx, filter, PAGE + 1);
      return { entries: await this.#named(tx, place, found.slice(0, PAGE)), more: found.length > PAGE };
    });
  }
  /** What the IDs of people and things in this organisation stand for. */
  async names(place: Place, ids: string[]): Promise<Record<string, string>> {
    return Object.fromEntries(await this.#in(place, (tx) => this.#namesOf(tx, place, ids)));
  }
  /** For the list to choose from. */
  async people(place: Place): Promise<{ people: { id: string; name: string }[] }> {
    return this.#in(place, async (tx) => {
      const all = await actors(tx);
      const names = await this.#namesOf(
        tx,
        place,
        all.map((a) => a.id),
      );
      const people = all.map(({ id, kind }) => ({ id, name: nameOf(kind, id, names) }));
      return { people: people.sort((a, b) => a.name.localeCompare(b.name, 'en-GB')) };
    });
  }

  /**
   * Works out every fingerprint again (FR-109), and compares the chain with the copies outside the database (FR-110).
   * Two days of copies are enough here. The worker compares each new copy with the one before it.
   */
  async check(place: Place) {
    const { tenant } = place;
    const chain = await this.#in(place, async (tx) => {
      const checked = await check(tx);
      return (await this.#beginsRight(tx, tenant)) ? checked : { ...checked, ok: false, reason: CUT };
    });
    let outside: 'same' | 'changed' | 'none' | 'unreachable' = 'none';
    if (this.#anchors)
      try {
        const since = new Date(Date.now() - 2 * DAY);
        const result = await compareWithAnchors(this.#core.o.db, tenant, this.#anchors, since);
        outside = result === 'none' ? 'none' : result ? 'changed' : 'same';
      } catch {
        outside = 'unreachable';
      }
    const ok = chain.ok && outside !== 'changed';
    const text = ok
      ? `Checked the chain. All ${chain.entries} entries are intact`
      : `Checked the chain. ${chain.brokenAt ? `Entry ${chain.brokenAt} does not fit` : chain.ok ? 'It differs from the copy kept outside' : CUT}`;
    await this.#in(place, (tx) => append(tx, tenant, { type: 'audit.checked', text }));
    return { ...chain, ok, outside };
  }

  /** Its oldest entries may have been cleared, but only by ChurnGrid itself (FR-112). */
  async #beginsRight(tx: Tx, { orgId }: Tenant): Promise<boolean> {
    const [start] = await tx.select().from(ledgerStarts);
    if (!start) return true;
    const by = { version: start.keyVersion, mark: start.signature };
    return this.#core.o.vault.isMarked(tx, orgId, beginning(start.chain, start.seq, start.hash), by);
  }

  /** The same entries as JSON Lines, oldest last. Written down first, because reading matters too (FR-111). */
  async copy(place: Place, filter: Filter): Promise<ReadableStream<Uint8Array>> {
    const { tenant } = place;
    const last = await this.#in(place, async (tx) => {
      const n = await count(tx, filter);
      const { group, days } = filter;
      // What was searched for may be a name, so only that there was a search
      const detail = { entries: n, group: group ?? null, days: days ?? null, searched: Boolean(filter.search) };
      const text = `Copied ${n} audit ${n === 1 ? 'entry' : 'entries'}`;
      return (await append(tx, tenant, { type: 'audit.copied', text, detail })) - 1;
    });
    const batch = (before: number | undefined) =>
      this.#in(place, async (tx) =>
        this.#named(
          tx,
          place,
          await read(tx, { ...filter, before: before ?? filter.before, upTo: last }, LINES_AT_ONCE),
        ),
      );
    // A little at a time, so that a long trail does not fill the memory
    let before: number | undefined;
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        const rows = await batch(before);
        before = rows.at(-1)?.seq;
        if (rows.length) controller.enqueue(Buffer.from(rows.map((r) => `${JSON.stringify(r)}\n`).join('')));
        if (rows.length < LINES_AT_ONCE) controller.close();
      },
    });
  }

  async #named(tx: Tx, place: Place, rows: Entry[]) {
    const names = await this.#namesOf(
      tx,
      place,
      rows.flatMap((r) => [r.actor.id, r.ref ?? '']),
    );
    return rows.map((r) => ({
      ...r,
      group: auditGroup(r.type) as AuditGroup,
      who: nameOf(r.actor.kind, r.actor.id, names),
      about: (r.ref && names.get(r.ref)) || null,
    }));
  }
  #namesOf(tx: Tx, { tenant }: Place, ids: string[]) {
    return namesOf(this.#core.o.vault, tx, tenant, ids);
  }
  #in<T>(place: Place, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#core.o.db.withTenant(place.tenant, work);
  }
}

const nameOf = (kind: string, id: string, names: Map<string, string>) =>
  kind !== 'system' ? (names.get(id) ?? 'No longer known') : id === DIRECTORY ? 'Directory' : 'ChurnGrid';

/** Only for IDs that were read in this organisation's own trail. */
async function namesOf(vault: Vault, tx: Tx, tenant: Tenant, all: string[]): Promise<Map<string, string>> {
  const ids = (prefix: string) => [...new Set(all.filter((id) => id.startsWith(`${prefix}_`)))];
  const found = [
    ...(await asPeople(tx, () =>
      tx
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, ids('usr'))),
    )),
    ...(await tx
      .select({ id: workspaces.id, name: workspaces.name })
      .from(workspaces)
      .where(inArray(workspaces.id, ids('ws')))),
    ...(await tx
      .select({ id: invitations.id, name: invitations.name })
      .from(invitations)
      .where(inArray(invitations.id, ids('inv')))),
    ...(await tx
      .select({ id: sources.id, name: sources.name })
      .from(sources)
      .where(inArray(sources.id, ids('src')))),
    ...(await tx
      .select({ id: apiKeys.id, name: apiKeys.name })
      .from(apiKeys)
      .where(inArray(apiKeys.id, ids('key')))),
    ...(await tx
      .select({ id: scimGroups.id, name: scimGroups.name })
      .from(scimGroups)
      .where(inArray(scimGroups.id, ids('scg')))),
  ];
  const hooks = await tx
    .select()
    .from(webhooks)
    .where(inArray(webhooks.id, ids('wh')));
  for (const hook of hooks) {
    // The trail can be read without the keys, and then only says less
    const url = await addressOf(vault, tx, tenant, hook).catch(() => undefined);
    if (url) found.push({ id: hook.id, name: new URL(url).host });
  }
  return new Map(found.map((f) => [f.id, f.name]));
}
