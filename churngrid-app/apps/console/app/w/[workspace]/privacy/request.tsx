import { Button, Choice, Dialog, Field, Message, Progress, TextField, useToast } from '@churngrid/ui';
import { Download } from '@churngrid/ui/icons';
import Link from 'next/link';
import { Fragment, useEffect, useRef, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, save, useForm, valuesOf } from '../../../../lib/ask.ts';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import type { Stage } from '../../../../lib/models.tsx';
import { many, number } from '../../../../lib/sources.ts';
import { day } from '../../../../lib/time.ts';

/** Asks for a code first where one is needed. Undefined when the person thinks better of it. */
export type Guard = <T>(work: () => Promise<T>) => Promise<T | undefined>;
export interface RequestPage {
  id: string;
  kind: 'export' | 'erasure';
  state: 'looking' | 'choosing' | 'ready' | 'waiting' | 'done' | 'failed';
  working: boolean;
  /** Such as ERA-001, once somebody has confirmed it. */
  name: string | null;
  goal: string;
  noun: string;
  record: string | null;
  /** The ways to write its ID that are still somewhere, and whether somebody said that it is the same one. */
  alike: Like[];
  /** How many there are of them, because not all are shown. */
  ways: { same: number; other: number; open: number };
  found: Found | null;
  counts: { rows: number; scores: number; versions: { goal: string; number: number }[] } | null;
  problem: string | null;
  person: string;
  at: string;
  ended: string | null;
  progress: { percent: number; doing: string | null } | null;
}
interface Like {
  id: string;
  name: string | null;
  places: { where: keyof typeof WHERE; from: string; to: string }[];
  same: boolean | null;
}
const WHERE = {
  copies: 'In your data',
  runs: 'In scoring runs',
  waiting: 'Sent by another system, and in no copy yet',
  sent: 'Sent by another system',
  learned: 'Learned from by a version',
  reports: 'In a monthly report',
  single: 'Scored one at a time',
  batches: 'Scored in a file or a batch',
  actions: 'With an action',
  hubspot: 'Asked about by HubSpot',
};
interface Found {
  name: string | null;
  /** False when rows of other tables count as somebody else's, because this ID was only used by hand. */
  joined?: boolean;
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
  /** Tables that keep out IDs that are nearly that of an erased record, and how many rows of the last copy that was. */
  out: { table: string; name: string; rows: number }[];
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
  const { page, problem, read } = useLive<RequestPage>(`${at}/request?id=${encodeURIComponent(id)}`);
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

  const choosing = page?.state === 'choosing';
  const open = page?.alike.filter((l) => l.same === null) ?? [];
  // A program that went wrong can have written thousands. They are asked about a few at a time
  const others = (page?.ways.open ?? 0) - open.length;
  const hidden = many(others, 'ID that is not shown', 'IDs that are not shown');
  const [rest, setRest] = useState('next');
  const missing = open.filter((l) => faults[l.id]);
  const first = choosing ? open[0]?.id : undefined;
  const asked = useRef(first);
  useEffect(() => {
    // The next ones are there, and whoever pressed the button is still at the end of the last ones
    if (asked.current && first && asked.current !== first) form.current?.querySelector('input')?.focus();
    asked.current = first;
  }, [first]);
  const choose = () =>
    run(async () => {
      const said = new FormData(form.current ?? undefined);
      const those = (what: string) => open.filter((l) => said.get(l.id) === what).map((l) => l.id);
      try {
        const all = others > 0 && rest !== 'next' ? { rest } : {};
        await ask(`${at}/choose`, { id, same: those('same'), other: those('other'), ...all }, me.token);
        setRest('next');
      } finally {
        // Also when it is refused: the answer to an earlier try can have got lost
        await read();
      }
    });

  const found = page?.state === 'ready' ? page.found : null;
  const failed = problem || (page?.state === 'failed' ? page.problem : '');
  // The ID, once it is found, also for somebody who typed a name
  const record = page?.record ?? '';
  const who = (
    <>
      {found?.name && found.name !== record && (
        <>
          <span className="wrap">{found.name}</span>,{' '}
        </>
      )}
      <Id>{record}</Id>
    </>
  );
  const erasing = kind === 'erasure';
  return (
    <Dialog
      open
      // One press beside it would throw away every answer. “Cancel” still does
      onClose={busy || choosing ? undefined : close}
      title={
        choosing
          ? `Which of these is the same ${noun}?`
          : erasing
            ? `Erase this ${noun}?`
            : `Everything held about this ${noun}`
      }
      about={erasing && found ? <>{who}. This cannot be undone.</> : who}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            {(erasing || choosing) && !failed ? 'Cancel' : 'Close'}
          </Button>
          {choosing && (
            <Button kind="primary" type="submit" form="whose" busy={busy}>
              Continue
            </Button>
          )}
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
        <div role="status" className={found || choosing || failed ? 'sr' : undefined}>
          {found
            ? `The search is finished. Read what ${erasing ? 'would be erased' : 'is held'}.`
            : choosing
              ? `Say whose each ID is. ${others > 0 ? `${number(others)} more come after these.` : 'Then the search goes on.'}`
              : !failed && (page?.progress?.doing ?? 'Waits until other work here has finished')}
        </div>
        {failed && <Message tone="bad">{failed}</Message>}
        {message && <Message tone="bad">{message}</Message>}
        {choosing && (
          <form
            id="whose"
            ref={form}
            className="stack"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              choose();
            }}
          >
            <p>
              {page.ways.same + page.ways.other > 1
                ? `${many(page.ways.open, 'ID is', 'IDs are')} left.${others > 0 ? ` Here are the next ${open.length}.` : ''} What you said about the others is kept.`
                : `${page.ways.open === 1 ? 'Another ID is' : `${number(page.ways.open)} other IDs are`} written nearly like this one. ChurnGrid cannot tell ${page.ways.open === 1 ? 'whether it is' : 'which are'} the same ${noun}, so please say. Whoever you call somebody else is left alone.${others > 0 ? ` Here are the first ${open.length}. So many usually come from a program that went wrong.` : ''}`}
            </p>
            {page.alike
              .filter((l) => l.id === record)
              .map((like) => (
                <div key={like.id} className="which">
                  <div className="lab">
                    <Called like={like} />
                  </div>
                  <div className="hint">The one that you asked for</div>
                  <div className="hint">{placesOf(like)}</div>
                </div>
              ))}
            {open.map((like) => (
              <Whose
                key={like.id}
                {...{ like, noun }}
                error={
                  like.id === missing[0]?.id
                    ? `${faults[like.id]}${missing.length > 1 ? ` ${missing.length - 1} more below ${missing.length === 2 ? 'has' : 'have'} no answer.` : ''}`
                    : undefined
                }
              />
            ))}
            {others > 0 && (
              <div className="which">
                <Field label={hidden}>
                  <Choice
                    label={`What to do about the ${hidden}`}
                    value={rest}
                    onChange={setRest}
                    options={[
                      { value: 'next', label: 'Show me the next ones' },
                      { value: 'same', label: `All the same ${noun}` },
                      { value: 'other', label: 'All somebody else' },
                    ]}
                  />
                </Field>
              </div>
            )}
          </form>
        )}
        {!found && !choosing && !failed && (
          <div>
            <Progress percent={page?.progress?.percent ?? 0} label="How far the search is" />
            <p className="hint">This can take a few minutes when there are many copies.</p>
          </div>
        )}
        {page &&
          found &&
          (erasing ? <WhatGoes {...{ page, found, noun }} /> : <WhatIsHeld {...{ page, found, noun }} />)}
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
            <Field
              label={
                <>
                  Type <Id>{record}</Id> to confirm
                </>
              }
              error={faults.typed}
            >
              <TextField name="typed" autoCapitalize="none" autoComplete="off" spellCheck={false} />
            </Field>
          </form>
        )}
      </div>
    </Dialog>
  );
}

/** As it is written, also when only a space tells it from another one. */
const Id = ({ children }: { children: string }) => <span className="wrap exact">{children}</span>;
/** `more` are not listed. */
const Ids = ({ of, more }: { of: string[]; more: number }) =>
  all.formatToParts(more > 0 ? [...of, `${number(more)} more`] : of).map(({ type, value }, i, { length }) =>
    // biome-ignore lint/suspicious/noArrayIndexKey: the words between them are the same
    type === 'element' && !(more > 0 && i === length - 1) ? <Id key={i}>{value}</Id> : value,
  );
/** One ID, and where it is. */
const Called = ({ like }: { like: Like }) => (
  <>
    <span className="mono">
      <Id>{like.id}</Id>
    </span>{' '}
    <span className="wrap">{like.name}</span>
  </>
);
const placesOf = ({ places }: Like) =>
  places
    // What waits for a copy was sent as well
    .filter(({ where }) => !(where === 'sent' && places.some((p) => p.where === 'waiting')))
    .map(({ where, from, to }) => (
      <Fragment key={where}>
        {WHERE[where]}, {from === to ? day(from) : `${day(from)} to ${day(to)}`}
        <br />
      </Fragment>
    ));
/** One that is nearly the same. Nothing is chosen for anybody, because nothing in the data says who it is. */
const Whose = ({ like, noun, error }: { like: Like; noun: string; error: string | undefined }) => (
  <div className="which">
    <Field label={<Called like={like} />} hint={placesOf(like)} error={error}>
      <Choice
        name={like.id}
        label={`Who ${like.id}${like.name ? `, ${like.name},` : ''} is`}
        options={[
          { value: 'same', label: `The same ${noun}` },
          { value: 'other', label: 'Somebody else' },
        ]}
      />
    </Field>
  </div>
);

/** With the column that says so, because a join that nobody meant can bring in rows of others. */
const rowsIn = ({ tables }: Found) =>
  all.format(tables.map((t) => `${many(t.all, 'row')} in ${t.name} (by ${all.format(t.by)})`));

const idsOf = ({ alike }: RequestPage, same: boolean) => alike.filter((l) => l.same === same).map((l) => l.id);
/** What somebody said about them just now. */
const Same = ({ page, noun }: { page: RequestPage; noun: string }) => {
  const ids = idsOf(page, true);
  return (
    ids.length > 1 && (
      <li>
        Everything under <Ids of={ids} more={page.ways.same - ids.length} />, which are the same {noun}.
      </li>
    )
  );
};
const NOT_JOINED = 'Rows of other tables with this ID, because they are about the one that you called somebody else.';
/** What is about somebody else, or could be, and so is not touched. */
const Others = ({ page, found }: { page: RequestPage; found: Found }) => {
  const ids = idsOf(page, false);
  return (
    ids.length > 0 && (
      <>
        <li>
          Everything under <Ids of={ids} more={page.ways.other - ids.length} />, whom you called somebody else, and rows
          of other tables that write the ID in yet another way, because nobody can say whose they are.
        </li>
        {found.joined === false && <li>{NOT_JOINED}</li>}
      </>
    )
  );
};

type Shown = { page: RequestPage; found: Found; noun: string };
function WhatIsHeld({ page, found, noun }: Shown) {
  const scores = some([
    [found.scores, 'score'],
    [found.single, 'single score'],
  ]);
  return (
    <>
      <ul>
        <Same page={page} noun={noun} />
        {found.tables.length > 0 && <li>{rowsIn(found)}, over all copies.</li>}
        {scores && <li>{scores}, with the reasons.</li>}
        {found.actions > 0 && <li>{many(found.actions, 'action')}.</li>}
        {found.later > 0 && <li>What another system sent about it.</li>}
        {found.reports.length > 0 && <li>Which monthly reports name it.</li>}
        {found.versions.length > 0 && <li>Which versions learned from it.</li>}
      </ul>
      {idsOf(page, false).length > 0 && (
        <div>
          <h3>Not in it</h3>
          <ul>
            <Others page={page} found={found} />
          </ul>
        </div>
      )}
      <p className="hint">
        One file in a format that people and programs can read (JSON). It holds personal data, so think about where you
        keep it. The copy here is deleted once you close this.
      </p>
    </>
  );
}

function WhatGoes({ page, found, noun }: Shown) {
  const { goal } = page;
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
        <h3>Will be erased</h3>
        <ul>
          <Same page={page} noun={noun} />
          {found.tables.length > 0 && <li>{rowsIn(found)}, over all copies.</li>}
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
        <h3>Stays</h3>
        <ul>
          <li>
            {found.versions.length === 0
              ? 'Every version. None learned from it.'
              : `What was learned from it, by ${learned}. A version keeps patterns and not rows, but it still has to be replaced within 30 days. After that it cannot be put live.`}
          </li>
          <Others page={page} found={found} />
          <li>
            The ID in the audit trail, and nothing else about this {noun}. If your IDs are names or email addresses,
            they stay readable there.
          </li>
        </ul>
      </div>
      <p>
        <strong>Kept out from now on.</strong> Rows that come later with this ID, or with one that is nearly the same,
        such as 00123 for 123. The page of the source says how many they were.
        {idsOf(page, false).length > 0 && ' Whoever you called somebody else is never kept out.'}
      </p>
      <StillToDo />
      <p className="hint">
        This can take a few minutes, and nothing else runs in this workspace meanwhile. Nobody can stop it once it has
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
