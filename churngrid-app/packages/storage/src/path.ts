import { type IdKind, idOf } from '@churngrid/contract';
import type { Tenant } from '@churngrid/db';

/** Everything that is kept as a file. Nobody outside this package writes or reads a path (SEC-3). */
export type Item =
  | { kind: 'snapshot'; snapshot: string; table: string; part: number }
  /** Which parts one table of a copy is made of, some of them in earlier copies. */
  | { kind: 'manifest'; snapshot: string; table: string }
  | { kind: 'dataset'; dataset: string }
  | {
      kind: 'model';
      version: string;
      file: 'manifest' | 'model' | 'within-30' | 'within-60' | 'within-90' | 'within-180';
    }
  /** The answers of one scoring run, or with a table its rows and whose they are. */
  | { kind: 'run'; run: string; table?: string }
  /** Records that were sent together, a line of JSON for each, with their answers and those as a table for a spreadsheet. */
  | { kind: 'batch'; batch: string; file: 'records.jsonl' | 'scores.parquet' | 'scores.csv' }
  | { kind: 'report'; report: string; file: 'report.json' | 'report.pdf' }
  | { kind: 'upload'; upload: string }
  /** What was found in an upload or a database, with another after each correction, or in a table that changed. */
  | { kind: 'look'; of: string; number: number }
  /** Invoices on their way from an accounting system to the reader, one on each line. Only there while they are copied. */
  | { kind: 'invoices'; connection: string }
  /** Which records the names in a table might be. Only there while they are carried from the reader to the database. */
  | { kind: 'names'; job: string; number: number }
  /** Everything about one record, for whoever asked for it. Only there for a day. */
  | { kind: 'export'; request: string };

export const PARTS = 256;
const MODEL_FILES = ['manifest', 'model', 'within-30', 'within-60', 'within-90', 'within-180'];
const BATCH_FILES = ['records.jsonl', 'scores.parquet', 'scores.csv'];
const REPORT_FILES = ['report.json', 'report.pdf'];
const id = (kind: IdKind, value: string) => idOf(kind).parse(value);
const oneOf = (known: string[], value: string) => {
  if (!known.includes(value)) throw new Error('There is no such file');
  return value;
};

/** The folder of one workspace. An organisation without a workspace has no files of its own. */
export function folderOf(tenant: Tenant): string {
  if (tenant.workspaceId === undefined) throw new Error('Files belong to a workspace');
  return `org/${id('organisation', tenant.orgId)}/ws/${id('workspace', tenant.workspaceId)}/`;
}

/** The folder of one copy, or of one table in it. */
export const copyFolder = (tenant: Tenant, snapshot: string, table?: string) =>
  `${folderOf(tenant)}snapshots/${id('snapshot', snapshot)}/${table ? `${id('table', table)}/` : ''}`;

/** The folder of one scoring run. */
export const runFolder = (tenant: Tenant, run: string) => `${folderOf(tenant)}runs/${id('run', run)}/`;

/** The folder of records that were sent together. */
export const batchFolder = (tenant: Tenant, batch: string) => `${folderOf(tenant)}batches/${id('batch', batch)}/`;

const looked = (value: string) =>
  id(value.startsWith('cn_') ? 'connection' : value.startsWith('src_') ? 'source' : 'upload', value);
export const looksFolder = (tenant: Tenant, of: string) => `${folderOf(tenant)}looks/${looked(of)}/`;

export function pathOf(tenant: Tenant, item: Item): string {
  const folder = folderOf(tenant);
  switch (item.kind) {
    case 'snapshot': {
      if (!Number.isInteger(item.part) || item.part < 0 || item.part >= PARTS) throw new Error('There is no such part');
      const part = String(item.part).padStart(3, '0');
      return `${folder}snapshots/${id('snapshot', item.snapshot)}/${id('table', item.table)}/part-${part}.parquet`;
    }
    case 'manifest':
      return `${folder}snapshots/${id('snapshot', item.snapshot)}/${id('table', item.table)}/manifest.json`;
    case 'dataset':
      return `${folder}datasets/${id('dataset', item.dataset)}/rows.parquet`;
    case 'model':
      return `${folder}models/${id('modelVersion', item.version)}/${oneOf(MODEL_FILES, item.file)}.json`;
    case 'run':
      return `${runFolder(tenant, item.run)}${item.table ? `rows-${id('table', item.table)}` : 'scores'}.parquet`;
    case 'batch':
      return `${batchFolder(tenant, item.batch)}${oneOf(BATCH_FILES, item.file)}`;
    case 'report':
      return `${folder}reports/${id('report', item.report)}/${oneOf(REPORT_FILES, item.file)}`;
    case 'upload':
      return `${folder}uploads/${id('upload', item.upload)}`;
    case 'look':
      if (!Number.isInteger(item.number) || item.number < 1 || item.number > 1000)
        throw new Error('There is no such look');
      return `${folder}looks/${looked(item.of)}/${item.number}.json`;
    case 'invoices':
      // Beside what was found, so that it goes with it if nobody could tidy up
      return `${folder}looks/${id('connection', item.connection)}/invoices.jsonl`;
    case 'names':
      if (!Number.isInteger(item.number) || item.number < 0 || item.number > 50)
        throw new Error('There are no such names');
      return `${folder}names/${id('job', item.job)}/${item.number}.json`;
    case 'export':
      return `${folder}exports/${id('recordRequest', item.request)}.json`;
  }
}
