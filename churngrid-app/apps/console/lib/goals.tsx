'use client';
import { asks, type Bands, HORIZONS, MOST_QUESTIONS, PURPOSES, type Purpose, type Question } from '@churngrid/contract';
import { Button, Dialog, Dropdown, Field, Message, Pick, TextField, useToast } from '@churngrid/ui';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { useAt } from './add-file.tsx';
import { ask, type useForm } from './ask.ts';
import { useHere } from './here.tsx';
import { useGuide } from './setup.tsx';

export interface QuestionPage {
  id: string;
  question: Question;
  number: number;
  bands: Bands;
  bandsNumber: number;
  spread: number[] | null;
}

/** Where the API keeps something about the question that is open, such as `of('map')`. */
export function useOf() {
  const at = useAt();
  const { goal } = useHere();
  return (path: string, more: Record<string, string> = {}) =>
    `${at}/${path}?${new URLSearchParams({ goal: goal.id, ...more })}`;
}

type Word = 'noun' | 'nouns' | 'will' | 'past' | 'stay';
/** Each shown in a sentence, because that is where it is read later. */
const WORDS: { name: Word; label: string; hint: (now: Record<Word, string>) => string }[] = [
  { name: 'noun', label: 'One of them is called', hint: (q) => `As in “one row for each ${q.noun}”.` },
  { name: 'nouns', label: 'Several are called', hint: (q) => `As in “20 ${q.nouns}”.` },
  { name: 'will', label: 'What may happen', hint: (q) => `As in “${q.nouns} that may ${q.will}”.` },
  { name: 'past', label: 'When it has happened', hint: (q) => `As in “${q.nouns} that ${q.past}”.` },
  { name: 'stay', label: 'When it has not', hint: (q) => `As in “${q.nouns} that ${q.stay}”.` },
];
/** The words of a question, the same on its own page and in the first step of the setup guide (FR-29, FR-31). */
export function QuestionForm(props: {
  id: string;
  form: RefObject<HTMLFormElement | null>;
  goal: string;
  /** What is saved, and as which version. */
  number: number;
  from: Question;
  locked: boolean;
  fault: Omit<ReturnType<typeof useForm>, 'busy' | 'clear'>;
  onUnsaved: (unsaved: boolean) => void;
  onSaved: (number: number, question: Question) => Promise<void> | void;
}) {
  const guide = useGuide();
  const { from, locked, fault, number, goal } = props;
  const { me } = useHere();
  const at = useAt();
  const [now, setNow] = useState({ ...from, value_months: String(from.value_months) });
  const unsaved = Object.entries(from).some(([name, value]) => String(value) !== String(now[name as keyof typeof now]));
  const { onUnsaved } = props;
  useEffect(() => onUnsaved(unsaved), [onUnsaved, unsaved]);
  const field = (name: keyof typeof now, max = 40) => ({
    name,
    value: String(now[name]),
    disabled: locked,
    maxLength: max,
    onChange: (value: string) => setNow((n) => ({ ...n, [name]: value })),
  });
  // A field that is empty for a moment leaves a gap that can be seen
  const shown = { ...now };
  for (const { name } of WORDS) shown[name] = now[name].trim() || '…';
  return (
    <form
      id={props.id}
      ref={props.form}
      className="stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        fault.run(async () => {
          const months = now.value_months.trim();
          const question = { ...now, value_months: /^\d+$/.test(months) ? Number(months) : null };
          const saved = await ask<{ number: number }>(
            `${at}/questions/change`,
            { goal, seen: number, question },
            me.token,
          );
          await props.onSaved(saved.number, question as Question);
        });
      }}
    >
      {fault.message && <Message tone="bad">{fault.message}</Message>}
      <div className="fields">
        <Field
          label="Name of this question"
          hint={
            guide
              ? 'You will see this name in lists and emails.'
              : 'Other systems may ask for it by this name. If you change it, change it there too.'
          }
          error={fault.faults.name}
        >
          <TextField {...field('name', 80)} />
        </Field>
        <Field
          label="Looks ahead"
          hint="Long enough to act on, and short enough to be accurate."
          error={fault.faults.horizon}
        >
          <Dropdown
            options={HORIZONS.map((d) => ({ value: String(d), label: `${d} days` }))}
            value={String(now.horizon)}
            disabled={locked}
            onChange={(days) => setNow((n) => ({ ...n, horizon: Number(days) as Question['horizon'] }))}
          />
        </Field>
        {WORDS.map(({ name, label, hint }) => (
          <Field key={name} label={label} hint={hint(shown)} error={fault.faults[name]}>
            <TextField {...field(name)} />
          </Field>
        ))}
        <Field
          label="Months that count towards value"
          hint="Used where the data does not say how long a contract runs."
          error={fault.faults.value_months}
        >
          <TextField {...field('value_months', 3)} inputMode="numeric" />
        </Field>
      </div>
      <p className="muted">{asks({ ...shown, value_months: 1 })}</p>
    </form>
  );
}

/** What a question can begin as. */
export const PURPOSE_CHOICES = (Object.keys(PURPOSES) as Purpose[]).map((value) => ({
  value,
  title: value === 'own' ? 'Something else' : PURPOSES[value].question.name,
  note: PURPOSES[value].about,
}));

/** Adds a question and opens it. */
export function NewQuestion({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { me, goals, openGoal } = useHere();
  const at = useAt();
  const say = useToast();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const once = useRef(false);
  const add = async (purpose: Purpose) => {
    if (once.current) return;
    once.current = true;
    setBusy(true);
    setProblem('');
    try {
      const { id } = await ask<{ id: string }>(`${at}/questions`, { purpose }, me.token);
      onClose();
      // Its address comes first, and the list is read again for it. The other way round, the page of now would write the
      // question that was open into its own address, and that ends the way to the next one
      openGoal(id, 'setup');
      say('Question added');
    } catch (e) {
      setProblem((e as Error).message);
    }
    once.current = false;
    setBusy(false);
  };
  return (
    <Dialog
      open={open}
      onClose={busy ? undefined : onClose}
      title="New question"
      about="It uses the sources of this workspace, and has its own data map, recipe, versions and scores. You can change its words afterwards. It cannot be deleted yet."
      footer={
        <Button disabled={busy} onClick={onClose}>
          Cancel
        </Button>
      }
    >
      <div className="stack">
        {problem && <Message tone="bad">{problem}</Message>}
        {busy ? (
          <p role="status">Adding the question.</p>
        ) : goals.length >= MOST_QUESTIONS ? (
          <Message tone="info">This workspace has {MOST_QUESTIONS} questions, which is the most it can hold.</Message>
        ) : (
          <Pick options={PURPOSE_CHOICES} onPick={add} />
        )}
      </div>
    </Dialog>
  );
}
