/** A question with versions that nobody trained, for what does not need an engine. */
import { newId } from '@churngrid/contract';
import { type Db, eq, schema } from '@churngrid/db';
import { firstQuestion } from '@churngrid/settings';
import { makeTenant } from '@churngrid/testing';

const { datasets, modelVersions } = schema;
type Stage = (typeof modelVersions.$inferSelect)['stage'];
export async function question(db: Db) {
  const made = await makeTenant(db);
  const who = { ...made, workspaceId: made.workspaceId ?? '' };
  const goalId = await db.withTenant(who, (tx) => firstQuestion(tx, who));
  const datasetId = newId('dataset');
  const ours = { orgId: who.orgId, workspaceId: who.workspaceId, goalId };
  await db.withTenant(who, (tx) =>
    tx
      .insert(datasets)
      .values({ id: datasetId, ...ours, questionNumber: 1, mapNumber: 1, recipeNumber: 1, copies: [], result: {} }),
  );
  let number = 0;
  const add = async (quality: string, stage?: Stage) => {
    const id = newId('modelVersion');
    number++;
    await db.withTenant(who, (tx) =>
      tx.insert(modelVersions).values({
        id,
        ...ours,
        datasetId,
        number,
        note: '',
        person: who.actor.id,
        result: {
          methods: [
            {
              ...{ quality, method: 'boosted_trees', ranking: 0.7812 },
              tenth: { rows: 40, found: 12, by_chance: 4, records: 30, yes_records: 9 },
            },
          ],
          low_confidence: false,
        },
        ...(stage ? { stage } : {}),
      }),
    );
    return id;
  };
  const move = (id: string, stage: Stage) =>
    db.withTenant(who, (tx) => tx.update(modelVersions).set({ stage }).where(eq(modelVersions.id, id)));
  return { who, ours, add, move };
}
