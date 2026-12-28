import { SETTINGS, type Setting } from '@churngrid/contract';
import { and, eq, schema, sql, type Tenant, type Tx } from '@churngrid/db';

const { settingDrafts } = schema;
type Kind = (typeof settingDrafts.$inferSelect)['kind'];
export interface Draft<K extends Kind> {
  body: Setting<K>;
  person: string;
  changedAt: Date;
}
const which = (goalId: string, kind: Kind) => and(eq(settingDrafts.goalId, goalId), eq(settingDrafts.kind, kind));

/** Changes that nobody has saved yet. There is one draft of each kind for a question, and everybody shares it (FR-53). */
export async function readDraft<K extends Kind>(tx: Tx, goalId: string, kind: K): Promise<Draft<K> | null> {
  const [row] = await tx.select().from(settingDrafts).where(which(goalId, kind));
  return row
    ? { body: SETTINGS[kind].parse(row.body) as Setting<K>, person: row.person, changedAt: row.changedAt }
    : null;
}
/** Two people who change something at the same moment take turns, whether or not there is a draft yet. */
export async function holdDraft(tx: Tx, goalId: string, kind: Kind): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${goalId} ${kind}`}, 0))`);
}
export async function keepDraft<K extends Kind>(
  tx: Tx,
  { orgId, workspaceId, actor }: Required<Tenant>,
  goalId: string,
  kind: K,
  given: Setting<K>,
): Promise<void> {
  const body = SETTINGS[kind].parse(given);
  await tx
    .insert(settingDrafts)
    .values({ orgId, workspaceId, goalId, kind, body, person: actor.id })
    .onConflictDoUpdate({
      target: [settingDrafts.orgId, settingDrafts.workspaceId, settingDrafts.goalId, settingDrafts.kind],
      set: { body, person: actor.id, changedAt: sql`now()` },
    });
}
/** False when there was none. */
export async function dropDraft(tx: Tx, goalId: string, kind: Kind): Promise<boolean> {
  return (
    (await tx.delete(settingDrafts).where(which(goalId, kind)).returning({ goalId: settingDrafts.goalId })).length > 0
  );
}
