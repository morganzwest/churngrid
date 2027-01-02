import { createHash, randomBytes } from 'node:crypto';
import { Fault, KEY_PERMISSIONS, type KeyDays, type KeyPermission, newId } from '@churngrid/contract';
import {
  and,
  type Db,
  desc,
  eq,
  gt,
  isClosed,
  isNull,
  schema,
  sql,
  type Tenant,
  type Tx,
  wentBack,
} from '@churngrid/db';
import { isRange, within } from '@churngrid/egress';
import { append } from '@churngrid/ledger';

const { apiKeys, workspaces } = schema;
type Row = typeof apiKeys.$inferSelect;
type Workspace = Required<Tenant>;
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const START = 12;
/** A replaced key goes on for this long, so that nothing stops while a system is given the new one (FR-127). */
const OVERLAP = DAY;
/** How long one that has stopped stays in the list. The row stays after that, for its name in the audit trail. */
const SHOWN = 30 * DAY;

export interface KeyForm {
  name: string;
  can: KeyPermission[];
  days: KeyDays;
  addresses: string[];
}
export type KeyStatus = 'active' | 'replaced' | 'expired' | 'revoked';
/** One key as the console lists it. The key itself is not here, because nobody has it. */
export interface KeyRow extends KeyForm {
  id: string;
  start: string;
  status: KeyStatus;
  /** Who made it. */
  person: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
}
/** The whole key. It is shown once and kept nowhere (FR-125). */
export interface NewKey {
  id: string;
  key: string;
  name: string;
}
/** A key that was let in: whose it is, and what it may do. */
export interface Entered {
  tenant: Workspace;
  id: string;
  name: string;
  workspace: string;
  can: KeyPermission[];
  expiresAt: Date;
}

/** Its fingerprint, or undefined if it cannot be a key at all. */
export const printOf = (key: string) =>
  /^cg_[\w-]{43}$/.test(key) ? createHash('sha256').update(key).digest() : undefined;
const wrong = (errors: { field: string; message: string }[]) =>
  new Fault('the-form-has-problems', 'Some of this needs changing.', { errors });
const gone = () => new Fault('not-found', 'There is nothing at this address.');
export const badKey = () =>
  new Fault(
    'bad-key',
    'The key is missing or wrong, or it has expired or was revoked. Send a working key in the header “Authorization: Bearer”, or ask an Owner or Admin for a new one.',
  );

const statusOf = (row: Pick<Row, 'revokedAt' | 'expiresAt' | 'replacedAt'>): KeyStatus => {
  if (row.revokedAt) return 'revoked';
  if (row.expiresAt <= new Date()) return 'expired';
  return row.replacedAt ? 'replaced' : 'active';
};
/** Why a key was refused, for the trail. */
const REASONS = {
  expired: 'it has expired',
  revoked: 'it was revoked',
  address: 'it may not be used from this address',
  permission: 'it does not have the permission',
};

/** API keys (13.2 in the plan). Another system brings one with every request, and each works in one workspace. */
export class Keys {
  readonly #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  async list(tenant: Workspace): Promise<{ keys: KeyRow[] }> {
    const since = new Date(Date.now() - SHOWN);
    const rows = await this.#db.withTenant(tenant, (tx) =>
      tx
        .select()
        .from(apiKeys)
        .where(and(gt(apiKeys.expiresAt, since), sql`coalesce(${apiKeys.revokedAt}, now()) > ${since.toISOString()}`))
        .orderBy(desc(apiKeys.createdAt)),
    );
    return {
      keys: rows.map((row) => {
        const { id, name, start, can, days, addresses, person, createdAt, expiresAt, usedAt } = row;
        const status = statusOf(row);
        return { id, name, start, can, days, addresses, person, createdAt, expiresAt, usedAt, status };
      }),
    };
  }

  async make(tenant: Workspace, form: KeyForm): Promise<NewKey> {
    const name = form.name.trim();
    const can = [...new Set(form.can)];
    const { days } = form;
    const addresses = [...new Set(form.addresses.map((a) => a.trim()).filter(Boolean))];
    const errors = [];
    if (!name) errors.push({ field: 'name', message: 'Enter a name.' });
    if (name.length > 80) errors.push({ field: 'name', message: 'Use at most 80 characters.' });
    if (can.length === 0) errors.push({ field: 'can', message: 'Choose at least one.' });
    const not = addresses.find((a) => !isRange(a));
    if (not !== undefined)
      errors.push({
        field: 'addresses',
        message: `“${not.slice(0, 60)}” is not an address. Use one such as 203.0.113.7, or a range such as 203.0.113.0/24.`,
      });
    if (addresses.length > 50) errors.push({ field: 'addresses', message: 'Use at most 50. A range counts as one.' });
    if (errors.length) throw wrong(errors);
    return this.#db.withTenant(tenant, async (tx) => {
      // One at a time, or two of the same name could both find it free. A full lock would also hold up everything else
      // that adds to the workspace, and could end in a deadlock with it
      await tx.select().from(workspaces).where(eq(workspaces.id, tenant.workspaceId)).for('no key update');
      const [same] = await tx
        .select({ id: apiKeys.id })
        .from(apiKeys)
        .where(
          and(
            eq(sql`lower(${apiKeys.name})`, name.toLowerCase()),
            gt(apiKeys.expiresAt, sql`now()`),
            isNull(apiKeys.replacedAt),
            isNull(apiKeys.revokedAt),
          ),
        );
      if (same)
        throw wrong([
          { field: 'name', message: 'Another active key has this name. Choose another name, or replace that key.' },
        ]);
      const made = await this.#add(tx, tenant, { name, addresses, days, can });
      // How many and not which, because the trail is for good and one may be where somebody lives
      const detail = { can, days, addresses: addresses.length };
      await append(tx, tenant, { type: 'key.created', text: 'API key created', ref: made.id, detail });
      return made;
    });
  }

  /** A new key that may do the same. The old one goes on working for a day. */
  async replace(tenant: Workspace, id: string): Promise<NewKey> {
    return this.#db.withTenant(tenant, async (tx) => {
      const old = await this.#one(tx, id);
      if (statusOf(old) !== 'active') throw new Fault('not-allowed', 'Only an active key can be replaced.');
      const expiresAt = new Date(Math.min(old.expiresAt.getTime(), Date.now() + OVERLAP));
      await tx.update(apiKeys).set({ replacedAt: new Date(), expiresAt }).where(eq(apiKeys.id, id));
      const made = await this.#add(tx, tenant, old);
      await append(tx, tenant, {
        type: 'key.replaced',
        text: 'API key replaced',
        ref: made.id,
        detail: { before: id, beforeWorksUntil: expiresAt.toISOString() },
      });
      return made;
    });
  }

  /** Stops it at once. Every request reads the row again, so there is nothing else to tell. */
  async revoke(tenant: Workspace, id: string): Promise<void> {
    await this.#db.withTenant(tenant, async (tx) => {
      const { revokedAt } = await this.#one(tx, id);
      if (revokedAt) return;
      await tx.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, id));
      await append(tx, tenant, { type: 'key.revoked', text: 'API key revoked', ref: id });
    });
  }

  /** Lets a request in, or throws. The answer to a wrong key and to one that has stopped is the same. */
  async enter(key: string, address: string | null): Promise<Entered> {
    const print = printOf(key);
    if (!print) throw badKey();
    const [found] = await this.#db.withoutTenant((tx) =>
      tx.execute<{ id: string; org_id: string; workspace_id: string }>(
        sql`select * from churngrid.api_key_of(${print})`,
      ),
    );
    if (!found) throw badKey();
    const { id, org_id: orgId, workspace_id: workspaceId } = found;
    const tenant: Workspace = { orgId, workspaceId, actor: { kind: 'key', id, route: 'API', address } };
    // The refusal is written down here and thrown outside, because a throw would undo what was written
    const entered = await this.#db.withTenant(tenant, async (tx): Promise<Entered | Fault> => {
      const [row] = await tx
        .select({ key: apiKeys, workspace: workspaces.name })
        .from(apiKeys)
        .innerJoin(workspaces, eq(workspaces.id, apiKeys.workspaceId))
        .where(eq(apiKeys.id, id));
      if (!row) return badKey();
      const { name, can, addresses, expiresAt, usedAt } = row.key;
      const status = statusOf(row.key);
      if (status === 'expired' || status === 'revoked') {
        await refused(tx, tenant, id, status);
        return badKey();
      }
      if (addresses.length && !within(address, addresses)) {
        await refused(tx, tenant, id, 'address');
        return new Fault(
          'not-allowed',
          address
            ? `This key may not be used from ${address}. Ask an Owner or Admin for a key that may.`
            : 'This key may only be used from certain addresses, and yours could not be seen.',
        );
      }
      if (await isClosed(tx))
        return new Fault(
          'not-allowed',
          (await wentBack(tx))
            ? 'ChurnGrid went back to an earlier backup, and still finds out which keys were revoked since. Try again in a few minutes.'
            : 'This workspace is closed, because it is being deleted. An Owner can cancel that in ChurnGrid.',
        );
      // To the minute is enough, and spares a write for each request
      if (!usedAt || Date.now() - usedAt.getTime() > 60_000)
        await tx.update(apiKeys).set({ usedAt: new Date() }).where(eq(apiKeys.id, id));
      return { tenant, id, name, workspace: row.workspace, can, expiresAt };
    });
    if (entered instanceof Fault) throw entered;
    return entered;
  }

  /** Throws unless this key was given the permission. */
  async needs({ tenant, id, can }: Entered, permission: KeyPermission): Promise<void> {
    if (can.includes(permission)) return;
    await this.#db.withTenant(tenant, (tx) => refused(tx, tenant, id, 'permission'));
    throw new Fault(
      'not-allowed',
      `This key may not do “${KEY_PERMISSIONS[permission]}” (${permission}). Ask an Owner or Admin for a key that may.`,
    );
  }

  async #add(tx: Tx, tenant: Workspace, like: KeyForm): Promise<NewKey> {
    const key = `cg_${randomBytes(32).toString('base64url')}`;
    const { name, can, days, addresses } = like;
    const id = newId('apiKey');
    await tx.insert(apiKeys).values({
      id,
      orgId: tenant.orgId,
      workspaceId: tenant.workspaceId,
      person: tenant.actor.id,
      name,
      can,
      days,
      addresses,
      start: key.slice(0, START),
      hash: createHash('sha256').update(key).digest(),
      expiresAt: new Date(Date.now() + days * DAY),
    });
    return { id, key, name };
  }
  async #one(tx: Tx, id: string): Promise<Row> {
    const [row] = await tx.select().from(apiKeys).where(eq(apiKeys.id, id)).for('update');
    if (!row) throw gone();
    return row;
  }
}

/** Writes a refusal down, once an hour for each reason. */
async function refused(tx: Tx, tenant: Workspace, id: string, why: keyof typeof REASONS): Promise<void> {
  const [first] = await tx
    .update(apiKeys)
    .set({ refused: sql`${apiKeys.refused} || jsonb_build_object(${why}::text, now())` })
    .where(
      and(
        eq(apiKeys.id, id),
        sql`coalesce((${apiKeys.refused} ->> ${why})::timestamptz, '-infinity') < now() - interval '1 hour'`,
      ),
    )
    .returning({ id: apiKeys.id });
  if (first) await append(tx, tenant, { type: 'access.denied', text: `Refused an API key: ${REASONS[why]}`, ref: id });
}
