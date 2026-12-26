import { type IdKind, idOf } from '@churngrid/contract';
import type { Tenant } from '@churngrid/db';

/** Everything that is kept as a file. Nobody outside this package writes or reads a path (SEC-3). */
export type Item =
  | { kind: 'snapshot'; snapshot: string; table: string; part: number }
  | { kind: 'dataset'; dataset: string }
  | {
      kind: 'model';
      version: string;
      file: 'manifest' | 'model' | 'within-30' | 'within-60' | 'within-90' | 'within-180';
    }
  | { kind: 'report'; report: string; file: 'report.json' | 'report.pdf' }
  | { kind: 'upload'; upload: string };

export const PARTS = 256;
const MODEL_FILES = ['manifest', 'model', 'within-30', 'within-60', 'within-90', 'within-180'];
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

export function pathOf(tenant: Tenant, item: Item): string {
  const folder = folderOf(tenant);
  switch (item.kind) {
    case 'snapshot': {
      if (!Number.isInteger(item.part) || item.part < 0 || item.part >= PARTS) throw new Error('There is no such part');
      const part = String(item.part).padStart(3, '0');
      return `${folder}snapshots/${id('snapshot', item.snapshot)}/${id('table', item.table)}/part-${part}.parquet`;
    }
    case 'dataset':
      return `${folder}datasets/${id('dataset', item.dataset)}/rows.parquet`;
    case 'model':
      return `${folder}models/${id('modelVersion', item.version)}/${oneOf(MODEL_FILES, item.file)}.json`;
    case 'report':
      return `${folder}reports/${id('report', item.report)}/${oneOf(REPORT_FILES, item.file)}`;
    case 'upload':
      return `${folder}uploads/${id('upload', item.upload)}`;
  }
}
