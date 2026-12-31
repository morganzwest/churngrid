import { ColumnStats, Fingerprint, idOf } from '@churngrid/contract';
import type { Store } from '@churngrid/storage';
import { z } from 'zod';
import type { Place } from './copies.ts';
import type { Workspace } from './parts.ts';

const count = z.int().min(0);
/** What one table of a copy is made of. Kept beside its parts, so a copy says by itself what is in it. */
export const Manifest = z.strictObject({
  table: idOf('table'),
  key: z.string().nullable(),
  rows: count,
  columns: z.array(ColumnStats),
  no_key: count,
  skipped: count,
  shortened: count,
  // Rows of records that were erased, which the source may still have, and how many of them are only like one by their ID
  blocked: count.default(0),
  alike: count.default(0),
  misfits: z.array(z.strictObject({ column: z.string(), count: z.int().min(1) })),
  parts: z.array(z.strictObject({ snapshot: idOf('snapshot'), fingerprint: Fingerprint, rows: count })).min(1),
});
export type Manifest = z.infer<typeof Manifest>;

/** `at` is the copy that wrote it. */
export async function readManifest(store: Store, tenant: Workspace, table: string, at: string): Promise<Manifest> {
  const bytes = await store.readAll(tenant, { kind: 'manifest', snapshot: at, table });
  return Manifest.parse(JSON.parse(bytes.toString('utf8')));
}
export const placeOf = ({ table, key, parts }: Manifest): Place => ({ table, key, parts });
