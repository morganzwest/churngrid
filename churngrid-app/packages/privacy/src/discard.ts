import { and, eq, inArray, lte, schema, sql, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { tableNames } from '@churngrid/maps';
import type { Handler } from '@churngrid/queue';
import { afterRows } from '@churngrid/scores';
import { tidyId } from '@churngrid/sources';
import { z } from 'zod';
import { writtenIn } from './alike.ts';
import { many } from './clear.ts';
import { alone, eraseScored, forgetExports } from './erase.ts';
import { copiesOf, heldOf, partsWithDays, type WithKeeper } from './files.ts';
import { settingsIn, type Traced } from './find.ts';
import { reachOf } from './reach.ts';
import { eraseKept, eraseLinks, eraseRest } from './rows.ts';

const { recordChanges } = schema;
/** `until` is when somebody was told how many there are. What was sent after that stays. */
export const DiscardRefs = z.object({ table: z.string(), until: z.string() });

/** Everything that was sent about records of a table that no source had. */
const sentAlone = ({ table, until }: z.infer<typeof DiscardRefs>) =>
  and(
    eq(recordChanges.tableId, table),
    eq(recordChanges.fresh, true),
    lte(recordChanges.at, sql`${until}::timestamptz`),
  );

/**
 * Forgets records that another system has sent and that no copy has, such as made-up ones, with their scores (FR-184).
 * Nothing is blocked. What was sent goes last, because it says who they are, so any part can be done again.
 */
export const discard = (o: WithKeeper): Handler => ({
  async run(work) {
    const { tenant } = work;
    const refs = DiscardRefs.parse(work.refs);
    await alone(o, work);
    work.progress(5, 'Looking through every copy');
    const { sent, maps } = await o.db.withTenant(tenant, async (tx) => ({
      sent: await tx
        .select({ key: recordChanges.key, id: recordChanges.recordId })
        .from(recordChanges)
        .where(sentAlone(refs)),
      maps: (await settingsIn(tx, undefined)).maps,
    }));
    const copies = await copiesOf(o.db, tenant);
    /** Those that no copy of a table has. One that a copy writes in another way can be the same one. */
    const inNone = async (table: string, column: string, its: string[]) => {
      if (its.length === 0) return its;
      const files = partsWithDays(copies, table, await heldOf(o, tenant, copies, table));
      const found = await writtenIn(o, work, files, { column, exact: its, tidy: its.map(tidyId) });
      const known = new Set(found.map((one) => tidyId(one.id)));
      return its.filter((id) => !known.has(tidyId(id)));
    };
    const [ids, gone]: [Traced['ids'], string[]] = [new Map(), []];
    for (const key of new Set(sent.map((s) => s.key))) {
      const its = sent.filter((s) => s.key === key).map((s) => s.id);
      const only = await inNone(refs.table, key, its);
      gone.push(...only);
      for (const goal of reachOf(refs.table, key, maps).goals) {
        let left = only;
        // A question can be about another table by now, where somebody real has this ID
        const mains = maps.filter((m) => m.goal === goal).map(({ map }) => JSON.stringify([map.main, map.id]));
        for (const main of new Set(mains)) {
          const [table, column] = JSON.parse(main) as [string, string];
          if (table !== refs.table || column !== key) left = await inNone(table, column, left);
        }
        ids.set(goal, [...(ids.get(goal) ?? []), ...left]);
      }
    }
    const record: Traced = {
      ...{ main: refs.table, id: '', record: '', name: null, joined: false, ids },
      ...{ owners: new Map(), tables: new Map(), rows: new Map(), identifying: new Set() },
      // What people wrote stays, and so does what others said about a company, which can be somebody else's as well
      ...{ gone: [], words: [], companies: [], notes: [], later: [] },
    };
    const { runs, batches, reports } = await eraseScored(o, work, record, work.stage.bind(work));
    work.progress(80, 'Deleting their scores');
    const { scores, single } = await work.stage('records', async () => {
      await forgetExports(o, tenant, work.id, record);
      return {
        ...(await o.keeper.withTenant(tenant, async (tx) => {
          await eraseLinks(tx, ids);
          return eraseKept(tx, record);
        })),
      };
    });
    return {
      save: async (tx) => {
        await eraseRest(tx, work.id, record);
        if (gone.length > 0)
          await tx.delete(recordChanges).where(and(sentAlone(refs), inArray(recordChanges.recordId, gone)));
        await afterRows(tx, tenant, [refs.table]);
        await append(tx, tenant, {
          type: 'privacy.discarded',
          text: `${many(gone.length, 'record', 'records')} of ${await called(tx, refs.table)} that only another system had sent ${gone.length === 1 ? 'was' : 'were'} discarded`,
          ref: refs.table,
          detail: { records: gone.length, scores: scores + single, runs, batches, reports },
        });
      },
    };
  },
  async stopped(tx, tenant, _how, _problem, refs) {
    const { table } = DiscardRefs.parse(refs);
    await append(tx, tenant, {
      type: 'privacy.discarded',
      text: `Discarding what another system sent about ${await called(tx, table)} did not finish`,
      ref: table,
    });
  },
});
const called = async (tx: Tx, table: string) => (await tableNames(tx)).get(table) ?? 'a table that is gone';
