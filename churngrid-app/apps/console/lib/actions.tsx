'use client';
import {
  ACTION_KINDS,
  type ActionKind,
  type ActionOutcome,
  type ActionStatus,
  actionName,
  aOf,
  type Bands,
  can,
  capital,
  chanceOf,
  pastAlone,
  type Question,
  whoCan,
} from '@churngrid/contract';
import {
  addDays,
  Badge,
  Button,
  Choice,
  DateField,
  Dialog,
  Dropdown,
  Field,
  Message,
  Suggest,
  Table,
  TextArea,
  useToast,
} from '@churngrid/ui';
import { CircleAlert, CircleCheck, CircleDot, Clock, Pencil } from '@churngrid/ui/icons';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useAt } from './add-file.tsx';
import { ask, Refused, useForm, valuesOf } from './ask.ts';
import { Moment } from './frame.tsx';
import { useOf } from './goals.tsx';
import { useHere } from './here.tsx';
import { useLive } from './live.ts';
import { useQuestion } from './question.tsx';
import { ClientLink, type ClientsPage } from './scores.tsx';
import { many } from './sources.ts';
import { day, todayHere } from './time.ts';

/** What the API says about actions. */
interface Person {
  id: string;
  name: string;
}
export interface ActionRow {
  id: string;
  record: string;
  name: string;
  kind: ActionKind;
  note: string;
  person: Person;
  due: string;
  overdue: boolean;
  status: ActionStatus;
  outcome: ActionOutcome | null;
  doneOn: string | null;
  changes: number;
  chance: number;
  version: number | null;
  tested: boolean;
}
export interface ActionsPage {
  goal: { id: string; question: Question };
  bands: Bands;
  scored: boolean;
  actions: ActionRow[];
  found: number;
  size: number;
  counts: { open: number; done: number };
  all: { open: number; overdue: number; stayed: number; left: number };
  people: Person[];
}

/** Which one is meant, and how it was when somebody saw it. */
const seen = ({ id, changes }: ActionRow) => ({ action: id, changes });

/** For whoever may not work on actions. */
export const useWhyNot = () => {
  const { organisation } = useHere();
  return can(organisation.role, 'act') ? undefined : whoCan('act');
};
export const cameOf = ({ stay, past }: Question): Record<ActionOutcome, string> => ({
  stayed: pastAlone(stay),
  left: pastAlone(past),
  early: 'Too early to say',
});

const STATUS = { todo: ['To do', undefined, CircleDot], doing: ['In progress', 'info', Clock] } as const;
const CAME = { stayed: ['ok', CircleCheck], left: ['bad', CircleAlert], early: ['info', Clock] } as const;
function Status({ action: { status, outcome }, question }: { action: ActionRow; question: Question }) {
  if (status === 'done' && outcome) {
    const [tone, icon] = CAME[outcome];
    return (
      <Badge tone={tone} icon={icon}>
        {cameOf(question)[outcome]}
      </Badge>
    );
  }
  const [name, tone, icon] = STATUS[status === 'doing' ? 'doing' : 'todo'];
  return (
    <Badge {...(tone ? { tone } : {})} icon={icon}>
      {name}
    </Badge>
  );
}

/** A list of actions with what can be done with each. `named` is left out where they are all of one client. */
export function ActionTable(props: {
  page: ActionsPage;
  named?: boolean;
  /** Which days it shows: when each is due, when it was done, or whichever fits. */
  days: 'Due' | 'Done' | 'Due or done';
  busy: string;
  doing: (what: string, work: () => Promise<void>) => Promise<void>;
}) {
  const { page, named, busy, doing } = props;
  const { question } = page.goal;
  const { me } = useHere();
  const at = useAt();
  const say = useToast();
  const why = useWhyNot();
  const { consider, dialog } = useQuestion();
  const [open, setOpen] = useState<{ what: 'edit' | 'finish'; action: ActionRow }>();
  const start = (action: ActionRow) =>
    doing(action.id, async () => {
      try {
        await ask(`${at}/actions/start`, seen(action), me.token);
        say('Action started');
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        say(e.message, 'bad');
      }
    });
  const saved = (text: string) => {
    say(text);
    close();
  };
  // What is shown may be old, and that may be why somebody closed it
  const close = () => {
    setOpen(undefined);
    doing('', async () => {});
  };
  const settle = async (action: ActionRow, to: 'reopen' | 'remove', text: string) => {
    try {
      await ask(`${at}/actions/${to}`, seen(action), me.token);
      say(text);
    } finally {
      close();
    }
  };
  const reopen = (action: ActionRow) =>
    consider({
      title: 'Reopen this action?',
      about: 'Its outcome and the day of the contact are cleared, and “Did it work?” no longer counts it.',
      yes: 'Reopen',
      work: () => settle(action, 'reopen', 'Action reopened'),
    });
  const remove = (action: ActionRow) => {
    setOpen(undefined);
    consider({
      title: 'Remove this action?',
      about: `${actionName(action.kind, question.noun)}: ${action.name}. For one that was made by mistake. If somebody was in touch, finish it instead.`,
      yes: 'Remove',
      danger: true,
      work: () => settle(action, 'remove', 'Action removed'),
    });
  };
  const buttons = (action: ActionRow) => {
    // Said to whoever cannot see which row the button is in
    const which = named ? action.name : actionName(action.kind, question.noun);
    const about = <span className="sr">: {which}</span>;
    return (
      <span className="row tight">
        {action.status === 'todo' && (
          <Button small why={why} busy={busy === action.id} onClick={() => start(action)}>
            Start{about}
          </Button>
        )}
        {action.status !== 'done' && (
          <Button small why={why} onClick={() => setOpen({ what: 'finish', action })}>
            Finish{about}
          </Button>
        )}
        {action.status !== 'done' && (
          <Button
            small
            why={why}
            icon={Pencil}
            label={`Edit: ${which}`}
            onClick={() => setOpen({ what: 'edit', action })}
          />
        )}
        {action.status === 'done' && (
          <Button small why={why} onClick={() => setOpen({ what: 'finish', action })}>
            Change the outcome{about}
          </Button>
        )}
        {action.status === 'done' && (
          <Button small why={why} onClick={() => reopen(action)}>
            Reopen{about}
          </Button>
        )}
      </span>
    );
  };
  return (
    <>
      <Table
        label="Actions"
        rows={page.actions}
        rowKey={(a) => a.id}
        columns={[
          {
            title: named ? capital(question.noun) : 'Action',
            cell: (a) => (
              <>
                {named ? (
                  <ClientLink id={a.record}>{a.name}</ClientLink>
                ) : (
                  <strong>{actionName(a.kind, question.noun)}</strong>
                )}
                <div className="muted small wraps">
                  {[named && actionName(a.kind, question.noun), a.note].filter(Boolean).join('. ')}
                </div>
              </>
            ),
          },
          {
            title: 'Chance when created',
            cell: (a) => `${chanceOf(a.chance, page.bands)}${a.version === null ? '' : `, version ${a.version}`}`,
          },
          { title: 'Owner', cell: (a) => a.person.name },
          {
            title: props.days,
            cell: (a) =>
              a.doneOn ? (
                `${props.days === 'Done' ? '' : 'Done '}${day(a.doneOn)}`
              ) : a.overdue ? (
                <Badge tone="warn" icon={Clock}>
                  Overdue, {day(a.due)}
                </Badge>
              ) : (
                day(a.due)
              ),
          },
          { title: 'Status', cell: (a) => <Status action={a} question={question} /> },
          { title: 'What you can do', actions: true, cell: buttons },
        ]}
      />
      {open?.what === 'finish' && <Finish {...{ page, action: open.action }} onClose={close} onDone={saved} />}
      {open?.what === 'edit' && (
        <Plan
          title="Edit action"
          about={open.action.name}
          {...{ page, action: open.action }}
          onClose={close}
          onRemove={() => remove(open.action)}
          save={async (form) => {
            await ask(`${at}/actions/change`, { ...seen(open.action), ...form }, me.token);
            saved('Action saved');
          }}
        />
      )}
      {dialog}
    </>
  );
}

function Finish(props: { page: ActionsPage; action: ActionRow; onClose: () => void; onDone: (text: string) => void }) {
  const { page, action, onClose, onDone } = props;
  const { me } = useHere();
  const at = useAt();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const outcomes = cameOf(page.goal.question);
  return (
    <Dialog
      open
      onClose={busy ? undefined : onClose}
      title={action.status === 'done' ? 'Change the outcome' : 'Finish this action'}
      about={`${actionName(action.kind, page.goal.question.noun)}: ${action.name}`}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" form="finish-action" busy={busy}>
            {action.status === 'done' ? 'Save' : 'Finish'}
          </Button>
        </>
      }
    >
      <form
        id="finish-action"
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            await ask(`${at}/actions/finish`, { ...seen(action), ...valuesOf(form.current) }, me.token);
            onDone(action.status === 'done' ? 'Outcome saved' : 'Action finished');
          });
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        <Field
          label="When was it done?"
          error={faults.on}
          hint={`The day you were in contact. “Did it work?” follows the ${page.goal.question.noun} from there.`}
        >
          <DateField name="on" defaultValue={action.doneOn ?? todayHere()} />
        </Field>
        <Field label="How did it turn out?" hint="You can come back and change this once you know.">
          <Choice
            label="How did it turn out?"
            name="outcome"
            defaultValue={action.outcome ?? 'early'}
            options={(['early', 'stayed', 'left'] as const).map((value) => ({ value, label: outcomes[value] }))}
          />
        </Field>
      </form>
    </Dialog>
  );
}

interface PlanForm {
  kind: string;
  owner: string;
  due: string;
  note: string;
}
/** What to do, who does it and by when. `children` come first, such as whom it is about. */
function Plan(props: {
  title: string;
  about?: string;
  page: ActionsPage;
  action?: ActionRow;
  /** Shown first in the list of people, as each one's own account manager. */
  managers?: boolean;
  submit?: string;
  onClose: () => void;
  /** For one that is there already. */
  onRemove?: () => void;
  save: (form: PlanForm) => Promise<void>;
  children?: (faults: Record<string, string>) => ReactNode;
}) {
  const { page, action, onClose, save } = props;
  const { me } = useHere();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  const { noun } = page.goal.question;
  const gone = action && !page.people.some((p) => p.id === action.person.id) ? [action.person] : [];
  return (
    <Dialog
      open
      onClose={busy ? undefined : onClose}
      title={props.title}
      about={props.about}
      footer={
        <>
          {props.onRemove && (
            <Button disabled={busy} onClick={props.onRemove}>
              Remove
            </Button>
          )}
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" form="action-plan" busy={busy}>
            {props.submit ?? 'Save'}
          </Button>
        </>
      }
    >
      <form
        id="action-plan"
        ref={form}
        className="fields"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const { kind = '', owner = '', due = '', note = '' } = valuesOf(form.current);
          run(() => save({ kind, owner, due, note }));
        }}
      >
        {message && (
          <div className="f wide">
            <Message tone="bad">{message}</Message>
          </div>
        )}
        {props.children?.(faults)}
        <Field label="What to do" wide error={faults.kind}>
          <Dropdown
            name="kind"
            defaultValue={action?.kind ?? 'call'}
            options={ACTION_KINDS.map((kind) => ({ value: kind, label: actionName(kind, noun) }))}
          />
        </Field>
        <Field label="Owner" error={faults.owner}>
          <Dropdown
            name="owner"
            defaultValue={action?.person.id ?? (props.managers ? MANAGERS : me.id)}
            options={[
              ...(props.managers ? [{ value: MANAGERS, label: 'Each account manager' }] : []),
              ...[...gone, ...page.people].map((p) => ({
                value: p.id,
                label: p.id === me.id ? `${p.name} (you)` : p.name,
              })),
            ]}
          />
        </Field>
        <Field label="Due" error={faults.due}>
          <DateField name="due" defaultValue={action?.due ?? addDays(todayHere(), 7)} />
        </Field>
        <Field label="Note" wide error={faults.note} hint="Everyone in the workspace can read it.">
          <TextArea name="note" maxLength={500} defaultValue={action?.note ?? ''} />
        </Field>
      </form>
    </Dialog>
  );
}
const MANAGERS = ' ';

/** Whom a new action is about: these, or whoever is chosen when none are given. */
export type Whom = { id: string; name: string }[];
/** Read afresh each time, because people come and go. */
export function NewAction(props: { whom: Whom; managers?: boolean; onClose: () => void; onDone: () => void }) {
  const { whom, onClose, onDone } = props;
  const { me } = useHere();
  const at = useAt();
  const say = useToast();
  const { page, problem } = useLive<ActionsPage>(useOf()('actions'));
  const [chosen, setChosen] = useState('');
  const known = useRef(new Map<string, string>());
  if (!page)
    return (
      <Dialog open onClose={onClose} title="New action">
        {problem ? <Message tone="bad">{problem}</Message> : <Moment />}
      </Dialog>
    );
  const { noun, nouns } = page.goal.question;
  const some = whom.length > 1;
  return (
    <Plan
      title={some ? `New actions for ${many(whom.length, noun, nouns)}` : 'New action'}
      {...(whom.length === 1 && whom[0] ? { about: whom[0].name } : some ? { about: `One for each ${noun}.` } : {})}
      page={page}
      managers={Boolean(props.managers) && some}
      submit="Create"
      onClose={onClose}
      save={async ({ owner, ...form }) => {
        const records = whom.length > 0 ? whom.map((w) => w.id) : [known.current.get(chosen) ?? ''];
        if (records[0] === '')
          throw new Refused({
            status: 422,
            detail: '',
            errors: [{ field: 'record', message: `Choose ${aOf(noun)} from the list.` }],
          });
        const made = await ask<{ created: number; already: number; yours: number }>(
          `${at}/actions`,
          { goal: page.goal.id, records, owner: owner === MANAGERS ? null : owner, ...form },
          me.token,
        );
        if (made.created === 0)
          throw new Refused({
            status: 409,
            detail: some
              ? `All of these ${nouns} have the same action open already.`
              : `This ${noun} has the same action open already.`,
          });
        say(
          [
            made.created === 1 ? 'Action created' : `${made.created} actions created`,
            made.already > 0 && `${many(made.already, noun, nouns)} had this action open already`,
            made.yours > 0 &&
              `${made.yours} went to you, because no account manager could be matched to somebody who works on actions`,
          ]
            .filter(Boolean)
            .join('. '),
        );
        onDone();
      }}
    >
      {(faults) =>
        whom.length === 0 && (
          <Field label={capital(noun)} wide error={faults.record ?? faults.records}>
            <ChooseClient {...{ chosen, setChosen, known: known.current }} />
          </Field>
        )
      }
    </Plan>
  );
}

/** Suggests by name while somebody types, out of however many there are. */
function ChooseClient(props: { chosen: string; setChosen: (text: string) => void; known: Map<string, string> }) {
  const { chosen, setChosen, known } = props;
  const { goal } = useHere();
  const at = useAt();
  const [found, setFound] = useState<string[]>([]);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    // What was picked is not looked for once more
    if (known.has(chosen)) return;
    // The answer to an older search can come after that to a newer one
    let gone = false;
    const soon = setTimeout(
      () =>
        ask<ClientsPage>(`${at}/clients?${new URLSearchParams({ goal: goal.id, search: chosen })}`).then(
          ({ rows }) => {
            if (gone) return;
            const names = rows.map((r) => (r.name === r.id ? r.id : `${r.name} (${r.id})`));
            rows.forEach((r, i) => {
              known.set(names[i] ?? '', r.id);
            });
            setFound(names);
            setProblem(names.length === 0 ? 'Nothing with a score matches that.' : '');
          },
          (e: Refused) => {
            if (gone) return;
            setFound([]);
            setProblem(e.message);
          },
        ),
      200,
    );
    return () => {
      gone = true;
      clearTimeout(soon);
    };
  }, [at, goal.id, chosen, known]);
  return (
    <>
      <Suggest name="record" value={chosen} onChange={setChosen} options={found} placeholder="Type a name or an ID" />
      <p className="hint" role="status">
        {problem}
      </p>
    </>
  );
}
