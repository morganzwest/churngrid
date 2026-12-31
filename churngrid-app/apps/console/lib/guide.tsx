'use client';
import {
  asLines,
  KEY_PERMISSIONS,
  PUBLIC_CALLS,
  PUBLIC_REFUSALS,
  type PublicCall,
  type PublicCallName,
  problem,
  RETRY,
  samplesOf,
  WEBHOOK_EVENTS,
  type WebhookEvent,
} from '@churngrid/contract';
import {
  Badge,
  Button,
  Card,
  Code,
  Dropdown,
  Empty,
  Field,
  KeyValues,
  Message,
  Segmented,
  Table,
  TextArea,
  TextField,
} from '@churngrid/ui';
import { Code as CodeIcon } from '@churngrid/ui/icons';
import { useRef, useState } from 'react';
import { type Answered, callWithKey, type Refused, valuesOf } from './ask.ts';
import { useHere } from './inside.tsx';
import { Checking } from './webhooks.tsx';

const CALLS = Object.entries(PUBLIC_CALLS).map(([name, call]) => {
  const [method = '', path = ''] = name.split(' ');
  return { name: `${method} /v1${path}`, does: call.does, needs: call.needs };
});
const HIGH = WEBHOOK_EVENTS['score.high'];
/** The whole of what arrives. */
const sent = (
  type: WebhookEvent,
  { goal, data }: { goal: string | null; data: object } = WEBHOOK_EVENTS[type].example,
) => {
  const ids = { id: 'evt_01JG0V7Q5M8X2B4D6F8H0K2M4P', workspace: 'ws_01JG0V7Q5M8X2B4D6F8H0K2M4P' };
  return { id: ids.id, type, at: '2026-12-28T05:00:41.207Z', workspace: ids.workspace, goal, data };
};
/** A record that is in no source. The names are those of somebody's own columns. */
const OWN = {
  record: { client_name: 'Fernhill Facilities', employees: 85, start_date: '2025-02-01', monthly_fee: 1450 },
  related: { tickets: [{ opened_on: '2026-12-02', priority: 'High', hours: 6.5 }] },
};
const json = (value: unknown) => JSON.stringify(value, null, 2);

const KEY = 'CHURNGRID_API_KEY="cg_…"';
const SET = (
  <>
    First run <code>export {KEY}</code>, or in PowerShell <code>$env:{KEY}</code>.
  </>
);
const HOW = {
  curl: (
    <>
      In a terminal on a Mac or Linux, or in Git Bash on Windows. First run <code>export {KEY}</code>.
    </>
  ),
  python: (
    <>
      {SET} Save the code as <code>first.py</code> and run it with Python 3. It needs nothing else.
    </>
  ),
  js: (
    <>
      {SET} Save the code as <code>first.mjs</code> and run <code>node first.mjs</code>.
    </>
  ),
};

/** How another system uses this workspace. Everything about the calls comes from the contract (FR-124). */
export function Guide({ mayMakeKeys }: { mayMakeKeys: boolean }) {
  const [language, setLanguage] = useState<keyof typeof HOW>('curl');
  const [call, setCall] = useState<PublicCallName>('GET /key');
  const { goal } = useHere();
  const samples = samplesOf(location.origin, call, goal.slug);
  return (
    <div className="stack">
      <Card
        title="Make a call"
        about={`${mayMakeKeys ? 'Create a key under “API keys”.' : 'Ask an Owner or Admin for a key.'} Begin with “${PUBLIC_CALLS['GET /key'].does}”, which any key may ask.`}
      >
        <div className="stack">
          <WhichCall value={call} onChange={setCall} />
          <Segmented
            label="Language of the first call"
            options={[
              { value: 'curl', label: 'curl' },
              { value: 'python', label: 'Python' },
              { value: 'js', label: 'JavaScript' },
            ]}
            value={language}
            onChange={(l) => setLanguage(l as typeof language)}
          />
          <p className="hint">{HOW[language]}</p>
          <Code language={language === 'curl' ? 'bash' : language} name="the call">
            {samples[language].trimEnd()}
          </Code>
          <h3>The answer</h3>
          <Code language="json" name="the answer">
            {json(PUBLIC_CALLS[call].example)}
          </Code>
        </div>
      </Card>
      <Card
        title="What you can call"
        about="We only ever add fields to /v1, so let your code ignore those it does not know."
        actions={
          <a className="btn sm" href="/v1/openapi.json" download="churngrid-openapi.json">
            Download as OpenAPI
          </a>
        }
        flush
      >
        <Table
          label="Calls"
          rows={CALLS}
          rowKey={(c) => c.name}
          columns={[
            {
              title: 'Call',
              cell: (c) => <code>{c.name}</code>,
            },
            { title: 'Answers', wide: true, cell: (c) => c.does },
            { title: 'Permission', cell: (c) => (c.needs ? <code>{c.needs}</code> : 'Any key') },
          ]}
        />
      </Card>
      <Card
        title="Score a record of your own"
        about="To score one that is in no source yet, or not as it is now, send it as record instead of its record_id."
      >
        <div className="stack">
          <Code language="json" name="a record">
            {json(OWN)}
          </Code>
          <p className="hint">
            Use the names of your own tables and columns, as they are under Data map. Text, numbers, true or false, and
            days such as 2026-12-02 can be sent. A column that you leave out is unknown, and a table that you leave out
            has no rows, or is unknown if it has no dates or is matched by name. Send <code>null</code> for a table when
            you cannot tell. The answer says so under <code>warnings</code>. A field that cannot be right is refused,
            with what to do.
          </p>
        </div>
      </Card>
      <Card
        title="Score many records at once"
        about="For a list that is in no source, such as leads. It is scored in the background, and none of it is added to your records."
      >
        <div className="stack">
          <Code language="json" name="many records">
            {asLines(PUBLIC_CALLS['POST /goals/{goal}/batches'].send)}
          </Code>
          <p className="hint">
            Send one record on each line, not a list. Each needs its own ID, used once, and can bring{' '}
            <code>related</code> rows as above. At most 100,000 records, 1 MB a line and 256 MB in all. You get a{' '}
            <code>batch_id</code>. Ask for it every few seconds until <code>status</code> is <code>done</code> or{' '}
            <code>failed</code>. Records with <code>problems</code> were not scored. Everything is deleted after 7 days.
          </p>
        </div>
      </Card>
      <Card
        title="Say what has changed"
        about="For what cannot wait until the next copy, such as a new contract or a new fee."
      >
        <div className="stack">
          <Code language="json" name="a changed record">
            {json(PUBLIC_CALLS['PUT /tables/{table}/records/{id}'].send)}
          </Code>
          <p className="hint">
            Send only the columns that have changed. The others stay as they are, and <code>null</code> says that a
            value is not known. An ID that is not known adds a new record.
          </p>
          <p className="hint">
            A known record counts with the changes at once when you score it by its <code>record_id</code>. The lists
            show them, and new records are scored, after the next scoring run.
          </p>
          <p className="hint">
            Change the source as well. Its next copy replaces what you sent about records that it has, even if nobody
            was scored in between. A file is copied again only when somebody uploads a newer one.
          </p>
          <p className="hint">
            A new record stays until a copy has it, and whatever you send about it before that is added. If it never
            comes with a copy, it goes when nothing was sent about it for as long as single scores are kept. Up to 5,000
            records of a table can wait, and 2,500 of them can be new.
          </p>
        </div>
      </Card>
      <Card title="What to put in a call">
        <KeyValues
          items={[
            [
              '{goal}',
              `The question, by its name in small letters with hyphens, such as ${goal.slug}. The name can change. Its ID never does, and is in every webhook call about it.`,
            ],
            [
              '{record_id} or {id}',
              'The ID of a record, as it is in your data. Encode it if it holds more than letters and digits.',
            ],
            [
              '{table}',
              'The main table of a question, by its name under Data map. Rows of other tables, such as calls, cannot be sent this way. Encode it if it holds more than letters and digits.',
            ],
            ['{run}', 'The run_id of a scoring run, or latest.'],
            ['{batch}', 'The batch_id that you got when you sent many records at once.'],
            ['?reasons=all', 'Every reason instead of the five strongest.'],
            [
              '?limit=',
              'Lists give 50 at once, or as many as you ask for, up to 200. For more, send next_cursor back as ?cursor= until it is null.',
            ],
            ['?became_high=true', 'Only the records that were not at high risk in the run before.'],
            [
              'Idempotency-Key',
              `A header that makes it safe to ask for a score again when no answer came. ${RETRY}, and nothing is scored or kept twice.`,
            ],
          ]}
        />
      </Card>
      <Card
        title="When something is wrong"
        about="Every refusal has the same shape. “detail” says what to do, in words that you can show to somebody, and “errors” names each field that is wrong."
      >
        <Code language="json" name="the example">
          {json(
            problem('the-record-has-problems', 'Fix the fields listed and send it again.', [
              { field: 'monthly_fee', message: 'Enter a number.' },
            ]),
          )}
        </Code>
      </Card>
      <Card title="What each status means" flush>
        <Table
          label="Refusals"
          dense
          rows={Object.entries(PUBLIC_REFUSALS)}
          rowKey={([status]) => status}
          columns={[
            { title: 'Status', cell: ([status]) => <code>{status}</code> },
            { title: 'Means', wide: true, cell: ([, means]) => means },
          ]}
        />
      </Card>
      <Card
        title="Check that a webhook is genuine"
        about="ChurnGrid signs every call to your own address with the secret of that webhook."
      >
        <div className="stack">
          <Checking />
        </div>
      </Card>
      <Card
        title={`What “${HIGH.when}” sends`}
        about="A scoring run sends one call, however many records became high risk, and none if nobody did. In the first run, that is everyone at high risk."
      >
        <div className="stack">
          <Code language="json" name="what a run sends">
            {json(sent('score.high'))}
          </Code>
          <p className="hint">
            Check that the call is genuine first, and send your key to this installation’s own address only. Then ask
            for the records at <code>list</code>, with a key that has “{KEY_PERMISSIONS['scores:read']}” (
            <code>scores:read</code>).
          </p>
          <p className="hint">
            A record that is scored by itself sends a call of its own. That one has <code>score_id</code> and{' '}
            <code>record_id</code>, which is <code>null</code> for a record without an ID, and no <code>list</code>.
          </p>
          <Code language="json" name="what one record sends">
            {json(sent('score.high', HIGH.ofOne))}
          </Code>
        </div>
      </Card>
    </div>
  );
}

function WhichCall({ value, onChange }: { value: PublicCallName; onChange: (call: PublicCallName) => void }) {
  return (
    <Field label="Call">
      <Dropdown
        options={Object.entries(PUBLIC_CALLS).map(([value, { does }]) => ({ value, label: does }))}
        value={value}
        onChange={(name) => onChange(name as PublicCallName)}
      />
    </Field>
  );
}

/** Sends a real request from this page, and shows the answer as another system would get it. */
export function TryIt({ mayMakeKeys }: { mayMakeKeys: boolean }) {
  const { goal } = useHere();
  const form = useRef<HTMLFormElement>(null);
  const [call, setCall] = useState<PublicCallName>('GET /key');
  const [method = '', path = ''] = call.split(' ');
  const { sample = {}, send: body, lines }: PublicCall = PUBLIC_CALLS[call];
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<Answered>();
  const [problem, setProblem] = useState('');
  const send = async () => {
    setBusy(true);
    setProblem('');
    const { key = '', body, ...parts } = valuesOf(form.current);
    const to = path.replaceAll(/\{(\w+)\}/g, (_, part: string) => encodeURIComponent(parts[part] ?? ''));
    await callWithKey(`/v1${to}`, key, { method, ...(body === undefined ? {} : { body }) }).then(
      setAnswer,
      (e: Refused) => {
        setAnswer(undefined);
        setProblem(e.message);
      },
    );
    setBusy(false);
  };
  return (
    <div className="cols">
      <Card title="Request" about="This is a real call. The key’s “Last used” changes with it.">
        <form
          ref={form}
          className="stack"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <WhichCall
            value={call}
            onChange={(to) => {
              setCall(to);
              setAnswer(undefined);
              setProblem('');
            }}
          />
          <p className="mono">
            {method} /v1{path}
          </p>
          {Object.entries(sample).map(([part, value]) => (
            <Field key={`${call} ${part}`} label={part}>
              <TextField name={part} defaultValue={part === 'goal' ? goal.slug : value} spellCheck={false} />
            </Field>
          ))}
          {body && (
            <Field
              key={call}
              label="Body"
              hint={
                lines
                  ? 'One record on each line. The records and their scores are deleted after 7 days.'
                  : method === 'PUT'
                    ? 'This changes the record for everyone in this workspace, until a copy of its source has it.'
                    : 'The answer is kept, as every score is.'
              }
            >
              <TextArea
                name="body"
                className="mono"
                defaultValue={lines ? asLines(body) : json(body)}
                rows={4}
                spellCheck={false}
              />
            </Field>
          )}
          <Field
            label="Key"
            hint={`Paste the one that ${mayMakeKeys ? 'you copied when it was made' : 'an Owner or Admin gave you'}. It is not kept: leaving this tab clears it. Leave this empty to see a refusal.`}
          >
            <TextField name="key" className="masked" spellCheck={false} />
          </Field>
          <div>
            <Button kind="primary" type="submit" busy={busy}>
              {busy ? 'Sending' : 'Send'}
            </Button>
          </div>
        </form>
      </Card>
      <Card title="Answer">
        <div className="stack">
          {problem && <Message tone="bad">{problem}</Message>}
          {!answer && !problem && (
            <Empty icon={CodeIcon} title="Nothing sent yet">
              Send the request to see what comes back.
            </Empty>
          )}
          <div role="status">
            {answer && (
              <>
                <Badge tone={answer.status < 300 ? 'ok' : 'bad'}>{`Answered ${answer.status}`}</Badge>{' '}
                <span className="muted small">in {answer.ms.toLocaleString('en-GB')} ms</span>
              </>
            )}
          </div>
          {answer && (
            <Code language="json" name="the answer">
              {json(answer.body)}
            </Code>
          )}
        </div>
      </Card>
    </div>
  );
}
