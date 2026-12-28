import { Fault, type PublicAnswer } from '@churngrid/contract';
import { and, asc, type Db, desc, eq, gt, schema, sql } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { goalCalled } from '@churngrid/settings';
import type { Workspace } from '@churngrid/sources';
import { Hourly } from './hourly.ts';
import { bandOf, reason } from './words.ts';

const { modelVersions, runs, scores } = schema;
type Listed = 'GET /goals/{goal}/runs' | 'GET /goals/{goal}/runs/{run}/scores';
type Page = { limit: number; cursor?: string | undefined };

/** Runs and their scores as other systems read them, some at a time (FR-122). A name of a record is never in them. */
export class Lists {
  readonly #db: Db;
  readonly #read = new Hourly();
  constructor(o: { db: Db }) {
    this.#db = o.db;
  }

  async runs(tenant: Workspace, form: { goal: string } & Page): Promise<PublicAnswer<Listed & `${string}/runs`>> {
    return this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goalCalled(tx, form.goal);
      const [, at = '', after = ''] =
        form.cursor === undefined ? [] : (/^(\d{1,14})_(run_\w{26})$/.exec(form.cursor) ?? wrong());
      const since = new Date(Number(at)).toISOString();
      const found = await tx
        .select({
          id: runs.id,
          at: runs.at,
          day: runs.day,
          copied: runs.copied,
          version: modelVersions.number,
          records: runs.records,
          high: runs.highRecords,
          medium: runs.mediumRecords,
          value: runs.value,
        })
        .from(runs)
        .innerJoin(modelVersions, eq(modelVersions.id, runs.versionId))
        .where(
          and(
            eq(runs.goalId, id),
            after ? sql`(${runs.at}, ${runs.id}) < (${since}::timestamptz, ${after})` : undefined,
          ),
        )
        .orderBy(desc(runs.at), desc(runs.id))
        .limit(form.limit + 1);
      const shown = found.slice(0, form.limit);
      const last = found.length > form.limit ? shown.at(-1) : undefined;
      return {
        runs: shown.map((run) => ({
          run_id: run.id,
          at: run.at.toISOString(),
          as_of: run.day,
          data_up_to: run.copied,
          model_version: run.version,
          records: run.records,
          high: run.high,
          medium: run.medium,
          ...money(run.value),
        })),
        next_cursor: last ? `${last.at.getTime()}_${last.id}` : null,
      };
    });
  }

  /**
   * Written down, because it leaves ChurnGrid (FR-111). The next page is of the same run, whatever is the latest by then.
   */
  async scores(
    tenant: Workspace,
    form: { goal: string; run: string; became_high: 'true' | 'false' } & Page,
  ): Promise<PublicAnswer<Listed & `${string}/scores`>> {
    const [, of = form.run, after = '0'] =
      form.cursor === undefined ? [] : (/^(run_\w{26})_(\d{1,9})$/.exec(form.cursor) ?? wrong());
    if (form.run !== 'latest' && form.run !== of) wrong();
    let written = '';
    const answer = await this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goalCalled(tx, form.goal);
      const [run] = await tx
        .select({
          id: runs.id,
          at: runs.at,
          version: modelVersions.number,
          records: runs.records,
          high: runs.high,
          medium: runs.medium,
          facts: runs.facts,
        })
        .from(runs)
        .innerJoin(modelVersions, eq(modelVersions.id, runs.versionId))
        .where(and(eq(runs.goalId, id), of === 'latest' ? undefined : eq(runs.id, of)))
        .orderBy(desc(runs.at), desc(runs.id))
        .limit(1);
      if (!run) throw new Fault('not-found', 'There is no such run here.');
      const rows = await tx
        .select()
        .from(scores)
        .where(
          and(
            eq(scores.at, run.at),
            eq(scores.runId, run.id),
            gt(scores.rank, Number(after)),
            form.became_high === 'true' ? eq(scores.newlyHigh, true) : undefined,
          ),
        )
        .orderBy(asc(scores.rank))
        .limit(form.limit + 1);
      const shown = rows.slice(0, form.limit);
      const reading = `${tenant.actor.id} ${run.id} ${form.became_high}`;
      if (this.#read.due(reading)) {
        await append(tx, tenant, {
          type: 'scores.copied',
          text: 'Scores of a run read by another system',
          goal: id,
          ref: run.id,
          detail: { all: run.records, became_high: form.became_high === 'true' },
        });
        written = reading;
      }
      return {
        run_id: run.id,
        model_version: run.version,
        scores: shown.map((s) => ({
          record_id: s.recordId,
          probability: rounded(s.chance, 4),
          band: bandOf(s.chance, run),
          ...money(s.value),
          reasons: s.reasons
            .map((r) => reason(run.facts, r))
            .map(({ fact, label, value, points }) => ({ fact, label, value, points: rounded(points, 2) })),
        })),
        next_cursor: rows.length > form.limit ? `${run.id}_${shown.at(-1)?.rank}` : null,
      };
    });
    if (written) this.#read.done(written);
    return answer;
  }
}
const wrong = (): never => {
  throw new Fault('the-form-has-problems', 'Fix what is listed and ask again.', {
    errors: [{ field: 'cursor', message: 'Use the next_cursor of an answer as it is.' }],
  });
};
const rounded = (n: number, places: number) => Number(n.toFixed(places));
const money = (value: number | null) =>
  value === null ? {} : { value_at_risk: { amount: Math.round(value), currency: 'GBP' as const } };
