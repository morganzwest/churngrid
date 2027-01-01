/** Looks for words in everything that a workspace has: every table of the database, and every file, opened and unpacked. */
import { zstdDecompressSync } from 'node:zlib';
import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import { type Item, NoSuchFile } from '@churngrid/storage';
import { parquetMetadata, parquetReadObjects } from 'hyparquet';
import { readPdf } from '../../reports/test/plain/read.ts';
import type { Started, Workspace } from '../../sources/test/start.ts';

function itemOf(path: string): Item {
  const [kind = '', id = '', third = '', last = ''] = path.split('/');
  const number = Number(/\d+/.exec(kind === 'snapshots' ? last : third)?.[0]);
  const table = /^rows-(.*)\.parquet$/.exec(third)?.[1];
  const found: Record<string, Item> = {
    snapshots:
      last === 'manifest.json'
        ? { kind: 'manifest', snapshot: id, table: third }
        : { kind: 'snapshot', snapshot: id, table: third, part: number },
    datasets: { kind: 'dataset', dataset: id },
    models: { kind: 'model', version: id, file: third.replace('.json', '') as 'model' },
    runs: { kind: 'run', run: id, ...(table ? { table } : {}) },
    batches: { kind: 'batch', batch: id, file: third as 'scores.csv' },
    reports: { kind: 'report', report: id, file: third as 'report.json' },
    uploads: { kind: 'upload', upload: id },
    looks: { kind: 'look', of: id, number },
    names: { kind: 'names', job: id, number },
    exports: { kind: 'export', request: id.replace('.json', '') },
  };
  const item = found[kind];
  if (!item) throw new Error(`Nobody knows ${path}`);
  return item;
}
/** The text of a file, whatever it is. */
async function opened({ store }: Started, who: Workspace, path: string): Promise<string> {
  const bytes = await store.readAll(who, itemOf(path));
  if (path.endsWith('.pdf')) return (await readPdf(bytes)).text;
  if (bytes.subarray(0, 4).toString() !== 'PAR1') return bytes.toString('utf8');
  const file = Uint8Array.from(bytes).buffer;
  const metadata = parquetMetadata(file);
  const rows = await parquetReadObjects({
    file,
    metadata,
    compressors: { ZSTD: (input) => Uint8Array.from(zstdDecompressSync(input)) },
  });
  return said([rows, metadata]);
}
const said = (what: unknown) =>
  JSON.stringify(what, (_, value) => (typeof value === 'bigint' ? String(value) : value)) ?? '';

async function files({ s3, bucket: Bucket }: Started, Prefix: string): Promise<string[]> {
  const paths: string[] = [];
  for (let StartAfter: string | undefined; ; ) {
    const page = await s3.send(new ListObjectsV2Command({ Bucket, Prefix, ...(StartAfter ? { StartAfter } : {}) }));
    StartAfter = page.Contents?.at(-1)?.Key;
    if (!StartAfter) return paths;
    paths.push(...(page.Contents ?? []).flatMap((o) => o.Key ?? []));
  }
}

export async function places(s: Started, who: Workspace, words: string[]): Promise<string[]> {
  const has = (text: string) => words.some((w) => text.toLowerCase().includes(w.toLowerCase()));
  const found = await s.t.asAdmin(async (admin) => {
    const tables = await admin`
      select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'churngrid' and c.relkind in ('r', 'p') and not c.relispartition order by 1`;
    const out: string[] = [];
    for (const { name } of tables) {
      const rows = await admin`select to_jsonb(t)::text as text from churngrid.${admin(name)} t`;
      if (rows.some((r) => has(r.text))) out.push(name);
    }
    return out;
  });
  const folder = `org/${who.orgId}/ws/${who.workspaceId}/`;
  const paths = (await files(s, folder)).map((path) => path.slice(folder.length));
  for (const path of paths) {
    // A job that has ended takes its files with it, also since they were listed
    const text = await opened(s, who, path).catch((error) => {
      if (error instanceof NoSuchFile) return '';
      throw error;
    });
    if (has(text)) found.push(path);
  }
  return found;
}
