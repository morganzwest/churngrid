'use client';
import { PUBLIC_CALLS, PUBLIC_REFUSALS, problem, REQUESTS_A_MINUTE, samplesOf } from '@churngrid/contract';
import { Badge, Button, Card, Code, Empty, Field, Message, Segmented, Table, TextField } from '@churngrid/ui';
import { Code as CodeIcon } from '@churngrid/ui/icons';
import { useRef, useState } from 'react';
import { type Answered, callWithKey, type Refused } from './ask.ts';
import { Checking } from './webhooks.tsx';

const CALLS = Object.entries(PUBLIC_CALLS).map(([name, call]) => {
  const [method = '', path = ''] = name.split(' ');
  return { method, path: `/v1${path}`, ...call };
});
const json = (value: unknown) => JSON.stringify(value, null, 2);

const KEY = 'CHURNGRID_KEY="cg_…"';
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
  const samples = samplesOf(location.origin, 'GET /key');
  return (
    <div className="stack">
      <Card
        title="Make a first call"
        about={`${mayMakeKeys ? 'Create a key under “API keys”.' : 'Ask an Owner or an Admin for a key.'} This call says what the key can do.`}
      >
        <div className="stack">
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
            {json(PUBLIC_CALLS['GET /key'].example)}
          </Code>
        </div>
      </Card>
      <Card
        title="What you can call"
        about="For now there is one call. Scoring a record comes next. We only ever add fields to /v1, so let your code ignore those it does not know."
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
          rowKey={(c) => c.method + c.path}
          columns={[
            {
              title: 'Call',
              cell: (c) => (
                <code>
                  {c.method} {c.path}
                </code>
              ),
            },
            { title: 'Answers', wide: true, cell: (c) => c.does },
            { title: 'Permission', cell: (c) => (c.needs ? <code>{c.needs}</code> : 'Any key') },
          ]}
        />
      </Card>
      <Card
        title="When something is wrong"
        about="Every refusal has the same shape. “detail” says what to do, in words that you can show to somebody."
      >
        <Code language="json" name="the example">
          {json(
            problem(
              'too-many-requests',
              `At most ${REQUESTS_A_MINUTE} requests a minute for one key. Wait 12 seconds and try again.`,
            ),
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
    </div>
  );
}

/** Sends a real request from this page, and shows the answer as another system would get it. */
export function TryIt({ mayMakeKeys }: { mayMakeKeys: boolean }) {
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<Answered>();
  const [problem, setProblem] = useState('');
  const send = async () => {
    setBusy(true);
    setProblem('');
    const key = String(new FormData(form.current ?? undefined).get('key') ?? '');
    await callWithKey('/v1/key', key).then(setAnswer, (e: Refused) => {
      setAnswer(undefined);
      setProblem(e.message);
    });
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
          <p className="mono">GET /v1/key</p>
          <Field
            label="Key"
            hint={`Paste the one that ${mayMakeKeys ? 'you copied when it was made' : 'an Owner or an Admin gave you'}. It is not kept: leaving this tab clears it. Leave this empty to see a refusal.`}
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
