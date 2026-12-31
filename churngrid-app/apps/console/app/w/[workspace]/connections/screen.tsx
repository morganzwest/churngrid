'use client';
import { can, whoCan } from '@churngrid/contract';
import { Badge, Button, Card, Dialog, Field, Head, KeyValues, Message, TextField, useToast } from '@churngrid/ui';
import { type ReactNode, useRef, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { useAgain } from '../../../../lib/again.tsx';
import { ask, useForm, valuesOf } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import { LookupStatus, type Lookups, lookupNews, type Service } from '../../../../lib/outside.tsx';
import { useQuestion } from '../../../../lib/question.tsx';
import { many, number } from '../../../../lib/sources.ts';
import { day } from '../../../../lib/time.ts';

type Connected = Exclude<Lookups, 'off'> & { person: string; at: string; known: number };
interface Page {
  companies: Connected | null;
  jev: (Connected & { limit: number; spent: number }) | null;
}

const PROBLEMS = {
  refused: 'Key refused',
  away: 'Not answering',
  broken: 'Interrupted',
  limit: 'Limit reached',
};

/** Services outside ChurnGrid, each off until somebody connects it with a key of their own. */
export function Screen() {
  const { me, organisation } = useHere();
  const at = useAt();
  const say = useToast();
  const { page, problem, read } = useLive<Page>(`${at}/outside`);
  const { consider, dialog: question } = useQuestion();
  const { guard, dialog: again } = useAgain(me);
  const [connecting, setConnecting] = useState<Service>();
  const why = can(organisation.role, 'keys') ? undefined : whoCan('keys');

  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { companies, jev } = page;
  const drop = (of: Service, done: string) => async () => {
    await ask(`${at}/outside/${of}/off`, {}, me.token);
    say(done);
    await read();
  };
  const offCompanies = () =>
    consider({
      title: 'Disconnect Companies House?',
      about:
        'The key and every answer are deleted at once. In a recipe that asks for company age and overdue accounts, those facts count as unknown from now on. Versions you have trained, and the datasets they learned from, stay as they are.',
      yes: 'Disconnect',
      danger: true,
      work: drop('companies', 'Companies House disconnected'),
    });
  const offJev = () =>
    consider({
      title: 'Switch Jev off?',
      about:
        'The key is deleted at once and nothing more is sent, apart from a few notes that may be on their way. In a recipe that asks Jev, those facts count as unknown from now on. If the version that is live uses them, its scores may change. The answers so far are kept without their text, so that no note is ever paid for twice.',
      yes: 'Switch off',
      danger: true,
      work: drop('jev', 'Jev is off'),
    });
  const save = async (of: Service, form: object, done: string) => {
    const saved = await guard(() => ask(`${at}/outside/${of}`, form, me.token));
    if (!saved) return;
    setConnecting(undefined);
    say(done);
    await read();
  };
  return (
    <>
      <Head title="Connections">
        Services outside ChurnGrid that can add facts. Each is off until somebody connects it.
        {why && ' You can look at them here, but not change them.'}
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      <Outside
        of="jev"
        title="Jev"
        about="TypeSafe’s decision model. It reads notes and messages and answers a set question about each one."
        on={jev}
        why={why}
        allow="Allow"
        stop="Switch off"
        badge="Allowed"
        connect={() => setConnecting('jev')}
        off={offJev}
        nothing="No text leaves ChurnGrid."
        kept={jev && jev.known > 0 ? `Answers about ${many(jev.known, 'note')} are kept, without the text.` : ''}
        empty="No answers yet. Ask a question in the recipe, under “Read text with Jev”."
        rules="Only the text column that a question reads is sent, one note at a time. Names, emails and phone numbers are masked as far as ChurnGrid recognises them. A name can still slip through. A question that you switch off is still asked while the version that is live uses it."
      >
        {jev && (
          <Money {...{ jev, why }} save={(limit) => ask(`${at}/outside/jev/limit`, { limit }, me.token)} read={read} />
        )}
      </Outside>
      <Outside
        of="companies"
        title="Companies House"
        about="The UK register of companies. It says how old a company is, and whether its accounts were overdue."
        on={companies}
        why={why}
        allow="Connect"
        stop="Disconnect"
        badge="Connected"
        connect={() => setConnecting('companies')}
        off={offCompanies}
        nothing="Nothing is sent to Companies House."
        kept={
          companies && companies.known > 0
            ? `Answers about ${many(companies.known, 'company', 'companies')} are kept.`
            : ''
        }
        empty="No answers yet. ChurnGrid asks once “Company age and overdue accounts” is on in the recipe. That step is there when your main table has a column of company numbers."
        rules="Only company numbers are sent, never names or amounts, and only while a recipe or the version that is live asks for these facts. Each answer is kept for 30 days at most."
      />
      <CompaniesKey
        key={`companies ${connecting}`}
        open={connecting === 'companies'}
        replacing={companies !== null}
        onClose={() => setConnecting(undefined)}
        save={(key) => save('companies', { key }, companies ? 'Key replaced' : 'Companies House connected')}
      />
      <JevKey
        key={`jev ${connecting}`}
        open={connecting === 'jev'}
        limit={jev?.limit}
        onClose={() => setConnecting(undefined)}
        save={(form) => save('jev', form, jev ? 'Key replaced' : 'Jev is allowed')}
      />
      {question}
      {again}
    </>
  );
}

/** One service: whether it is on, how its answers are coming along, and what is sent. */
function Outside(props: {
  of: Service;
  title: string;
  about: string;
  on: Connected | null;
  why: string | undefined;
  allow: string;
  stop: string;
  badge: string;
  connect: () => void;
  off: () => void;
  nothing: string;
  kept: string;
  empty: string;
  rules: string;
  children?: ReactNode;
}) {
  const { of, on, why } = props;
  const news = on && lookupNews(of, on);
  return (
    <Card
      title={props.title}
      about={props.about}
      actions={
        on ? (
          <>
            <Button why={why} onClick={props.connect}>
              Replace the key<span className="sr"> for {props.title}</span>
            </Button>
            <Button why={why} onClick={props.off}>
              {props.stop}
              <span className="sr"> {props.title}</span>
            </Button>
          </>
        ) : (
          <Button kind="primary" why={why} onClick={props.connect}>
            {props.allow}
            <span className="sr"> {props.title}</span>
          </Button>
        )
      }
    >
      <div className="stack sm">
        <LookupStatus of={of} state={on} />
        {on ? (
          <>
            {news && <Message tone={news.tone}>{news.text}</Message>}
            <p>
              {on.problem ? <Badge tone="warn">{PROBLEMS[on.problem]}</Badge> : <Badge tone="ok">{props.badge}</Badge>}{' '}
              {props.kept || (on.asking || on.problem ? 'No answers yet.' : props.empty)}
            </p>
            {props.children}
            <p className="muted small">
              Key added by {on.person} on {day(on.at)}. It is encrypted and never shown again.
            </p>
          </>
        ) : (
          <p>
            <Badge>Off</Badge> {props.nothing}
          </p>
        )}
        <p className="muted small">{props.rules}</p>
      </div>
    </Card>
  );
}

const pounds = (n: number) => `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** What Jev has cost this month, and what it may. */
function Money(props: {
  jev: { limit: number; spent: number };
  why: string | undefined;
  save: (limit: number) => Promise<unknown>;
  read: () => Promise<unknown>;
}) {
  const { jev, why } = props;
  const say = useToast();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  return (
    <>
      <KeyValues
        items={[
          [
            'Spent this month',
            `${jev.spent > 0 && jev.spent < 0.01 ? 'Less than a penny' : pounds(jev.spent)} of £${number(jev.limit)}, at TypeSafe’s listed price`,
          ],
          ['When the limit is reached', 'New notes count as unknown until the next month'],
        ]}
      />
      <form
        ref={form}
        className="fields even"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            await props.save(amount(valuesOf(form.current).limit));
            say('Limit saved');
            await props.read();
          });
        }}
      >
        <Field label="Monthly limit in pounds" error={faults.limit ?? (message || undefined)}>
          <div className="row">
            <TextField
              name="limit"
              inputMode="numeric"
              maxLength={6}
              size={6}
              disabled={why !== undefined}
              defaultValue={String(jev.limit)}
            />
            <Button type="submit" why={why} busy={busy}>
              Save
            </Button>
          </div>
        </Field>
      </form>
    </>
  );
}
/** As people write it. Whatever is no number is refused with a word about it. */
const amount = (text = '') => Number(text.replace(/[£,\s]/g, '')) || 0;

type KeyForm = { open: boolean; onClose: () => void };
function KeyDialog(
  props: KeyForm & {
    title: string;
    about: string;
    yes: string;
    save: (values: Record<string, string>) => Promise<void>;
    /** The rest of the form, with what was wrong in it. */
    more?: (faults: Record<string, string>) => ReactNode;
    children: ReactNode;
  },
) {
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  return (
    <Dialog
      open={props.open}
      onClose={busy ? undefined : props.onClose}
      title={props.title}
      about={props.about}
      footer={
        <>
          <Button disabled={busy} onClick={props.onClose}>
            Cancel
          </Button>
          <Button kind="primary" busy={busy} onClick={() => form.current?.requestSubmit()}>
            {busy ? 'Trying the key' : props.yes}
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
          run(() => props.save(valuesOf(form.current)));
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        {props.children}
        <Field
          label="API key"
          error={faults.key}
          hint="ChurnGrid tries it first. It is encrypted and never shown again."
        >
          <TextField name="key" type="password" maxLength={400} data-first />
        </Field>
        {props.more?.(faults)}
      </form>
    </Dialog>
  );
}

function CompaniesKey({
  replacing,
  save,
  ...rest
}: KeyForm & { replacing: boolean; save: (key: string) => Promise<void> }) {
  return (
    <KeyDialog
      {...rest}
      title={replacing ? 'Replace the key for Companies House' : 'Connect Companies House'}
      about="ChurnGrid asks with your organisation’s own key. The key is free."
      yes={replacing ? 'Replace' : 'Connect'}
      save={({ key = '' }) => save(key)}
    >
      <p>If a recipe already asks for these facts, company numbers are sent as soon as the key is accepted.</p>
      <ol>
        <li>
          Sign in, or register, at{' '}
          <a href="https://developer.company-information.service.gov.uk" target="_blank" rel="noreferrer">
            Companies House for developers<span className="sr"> (opens in a new tab)</span>
          </a>
          .
        </li>
        <li>Create an application for the live environment.</li>
        <li>Create a new key in it, of the type REST, and copy it.</li>
      </ol>
    </KeyDialog>
  );
}

const FIRST_LIMIT = 20;
function JevKey({
  limit,
  save,
  ...rest
}: KeyForm & { limit: number | undefined; save: (form: { key: string; limit: number }) => Promise<void> }) {
  const replacing = limit !== undefined;
  return (
    <KeyDialog
      {...rest}
      title={replacing ? 'Replace the key for Jev' : 'Allow Jev'}
      about="Jev is TypeSafe’s decision model. It answers a set question about a piece of text."
      yes={replacing ? 'Replace' : 'Allow Jev'}
      save={(form) => save({ key: form.key ?? '', limit: limit ?? amount(form.limit) })}
      more={(faults) =>
        !replacing && (
          <Field
            label="Monthly limit in pounds"
            error={faults.limit}
            hint="At TypeSafe’s listed price, a pound pays for more than 100,000 short notes. ChurnGrid stops before the limit."
          >
            <TextField name="limit" inputMode="numeric" maxLength={6} defaultValue={String(FIRST_LIMIT)} />
          </Field>
        )
      }
    >
      <p>
        You need a key from{' '}
        <a href="https://typesafe.ai" target="_blank" rel="noreferrer">
          TypeSafe<span className="sr"> (opens in a new tab)</span>
        </a>
        , which charges your organisation directly.
      </p>
      <ul>
        <li>
          Notes leave ChurnGrid for TypeSafe, which runs mainly in the United States. It names no place in the UK or EU,
          so check that this is right for what your notes hold.
        </li>
        <li>
          Names, emails and phone numbers are masked first. No list knows every name, so one can still slip through.
        </li>
        <li>
          TypeSafe asks not to be sent sensitive details, such as health. ChurnGrid does not mask those, so choose
          columns without them.
        </li>
        <li>
          TypeSafe says that it does not train on what it receives. It does not say how long it keeps it, unless you
          agree with it that nothing is kept.
        </li>
        <li>If a recipe already asks questions, its notes are sent as soon as the key is accepted.</li>
      </ul>
    </KeyDialog>
  );
}
