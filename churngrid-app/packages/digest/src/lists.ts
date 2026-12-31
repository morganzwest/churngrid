import { type Bands, type DigestSettings, FIRST_DIGEST } from '@churngrid/contract';
import { and, desc, eq, gte, inArray, lte, schema, sql, type Tx, versionTested } from '@churngrid/db';
import { bandOf, reason } from '@churngrid/scores';
import { type Goal, live } from '@churngrid/settings';
import { type Letter, write } from './letter.ts';
import { type Match, matched, type Person, same } from './people.ts';

const { digestPeople, digests, modelVersions, runs, scores, workspaces } = schema;
type Run = typeof runs.$inferSelect;

export interface Round {
  goal: Goal;
  settings: DigestSettings;
  nextAt: Date | null;
  bands: Bands;
  /** The newest scores, and the version that made them. Null as long as nobody was scored. */
  run: (Run & Pick<Letter, 'version' | 'tested'>) | null;
  /** Everybody whom the data names as looking after somebody, with how many of theirs the email is about. */
  managers: (Match & { manager: string; found: number })[];
}

/** Whose list goes to whom, and what is in it, by the scores and the settings of now. */
export async function roundOf(tx: Tx, goal: Goal, members: Person[]): Promise<Round> {
  const [saved] = await tx.select().from(digests).where(eq(digests.goalId, goal.id));
  const settings = saved ? { ...pick(saved), on: saved.nextAt !== null } : FIRST_DIGEST;
  const bands = (await live(tx, goal.id, 'bands'))?.body;
  if (!bands) throw new Error('A question without bands');
  const [last] = await tx
    .select({ run: runs, version: modelVersions.number, tested: versionTested })
    .from(runs)
    .innerJoin(modelVersions, eq(modelVersions.id, runs.versionId))
    .where(eq(runs.goalId, goal.id))
    .orderBy(desc(runs.at))
    .limit(1);
  const run = last ? { ...last.run, version: last.version, tested: last.tested } : null;
  const round = { goal, settings, nextAt: saved?.nextAt ?? null, bands, run };
  if (!run) return { ...round, managers: [] };
  const from = edge(settings, bands);
  const all = await tx
    .select({
      manager: sql<string>`${scores.owner}`,
      found: sql<number>`(count(*) filter (where ${scores.chance} >= ${from}))::integer`,
    })
    .from(scores)
    .where(and(of(run), sql`${scores.owner} <> ''`))
    .groupBy(scores.owner);
  // As people order names. The database puts every small letter after the capitals
  const rows = all.filter((r) => same(r.manager) !== '').sort((a, b) => a.manager.localeCompare(b.manager, 'en-GB'));
  const chosen = await tx.select().from(digestPeople).where(eq(digestPeople.goalId, goal.id));
  const match = matched(
    rows.map((r) => r.manager),
    new Map(chosen.map((c) => [c.manager, c])),
    members,
  );
  return { ...round, managers: rows.map((r) => ({ ...r, ...(match.get(r.manager) as Match) })) };
}

/** Everybody who gets an email, once each, with the account managers whose lists are in it. */
export const recipients = ({ managers }: Round): Map<string, { person: Person; managers: string[]; found: number }> => {
  const all = new Map<string, { person: Person; managers: string[]; found: number }>();
  for (const { person, manager, found } of managers) {
    if (!person) continue;
    const theirs = all.get(person.id) ?? { person, managers: [], found: 0 };
    theirs.managers.push(manager);
    theirs.found += found;
    all.set(person.id, theirs);
  }
  return all;
};

/** Whose lists are in the email that shows the one of this account manager, and who gets it, if anybody does. */
export function together(round: Round, manager: string): { person: Person | null; managers: string[] } | undefined {
  const one = round.managers.find((m) => m.manager === manager);
  if (!one) return;
  const theirs = one.person && recipients(round).get(one.person.id);
  return { person: one.person, managers: theirs ? theirs.managers : [manager] };
}

/** The email about the lists of these account managers. Only what belongs to them is ever read for it. */
export async function letterOf(
  tx: Tx,
  { goal, settings, bands, run }: Round,
  o: { to: string; managers: string[]; address: string; test: boolean },
): Promise<{ subject: string; text: string; found: number; listed: number }> {
  if (!run) throw new Error('An email without scores');
  const where = and(of(run), inArray(scores.owner, o.managers), gte(scores.chance, edge(settings, bands)));
  const rows = await tx.select().from(scores).where(where).orderBy(scores.rank).limit(settings.many);
  const [all] = await tx
    .select({
      found: sql<number>`count(*)::integer`,
      value: sql<number | null>`sum(${scores.value})`,
      unvalued: sql<number>`(count(*) - count(${scores.value}))::integer`,
    })
    .from(scores)
    .where(where);
  const before = await weekBefore(tx, run);
  const was = new Map(
    before && rows.length > 0
      ? (
          await tx
            .select({ id: scores.recordId, chance: scores.chance })
            .from(scores)
            .where(
              and(
                of(before),
                inArray(
                  scores.recordId,
                  rows.map((r) => r.recordId),
                ),
              ),
            )
        ).map((r) => [r.id, r.chance])
      : [],
  );
  const [workspace] = await tx
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, run.workspaceId));
  const found = all?.found ?? 0;
  const letter: Letter = {
    ...o,
    ...{ workspace: workspace?.name ?? '', question: goal.question, settings, bands },
    ...{ day: run.day, before: before?.day ?? null, horizon: run.horizon, found },
    ...{ version: run.version, tested: run.tested },
    ...{ value: all?.value ?? null, unvalued: all?.unvalued ?? 0 },
    rows: rows.map((r) => ({
      ...{ id: r.recordId, name: r.name ?? r.recordId, chance: r.chance, value: r.value },
      ...{ band: bandOf(r.chance, bands), was: was.get(r.recordId) ?? null },
      reasons: r.reasons.map((s) => reason(run.facts, s)),
    })),
    page: `w/${run.workspaceId}/clients?question=${run.goalId}`,
  };
  return { ...write(letter), found, listed: rows.length };
}

/**
 * A week earlier and by the same version, because scores of two cannot be compared (FR-92). Not a day less, or what
 * changed on that day would be in no email.
 */
async function weekBefore(tx: Tx, run: Run) {
  const day = new Date(Date.parse(run.day) - 7 * 86_400_000).toISOString().slice(0, 10);
  const [before] = await tx
    .select({ id: runs.id, at: runs.at, day: runs.day })
    .from(runs)
    .where(and(eq(runs.goalId, run.goalId), eq(runs.versionId, run.versionId), lte(runs.day, day)))
    .orderBy(desc(runs.day), desc(runs.at))
    .limit(1);
  return before;
}
const of = (run: Pick<Run, 'id' | 'at'>) => and(eq(scores.at, run.at), eq(scores.runId, run.id));
const edge = ({ band }: DigestSettings, bands: Bands) => (band === 'all' ? 0 : bands[band]);
const pick = ({ day, time, many, band, skip, names }: typeof digests.$inferSelect) => ({
  ...{ day, time, many, band, skip, names },
});
