'use client';
import { can, whoCan } from '@churngrid/contract';
import { Badge, Button, Card, Dialog, Field, Head, Message, TextField, useToast } from '@churngrid/ui';
import { useRef, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { useAgain } from '../../../../lib/again.tsx';
import { ask, useForm, valuesOf } from '../../../../lib/ask.ts';
import { LookupStatus, type Lookups, lookupNews } from '../../../../lib/companies.tsx';
import { Moment } from '../../../../lib/frame.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import { useQuestion } from '../../../../lib/question.tsx';
import { number } from '../../../../lib/sources.ts';
import { day } from '../../../../lib/time.ts';

type Companies = Exclude<Lookups, 'off'> & { person: string; at: string; known: number };

const PROBLEMS = { refused: 'Key refused', away: 'Not answering', broken: 'Interrupted' };

/** Services outside ChurnGrid, each off until somebody connects it with a key of their own. */
export function Screen() {
  const { me, organisation } = useHere();
  const at = useAt();
  const say = useToast();
  const { page, problem, read } = useLive<{ companies: Companies | null }>(`${at}/outside`);
  const { consider, dialog: question } = useQuestion();
  const { guard, dialog: again } = useAgain(me);
  const [connecting, setConnecting] = useState(false);
  const why = can(organisation.role, 'keys') ? undefined : whoCan('keys');
  const companies = page?.companies;

  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const news = companies && lookupNews(companies);
  const off = () =>
    consider({
      title: 'Disconnect Companies House?',
      about:
        'The key and every answer are deleted at once. In a recipe that asks for company age and overdue accounts, those facts count as unknown from now on. Versions you have trained, and the datasets they learned from, stay as they are.',
      yes: 'Disconnect',
      danger: true,
      work: async () => {
        await ask(`${at}/outside/companies/off`, {}, me.token);
        say('Companies House disconnected');
        await read();
      },
    });
  return (
    <>
      <Head title="Connections">
        Services outside ChurnGrid that can add facts. Each is off until somebody connects it.
        {why && ' You can look at them here, but not change them.'}
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      <Card
        title="Companies House"
        about="The UK register of companies. It says how old a company is, and whether its accounts were overdue."
        actions={
          companies ? (
            <>
              <Button why={why} onClick={() => setConnecting(true)}>
                Replace the key
              </Button>
              <Button why={why} onClick={off}>
                Disconnect
              </Button>
            </>
          ) : (
            <Button kind="primary" why={why} onClick={() => setConnecting(true)}>
              Connect
            </Button>
          )
        }
      >
        <div className="stack sm">
          <LookupStatus state={companies} />
          {companies ? (
            <>
              {news && <Message tone={news.tone}>{news.text}</Message>}
              <p>
                {companies.problem ? (
                  <Badge tone="warn">{PROBLEMS[companies.problem]}</Badge>
                ) : (
                  <Badge tone="ok">Connected</Badge>
                )}{' '}
                {companies.known > 0
                  ? `Answers about ${number(companies.known)} ${companies.known === 1 ? 'company' : 'companies'} are kept.`
                  : 'No answers yet. ChurnGrid asks once “Company age and overdue accounts” is on in the recipe. That step is there when your main table has a column of company numbers.'}
              </p>
              <p className="muted small">
                Key added by {companies.person} on {day(companies.at)}. It is encrypted and never shown again.
              </p>
            </>
          ) : (
            <p>
              <Badge>Off</Badge> Nothing is sent to Companies House.
            </p>
          )}
          <p className="muted small">
            Only company numbers are sent, never names or amounts, and only once a recipe asks for these facts. Each
            answer is kept for 30 days at most.
          </p>
        </div>
      </Card>
      <KeyDialog
        key={String(connecting)}
        open={connecting}
        replacing={Boolean(companies)}
        onClose={() => setConnecting(false)}
        save={async (key) => {
          const saved = await guard(() => ask(`${at}/outside/companies`, { key }, me.token));
          if (!saved) return;
          setConnecting(false);
          say(companies ? 'Key replaced' : 'Companies House connected');
          await read();
        }}
      />
      {question}
      {again}
    </>
  );
}

function KeyDialog(props: {
  open: boolean;
  replacing: boolean;
  onClose: () => void;
  save: (key: string) => Promise<void>;
}) {
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  return (
    <Dialog
      open={props.open}
      onClose={busy ? undefined : props.onClose}
      title={props.replacing ? 'Replace the key' : 'Connect Companies House'}
      about="ChurnGrid asks with your organisation’s own key. The key is free."
      footer={
        <>
          <Button disabled={busy} onClick={props.onClose}>
            Cancel
          </Button>
          <Button kind="primary" type="submit" form="companies-key" busy={busy}>
            {busy ? 'Trying the key' : props.replacing ? 'Replace' : 'Connect'}
          </Button>
        </>
      }
    >
      <form
        id="companies-key"
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          run(() => props.save(valuesOf(form.current).key ?? ''));
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        <p>If a recipe already asks for these facts, company numbers are sent as soon as the key is accepted.</p>
        <ol>
          <li>
            Sign in, or register, at{' '}
            <a href="https://developer.company-information.service.gov.uk" target="_blank" rel="noreferrer">
              Companies House for developers
            </a>
            .
          </li>
          <li>Create an application for the live environment.</li>
          <li>Create a new key in it, of the type REST, and copy it.</li>
        </ol>
        <Field
          label="API key"
          error={faults.key}
          hint="ChurnGrid tries it first. It is encrypted and never shown again."
        >
          <TextField name="key" type="password" maxLength={400} data-first />
        </Field>
      </form>
    </Dialog>
  );
}
