'use client';
import { capital } from '@churngrid/contract';
import { Button, Dialog, Dropdown, Field, Message, Table, TextArea, TextField } from '@churngrid/ui';
import { useRef, useState } from 'react';
import { useAt } from './add-file.tsx';
import { ask, useForm } from './ask.ts';
import type { NewQuestion, RecipePage } from './recipe.ts';
import { many, number } from './sources.ts';

type Kind = NewQuestion['ask'];
/** Questions that suit most firms. Anybody can write their own. */
const readyFor = (noun: string): (Pick<NewQuestion, 'name' | 'ask' | 'question' | 'choices'> & { key: string })[] => [
  {
    key: 'unhappy',
    name: `${capital(noun)} sounds unhappy`,
    ask: 'yes_no',
    question: `Does the ${noun} sound unhappy with the service in this note?`,
    choices: [],
  },
  {
    key: 'topic',
    name: 'What the note is about',
    ask: 'choice',
    question: 'What is this note mainly about?',
    choices: ['Price', 'Service quality', 'Routine request', 'Something else'],
  },
  {
    key: 'urgency',
    name: 'How urgent it is',
    ask: 'score',
    question: 'How urgent is this note?',
    choices: [
      'It can wait',
      'It should be done this week',
      'It should be done today',
      'It holds work up',
      'Work has stopped',
    ],
  },
];
const OWN = 'own';
const KINDS = [
  { value: 'yes_no', label: 'Yes or no' },
  { value: 'choice', label: 'One of several' },
  { value: 'score', label: 'A score from 1 to 5' },
];

interface Tried {
  shown: { note: string; answer: { value: number; sure: number } | null }[];
  stop: 'refused' | 'busy' | 'away' | 'limit' | null;
  notes: number;
  pounds: number;
}
const STOPPED = {
  refused: 'Jev refused the key. An Owner or Admin can replace it under Connections.',
  busy: 'Jev is busy. Try again in a minute.',
  away: 'Jev does not answer. Try again in a few minutes.',
  limit: 'The monthly limit is reached. An Owner or Admin can raise it under Connections.',
};

/** A question about every note, tried on a few of them before it becomes a step (FR-58). */
export function AskJev(props: {
  page: RecipePage;
  token: string;
  onClose: () => void;
  add: (question: NewQuestion) => Promise<void>;
}) {
  const { page, onClose } = props;
  const at = useAt();
  const { noun } = page.goal.question;
  const all = readyFor(noun);
  const [source, setSource] = useState('0');
  const [which, setWhich] = useState(all[0]?.key ?? OWN);
  const [own, setOwn] = useState({ name: '', ask: 'yes_no' as Kind, question: '', lines: '' });
  const [tried, setTried] = useState<Tried>();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run, clear } = useForm(form);
  const answered = tried?.shown.filter((s) => s.answer).length ?? 0;
  const ready = all.find((q) => q.key === which);
  const place = page.texts[Number(source)];
  /** Whatever changes, the answers were about something else. */
  const set = (change: (value: string) => void) => (value: string) => {
    setTried(undefined);
    clear();
    change(value);
  };
  const edit = (what: keyof typeof own) => set((value: string) => setOwn({ ...own, [what]: value }));
  const question = (): NewQuestion => {
    const { name, ask, question, choices } = ready ?? {
      ...own,
      choices:
        own.ask === 'yes_no'
          ? []
          : own.lines
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean),
    };
    return { table: place?.table ?? '', column: place?.column ?? '', name, ask, question, choices };
  };
  const tryIt = () =>
    run(async () => {
      setTried(await ask<Tried>(`${at}/recipe/try`, { goal: page.goal.id, question: question() }, props.token));
    });
  const said = ({ value, sure }: { value: number; sure: number }) => {
    const { ask, choices } = question();
    const words =
      ask === 'yes_no' ? (value ? 'Yes' : 'No') : ask === 'score' ? `${value + 1}, ${choices[value]}` : choices[value];
    return (
      <span className="wrap">
        <strong>{words}</strong> <span className="muted small nowrap">{number(Math.round(100 * sure))}% sure</span>
      </span>
    );
  };
  return (
    <Dialog
      open
      wide
      onClose={busy ? undefined : onClose}
      title="Ask Jev about text"
      about="Jev answers one question about each note, and the answers become a fact."
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button kind={tried ? 'plain' : 'primary'} busy={busy} onClick={tryIt}>
            Try it
          </Button>
          <Button
            kind="primary"
            busy={busy && Boolean(tried)}
            why={answered > 0 ? undefined : tried ? 'None of these notes has an answer' : 'Try it on a few notes first'}
            onClick={() =>
              run(async () => {
                await props.add(question());
                onClose();
              })
            }
          >
            Add to the recipe
          </Button>
        </>
      }
    >
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          tryIt();
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        <div className="fields">
          <Field label="Text to read" error={faults.column}>
            <Dropdown
              value={source}
              options={page.texts.map((t, i) => ({ value: String(i), label: t.name }))}
              onChange={set(setSource)}
            />
          </Field>
          <Field label="Question">
            <Dropdown
              value={which}
              options={[...all.map((q) => ({ value: q.key, label: q.name })), { value: OWN, label: 'Write my own' }]}
              onChange={set(setWhich)}
            />
          </Field>
          {!ready && (
            <>
              <Field label="Kind of answer">
                <Dropdown value={own.ask} options={KINDS} onChange={edit('ask')} />
              </Field>
              <Field label="Short name" error={faults.name}>
                <TextField
                  name="name"
                  value={own.name}
                  maxLength={60}
                  placeholder="Mentions a competitor"
                  onChange={edit('name')}
                />
              </Field>
              <Field
                label="What do you want to know?"
                error={faults.question}
                hint="It is sent as you write it, so use no names."
                wide
              >
                <TextField
                  name="question"
                  value={own.question}
                  maxLength={500}
                  placeholder={`Does the ${noun} mention another supplier?`}
                  onChange={edit('question')}
                />
              </Field>
              {own.ask !== 'yes_no' && (
                <Field
                  label={
                    own.ask === 'choice' ? 'Answers, one per line' : 'What each score means, one per line, from 1 to 5'
                  }
                  error={faults.choices}
                  wide
                >
                  <TextArea name="choices" value={own.lines} rows={5} maxLength={700} onChange={edit('lines')} />
                </Field>
              )}
            </>
          )}
        </div>
        {/* What is ready can still have been added already */}
        {ready && (faults.name ?? faults.question) && <Message tone="bad">{faults.name ?? faults.question}</Message>}
        {ready && (
          <p>
            {ready.question}
            {ready.choices.length > 0 && <span className="muted"> {ready.choices.join(' / ')}</span>}
          </p>
        )}
        <span className="sr" role="status">
          {tried && `Jev answered ${answered} of ${many(tried.shown.length, 'note')}`}
        </span>
        {tried ? (
          <>
            {tried.stop && <Message tone="warn">{STOPPED[tried.stop]}</Message>}
            {!tried.stop && answered === 0 && (
              <Message tone="warn">
                Jev gave no answer about these notes, and ChurnGrid never sends the same note twice for one question.
                Change the wording under “Write my own”, then try again.
              </Message>
            )}
            <p className="small">
              Once you add it, {many(tried.notes, 'note')} {tried.notes === 1 ? 'is' : 'are'} sent, and new ones as they
              come. That costs {tried.pounds < 0.01 ? 'less than a penny' : `about £${tried.pounds.toFixed(2)}`} at
              TypeSafe’s listed price. This begins before the recipe is saved, and training waits until Jev has read
              them.
            </p>
            <p className="small">Look for names that are left in these notes before you add the question.</p>
            <Table
              label="Answers about a few notes"
              dense
              rows={tried.shown.map((s, i) => ({ ...s, key: String(i) }))}
              rowKey={(s) => s.key}
              columns={[
                { title: 'Note, as it is sent', wide: true, cell: (s) => <Note>{s.note}</Note> },
                {
                  title: 'Answer',
                  cell: (s) => (s.answer ? said(s.answer) : <span className="muted">No answer</span>),
                },
              ]}
            />
          </>
        ) : (
          <p className="muted small">
            Try it on a few notes first. They are sent to Jev, with names, emails and phone numbers masked as far as
            ChurnGrid recognises them. A name can still slip through.
          </p>
        )}
      </form>
    </Dialog>
  );
}

/** The beginning says enough of a long one, and the rest is there for whoever looks for names. */
function Note({ children }: { children: string }) {
  if (children.length <= LONG) return <span className="wrap small">{children}</span>;
  return (
    <details className="small">
      <summary className="wrap">{children.slice(0, LONG)}… (show all)</summary>
      <p className="wrap">{children}</p>
    </details>
  );
}
const LONG = 280;
