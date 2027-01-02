/** Writes the JSON Schema and the Python classes. With --check it changes nothing and fails if they are stale. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  ConnectRequest,
  ConnectResult,
  TableCompareRequest,
  TableCompareResult,
  TableCopyRequest,
  TableCopyResult,
} from './src/database.ts';
import { EngineAbout, FilePass, JobClaims, JobEvent, PassageClaims } from './src/engine.ts';
import {
  AlikeRequest,
  AlikeResult,
  DatasetEraseRequest,
  DatasetEraseResult,
  EraseRequest,
  EraseResult,
  TraceRequest,
  TraceResult,
} from './src/erasing.ts';
import { MatchRequest, MatchResult, NameGuess } from './src/matching.ts';
import {
  DriftRequest,
  DriftResult,
  ForecastRequest,
  ForecastResult,
  ImpactRequest,
  ImpactResult,
  MonthRequest,
  MonthResult,
  PastRequest,
  PastResult,
  ScoreAnswer,
  ScoreManyRequest,
  ScoreManyResult,
  ScoreRequest,
  ScoreResult,
  ScoreSentRequest,
  ScoreSentResult,
  SentLine,
  TrainRequest,
  TrainResult,
} from './src/model.ts';
import {
  Checked,
  CheckRequest,
  DatasetRequest,
  DatasetResult,
  Described,
  FactsPreview,
  PreviewRequest,
  Shown,
  ShowRequest,
  SuggestRequest,
} from './src/prepare.ts';
import { Problem } from './src/problems.ts';
import {
  CompareRequest,
  CompareResult,
  CopyRequest,
  CopyResult,
  FileChoices,
  LookRequest,
  LookResult,
  RecordsRequest,
  RecordsResult,
} from './src/reading.ts';
import { Fact, OneRecord, Prepared } from './src/recipe.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const check = process.argv.includes('--check');
const all = {
  AlikeRequest,
  AlikeResult,
  Checked,
  CheckRequest,
  CompareRequest,
  CompareResult,
  ConnectRequest,
  ConnectResult,
  CopyRequest,
  CopyResult,
  DatasetEraseRequest,
  DatasetEraseResult,
  DatasetRequest,
  DatasetResult,
  Described,
  DriftRequest,
  DriftResult,
  EngineAbout,
  EraseRequest,
  EraseResult,
  Fact,
  FactsPreview,
  FileChoices,
  FilePass,
  ForecastRequest,
  ForecastResult,
  ImpactRequest,
  ImpactResult,
  JobClaims,
  JobEvent,
  LookRequest,
  LookResult,
  MatchRequest,
  MatchResult,
  NameGuess,
  OneRecord,
  PassageClaims,
  MonthRequest,
  MonthResult,
  PastRequest,
  PastResult,
  Prepared,
  PreviewRequest,
  Problem,
  RecordsRequest,
  RecordsResult,
  ScoreAnswer,
  ScoreManyRequest,
  ScoreSentRequest,
  ScoreManyResult,
  ScoreSentResult,
  SentLine,
  ScoreRequest,
  ScoreResult,
  Shown,
  ShowRequest,
  SuggestRequest,
  TableCompareRequest,
  TableCompareResult,
  TableCopyRequest,
  TableCopyResult,
  TraceRequest,
  TraceResult,
  TrainRequest,
  TrainResult,
};

/** `text or nothing` as one type with its limits. As two, each would become a class of its own in Python. */
function plain(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(plain);
  if (typeof schema !== 'object' || schema === null) return schema;
  const { anyOf, ...rest } = Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, plain(v)]));
  const [one, none, more] = Array.isArray(anyOf) ? anyOf : [];
  if (more || none?.type !== 'null' || !['string', 'integer', 'number'].includes(one?.type) || 'enum' in one)
    return anyOf ? { anyOf, ...rest } : rest;
  return { ...one, ...rest, type: [one.type, 'null'] };
}
const $defs: Record<string, unknown> = {};
for (const [name, schema] of Object.entries(all)) {
  const { $schema: _, $defs: inner, ...rest } = z.toJSONSchema(schema, { io: 'output', reused: 'inline' });
  Object.assign($defs, inner);
  // A schema with an ID is given as a reference to itself. Keep the definition, not the reference
  if (!('$ref' in rest)) $defs[name] = rest;
}
const text = JSON.stringify(
  {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'ChurnGrid contract',
    $defs: plain(Object.fromEntries(Object.entries($defs).sort(([a], [b]) => a.localeCompare(b)))),
  },
  null,
  2,
).replaceAll('#/definitions/', '#/$defs/');

const work = mkdtempSync(join(tmpdir(), 'churngrid-contract-'));
try {
  const schema = join(work, 'contract.schema.json');
  const python = join(work, 'models.py');
  writeFileSync(schema, `${text}\n`);
  const uv = (...args: string[]) =>
    execFileSync(
      process.execPath,
      [join(root, 'scripts/uv.mjs'), 'run', '--project', join(root, 'python/contract'), ...args],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
  uv(
    'datamodel-codegen',
    '--input',
    schema,
    '--input-file-type',
    'jsonschema',
    '--output',
    python,
    '--output-model-type',
    'pydantic_v2.BaseModel',
    '--target-python-version',
    '3.14',
    '--use-annotated',
    '--use-standard-collections',
    '--use-union-operator',
    '--field-constraints',
    '--disable-timestamp',
    '--base-class',
    'churngrid_contract.base.Message',
    '--extra-fields',
    'forbid',
    '--enum-field-as-literal',
    'all',
    '--collapse-root-models',
    '--formatters',
    'builtin',
    '--use-schema-description',
    '--custom-file-header',
    '# Generated from packages/contract. Do not edit: run `pnpm contract:generate`.',
  );
  uv('ruff', 'format', '--quiet', '--config', join(root, 'python/contract/pyproject.toml'), python);
  const files: [string, string][] = [
    [schema, join(root, 'packages/contract/generated/contract.schema.json')],
    [python, join(root, 'python/contract/churngrid_contract/models.py')],
  ];
  const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8').replaceAll('\r\n', '\n') : '');
  const stale = files.filter(([from, to]) => read(from) !== read(to));
  if (check && stale.length > 0) {
    console.error(`Out of date: ${stale.map(([, to]) => to).join(', ')}. Run pnpm contract:generate.`);
    process.exitCode = 1;
  }
  if (!check)
    for (const [from, to] of stale) {
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, read(from));
      console.log(`Wrote ${to}`);
    }
} finally {
  rmSync(work, { recursive: true, force: true });
}
