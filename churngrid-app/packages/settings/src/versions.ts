import { createHash } from 'node:crypto';
import { Fault, SETTINGS, type Setting, type SettingKind } from '@churngrid/contract';
import { and, desc, eq, schema, type Tenant, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';

const { settingVersions } = schema;

export interface Head {
  number: number;
  note: string;
  person: string;
  at: Date;
  fingerprint: string;
}
export interface Saved<K extends SettingKind> extends Head {
  body: Setting<K>;
  /** For a recipe, the version of the map it was made for. */
  mapNumber: number | null;
}

/** The same text for the same contents, whatever order they were written in. */
const inOrder = (what: unknown): unknown =>
  Array.isArray(what)
    ? what.map(inOrder)
    : what && typeof what === 'object'
      ? Object.fromEntries(
          Object.entries(what)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, v]) => [k, inOrder(v)]),
        )
      : what;
export const fingerprintOf = (kind: SettingKind, body: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(inOrder({ kind, body })))
    .digest();

const about: Record<SettingKind, { type: Parameters<typeof append>[2]['type']; name: string }> = {
  question: { type: 'goal.changed', name: 'Question' },
  bands: { type: 'bands.saved', name: 'Risk bands' },
  policy: { type: 'policy.saved', name: 'Retraining rules' },
  map: { type: 'map.saved', name: 'Data map' },
  recipe: { type: 'recipe.saved', name: 'Recipe' },
};

const readHead = (row: Omit<typeof settingVersions.$inferSelect, 'body'>): Head => ({
  number: row.number,
  note: row.note,
  person: row.person,
  at: row.createdAt,
  fingerprint: Buffer.from(row.fingerprint).toString('hex'),
});
const { body: _, ...headOnly } = {
  orgId: settingVersions.orgId,
  workspaceId: settingVersions.workspaceId,
  goalId: settingVersions.goalId,
  kind: settingVersions.kind,
  number: settingVersions.number,
  body: settingVersions.body,
  note: settingVersions.note,
  fingerprint: settingVersions.fingerprint,
  mapNumber: settingVersions.mapNumber,
  person: settingVersions.person,
  createdAt: settingVersions.createdAt,
};

/** Every version, newest first, without what is in them. */
export async function heads(tx: Tx, goalId: string, kind: SettingKind): Promise<Head[]> {
  const rows = await tx
    .select(headOnly)
    .from(settingVersions)
    .where(and(eq(settingVersions.goalId, goalId), eq(settingVersions.kind, kind)))
    .orderBy(desc(settingVersions.number));
  return rows.map(readHead);
}

/** One version, or the newest. */
export async function version<K extends SettingKind>(
  tx: Tx,
  goalId: string,
  kind: K,
  number?: number,
): Promise<Saved<K> | null> {
  const [row] = await tx
    .select()
    .from(settingVersions)
    .where(
      and(
        eq(settingVersions.goalId, goalId),
        eq(settingVersions.kind, kind),
        number === undefined ? undefined : eq(settingVersions.number, number),
      ),
    )
    .orderBy(desc(settingVersions.number))
    .limit(1);
  if (!row) return null;
  return { ...readHead(row), body: SETTINGS[kind].parse(row.body) as Setting<K>, mapNumber: row.mapNumber };
}
/** What is in use now. */
export const live = <K extends SettingKind>(tx: Tx, goalId: string, kind: K) => version(tx, goalId, kind);

/** Adds a version. Nothing that is there already is touched (FR-100). */
export async function save<K extends SettingKind>(
  tx: Tx,
  tenant: Required<Tenant>,
  goalId: string,
  kind: K,
  form: { body: Setting<K>; note: string; mapNumber?: number; detail?: Record<string, string | number> },
): Promise<number> {
  const number = await write(tx, tenant, goalId, kind, form);
  // The note is free text and may hold a name, so the trail only says where to read it (FR-112)
  await append(tx, tenant, {
    type: about[kind].type,
    text: `${about[kind].name} v${number} saved`,
    goal: goalId,
    ref: `${kind} v${number}`,
    detail: { fingerprint: fingerprintOf(kind, form.body).toString('hex'), ...form.detail },
  });
  return number;
}

/** The same without an entry in the trail, for the first ones, which come with their question. */
export async function write<K extends SettingKind>(
  tx: Tx,
  { orgId, workspaceId, actor }: Required<Tenant>,
  goalId: string,
  kind: K,
  form: { body: Setting<K>; note: string; mapNumber?: number },
): Promise<number> {
  const body = SETTINGS[kind].parse(form.body);
  const note = form.note.trim();
  if (!note || note.length > 400)
    throw new Fault('the-form-has-problems', 'Some of this needs changing.', {
      errors: [{ field: 'note', message: note ? 'Use at most 400 characters.' : 'Say in a few words what changed.' }],
    });
  const [last] = await tx
    .select({ number: settingVersions.number })
    .from(settingVersions)
    .where(and(eq(settingVersions.goalId, goalId), eq(settingVersions.kind, kind)))
    .orderBy(desc(settingVersions.number))
    .limit(1);
  const number = (last?.number ?? 0) + 1;
  const added = await tx
    .insert(settingVersions)
    .values({
      orgId,
      workspaceId,
      goalId,
      kind,
      number,
      body,
      note,
      fingerprint: fingerprintOf(kind, body),
      mapNumber: form.mapNumber ?? null,
      person: actor.id,
    })
    .onConflictDoNothing()
    .returning({ number: settingVersions.number });
  if (!added[0])
    throw new Fault('not-allowed', 'Somebody else saved a version at the same moment. Look at it, then try again.');
  return number;
}
