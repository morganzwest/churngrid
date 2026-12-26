import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Db, sql } from '@churngrid/db';

/** The newest fingerprint of one chain. It holds no text and no names. */
export interface Head {
  chain: string;
  seq: number;
  hash: string;
}

/**
 * Somewhere the database cannot reach and nobody can change until it expires (FR-110).
 * Production uses locked object storage, which arrives with the storage package.
 */
export interface AnchorStore {
  write(at: Date, heads: Head[]): Promise<void>;
  read(): Promise<{ at: Date; heads: Head[] }[]>;
}

/** For one machine and for tests. A file is never overwritten, but whoever controls the disk could still delete one. */
export class FileAnchors implements AnchorStore {
  readonly #folder: string;
  constructor(folder: string) {
    this.#folder = folder;
  }
  async write(at: Date, heads: Head[]): Promise<void> {
    await mkdir(this.#folder, { recursive: true });
    await writeFile(
      join(this.#folder, `${at.toISOString().replaceAll(':', '-')}.json`),
      `${JSON.stringify({ at, heads })}\n`,
      { flag: 'wx' },
    );
  }
  async read(): Promise<{ at: Date; heads: Head[] }[]> {
    const files = (await readdir(this.#folder).catch(() => [])).filter((f) => f.endsWith('.json')).sort();
    return Promise.all(
      files.map(async (f) => {
        const { at, heads } = JSON.parse(await readFile(join(this.#folder, f), 'utf8'));
        return { at: new Date(at), heads };
      }),
    );
  }
}

/** Run every hour by the worker. */
export async function anchorAll(db: Db, store: AnchorStore, now = new Date()): Promise<number> {
  const rows = await db.withoutTenant((tx) =>
    tx.execute<{ chain: string; seq: string; hash: string }>(
      sql`select chain, seq, encode(hash, 'hex') as hash from churngrid.ledger_heads()`,
    ),
  );
  const heads = rows.map((r) => ({ chain: r.chain, seq: Number(r.seq), hash: r.hash }));
  await store.write(now, heads);
  return heads.length;
}

/**
 * Finds a chain that was rewritten from the start, which checking the chain alone cannot see.
 * Returns the first anchored entry that is gone or has another fingerprint.
 */
export async function compareWithAnchors(
  db: Db,
  tenant: Parameters<Db['withTenant']>[0],
  store: AnchorStore,
): Promise<Head | null> {
  const chain = tenant.workspaceId ?? tenant.orgId;
  const anchored = (await store.read()).flatMap((a) => a.heads.filter((h) => h.chain === chain));
  if (anchored.length === 0) return null;
  const now = await db.withTenant(tenant, (tx) =>
    tx.execute<{ seq: string; hash: string }>(
      sql`select seq, encode(hash, 'hex') as hash from churngrid.ledger_entries where seq = any(${sql.param(anchored.map((a) => a.seq))}::bigint[])`,
    ),
  );
  const found = new Map(now.map((r) => [Number(r.seq), r.hash]));
  return anchored.sort((a, b) => a.seq - b.seq).find((a) => found.get(a.seq) !== a.hash) ?? null;
}
