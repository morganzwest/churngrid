'use client';
import { aOf, can, capital, type Question, whoCan } from '@churngrid/contract';
import { Badge, Button, Card, ColumnChart, Field, Head, Message, Slider, Tabs, useToast } from '@churngrid/ui';
import { Plus, Save } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, useForm } from '../../../../lib/ask.ts';
import { DeleteCard } from '../../../../lib/closing.tsx';
import { Moment } from '../../../../lib/frame.tsx';
import { NewQuestion, QuestionForm, type QuestionPage, useOf } from '../../../../lib/goals.tsx';
import { type Asked, useHere, useUnsaved } from '../../../../lib/here.tsx';
import { useLive } from '../../../../lib/live.ts';
import { many, number } from '../../../../lib/sources.ts';
import { Versions } from '../../../../lib/versions.tsx';

type Of = { page: QuestionPage; again: () => Promise<unknown>; why: string | undefined };

/** What is asked, in the words of the workspace, and where the lines between low, medium and high are (FR-29, FR-30). */
export function Screen() {
  const { me, organisation, workspace, read: readHere } = useHere();
  const { page, problem, read } = useLive<QuestionPage>(useOf()('questions/one'));
  // Training and going live happen on other pages, and may have changed what the list says
  const first = useRef(true);
  useEffect(() => {
    if (first.current) readHere();
    first.current = false;
  }, [readHere]);
  // A link from the history opens a version of one or the other
  const kind = useSearchParams().get('kind');
  const [tab, setTab] = useState(kind === 'bands' ? 'bands' : 'question');
  const why = can(organisation.role, 'config') ? undefined : whoCan('config');
  const again = () => Promise.all([read(), readHere()]);
  return (
    <>
      <Head title="Question and bands">
        What is being predicted, in your own words, and where the lines between low, medium and high risk are.
        {why && ' You can look at this here, but not change it. Owners and Admins can.'}
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      {!page && !problem && <Moment />}
      {page && (
        <Tabs
          label="Question and bands"
          keep
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'question', title: 'Question', content: <Words {...{ page, again, why }} /> },
            { id: 'bands', title: 'Risk bands', content: <Lines {...{ page, again, why }} /> },
            { id: 'all', title: 'All questions', content: <All why={why} /> },
            {
              id: 'workspace',
              title: 'Workspace',
              content: <DeleteCard {...{ me, organisation, workspace, read: readHere }} />,
            },
          ]}
        />
      )}
    </>
  );
}

function Words({ page, again, why }: Of) {
  const { me, goal, to } = useHere();
  const at = useAt();
  const say = useToast();
  const element = useRef<HTMLFormElement>(null);
  const { busy, ...fault } = useForm(element);
  const { horizon } = page.question;
  const [unsaved, setUnsaved] = useState(false);
  useUnsaved(unsaved);
  // What somebody is typing stays on top of the version it began with, so that saving it says when there is a newer one
  const [form, setForm] = useState({ page, round: 0 });
  if (!unsaved && form.page !== page) setForm({ ...form, page });
  const afresh = async () => {
    await again();
    setUnsaved(false);
    setForm((f) => ({ ...f, round: f.round + 1 }));
  };
  const saved = async (number: number, now: Question) => {
    await afresh();
    if (number === form.page.number) return say('Nothing has changed');
    const later = goal.live && goal.live.horizon !== now.horizon;
    say(later ? 'Saved. Train a new version for the new number of days.' : 'Question saved');
  };
  return (
    <div className="stack">
      {goal.live && goal.live.horizon !== horizon && (
        <Message
          tone="warn"
          title={`Version ${goal.live.number} still looks ${goal.live.horizon} days ahead.`}
          actions={
            <Link className="btn sm" href={to('train')}>
              Open Train
            </Link>
          }
        >
          It answers the question it learned. Train a new version and put it live to look {horizon} days ahead.
        </Message>
      )}
      <Card
        title="In your words"
        about="These words are used on every screen and in every email. HubSpot shows the name."
        footer={
          <Button kind="primary" icon={Save} type="submit" form="question" why={why} busy={busy}>
            Save the question
          </Button>
        }
      >
        <QuestionForm
          key={`${form.page.number} ${form.round}`}
          id="question"
          form={element}
          goal={page.id}
          number={form.page.number}
          from={form.page.question}
          locked={Boolean(why)}
          fault={fault}
          onUnsaved={setUnsaved}
          onSaved={saved}
        />
      </Card>
      <Versions
        path="questions"
        kind="question"
        goal={page.id}
        title="Question"
        latest={page.number}
        why={why}
        draft={unsaved}
        restore={async (old) => {
          await ask(
            `${at}/questions/restore`,
            { goal: page.id, kind: 'question', seen: page.number, number: old },
            me.token,
          );
          await afresh();
          say(`Restored from v${old}`);
        }}
      />
    </div>
  );
}

const CROSSED = 'Medium risk has to begin below high risk.';
/** Columns of five percent. */
const WIDE = 5;
function Lines({ page, again, why }: Of) {
  const { me } = useHere();
  const at = useAt();
  const say = useToast();
  const { spread, question, bands } = page;
  const { noun, nouns } = question;
  const saved = { high: Math.round(bands.high * 100), medium: Math.round(bands.medium * 100) };
  // With the version that somebody began to move them from, so that saving says when there is a newer one
  const [moved, setMoved] = useState<{ lines: typeof saved; seen: number }>();
  const { lines, seen } = moved ?? { lines: saved, seen: page.bandsNumber };
  const { busy, faults, message, run } = useForm(useRef(null));
  const same = lines.high === saved.high && lines.medium === saved.medium;
  useUnsaved(!same);
  const crossed = lines.medium >= lines.high;
  const between = (from: number, to = 100) => (spread ?? []).slice(from, to).reduce((all, n) => all + n, 0);
  const all = between(0);
  const [high, medium] = [between(lines.high), between(Math.min(lines.medium, lines.high), lines.high)];
  const slider = (line: 'high' | 'medium', label: string) => (
    <Field
      label={label}
      aside={`${lines[line]}%`}
      error={faults[line] ?? (line === 'medium' && crossed ? CROSSED : undefined)}
    >
      <Slider
        min={1}
        max={99}
        value={lines[line]}
        disabled={Boolean(why)}
        says={(v) => `${v}%`}
        onChange={(v) => setMoved({ lines: { ...lines, [line]: v }, seen })}
      />
    </Field>
  );
  return (
    <div className="stack">
      <Card
        title="Risk bands"
        about={`${capital(aOf(noun))} is at high or medium risk from this chance on. Every screen goes by these lines as soon as they are saved. Past scoring runs keep the counts they had.`}
        footer={
          <>
            <Button
              kind="primary"
              icon={Save}
              why={why ?? (same ? 'Move a line first.' : crossed ? CROSSED : undefined)}
              busy={busy}
              onClick={() =>
                run(async () => {
                  await ask(`${at}/questions/bands`, { goal: page.id, seen, ...lines }, me.token);
                  await again();
                  setMoved(undefined);
                  say('Bands saved');
                })
              }
            >
              Save the bands
            </Button>
            {!same && !busy && (
              <Button kind="plain" onClick={() => setMoved(undefined)}>
                Put them back
              </Button>
            )}
          </>
        }
      >
        <div className="stack">
          {message && <Message tone="bad">{message}</Message>}
          <div className="fields">
            {slider('high', 'High risk from')}
            {slider('medium', 'Medium risk from')}
          </div>
          {spread && all > 0 ? (
            <>
              <p aria-live="polite">
                With these lines, {many(high, noun, nouns)} would be at high risk and {number(medium)} at medium, of{' '}
                {number(all)} scored.
              </p>
              <ColumnChart
                label={`How many ${nouns} have each chance`}
                alongName="Chance"
                valueName={`Number of ${nouns}`}
                height={190}
                write={number}
                data={Array.from({ length: 100 / WIDE }, (_, i) => {
                  const middle = i * WIDE + WIDE / 2;
                  return {
                    name: `${i * WIDE}% to ${(i + 1) * WIDE}%`,
                    value: between(i * WIDE, (i + 1) * WIDE),
                    colour: middle >= lines.high ? 'r4' : middle >= lines.medium ? 'r2' : 'ref',
                  };
                })}
              />
            </>
          ) : (
            <p className="muted">Once there are scores, this shows how many {nouns} are in each band.</p>
          )}
        </div>
      </Card>
      <Versions
        path="questions"
        kind="bands"
        goal={page.id}
        title="Risk bands"
        latest={page.bandsNumber}
        why={why}
        draft={!same}
        restore={async (old) => {
          await ask(
            `${at}/questions/restore`,
            { goal: page.id, kind: 'bands', seen: page.bandsNumber, number: old },
            me.token,
          );
          await again();
          setMoved(undefined);
          say(`Restored from v${old}`);
        }}
      />
    </div>
  );
}

function All({ why }: { why: string | undefined }) {
  const { goal, goals, openGoal } = useHere();
  const [adding, setAdding] = useState(false);
  const state = ({ versions, live }: Asked) =>
    versions === 0
      ? 'No version yet'
      : `${many(versions, 'version', 'versions')}, ${live ? `version ${live.number} live` : 'none live'}`;
  return (
    <Card
      title="Questions in this workspace"
      about="They share its sources. Each has its own data map, recipe, versions and scores."
      actions={
        <Button icon={Plus} why={why} onClick={() => setAdding(true)}>
          New question
        </Button>
      }
      flush
    >
      <ul className="list">
        {goals.map((g) => (
          <li key={g.id}>
            <div className="grow">
              <strong>{g.question.name}</strong>
              <div className="muted small">
                {state(g)}. Name for other systems: <code className="wrap">{g.slug}</code>
              </div>
            </div>
            {g.id === goal.id ? (
              <Badge tone="acc">Open now</Badge>
            ) : (
              <Button small onClick={() => openGoal(g.id)}>
                Open<span className="sr"> {g.question.name}</span>
              </Button>
            )}
          </li>
        ))}
      </ul>
      <NewQuestion open={adding} onClose={() => setAdding(false)} />
    </Card>
  );
}
