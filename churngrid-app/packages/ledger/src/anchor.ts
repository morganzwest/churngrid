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
 * Production uses locked object storage, from the storage package.
 */
export interface AnchorStore {
  write(at: Date, heads: Head[]): Promise<void>;
  /** Oldest first. Whole days, so a few from before `since` may be among them. */
  read(since?: Date): Promise<{ at: Date; heads: Head[] }[]>;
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
  async read(since?: Date): Promise<{ at: Date; heads: Head[] }[]> {
    const from = since?.toISOString().slice(0, 10) ?? '';
    const files = (await readdir(this.#folder).catch(() => [])).filter((f) => f.endsWith('.json') && f >= from).sort();
    return Promise.all(
      files.map(async (f) => {
        const { at, heads } = JSON.parse(await readFile(join(this.#folder, f), 'utf8'));
        return { at: new Date(at), heads };
      }),
    );
  }
}

const DAY = 24 * 60 * 60_000;
export interface Changed {
  chain: string;
  seq: number;
  /** The whole chain is gone, as it is when an organisation leaves. */
  gone: boolean;
}

/**
 * Run every hour by the worker. Each time, the chains are first compared with the copy made before, so that a chain
 * somebody rewrote is noticed within the hour. The new copy is made in any case, as evidence.
 */
export async function anchorAll(
  db: Db,
  store: AnchorStore,
  now = new Date(),
): Promise<{ chains: number; changed: Changed[] }> {
  const since = (days: number) => store.read(new Date(now.getTime() - days * DAY));
  // Usually an hour ago. Longer if the worker was stopped
  const recent = await since(1);
  const before = (recent.length ? recent : await since(31)).at(-1)?.heads ?? [];
  const result = await db.withoutTenant(async (tx) => {
    const changed = await tx.execute<{ chain: string; seq: string; gone: boolean }>(
      sql`select chain, seq, gone from churngrid.ledger_compare(${JSON.stringify(before)}::jsonb)`,
    );
    const heads = await tx.execute<{ chain: string; seq: string; hash: string }>(
      sql`select chain, seq, encode(hash, 'hex') as hash from churngrid.ledger_heads()`,
    );
    return {
      changed: changed.map((r) => ({ chain: r.chain, seq: Number(r.seq), gone: r.gone })),
      heads: heads.map((r) => ({ chain: r.chain, seq: Number(r.seq), hash: r.hash })),
    };
  });
  await store.write(now, result.heads);
  return { chains: result.heads.length, changed: result.changed };
}

/**
 * Finds a chain that was rewritten from the start, which checking the chain alone cannot see.
 * Returns the first anchored entry that is gone or has another fingerprint, or 'none' if there is no copy of this chain.
 */
export async function compareWithAnchors(
  db: Db,
  tenant: Parameters<Db['withTenant']>[0],
  store: AnchorStore,
  since?: Date,
): Promise<Head | null | 'none'> {
  const chain = tenant.workspaceId ?? tenant.orgId;
  const anchored = (await store.read(since)).flatMap((a) => a.heads.filter((h) => h.chain === chain));
  if (anchored.length === 0) return 'none';
  const now = await db.withTenant(tenant, (tx) =>
    tx.execute<{ seq: string; hash: string }>(
      sql`select seq, encode(hash, 'hex') as hash from churngrid.ledger_entries where seq = any(${sql.param(anchored.map((a) => a.seq))}::bigint[])`,
    ),
  );
  const found = new Map(now.map((r) => [Number(r.seq), r.hash]));
  return anchored.sort((a, b) => a.seq - b.seq).find((a) => found.get(a.seq) !== a.hash) ?? null;
}
