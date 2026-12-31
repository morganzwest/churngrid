/** Runs that no engine made, for what only reads them. */
import { newId, PUBLIC_CALLS } from '@churngrid/contract';
import { type Db, schema } from '@churngrid/db';
import type { Records } from '@churngrid/maps';
import { question } from '../../models/test/question.ts';
import type { Batches, OneScore, Retry, SingleScores } from '../src/index.ts';

const FACT = { table: null, step: null, known_from: null } as const;
const FACTS = [
  {
    ...FACT,
    key: 'column:Support Plan',
    label: 'Support plan',
    kind: 'category',
    unit: 'none',
    column: 'Support Plan',
  },
  { ...FACT, key: 'tenure', label: 'Years as a client', kind: 'number', unit: 'years', column: null },
] as const;
const HIGH = 0.25;

/** Two runs of one version, a day apart. The first `newly` of the second were not at high risk in the first. */
export async function twoRuns(db: Db, { records = 5, high = 3, newly = 2, quality = 'good' } = {}) {
  const { who, ours, add, move } = await question(db);
  const versionId = await add(quality);
  await move(versionId, 'live');
  const made = [];
  for (const day of ['2026-12-27', '2026-12-28']) {
    const id = newId('run');
    // Scores are split by month, and there is a part for this one
    const at = new Date(Date.now() - (day === '2026-12-27' ? 2000 : 1000));
    const zeros = { fingerprint: '0'.repeat(64), size: 1 };
    await db.withTenant(who, async (tx) => {
      await tx.insert(schema.runs).values({
        ...{ id, ...ours, versionId, at, why: 'schedule', person: 'system', day, copied: day, horizon: 90, high: HIGH },
        ...{
          medium: 0.1,
          records,
          highRecords: day === '2026-12-27' ? high - newly : high,
          mediumRecords: 0,
          value: 5000,
          unvalued: 0,
          startingPoint: 0.05,
        },
        ...{ facts: [...FACTS], windows: [90], results: zeros, tables: [] },
      });
      await tx.insert(schema.scores).values(
        Array.from({ length: records }, (_, n) => ({
          ...{ ...ours, runId: id, at, recordId: `C-${n}`, name: `Client ${n} Ltd`, rank: n + 1 },
          ...{
            chance: n < high && (n >= newly || day === '2026-12-28') ? 0.43216 : 0.02,
            money: 100,
            value: n === 1 ? null : 518.4 - n,
          },
          reasons: [[0, 'None', 14.216] as [number, string, number], [1, 2.5, -1.2] as [number, number, number]],
          newlyHigh: day === '2026-12-28' && n < newly,
        })),
      );
    });
    made.push(id);
  }
  return { who, goal: ours.goalId, first: made[0] ?? '', last: made[1] ?? '' };
}

/** One answer that no engine gave. */
export const ONE: OneScore = {
  ...{ id: 'scr_01JG0V7Q5M8X2B4D6F8H0K2M4P', run: null, at: new Date('2026-12-28T09:12:03.518Z') },
  ...{ record: 'C-1002', name: 'Client 2 Ltd', version: 1, tested: true, recipe: 1, day: '2026-12-28', horizon: 90 },
  ...{ chance: 0.43216, band: 'high', starting_point: 0.05, value: 518.4, took_ms: 26, warnings: [] },
  chances: [{ days: 90, chance: 0.43216 }],
  reasons: Array.from({ length: 7 }, (_, n) => ({
    ...{ fact: `column:${n}`, label: `Fact ${n}`, kind: 'number', unit: 'none', value: n, points: 10.126 - n },
  })),
};
/** Answers the same to everybody, and keeps what it was asked. */
export function standIn() {
  const asked: Parameters<SingleScores['score']>[1][] = [];
  const single = {
    score: async (_: unknown, form: (typeof asked)[number]) => {
      asked.push(form);
      return ONE;
    },
    latest: async () => ({ ...ONE, id: null, run: 'run_01JG0V7Q5M8X2B4D6F8H0K2M4P', took_ms: null }),
  } as unknown as SingleScores;
  const sent: { text: string; retry: Retry | undefined }[] = [];
  const batches = {
    send: async (_: unknown, { lines, retry }: Parameters<Batches['send']>[1]) => {
      const pieces = [];
      for await (const piece of lines) pieces.push(piece);
      // It may be asked for twice
      retry();
      sent.push({ text: Buffer.concat(pieces).toString('utf8'), retry: retry() });
      return PUBLIC_CALLS['POST /goals/{goal}/batches'].example;
    },
    read: async () => PUBLIC_CALLS['GET /goals/{goal}/batches/{batch}'].example,
  } as unknown as Batches;
  const records = {
    put: async (_: unknown, { table, id }: Parameters<Records['put']>[1]) => ({
      ...PUBLIC_CALLS['PUT /tables/{table}/records/{id}'].example,
      ...{ table, record_id: id },
    }),
  } as unknown as Records;
  return { single, asked, batches, records, sent };
}
