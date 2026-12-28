import { aOf } from '@churngrid/contract';
import { Button, Card, Dropdown, Field, Message, Suggest } from '@churngrid/ui';
import { Download, Trash } from '@churngrid/ui/icons';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, useForm } from '../../../../lib/ask.ts';
import { useHere } from '../../../../lib/inside.tsx';
import { type Guard, type PrivacyPage, Request, type RequestPage } from './request.tsx';

type Kind = RequestPage['kind'];
/** For when somebody asks what is held about them, or asks to be forgotten (FR-152, FR-153). */
export function AboutOne(props: { page: PrivacyPage; guard: Guard; onConfirmed: () => Promise<void> }) {
  const { questions } = props.page;
  const { me, goal: opened } = useHere();
  const at = useAt();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  // The page of a client leads here with its ID
  const [who, setWho] = useState(useSearchParams().get('record') ?? '');
  const [goal, setGoal] = useState(opened.id);
  const [kind, setKind] = useState<Kind>('export');
  const [open, setOpen] = useState<{ id: string; kind: Kind }>();
  const options = useSuggestions(goal, who);
  const { noun } = questions.find((q) => q.id === goal) ?? { noun: 'record' };

  const look = (kind: Kind) => {
    setKind(kind);
    return run(async () => {
      const made = await props.guard(() =>
        ask<{ id: string }>(`${at}/privacy/look`, { goal, record: who, kind }, me.token),
      );
      if (made) setOpen({ ...made, kind });
    });
  };
  return (
    <Card
      title={`Export or erase ${aOf(noun)}`}
      about="When somebody asks what you hold about them, or asks to be forgotten."
    >
      <form ref={form} className="stack" noValidate onSubmit={(e) => e.preventDefault()}>
        {message && <Message tone="bad">{message}</Message>}
        {questions.length > 1 && (
          <Field label="Question" hint="The ID is one of its records.">
            <Dropdown
              value={goal}
              onChange={setGoal}
              options={questions.map((q) => ({ value: q.id, label: q.name }))}
            />
          </Field>
        )}
        <Field
          label="ID or name"
          hint={`The list has those that are scored now. For any other, type the ID or the whole name exactly as your data has it.`}
          error={faults.record}
        >
          <Suggest
            name="record"
            value={who}
            onChange={setWho}
            placeholder="Start typing a name or an ID"
            options={options.map((o) => ({ value: o.id, label: o.name, ...(o.id === o.name ? {} : { note: o.id }) }))}
          />
        </Field>
        <div className="row">
          <Button icon={Download} busy={busy && kind === 'export'} disabled={busy} onClick={() => look('export')}>
            See everything held
          </Button>
          <Button icon={Trash} busy={busy && kind === 'erasure'} disabled={busy} onClick={() => look('erasure')}>
            Erase
          </Button>
        </div>
      </form>
      {open && (
        <Request
          key={open.id}
          {...open}
          {...{ noun, guard: props.guard }}
          onClose={() => setOpen(undefined)}
          onConfirmed={async () => {
            setWho('');
            await props.onConfirmed();
          }}
        />
      )}
    </Card>
  );
}

/** Active records whose name or ID is like it. Any other has to be typed in full. */
function useSuggestions(goal: string, search: string) {
  const at = useAt();
  const [found, setFound] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (!search.trim()) return setFound([]);
    let here = true;
    const soon = setTimeout(async () => {
      const answer = await ask<{ found: typeof found }>(
        `${at}/score/find?${new URLSearchParams({ goal, search: search.trim() })}`,
      ).catch(() => ({ found: [] }));
      if (here) setFound(answer.found);
    }, 150);
    return () => {
      here = false;
      clearTimeout(soon);
    };
  }, [at, goal, search]);
  return found;
}
