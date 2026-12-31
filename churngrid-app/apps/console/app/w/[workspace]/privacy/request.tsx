import { Button, Dialog, Field, Message, Progress, TextField, useToast } from '@churngrid/ui';
import { Download } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useRef } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, save, useForm, valuesOf } from '../../../../lib/ask.ts';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import type { Stage } from '../../../../lib/models.tsx';
import { many } from '../../../../lib/sources.ts';

/** Asks for a code first where one is needed. Undefined when the person thinks better of it. */
export type Guard = <T>(work: () => Promise<T>) => Promise<T | undefined>;
export interface RequestPage {
  id: string;
  kind: 'export' | 'erasure';
  state: 'looking' | 'ready' | 'waiting' | 'done' | 'failed';
  working: boolean;
  /** Such as ERA-001, once somebody has confirmed it. */
  name: string | null;
  goal: string;
  noun: string;
  record: string | null;
  found: Found | null;
  counts: { rows: number; scores: number; versions: { goal: string; number: number }[] } | null;
  problem: string | null;
  person: string;
  at: string;
  ended: string | null;
  progress: { percent: number; doing: string | null } | null;
}
interface Found {
  name: string | null;
  /** The IDs that mean it. `every` and `stray` as `packages/privacy` tells them. */
  ways: { ids: string[]; every: boolean; stray: boolean };
  tables: { table: string; name: string; rows: number; all: number; by: string[] }[];
  scores: number;
  single: number;
  actions: number;
  later: number;
  batches: number;
  reports: string[];
  similar: { table: string; name: string; rows: number }[];
  versions: { goal: string; question: string; number: number; stage: Stage }[];
}
export interface PrivacyPage {
  working: boolean;
  rules: { singleDays: number; runMonths: number; copyMonths: number; trailMonths: number };
  questions: { id: string; name: string; noun: string }[];
  erasures: RequestPage[];
  versions: { goal: string; question: string; number: number; stage: Stage; by: string }[];
}

const all = new Intl.ListFormat('en-GB');
/** What there is, in words. Nothing is said about what there is none of. */
const some = (parts: [number, string, string?][]) =>
  all.format(parts.filter(([n]) => n > 0).map(([n, one, more]) => many(n, one, more)));

/** Looks for everything about one record, says what it is, and then gives a copy of it or erases it. */
export function Request(props: {
  id: string;
  kind: RequestPage['kind'];
  noun: string;
  guard: Guard;
  onClose: () => void;
  onConfirmed: () => Promise<void>;
}) {
  const { id, kind, noun, guard, onClose, onConfirmed } = props;
  const at = `${useAt()}/privacy`;
  const { me } = useHere();
  const say = useToast();
  const { page, problem } = useLive<RequestPage>(`${at}/request?id=${encodeURIComponent(id)}`);
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const close = () => {
    // Nothing of a look stays behind. If this does not arrive, it goes with the next night
    ask(`${at}/close`, { id }, me.token).catch(() => undefined);
    onClose();
  };
  const erase = () =>
    run(async () => {
      const typed = valuesOf(form.current).typed ?? '';
      if (!(await guard(() => ask(`${at}/erase`, { id, typed }, me.token)))) return;
      say(`The ${noun} is being erased`);
      onClose();
      await onConfirmed();
    });
  const download = () =>
    run(async () => {
      await guard(() => save(`${at}/download`, { id }, me.token, 'everything-held.json'));
    });

  const found = page?.state === 'ready' ? page.found : null;
  const failed = problem || (page?.state === 'failed' ? page.problem : '');
  // The ID, once it is found, also for somebody who typed a name
  const record = page?.record ?? '';
  const who = found?.name && found.name !== record ? `${found.name}, ${record}` : record;
  const erasing = kind === 'erasure';
  return (
    <Dialog
      open
      onClose={busy ? undefined : close}
      title={erasing ? `Erase this ${noun}?` : `Everything held about this ${noun}`}
      about={erasing && found ? `${who}. This cannot be undone.` : who}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            {erasing && !failed ? 'Cancel' : 'Close'}
          </Button>
          {found &&
            (erasing ? (
              <Button kind="danger" type="submit" form="erase-one" busy={busy}>
                Erase
              </Button>
            ) : (
              <Button kind="primary" icon={Download} busy={busy} onClick={download}>
                Download
              </Button>
            ))}
        </>
      }
    >
      <div className="stack">
        <div role="status" className={found || failed ? 'sr' : undefined}>
          {found
            ? `The search is finished. Read what ${erasing ? 'would be erased' : 'is held'}.`
            : !failed && (page?.progress?.doing ?? 'Waits until other work here has finished')}
        </div>
        {failed && <Message tone="bad">{failed}</Message>}
        {message && <Message tone="bad">{message}</Message>}
        {!found && !failed && (
          <div>
            <Progress percent={page?.progress?.percent ?? 0} label="How far the search is" />
            <p className="hint">This can take a few minutes when there are many copies.</p>
          </div>
        )}
        {page &&
          found &&
          (erasing ? <WhatGoes {...{ found, noun, goal: page.goal }} /> : <WhatIsHeld {...{ found, noun }} />)}
        {found && erasing && (
          <form
            id="erase-one"
            ref={form}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              erase();
            }}
          >
            <Field label={`Type ${record} to confirm`} error={faults.typed}>
              <TextField name="typed" autoCapitalize="none" autoComplete="off" spellCheck={false} />
            </Field>
          </form>
        )}
      </div>
    </Dialog>
  );
}

/** With the column that says so, because a join that nobody meant can bring in rows of others. */
const rowsIn = ({ tables }: Found) =>
  all.format(tables.map((t) => `${many(t.all, 'row')} in ${t.name} (by ${all.format(t.by)})`));

/** Another system can write an ID in another way than the source does. */
const WrittenAs = ({ ways: { ids }, noun }: { ways: Found['ways']; noun: string }) =>
  ids.length > 1 && (
    <li>
      Everything under each of these IDs, which are the same {noun}: {all.format(ids)}.
    </li>
  );

function WhatIsHeld({ found, noun }: { found: Found; noun: string }) {
  const scores = some([
    [found.scores, 'score'],
    [found.single, 'single score'],
  ]);
  return (
    <>
      <ul>
        <WrittenAs ways={found.ways} noun={noun} />
        {found.tables.length > 0 && <li>{rowsIn(found)}, over all copies.</li>}
        {scores && <li>{scores}, with the reasons.</li>}
        {found.actions > 0 && <li>{many(found.actions, 'action')}.</li>}
        {found.later > 0 && <li>What another system sent about it.</li>}
        {found.versions.length > 0 && <li>Which versions learned from it.</li>}
      </ul>
      <p className="hint">
        One file in a format that people and programs can read (JSON). It holds personal data, so think about where you
        keep it. The copy here is deleted once you close this.
      </p>
    </>
  );
}

function WhatGoes({ found, noun, goal }: { found: Found; noun: string; goal: string }) {
  const { workspace } = useHere();
  const learned = all.format(
    found.versions.map(
      (v) => `version ${v.number}${v.goal === goal ? '' : ` of “${v.question}”`}${v.stage === 'live' ? ' (live)' : ''}`,
    ),
  );
  const [first, ...more] = found.similar;
  const rest = some([
    [found.scores, 'score'],
    [found.single, 'single score'],
    [found.actions, 'action'],
  ]);
  return (
    <>
      {first && (
        <Message tone="warn" title="Some rows may stay behind.">
          “{first.name}” in {first.table} ({many(first.rows, 'row')}) may be this {noun}, but nobody has approved that
          match{more.length > 0 && `, and ${many(more.length, 'more name waits', 'more names wait')} too`}. If it is,
          close this, approve and save the name in the{' '}
          <Link href={`/w/${workspace.id}/map?question=${goal}`}>data map</Link>, and start again.
        </Message>
      )}
      <div>
        <strong>Will be erased</strong>
        <ul>
          <WrittenAs ways={found.ways} noun={noun} />
          {found.ways.every && (
            <li>
              Whatever comes under this ID until then, however it is written, such as 00123 for 123. Your data has never
              had this {noun}, so nobody can say how it will write the ID. Later copies leave out every one of them.
            </li>
          )}
          {found.tables.length > 0 && <li>{rowsIn(found)}, over all copies. A later copy leaves them out.</li>}
          {rest && <li>{rest}.</li>}
          {found.later > 0 && <li>What another system sent about it.</li>}
          {found.batches > 0 && (
            <li>
              {many(found.batches, 'file or batch', 'files or batches')} scored in the last week, with the results of
              everybody else in {found.batches === 1 ? 'it' : 'them'}.
            </li>
          )}
          {found.reports.length > 0 && (
            <li>
              Its lines in {many(found.reports.length, 'monthly report')}: {found.reports.join(', ')}. The figures
              beside them change too, and each report gets a new fingerprint. A PDF that somebody has downloaded stays
              as it is.
            </li>
          )}
          <li>The name and the ID, wherever people wrote them in notes and reasons.</li>
          <li>
            Files that somebody is adding now, and connections that are not saved yet. Those have to be begun again.
          </li>
        </ul>
      </div>
      <div>
        <strong>Stays</strong>
        <ul>
          <li>
            {found.versions.length === 0
              ? 'Every version. None learned from it.'
              : `What was learned from it, by ${learned}. A version keeps patterns and not rows, but it still has to be replaced within 30 days. After that it cannot be put live.`}
          </li>
          {!found.ways.every && (
            <li>
              Rows with the ID written in a way that is not named here, such as 00123 for 123. They count as somebody
              else. Look for those as well if you had any.
            </li>
          )}
          {found.ways.stray && (
            <li>
              Rows under this ID in other tables. Another {noun} has the same ID, written in another way, so they count
              as rows about that one.
            </li>
          )}
          <li>
            The ID in the audit trail, and nothing else about this {noun}. If your IDs are names or email addresses,
            they stay readable there.
          </li>
        </ul>
      </div>
      <StillToDo />
      <p className="hint">
        Nothing else runs in this workspace meanwhile, which can take a few minutes. Nobody can stop it once it has
        begun.
      </p>
    </>
  );
}

/** What ChurnGrid cannot reach. Said before, and again in the list, for whoever answers the letter. */
export const StillToDo = () => (
  <p>
    <strong>Still for you to do.</strong> Delete it in your own system, in HubSpot if you use it, and in files and
    emails that people kept. Backups of ChurnGrid have it until they expire, normally after 35 days.
  </p>
);
