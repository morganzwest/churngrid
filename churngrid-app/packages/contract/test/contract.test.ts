import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  AUDIT_TYPES,
  can,
  idOf,
  newId,
  PERMISSIONS,
  Problem,
  pastAlone,
  pastOfOne,
  pounds,
  problem,
  ROLES,
  ScoreRequest,
  ScoreResult,
  WORDS,
  whoCan,
  wordsToAvoid,
} from '../src/index.ts';

const root = join(import.meta.dirname, '..', '..', '..');
const value = fc.oneof(
  fc.constant(null),
  fc.boolean(),
  fc.double({ noNaN: true, noDefaultInfinity: true }).map((n) => (Object.is(n, -0) ? 0 : n)),
  fc.string({ unit: 'binary' }),
);
const row = fc.dictionary(fc.string(), value, { maxKeys: 6, noNullPrototype: true });
const chance = fc.double({ min: 0, max: 1, noNaN: true });
const file = { url: 'https://storage.example/a', key: `${'A'.repeat(43)}=`, size: 1, headers: {} };
const table = 'tbl_01JFZ3V8M4Q6T9C2X5Y7B1N0KD';
const request = fc.record({
  bundle: fc.constant({ manifest: file, model: file, fingerprint: 'a'.repeat(64) }),
  map: fc.constant({
    main: table,
    id: 'client_id',
    name: null,
    owner: null,
    start: null,
    term: null,
    money: 'monthly_fee',
    outcome: { kind: 'date', column: 'left_on', at: null },
    columns: [{ name: 'monthly_fee', use: 'use' }],
    joins: [],
  }),
  recipe: fc.constant({ steps: [{ id: 'blanks', on: true, kind: 'blanks' }] }),
  tables: fc.constant([{ table, name: 'Clients', columns: [{ name: 'monthly_fee', type: 'number' }] }]),
  as_of: fc
    .date({ min: new Date('1900-01-01'), max: new Date('2100-01-01'), noInvalidDate: true })
    .map((d) => d.toISOString().slice(0, 10)),
  one: fc.record(
    {
      record_id: fc.string({ minLength: 1, maxLength: 40 }),
      record: row,
      related: fc.array(fc.record({ table: fc.constant(table), rows: fc.array(row, { maxLength: 3 }) }), {
        maxLength: 3,
      }),
    },
    { noNullPrototype: true },
  ),
  move: fc.array(fc.record({ fact: fc.constant('fee'), value }, { noNullPrototype: true }), { maxLength: 2 }),
});
const result = fc.record(
  {
    record_id: fc.string({ minLength: 1, maxLength: 40 }),
    probability: chance,
    starting_point: chance,
    chances: fc.record(
      { '30': chance, '60': chance, '90': chance, '180': chance },
      { requiredKeys: [], noNullPrototype: true },
    ),
    reasons: fc.array(
      fc.record(
        {
          fact: fc.constant('to_renewal'),
          label: fc.constant('Months to renewal'),
          value,
          points: fc.double({ min: -100, max: 100, noNaN: true }),
          raw: fc.double({ min: -50, max: 50, noNaN: true }),
        },
        { noNullPrototype: true },
      ),
      { maxLength: 4 },
    ),
    warnings: fc.constant([{ field: null, message: 'No related rows were sent.' }]),
  },
  { requiredKeys: ['record_id', 'probability', 'starting_point', 'reasons', 'warnings'], noNullPrototype: true },
);

describe('messages', () => {
  it('come back from Python exactly as they left', async () => {
    const sent = [
      ...(await fc.sample(request, { numRuns: 300 })).map((body) => ['ScoreRequest', body] as const),
      ...(await fc.sample(result, { numRuns: 300 })).map((body) => ['ScoreResult', body] as const),
    ].map(
      ([name, body]) =>
        [name, (name === 'ScoreRequest' ? ScoreRequest : ScoreResult).parse(JSON.parse(JSON.stringify(body)))] as const,
    );
    const python = spawnSync(
      process.execPath,
      [
        join(root, 'scripts/uv.mjs'),
        'run',
        '--project',
        join(root, 'python/contract'),
        'python',
        '-m',
        'churngrid_contract.echo',
      ],
      {
        input: sent.map(([name, body]) => `${name} ${JSON.stringify(body)}`).join('\n'),
        encoding: 'utf8',
        maxBuffer: 1 << 28,
      },
    );
    expect(python.status, python.stderr).toBe(0);
    const back = python.stdout.trimEnd().split('\n');
    expect(back).toHaveLength(sent.length);
    for (const [i, [name, body]] of sent.entries()) {
      const again = (name === 'ScoreRequest' ? ScoreRequest : ScoreResult).parse(JSON.parse(back[i] ?? ''));
      expect(again).toEqual(body);
    }
  });

  it('are described by the generated schema', async () => {
    const ajv = new Ajv2020({ strict: false });
    (addFormats as unknown as (a: Ajv2020) => void)(ajv);
    const schema = JSON.parse(readFileSync(join(root, 'packages/contract/generated/contract.schema.json'), 'utf8'));
    ajv.addSchema(schema, 'contract');
    const check = (name: string, body: unknown) => ajv.validate({ $ref: `contract#/$defs/${name}` }, body);
    for (const body of await fc.sample(request, { numRuns: 100 })) expect(check('ScoreRequest', body)).toBe(true);
    for (const body of await fc.sample(result, { numRuns: 100 })) expect(check('ScoreResult', body)).toBe(true);
    expect(
      check('ScoreResult', { record_id: 'C-1', probability: 2, starting_point: 0, reasons: [], warnings: [] }),
    ).toBe(false);
  });

  it('refuse fields they do not know', () => {
    const good = { record_id: 'C-1', probability: 0.1, starting_point: 0.1, reasons: [], warnings: [] };
    expect(ScoreResult.safeParse(good).success).toBe(true);
    expect(ScoreResult.safeParse({ ...good, model: 'x' }).success).toBe(false);
  });
});

describe('permissions', () => {
  // Written out again on purpose, from section 5.2 of the plan, so that a slip in either place is noticed
  const matrix: Record<string, string> = {
    read: '11111',
    act: '11110',
    build: '11100',
    promote: '11100',
    config: '11000',
    keys: '11000',
    team: '11000',
    audit: '11100',
    privacy: '11000',
    workspace: '11000',
    destroy: '10000',
    installation: '10000',
  };
  it('match the matrix in the plan', () => {
    expect(Object.keys(PERMISSIONS).sort()).toEqual(Object.keys(matrix).sort());
    for (const permission of Object.keys(PERMISSIONS) as (keyof typeof PERMISSIONS)[])
      expect(ROLES.map((role) => (can(role, permission) ? 1 : 0)).join(''), permission).toBe(matrix[permission]);
  });
  it('can say who is allowed', () => {
    expect(whoCan('destroy')).toBe('Owners can do this.');
    expect(whoCan('promote')).toBe('Owners, Admins and Analysts can do this.');
  });
});

describe('ids, problems and words', () => {
  it('make IDs that are typed, ordered and never repeat', () => {
    const made = Array.from({ length: 2000 }, () => newId('modelVersion'));
    expect(new Set(made).size).toBe(2000);
    for (const id of made) expect(idOf('modelVersion').safeParse(id).success).toBe(true);
    expect(idOf('workspace').safeParse(made[0]).success).toBe(false);
    expect(newId('run', 1_000) < newId('run', 2_000)).toBe(true);
  });
  it('give every error one shape', () => {
    const p = problem('the-record-has-problems', 'Fix the fields listed and send it again.', [
      { field: 'monthly_fee', message: 'Enter a number.' },
    ]);
    expect(Problem.parse(p).status).toBe(422);
  });
  it('put a minus before the pound sign', () => {
    expect([-670, -2.5, 0, 1200].map(pounds)).toEqual(['-£670', '-£2.5', '£0', '£1,200']);
  });
  it('say what happened to one, to several and by itself', () => {
    expect(['left', 'were lost'].map((past) => [pastOfOne(past), pastAlone(past)])).toEqual([
      ['left', 'Left'],
      ['was lost', 'Lost'],
    ]);
  });
  it('do not use words the plan avoids', () => {
    const shown = [...Object.values(WORDS), ...Object.values(PERMISSIONS).map((p) => p.allows)];
    expect(shown.flatMap(wordsToAvoid)).toEqual([]);
    expect(wordsToAvoid('Features used at inference')).toEqual(['Features', 'inference']);
    expect(new Set(AUDIT_TYPES).size).toBe(AUDIT_TYPES.length);
  });
});
