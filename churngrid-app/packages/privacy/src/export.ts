import type { Value } from '@churngrid/contract';
import { and, asc, eq, inArray, schema } from '@churngrid/db';
import { tableNames } from '@churngrid/maps';
import type { WithEngine } from '@churngrid/recipes';
import { goals } from '@churngrid/settings';
import type { Workspace } from '@churngrid/sources';
import type { Found, Traced } from './find.ts';

const { actions, companyAnswers, hubspotCalls, nameLinks, runs, scores, singleScores } = schema;
/** Scores of one kind in one file. Every day for three years are about a thousand. */
const MOST = 10_000;

/** Everything that is held about one record, in one file that a person and a program can read (FR-152). */
export async function exported(o: WithEngine, tenant: Workspace, record: Traced, found: Found): Promise<Buffer> {
  const all = await o.db.withTenant(tenant, async (tx) => {
    const names = await tableNames(tx);
    const questions = [];
    for (const { id, question } of await goals(tx)) {
      const ids = record.ids.get(id);
      if (!ids) continue;
      const everyone = await tx
        .select({ score: scores, facts: runs.facts, horizon: runs.horizon })
        .from(scores)
        .innerJoin(runs, and(eq(runs.id, scores.runId), eq(runs.goalId, scores.goalId)))
        .where(and(eq(scores.goalId, id), inArray(scores.recordId, ids)))
        .orderBy(asc(scores.at))
        .limit(MOST);
      const single = await tx
        .select()
        .from(singleScores)
        .where(and(eq(singleScores.goalId, id), inArray(singleScores.recordId, ids)))
        .orderBy(asc(singleScores.at))
        .limit(MOST);
      const links = await tx
        .select()
        .from(nameLinks)
        .where(and(eq(nameLinks.goalId, id), inArray(nameLinks.record, ids)));
      const calls = await tx
        .select()
        .from(hubspotCalls)
        .where(and(eq(hubspotCalls.goalId, id), inArray(hubspotCalls.recordId, ids)));
      const done = await tx
        .select()
        .from(actions)
        .where(and(eq(actions.goalId, id), inArray(actions.recordId, ids)))
        .orderBy(asc(actions.createdAt))
        .limit(MOST);
      questions.push({
        question: question.name,
        ids,
        scores: everyone.map(({ score, facts, horizon }) => ({
          at: score.at,
          name: score.name,
          looked_after_by: score.owner,
          chance: score.chance,
          within_days: horizon,
          value_at_risk: score.value,
          reasons: score.reasons.map(([at, value, points]) => ({ fact: facts[at]?.label ?? '', value, points })),
        })),
        single_scores: single.map(({ at, answer, route }) => ({ at, asked_through: route, answer })),
        actions: done.map((a) => ({
          ...{ made: a.createdAt, kind: a.kind, note: a.note, due: a.due, status: a.status },
          ...{ outcome: a.outcome, contacted_on: a.doneOn, chance: a.chance },
        })),
        approved_names: links.map((l) => ({ name: l.name, table: names.get(l.tableId) ?? '', approved: l.decidedAt })),
        answers_to_hubspot: calls.map((c) => ({ at: c.at, object: c.objectId, answer: c.answer })),
      });
    }
    const companies = record.companies.length
      ? await tx.select().from(companyAnswers).where(inArray(companyAnswers.number, record.companies))
      : [];
    return {
      names,
      questions,
      companies: companies.map((c) => ({ number: c.number, asked: c.askedAt, answer: c.answer })),
    };
  });
  const tables = [...record.rows].reverse().map(([table, { shown, all: rows }]) => {
    const different = once(shown);
    return {
      table: all.names.get(table) ?? '',
      // A row that was the same in several copies comes once
      rows: different,
      ...(rows > shown.length ? { left_out: rows - shown.length } : {}),
    };
  });
  return Buffer.from(
    JSON.stringify(
      {
        about: 'Everything that ChurnGrid holds about one record in this workspace, over all copies',
        made: new Date().toISOString(),
        record: { id: record.record, name: found.name },
        tables: tables.filter((t) => t.rows.length > 0),
        sent_since_the_last_copy: record.later.map(({ table, given }) => ({
          table: all.names.get(table) ?? '',
          row: given,
        })),
        questions: all.questions,
        companies_house: all.companies,
        versions_that_learned_from_it: found.versions.map(({ question, number }) => ({ question, version: number })),
      },
      null,
      2,
    ),
  );
}
const once = (rows: Record<string, Value>[]) => [...new Map(rows.map((r) => [JSON.stringify(r), r])).values()];
