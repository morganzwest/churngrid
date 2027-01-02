import { type CameBackItem, erasureName } from '@churngrid/contract';
import { and, asc, enterWorkspace, eq, inArray, schema, type Tx } from '@churngrid/db';
import { asPeople, sessions, users } from '@churngrid/db/people';
import { append } from '@churngrid/ledger';
import { AuthFault, type Core, codeOf, type Place } from './core.ts';
import { NOT_THROUGH } from './organisations.ts';

const { apiKeys, cameBack, memberships, organisations, scimTokens, workspaces } = schema;
type Row = typeof cameBack.$inferSelect;
export type Decision = { kind: CameBackItem['kind']; id: string; back: boolean };
const GONE = 'Somebody has decided this already. Load the page again.';
const STAYS = 'This Owner has to stay. Make someone else an Owner, or choose who keeps other access, first.';
/** What one press settles. The others need somebody to do something first. */
const AT_ONCE = ['member', 'key', 'token'];

/**
 * What a restore has brought back (issue 3). The worker shuts out whoever had been removed, suspended or revoked since.
 * What becomes of them is for an Owner to say, one by one or all at once.
 */
export class CameBack {
  readonly #core: Core;
  constructor(core: Core) {
    this.#core = core;
  }

  async list(place: Place): Promise<{ found: CameBackItem[] }> {
    return this.#in(place, async (tx) => {
      const rows = await tx
        .select()
        .from(cameBack)
        .orderBy(asc(cameBack.kind), asc(cameBack.foundAt), asc(cameBack.ref));
      const of = (kind: Row['kind']) => rows.filter((r) => r.kind === kind);
      const ids = of('member').map((r) => r.ref);
      const members = new Map(
        (await tx.select().from(memberships).where(inArray(memberships.userId, ids))).map((m) => [m.userId, m]),
      );
      const people = new Map(
        (
          await asPeople(tx, () =>
            tx
              .select({ id: users.id, name: users.name, email: users.email })
              .from(users)
              .where(inArray(users.id, [...members.keys()])),
          )
        ).map((u) => [u.id, u]),
      );
      const tokens = new Map(
        (
          await tx
            .select()
            .from(scimTokens)
            .where(
              inArray(
                scimTokens.id,
                of('token').map((r) => r.ref),
              ),
            )
        ).map((t) => [t.id, t]),
      );
      const names = new Map((await tx.select().from(workspaces)).map((w) => [w.id, w.name]));
      const keys = new Map<string, typeof apiKeys.$inferSelect>();
      for (const workspace of new Set(of('key').flatMap((r) => r.workspaceId ?? []))) {
        await enterWorkspace(tx, workspace);
        const mine = of('key').map((r) => r.ref);
        for (const key of await tx.select().from(apiKeys).where(inArray(apiKeys.id, mine))) keys.set(key.id, key);
      }
      const found = rows.flatMap((row): CameBackItem[] => {
        const { kind, ref: id, what, detail, workspaceId } = row;
        const item = {
          ...{ kind, id, what: what as CameBackItem['what'], open: false, erase: null },
          workspace: workspaceId && (names.get(workspaceId) ?? null),
        };
        if (kind === 'member') {
          const [member, user] = [members.get(id), people.get(id)];
          // Somebody has removed them since in another way
          if (!member || !user) return [];
          return [{ ...item, name: user.name, more: user.email, open: member.status === 'active' }];
        }
        if (kind === 'key') {
          const key = keys.get(id);
          return key ? [{ ...item, name: key.name, more: `${key.start}…` }] : [];
        }
        if (kind === 'token') {
          const token = tokens.get(id);
          return token ? [{ ...item, name: 'Directory token', more: `${token.prefix}…` }] : [];
        }
        if (kind === 'notes') return [{ ...item, name: 'The list was not whole', more: null }];
        const erase = detail as unknown as NonNullable<CameBackItem['erase']> & { number: number };
        const { record, same, table, column } = erase;
        return [{ ...item, name: erasureName(erase.number), more: null, erase: { record, same, table, column } }];
      });
      return { found };
    });
  }

  /** Does again all that had been done, as far as it can. Gives how many are left. */
  async apply(place: Place): Promise<{ left: number }> {
    this.#may(place);
    const rows = await this.#in(place, (tx) =>
      tx
        .select()
        .from(cameBack)
        .where(inArray(cameBack.kind, [...AT_ONCE] as Row['kind'][])),
    );
    let left = 0;
    // Each by itself, so that the last Owner does not keep the others here
    for (const { kind, ref: id } of rows)
      await this.#settle(place, { kind, id, back: false }).catch((error) => {
        if (!(error instanceof AuthFault)) throw error;
        left++;
      });
    return { left };
  }

  /** `back` lets one in again. Without it, what had been done before the restore counts. */
  async decide(place: Place, decision: Decision): Promise<void> {
    this.#may(place);
    await this.#settle(place, decision);
  }

  /** As for removing somebody from the team, and an Owner can be among them. */
  #may(place: Place): void {
    if (place.session.through) throw new AuthFault('refused', NOT_THROUGH);
    this.#core.recentlyProved(place.session);
  }

  async #settle(place: Place, { kind, id, back }: Decision): Promise<void> {
    try {
      await this.#in(place, async (tx) => {
        // As whoever changes the team or the directory does first
        await tx.select().from(organisations).for('no key update');
        const [row] = await tx
          .delete(cameBack)
          .where(and(eq(cameBack.kind, kind), eq(cameBack.ref, id)))
          .returning();
        if (!row) throw new AuthFault('refused', GONE);
        if (kind === 'member') return this.#member(tx, place, row, back);
        if (kind === 'key') return this.#key(tx, place, row, back);
        if (kind === 'token') return this.#token(tx, place, row, back);
        const text =
          kind === 'notes'
            ? 'Said that everything was checked that ChurnGrid could not know after going back to a backup'
            : `Said that ${erasureName(Number(row.detail.number))} was done by hand, after ChurnGrid went back to a backup`;
        const type = kind === 'notes' ? 'security.changed' : 'privacy.erased';
        // An erasure belongs into the trail of its workspace
        if (row.workspaceId) await enterWorkspace(tx, row.workspaceId);
        await append(tx, place.tenant, { type, text, ref: id });
      });
    } catch (error) {
      const code = codeOf(error);
      if (code === 'CG001' || code === 'CG002') throw new AuthFault('refused', STAYS);
      throw error;
    }
  }

  async #member(tx: Tx, place: Place, { ref, what }: Row, back: boolean): Promise<void> {
    const which = eq(memberships.userId, ref);
    if (back) {
      await tx.update(memberships).set({ status: 'active' }).where(which);
      const text = `Let someone in again who had been ${what} before ChurnGrid went back to a backup`;
      return void (await append(tx, place.tenant, { type: 'member.changed', text, ref }));
    }
    if (what === 'removed') await tx.delete(memberships).where(which);
    else await tx.update(memberships).set({ status: 'suspended' }).where(which);
    await asPeople(tx, () => tx.delete(sessions).where(eq(sessions.userId, ref)));
    const text = what === 'removed' ? 'Removed someone from the team again' : 'Left someone suspended';
    const type = what === 'removed' ? 'member.removed' : 'member.changed';
    await append(tx, place.tenant, { type, text: `${text}, after ChurnGrid went back to a backup`, ref });
  }

  async #key(tx: Tx, { tenant }: Place, { ref, workspaceId, detail }: Row, back: boolean): Promise<void> {
    if (!workspaceId) throw new AuthFault('refused', GONE);
    await enterWorkspace(tx, workspaceId);
    // With the days that it had before it was revoked or replaced
    if (back)
      await tx
        .update(apiKeys)
        .set({ revokedAt: null, replacedAt: null, expiresAt: new Date(String(detail.expires)) })
        .where(eq(apiKeys.id, ref));
    const text = back ? 'Opened an API key again' : 'Left an API key closed';
    await append(tx, tenant, {
      type: back ? 'key.created' : 'key.revoked',
      text: `${text}, after ChurnGrid went back to a backup`,
      ref,
    });
  }

  async #token(tx: Tx, { tenant }: Place, { ref }: Row, back: boolean): Promise<void> {
    if (back) await tx.update(scimTokens).set({ heldAt: null }).where(eq(scimTokens.id, ref));
    else await tx.delete(scimTokens).where(eq(scimTokens.id, ref));
    const text = back ? 'Opened a directory token again' : 'Removed a directory token again';
    await append(tx, tenant, { type: 'scim.changed', text: `${text}, after ChurnGrid went back to a backup`, ref });
  }

  /** Bound to the organisation, whichever workspace is open. */
  #in<T>({ tenant: { orgId, actor } }: Place, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#core.o.db.withTenant({ orgId, actor }, work);
  }
}
