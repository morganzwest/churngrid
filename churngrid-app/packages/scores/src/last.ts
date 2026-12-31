import { type HubSpotScore, isTested, type TrainResult } from '@churngrid/contract';
import { and, type Db, desc, eq, schema } from '@churngrid/db';
import { goal, live } from '@churngrid/settings';
import type { Workspace } from '@churngrid/sources';
import { bandOf } from './words.ts';

const { modelVersions, runs, scores } = schema;
/**
 * One record as it was scored last. Everyone is scored after each sync and at least once a day, so this is as new as the
 * sources are, and the same as on every page (NFR-10). Right after another version went live it is still the score of
 * the one before, which it says, until everyone has been scored again.
 */
export async function lastScore(
  db: Db,
  tenant: Workspace,
  asked: { goal: string; record: string },
): Promise<HubSpotScore | { problem: string }> {
  return db.withTenant(tenant, async (tx) => {
    const versions = await tx.select().from(modelVersions).where(eq(modelVersions.goalId, asked.goal));
    if (!versions.some((v) => v.stage === 'live'))
      return { problem: 'No version is live for this question. Put one live under Versions.' };
    const [run] = await tx
      .select()
      .from(runs)
      .where(eq(runs.goalId, asked.goal))
      .orderBy(desc(runs.at), desc(runs.id))
      .limit(1);
    const version = versions.find((v) => v.id === run?.versionId);
    if (!run || !version) return { problem: 'Nobody has been scored for this question yet.' };
    const [found] = await tx
      .select()
      .from(scores)
      .where(and(eq(scores.at, run.at), eq(scores.runId, run.id), eq(scores.recordId, asked.record)));
    const { question } = await goal(tx, asked.goal);
    if (!found)
      return {
        problem: `No ${question.noun} with this ID was scored last time. It may be new, or no longer in the source.`,
      };
    const bands = await live(tx, asked.goal, 'bands');
    if (!bands) throw new Error('A question without bands');
    const main = found.reasons.find(([, , points]) => points > 0);
    return {
      id: run.id,
      chance: found.chance,
      band: bandOf(found.chance, bands.body),
      reason: (main && run.facts[main[0]]?.label) ?? null,
      value: found.value,
      version: version.number,
      tested: isTested(version.result as TrainResult),
    };
  });
}
