'use client';
import {
  aOf,
  type Fact,
  type FactsPreview,
  factValue,
  type PreparedRow,
  type Question,
  type Shown,
} from '@churngrid/contract';
import { Button, Dialog, Dropdown, Field, KeyValues, Message, Table } from '@churngrid/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAt } from './add-file.tsx';
import { ask, Refused } from './ask.ts';
import { Moment } from './frame.tsx';
import { useHere } from './inside.tsx';
import { whenSeen } from './live.ts';
import { isAsking, lookupNews, SERVICES } from './outside.tsx';
import type { RecipeChange, RecipePage, RecipeStep } from './recipe.ts';
import { many, number } from './sources.ts';
import { day } from './time.ts';

/** Asks until the engine has worked it out, and again when the recipe has changed. What was there stays meanwhile. */
function useLook<T>({ goal: { id: goal }, version, draft, fresh, companies, jev }: RecipePage, step: string | null) {
  const about = `${version?.number} ${draft?.at}`;
  const asking = `${isAsking(companies)} ${isAsking(jev)}`;
  const { me } = useHere();
  const at = useAt();
  const [found, setFound] = useState<{ about: string; shown: T }>();
  const [problem, setProblem] = useState('');
  const [turn, setTurn] = useState({ again: false });
  // biome-ignore lint/correctness/useExhaustiveDependencies: whoever else changes the recipe changes what it is about
  useEffect(() => {
    let gone = false;
    let stop = () => {};
    setProblem('');
    const look = async (again: boolean) => {
      try {
        const answer = await ask<{ found: T | null; problem: string | null }>(
          `${at}/recipe/look`,
          { goal, step, again },
          me.token,
        );
        if (gone) return;
        if (answer.found) setFound({ about, shown: answer.found });
        setProblem(answer.problem ?? '');
        if (answer.found || answer.problem) return;
        stop = whenSeen(() => {
          stop();
          look(false);
        }, 700);
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        if (!gone) setProblem(e.message);
      }
    };
    look(turn.again);
    return () => {
      gone = true;
      stop();
    };
  }, [at, goal, step, me.token, turn, about, fresh, asking]);
  const look = useCallback((again: boolean) => setTurn({ again }), []);
  return { found: found?.shown, about: found?.about, problem, look };
}
const Problem = ({ problem, look }: { problem: string; look: (again: boolean) => void }) =>
  problem && (
    <Message
      tone="bad"
      actions={
        <Button small onClick={() => look(true)}>
          Try again
        </Button>
      }
    >
      {problem}
    </Message>
  );

/** What one step does to real rows (FR-55). */
export function StepLook(props: {
  page: RecipePage;
  step: RecipeStep;
  why: string | undefined;
  /** Gives whether it was changed. */
  change: (change: RecipeChange) => Promise<boolean>;
  onClose: () => void;
}) {
  const { page, step, onClose } = props;
  const { found, about, problem, look } = useLook<Shown>(page, step.id);
  const outside = step.kind === 'companies' || step.kind === 'jev' ? step.kind : undefined;
  const news = outside && step.on ? lookupNews(outside, page[outside]) : undefined;
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={found?.step.title ?? step.title}
      about={found?.step.why ?? step.why}
      footer={<Button onClick={onClose}>Close</Button>}
    >
      <div className="stack">
        {!step.on && (
          <Message tone="info">
            This step is off.{' '}
            {outside
              ? `Nothing is sent to ${SERVICES[outside]} for it, unless the saved recipe or the version that is live still uses it.`
              : 'Here is what it would do.'}
          </Message>
        )}
        {news && <Message tone={news.tone}>{news.text}</Message>}
        {step.on && step.without && (
          <Message tone="info">Not used, because “{step.without}” is off. Here is what it would do.</Message>
        )}
        <Problem problem={problem} look={look} />
        {!found && !problem && <Moment />}
        {found && <Effect {...props} shown={found} about={about} failed={problem !== ''} />}
        {outside === 'jev' && found && (
          <p className="muted small">
            Not known means that there is no note from that time, or no answer about it yet. Jev reads one note at a
            time and can be wrong about any of them.
          </p>
        )}
        {outside === 'companies' && found && (
          <p className="muted small">
            Not known means that there is no usable number, or that Companies House could not say. Charities and some
            others file their accounts elsewhere.
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** `about`: which state of the recipe is shown. */
type What = { shown: Shown; about: string | undefined; failed: boolean };
function Effect(props: Parameters<typeof StepLook>[0] & What) {
  const { page, step, shown, about, why, change, failed } = props;
  const { question } = page.goal;
  const { changes, repeats, columns, join, facts, rows } = shown;
  if (step.kind === 'spellings') return <Spellings {...{ step: step.id, why, change, shown, about, failed }} />;
  return (
    <>
      {changes &&
        (changes.length > 0 ? (
          <Table
            label="IDs that are tidied"
            dense
            rows={changes}
            rowKey={(c) => c.was}
            columns={[
              { title: 'As it arrived', cell: (c) => <code className="wrap">{c.was}</code> },
              { title: 'Matches', cell: (c) => <code className="wrap">{c.becomes}</code> },
              { title: 'Rows', number: true, cell: (c) => number(c.rows) },
            ]}
          />
        ) : (
          <p className="muted">Every ID is written the same way today.</p>
        ))}
      {repeats &&
        (repeats.length > 0 ? (
          <Table
            label="Records that are there more than once"
            dense
            rows={repeats}
            rowKey={(r) => r.record_id}
            columns={[
              { title: 'ID', cell: (r) => <code className="wrap">{r.record_id}</code> },
              { title: 'Rows', number: true, cell: (r) => number(r.rows) },
            ]}
          />
        ) : (
          <p className="muted">No {question.noun} is there more than once today.</p>
        ))}
      {columns && columns.length > 0 && (
        <Table
          label="Columns this step reads"
          dense
          rows={columns}
          rowKey={(c) => `${c.table} ${c.name}`}
          columns={[
            { title: 'Column', cell: (c) => <strong className="wrap">{c.name}</strong> },
            { title: 'Table', cell: (c) => <span className="wrap">{page.tables[c.table]}</span> },
            { title: 'Rows', number: true, cell: (c) => number(c.rows) },
            { title: 'Not known', number: true, cell: (c) => number(c.blank) },
          ]}
        />
      )}
      {join && <JoinLook join={join} question={question} />}
      {facts && rows && facts.length > 0 && (
        <>
          <p className="muted small">For the first {many(rows.length, question.noun, question.nouns)} in your list.</p>
          <Facts facts={facts} rows={rows} question={question} />
          <Past facts={facts} />
        </>
      )}
    </>
  );
}

function Facts({ facts, rows, question }: { facts: Fact[]; rows: PreparedRow[]; question: Question }) {
  return (
    <Table
      label="What it works out"
      dense
      rows={rows}
      rowKey={(r) => r.record_id}
      columns={[
        { title: first(question.noun), cell: (r) => <strong className="wrap">{r.name ?? r.record_id}</strong> },
        ...facts.map((f, i) => ({
          title: f.label,
          number: f.kind === 'number',
          cell: (r: PreparedRow) => factValue(f, r.values[i]),
        })),
      ]}
    />
  );
}
const Past = ({ facts }: { facts: Fact[] }) => {
  const known = facts.find((f) => f.known_from)?.known_from;
  return known ? <p className="hint">Past values not known before {day(known)}.</p> : null;
};
const first = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

function JoinLook({ join, question: { noun, nouns } }: { join: NonNullable<Shown['join']>; question: Question }) {
  const also: [string, string][] = [];
  if (join.tidied > 0) also.push(['Only after tidying IDs', many(join.tidied, 'row')]);
  if (join.shared > 0) also.push([`IDs of more than one ${noun}, left out`, number(join.shared)]);
  if (join.clashing > 0) also.push(['IDs that are matched exactly as written', number(join.clashing)]);
  return (
    <>
      <KeyValues
        items={[['Rows', number(join.rows)], [`Rows that find their ${noun}`, number(join.matched)], ...also]}
      />
      {join.examples.length > 0 && (
        <Table
          label={`Examples, the ones without ${aOf(noun)} first`}
          dense
          rows={join.examples}
          rowKey={(e) => e.value}
          columns={[
            { title: 'As it is written', cell: (e) => <span className="wrap">{e.value}</span> },
            {
              title: first(noun),
              cell: (e) =>
                e.record_id ? (
                  <code className="wrap">{e.record_id}</code>
                ) : (
                  <span className="muted">None of your {nouns}</span>
                ),
            },
            { title: 'Rows', number: true, cell: (e) => number(e.rows) },
          ]}
        />
      )}
    </>
  );
}

function Spellings(
  props: What & {
    step: string;
    why: string | undefined;
    change: (change: RecipeChange) => Promise<boolean>;
  },
) {
  const { step, why, change, shown, about, failed } = props;
  const changes = shown.changes ?? [];
  const offered = shown.offered ?? [];
  const box = useRef<HTMLDivElement>(null);
  /** What was decided last, while the tables do not show it yet. */
  const last = useRef<{ row: number; done: string; about: string | undefined }>(undefined);
  const place = useRef<number>(undefined);
  const [busy, setBusy] = useState('');
  const [told, setTold] = useState('');
  // The row that was decided about may have moved to the other table. The one in its place gets the focus
  useEffect(() => {
    if (!last.current || (!failed && last.current.about === about)) return;
    const { row, done } = last.current;
    last.current = undefined;
    setBusy('');
    if (failed) return;
    setTold(done);
    place.current = row;
  }, [about, failed]);
  useEffect(() => {
    // Nothing can have the focus while the buttons are off
    if (busy || place.current === undefined) return;
    const rows = box.current?.querySelectorAll('tbody tr') ?? [];
    rows[Math.min(place.current, rows.length - 1)]?.querySelector('button')?.focus();
    place.current = undefined;
  }, [busy]);
  const decide = async (button: HTMLElement, was: string, becomes: string | null) => {
    const row = [...(box.current?.querySelectorAll('tbody tr') ?? [])].findIndex((r) => r.contains(button));
    const done =
      becomes === null
        ? `“${was}” is as it was suggested.`
        : was === becomes
          ? `“${was}” is kept apart.`
          : `“${was}” is merged into “${becomes}”.`;
    setBusy(was);
    last.current = { row, done, about };
    if (await change({ step, was, becomes })) return;
    last.current = undefined;
    setBusy('');
  };
  const button = (label: string, was: string, becomes: string | null) => (
    <Button
      small
      why={why}
      busy={busy === was}
      disabled={busy !== ''}
      onClick={(e) => decide(e.currentTarget, was, becomes)}
    >
      {label}
      <span className="sr"> “{was}”</span>
    </Button>
  );
  return (
    <div className="stack" ref={box}>
      <span className="sr" role="status">
        {told}
      </span>
      {changes.length > 0 ? (
        <Table
          label="Spellings that are merged"
          dense
          rows={changes}
          rowKey={(c) => c.was}
          columns={[
            { title: 'Was', cell: (c) => <span className="wrap">{c.was}</span> },
            {
              title: 'Becomes',
              cell: (c) =>
                c.was === c.becomes ? (
                  <span className="muted">Stays as it is</span>
                ) : (
                  <span className="wrap">{c.becomes}</span>
                ),
            },
            { title: 'Rows', number: true, cell: (c) => number(c.rows) },
            {
              title: 'Decide',
              number: true,
              cell: (c) => (c.was === c.becomes ? button('Undo', c.was, null) : button('Keep apart', c.was, c.was)),
            },
          ]}
        />
      ) : (
        <p className="muted">No spelling is merged.</p>
      )}
      {offered.length > 0 && (
        <>
          <h3>These look alike</h3>
          <p className="muted small">Nothing happens to them until you say that they are the same.</p>
          <Table
            label="Spellings that look alike"
            dense
            rows={offered}
            rowKey={(c) => c.was}
            columns={[
              { title: 'Written', cell: (c) => <span className="wrap">{c.was}</span> },
              { title: 'Looks like', cell: (c) => <span className="wrap">{c.becomes}</span> },
              { title: 'Rows', number: true, cell: (c) => number(c.rows) },
              { title: 'Decide', number: true, cell: (c) => button('Merge', c.was, c.becomes) },
            ]}
          />
        </>
      )}
    </div>
  );
}

/** Every fact as the model will see it, for one record at a time. */
export function FactsLook({ page, onClose }: { page: RecipePage; onClose: () => void }) {
  const { question } = page.goal;
  const { found, problem, look } = useLook<FactsPreview>(page, null);
  const [chosen, setChosen] = useState('');
  const row = found?.rows.find((r) => r.record_id === chosen) ?? found?.rows[0];
  return (
    <Dialog
      open
      wide
      onlyShows
      onClose={onClose}
      title={found ? `${many(found.facts.length, 'fact')} about each ${question.noun}` : 'Facts'}
      about={`As of today${page.draft ? ', with the changes in the draft' : ''}. This is all that a model is given.`}
      footer={<Button onClick={onClose}>Close</Button>}
    >
      <div className="stack">
        <Problem problem={problem} look={look} />
        {!found && !problem && <Moment />}
        {found && !row && <p className="muted">There is no active {question.noun} today.</p>}
        {found && row && (
          <>
            <Field
              label={first(question.noun)}
              hint={
                found.records > found.rows.length
                  ? `The first ${found.rows.length} of your ${number(found.records)} active ${question.nouns}.`
                  : undefined
              }
            >
              <Dropdown
                value={row.record_id}
                options={found.rows.map((r) => ({ value: r.record_id, label: r.name ?? r.record_id }))}
                onChange={setChosen}
              />
            </Field>
            <Table
              label="Facts"
              dense
              rows={found.facts.map((f, i) => ({ ...f, value: row.values[i] }))}
              rowKey={(f) => f.fact.key}
              columns={[
                {
                  title: 'Fact',
                  cell: (f) => (
                    <>
                      <strong className="wrap">{f.fact.label}</strong>
                      {f.fact.known_from && (
                        <div className="muted small">Past values not known before {day(f.fact.known_from)}</div>
                      )}
                    </>
                  ),
                },
                { title: 'Value', cell: (f) => <span className="wrap">{factValue(f.fact, f.value)}</span> },
                {
                  title: 'Known for',
                  number: true,
                  cell: (f) => (f.known === found.records ? 'All' : `${number(f.known)} of ${number(found.records)}`),
                },
              ]}
            />
          </>
        )}
      </div>
    </Dialog>
  );
}
