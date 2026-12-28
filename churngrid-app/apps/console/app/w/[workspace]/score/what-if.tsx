import { chanceOf, factValue, type Value } from '@churngrid/contract';
import { Button, Card, Dropdown, Field, Message, Slider } from '@churngrid/ui';
import { useEffect, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, keepFocus, Refused } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import type { Move, OneScore, ScoreOnePage } from '../../../../lib/scores.tsx';
import { Answer } from './answer.tsx';
import { Who } from './existing.tsx';

/** How many facts can be moved: those that push the score of this one the most. */
const MOST = 7;
/** Moves what a score is made of, to see how the version reacts (FR-84). Nothing of it is kept. */
export function WhatIf({ page, id, onWho }: { page: ScoreOnePage; id: string; onWho: (id: string) => void }) {
  const { me } = useHere();
  const at = useAt();
  const { goal, bands, moves } = page;
  const { noun } = goal.question;
  const [base, setBase] = useState<OneScore>();
  /** The newest answer, and what was moved when it was asked for. */
  const [now, setNow] = useState<{ answer: OneScore; moved: Record<string, Value> }>();
  const [moved, setMoved] = useState<Record<string, Value>>({});
  const [fault, setFault] = useState<{ text: string; moved: Record<string, Value> }>();
  useEffect(() => {
    if (!id) return;
    let here = true;
    const move = Object.entries(moved).map(([fact, value]) => ({ fact, value }));
    // Whoever drags a slider asks once it rests
    const soon = setTimeout(
      () =>
        ask<OneScore>(`${at}/score/what-if`, { goal: goal.id, id, move }, me.token).then(
          (answer) => {
            if (!here) return;
            setNow({ answer, moved });
            setFault(undefined);
            if (move.length === 0) setBase(answer);
          },
          (e) => {
            if (!(e instanceof Refused)) throw e;
            if (here) setFault({ text: e.message, moved });
          },
        ),
      move.length > 0 ? 150 : 0,
    );
    return () => {
      here = false;
      clearTimeout(soon);
    };
  }, [at, goal.id, id, me.token, moved]);
  if (!id)
    return (
      <div className="cols">
        <Who page={page} start="" hint="Nothing that you try here is kept." button="Start" onWho={onWho} />
        <Answer page={page} answer={undefined} />
      </div>
    );
  const other = (
    <Button small kind="plain" onClick={() => onWho('')}>
      Another {noun}
    </Button>
  );
  const problem = fault?.moved === moved ? fault.text : '';
  if (!base || !now)
    return problem ? (
      <Message tone="bad" actions={other}>
        {problem}
      </Message>
    ) : (
      <Moment />
    );
  const facts = base.reasons
    .flatMap(({ fact, value }) => {
      const move = moves.find((m) => m.fact === fact);
      return move && canMove(move) ? [{ move, value }] : [];
    })
    .slice(0, MOST);
  const last = Object.keys(moved).at(-1);
  const count = Object.keys(moved).length;
  const goes =
    now.moved === moved
      ? `The chance goes from ${chanceOf(base.chance, bands)} to ${chanceOf(now.answer.chance, bands)}.`
      : problem
        ? ''
        : 'Working out the chance.';
  return (
    <div className="cols">
      <Card
        title={base.name ?? id}
        about={`Move a fact and watch the chance. This shows how the version reacts. It does not prove that changing the fact would change what happens.`}
        actions={
          <>
            <Button
              small
              disabled={count === 0}
              onClick={() => {
                setMoved({});
                keepFocus();
              }}
            >
              Reset
            </Button>
            {other}
          </>
        }
      >
        <div className="stack">
          {problem && !last && <Message tone="bad">{problem}</Message>}
          {facts.map(({ move, value }) => (
            <Fact
              key={move.fact}
              move={move}
              was={value}
              value={move.fact in moved ? (moved[move.fact] ?? null) : value}
              // On a phone the answer is far below, so the fact that was moved last says it too
              does={move.fact === last ? goes : ''}
              problem={move.fact === last ? problem : ''}
              onChange={(to) => setMoved(({ [move.fact]: _, ...all }) => ({ ...all, [move.fact]: to }))}
            />
          ))}
        </div>
      </Card>
      <Answer
        page={page}
        answer={now.answer}
        title={count === 0 ? 'As it is now' : 'What-if'}
        about={
          count === 0
            ? 'Nothing is moved yet. A what-if is never kept as a score.'
            : `It was ${chanceOf(base.chance, bands)}. A what-if is never kept as a score.`
        }
      />
    </div>
  );
}

const canMove = ({ kind, low, high, values }: Move) =>
  kind === 'number' ? low !== null && high !== null && low < high : kind === 'yes_no' || values.length > 1;

function Fact(props: {
  move: Move;
  was: Value;
  value: Value;
  does: string;
  problem: string;
  onChange: (value: Value) => void;
}) {
  const { move, was, value, does, problem, onChange } = props;
  const say = (v: Value) => factValue(move, v);
  const changed = value !== was;
  const hint = changed && `In the data: ${say(was)}. ${does}`;
  if (move.kind !== 'number') {
    const options =
      move.kind === 'yes_no'
        ? [
            { value: 'true', label: 'Yes' },
            { value: 'false', label: 'No' },
          ]
        : [...new Set([...move.values, ...(typeof was === 'string' ? [was] : [])])];
    return (
      <Field label={move.label} hint={hint} error={problem}>
        <Dropdown
          options={options}
          placeholder="Unknown"
          value={value === null ? '' : String(value)}
          onChange={(v) => onChange(move.kind === 'yes_no' ? v === 'true' : v)}
        />
      </Field>
    );
  }
  const figure = (v: Value) => (typeof v === 'number' ? v : (move.low ?? 0));
  const [least, most] = [Math.min(move.low ?? 0, figure(was)), Math.max(move.high ?? 0, figure(was))];
  const step = move.unit === 'count' || most - least > 40 ? 1 : most - least > 4 ? 0.1 : 0.01;
  return (
    <Field label={move.label} aside={say(value)} hint={hint} error={problem}>
      <Slider
        min={Math.floor(least / step) * step}
        max={Math.ceil(most / step) * step}
        step={step}
        value={figure(value)}
        says={say}
        onChange={(v) => onChange(Number(v.toFixed(2)))}
      />
    </Field>
  );
}
