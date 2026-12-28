import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { newId } from '@churngrid/contract';
import { and, type Db, desc, eq, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import type { KeyProvider } from './provider.ts';

export * from './provider.ts';
export { type AwsCredentials, signAws } from './sign-aws.ts';
export { azureToken, googleToken } from './tokens.ts';

/** What a sealed value may be for. One sealed for a database password will not open as a webhook secret. */
export type Purpose =
  | 'source.credential'
  | 'webhook.secret'
  | 'webhook.address'
  | 'hubspot.token'
  | 'connection.key'
  | 'privacy.blocked'
  | 'sso.secret'
  | 'authenticator.key';

/** Deliberately says nothing about why. The reason would only help somebody trying things. */
export class CannotOpen extends Error {
  override readonly name = 'CannotOpen';
  constructor() {
    super('This value cannot be opened');
  }
}

const KEEP = 5 * 60_000;
const MOST_KEPT = 500;
const contextOf = (orgId: string, version: number) => JSON.stringify(['churngrid/data-key/v1', orgId, version]);
const about = (tenant: Tenant, purpose: Purpose, id: string) =>
  Buffer.from(JSON.stringify(['churngrid/sealed/v1', tenant.orgId, tenant.workspaceId ?? null, purpose, id]));

const markOf = (key: Uint8Array, text: string) =>
  createHmac('sha256', new Uint8Array(hkdfSync('sha256', key, '', 'churngrid/mark/v1', 32)))
    .update(text)
    .digest();

export class Vault {
  readonly #now: KeyProvider;
  readonly #providers: Map<string, KeyProvider>;
  readonly #keys = new Map<string, { key: Uint8Array; until: number }>();

  /** `earlier` holds the providers that wrapped older keys, while they are being moved to the new one. */
  constructor(provider: KeyProvider, earlier: KeyProvider[] = []) {
    this.#now = provider;
    this.#providers = new Map([...earlier, provider].map((p) => [p.name, p]));
  }

  /** Encrypts a credential and gives back an ID. Settings hold the ID and never the credential. */
  async seal(tx: Tx, tenant: Tenant, purpose: Purpose, text: string): Promise<string> {
    const { key, version } = await this.#current(tx, tenant.orgId);
    const id = newId('sealedValue');
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(about(tenant, purpose, id));
    const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    await tx.insert(schema.sealedValues).values({
      id,
      orgId: tenant.orgId,
      workspaceId: tenant.workspaceId ?? null,
      purpose,
      keyVersion: version,
      nonce,
      tag: cipher.getAuthTag(),
      ciphertext,
    });
    return id;
  }

  async open(tx: Tx, tenant: Tenant, purpose: Purpose, id: string): Promise<string> {
    const [row] = await tx.select().from(schema.sealedValues).where(eq(schema.sealedValues.id, id));
    if (!row || row.purpose !== purpose) throw new CannotOpen();
    const key = await this.#key(tx, tenant.orgId, row.keyVersion);
    try {
      const open = createDecipheriv('aes-256-gcm', key, row.nonce, { authTagLength: 16 });
      open.setAAD(about(tenant, purpose, id)).setAuthTag(row.tag);
      return Buffer.concat([open.update(row.ciphertext), open.final()]).toString('utf8');
    } catch {
      throw new CannotOpen();
    }
  }

  async discard(tx: Tx, id: string): Promise<void> {
    await tx.delete(schema.sealedValues).where(eq(schema.sealedValues.id, id));
  }

  /** The version that new files are encrypted with. */
  async currentVersion(tx: Tx, orgId: string): Promise<number> {
    return (await this.#current(tx, orgId)).version;
  }

  /**
   * A key for one file and no other. It can be given to a job, which then can open that file
   * and nothing else. The organisation's own key never leaves this package.
   */
  async fileKey(tx: Tx, orgId: string, version: number, path: string, salt: Uint8Array): Promise<Uint8Array> {
    if (salt.length !== 32) throw new CannotOpen();
    const key = await this.#key(tx, orgId, version);
    return new Uint8Array(hkdfSync('sha256', key, salt, `churngrid/file/v1\0${version}\0${path}`, 32));
  }

  /** Shows that ChurnGrid itself wrote this down, and not somebody who can only write to the database. */
  async mark(tx: Tx, orgId: string, text: string): Promise<{ version: number; mark: Buffer }> {
    const { key, version } = await this.#current(tx, orgId);
    return { version, mark: markOf(key, text) };
  }
  async isMarked(tx: Tx, orgId: string, text: string, by: { version: number; mark: Uint8Array }): Promise<boolean> {
    const made = markOf(await this.#key(tx, orgId, by.version), text);
    return made.length === by.mark.length && timingSafeEqual(made, by.mark);
  }

  /** Makes a new data key for whatever is sealed from now on. Older values still open with theirs. */
  async renew(tx: Tx, tenant: Tenant): Promise<number> {
    const { version } = await this.#current(tx, tenant.orgId);
    await this.#make(tx, tenant.orgId, version + 1);
    await append(tx, tenant, { type: 'security.changed', text: `Made encryption key ${version + 1}` });
    return version + 1;
  }

  /** Every file and credential of this organisation can never be read again, in backups of the files included. */
  async destroy(tx: Tx, tenant: Tenant): Promise<void> {
    await tx
      .update(schema.orgKeys)
      .set({ wrapped: null, destroyedAt: sql`now()` })
      .where(and(eq(schema.orgKeys.orgId, tenant.orgId), sql`${schema.orgKeys.destroyedAt} is null`));
    await append(tx, tenant, { type: 'security.changed', text: 'Destroyed the encryption keys' });
  }

  /** After the installation's key changes: wraps every data key again. No contents are touched (SEC-10). */
  async wrapAgain(db: Db): Promise<number> {
    const rows = await db.withoutTenant((tx) =>
      tx.execute<{ org_id: string; version: number }>(
        sql`select org_id, version from churngrid.org_keys_not_under(${this.#now.name})`,
      ),
    );
    for (const { org_id: orgId, version } of rows) {
      const tenant: Tenant = { orgId, actor: { kind: 'system', id: 'vault', route: 'Schedule', address: null } };
      await db.withTenant(tenant, async (tx) => {
        const key = await this.#key(tx, orgId, version);
        await tx
          .update(schema.orgKeys)
          .set({ wrapped: await this.#now.wrap(key, contextOf(orgId, version)), wrappedBy: this.#now.name })
          .where(and(eq(schema.orgKeys.orgId, orgId), eq(schema.orgKeys.version, version)));
        await append(tx, tenant, {
          type: 'security.changed',
          text: `Wrapped encryption key ${version} with the installation's new key. No contents were touched`,
        });
      });
    }
    return rows.length;
  }

  async #current(tx: Tx, orgId: string): Promise<{ key: Uint8Array; version: number }> {
    const newest = async () =>
      (
        await tx
          .select({ version: schema.orgKeys.version, destroyedAt: schema.orgKeys.destroyedAt })
          .from(schema.orgKeys)
          .where(eq(schema.orgKeys.orgId, orgId))
          .orderBy(desc(schema.orgKeys.version))
          .limit(1)
      )[0];
    let row = await newest();
    if (!row) {
      await this.#make(tx, orgId, 1);
      row = await newest();
    }
    if (!row || row.destroyedAt) throw new CannotOpen();
    return { key: await this.#key(tx, orgId, row.version), version: row.version };
  }

  async #make(tx: Tx, orgId: string, version: number): Promise<void> {
    const wrapped = await this.#now.wrap(randomBytes(32), contextOf(orgId, version));
    // Two requests may both be the first. One key wins and both then use it
    await tx
      .insert(schema.orgKeys)
      .values({ orgId, version, wrapped, wrappedBy: this.#now.name })
      .onConflictDoNothing();
  }

  async #key(tx: Tx, orgId: string, version: number): Promise<Uint8Array> {
    const [row] = await tx
      .select()
      .from(schema.orgKeys)
      .where(and(eq(schema.orgKeys.orgId, orgId), eq(schema.orgKeys.version, version)));
    const provider = row && this.#providers.get(row.wrappedBy);
    if (!row?.wrapped || !provider) throw new CannotOpen();
    // Remembered by the saved row itself. A key whose transaction was undone, or that was destroyed, is never found
    const context = contextOf(orgId, version);
    const name = createHash('sha256')
      .update(row.wrappedBy)
      .update('\0')
      .update(context)
      .update(row.wrapped)
      .digest('hex');
    const kept = this.#keys.get(name);
    if (kept && kept.until > Date.now()) return kept.key;
    const key = await provider.unwrap(row.wrapped, context);
    if (key.length !== 32) throw new CannotOpen();
    if (this.#keys.size >= MOST_KEPT) this.#keys.delete(this.#keys.keys().next().value as string);
    this.#keys.set(name, { key, until: Date.now() + KEEP });
    return key;
  }
}
