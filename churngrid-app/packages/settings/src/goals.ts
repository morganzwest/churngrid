import { Fault, newId, type Setting, slugOf } from '@churngrid/contract';
import { asc, eq, schema, type Tenant, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { live, write } from './versions.ts';

const { goals: table } = schema;
export interface Goal {
  id: string;
  question: Setting<'question'>;
}

/** What a workspace asks from the start (FR-29, FR-30). The migration writes the same for older workspaces. */
export const FIRST = {
  question: {
    name: 'Clients who may leave',
    noun: 'client',
    nouns: 'clients',
    will: 'leave',
    past: 'left',
    stay: 'stayed',
    horizon: 90,
    value_months: 12,
  },
  bands: { high: 0.25, medium: 0.1 },
  policy: { auto: true, drift_at: 0.25, every_days: 90 },
} satisfies { [K in 'question' | 'bands' | 'policy']: Setting<K> };

/** For a new workspace, in the transaction that makes it. */
export async function firstQuestion(tx: Tx, tenant: Required<Tenant>): Promise<string> {
  const { orgId, workspaceId } = tenant;
  const id = newId('goal');
  await tx.insert(table).values({ id, orgId, workspaceId });
  await write(tx, tenant, id, 'question', { body: FIRST.question, note: 'First version' });
  await write(tx, tenant, id, 'bands', { body: FIRST.bands, note: 'Starting bands' });
  await write(tx, tenant, id, 'policy', { body: FIRST.policy, note: 'Starting rules' });
  await append(tx, tenant, { type: 'goal.created', text: `Question added: ${FIRST.question.name}`, goal: id, ref: id });
  return id;
}

/** The questions of a workspace, oldest first. */
export async function goals(tx: Tx): Promise<Goal[]> {
  const rows = await tx.select({ id: table.id }).from(table).orderBy(asc(table.createdAt), asc(table.id));
  const all = [];
  for (const { id } of rows) all.push(await words(tx, id));
  return all;
}
/** One of them, or the first when none is named. */
export async function goal(tx: Tx, id?: string): Promise<Goal> {
  const [row] = await tx
    .select({ id: table.id })
    .from(table)
    .where(id === undefined ? undefined : eq(table.id, id))
    .orderBy(asc(table.createdAt), asc(table.id))
    .limit(1);
  if (!row) throw new Fault('not-found', 'There is no such question.');
  return words(tx, row.id);
}
/** One as another system calls it: by its ID, or by its name in small letters with hyphens. */
export async function goalCalled(tx: Tx, called: string): Promise<Goal> {
  if (called.startsWith('goal_')) return goal(tx, called);
  const found = (await goals(tx)).filter((g) => slugOf(g.question.name) === called.toLowerCase());
  if (found.length > 1) throw new Fault('not-found', 'Two questions have this name. Use the ID of the one you mean.');
  return found[0] ?? goal(tx, called);
}
async function words(tx: Tx, id: string): Promise<Goal> {
  const question = await live(tx, id, 'question');
  if (!question) throw new Error('A question without words');
  return { id, question: question.body };
}
