import { schema, sql } from '@churngrid/db';

const { deletions } = schema;
const THIRTY_DAYS = 30 * 24 * 60 * 60_000;
/**
 * When a workspace or an organisation that is being deleted will be gone (FR-157). Later than was said at first if the
 * worker has not been running all the time, because a day counts only when somebody could cancel on it.
 */
export const goneAt =
  sql`greatest(${deletions.dueAt}, now() + (${THIRTY_DAYS} - ${deletions.waited}) * interval '1 millisecond')`.mapWith(
    deletions.dueAt,
  );
