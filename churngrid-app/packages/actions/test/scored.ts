/** A question whose clients have scores, put straight into the database. Nothing here trains or scores anybody. */
import { newId } from '@churngrid/contract';
import { type Db, schema, type Tenant } from '@churngrid/db';
import { firstQuestion } from '@churngrid/settings';

export interface Scored {
  id: string;
  name?: string | null;
  owner?: string | null;
  chance: number;
}
export function makeScored(db: Db, who: Required<Tenant>) {
  const place = { orgId: who.orgId, workspaceId: who.workspaceId };
  const made = db.withTenant(who, async (tx) => {
    const goalId = await firstQuestion(tx, who);
    const datasetId = newId('dataset');
    await tx.insert(schema.datasets).values({
      id: datasetId,
      ...place,
      goalId,
      questionNumber: 1,
      mapNumber: 1,
      recipeNumber: 1,
      copies: [],
      result: {},
    });
    return { goalId, datasetId };
  });
  let number = 0;
  return {
    goal: made.then((m) => m.goalId),
    /** A new version, and its first run. */
    async run(records: Scored[], at = new Date()) {
      const { goalId, datasetId } = await made;
      const versionId = newId('modelVersion');
      const runId = newId('run');
      number += 1;
      await db.withTenant(who, async (tx) => {
        await tx
          .insert(schema.modelVersions)
          .values({ id: versionId, ...place, goalId, datasetId, number, note: '', result: {}, person: who.actor.id });
        await tx.insert(schema.runs).values({
          id: runId,
          ...place,
          goalId,
          versionId,
          at,
          why: 'hand',
          person: who.actor.id,
          day: at.toISOString().slice(0, 10),
          copied: at.toISOString().slice(0, 10),
          horizon: 90,
          high: 0.25,
          medium: 0.1,
          records: records.length,
          highRecords: 0,
          mediumRecords: 0,
          unvalued: records.length,
          startingPoint: 0.1,
          facts: [],
          windows: [90],
          results: { fingerprint: 'a'.repeat(64), size: 1 },
          tables: [],
        });
        await tx.insert(schema.scores).values(
          records.map((r, i) => ({
            ...place,
            goalId,
            runId,
            at,
            recordId: r.id,
            name: r.name ?? null,
            owner: r.owner ?? null,
            rank: i + 1,
            chance: r.chance,
            reasons: [],
            newlyHigh: false,
          })),
        );
      });
      return { version: number, run: runId };
    },
  };
}
