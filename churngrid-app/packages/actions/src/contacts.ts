import type { ActionKind } from '@churngrid/contract';
import { and, desc, eq, isNotNull, schema, type Tx } from '@churngrid/db';

const { actions } = schema;
/** As in the contract. */
const MOST = 20_000;

export interface Contact {
  id: string;
  record_id: string;
  at: string;
  kind: ActionKind;
}
/** Every finished action of a question with the day of the contact, or the newest of them, oldest first. */
export async function contactsOf(tx: Tx, goalId: string): Promise<Contact[]> {
  const found = await tx
    .select({ id: actions.id, record_id: actions.recordId, at: actions.doneOn, kind: actions.kind })
    .from(actions)
    .where(and(eq(actions.goalId, goalId), isNotNull(actions.doneOn)))
    .orderBy(desc(actions.doneOn), desc(actions.id))
    .limit(MOST);
  return found.map((c) => ({ ...c, at: c.at ?? '' })).reverse();
}
