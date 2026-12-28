import type { DataMap, Recipe } from '@churngrid/contract';
import { and, eq, schema, type Tx } from '@churngrid/db';
import { live, mapsOf, readDraft, version } from '@churngrid/settings';

const { datasets, modelVersions } = schema;

/**
 * Each recipe that somebody works with, beside the data map that its steps are for: what is saved, a draft, and what the
 * version that is live learned from. That one still has to know about new rows after the newest recipe has changed.
 */
export async function inUse(tx: Tx): Promise<{ map: DataMap; recipe: Recipe }[]> {
  const all = [];
  for (const { goal, saved } of await mapsOf(tx)) {
    const recipes = [await live(tx, goal.id, 'recipe'), await readDraft(tx, goal.id, 'recipe')];
    for (const found of recipes) if (saved && found) all.push({ map: saved, recipe: found.body });
    const [made] = await tx
      .select({ map: datasets.mapNumber, recipe: datasets.recipeNumber })
      .from(modelVersions)
      .innerJoin(datasets, eq(datasets.id, modelVersions.datasetId))
      .where(and(eq(modelVersions.goalId, goal.id), eq(modelVersions.stage, 'live')));
    if (!made) continue;
    const [map, recipe] = [
      await version(tx, goal.id, 'map', made.map),
      await version(tx, goal.id, 'recipe', made.recipe),
    ];
    if (map && recipe) all.push({ map: map.body.map, recipe: recipe.body });
  }
  return all;
}
