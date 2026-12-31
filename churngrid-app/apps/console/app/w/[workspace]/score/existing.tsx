import { can, capital, whoCan } from '@churngrid/contract';
import { Button, Card, Field, Message, Suggest } from '@churngrid/ui';
import { useEffect, useRef, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, Refused, useForm } from '../../../../lib/ask.ts';
import { useOf } from '../../../../lib/goals.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import type { OneScore, ScoreOnePage } from '../../../../lib/scores.tsx';

interface Found {
  found: { id: string; name: string }[];
}
/** A form that asks for one active client by name or by ID, and gives the ID. */
export function Who(props: {
  page: ScoreOnePage;
  start: string;
  hint: string;
  button: string;
  why?: string | undefined;
  onWho: (id: string) => Promise<void> | void;
}) {
  const { noun, nouns } = props.page.goal.question;
  const at = useOf()('score/find');
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const [who, setWho] = useState(props.start);
  const [options, setOptions] = useState<Found['found']>([]);
  useEffect(() => {
    let here = true;
    const soon = setTimeout(async () => {
      // Without suggestions it can still be typed in full
      const { found } = await find(at, who).catch(() => ({ found: [] }));
      if (here) setOptions(found);
    }, 150);
    return () => {
      here = false;
      clearTimeout(soon);
    };
  }, [at, who]);
  // The list puts the ID in the box
  const chosen = options.find((o) => o.id === who.trim() && o.id !== o.name)?.name;
  return (
    <Card>
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => props.onWho(await meant(at, who, noun, nouns)));
        }}
      >
        <Field
          label={`${capital(noun)} name or ID`}
          hint={chosen ? `${chosen}. ${props.hint}` : props.hint}
          error={faults.who}
        >
          <Suggest
            name="who"
            value={who}
            onChange={setWho}
            placeholder="Start typing"
            options={options.map((o) => ({ value: o.id, label: o.name, ...(o.id === o.name ? {} : { note: o.id }) }))}
          />
        </Field>
        {message && <Message tone="bad">{message}</Message>}
        <div className="row">
          <Button type="submit" kind="primary" busy={busy} why={props.why}>
            {props.button}
          </Button>
        </div>
      </form>
    </Card>
  );
}
const find = (at: string, search: string) => ask<Found>(`${at}&search=${encodeURIComponent(search.trim())}`);
async function meant(at: string, typed: string, noun: string, nouns: string): Promise<string> {
  const wrong = (message: string) => new Refused({ status: 422, detail: '', errors: [{ field: 'who', message }] });
  const who = typed.trim();
  if (!who) throw wrong('Enter a name or an ID.');
  const { found } = await find(at, who);
  const byId = found.find((f) => f.id === who);
  if (byId) return byId.id;
  const same = found.filter((f) => [f.id, f.name].some((is) => is.toLowerCase() === who.toLowerCase()));
  const all = same.length > 0 ? same : found;
  if (all.length > 1) throw wrong(`More than one ${noun} fits “${who}”. Choose one from the list, or enter the ID.`);
  if (!all[0]) throw wrong(`No active ${noun} fits “${who}”. Check the spelling. Only active ${nouns} are scored.`);
  return all[0].id;
}

export function Existing(props: { page: ScoreOnePage; start: string; onAnswer: (answer: OneScore) => void }) {
  const { me, organisation } = useHere();
  const at = useAt();
  const { goal } = props.page;
  return (
    <Who
      page={props.page}
      start={props.start}
      hint={`Uses everything that is known about the ${goal.question.noun}, as of now.`}
      button="Score"
      why={can(organisation.role, 'act') ? undefined : whoCan('act')}
      onWho={async (id) => props.onAnswer(await ask<OneScore>(`${at}/score`, { goal: goal.id, id }, me.token))}
    />
  );
}
